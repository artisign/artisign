// Use Cases tab — the zoom of the storyboard's flow (CHR-1307, design chr-1301: usecases-storyboard-long-flow) and the pan of the whole
// block on the free-moving canvas (CHR-1319, design chr-1329).
//
// The use case is one block (header, flow head, flow row, lanes, outcome) on the canvas layer of the window: no frame, no scroller,
// no clipping box. Pan moves the block with a translate; the layout inside it never changes. The pan runs through the shared canvas
// controller (canvas-input.js: left-drag, Space + drag, middle button, trackpad scroll), like Screens and the Board.
//
// A flow that does not fit the canvas at full card size opens at Fit: the whole flow (main steps, outcome and the branch lanes under
// their fork step) scales down until its width fits. A short flow opens at 100 %. The human can zoom by hand (the zoom pill, the
// keys, the wheel); from then on the zoom stays where they put it, also across a resize — only Fit (the pill's button) hands the
// decision back. The scale is a transform on the flow grid, so the lanes stay under their fork step by construction; the text is
// counter-scaled in CSS (--sb-zoom) so it never drops below a readable size, and the cards turn compact and, far out, drop their text.

import { createCanvasInput } from "./canvas-input.js";
import { MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT } from "./zoom-pill.js";

export const MIN_SCALE = MIN_ZOOM_PERCENT / 100;
export const MAX_SCALE = MAX_ZOOM_PERCENT / 100;
/** Below this scale the cards are compact: the action clamps to two lines, the via chip and the foot hide. */
export const COMPACT_BELOW = 0.75;
/** Below this scale the text would be unreadable even counter-scaled: the card keeps its number, avatar and shot. */
export const TINY_BELOW = 0.3;
// The text counter-scale makes the grid a little wider as it shrinks, so the fit is solved by a few passes.
const FIT_PASSES = 8;
// The branch lanes keep their full size on screen while the main flow shrinks (design usecases-storyboard-long-flow). When that would
// push Fit below READABLE_FIT (a narrow canvas, a right panel open), the lanes give up size step by step, never below the last entry.
const LANE_SCALES = [1, 0.85, 0.7];
const READABLE_FIT = 0.4;
// The zoom pill and the bottom margin of the window: the block is kept above them when an element is revealed (size.content-top-view-switch is the top, --shell-bottom here).
const BOTTOM_BAND = 80;

// The block may be panned far out of the window, but a strip of it stays reachable so it can never be lost.
const KEEP_VISIBLE = 120;

// Panels inside the block that scroll or select on their own (the World panel, the menus): the canvas leaves pointer and wheel there, like the comment layer on Screens and the Board.
const IGNORE_SELECTOR = ".sb-world, .sb-menu, #sb-variant-menu, [role=dialog]";

const clampScale = (scale) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/**
 * @param {{
 *   surfaceEl: HTMLElement,
 *   blockEl: HTMLElement,
 *   scrollEl: HTMLElement,
 *   zoomEl: HTMLElement,
 *   listEl: HTMLElement,
 *   manual?: "fit" | number | null,
 *   pan?: { x: number, y: number },
 *   onChange?: (state: { zoom: "fit" | number, scale: number, manual: "fit" | number | null }) => void,
 *   onPanChange?: (pan: { x: number, y: number }) => void,
 * }} args `surfaceEl` is the canvas (pointer and wheel listen there, the whole window), `blockEl` the use case block that pan moves, `scrollEl` the flow's box (its width is the width the flow may fill: the free area), `zoomEl` the box that takes the scaled size, `listEl` the flow grid that is scaled. `manual`: what the human chose earlier (null = nothing, the Fit decision is automatic). `pan`: where the human left the block (px from its start position).
 */
export function createFlowZoom({ surfaceEl, blockEl, scrollEl, zoomEl, listEl, manual: initial = null, pan: initialPan = { x: 0, y: 0 }, onChange, onPanChange }) {
  /** @type {"fit" | number | null} */
  let manual = initial;
  let scale = 1;
  let fitting = false;
  let offset = { x: initialPan.x, y: initialPan.y };

  /** Moves the block to `offset`, kept inside the canvas so a strip of it stays in the window. */
  function placeBlock() {
    const area = surfaceEl.getBoundingClientRect();
    if (area.width > 0 && area.height > 0) {
      const w = Math.max(blockEl.offsetWidth, blockEl.scrollWidth);
      const h = Math.max(blockEl.offsetHeight, blockEl.scrollHeight);
      const keepX = Math.min(KEEP_VISIBLE, w);
      const keepY = Math.min(KEEP_VISIBLE, h);
      offset = {
        x: Math.min(area.width - keepX - blockEl.offsetLeft, Math.max(keepX - w - blockEl.offsetLeft, offset.x)),
        y: Math.min(area.height - keepY - blockEl.offsetTop, Math.max(keepY - h - blockEl.offsetTop, offset.y)),
      };
    }
    const x = Math.round(offset.x);
    const y = Math.round(offset.y);
    blockEl.style.transform = x === 0 && y === 0 ? "" : `translate(${x}px, ${y}px)`;
  }
  placeBlock();

  const padX = () => {
    const style = getComputedStyle(scrollEl);
    return (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  };

  /** Applies a scale to the grid; the wrapper takes the grid's scaled size so the scroller scrolls the real extent. */
  function paint(next, lane = 1) {
    listEl.style.setProperty("--sb-zoom", String(next));
    listEl.style.setProperty("--sb-lane", String(lane));
    listEl.style.transform = next === 1 ? "" : `scale(${next})`;
    listEl.dataset.size = next < TINY_BELOW ? "tiny" : next < COMPACT_BELOW ? "compact" : "full";
    listEl.dataset.scaled = String(next < 1);
  }
  function size(next) {
    zoomEl.style.width = `${Math.ceil(listEl.scrollWidth * next)}px`;
    zoomEl.style.height = `${Math.ceil(listEl.scrollHeight * next)}px`;
  }

  const state = () => ({ zoom: fitting ? "fit" : scale, scale, manual });

  /** The largest scale (at most 1) at which the grid fits `available` px with the lanes at `lane`. */
  function solve(lane, available) {
    paint(1, lane);
    const natural = listEl.scrollWidth;
    let fit = natural > available ? clampScale(available / natural) : 1;
    for (let pass = 0; pass < FIT_PASSES && fit < 1; pass++) {
      paint(fit, lane);
      const width = listEl.scrollWidth * fit;
      if (width <= available + 0.5) break;
      fit = clampScale(available / listEl.scrollWidth);
    }
    return fit;
  }

  /** Decides and paints the scale. A hidden or unmeasured canvas (width 0) keeps what it had. */
  function layout() {
    const available = scrollEl.clientWidth - padX();
    if (typeof manual === "number") {
      scale = clampScale(manual);
      fitting = false;
      paint(scale);
    } else {
      if (available <= 0) return;
      let fit = 1;
      let lane = 1;
      for (const candidate of LANE_SCALES) {
        lane = candidate;
        fit = solve(candidate, available);
        if (fit >= READABLE_FIT) break;
      }
      paint(fit, lane);
      scale = fit;
      fitting = manual === "fit" || fit < 1;
    }
    size(scale);
  }

  const notify = () => onChange?.(state());

  /** Moves the block by a delta. Says nothing about Fit: automatic moves (a reveal, the shift of a zoom) use this. */
  function move(dx, dy) {
    if (dx === 0 && dy === 0) return;
    offset = { x: offset.x + dx, y: offset.y + dy };
    placeBlock();
    onPanChange?.({ ...offset });
  }

  /** Pan by hand: the whole block follows the pointer. Only a human pan (or zoom) turns Fit off; the scale stays where it is. */
  const pan = (dx, dy) => {
    if (dx === 0 && dy === 0) return;
    if (fitting && manual !== scale) {
      manual = scale;
      fitting = false;
      notify();
    }
    move(dx, dy);
  };

  /** Zooms by hand around a client point (kept in place): the wheel, a pinch. */
  function zoomAt(factor, clientX, clientY) {
    const before = listEl.getBoundingClientRect();
    const old = scale;
    manual = clampScale(old * factor);
    layout();
    notify();
    if (scale === old || !(old > 0)) return;
    const after = listEl.getBoundingClientRect();
    const x = clientX - after.left - ((clientX - before.left) / old) * scale;
    const y = clientY - after.top - ((clientY - before.top) / old) * scale;
    move(x, y); // the zoom itself already took Fit off
  }

  /** Pans the least that brings an element into the free area of the canvas (the block's own width, below the view switch, above the zoom pill). */
  function reveal(el) {
    refit(); // the free area may have just changed (a pane opened): Fit follows it first, then the card is placed in the new area. Fit stays on.
    const area = surfaceEl.getBoundingClientRect();
    if (!(area.width > 0)) return;
    const left = area.left + blockEl.offsetLeft;
    const right = left + blockEl.offsetWidth;
    const top = area.top + blockEl.offsetTop;
    const bottom = area.bottom - BOTTOM_BAND;
    const rect = el.getBoundingClientRect();
    const dx = rect.left < left ? left - rect.left : rect.right > right ? Math.max(left - rect.left, right - rect.right) : 0;
    const dy = rect.top < top ? top - rect.top : rect.bottom > bottom ? Math.max(top - rect.top, bottom - rect.bottom) : 0;
    move(dx, dy);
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
  const unmount = input.mount();

  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => refit()) : null;
  observer?.observe(scrollEl);

  /** Recomputes the scale for the canvas as it is now; a zoom the human chose stays. */
  function refit() {
    const before = state();
    layout();
    const after = state();
    if (before.zoom !== after.zoom || before.scale !== after.scale) notify();
  }

  return {
    state,
    refit,
    zoomAt,
    reveal,
    /** @param {"fit" | number} zoom what the pill, a key or a preset asks for (a scale, 1 = 100 %) */
    set(zoom) {
      manual = zoom === "fit" ? "fit" : clampScale(zoom);
      layout();
      if (zoom === "fit") {
        offset = { x: 0, y: 0 }; // Fit frames the block at its start position
        placeBlock();
        onPanChange?.({ ...offset });
      }
      notify();
    },
    destroy() {
      observer?.disconnect();
      unmount();
    },
  };
}
