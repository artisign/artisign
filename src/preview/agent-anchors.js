// CHR-1342 — where an agent's avatar hangs on the Screens canvas and on the Board (design `agent-presence`,
// `agent-presence-stack`, `agent-presence-board`): at the top-left corner of the node it touched, else on the top edge of
// the frame or tile. The arithmetic is pure; app.js reads the boxes off the shell and the rendered documents.

import { bareNodeId } from "./comments.js";
import { WRITE_RERENDER_GRACE_MS } from "./activity.js";

/** The avatar is 20 px (`--size-presence`) wherever it hangs; the zoom never scales it. */
export const AVATAR_SIZE = 20;
/** The avatar sits above and a little left of the node's corner, so it never covers the node's own text. */
const NODE_DX = -5;
const NODE_DY = -26;
/** Whole screen: the group straddles the frame's top edge, this far from the right edge and from the write badge. */
const EDGE_GAP = 8;
/** Board tile without a node: the group sits on the card's top edge (its bottom flush with it), this far from the left corner. */
const TILE_DX = 12;
const TILE_DY = -AVATAR_SIZE + 1;

/**
 * Which node of the rendered screen an activity event stands for.
 * - `{ id }` — the event names a node and the document has it (the first one, when several);
 * - `{ id: null }` — the whole screen: a `write_html`, a call that names no node, or nodes that are no longer there once the write had time to render;
 * - `null` — not yet known: a write names a node the document does not have yet (the re-render is still on its way).
 * @param {object} event an activity event
 * @param {Document | null} doc the rendered document of the event's screen
 * @param {number} now
 * @returns {{ id: string | null } | null}
 */
export function resolveEventNode(event, doc, now) {
  if (event.tool === "write_html" || !doc) return { id: null };
  const ids = event.nodes.map((ref) => bareNodeId(ref));
  const found = ids.find((id) => doc.getElementById(id));
  if (found) return { id: found };
  if (ids.length > 0 && event.kind === "write" && now - event.at < WRITE_RERENDER_GRACE_MS) return null;
  return { id: null };
}

/**
 * The Screens canvas: the node's top-left corner at the zoom, or — without a node — the group straddling the frame's top edge,
 * its right end left of the write badge.
 * @param {{ left: number, top: number, width: number, height: number, scale: number }} box the frame in layer pixels, zoom applied
 * @param {{ left: number, top: number } | null} rect the node's rect inside the (unzoomed) screen document, null for the whole screen
 * @param {number} reserveRight what the write badge takes of the frame's right edge on screen, 0 without one
 * @returns {{ x: number, y: number, align: "start" | "end" }}
 */
export function canvasPoint(box, rect, reserveRight) {
  if (rect) return { x: box.left + rect.left * box.scale + NODE_DX, y: box.top + rect.top * box.scale + NODE_DY, align: "start" };
  return { x: box.left + box.width - reserveRight - EDGE_GAP, y: box.top - AVATAR_SIZE / 2, align: "end" };
}

/**
 * The Board: the node inside its tile (tile boxes are in board pixels, the zoom scales them; the avatar stays 20 px), else the tile's top edge.
 * @param {{ zoom: number }} geometry the Board's comment geometry
 * @param {{ x: number, y: number, width: number, naturalWidth: number }} tile
 * @param {{ left: number, top: number } | null} rect the node's rect inside the tile's document, null for the whole tile
 * @param {{ left: number, top: number }} card the tile's card, from the layer's origin in pixels
 * @returns {{ x: number, y: number, align: "start" }}
 */
export function boardPoint(geometry, tile, rect, card) {
  const scale = geometry.zoom / 100;
  if (rect) {
    const tileScale = tile.width / tile.naturalWidth;
    return { x: (tile.x + rect.left * tileScale) * scale + NODE_DX, y: (tile.y + rect.top * tileScale) * scale + NODE_DY, align: "start" };
  }
  return { x: card.left + TILE_DX, y: card.top + TILE_DY, align: "start" };
}

// --- CHR-1345 — the open mockup, the Use Cases view and the Design System view (design `agent-presence-mockups`, `-usecases`, `-design-system`) ---
// Plain DOM in the parent document (or, for a mockup's nodes, inside a column's frame): every rect is a viewport rect from
// getBoundingClientRect, `origin` the clip box of the view's agent layer (also a viewport rect), and the avatar stays 20 px at any zoom.

/** A card (the case header, a pool card, a Design System section): the group straddles the top edge at the card's left padding. */
const CARD_DX = 12;
const CARD_DY = -15;
/** A persona's or data object's line: the avatar sits after it, this far from the text. */
const INLINE_GAP = 4;

/** @typedef {{ left: number, top: number, width: number, height: number }} Box */

/** A viewport rect as a box in layer pixels. @param {Box} rect @param {{ left: number, top: number }} origin @returns {Box} */
export function boxIn(rect, origin) {
  return { left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height };
}

/**
 * A node inside a mockup column's frame, or — without a node — the variant frame's top edge: the same arithmetic as the Screens canvas, on the column's own rect (the zoom is the frame's on-screen width over its layout width).
 * @param {Box} frame the column's iframe, viewport pixels
 * @param {number} layoutWidth the iframe's own width before any zoom (offsetWidth)
 * @param {{ left: number, top: number } | null} rect the node's rect inside the frame's document, null for the whole variant
 * @param {{ left: number, top: number }} origin
 * @returns {{ x: number, y: number, align: "start" | "end" }}
 */
export function mockupPoint(frame, layoutWidth, rect, origin) {
  const scale = layoutWidth > 0 ? frame.width / layoutWidth : 1;
  return canvasPoint({ ...boxIn(frame, origin), scale }, rect, 0);
}

/** The straddle of a card's top edge (the case header, a pool card, the Design System's token card). @returns {{ x: number, y: number, align: "start" }} */
export function cardPoint(rect, origin) {
  const box = boxIn(rect, origin);
  return { x: box.left + CARD_DX, y: box.top + CARD_DY, align: "start" };
}

/** After the end of a line (a persona's or data object's, a Design System entry's name), centred on it. @returns {{ x: number, y: number, align: "start" }} */
export function inlinePoint(rect, origin) {
  const box = boxIn(rect, origin);
  return { x: box.left + box.width + INLINE_GAP, y: box.top + (box.height - AVATAR_SIZE) / 2, align: "start" };
}
