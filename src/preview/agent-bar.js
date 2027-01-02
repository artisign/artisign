// CHR-1269 — the Agent bar: the right column's floating card (design `float-card` + `agent-status` + `agent-activity` + `live-chip` + `agent-bar-folded`). It says what the agent is doing now, carries the Follow switch, and lists the Activity feed. The feed, the follow state machine and the navigation stay in activity.js / app.js; this module is the card: the status words (pure) and the DOM.
//
// Folding: the bar folds to its head (grip, "Agent", the live status, the Live chip, the chevron) by the user's choice (remembered, key `]`) only. A tool panel open below it does not fold it: the two share the column (CHR-1286, right-column.js).

import { describeActivity, describeNode, fillActivityText, formatActivityTime, renderActivityFeed } from "./activity.js";
import { createAvatar, createAvatarGroup } from "./agent-presence.js";
import { agentClientLine, agentKey, describeStack } from "./agent-registry.js";
import { makeCardDraggable } from "./float-card.js";
import { readBoolPref, writeBoolPref } from "./prefs.js";

/** The newest feed entry is this old → the agent counts as idle. */
export const IDLE_AFTER_MS = 60_000;

const NO_CALL_YET = "No agent call in this session yet";

/**
 * Whether a scrolling list has more rows below what shows (the feed fades its bottom edge only then).
 * @param {{ scrollTop: number, clientHeight: number, scrollHeight: number }} el
 */
export function feedHasMoreBelow({ scrollTop, clientHeight, scrollHeight }) {
  return scrollHeight - clientHeight - scrollTop > 1;
}

/**
 * What the status box says (design `agent-status`): the latest feed entry as the agent's present, "Idle" when nothing happened for a while or the feed is empty, "Waiting for the connection" while the live connection is down.
 * With `agent` (CHR-1343, design `agent-status` by-agent / by-agent-off: the agent of the latest call) the box names who it is: "Following ux" while the view follows it, else "ux is writing home"; the line under it is what it does (Following) or the node it touched.
 * @param {{ feed: object[], follow: { enabled: boolean, paused: boolean }, connected: boolean, now: number, exists: (event: object) => boolean, agent?: { name: string } }} state
 * @returns {{ look: "active" | "idle", text: import("./activity.js").ActivityText, detail: string }}
 */
export function agentStatus({ feed, follow, connected, now, exists, agent }) {
  const latest = feed[0];
  const lastActivity = latest ? `Last activity ${formatActivityTime(latest.at, now)}` : NO_CALL_YET;
  if (!connected) return { look: "active", text: { before: "Waiting for the connection", name: null, after: "" }, detail: lastActivity };
  if (!latest || now - latest.at > IDLE_AFTER_MS) return { look: "idle", text: { before: "Idle", name: null, after: "" }, detail: lastActivity };
  if (agent) {
    const gone = !exists(latest);
    if (follow.enabled && !follow.paused) {
      const doing = describeActivity(latest, { gone, progressive: true });
      return { look: "active", text: { before: "Following ", name: agent.name, after: "" }, detail: `${doing.before}${doing.name ?? ""}${doing.after}` };
    }
    const said = describeActivity(latest, { gone, progressive: true, agent: agent.name });
    if (follow.enabled) return { look: "active", text: said, detail: "You moved away, so the canvas stays where you are" };
    return { look: "active", text: said, detail: describeNode(latest) ?? "Follow is off, the canvas stays where you are" };
  }
  const text = describeActivity(latest, { gone: !exists(latest), progressive: true });
  if (follow.enabled && follow.paused) return { look: "active", text, detail: "You moved away, so the canvas stays where you are" };
  if (!follow.enabled) return { look: "active", text, detail: "Follow is off, the canvas stays where you are" };
  const onMockup = latest.target?.kind === "mockup";
  return { look: "active", text, detail: onMockup ? "Following: mockups have no node ids, so the row lights up" : "Following: the canvas shows each screen the agent touches" };
}

/** "Idle for 6 min": how long an idle agent has been quiet. */
function idleFor(ms) {
  const minutes = Math.max(1, Math.floor(ms / 60000));
  return minutes < 60 ? `Idle for ${minutes} min` : `Idle for ${Math.floor(minutes / 60)} h`;
}

/**
 * The Agent bar's roster (design `agent-roster`, `agent-row`): every agent of the session in connection order. An agent that works shows the dashed `away` seat and what it does; an idle one rests here with its filled avatar. The one the view follows is `followed`.
 * @param {{ agents: { view: import("./agent-registry.js").AgentView, place: string }[], entries: import("./agent-registry.js").AgentEntry[], followedKey: string | null, now: number }} state `place`: where the agent is, in words ("on the canvas")
 * @returns {{ key: string, variant: "default" | "idle" | "failed" | "followed", name: string, client: string, status: string, seat: { initial: string, slot: number, variant: "away" | "present" | "failed" }, label: string, view: import("./agent-registry.js").AgentView }[]}
 */
export function rosterRows({ agents, entries, followedKey, now }) {
  return [...agents]
    .sort((a, b) => a.view.order - b.view.order)
    .map(({ view, place }) => {
      const entry = entries.find((e) => e.key === view.key);
      const failed = view.variant === "failed";
      const doing = describeActivity(view.event, { progressive: true });
      const status = view.idle && !failed ? idleFor(now - view.event.at) : `${doing.before}${doing.name ?? ""}${doing.after}`;
      const variant = failed ? "failed" : view.idle ? "idle" : view.key === followedKey ? "followed" : "default";
      const seatVariant = view.idle ? (failed ? "failed" : "present") : "away";
      return {
        key: view.key,
        variant,
        name: view.name,
        client: entry ? agentClientLine(entry, entries) : "",
        status,
        seat: { initial: view.initial, slot: view.slot, variant: seatVariant },
        label: view.idle ? `${view.name}, idle` : `${view.name}, ${place}`,
        view,
      };
    });
}

/**
 * The screen the agent is writing right now, for the Board's violet ring and "Writing" chip: the newest feed entry, when it is a screen write that worked, is recent (the status box says "Writing …" for as long) and the connection is up.
 * @param {{ feed: object[], connected: boolean, now: number }} state
 * @returns {string | null}
 */
export function writingScreen({ feed, connected, now }) {
  const latest = feed[0];
  if (!connected || !latest || !latest.ok || now - latest.at > IDLE_AFTER_MS) return null;
  if (latest.kind !== "write" || latest.tool === "delete_entity" || latest.target?.kind !== "screen") return null;
  return latest.target.name;
}

/**
 * @param {{
 *   barEl: HTMLElement,
 *   topbarEl: HTMLElement,
 *   storage: Storage,
 *   onFollow: (on: boolean) => void,
 *   onResume: () => void,
 *   onSelect: (event: object) => void,
 * }} args `topbarEl` holds the Live chip and Follow control the top bar shows in the views that have no Agent bar (Design System, Use Cases); the stylesheet picks which of the two sets shows.
 */
export function createAgentBar({ barEl, topbarEl, storage, onFollow, onResume, onSelect, onUnfoldWhileAutoFolded }) {
  const $ = (id) => /** @type {HTMLElement} */ (barEl.querySelector(`#${id}`));
  const foldEl = /** @type {HTMLButtonElement} */ ($("agent-bar-fold"));
  const foldIconEl = $("agent-bar-fold-icon");
  const bodyEl = $("agent-bar-body");
  const liveEl = $("agent-bar-live");
  const connectionEl = $("connection");
  const foldedStatusEl = $("agent-bar-folded-status");
  const statusEl = $("agent-status");
  const switchEl = /** @type {HTMLInputElement} */ ($("follow-switch"));
  const followRowEl = $("agent-follow-row");
  const pausedRowEl = $("agent-follow-paused-row");
  const feedEl = $("agent-feed");
  const titleEl = $("agent-bar-title");
  const statusAvatarEl = $("agent-status-avatar");
  const foldedAvatarsEl = $("agent-bar-folded-avatars");
  const rosterHeadEl = $("agent-roster-head");
  const rosterMetaEl = $("agent-roster-meta");
  const rosterEl = $("agent-roster");
  const tb = (id) => /** @type {HTMLElement} */ (topbarEl.querySelector(`#${id}`));
  const topSwitchEl = /** @type {HTMLInputElement} */ (tb("topbar-follow-switch"));
  const topChipEl = tb("topbar-connection");
  const topFollowEl = tb("topbar-follow-on");
  const topPausedEl = tb("topbar-follow-paused");

  const FOLD_KEY = "artisign.agent-bar.collapsed";
  let userFolded = readBoolPref(storage, FOLD_KEY, false);
  let autoFolded = false; // CHR-1311: a wide panel (Coverage) takes the column: the bar is its head alone, without touching the stored choice
  const foldOwners = new Set();

  makeCardDraggable({ cardEl: barEl, gripEl: $("agent-bar-grip"), storage, key: "artisign.agent-bar.position", label: "Agent bar", liveEl });

  function applyFold() {
    const folded = userFolded || autoFolded;
    barEl.dataset.collapsed = String(folded);
    foldedStatusEl.hidden = !folded;
    foldEl.setAttribute("aria-expanded", String(!folded));
    foldIconEl.textContent = folded ? "keyboard_arrow_down" : "keyboard_arrow_up";
    const label = folded ? "Unfold Agent bar" : "Fold Agent bar";
    foldEl.setAttribute("aria-label", label);
    foldEl.dataset.tooltip = label;
    // Focus inside a body that just went away would fall to the page: it stays on the card, at the fold control.
    if (folded && bodyEl.contains(document.activeElement)) foldEl.focus();
  }
  foldEl.addEventListener("click", () => {
    if (autoFolded) {
      // The panel holds it folded. The step drawer (CHR-1303) gives way instead: unfolding the bar closes it, and the bar opens.
      if (onUnfoldWhileAutoFolded?.() !== true) return;
      userFolded = false;
      writeBoolPref(storage, FOLD_KEY, false);
      applyFold();
      return;
    }
    userFolded = !userFolded;
    writeBoolPref(storage, FOLD_KEY, userFolded);
    applyFold();
  });
  applyFold();

  switchEl.addEventListener("change", () => onFollow(switchEl.checked));
  topSwitchEl.addEventListener("change", () => onFollow(topSwitchEl.checked));
  $("follow-resume").addEventListener("click", () => onResume());
  tb("topbar-follow-resume").addEventListener("click", () => onResume());

  /** Live regions announce every replaced text node, even an identical one: write only what changed. */
  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }
  function setData(el, key, value) {
    if (el.dataset[key] !== value) el.dataset[key] = value;
  }

  // --- CHR-1343: the avatars of the Agent bar --------------------------------

  let statusAvatarSig = "";
  /** The status box's avatar (design `agent-status` by-agent): the agent of the latest call with its badge, in place of the pulse dot. */
  function drawStatusAvatar(view) {
    const sig = view ? `${view.initial}|${view.slot}|${view.variant}` : "";
    statusEl.dataset.agent = String(Boolean(view));
    if (sig === statusAvatarSig) return;
    statusAvatarSig = sig;
    statusAvatarEl.replaceChildren(...(view ? [createAvatar({ initial: view.initial, slot: view.slot, variant: view.variant })] : []));
    statusAvatarEl.hidden = !view;
  }

  let foldedSig = "";
  /** The folded head's avatars (design `agent-bar-folded` agents): the idle agents rest here. */
  function drawFoldedAvatars(idle) {
    const sig = idle.map((a) => `${a.key}:${a.variant}:${a.slot}`).join(",");
    foldedAvatarsEl.hidden = idle.length === 0;
    barEl.dataset.idleAgents = String(idle.length > 0);
    if (sig === foldedSig) return;
    foldedSig = sig;
    if (idle.length === 0) {
      foldedAvatarsEl.replaceChildren();
      foldedAvatarsEl.removeAttribute("aria-label");
      return;
    }
    const stack = describeStack(idle, "the Agent bar");
    foldedAvatarsEl.setAttribute("aria-label", idle.length === 1 ? `${idle[0].name} is idle` : `${idle.length} agents are idle: ${idle.map((a) => a.name).join(", ")}`);
    foldedAvatarsEl.replaceChildren(...createAvatarGroup({ ...stack, agents: idle }, { flag: false }));
  }

  let rosterSig = "";
  /** The roster (design `agent-roster`): one row per agent of the session. */
  function drawRoster(rows) {
    rosterHeadEl.hidden = rows.length === 0;
    rosterEl.hidden = rows.length === 0;
    setText(rosterMetaEl, `${rows.length} agent${rows.length === 1 ? "" : "s"}`);
    const sig = rows.map((r) => `${r.key}|${r.variant}|${r.name}|${r.client}|${r.status}|${r.seat.variant}|${r.seat.slot}|${r.label}`).join("\n");
    if (sig === rosterSig) return;
    rosterSig = sig;
    rosterEl.replaceChildren(
      ...rows.map((row) => {
        const li = document.createElement("li");
        li.className = "agent-row";
        li.dataset.variant = row.variant;
        li.dataset.agent = row.key;
        const seat = document.createElement("span");
        seat.className = "agent-row-avatar";
        const avatar = createAvatar({ initial: row.seat.initial, slot: row.seat.slot, variant: row.seat.variant });
        avatar.setAttribute("role", "img");
        avatar.setAttribute("aria-label", row.label);
        avatar.removeAttribute("aria-hidden");
        seat.append(avatar);
        const main = document.createElement("div");
        main.className = "agent-row-main";
        const name = document.createElement("p");
        name.className = "agent-row-name";
        const nameText = document.createElement("b");
        nameText.textContent = row.name;
        name.append(nameText);
        if (row.client) {
          const client = document.createElement("span");
          client.className = "agent-row-client";
          client.textContent = row.client;
          name.append(client);
        }
        const status = document.createElement("p");
        status.className = "agent-row-status";
        status.textContent = row.status;
        main.append(name, status);
        li.append(seat, main);
        if (row.variant === "followed") {
          const followed = document.createElement("span");
          followed.className = "agent-row-followed";
          followed.title = "You follow this agent";
          const eye = document.createElement("span");
          eye.className = "icon";
          eye.setAttribute("aria-hidden", "true");
          eye.textContent = "visibility";
          followed.append(eye, "Followed");
          li.append(followed);
        }
        return li;
      }),
    );
  }

  // --- The feed's bottom fade: only while rows run on below it --------------

  function syncFade() {
    feedEl.dataset.fade = String(feedHasMoreBelow(feedEl));
  }
  feedEl.addEventListener("scroll", syncFade, { passive: true });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(syncFade).observe(feedEl); // the card's height changes with the window and the fold

  return {
    /** Folds the bar to its head while a panel needs the column; the user's own fold choice is kept and comes back. It stays folded while any `owner` asks for it. @param {boolean} on @param {string} [owner] */
    setAutoFolded(on, owner = "panel") {
      if (on) foldOwners.add(owner);
      else foldOwners.delete(owner);
      if (autoFolded === foldOwners.size > 0) return;
      autoFolded = foldOwners.size > 0;
      applyFold();
    },
    /**
     * Draws the whole bar from the current state.
     * @param {{ feed: object[], follow: { enabled: boolean, paused: boolean }, connected: boolean, now?: number, exists: (event: object) => boolean, agents?: { view: import("./agent-registry.js").AgentView, place: string }[], entries?: import("./agent-registry.js").AgentEntry[] }} state `agents` (CHR-1343): every agent of the session with where it is, `entries` the registry's entries; the status, the roster, the folded head and the feed name them
     */
    render({ feed, follow, connected, now = Date.now(), exists, agents = [], entries = [] }) {
      const chipState = connected ? "live" : "offline";
      const chipLabel = connected ? "Live" : "Offline";
      const chipTip = connected ? "Live reload: connected" : "Live reload disconnected, retrying";
      barEl.dataset.connection = chipState;
      for (const [chip, label] of [[connectionEl, $("connection-label")], [topChipEl, tb("topbar-connection-label")]]) {
        setData(chip, "state", chipState);
        setText(label, chipLabel);
        setData(chip, "tooltip", chipTip);
      }

      const latestKey = feed[0] ? agentKey(feed[0].agent) : null;
      const latestView = agents.find((a) => a.view.key === latestKey)?.view;
      const followingKey = follow.enabled && !follow.paused && connected && latestView && !latestView.idle ? latestView.key : null;
      // One agent that sent no identity is "the agent": the words do not name it ("Writing home"); its avatar is there all the same. A named agent, or a second one, is named.
      const named = (view) => view.key !== "unnamed" || agents.length > 1;
      const status = agentStatus({ feed, follow, connected, now, exists, agent: latestView && named(latestView) ? latestView : undefined });
      setData(statusEl, "look", status.look);
      setData(foldedStatusEl, "look", status.look);
      const said = `${status.text.agent ? `${status.text.agent} ` : ""}${status.text.before}${status.text.name ?? ""}${status.text.after}`;
      drawStatusAvatar(status.look === "active" && connected && latestView ? latestView : null);
      const statusTextEl = $("agent-status-text");
      if (statusTextEl.dataset.said !== said) {
        statusTextEl.dataset.said = said;
        fillActivityText(statusTextEl, status.text);
      }
      setText($("agent-status-detail"), status.detail);
      setText($("agent-bar-folded-text"), said);
      const paused = follow.enabled && follow.paused;
      followRowEl.hidden = paused;
      pausedRowEl.hidden = !paused;
      switchEl.checked = follow.enabled;
      topFollowEl.hidden = paused;
      topPausedEl.hidden = !paused;
      topSwitchEl.checked = follow.enabled;

      setText(titleEl, agents.length > 1 ? "Agents" : "Agent");
      drawFoldedAvatars(agents.filter((a) => a.view.idle).map((a) => a.view));
      drawRoster(rosterRows({ agents, entries, followedKey: followingKey, now }));

      const viewByKey = new Map(agents.map((a) => [a.view.key, a.view]));
      const agentOf = (event) => {
        const view = viewByKey.get(agentKey(event.agent));
        if (!view) return null;
        const variant = !event.ok ? "failed" : event.kind === "write" ? "writing" : "reading";
        return { name: named(view) ? view.name : undefined, avatar: createAvatar({ initial: view.initial, slot: view.slot, variant }), live: view.event === event && (view.variant === "reading" || view.variant === "writing") };
      };
      renderActivityFeed(feedEl, $("agent-feed-empty"), feed, { exists, onSelect, now: () => now, agentOf });
      syncFade();
    },
  };
}
