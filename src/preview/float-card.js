// CHR-1267 — the draggable, foldable floating card (design `float-card`). The grip moves the card by pointer or by arrow keys; the position is a per-viewer preference (daemon settings via prefs.js, like every other per-browser choice). The card keeps its bottom line (CSS: the zoom pill's bottom edge), so only left/top move.

import { readStringPref, writeStringPref } from "./prefs.js";

/** The gap kept between a card and the window edge, and between a card and the top bar. */
export const CARD_MARGIN = 8;
/** A card that is not required to stay fully inside (the tall columns, whose bottom is fixed by CSS) keeps at least this much of its head above the window's bottom edge, so the grip can always be reached again. */
export const CARD_MIN_VISIBLE = 48;
/** An arrow key on the grip moves the card this far; Shift multiplies it. */
export const CARD_KEY_STEP = 16;

/** CHR-1321: what the right column needs of a card's drag, looked up by element. */
const placements = new WeakMap();

/**
 * The placement handle of a card made draggable: `moveTo` (clamped), `save` (stores where the card is) and `forget` (stores that the card has no own place, so it opens docked), or null.
 * @param {Element} cardEl
 * @returns {{ moveTo: (position: { left: number, top: number }) => void, save: () => void, forget: () => void, announce: (text: string) => void } | null}
 */
export function placementOf(cardEl) {
  return placements.get(cardEl) ?? null;
}

/** Fired on a card after the user placed it (a drag released, an arrow key): the right column then checks it does not cover another pane. */
export const CARD_PLACED_EVENT = "float-card:placed";

/**
 * Parses a stored "left,top" position.
 * @param {string | null} raw
 * @returns {{ left: number, top: number } | null} null for a missing or malformed value
 */
export function parseCardPosition(raw) {
  if (raw === null) return null;
  const parts = raw.split(",");
  if (parts.length !== 2 || parts.some((part) => part.trim() === "")) return null;
  const [left, top] = parts.map(Number);
  return Number.isFinite(left) && Number.isFinite(top) ? { left, top } : null;
}

/**
 * The lowest line (window pixels) of the top bar plus a small gap: no movable card goes above it. Read from the DOM, never hard-coded; 0 where there is no top bar.
 * @param {Document} [doc]
 * @returns {number}
 */
export function topBarLimit(doc = document) {
  const bottom = doc.getElementById("topbar")?.getBoundingClientRect().bottom ?? 0;
  return bottom > 0 ? bottom + CARD_MARGIN : 0;
}

/**
 * @typedef {{ left: number, top: number, right: number, bottom: number }} Area
 */

/** CHR-1323: the areas no movable card covers: the top bar's pills, the Use Cases view switch and the tool bar. A card keeps clear of the other cards too, except that the two right-column panes (Agent bar, tool panel) dock into each other instead (right-column.js, CHR-1321). */
const RESERVED_SELECTORS = ["#topbar .float-pill", "#uc-view-switch", "#tool-bar"];
const PANE_SELECTOR = "#agent-bar, #tool-panel";

/**
 * The shown areas `cardEl` must keep clear of (window pixels).
 * @param {HTMLElement} cardEl
 * @param {Document} [doc]
 * @returns {Area[]}
 */
export function reservedAreas(cardEl, doc = document) {
  const isPane = cardEl.matches(PANE_SELECTOR);
  const selectors = [...RESERVED_SELECTORS, isPane ? ".float-card:not(#agent-bar):not(#tool-panel)" : ".float-card"];
  const areas = [];
  for (const el of doc.querySelectorAll(selectors.join(","))) {
    if (el === cardEl || cardEl.contains(el) || el.contains(cardEl) || /** @type {HTMLElement} */ (el).hidden) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) areas.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
  }
  return areas;
}

/**
 * Whether two areas share any space.
 * @param {Area} a
 * @param {Area} b
 */
function overlap(a, b) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * Where a card that would cover a reserved area goes instead: the free spot beside it (left, right, below or above, a margin away) nearest to where the card was put. A position that covers nothing stays; when no spot is free (a window too small) the position stays too.
 * @param {{ left: number, top: number }} position
 * @param {{ width: number, height: number | ((top: number) => number) }} card `height` is a function of the card's top for a card whose bottom is fixed by CSS (it grows when moved up)
 * @param {Area[]} areas
 * @param {{ width: number, height: number }} win
 * @param {{ top?: number, fullyInside?: boolean }} [limits] as `clampCardPosition`
 * @returns {{ left: number, top: number }}
 */
export function snapOutside(position, card, areas, win, limits = {}) {
  const heightAt = (top) => (typeof card.height === "function" ? card.height(top) : card.height);
  const area = (p) => ({ left: p.left, top: p.top, right: p.left + card.width, bottom: p.top + heightAt(p.top) });
  const hit = (p) => areas.find((a) => overlap(area(p), a));
  const first = hit(position);
  if (!first) return position;
  const candidates = [];
  for (const a of areas) {
    candidates.push(
      { left: a.left - CARD_MARGIN - card.width, top: position.top },
      { left: a.right + CARD_MARGIN, top: position.top },
      { left: position.left, top: a.bottom + CARD_MARGIN },
      { left: position.left, top: a.top - CARD_MARGIN - heightAt(position.top) },
    );
  }
  const size = { width: card.width, height: heightAt(position.top) };
  const free = candidates.map((c) => clampCardPosition(c, size, win, limits)).filter((c) => !hit(c));
  if (free.length === 0) return position;
  const distance = (c) => Math.hypot(c.left - position.left, c.top - position.top);
  return free.reduce((best, c) => (distance(c) < distance(best) ? c : best));
}

/**
 * The one drag constraint of every movable card: inside the window minus a margin, and never above `top` (the top bar's lower edge). The head always stays reachable.
 * @param {{ left: number, top: number }} position
 * @param {{ width: number, height: number }} card the card's own size
 * @param {{ width: number, height: number }} win the window's size
 * @param {{ top?: number, fullyInside?: boolean }} [limits] `top`: the lowest top-bar line (default 0). `fullyInside`: the whole card must fit above the bottom margin too (the tool bar); otherwise only its head has to.
 * @returns {{ left: number, top: number }}
 */
export function clampCardPosition({ left, top }, card, win, { top: topLimit = 0, fullyInside = false } = {}) {
  const clamp = (value, min, max) => Math.min(Math.max(value, min), Math.max(min, max));
  return {
    left: clamp(left, CARD_MARGIN, win.width - card.width - CARD_MARGIN),
    top: clamp(top, topLimit, fullyInside ? win.height - card.height - CARD_MARGIN : win.height - CARD_MIN_VISIBLE),
  };
}

/**
 * Makes `gripEl` move `cardEl` and remembers where it was left. Without a stored position the card keeps its CSS place. Every move, stored or live, goes through `clampCardPosition` with the top bar's current lower edge; the card is clamped again when the window resizes and when the top bar changes size.
 * @param {{
 *   cardEl: HTMLElement,
 *   gripEl: HTMLElement,
 *   storage: Storage,
 *   key: string | (() => string),
 *   label?: string,
 *   liveEl?: HTMLElement,
 *   fullyInside?: boolean,
 *   canPlace?: () => boolean,
 *   onDragStart?: () => void,
 *   onDragMove?: (info: { x: number, y: number, left: number, top: number }) => boolean | void,
 *   onDragEnd?: (info: { x: number, y: number }) => boolean | void,
 *   onKeyMove?: (direction: "left" | "right" | "up" | "down", rect: DOMRect) => boolean | "ignored",
 * }} args `label` and `liveEl` (a visually hidden `aria-live` region) announce a move to screen readers. `fullyInside`: the whole card, not only its head, stays inside the window (the tool bar). `canPlace` false: the card's place is not its own (a docked bar), so nothing is restored, clamped on resize or saved. The hooks let an owner react to a drag: `onDragMove` returns true when it changed the card's layout (the grab point is then re-anchored on the grip); `onDragEnd` returns true when it placed the card itself (nothing is saved); `onKeyMove` returns true when it handled the arrow key (announced), "ignored" when it swallowed the key without any move (not announced).
 * @returns {{ moveTo: (position: { left: number, top: number }) => void, save: () => void, reclamp: () => void, restore: () => void }} `key` may be a function (the stored place depends on what the card shows: CHR-1321 keeps one per pane type); `restore` applies the place stored under the current key: a stored place moves the card there, none leaves it docked (no own left/top).
 */
export function makeCardDraggable({ cardEl, gripEl, storage, key, label = "Card", liveEl, fullyInside = false, canPlace = () => true, onDragStart, onDragMove, onDragEnd, onKeyMove }) {
  const bounds = () => {
    const rect = cardEl.getBoundingClientRect();
    return { card: { width: rect.width, height: rect.height }, win: { width: window.innerWidth, height: window.innerHeight } };
  };
  const moveTo = (position) => {
    const { card, win } = bounds();
    const limits = { top: topBarLimit(), fullyInside };
    const next = clampCardPosition(position, card, win, limits);
    cardEl.style.left = `${next.left}px`;
    cardEl.style.top = `${next.top}px`;
    // CHR-1323: never on top of a reserved area. A tall card's height follows its top (its bottom is fixed by CSS), so it is measured after the move.
    const areas = reservedAreas(cardEl);
    if (areas.length === 0) return;
    const rect = cardEl.getBoundingClientRect();
    // A card whose CSS bottom is fixed (the free Agent bar, the Screens card) grows when it moves up: its height is a function of its top.
    const bottom = parseFloat(getComputedStyle(cardEl).bottom);
    const height = Number.isFinite(bottom) ? (top) => Math.max(0, win.height - bottom - top) : rect.height;
    const snapped = snapOutside(next, { width: rect.width, height }, areas, win, limits);
    if (snapped.left !== next.left || snapped.top !== next.top) {
      cardEl.style.left = `${snapped.left}px`;
      cardEl.style.top = `${snapped.top}px`;
    }
  };
  /** A short note for screen readers; cleared after a second, like any transient status. */
  let liveTimer;
  const announce = (text) => {
    if (!liveEl) return;
    liveEl.textContent = text;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => (liveEl.textContent = ""), 1000);
  };
  const keyNow = () => (typeof key === "function" ? key() : key);
  const save = () => {
    // A docked card (no own place) is where the column puts it: nothing to remember.
    if (cardEl.style.left === "") return;
    const rect = cardEl.getBoundingClientRect();
    writeStringPref(storage, keyNow(), `${Math.round(rect.left)},${Math.round(rect.top)}`);
  };
  const forget = () => writeStringPref(storage, keyNow(), "");
  const placed = () => cardEl.dispatchEvent(new CustomEvent(CARD_PLACED_EVENT, { bubbles: false }));
  /** Clamps a card that has an own place again: after a window resize, a change of the top bar's size, a saved position from another window. */
  const reclamp = () => {
    if (cardEl.style.left === "" || !canPlace()) return;
    const rect = cardEl.getBoundingClientRect();
    moveTo({ left: rect.left, top: rect.top });
  };

  const restore = () => {
    if (!canPlace()) return;
    const stored = parseCardPosition(readStringPref(storage, keyNow(), null));
    if (stored) moveTo(stored);
    else {
      cardEl.style.left = "";
      cardEl.style.top = "";
    }
  };
  placements.set(cardEl, { moveTo, save, forget, announce });
  const initial = parseCardPosition(readStringPref(storage, keyNow(), null));
  if (initial && canPlace()) moveTo(initial);

  // The move and release listeners live on the window for the length of one drag: they keep working when the pointer leaves the small grip, with or without pointer capture.
  let drag = null;
  /** Keeps the pointer on the grip after the card changed its layout under it. */
  const reanchor = () => {
    const rect = cardEl.getBoundingClientRect();
    const grip = gripEl.getBoundingClientRect();
    drag = { dx: grip.left - rect.left + grip.width / 2, dy: grip.top - rect.top + grip.height / 2 };
  };
  const onMove = (evt) => {
    if (!drag) return;
    const left = evt.clientX - drag.dx;
    const top = evt.clientY - drag.dy;
    moveTo({ left, top });
    if (onDragMove?.({ x: evt.clientX, y: evt.clientY, left, top }) === true) {
      reanchor();
      moveTo({ left: evt.clientX - drag.dx, top: evt.clientY - drag.dy });
    }
  };
  const end = (evt) => {
    if (!drag) return;
    drag = null;
    cardEl.classList.remove("is-dragging");
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    if (onDragEnd?.({ x: evt?.clientX ?? 0, y: evt?.clientY ?? 0 }) !== true) save();
    announce(`${label} moved`);
    placed();
  };
  gripEl.addEventListener("pointerdown", (evt) => {
    if (evt.button !== 0) return;
    const rect = cardEl.getBoundingClientRect();
    drag = { dx: evt.clientX - rect.left, dy: evt.clientY - rect.top };
    cardEl.classList.add("is-dragging");
    onDragStart?.();
    try {
      gripEl.setPointerCapture(evt.pointerId); // keeps the pointer on the grip; the window listeners below cover a capture that is lost
    } catch {
      // no active pointer to capture (synthetic events)
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    evt.preventDefault();
  });

  // Keyboard: the grip is a button, arrows move the card (Shift = 4 steps), so moving it is not pointer-only.
  gripEl.addEventListener("keydown", (evt) => {
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[evt.key];
    const direction = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" }[evt.key];
    if (!delta || evt.ctrlKey || evt.metaKey || evt.altKey) return;
    evt.preventDefault();
    const step = CARD_KEY_STEP * (evt.shiftKey ? 4 : 1);
    const rect = cardEl.getBoundingClientRect();
    const handled = onKeyMove?.(direction, rect);
    if (handled === true || handled === "ignored") {
      if (handled === true) announce(`${label} moved ${direction}`);
      return;
    }
    moveTo({ left: rect.left + delta[0] * step, top: rect.top + delta[1] * step });
    save();
    announce(`${label} moved ${direction}`);
    placed();
  });

  // A window that shrank must not strand the card outside it, nor under the top bar.
  window.addEventListener("resize", reclamp);
  const topBarEl = document.getElementById("topbar");
  if (topBarEl && typeof ResizeObserver === "function") new ResizeObserver(reclamp).observe(topBarEl);

  return { moveTo, save, reclamp, restore };
}
