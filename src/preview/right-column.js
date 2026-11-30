// CHR-1321 — the right column as a stack of docked panes: the Agent bar and the tool panel(s). Panes never overlap: they share the column's height.
//
// A pane is docked while it has no dragged position (no inline `left`); a dragged pane is free. One docked pane takes the whole column. With more, the newest (the last opened or dropped) sits at the bottom with 58 % of the column, the older ones keep their order above it and share the rest, with a 4 % gap between every two panes. An older pane is never shorter than 120px: the newest gives up the difference. A folded Agent bar is only its head and is not part of the split.
// A pane dragged or moved onto the column, or onto another pane, docks as the newest pane (the opening rule) and forgets its free place. A pane the layout puts under another (opened onto it, a wider column, a smaller window) docks for display only and keeps its stored place. The geometry is CSS (`--pane-top`, `--pane-bottom` per card); this module only computes it.

import { CARD_PLACED_EVENT, clampCardPosition, placementOf, topBarLimit } from "./float-card.js";

/** An expanded older pane is never shorter than this (its head plus about 70px of content). */
export const CARD_MIN_HEIGHT = 120;
/** The newest pane's share of the column, and the gap between two panes (fractions of the space the split divides). */
export const NEWEST_SHARE = 0.58;
export const GAP_SHARE = 0.04;
/** The cards' bottom edge (CSS `bottom`). */
const BOTTOM_GAP = 18;

/**
 * The height of every docked pane, top to bottom.
 * @param {number} height the column's height
 * @param {{ folded: boolean }[]} panes in column order (oldest first, newest last)
 * @param {{ foldedHeight: number, foldedGap: number }} metrics a folded pane's height (its head) and the gap under it
 * @returns {{ top: number, height: number }[]} one entry per pane
 */
export function stackLayout(height, panes, { foldedHeight, foldedGap }) {
  const open = panes.filter((pane) => !pane.folded).length;
  const foldedTotal = panes.length - open;
  // A folded pane is its head alone; the split divides what is left.
  const room = Math.max(0, height - foldedTotal * (foldedHeight + foldedGap));
  const gap = open > 1 ? Math.round(room * GAP_SHARE) : 0;
  const older = open - 1;
  /** @type {number[]} the heights of the open panes, in order */
  const sizes = [];
  if (open === 1) sizes.push(room);
  else if (open > 1) {
    const gaps = older * gap;
    let newest = Math.ceil(room * NEWEST_SHARE);
    let each = (room - newest - gaps) / older;
    if (each < CARD_MIN_HEIGHT) {
      each = CARD_MIN_HEIGHT;
      newest = room - gaps - older * each;
    }
    // A window too short for every pane at its minimum: the newest keeps a head and a little body, the older ones share the rest.
    if (newest < CARD_MIN_HEIGHT) {
      newest = Math.min(CARD_MIN_HEIGHT, room - gaps);
      each = Math.max(0, (room - gaps - newest) / older);
    }
    each = Math.floor(each);
    for (let i = 0; i < older; i++) sizes.push(each);
    sizes.push(room - gaps - older * each); // the newest takes the rounding, so the column ends exactly at its bottom
  }
  let cursor = 0;
  let openIndex = 0;
  return panes.map((pane) => {
    const size = pane.folded ? foldedHeight : sizes[openIndex++];
    const top = cursor;
    cursor += size + (pane.folded ? foldedGap : gap);
    return { top, height: size };
  });
}

/**
 * Whether two rectangles share any area.
 * @param {{ left: number, right: number, top: number, bottom: number }} a
 * @param {{ left: number, right: number, top: number, bottom: number }} b
 */
function intersects(a, b) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * Keeps the docked panes stacked, and no pane on top of another.
 * @param {{ appEl: HTMLElement, agentEl: HTMLElement, panelEls: HTMLElement[] }} args `panelEls`: the tool panels' shells (tool-panels.js), oldest slot first
 */
export function createRightColumn({ appEl, agentEl, panelEls }) {
  const cards = [agentEl, ...panelEls];
  /** @type {HTMLElement[]} the docked, shown panes, oldest first */
  let order = [];
  /** When each pane came on screen (a counter): when the layout puts a free pane under another, the newest one docks. */
  const shownAt = new Map();
  let tick = 0;

  const shown = (el) => (el === agentEl ? appEl.dataset.shellView !== "design-system" : !el.hidden);
  const docked = (el) => el.style.left === "";
  const px = (name, fallback) => {
    const value = parseFloat(getComputedStyle(appEl).getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  };

  /** The column's area: the width of the widest docked pane (and of `extra`, a pane about to dock), right-aligned, from the shell's top line to the bottom margin. */
  function columnRect(extra = null) {
    const app = appEl.getBoundingClientRect();
    const widths = cards.filter((el) => shown(el) && (docked(el) || el === extra)).map((el) => el.getBoundingClientRect().width);
    const width = Math.max(0, ...widths);
    const right = app.right - px("--space-xl", 16);
    return { left: right - width, right, top: app.top + px("--shell-top", 76), bottom: app.bottom - BOTTOM_GAP };
  }

  /** Whether free pane `el` covers the column or another free pane. */
  function covers(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return false;
    return intersects(rect, columnRect(el)) || cards.some((other) => other !== el && shown(other) && !docked(other) && other.getBoundingClientRect().width > 0 && intersects(rect, other.getBoundingClientRect()));
  }

  /** The user put `el` down (a drag released, an arrow key): when it landed on the column or on another pane it docks as the newest and forgets its free place. */
  function place(el) {
    if (!shown(el) || docked(el) || !covers(el)) return;
    el.style.left = "";
    el.style.top = "";
    const placement = placementOf(el);
    placement?.forget();
    placement?.announce("Docked in the column");
    sync();
  }

  /** The layout, not the user, put a free pane under another one (a pane opened onto it, the column widened, the window shrank): it docks for display only. Its stored place stays, so it applies again on the next open or after a reload. Never during a drag. */
  function sweepOverlaps() {
    if (cards.some((el) => el.classList.contains("is-dragging"))) return;
    // The newest pane docks: a panel that opens onto a free pane, or onto the free Agent bar, is the one to give way.
    for (const el of [...cards].sort((a, b) => (shownAt.get(b) ?? 0) - (shownAt.get(a) ?? 0))) {
      if (!shown(el) || docked(el) || !covers(el)) continue;
      el.style.left = "";
      el.style.top = "";
    }
  }

  function sync() {
    for (const el of cards) {
      if (!shown(el)) shownAt.delete(el);
      else if (!shownAt.has(el)) shownAt.set(el, ++tick);
    }
    sweepOverlaps();
    const dockedNow = cards.filter((el) => shown(el) && docked(el));
    // Panes that left the column drop out of the order; a newly docked one joins at the end (the newest).
    order = [...order.filter((el) => dockedNow.includes(el)), ...dockedNow.filter((el) => !order.includes(el))];
    const stack = String(order.length);
    if (appEl.dataset.stack !== stack) appEl.dataset.stack = stack;

    const top = px("--shell-top", 76);
    const height = appEl.clientHeight - top - BOTTOM_GAP;
    const foldedHeight = px("--agent-folded-height", 48);
    const layout = stackLayout(
      Math.max(0, height),
      order.map((el) => ({ folded: el === agentEl && agentEl.dataset.collapsed === "true" })),
      { foldedHeight, foldedGap: px("--space-md", 8) },
    );
    const total = Math.max(0, height);
    for (const el of cards) {
      const index = order.indexOf(el);
      const topValue = index < 0 ? null : `${top + layout[index].top}px`;
      const bottomValue = index < 0 ? null : `${BOTTOM_GAP + total - layout[index].top - layout[index].height}px`;
      for (const [name, value] of [
        ["--pane-top", topValue],
        ["--pane-bottom", bottomValue],
      ]) {
        if (value === null) {
          if (el.style.getPropertyValue(name) !== "") el.style.removeProperty(name);
        } else if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
      }
    }
    // A free Agent bar that unfolds grows down to the window's bottom edge: its top keeps it at least CARD_MIN_HEIGHT tall.
    if (!docked(agentEl) && agentEl.dataset.collapsed === "false") {
      const maxTop = window.innerHeight - BOTTOM_GAP - CARD_MIN_HEIGHT;
      const agentTop = parseFloat(agentEl.style.top);
      if (Number.isFinite(agentTop) && agentTop > maxTop) agentEl.style.top = `${Math.max(0, maxTop)}px`;
    }
    clearToolBar();
  }

  /** CHR-1323: a pane that grew over a tool bar the user had moved (Coverage widens the column, a free Agent bar unfolds) never covers it: the bar steps aside. Its stored place stays, so it returns there when the room is free again after a reload. */
  function clearToolBar() {
    const bar = appEl.querySelector("#tool-bar");
    if (!(bar instanceof HTMLElement) || bar.style.left === "" || bar.dataset.orientation === "horizontal") return;
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0 || !cards.some((el) => shown(el) && el.getBoundingClientRect().width > 0 && intersects(rect, el.getBoundingClientRect()))) return;
    placementOf(bar)?.moveTo({ left: rect.left, top: rect.top });
  }

  /** An arrow key on a docked pane's grip takes it out of the column, to the left of it (every arrow does the same; the pane then moves like any free pane). Announced either way. */
  function undockOnKey(evt) {
    const el = evt.currentTarget;
    if (!docked(el) || !evt.target.classList?.contains("float-grip")) return;
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(evt.key) || evt.ctrlKey || evt.metaKey || evt.altKey) return;
    evt.preventDefault();
    evt.stopPropagation();
    const placement = placementOf(el);
    const rect = el.getBoundingClientRect();
    const column = columnRect();
    const target = clampCardPosition({ left: column.left - rect.width - px("--space-xl", 16), top: rect.top }, rect, { width: window.innerWidth, height: window.innerHeight }, { top: topBarLimit() });
    // A window too narrow to put the pane beside the column leaves it docked: moving it onto the column would only dock it again.
    if (target.left + rect.width > column.left) {
      placement?.announce("No room beside the column; the pane stays docked");
      return;
    }
    placement?.moveTo(target);
    placement?.save();
    placement?.announce("Moved out of the column");
    sync();
  }

  const observer = new MutationObserver(sync);
  observer.observe(agentEl, { attributes: true, attributeFilter: ["style", "data-collapsed"] });
  for (const el of panelEls) observer.observe(el, { attributes: true, attributeFilter: ["style", "hidden", "data-panel"] });
  observer.observe(appEl, { attributes: true, attributeFilter: ["data-shell-view", "style"] });
  for (const el of cards) {
    el.addEventListener(CARD_PLACED_EVENT, () => place(el));
    el.addEventListener("keydown", undockOnKey, true);
  }
  window.addEventListener("resize", sync);
  sync();
  return { sync };
}
