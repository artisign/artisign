// CHR-1263 — where the comment controller (comment-canvas.js) works: a host
// names the overlay layer in the PARENT document, the scroll pane, the stage
// that holds the banner and the toolbar, and the frames — the documents
// comments attach to. A screen has one frame, a mockup one per variant.
//
// Boxes are in layer coordinates: pixels from the layer's top-left, already
// scaled by the frame's zoom; the controller multiplies an element's own
// (unscaled) rect by `scale` and adds the frame's offset.
//
// Optional flags: `pins: false` — the host draws the pins itself; `reanchor:
// false` — no pick-an-element flow; `noun` — what a frame is called in a
// sentence (default "variant"); `numberPerFrame` — a thread is numbered among
// its own frame's; `lockedHint` — what the popover says where writing is off.
// A card host (CHR-1328, the Use Cases views) adds: `cards` — the words say "card";
// `domId` — a thread's node id is its anchor ref as stored; `nodeLabel` — a readable
// name for an anchor; `pinSpot` — where the pin of a card sits; `dots` — far out,
// one count dot per card replaces the pins; and per frame `whole` — the box that
// stands for "the whole frame" (where a detached pin hangs).

import { commentTarget, mockupCommentTarget } from "./comment-canvas.js";
import { TOOL_MIN_ZOOM } from "./board.js";
import { tileScale } from "./tile-hit.js";

/**
 * @typedef {{ left: number, top: number, right: number, bottom: number }} Rect
 * @typedef {{
 *   key: string | null,
 *   label: string | null,
 *   getDoc: () => Document | null,
 *   box: () => { left: number, top: number, width: number, height: number, scale: number } | null,
 *   pick: (target: EventTarget | null, doc: Document) => { el: Element | null, id: string | null } | null,
 *   hoverLabel: (hit: { el: Element | null, id: string | null }) => string,
 *   whole?: () => { left: number, top: number, width: number, height: number, scale: number } | null,
 * }} CommentFrame
 * @typedef {{
 *   layerEl: HTMLElement,
 *   stageEl: HTMLElement,
 *   placement?: "top" | "bottom",
 *   modeText?: string,
 *   pins?: boolean,
 *   reanchor?: boolean,
 *   noun?: string,
 *   numberPerFrame?: boolean,
 *   lockedHint?: string,
 *   cards?: boolean,
 *   domId?: (nodeId: string | null) => string | null,
 *   nodeLabel?: (ref: string) => string,
 *   pinSpot?: (box: Rect, index: number, domId: string | null) => { x: number, y: number },
 *   dots?: () => boolean,
 *   frames: () => CommentFrame[],
 *   view: () => Rect,
 * }} CommentHost
 */

/**
 * The single-screen canvas: the layer sits in #canvas's scrolled content box,
 * and the one frame is the screen holder (its offset and zoom come from the
 * holder's own style, set by canvas.js).
 * @param {{ canvasEl: HTMLElement, holderEl: HTMLElement, layerEl: HTMLElement, stageEl: HTMLElement, getDoc: () => Document | null }} deps
 * @returns {CommentHost}
 */
export function createScreenHost({ canvasEl, holderEl, layerEl, stageEl, getDoc }) {
  /** @type {CommentFrame} */
  const frame = {
    key: null,
    label: null,
    getDoc,
    box() {
      const scale = Number.parseFloat(holderEl.style.getPropertyValue("--zoom")) || 1;
      return {
        left: Number.parseFloat(holderEl.style.left) || 0,
        top: Number.parseFloat(holderEl.style.top) || 0,
        width: (Number.parseFloat(holderEl.style.width) || holderEl.offsetWidth) * scale,
        height: (Number.parseFloat(holderEl.style.height) || holderEl.offsetHeight) * scale,
        scale,
      };
    },
    pick: (target, doc) => commentTarget(doc, target),
    hoverLabel: (hit) => (hit.el === getDoc()?.body.firstElementChild ? "screen" : (hit.el?.id ?? "screen")),
  };
  return {
    layerEl,
    stageEl,
    frames: () => [frame],
    view: () => ({
      left: canvasEl.scrollLeft,
      top: canvasEl.scrollTop,
      right: canvasEl.scrollLeft + canvasEl.clientWidth,
      bottom: canvasEl.scrollTop + canvasEl.clientHeight,
    }),
  };
}

/**
 * The mockup columns: the layer covers the stage (#main), clipped to it, so
 * pins follow the scrolled and zoomed row through each iframe's own screen
 * rect. One frame per variant column, in column order.
 * @param {{ layerEl: HTMLElement, stageEl: HTMLElement, getColumns: () => { variantId: string, letter: string, iframe: HTMLIFrameElement }[] }} deps
 * @returns {CommentHost}
 */
export function createMockupHost({ layerEl, stageEl, getColumns }) {
  return {
    layerEl,
    stageEl,
    placement: "bottom",
    modeText: "Comment mode: click an element in any variant to start a thread",
    frames: () =>
      getColumns().map(({ variantId, letter, iframe }) => ({
        key: variantId,
        label: letter,
        getDoc: () => iframe.contentDocument,
        box() {
          const r = iframe.getBoundingClientRect();
          const origin = layerEl.getBoundingClientRect();
          return { left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height, scale: r.width / (iframe.offsetWidth || r.width || 1) };
        },
        pick: (target) => mockupCommentTarget(target),
        hoverLabel: (hit) => `${letter} · ${hit.id ?? "variant"}`,
      })),
    view() {
      const r = layerEl.getBoundingClientRect();
      return { left: 0, top: 0, right: r.width, bottom: r.height };
    },
  };
}

/**
 * The Board: the layer covers the board view, clipped to it, and every tile is a frame keyed by its screen. The pins are board-comments.js's (in the scrolled canvas); this host only serves the popover, the new-thread composer and the hover outline, and places them from each tile iframe's on-screen rect, so they follow pan, zoom and any padding of the surface.
 * @param {{ layerEl: HTMLElement, stageEl: HTMLElement, getFrames: () => import("./tile-hit.js").TileFrame[], getZoom: () => number }} deps
 * @returns {CommentHost}
 */
export function createBoardHost({ layerEl, stageEl, getFrames, getZoom }) {
  return {
    layerEl,
    stageEl,
    pins: false,
    reanchor: false,
    noun: "screen",
    numberPerFrame: true,
    lockedHint: "Zoom in to comment",
    // Below the zoom limit writing is off, and the banner says why instead of inviting a click.
    get modeText() {
      return getZoom() < TOOL_MIN_ZOOM ? "Zoom in to comment" : "Comment mode: click an element to start a thread";
    },
    frames: () =>
      getFrames().map((frame) => ({
        key: frame.screen,
        label: frame.screen,
        getDoc: frame.doc,
        box() {
          const r = frame.rect();
          const origin = layerEl.getBoundingClientRect();
          return { left: r.left - origin.left, top: r.top - origin.top, width: r.width, height: r.height, scale: tileScale(frame) };
        },
        pick: (target, doc) => commentTarget(doc, target),
        hoverLabel: (hit) => `${frame.screen} · ${hit.id ?? "screen"}`,
      })),
    view() {
      const r = layerEl.getBoundingClientRect();
      return { left: 0, top: 0, right: r.width, bottom: r.height };
    },
  };
}

/**
 * The Use Cases views (CHR-1328): the cards are elements of the PARENT document (the storyboard, the pool pages), so the frame's "document" is a lookup from a card's anchor ref to its element, and `box()` is the layer's own offset — `getBoundingClientRect()` of the real card minus the layer's origin lands in layer coordinates (scale 1: the canvas transform is already in the rect). A thread's `node_id` is the anchor ref as stored; the ref is the "id" the controller keeps.
 * @param {{
 *   layerEl: HTMLElement,
 *   stageEl: HTMLElement,
 *   findCard: (anchor: string) => Element | null,
 *   labelOf: (anchor: string) => string,
 *   headerEl: () => Element | null,
 *   dots: () => boolean,
 *   freeRight?: () => number | null,
 *   freeTop?: () => number | null,
 *   modeText?: string,
 * }} deps `findCard`: the card of an anchor in what is on screen; `labelOf`: its readable name ("Step 2 · System"); `headerEl`: the part of the view a detached pin hangs off (the case header, the pool header); `dots`: the view is zoomed far out; `freeRight`: the window x where the right column starts (the view runs under it, a popover must not); `freeTop`: the window y below the top bar and the view switch
 * @returns {CommentHost}
 */
export function createCardHost({ layerEl, stageEl, findCard, labelOf, headerEl, dots, freeRight = () => null, freeTop = () => null, modeText = "Comment mode: click a card to start a thread" }) {
  const origin = () => layerEl.getBoundingClientRect();
  /** @type {CommentFrame} */
  const frame = {
    key: null,
    label: null,
    getDoc: () => /** @type {Document} */ (/** @type {unknown} */ ({ getElementById: (anchor) => findCard(anchor) })),
    box() {
      const o = origin();
      return { left: -o.left, top: -o.top, width: o.width, height: o.height, scale: 1 };
    },
    whole() {
      const o = origin();
      const r = headerEl()?.getBoundingClientRect();
      return r ? { left: r.left - o.left, top: r.top - o.top, width: r.width, height: r.height, scale: 1 } : { left: 0, top: 0, width: o.width, height: o.height, scale: 1 };
    },
    pick: () => null, // the controller is fed by usecases-comments.js's own pointer listeners
    hoverLabel: (hit) => (hit.id ? labelOf(hit.id) : ""),
  };
  return {
    layerEl,
    stageEl,
    cards: true,
    modeText,
    noun: "view",
    domId: (nodeId) => nodeId,
    nodeLabel: labelOf,
    dots,
    // 24 px pin centred on the card's top-right corner, more threads in a line leftward 28 px apart; a table row takes it inside its trailing end, vertically centred.
    pinSpot(box, index, domId) {
      if (domId && /^(entity|relationship_type):/.test(domId)) {
        const el = findCard(domId);
        const region = el?.closest(".uc-ps-table")?.getBoundingClientRect();
        const clip = region ? region.right - origin().left : box.right;
        return { x: Math.min(box.right, clip) - 20 - index * 28, y: (box.top + box.bottom) / 2 };
      }
      return { x: box.right - index * 28, y: box.top };
    },
    frames: () => [frame],
    view() {
      const r = origin();
      const edge = freeRight();
      const top = freeTop();
      return { left: 0, top: top === null ? 0 : Math.max(0, top - r.top),  right: edge === null ? r.width : Math.min(r.width, edge - r.left - 8), bottom: r.height };
    },
  };
}
