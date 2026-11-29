// Use Cases tab — the zoom of the storyboard's flow (CHR-1307, design chr-1301: usecases-storyboard-long-flow, zoom-pill `hint` / `fit-on-hint`).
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

const clampScale = (scale) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/**
 * @param {{
 *   sectionEl: HTMLElement,
 *   scrollEl: HTMLElement,
 *   zoomEl: HTMLElement,
 *   listEl: HTMLElement,
 *   manual?: "fit" | number | null,
 *   onChange?: (state: { zoom: "fit" | number, scale: number, manual: "fit" | number | null }) => void,
 * }} args `sectionEl` is the flow area (pan and wheel listen there), `scrollEl` the scroller, `zoomEl` the box that takes the scaled size, `listEl` the flow grid that is scaled. `manual`: what the human chose earlier (null = nothing, the Fit decision is automatic).
 */
export function createFlowZoom({ sectionEl, scrollEl, zoomEl, listEl, manual: initial = null, onChange }) {
  /** @type {"fit" | number | null} */
  let manual = initial;
  let scale = 1;
  let fitting = false;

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

  /** Pan: the scroller moves sideways, the nearest vertical scroller up and down (the flow sits in the page of the case). */
  function scrollParentY() {
    for (let el = scrollEl.parentElement; el; el = el.parentElement) {
      const { overflowY } = getComputedStyle(el);
      if ((overflowY === "auto" || overflowY === "scroll") && el.scrollHeight > el.clientHeight) return el;
    }
    return null;
  }
  const pan = (dx, dy) => {
    scrollEl.scrollLeft -= dx;
    const y = scrollParentY();
    if (y) y.scrollTop -= dy;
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
    scrollEl.scrollLeft -= x;
    const parent = scrollParentY();
    if (parent) parent.scrollTop -= y;
  }

  const input = createCanvasInput({
    surfaceEl: sectionEl,
    isToolActive: () => false,
    canHandle: () => sectionEl.isConnected && scrollEl.clientWidth > 0,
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
    /** @param {"fit" | number} zoom what the pill, a key or a preset asks for (a scale, 1 = 100 %) */
    set(zoom) {
      manual = zoom === "fit" ? "fit" : clampScale(zoom);
      if (zoom === "fit") scrollEl.scrollLeft = 0;
      layout();
      notify();
    },
    destroy() {
      observer?.disconnect();
      unmount();
    },
  };
}
