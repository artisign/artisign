// CHR-1342 — the agent avatar and the layer that draws it (design `agent-avatar`, `agent-flag`; tag note `chr-1340`).
//
// `createAvatar` / `createFlag` build the two components. `createPresenceLayer` draws a list of spots (agent-registry.js
// `buildSpots`) into an overlay element of the PARENT document and moves them as the list changes: a glide between two
// anchors of one surface, a fade out and in between surfaces, only the fade under reduced motion. Where an avatar goes is
// not decided here: whoever owns an anchor (the Screens canvas, the Board; later the nav entries, tabs and the other
// views) turns what the agents do into spots and calls `render`.

import { AGENT_SLOTS } from "./agent-registry.js";

/** Same numbers as `motion.agent-glide` / `motion.agent-fade` (style.css `--motion-agent-*`). */
export const GLIDE_MS = 320;
export const FADE_MS = 160;

const BADGE_ICONS = { reading: "visibility", writing: "edit" };

/**
 * The avatar (design `agent-avatar`): a coloured circle with the agent's initial and, for what it does right now, a badge.
 * @param {{ initial: string, slot: number, variant?: "reading" | "writing" | "failed" | "present" | "away" | "more" }} args `slot` 1 to 5 picks the colour; `more` shows `initial` as its text ("+2")
 * @returns {HTMLElement}
 */
export function createAvatar({ initial, slot, variant = "present" }) {
  const el = document.createElement("span");
  el.className = "agent-avatar";
  if (variant !== "present") el.dataset.variant = variant;
  el.setAttribute("aria-hidden", "true");
  if (variant !== "more") {
    const n = ((slot - 1) % AGENT_SLOTS) + 1;
    el.style.setProperty("--agent-color", `var(--chrome-agent-${n})`);
    el.style.setProperty("--agent-on", `var(--chrome-agent-${n}-on)`);
  }
  const letter = document.createElement("span");
  letter.className = "agent-avatar-initial";
  letter.textContent = initial;
  el.append(letter);
  if (variant === "reading" || variant === "writing" || variant === "failed") {
    const badge = document.createElement("span");
    badge.className = "agent-avatar-badge";
    badge.setAttribute("aria-hidden", "true");
    if (variant === "failed") badge.textContent = "!";
    else {
      const icon = document.createElement("span");
      icon.className = "icon";
      icon.textContent = BADGE_ICONS[variant];
      badge.append(icon);
    }
    el.append(badge);
  }
  return el;
}

/**
 * The name flag beside an avatar (design `agent-flag`); `stack` is the neutral one for a group ("ux and 2 more").
 * @param {{ name: string, slot?: number, stack?: boolean }} args
 * @returns {HTMLElement}
 */
export function createFlag({ name, slot = 1, stack = false }) {
  const el = document.createElement("span");
  el.className = "agent-flag";
  if (stack) el.dataset.variant = "stack";
  else {
    const n = ((slot - 1) % AGENT_SLOTS) + 1;
    el.style.setProperty("--agent-color", `var(--chrome-agent-${n})`);
    el.style.setProperty("--agent-on", `var(--chrome-agent-${n}-on)`);
  }
  el.textContent = name;
  return el;
}

/**
 * The group's contents: the "+n", up to three avatars (newest rightmost, on top) and, unless `flag` is false, the name flag. The entry points (CHR-1343) draw the avatars alone.
 * @param {{ shown: object[], more: number, agents: object[], flag: string }} spot a spot of agent-registry.js `buildSpots`
 * @param {{ flag?: boolean }} [options]
 * @returns {HTMLElement[]}
 */
export function createAvatarGroup(spot, { flag = true } = {}) {
  const parts = [];
  if (spot.more > 0) parts.push(createAvatar({ initial: `+${spot.more}`, slot: 1, variant: "more" }));
  // In a group only the newest avatar keeps its badge.
  spot.shown.forEach((agent, index) => parts.push(createAvatar({ initial: agent.initial, slot: agent.slot, variant: index === spot.shown.length - 1 ? agent.variant : "present" })));
  parts.forEach((part, index) => part.style.setProperty("--stack-index", String(index + 1)));
  const single = spot.agents.length === 1;
  if (flag) parts.push(createFlag({ name: spot.flag, slot: spot.agents[spot.agents.length - 1].slot, stack: !single }));
  return parts;
}

/** What a spot looks like, so the DOM is rebuilt only when it changed (a badge, a name, who is in the group). */
export function signature(spot) {
  return `${spot.label}|${spot.agents.map((a) => `${a.key}:${a.variant}:${a.slot}`).join(",")}`;
}

/**
 * An overlay for avatars. `layerEl` is a zero-size, overflow-visible, pointer-events-none box at the origin of the
 * coordinates the spots use (style.css `.agent-layer`).
 * @param {HTMLElement} layerEl
 * @param {{ onFrame?: boolean, reducedMotion?: () => boolean }} [options] `onFrame`: the layer is over a user's screen, which never themes (the avatars keep the light ring in dark chrome); `reducedMotion` is injectable for tests
 */
export function createPresenceLayer(layerEl, { onFrame = false, reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true } = {}) {
  if (onFrame) layerEl.classList.add("agent-layer-frame");
  layerEl.classList.add("agent-layer");
  /** @type {Map<string, { el: HTMLElement, surface: string, anchorId: string, sig: string, spot: object, hopping: boolean, leaving: boolean, timer: ReturnType<typeof setTimeout> | undefined, glideTimer: ReturnType<typeof setTimeout> | undefined }>} */
  const records = new Map();

  /** Puts the element at the spot's position now, with no transition. */
  function place(rec) {
    const { el, spot } = rec;
    const width = spot.align === "end" ? el.offsetWidth : 0;
    el.style.translate = `${Math.round(spot.x - width)}px ${Math.round(spot.y)}px`;
  }

  function placeInstantly(rec) {
    clearTimeout(rec.glideTimer);
    delete rec.el.dataset.glide;
    place(rec);
  }

  /** Fades out where the agent was, then (after FADE_MS) puts it at the newest spot and fades in. */
  function hop(rec) {
    rec.hopping = true;
    clearTimeout(rec.timer);
    rec.el.dataset.fade = "out";
    rec.timer = setTimeout(() => {
      rec.hopping = false;
      placeInstantly(rec);
      void rec.el.offsetWidth; // the new place is set before the fade back in starts
      delete rec.el.dataset.fade;
    }, FADE_MS);
  }

  function fill(rec, spot) {
    rec.el.setAttribute("aria-label", spot.label);
    rec.el.replaceChildren(...createAvatarGroup(spot, { flag: spot.noFlag !== true }));
    rec.sig = signature(spot);
  }

  function create(spot) {
    const el = document.createElement("div");
    el.className = "agent-presence";
    el.setAttribute("role", "img");
    el.dataset.fade = "out"; // starts transparent; the fade in is the removal of this
    /** @type {any} */
    const rec = { el, surface: spot.surface, anchorId: spot.anchorId, sig: "", spot, hopping: false, leaving: false, timer: undefined, glideTimer: undefined };
    fill(rec, spot);
    layerEl.append(el);
    place(rec);
    void el.offsetWidth;
    delete el.dataset.fade;
    return rec;
  }

  function leave(key, rec) {
    if (rec.leaving) return;
    rec.leaving = true;
    rec.hopping = false;
    clearTimeout(rec.timer);
    rec.el.dataset.fade = "out";
    rec.timer = setTimeout(() => {
      rec.el.remove();
      if (records.get(key) === rec) records.delete(key);
    }, FADE_MS);
  }

  function move(rec, spot) {
    const sameAnchor = rec.anchorId === spot.anchorId && rec.surface === spot.surface;
    const sameSurface = rec.surface === spot.surface;
    rec.spot = spot;
    rec.anchorId = spot.anchorId;
    rec.surface = spot.surface;
    if (rec.hopping) return; // the pending fade puts it at rec.spot, the newest
    if (sameAnchor) {
      if (rec.el.dataset.glide) place(rec); // a glide is running: it retargets and keeps going, it never snaps
      else placeInstantly(rec); // the view moved under it (zoom, scroll, a re-render): never a glide
      return;
    }
    if (sameSurface && !reducedMotion()) {
      clearTimeout(rec.glideTimer);
      rec.el.dataset.glide = "on"; // a new call during a glide starts from where the avatar is
      place(rec);
      rec.glideTimer = setTimeout(() => delete rec.el.dataset.glide, GLIDE_MS + 50);
      return;
    }
    hop(rec);
  }

  return {
    /**
     * Draws `spots`: new ones fade in, known ones move (or just follow their anchor), the ones no longer listed fade out.
     * @param {import("./agent-registry.js").Spot[]} spots
     */
    render(spots) {
      const wanted = new Set();
      for (const spot of spots) {
        wanted.add(spot.key);
        const rec = records.get(spot.key);
        if (!rec) {
          records.set(spot.key, create(spot));
          continue;
        }
        if (rec.leaving) {
          // Back before it left: it stays, in the state it is now.
          rec.leaving = false;
          clearTimeout(rec.timer);
          delete rec.el.dataset.fade;
        }
        if (rec.sig !== signature(spot)) fill(rec, spot);
        move(rec, spot);
      }
      for (const [key, rec] of records) if (!wanted.has(key)) leave(key, rec);
    },
    /** Takes every avatar off at once (no fade): the layer's view is gone. */
    clear() {
      for (const rec of records.values()) {
        clearTimeout(rec.timer);
        clearTimeout(rec.glideTimer);
        rec.el.remove();
      }
      records.clear();
    },
  };
}
