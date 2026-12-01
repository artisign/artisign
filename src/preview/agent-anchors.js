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
