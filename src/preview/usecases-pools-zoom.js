// Use Cases tab — pan, zoom and Fit of the pools (Personas, World, Data objects) on the free-moving canvas (CHR-1326; design chr-1329).
//
// A pool page (the header section, the dimension band or starting world, and the card grid or tables) is one block on the canvas layer of the
// window: no frame, no inner scroller. Pan and zoom are one transform on the block, `translate(pan) scale(zoom)` around its top left corner,
// so the layout inside it never changes (same width at every zoom, the long-text rules of CHR-1325 hold). Pointer, wheel, pinch and
// Space/middle-button pan run through the shared canvas controller (canvas-input.js); the pill and the keys through `set()`; limits (5-200 %)
// are the pill's, as in the use case (usecases-storyboard-zoom.js, which this follows without sharing code: the use case's counter-scaled
// text and branch lanes have no counterpart here).
//
// A pool opens at 100 % at its start position. Fit frames the whole block inside the free area (the block's own width, below the view switch,
// above the zoom pill), centred on the axis that has room left. The human zooms or pans by hand; from then on the view stays where they put
// it, also across a resize and a redraw: only Fit (the pill's button) hands the decision back. Each pool keeps its own zoom and pan for the
// session; switching between the pools returns to where each was left.

import { createCanvasInput, anchoredPosition } from "./canvas-input.js";
import { MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT } from "./zoom-pill.js";

export const MIN_SCALE = MIN_ZOOM_PERCENT / 100;
export const MAX_SCALE = MAX_ZOOM_PERCENT / 100;
// The block may be panned far out of the window, but a strip of it stays reachable so it can never be lost.
const KEEP_VISIBLE = 120;
// The bottom of the free area: the zoom pill (18 px from the window's bottom, 40 px high) and a 16 px margin above it.
const BOTTOM_BAND = 74;
// Shell controls inside the surface that keep their own pointer and wheel: the nav card and the menus. The tables that scroll sideways are not
// among them: only a sideways scroll over a table that can scroll stays with it (see `keepTableScroll`); a pinch, Ctrl/Cmd + wheel, a vertical
// scroll and a drag over a table belong to the canvas, so the browser's page zoom never happens over a pool.
const IGNORE_SELECTOR = ".uc-pool-nav, .uc-menu, [role=menu], [role=dialog], #usecases-comment-layer *"; // the last one: a comment's pin, count dot and popover (CHR-1328) are not the canvas

const clampScale = (scale) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/**
 * @param {{
 *   surfaceEl: HTMLElement,
 *   onChange?: () => void,
 * }} args `surfaceEl` is the canvas (the whole Use Cases view: pointer and wheel listen there). `onChange` fires when the zoom state the pill shows changes.
 */
export function createPoolsZoom({ surfaceEl, onChange }) {
  /** @type {Map<string, { manual: "fit" | number | null, offset: { x: number, y: number }, scale: number, fitting: boolean }>} */
  const views = new Map();
  /** @type {string} */
  let section = "";
  /** @type {HTMLElement | null} */
  let blockEl = null;

  const view = () => {
    if (!views.has(section)) views.set(section, { manual: null, offset: { x: 0, y: 0 }, scale: 1, fitting: false });
    return /** @type {NonNullable<ReturnType<typeof views.get>>} */ (views.get(section));
  };

  /** The free area in client coordinates: the block's own width, from its start line down to above the zoom pill. */
  function freeArea() {
    if (!blockEl) return { left: 0, right: 0, top: 0, bottom: 0, known: false };
    const area = surfaceEl.getBoundingClientRect();
    const left = area.left + blockEl.offsetLeft;
    const top = area.top + blockEl.offsetTop;
    return { left, right: left + blockEl.offsetWidth, top, bottom: area.bottom - BOTTOM_BAND, known: area.width > 0 && area.height > 0 && blockEl.offsetWidth > 0 };
  }

  /** The block's natural (unscaled) extent. */
  const naturalSize = () => (blockEl ? { w: Math.max(blockEl.offsetWidth, blockEl.scrollWidth), h: Math.max(blockEl.offsetHeight, blockEl.scrollHeight) } : { w: 0, h: 0 });

  /** Puts the block at the view's offset and scale; the offset is kept inside the canvas so a strip of the block stays in the window. */
  function place() {
    if (!blockEl) return;
    const v = view();
    const area = surfaceEl.getBoundingClientRect();
    if (area.width > 0 && area.height > 0) {
      const { w, h } = naturalSize();
      const drawnW = w * v.scale;
      const drawnH = h * v.scale;
      const keepX = Math.min(KEEP_VISIBLE, drawnW);
      const keepY = Math.min(KEEP_VISIBLE, drawnH);
      v.offset = {
        x: Math.min(area.width - keepX - blockEl.offsetLeft, Math.max(keepX - drawnW - blockEl.offsetLeft, v.offset.x)),
        y: Math.min(area.height - keepY - blockEl.offsetTop, Math.max(keepY - drawnH - blockEl.offsetTop, v.offset.y)),
      };
    }
    const x = Math.round(v.offset.x);
    const y = Math.round(v.offset.y);
    blockEl.style.transformOrigin = "0 0";
    blockEl.style.transform = [x !== 0 || y !== 0 ? `translate(${x}px, ${y}px)` : "", v.scale !== 1 ? `scale(${v.scale})` : ""].filter(Boolean).join(" ");
  }

  const state = () => {
    const v = view();
    return { zoom: v.fitting ? "fit" : v.scale, scale: v.scale, manual: v.manual };
  };
  const notify = () => onChange?.();

  /** The scale that frames the whole block in the free area (1 at most), and where it then sits. */
  function fitPlan() {
    const area = freeArea();
    const { w, h } = naturalSize();
    if (!area.known || w <= 0 || h <= 0) return { scale: 1, offset: { x: 0, y: 0 } };
    const availW = area.right - area.left;
    const availH = area.bottom - area.top;
    const scale = clampScale(Math.min(1, availW / w, availH > 0 ? availH / h : 1));
    if (scale >= 1) return { scale: 1, offset: { x: 0, y: 0 } };
    return { scale, offset: { x: Math.max(0, (availW - w * scale) / 2), y: Math.max(0, (availH - h * scale) / 2) } };
  }

  /** Decides and paints the scale for the pool on show: a number the human chose, Fit, or 100 % at the start position. */
  function layout() {
    if (!blockEl) return;
    const v = view();
    if (typeof v.manual === "number") {
      v.scale = clampScale(v.manual);
      v.fitting = false;
    } else if (v.manual === "fit") {
      const plan = fitPlan();
      v.scale = plan.scale;
      v.offset = plan.offset;
      v.fitting = true;
    } else {
      v.scale = 1;
      v.offset = { x: 0, y: 0 };
      v.fitting = false;
    }
    place();
  }

  /** Moves the block by a delta. Says nothing about Fit: automatic moves (the shift of a zoom) use this. */
  function move(dx, dy) {
    if (dx === 0 && dy === 0) return;
    const v = view();
    v.offset = { x: v.offset.x + dx, y: v.offset.y + dy };
    place();
  }

  /** Pan by hand: the block follows the pointer. A pan by hand pins the view where it is: Fit goes off, and the view no longer follows the canvas. Fit (the pill) hands the decision back. */
  const pan = (dx, dy) => {
    if ((dx === 0 && dy === 0) || !blockEl) return;
    const v = view();
    if (typeof v.manual !== "number") {
      v.manual = v.scale;
      v.fitting = false;
      notify();
    }
    move(dx, dy);
  };

  /** Zooms to `next` around a client point that stays where it is. */
  function zoomTo(next, clientX, clientY) {
    if (!blockEl) return;
    const v = view();
    const before = blockEl.getBoundingClientRect();
    const old = v.scale;
    v.manual = clampScale(next);
    layout();
    notify();
    if (v.scale === old || !(old > 0)) return;
    const left = anchoredPosition({ pointer: clientX, position: before.left, oldScale: old, newScale: v.scale });
    const top = anchoredPosition({ pointer: clientY, position: before.top, oldScale: old, newScale: v.scale });
    move(left - before.left, top - before.top);
  }

  /** A sideways scroll over a table that can scroll sideways scrolls the table: it never reaches the canvas controller (which would pan). */
  const keepTableScroll = (evt) => {
    if (evt.ctrlKey || evt.metaKey || Math.abs(evt.deltaX) <= Math.abs(evt.deltaY)) return;
    const table = evt.target instanceof Element ? evt.target.closest(".uc-ps-table") : null;
    if (table && table.scrollWidth > table.clientWidth) evt.stopPropagation();
  };
  surfaceEl.addEventListener("wheel", keepTableScroll, { capture: true, passive: true });

  const input = createCanvasInput({
    surfaceEl,
    isToolActive: () => false,
    canHandle: () => blockEl !== null && blockEl.isConnected && surfaceEl.clientWidth > 0 && blockEl.offsetWidth > 0,
    ignoreSelector: IGNORE_SELECTOR,
    onPan: pan,
    onWheelPan: pan,
    onZoom: (factor, x, y) => zoomTo(view().scale * factor, x, y),
  });
  const unmount = input.mount();

  /** Recomputes the scale for the canvas as it is now; a zoom the human chose stays. */
  function refit() {
    const before = state();
    layout();
    const after = state();
    if (before.zoom !== after.zoom || before.scale !== after.scale) notify();
  }

  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => refit()) : null;
  observer?.observe(surfaceEl);

  return {
    /** The zoom the pill shows for the pool on show; null while no pool page is on screen. */
    state: () => (blockEl && blockEl.isConnected ? state() : null),
    /** A pool page was drawn (or redrawn): the block that pan and zoom move now. Each pool keeps its own zoom and pan across redraws and tab switches. */
    attach(nextSection, nextBlock) {
      section = nextSection;
      blockEl = nextBlock;
      layout();
      notify();
    },
    /** No pool page is on screen (the case, a load problem, the tab is hidden). */
    detach() {
      if (blockEl === null) return;
      blockEl = null;
      notify();
    },
    refit,
    zoomAt: (factor, x, y) => zoomTo(view().scale * factor, x, y),
    /** @param {"fit" | number} zoom what the pill, a key or a preset asks for (a scale, 1 = 100 %); a scale zooms around the centre of the free area */
    set(zoom) {
      if (!blockEl) return;
      const v = view();
      if (zoom === "fit") {
        v.manual = "fit";
        layout();
        notify();
        return;
      }
      const area = freeArea();
      const corner = blockEl.getBoundingClientRect();
      if (area.known) zoomTo(zoom, (area.left + area.right) / 2, (area.top + area.bottom) / 2);
      else zoomTo(zoom, corner.left, corner.top); // an unmeasured canvas (hidden): keep the corner
    },
    /** Forget every pool's zoom and pan (a project switch): each pool opens at 100 % at its start position again. */
    reset() {
      views.clear();
      blockEl = null;
      notify();
    },
    /** Pans the least that brings an element into the free area of the canvas (a card or row reached by the keyboard: nothing scrolls any more). Fit stays on. */
    reveal(el) {
      if (!blockEl) return;
      const area = freeArea();
      if (!area.known) return;
      const v = view();
      if (v.manual === null) v.manual = v.scale; // moved by the keyboard: the view stays where it is now, a redraw or a resize does not put it back
      const rect = el.getBoundingClientRect();
      const dx = rect.left < area.left ? area.left - rect.left : rect.right > area.right ? Math.max(area.left - rect.left, area.right - rect.right) : 0;
      const dy = rect.top < area.top ? area.top - rect.top : rect.bottom > area.bottom ? Math.max(area.top - rect.top, area.bottom - rect.bottom) : 0;
      move(dx, dy);
    },
    /** Brings a card to the middle of the free area at 100 %, or at the zoom the human is already at when that is larger (a comment's card, CHR-1328). One jump, no animation. */
    focusOn(el) {
      if (!blockEl) return;
      const area = freeArea();
      if (!area.known) return;
      const v = view();
      const before = el.getBoundingClientRect();
      if (v.scale < 1) zoomTo(1, before.left + before.width / 2, before.top + before.height / 2);
      else if (typeof v.manual !== "number") {
        v.manual = v.scale;
        v.fitting = false;
        notify();
      }
      const rect = el.getBoundingClientRect();
      move((area.left + area.right) / 2 - (rect.left + rect.width / 2), (area.top + area.bottom) / 2 - (rect.top + rect.height / 2));
    },
    destroy() {
      surfaceEl.removeEventListener("wheel", keepTableScroll, true);
      observer?.disconnect();
      unmount();
    },
  };
}
