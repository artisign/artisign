// @vitest-environment jsdom
//
// CHR-1364 — picking a screen in the side pane focuses its tile on the Board: selected, and panned (zoomed only when needed) into the centre; a tile that is fully visible only gets selected. jsdom has no layout, so the surface size is stubbed and tiles fall back to the default phone size (390 x 844).
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("./api.js", () => ({ fetchRender: vi.fn(async (screen) => ({ ok: true, html: `<div id="r">${screen}</div>` })) }));

import { createBoardView } from "./board-view.js";

const screens = ["a", "b", "c", "d", "e", "f"].map((name) => ({ name, tags: [] }));
const names = screens.map((s) => s.name);

async function setup({ width = 1200, height = 900, zoom = 100 } = {}) {
  document.body.innerHTML = '<div id="surface"><div id="canvas"><div id="inner"><div id="tiles"></div><svg id="edges"></svg></div></div></div>';
  const surface = document.getElementById("surface");
  Object.defineProperty(surface, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(surface, "clientHeight", { configurable: true, value: height });
  const scrolls = [];
  surface.scrollTo = (opts) => scrolls.push(opts);
  const zooms = [];
  const board = createBoardView({
    surfaceEl: surface,
    canvasEl: document.getElementById("canvas"),
    canvasInnerEl: document.getElementById("inner"),
    tilesEl: document.getElementById("tiles"),
    edgesEl: document.getElementById("edges"),
    onZoomChange: (z) => zooms.push(z),
  });
  await board.setScreens(names, [], "p", { screens, expanded: [], clusters: false });
  board.setZoom(zoom);
  scrolls.length = 0;
  return { board, surface, scrolls, zooms, tiles: document.getElementById("tiles") };
}
const selected = (tiles) => [...tiles.querySelectorAll(".board-tile.selected")].map((t) => t.dataset.screen);

beforeEach(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  globalThis.CSS ??= { escape: (s) => s };
  delete globalThis.matchMedia;
});

describe("Board focus from the side pane (CHR-1364)", () => {
  it("a tile outside the viewport is selected and panned to", async () => {
    const { board, tiles, scrolls } = await setup({ width: 600, height: 900 });
    expect(board.focusScreen("f")).toBe(true);
    expect(selected(tiles)).toEqual(["f"]);
    expect(tiles.querySelector('.board-tile[data-screen="f"]').classList.contains("current")).toBe(true);
    expect(scrolls).toHaveLength(1);
    expect(scrolls[0].behavior).toBe("smooth");
    expect(scrolls[0].left).toBeGreaterThan(0);
  });

  it("a fully visible tile is only selected: no pan, no zoom", async () => {
    const { board, tiles, scrolls, zooms } = await setup({ width: 4000, height: 3000 });
    zooms.length = 0;
    expect(board.focusScreen("b")).toBe(true);
    expect(selected(tiles)).toEqual(["b"]);
    expect(scrolls).toHaveLength(0);
    expect(zooms).toHaveLength(0);
  });

  it("the selection moves with the next pick", async () => {
    const { board, tiles } = await setup({ width: 600, height: 900 });
    board.focusScreen("a");
    board.focusScreen("c");
    expect(selected(tiles)).toEqual(["c"]);
  });

  it("zooms in when the tile would be below 50 %", async () => {
    const { board, zooms, scrolls, surface } = await setup({ width: 1000, height: 500, zoom: 20 });
    surface.scrollTop = 800; // the tile is scrolled out above
    zooms.length = 0;
    board.focusScreen("f");
    expect(zooms.at(-1)).toBeGreaterThanOrEqual(50);
    expect(scrolls).toHaveLength(1);
  });

  it("zooms out when the tile is larger than the viewport", async () => {
    const { board, zooms } = await setup({ width: 600, height: 500, zoom: 100 });
    zooms.length = 0;
    board.focusScreen("f");
    expect(zooms.at(-1)).toBeLessThan(100);
  });

  it("jumps instead of animating with prefers-reduced-motion", async () => {
    globalThis.matchMedia = () => ({ matches: true });
    const { board, scrolls, surface } = await setup({ width: 600, height: 900 });
    board.focusScreen("f");
    expect(scrolls).toHaveLength(0);
    expect(surface.scrollLeft).toBeGreaterThan(0);
  });

  it("an unknown screen clears the selection and does not move", async () => {
    const { board, tiles, scrolls } = await setup({ width: 600, height: 900 });
    board.focusScreen("a");
    scrolls.length = 0;
    expect(board.focusScreen("ghost")).toBe(false);
    expect(selected(tiles)).toEqual([]);
    expect(scrolls).toHaveLength(0);
  });
});
