// CHR-1342 — where avatars hang: which node an event stands for, and the arithmetic for the canvas and the Board.
import { describe, it, expect } from "vitest";
import { WRITE_RERENDER_GRACE_MS } from "./activity.js";
import { AVATAR_SIZE, resolveEventNode, canvasPoint, boardPoint, boxIn, mockupPoint, cardPoint, inlinePoint } from "./agent-anchors.js";

const docWith = (...ids) => ({ getElementById: (id) => (ids.includes(id) ? {} : null) });
const event = (over) => ({ tool: "get_node", kind: "read", ok: true, target: { kind: "screen", name: "home" }, nodes: [], at: 1000, ...over });

describe("resolveEventNode", () => {
  it("is the node the event names, when the document has it (the first of several)", () => {
    expect(resolveEventNode(event({ nodes: ["home.btn"] }), docWith("btn"), 1100)).toEqual({ id: "btn" });
    expect(resolveEventNode(event({ nodes: ["home.gone", "home.card", "home.btn"] }), docWith("btn", "card"), 1100)).toEqual({ id: "card" });
  });

  it("is the whole screen for a call without a node, and for a write_html", () => {
    expect(resolveEventNode(event({ tool: "get_screen" }), docWith("btn"), 1100)).toEqual({ id: null });
    expect(resolveEventNode(event({ tool: "write_html", kind: "write", nodes: ["home.root"] }), docWith("root"), 1100)).toEqual({ id: null });
  });

  it("waits for a write's node that the document does not have yet, then falls back to the whole screen", () => {
    const write = event({ tool: "patch_html", kind: "write", nodes: ["home.new"] });
    expect(resolveEventNode(write, docWith("btn"), 1000 + WRITE_RERENDER_GRACE_MS - 1)).toBeNull();
    expect(resolveEventNode(write, docWith("btn"), 1000 + WRITE_RERENDER_GRACE_MS)).toEqual({ id: null });
  });

  it("does not wait for a read of a node that is not there", () => {
    expect(resolveEventNode(event({ nodes: ["home.gone"] }), docWith("btn"), 1100)).toEqual({ id: null });
  });
});

describe("canvasPoint", () => {
  const box = { left: 100, top: 200, width: 450, height: 300, scale: 0.5 };

  it("hangs at the node's top-left corner at the zoom, above and a little left of it", () => {
    expect(canvasPoint(box, { left: 40, top: 60 }, 0)).toEqual({ x: 100 + 20 - 5, y: 200 + 30 - 26, align: "start" });
  });

  it("straddles the frame's top edge for a call without a node, its right end left of the write badge", () => {
    expect(canvasPoint(box, null, 0)).toEqual({ x: 100 + 450 - 8, y: 200 - AVATAR_SIZE / 2, align: "end" });
    expect(canvasPoint(box, null, 60).x).toBe(100 + 450 - 60 - 8);
  });
});

describe("boardPoint", () => {
  const geometry = { zoom: 50 };
  const tile = { x: 200, y: 400, width: 300, naturalWidth: 600 };

  it("hangs at the node inside the tile, scaled with the tile and the board zoom; the avatar itself is not scaled", () => {
    // the node at (40, 80) of the 600 px wide document: the tile shows it at half size, the board at half again
    expect(boardPoint(geometry, tile, { left: 40, top: 80 }, { left: 0, top: 0 })).toEqual({ x: (200 + 20) * 0.5 - 5, y: (400 + 40) * 0.5 - 26, align: "start" });
  });

  it("sits on the card's top edge for a call without a node, its bottom flush with it", () => {
    const point = boardPoint(geometry, tile, null, { left: 90, top: 300 });
    expect(point.x).toBe(102);
    expect(point.y + AVATAR_SIZE).toBe(301);
  });
});

describe("the views of CHR-1345", () => {
  const origin = { left: 10, top: 20 };

  it("boxIn measures a viewport rect from the layer's origin", () => {
    expect(boxIn({ left: 110, top: 220, width: 30, height: 40 }, origin)).toEqual({ left: 100, top: 200, width: 30, height: 40 });
  });

  it("a node in a mockup's column: the frame's own zoom (on-screen over layout width) scales the node's rect; the avatar stays 20 px", () => {
    const frame = { left: 110, top: 120, width: 180, height: 120 }; // a 360 px wide variant at 50 %
    expect(mockupPoint(frame, 360, { left: 40, top: 60 }, origin)).toEqual({ x: 100 + 20 - 5, y: 100 + 30 - 26, align: "start" });
  });

  it("a whole variant straddles the frame's top edge, its right end 8 px in", () => {
    const frame = { left: 110, top: 120, width: 180, height: 120 };
    expect(mockupPoint(frame, 360, null, origin)).toEqual({ x: 100 + 180 - 8, y: 100 - AVATAR_SIZE / 2, align: "end" });
  });

  it("a frame without a layout width (not laid out yet) is not scaled", () => {
    expect(mockupPoint({ left: 10, top: 20, width: 0, height: 0 }, 0, { left: 7, top: 9 }, origin).x).toBe(7 - 5);
  });

  it("a card (the case header, a pool card, the token card) is straddled on its top edge at its left padding", () => {
    expect(cardPoint({ left: 110, top: 220, width: 500, height: 100 }, origin)).toEqual({ x: 100 + 12, y: 200 - 15, align: "start" });
  });

  it("a line (a persona's, a data object's, an entry's name) gets the avatar after its end, centred on it", () => {
    expect(inlinePoint({ left: 110, top: 220, width: 60, height: 16 }, origin)).toEqual({ x: 100 + 60 + 4, y: 200 + (16 - AVATAR_SIZE) / 2, align: "start" });
  });
});
