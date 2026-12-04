// Use Cases tab — zoom, Fit and pan of the use case block on the free-moving canvas (CHR-1307, CHR-1319, CHR-1320; design chr-1329).
//
// The use case is one block (header, flow head, flow row, lanes, outcome) on the canvas layer of the window: no frame, no scroller, no
// clipping box. Pan and zoom are one transform on the block, `translate(pan) scale(zoom)` around its top left corner, so header, flow and
// lanes keep their layout relative to each other. Pointer, wheel, pinch and Space/middle-button pan run through the shared canvas
// controller (canvas-input.js), the pill and the keys through `set()`; limits (5-200 %) are the pill's.
//
// Fit frames the whole block, header included, inside the free area (the block's own width, below the view switch, above the zoom pill),
// horizontally and vertically. A block that fits at full size opens at 100 % at its start position. The human zooms or pans by hand; from
// then on the view stays where they put it, also across a resize — only Fit (the pill's button) hands the decision back. Text is
// counter-scaled in CSS (--sb-zoom) so it never drops below a readable size, the branch lanes scale with the block like every other card
// (CHR-1356), and the cards turn compact and, far out, drop their text. A vector scale otherwise: text and shots stay sharp.

import { createCanvasInput, anchoredPosition } from "./canvas-input.js";
import { MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT } from "./zoom-pill.js";

export const MIN_SCALE = MIN_ZOOM_PERCENT / 100;
export const MAX_SCALE = MAX_ZOOM_PERCENT / 100;
/** Below this scale the cards are compact: the action clamps to two lines, the via chip and the foot hide. */
export const COMPACT_BELOW = 0.75;
/** Below this scale the text would be unreadable even counter-scaled: the card keeps its number, avatar and shot. */
export const TINY_BELOW = 0.3;
// The text counter-scale makes the block a little larger as it shrinks, so the fit is solved by a few passes.
const FIT_PASSES = 8;
// The block may be panned far out of the window, but a strip of it stays reachable so it can never be lost.
const KEEP_VISIBLE = 120;
// The bottom of the free area: the zoom pill (18 px from the window's bottom, 40 px high) and a 16 px margin above it.
const BOTTOM_BAND = 74;
// Panels inside the block that scroll or select on their own (the World panel, the menus): the canvas leaves pointer and wheel there, like the comment layer on Screens and the Board.
const IGNORE_SELECTOR = ".sb-world, .sb-menu, #sb-variant-menu, [role=dialog], [data-scroll=true], #usecases-comment-layer *"; // data-scroll: card text that scrolls inside its card (CHR-1322)

// The cards a zoom can anchor on: the main flow, the branch lanes under their fork step, the outcome.
const CARD_SELECTOR = ".sb-step, .sb-lane-step, .sb-outcome";

const clampScale = (scale) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/**
 * @param {{
 *   surfaceEl: HTMLElement,
 *   blockEl: HTMLElement,
 *   scrollEl: HTMLElement,
 *   listEl: HTMLElement,
 *   manual?: "fit" | number | null,
 *   pan?: { x: number, y: number },
 *   onChange?: (state: { zoom: "fit" | number, scale: number, manual: "fit" | number | null }) => void,
 *   onPanChange?: (pan: { x: number, y: number }) => void,
 * }} args `surfaceEl` is the canvas (pointer and wheel listen there, the whole window), `blockEl` the use case block that pan and zoom move, `scrollEl` the flow's box (its width is the width the flow may fill: the free area), `listEl` the flow grid. `manual`: what the human chose earlier (null = nothing, the Fit decision is automatic). `pan`: where the human left the block (px from its start position).
 */
export function createFlowZoom({ surfaceEl, blockEl, scrollEl, listEl, manual: initial = null, pan: initialPan = { x: 0, y: 0 }, onChange, onPanChange }) {
  /** @type {"fit" | number | null} */
  let manual = initial;
  let scale = 1;
  let fitting = false;
  let offset = { x: initialPan.x, y: initialPan.y };
  let fitPlaced = false; // the automatic Fit wrote the offset (the block is centred): going back to 100 % on its own puts the block back at its start position

  const padX = () => {
    const style = getComputedStyle(scrollEl);
    return (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  };

  /** The free area in client coordinates: the block's own width, from its start line down to above the zoom pill. */
  function freeArea() {
    const area = surfaceEl.getBoundingClientRect();
    const left = area.left + blockEl.offsetLeft;
    const top = area.top + blockEl.offsetTop;
    return { left, right: left + blockEl.offsetWidth, top, bottom: area.bottom - BOTTOM_BAND, known: area.width > 0 && area.height > 0 };
  }

  /** The block's natural (unscaled) extent: header width at least, the flow row and the lanes may run past it. */
  const naturalSize = () => ({ w: Math.max(blockEl.offsetWidth, blockEl.scrollWidth, listEl.scrollWidth), h: Math.max(blockEl.offsetHeight, blockEl.scrollHeight) });

  /** Puts the block at `offset` and `scale`; the offset is kept inside the canvas so a strip of the block stays in the window. */
  function placeBlock() {
    const area = surfaceEl.getBoundingClientRect();
    if (area.width > 0 && area.height > 0) {
      const { w, h } = naturalSize();
      const drawnW = w * scale;
      const drawnH = h * scale;
      const keepX = Math.min(KEEP_VISIBLE, drawnW);
      const keepY = Math.min(KEEP_VISIBLE, drawnH);
      offset = {
        x: Math.min(area.width - keepX - blockEl.offsetLeft, Math.max(keepX - drawnW - blockEl.offsetLeft, offset.x)),
        y: Math.min(area.height - keepY - blockEl.offsetTop, Math.max(keepY - drawnH - blockEl.offsetTop, offset.y)),
      };
    }
    const x = Math.round(offset.x);
    const y = Math.round(offset.y);
    const parts = [x !== 0 || y !== 0 ? `translate(${x}px, ${y}px)` : "", scale !== 1 ? `scale(${scale})` : ""].filter(Boolean);
    blockEl.style.transform = parts.join(" ");
  }

  /** Sets what the CSS needs to size the text and the cards for a scale. The transform follows in placeBlock. */
  function paint(next) {
    blockEl.style.setProperty("--sb-zoom", String(next));
    blockEl.dataset.scaled = String(next < 1);
    listEl.dataset.size = next < TINY_BELOW ? "tiny" : next < COMPACT_BELOW ? "compact" : "full";
    listEl.dataset.scaled = String(next < 1);
  }

  const state = () => ({ zoom: fitting ? "fit" : scale, scale, manual });
  const notify = () => onChange?.(state());

  /** The largest scale (at most 1) at which the whole block fits `available` px wide and `availableH` px high (0 = unknown). */
  function solve(available, availableH) {
    const ratio = () => {
      const wide = listEl.scrollWidth > available ? available / listEl.scrollWidth : 1;
      const high = availableH > 0 && blockEl.offsetHeight > availableH ? availableH / blockEl.offsetHeight : 1;
      return Math.min(wide, high);
    };
    paint(1);
    let fit = clampScale(ratio());
    for (let pass = 0; pass < FIT_PASSES && fit < 1; pass++) {
      paint(fit);
      const next = ratio();
      if (next >= fit - 0.001) break;
      fit = clampScale(next);
    }
    return fit;
  }

  /** Where Fit puts a block drawn at `z`: its start position when it is not shrunk, else centred in the free area on the axis that has room left. */
  function fitOffset(z) {
    if (z >= 1) return { x: 0, y: 0 };
    const area = freeArea();
    if (!area.known) return { x: 0, y: 0 };
    const { w, h } = naturalSize();
    return { x: Math.max(0, (area.right - area.left - w * z) / 2), y: Math.max(0, (area.bottom - area.top - h * z) / 2) };
  }

  /** Decides and paints the scale. A hidden or unmeasured canvas (width 0) keeps what it had. */
  function layout() {
    const available = scrollEl.clientWidth - padX();
    if (typeof manual === "number") {
      scale = clampScale(manual);
      fitting = false;
      fitPlaced = false;
      paint(scale);
    } else {
      if (available <= 0) return;
      const area = freeArea();
      const availableH = area.known ? area.bottom - area.top : 0;
      const fit = solve(available, availableH);
      paint(fit);
      scale = fit;
      fitting = manual === "fit" || fit < 1;
      if (fitting) {
        scale = fit;
        offset = fitOffset(fit);
        fitPlaced = true;
        onPanChange?.({ ...offset });
      } else if (fitPlaced) {
        offset = { x: 0, y: 0 }; // back at 100 % on its own (a pane closed): the start position, nobody moved the block
        fitPlaced = false;
        onPanChange?.({ ...offset });
      }
    }
    placeBlock();
  }

  /** Moves the block by a delta. Says nothing about Fit: automatic moves (a reveal, the shift of a zoom) use this. */
  function move(dx, dy) {
    if (dx === 0 && dy === 0) return;
    offset = { x: offset.x + dx, y: offset.y + dy };
    placeBlock();
    onPanChange?.({ ...offset });
  }

  /** Pan by hand: the whole block follows the pointer. A pan by hand pins the view where it is: Fit goes off, and at the automatic 100 % the view no longer follows the canvas (a pane opening must not throw the pan away). Fit (the pill) hands the decision back. */
  const pan = (dx, dy) => {
    if (dx === 0 && dy === 0) return;
    if (typeof manual !== "number") {
      manual = scale;
      fitting = false;
      notify();
    }
    move(dx, dy);
  };

  /** The card nearest to a client point, with where its centre is: the content the zoom anchors on (null when the flow has no card). */
  function anchorCard(clientX, clientY) {
    let best = null;
    let bestDistance = Infinity;
    for (const el of blockEl.querySelectorAll(CARD_SELECTOR)) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue; // not drawn (hidden, or an unmeasured canvas)
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const distance = Math.hypot(x - clientX, y - clientY);
      if (distance < bestDistance) {
        best = { el, x, y };
        bestDistance = distance;
      }
    }
    return best;
  }

  /**
   * Zooms to `next` around a client point that stays where it is. Below 100 % the text is counter-scaled (--sb-zoom), so the layout inside the
   * block does not scale linearly: the block's corner is no reference for where the content goes (CHR-1361). The zoom anchors on the card
   * nearest to the point instead, and moves the block until that card sits where a plain scale around the point would put it.
   */
  function zoomTo(next, clientX, clientY) {
    const before = blockEl.getBoundingClientRect();
    const card = anchorCard(clientX, clientY);
    const old = scale;
    manual = clampScale(next);
    layout();
    notify();
    if (scale === old || !(old > 0)) return;
    const rect = card?.el.isConnected ? card.el.getBoundingClientRect() : null;
    if (card && rect && rect.width > 0) {
      const x = anchoredPosition({ pointer: clientX, position: card.x, oldScale: old, newScale: scale });
      const y = anchoredPosition({ pointer: clientY, position: card.y, oldScale: old, newScale: scale });
      move(x - (rect.left + rect.width / 2), y - (rect.top + rect.height / 2));
      return;
    }
    const left = anchoredPosition({ pointer: clientX, position: before.left, oldScale: old, newScale: scale });
    const top = anchoredPosition({ pointer: clientY, position: before.top, oldScale: old, newScale: scale });
    move(left - before.left, top - before.top);
  }

  /** Zooms by hand around a client point: the wheel, a pinch. */
  const zoomAt = (factor, clientX, clientY) => zoomTo(scale * factor, clientX, clientY);

  /** Pans the least that brings an element into the free area of the canvas. */
  function reveal(el) {
    refit(); // the free area may have just changed (a pane opened): Fit follows it first, then the card is placed in the new area. Fit stays on.
    const area = freeArea();
    if (!area.known) return;
    const rect = el.getBoundingClientRect();
    const dx = rect.left < area.left ? area.left - rect.left : rect.right > area.right ? Math.max(area.left - rect.left, area.right - rect.right) : 0;
    const dy = rect.top < area.top ? area.top - rect.top : rect.bottom > area.bottom ? Math.max(area.top - rect.top, area.bottom - rect.bottom) : 0;
    move(dx, dy);
  }

  /**
   * Brings a card to the middle of the free area at 100 %, or at the zoom the human is already at when that is larger (a comment's card, CHR-1328). The view stays where the card puts it, as after a pan by hand. There is no animation: the move is one jump, which is also what reduced motion asks for.
   * @param {Element} el
   */
  function focusOn(el) {
    const area = freeArea();
    if (!area.known) return;
    const before = el.getBoundingClientRect();
    if (scale < 1) zoomTo(1, before.left + before.width / 2, before.top + before.height / 2);
    else if (typeof manual !== "number") {
      manual = scale;
      fitting = false;
      notify();
    }
    // The text counter-scale may have moved the card with the zoom: measure again, then centre it.
    const rect = el.getBoundingClientRect();
    move((area.left + area.right) / 2 - (rect.left + rect.width / 2), (area.top + area.bottom) / 2 - (rect.top + rect.height / 2));
  }

  const input = createCanvasInput({
    surfaceEl,
    isToolActive: () => false,
    canHandle: () => surfaceEl.isConnected && scrollEl.clientWidth > 0,
    ignoreSelector: IGNORE_SELECTOR,
    onPan: pan,
    onWheelPan: pan,
    onZoom: (factor, x, y) => zoomAt(factor, x, y),
  });
  const unmountInput = input.mount();
  // A pinch or Ctrl/Cmd + wheel over such an area must not turn into the browser's page zoom either.
  const keepPageZoom = (event) => {
    if ((event.ctrlKey || event.metaKey) && event.target instanceof Element && event.target.closest(IGNORE_SELECTOR)) event.preventDefault();
  };
  surfaceEl.addEventListener("wheel", keepPageZoom, { passive: false });
  const unmount = () => {
    surfaceEl.removeEventListener("wheel", keepPageZoom);
    unmountInput();
  };

  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => refit()) : null;
  observer?.observe(scrollEl);
  observer?.observe(surfaceEl);

  /** Recomputes the scale for the canvas as it is now; a zoom the human chose stays. */
  function refit() {
    const before = state();
    layout();
    const after = state();
    if (before.zoom !== after.zoom || before.scale !== after.scale) notify();
  }

  placeBlock();

  return {
    state,
    refit,
    zoomAt,
    reveal,
    focusOn,
    /** @param {"fit" | number} zoom what the pill, a key or a preset asks for (a scale, 1 = 100 %); a scale zooms around the centre of the free area */
    set(zoom) {
      if (zoom === "fit") {
        manual = "fit";
        layout();
        notify();
        return;
      }
      const area = freeArea();
      const corner = blockEl.getBoundingClientRect();
      if (area.known) zoomTo(zoom, (area.left + area.right) / 2, (area.top + area.bottom) / 2);
      else zoomTo(zoom, corner.left, corner.top); // an unmeasured canvas (hidden): keep the corner
    },
    destroy() {
      observer?.disconnect();
      unmount();
    },
  };
}
