import { describe, it, expect } from "vitest";
import {
  screenIdFromRef,
  computeBoardLayout,
  findTile,
  edgeSides,
  elementSideAnchor,
  tileAnchor,
  bezierPath,
  computeCenterScroll,
  edgesFromNode,
  clampZoom,
  computeFitAllZoom,
  computeBoardColumns,
  labelDisplayMode,
  computeZoomAroundCursor,
  computeWheelZoomFactor,
  stepZoomDown,
  stepZoomUp,
  MIN_BOARD_ZOOM,
  MAX_BOARD_ZOOM,
  DEFAULT_BOARD_ZOOM,
  DEFAULT_COLUMNS,
  BOARD_ZOOM_STEP,
  computeBoardVisibility,
  formatBoardStatus,
  countBoardItems,
  OVERVIEW_ZOOM_BELOW,
  planTileFocus,
} from "./board.js";

describe("screenIdFromRef", () => {
  it("returns the ref unchanged when it has no node part", () => {
    expect(screenIdFromRef("dashboard")).toBe("dashboard");
  });

  it("strips the node id after the first dot", () => {
    expect(screenIdFromRef("dashboard.btn-login")).toBe("dashboard");
  });
});

describe("computeBoardLayout", () => {
  it("packs screens left to right, wrapping at the column count", () => {
    const sizes = {
      a: { width: 100, height: 200 },
      b: { width: 100, height: 200 },
      c: { width: 100, height: 200 },
    };
    const { tiles } = computeBoardLayout(["a", "b", "c"], sizes, { scale: 1, columns: 2, gapX: 10, gapY: 10, padding: 5 });
    expect(tiles.map((t) => t.screen)).toEqual(["a", "b", "c"]);
    expect(tiles[0]).toMatchObject({ x: 5, y: 5, width: 100, height: 200 });
    expect(tiles[1]).toMatchObject({ x: 115, y: 5, width: 100, height: 200 }); // 5 + 100 + 10
    expect(tiles[2]).toMatchObject({ x: 5, y: 215 }); // new row: y = 5 + 200 + 10
  });

  it("uses the tallest tile in a row to place the next row, not a fixed height", () => {
    const sizes = {
      short: { width: 100, height: 100 },
      tall: { width: 100, height: 300 },
      next: { width: 100, height: 100 },
    };
    const { tiles } = computeBoardLayout(["short", "tall", "next"], sizes, { scale: 1, columns: 2, gapX: 0, gapY: 10, padding: 0 });
    expect(tiles[2].y).toBe(310); // tall row height (300) + gap (10)
  });

  it("scales natural sizes by the given scale factor", () => {
    const sizes = { a: { width: 200, height: 400 } };
    const { tiles } = computeBoardLayout(["a"], sizes, { scale: 0.5, columns: 4, padding: 0, gapX: 0, gapY: 0 });
    expect(tiles[0]).toMatchObject({ width: 100, height: 200, naturalWidth: 200, naturalHeight: 400 });
  });

  it("falls back to a default phone size for screens with no measured size yet", () => {
    const { tiles } = computeBoardLayout(["unmeasured"], {}, { scale: 1, padding: 0, gapX: 0, gapY: 0 });
    expect(tiles[0].width).toBe(390);
    expect(tiles[0].height).toBe(844);
  });

  it("returns zero tiles and a padding-only content size for an empty screen list", () => {
    const { tiles, contentWidth, contentHeight } = computeBoardLayout([], {}, { padding: 20 });
    expect(tiles).toEqual([]);
    expect(contentWidth).toBe(40);
    expect(contentHeight).toBe(40);
  });

  it("grows contentWidth/contentHeight to enclose every tile plus padding", () => {
    const sizes = { a: { width: 100, height: 100 }, b: { width: 100, height: 100 } };
    const { contentWidth, contentHeight } = computeBoardLayout(["a", "b"], sizes, {
      scale: 1,
      columns: 2,
      gapX: 10,
      gapY: 10,
      padding: 5,
    });
    expect(contentWidth).toBe(5 + 100 + 10 + 100 + 5); // two tiles + gap + padding both sides
    expect(contentHeight).toBe(5 + 100 + 5); // one row + padding both sides
  });
});

describe("findTile", () => {
  it("finds a tile by screen id", () => {
    const tiles = [{ screen: "a" }, { screen: "b" }];
    expect(findTile(tiles, "b")).toBe(tiles[1]);
  });

  it("returns undefined for a screen not on the board", () => {
    expect(findTile([{ screen: "a" }], "missing")).toBeUndefined();
  });
});

describe("edgeSides", () => {
  it("routes right-to-left when the target is to the right", () => {
    const from = { x: 0, y: 0, width: 100, height: 100 };
    const to = { x: 300, y: 0, width: 100, height: 100 };
    expect(edgeSides(from, to)).toEqual({ from: "right", to: "left" });
  });

  it("routes left-to-right when the target is to the left — the leftmost-tile case", () => {
    const from = { x: 300, y: 0, width: 100, height: 100 };
    const to = { x: 0, y: 0, width: 100, height: 100 };
    expect(edgeSides(from, to)).toEqual({ from: "left", to: "right" });
  });

  it("routes bottom-to-top when the target is below and roughly aligned horizontally", () => {
    const from = { x: 0, y: 0, width: 100, height: 100 };
    const to = { x: 0, y: 300, width: 100, height: 100 };
    expect(edgeSides(from, to)).toEqual({ from: "bottom", to: "top" });
  });

  it("routes top-to-bottom when the target is above", () => {
    const from = { x: 0, y: 300, width: 100, height: 100 };
    const to = { x: 0, y: 0, width: 100, height: 100 };
    expect(edgeSides(from, to)).toEqual({ from: "top", to: "bottom" });
  });

  it("picks a sane pair of sides for a self-edge (same tile)", () => {
    const tile = { x: 0, y: 0, width: 100, height: 100 };
    expect(edgeSides(tile, tile)).toEqual({ from: "right", to: "top" });
  });
});

describe("elementSideAnchor", () => {
  const tile = { x: 50, y: 20, width: 200, height: 400, naturalWidth: 400, naturalHeight: 800 };
  // scale is 0.5 in both axes; element at (100,100) sized 40x20 in natural coords
  const elementRect = { x: 100, y: 100, width: 40, height: 20 };

  it("anchors to the element's own right edge (not the tile's), aligned with its vertical center", () => {
    // element right edge: (100+40)*0.5 = 70 -> plus tile.x (50) = 120; y: element center (100+10)*0.5=55 -> plus tile.y (20) = 75
    expect(elementSideAnchor(tile, elementRect, "right")).toEqual({ x: 120, y: 75 });
  });

  it("anchors to the element's own left edge, aligned with its vertical center", () => {
    // element left edge: 100*0.5 = 50 -> plus tile.x (50) = 100
    expect(elementSideAnchor(tile, elementRect, "left")).toEqual({ x: 100, y: 75 });
  });

  it("anchors to the element's own top edge, aligned with its horizontal center", () => {
    // element top edge: 100*0.5 = 50 -> plus tile.y (20) = 70; x: element center (100+20)*0.5=60 -> plus tile.x (50) = 110
    expect(elementSideAnchor(tile, elementRect, "top")).toEqual({ x: 110, y: 70 });
  });

  it("anchors to the element's own bottom edge, aligned with its horizontal center", () => {
    // element bottom edge: (100+20)*0.5 = 60 -> plus tile.y (20) = 80
    expect(elementSideAnchor(tile, elementRect, "bottom")).toEqual({ x: 110, y: 80 });
  });

  it("clamps the y anchor to the tile's bounds for an element extending above the tile's own top edge", () => {
    const overflowingRect = { x: 0, y: -20, width: 20, height: 20 }; // center above the tile's own top edge
    const anchor = elementSideAnchor(tile, overflowingRect, "right");
    expect(anchor.y).toBe(tile.y); // clamped to the tile's top, not pushed above it
  });

  it("clamps the x anchor to the tile's bounds for an element extending past the tile's own right edge", () => {
    const overflowingRect = { x: 390, y: 100, width: 40, height: 20 }; // right edge past the tile's natural width
    const anchor = elementSideAnchor(tile, overflowingRect, "right");
    expect(anchor.x).toBe(tile.x + tile.width); // clamped to the tile's right edge, not pushed past it
  });
});

describe("tileAnchor", () => {
  const tile = { x: 10, y: 20, width: 100, height: 50 };

  it("returns the center by default", () => {
    expect(tileAnchor(tile)).toEqual({ x: 60, y: 45 });
  });

  it("returns the left edge midpoint", () => {
    expect(tileAnchor(tile, "left")).toEqual({ x: 10, y: 45 });
  });

  it("returns the right edge midpoint", () => {
    expect(tileAnchor(tile, "right")).toEqual({ x: 110, y: 45 });
  });
});

describe("bezierPath", () => {
  it("produces an SVG cubic-bezier path string starting and ending at the given points", () => {
    const d = bezierPath({ x: 0, y: 0 }, { x: 100, y: 50 });
    expect(d.startsWith("M 0 0 C")).toBe(true);
    expect(d.endsWith("100 50")).toBe(true);
  });

  it("pulls control points outward along each side's own normal instead of always bowing horizontally", () => {
    // from leaves downward (bottom), to enters downward too (top) — both
    // control points should move vertically, not horizontally.
    const d = bezierPath({ x: 0, y: 0 }, { x: 10, y: 100 }, "bottom", "top");
    const [, , , c1x, c1y, c2x, c2y] = d.match(/M ([\d.-]+) ([\d.-]+) C ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+)/).map(Number);
    expect(c1x).toBe(0); // no horizontal pull for a vertical ("bottom") exit
    expect(c1y).toBeGreaterThan(0);
    expect(c2x).toBe(10); // no horizontal pull for a vertical ("top") entry
    expect(c2y).toBeLessThan(100);
  });

  it("never produces a leftward-bulging path for a right-to-left edge — the leftmost-tile regression", () => {
    // A tile to the right of a leftmost target: edgeSides would say
    // {from:"left", to:"right"} is wrong here — this exercises the actual
    // {from:"right", to:"left"}-style curve for a target that sits further
    // left, and checks the control points stay between the two endpoints,
    // never sweeping past `to.x` to the left.
    const from = { x: 500, y: 100 };
    const to = { x: 0, y: 100 };
    const d = bezierPath(from, to, "left", "right");
    const [, , , c1x, , c2x] = d.match(/M ([\d.-]+) ([\d.-]+) C ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+)/).map(Number);
    expect(c1x).toBeLessThan(from.x);
    expect(c2x).toBeGreaterThan(to.x);
    expect(c2x).toBeGreaterThanOrEqual(0); // never sweeps past x=0 for a target anchored at the board's left edge
  });
});

describe("computeCenterScroll", () => {
  it("centers a tile that fits well within the content bounds", () => {
    const tile = { x: 400, y: 400, width: 100, height: 100 };
    const offset = computeCenterScroll(tile, 200, 200, 1000, 1000);
    // tile center = (450, 450); viewport half = (100, 100) -> left/top = 350
    expect(offset).toEqual({ left: 350, top: 350 });
  });

  it("clamps so it never scrolls past the content's edges", () => {
    const tile = { x: 0, y: 0, width: 50, height: 50 };
    const offset = computeCenterScroll(tile, 500, 500, 400, 400);
    expect(offset).toEqual({ left: 0, top: 0 });
  });
});

describe("edgesFromNode", () => {
  it("returns only flows whose from matches the given screen and node id exactly", () => {
    const flows = [
      { from: "login.btn-submit", to: "dashboard" },
      { from: "login.btn-cancel", to: "home" },
      { from: "dashboard.btn-submit", to: "settings" },
    ];
    expect(edgesFromNode(flows, "login", "btn-submit")).toEqual([{ from: "login.btn-submit", to: "dashboard" }]);
  });

  it("returns an empty array when no flow originates from that node", () => {
    expect(edgesFromNode([{ from: "login.btn-submit", to: "dashboard" }], "login", "btn-other")).toEqual([]);
  });
});

describe("clampZoom", () => {
  it("passes a value already inside the range through unchanged", () => {
    expect(clampZoom(80)).toBe(80);
  });

  it("clamps to the floor", () => {
    expect(clampZoom(1)).toBe(MIN_BOARD_ZOOM);
  });

  it("clamps to the ceiling", () => {
    expect(clampZoom(9999)).toBe(MAX_BOARD_ZOOM);
  });

  it("accepts custom bounds", () => {
    expect(clampZoom(5, 20, 50)).toBe(20);
    expect(clampZoom(500, 20, 50)).toBe(50);
  });
});

describe("computeFitAllZoom", () => {
  it("returns the default zoom for an empty screen list", () => {
    expect(computeFitAllZoom([], {}, 1000, 1000)).toBe(DEFAULT_BOARD_ZOOM);
  });

  it("returns the default zoom for a degenerate viewport", () => {
    expect(computeFitAllZoom(["a"], { a: { width: 100, height: 100 } }, 0, 1000)).toBe(DEFAULT_BOARD_ZOOM);
  });

  it("finds the exact zoom at which a single tile plus padding fills the viewport width", () => {
    // One tile, one column: contentWidth(scale) = 2*padding + width*scale = 20 + 100*scale.
    // At scale 1 (100%) that's 120 — pick a viewport exactly that size so the
    // ideal zoom is exactly 100%, not just clamped-to-fit.
    const zoom = computeFitAllZoom(["a"], { a: { width: 100, height: 50 } }, 120, 1000, { columns: 1, gapX: 0, gapY: 0, padding: 10 });
    expect(zoom).toBe(100);
  });

  it("clamps to the floor when even the smallest reasonable zoom overflows the viewport", () => {
    const sizes = { a: { width: 390, height: 844 }, b: { width: 390, height: 844 }, c: { width: 390, height: 844 }, d: { width: 390, height: 844 } };
    const zoom = computeFitAllZoom(["a", "b", "c", "d"], sizes, 50, 50, { columns: 1 });
    expect(zoom).toBe(MIN_BOARD_ZOOM);
  });

  it("clamps to the ceiling when the viewport has far more room than the content needs at 200%", () => {
    const zoom = computeFitAllZoom(["a"], { a: { width: 10, height: 10 } }, 5000, 5000, { columns: 1 });
    expect(zoom).toBe(MAX_BOARD_ZOOM);
  });

  it("a larger viewport never yields a smaller fit-all zoom", () => {
    const sizes = { a: { width: 200, height: 300 }, b: { width: 200, height: 300 }, c: { width: 200, height: 300 } };
    const small = computeFitAllZoom(["a", "b", "c"], sizes, 400, 400, { columns: 2 });
    const large = computeFitAllZoom(["a", "b", "c"], sizes, 800, 800, { columns: 2 });
    expect(large).toBeGreaterThanOrEqual(small);
  });

  it("never returns a zoom that overflows the viewport, even when the ideal scale rounds up to the next integer percent (CHR-623 review re-measurement bug: an ideal 7.56% used to round to 8%, which overflowed)", () => {
    // contentWidth(scale) = 200*scale (no gap/padding): an ideal scale of
    // exactly 0.0756 (7.56%) needs a 15.12px-wide viewport; Math.round
    // would report 8% (16px worth of content at scale 1, i.e. content
    // wider than the viewport) where Math.floor correctly reports 7%
    // (content narrower than or equal to the viewport).
    const zoom = computeFitAllZoom(["a"], { a: { width: 200, height: 10 } }, 15.12, 10000, { columns: 1, gapX: 0, gapY: 0, padding: 0 });
    expect(zoom).toBe(7);
    // Verify the claim directly: the resulting zoom, applied back, must not
    // exceed the viewport.
    const { contentWidth } = computeBoardLayout(["a"], { a: { width: 200, height: 10 } }, { scale: zoom / 100, columns: 1, gapX: 0, gapY: 0, padding: 0 });
    expect(contentWidth).toBeLessThanOrEqual(15.12);
  });

  it("scales gaps and padding together with tiles — CHR-623 review fix, board zoom is one whole-canvas CSS transform, not a per-tile scale with fixed-pixel gaps", () => {
    // Two tiles, one column, non-zero gap/padding: at scale s, contentWidth
    // = 2*10*s + 100*s = 120*s (gap/padding scale WITH the tiles, since the
    // real board zoom is a single transform over the whole base layout,
    // gaps included) — not 2*10 + 100*s = 20 + 100*s (gap/padding held at
    // their literal pixel value regardless of s, which an earlier,
    // incorrect version of this function assumed by varying
    // computeBoardLayout's own `scale` option, which only resizes tiles).
    // A viewport of exactly 240 width should therefore land on exactly
    // 200% under the CORRECT model (120*2=240) — the buggy model would
    // have needed a much larger tile scale to compensate for gaps that
    // never shrink, landing below 200%.
    const zoom = computeFitAllZoom(["a"], { a: { width: 100, height: 50 } }, 240, 10000, { columns: 1, gapX: 10, gapY: 10, padding: 10 });
    expect(zoom).toBe(200);
  });
});

describe("computeBoardColumns", () => {
  it("returns the default column count for an empty screen list", () => {
    expect(computeBoardColumns([], {}, 1000, 1000)).toBe(DEFAULT_COLUMNS);
  });

  it("returns the default column count for a degenerate viewport", () => {
    expect(computeBoardColumns(["a"], { a: { width: 100, height: 100 } }, 0, 1000)).toBe(DEFAULT_COLUMNS);
  });

  it("returns 1 for a single screen", () => {
    expect(computeBoardColumns(["a"], { a: { width: 390, height: 844 } }, 1356, 764)).toBe(1);
  });

  it("picks a wide grid for many uniform portrait tiles in a landscape viewport, close to the sqrt(n * viewport-aspect / tile-aspect) heuristic", () => {
    const screens = Array.from({ length: 186 }, (_, i) => `s${i}`);
    const sizes = Object.fromEntries(screens.map((s) => [s, { width: 390, height: 844 }]));
    const columns = computeBoardColumns(screens, sizes, 1356, 764, { gapX: 10, gapY: 10, padding: 10 });
    // sqrt(186 * (1356/764) / (390/844)) ≈ 26.9 — assert a neighborhood
    // rather than the exact value, since the true optimum is a discrete
    // search result, not this continuous approximation.
    expect(columns).toBeGreaterThan(15);
    expect(columns).toBeLessThan(40);
  });

  it("picks fewer columns for a tall, narrow viewport than for a wide one, same tiles", () => {
    const screens = Array.from({ length: 40 }, (_, i) => `s${i}`);
    const sizes = Object.fromEntries(screens.map((s) => [s, { width: 200, height: 200 }]));
    const tall = computeBoardColumns(screens, sizes, 300, 3000);
    const wide = computeBoardColumns(screens, sizes, 3000, 300);
    expect(tall).toBeLessThan(wide);
  });

  it("breaks a tie in favor of the smaller column count", () => {
    // Two identical square-ish tiles, no gap/padding, square viewport: 1
    // column (a 1x2 stack) and 2 columns (a 2x1 row) are exact mirror
    // images of each other and fit identically well.
    const sizes = { a: { width: 100, height: 100 }, b: { width: 100, height: 100 } };
    expect(computeBoardColumns(["a", "b"], sizes, 1000, 1000, { gapX: 0, gapY: 0, padding: 0 })).toBe(1);
  });

  it("does not throw or produce NaN for a project mixing very different tile sizes", () => {
    const sizes = { tiny: { width: 20, height: 20 }, huge: { width: 4000, height: 3000 }, normal: { width: 390, height: 844 } };
    const columns = computeBoardColumns(["tiny", "huge", "normal"], sizes, 1356, 764);
    expect(Number.isInteger(columns)).toBe(true);
    expect(columns).toBeGreaterThanOrEqual(1);
  });
});

describe("labelDisplayMode", () => {
  it("hides the label on an overview, below 15%", () => {
    expect(labelDisplayMode(14)).toBe("hidden");
    expect(labelDisplayMode(MIN_BOARD_ZOOM)).toBe("hidden");
  });

  it("truncates the label between 15% and 100%: it keeps its size at every zoom and takes the tile's width", () => {
    expect(labelDisplayMode(15)).toBe("truncated");
    expect(labelDisplayMode(24)).toBe("truncated");
    expect(labelDisplayMode(99)).toBe("truncated");
  });

  it("a variant tile of an expanded cluster has no caption below 24%", () => {
    expect(labelDisplayMode(23, { member: true })).toBe("hidden");
    expect(labelDisplayMode(24, { member: true })).toBe("truncated");
    expect(labelDisplayMode(23)).toBe("truncated"); // the main tile and plain tiles keep theirs
  });

  it("shows the full label at 100% and above", () => {
    expect(labelDisplayMode(100)).toBe("full");
    expect(labelDisplayMode(MAX_BOARD_ZOOM)).toBe("full");
  });
});

describe("computeZoomAroundCursor", () => {
  it("keeps the scroll offset unchanged when the zoom doesn't change", () => {
    const args = {
      cursorX: 50,
      cursorY: 60,
      scrollLeft: 100,
      scrollTop: 100,
      oldZoomPercent: 100,
      newZoomPercent: 100,
      contentWidth: 2000,
      contentHeight: 2000,
      viewportWidth: 500,
      viewportHeight: 500,
    };
    expect(computeZoomAroundCursor(args)).toEqual({ left: 100, top: 100 });
  });

  it("keeps the same content point under a cursor at the viewport's origin when zooming in", () => {
    // Cursor at the surface's own top-left (0,0): the content point there is
    // exactly (scrollLeft, scrollTop) / oldScale, so the new scroll must put
    // that same content point back at (0,0).
    const args = {
      cursorX: 0,
      cursorY: 0,
      scrollLeft: 200,
      scrollTop: 100,
      oldZoomPercent: 100,
      newZoomPercent: 200,
      contentWidth: 2000,
      contentHeight: 2000,
      viewportWidth: 500,
      viewportHeight: 500,
    };
    // content point = (200/1, 100/1) = (200, 100); at newScale 2 -> (400, 200)
    expect(computeZoomAroundCursor(args)).toEqual({ left: 400, top: 200 });
  });

  it("clamps the result so it never scrolls past the (zoomed) content's edges", () => {
    const args = {
      cursorX: 0,
      cursorY: 0,
      scrollLeft: 0,
      scrollTop: 0,
      oldZoomPercent: 10,
      newZoomPercent: 200,
      contentWidth: 100,
      contentHeight: 100,
      viewportWidth: 500,
      viewportHeight: 500,
    };
    expect(computeZoomAroundCursor(args)).toEqual({ left: 0, top: 0 });
  });

  it("keeps the exact same content point under a NON-ORIGIN cursor when zooming in (CHR-623 review — every prior test used cursor (0,0) or an unchanged zoom, where the formula collapses and a sign error on the cursor term would still pass)", () => {
    const args = {
      cursorX: 250,
      cursorY: 120,
      scrollLeft: 300,
      scrollTop: 150,
      oldZoomPercent: 80,
      newZoomPercent: 120,
      contentWidth: 2000,
      contentHeight: 2000,
      viewportWidth: 800,
      viewportHeight: 800,
    };
    const result = computeZoomAroundCursor(args);
    // content point at 80%: ((300+250)/0.8, (150+120)/0.8) = (687.5, 337.5);
    // at 120%: 687.5*1.2 - 250 = 575, 337.5*1.2 - 120 = 285.
    expect(result).toEqual({ left: 575, top: 285 });
    // The invariant itself, not just this one worked example: the content
    // point under the cursor is identical before and after.
    const contentBefore = { x: (args.scrollLeft + args.cursorX) / 0.8, y: (args.scrollTop + args.cursorY) / 0.8 };
    const contentAfter = { x: (result.left + args.cursorX) / 1.2, y: (result.top + args.cursorY) / 1.2 };
    expect(contentAfter.x).toBeCloseTo(contentBefore.x, 6);
    expect(contentAfter.y).toBeCloseTo(contentBefore.y, 6);
  });

  it("clamps to 0 with a NON-ORIGIN cursor too, when the zoomed content is smaller than the viewport", () => {
    const args = {
      cursorX: 40,
      cursorY: 20,
      scrollLeft: 0,
      scrollTop: 0,
      oldZoomPercent: 100,
      newZoomPercent: 50,
      contentWidth: 100,
      contentHeight: 100,
      viewportWidth: 500,
      viewportHeight: 500,
    };
    expect(computeZoomAroundCursor(args)).toEqual({ left: 0, top: 0 });
  });
});

describe("computeWheelZoomFactor", () => {
  it("makes one Chrome/Safari mouse-wheel notch (deltaY 100, deltaMode 0) exactly ÷1.2 zooming out", () => {
    expect(computeWheelZoomFactor(100, 0, 800)).toBeCloseTo(1 / 1.2, 10);
  });

  it("makes one notch in the other direction exactly ×1.2 zooming in", () => {
    expect(computeWheelZoomFactor(-100, 0, 800)).toBeCloseTo(1.2, 10);
  });

  it("is the identity (factor 1) for a zero delta", () => {
    expect(computeWheelZoomFactor(0, 0, 800)).toBe(1);
  });

  it("normalizes deltaMode 1 (line — Firefox's physical-wheel convention) via a 16px line height", () => {
    // 3 lines * 16px = 48px -> exp(-48 * ln(1.2)/100)
    expect(computeWheelZoomFactor(3, 1, 800)).toBeCloseTo(Math.exp((-48 * Math.log(1.2)) / 100), 10);
  });

  it("normalizes deltaMode 2 (page) via the given viewport height", () => {
    // 1 page * 800px viewport -> exp(-800 * ln(1.2)/100) = 1.2^-8
    expect(computeWheelZoomFactor(1, 2, 800)).toBeCloseTo(Math.pow(1.2, -8), 10);
  });

  it("gives a trackpad-pinch-sized delta (a few px, deltaMode 0) a proportionally small, smooth factor", () => {
    const factor = computeWheelZoomFactor(4, 0, 800);
    expect(factor).toBeLessThan(1); // still zooms out
    expect(factor).toBeGreaterThan(1 / 1.2); // but far more gently than a full notch
  });
});

describe("stepZoomDown", () => {
  it("snaps DOWN to the nearest grid point below an off-grid value — the review's own example", () => {
    expect(stepZoomDown(7, BOARD_ZOOM_STEP)).toBe(5);
  });

  it("snaps down from a fractional (wheel-driven) value", () => {
    expect(stepZoomDown(83.2, BOARD_ZOOM_STEP)).toBe(80);
  });

  it("steps one full grid unit further down from a value already exactly on the grid", () => {
    expect(stepZoomDown(80, BOARD_ZOOM_STEP)).toBe(75);
  });

  it("clamps at the floor and does not go below it", () => {
    expect(stepZoomDown(5, BOARD_ZOOM_STEP)).toBe(MIN_BOARD_ZOOM);
    expect(stepZoomDown(7, BOARD_ZOOM_STEP, 6)).toBe(6); // custom floor above the natural grid point
  });
});

describe("stepZoomUp", () => {
  it("snaps UP to the nearest grid point above an off-grid value — the review's own example", () => {
    expect(stepZoomUp(7, BOARD_ZOOM_STEP)).toBe(10);
  });

  it("snaps up from a fractional (wheel-driven) value — the review's own example", () => {
    expect(stepZoomUp(83.2, BOARD_ZOOM_STEP)).toBe(85);
  });

  it("steps one full grid unit further up from a value already exactly on the grid", () => {
    expect(stepZoomUp(80, BOARD_ZOOM_STEP)).toBe(85);
  });

  it("clamps at the ceiling and does not go above it", () => {
    expect(stepZoomUp(200, BOARD_ZOOM_STEP)).toBe(MAX_BOARD_ZOOM);
    expect(stepZoomUp(198, BOARD_ZOOM_STEP, 199)).toBe(199); // custom ceiling below the natural grid point
  });
});

describe("computeBoardVisibility", () => {
  const screens = [
    { name: "open-project-dialog", tags: ["dialog"] },
    { name: "init-project-dialog", tags: ["dialog"] },
    { name: "no-project-empty-state", tags: ["empty-state", "dialog"] },
    { name: "app-shell", tags: ["shell"] },
  ];

  it("shows every screen for an empty filter and no pins", () => {
    const v = computeBoardVisibility(screens, "", []);
    expect(v.visibleNames).toEqual(screens.map((s) => s.name));
    expect(v).toMatchObject({ outsideFilterNames: [], pinnedNames: [], matchCount: 4, pinnedCount: 0, shownCount: 4 });
  });

  it("matches filter matches ∪ pinned, preserving the project's own screen order — the board-view design screen's own numbers", () => {
    // "dialog" matches the first 3; app-shell is pinned but doesn't match.
    const v = computeBoardVisibility(screens, "dialog", ["open-project-dialog", "app-shell"]);
    expect(v.visibleNames).toEqual(["open-project-dialog", "init-project-dialog", "no-project-empty-state", "app-shell"]);
    expect(v.matchCount).toBe(3);
    expect(v.pinnedCount).toBe(2);
    expect(v.shownCount).toBe(4);
  });

  it("classifies a pinned screen that doesn't match the filter as outsideFilterNames, and one that does match as neither", () => {
    const v = computeBoardVisibility(screens, "dialog", ["open-project-dialog", "app-shell"]);
    expect(v.outsideFilterNames).toEqual(["app-shell"]);
  });

  it("does not double-count a screen that both matches and is pinned", () => {
    const v = computeBoardVisibility(screens, "dialog", ["open-project-dialog"]);
    expect(v.visibleNames).toEqual(["open-project-dialog", "init-project-dialog", "no-project-empty-state"]);
    expect(v.shownCount).toBe(3);
  });

  it("drops a pinned name with no matching screen — silently, from every field", () => {
    const v = computeBoardVisibility(screens, "", ["ghost-screen"]);
    expect(v.visibleNames).toEqual(screens.map((s) => s.name));
    expect(v.pinnedNames).toEqual([]);
    expect(v.pinnedCount).toBe(0);
    expect(v.outsideFilterNames).toEqual([]);
  });

  it("shows nothing for a filter that matches no screen and no pins", () => {
    const v = computeBoardVisibility(screens, "nope", []);
    expect(v).toMatchObject({ visibleNames: [], matchCount: 0, pinnedCount: 0, shownCount: 0 });
  });

  it("never removes a pin when the filter changes — pinned screens stay pinned regardless of the current filter text", () => {
    const withFilter = computeBoardVisibility(screens, "dialog", ["app-shell"]);
    const withoutFilter = computeBoardVisibility(screens, "", ["app-shell"]);
    expect(withFilter.pinnedNames).toEqual(["app-shell"]);
    expect(withoutFilter.pinnedNames).toEqual(["app-shell"]);
  });
});

describe("formatBoardStatus", () => {
  it("says what is on the board, as the design words it", () => {
    expect(formatBoardStatus(5, { filtered: true, presented: false })).toBe("5 on the board");
    expect(formatBoardStatus(186, { filtered: false, presented: false })).toBe("All 186 on the board");
  });

  it("says the agent put it there while its notice is up", () => {
    expect(formatBoardStatus(5, { filtered: true, presented: true })).toBe("5 shown by the agent");
  });

  it("says when there is nothing, whatever else is true", () => {
    expect(formatBoardStatus(0, { filtered: true, presented: true })).toBe("Nothing on the board");
  });
});

describe("countBoardItems", () => {
  const screens = [
    { name: "home", tags: [] },
    { name: "home-empty", tags: [], variant_of: "home", variant_kind: "state" },
    { name: "home-error", tags: [], variant_of: "home", variant_kind: "state" },
    { name: "cart", tags: [] },
    { name: "login", tags: [] },
  ];
  it("counts a cluster once, with all its variants on the board (design: 5 clusters are 5)", () => {
    expect(countBoardItems(screens, ["home", "home-empty", "home-error", "cart"], true)).toBe(2);
  });
  it("counts a cluster of which only a variant is shown", () => {
    expect(countBoardItems(screens, ["home-error", "login"], true)).toBe(2);
  });
  it("counts every shown screen with clusters off, where each is a tile", () => {
    expect(countBoardItems(screens, ["home", "home-empty", "home-error", "cart"], false)).toBe(4);
  });
  it("is 0 for an empty board", () => {
    expect(countBoardItems(screens, [], true)).toBe(0);
  });
});

describe("OVERVIEW_ZOOM_BELOW", () => {
  it("is the threshold labelDisplayMode uses to hide the label (and the comment pins use to become dots)", () => {
    expect(labelDisplayMode(OVERVIEW_ZOOM_BELOW)).not.toBe("hidden");
    expect(labelDisplayMode(OVERVIEW_ZOOM_BELOW - 1)).toBe("hidden");
  });
});

// --- CHR-733: variant clusters ---------------------------------------------
import {
  buildBoardModel,
  clusterToggleWrite,
  computeClusterLayout,
  computeLayout,
  resolveEdgeEnd,
  resolveFlowEdge,
  BASE_GAP,
  BASE_GAP_Y,
  CAPTION_ROOM,
  MAX_ROW_WIDTH,
  tileAboveExtent,
  FRAME_HEADER,
  MAX_TILES_PER_DEPTH,
} from "./board.js";

const v = (name, variant_of, variant_kind) => ({ name, tags: [], ...(variant_of ? { variant_of, variant_kind } : {}) });
// cart > clear > (confirm, all, no-save); cart > two-items; plus a plain screen and a second cluster
const clusterScreens = [
  v("dashboard"),
  v("dashboard-empty", "dashboard", "state"),
  v("cart"),
  v("cart-clear", "cart", "overlay"),
  v("cart-clear-confirm", "cart-clear", "step"),
  v("cart-clear-all", "cart-clear", "step"),
  v("cart-clear-no-save", "cart-clear", "step"),
  v("cart-two-items", "cart", "state"),
  v("plain"),
];
const allNames = clusterScreens.map((s) => s.name);
const sizes = Object.fromEntries(allNames.map((n) => [n, { width: 100, height: 200 }]));

describe("buildBoardModel", () => {
  it("turns main screens with variants into clusters and keeps plain screens as tiles", () => {
    const model = buildBoardModel(clusterScreens, allNames, []);
    expect(model.items.map((i) => (i.type === "tile" ? i.screen : `cluster:${i.root}`))).toEqual(["cluster:dashboard", "cluster:cart", "plain"]);
    const cart = model.clusters.find((c) => c.root === "cart");
    expect(cart.size).toBe(5);
    expect(cart.depth).toBe(3);
    expect(cart.expanded).toBe(false);
    // collapsed: only the main tile is a tile
    expect(model.tileNames).toEqual(["dashboard", "cart", "plain"]);
  });

  it("expands a cluster when the root OR any variant is in expanded, in depth levels", () => {
    for (const entry of ["cart", "cart-clear-no-save"]) {
      const model = buildBoardModel(clusterScreens, allNames, [entry]);
      const cart = model.clusters.find((c) => c.root === "cart");
      expect(cart.expanded).toBe(true);
      expect(cart.levels.map((l) => [l.depth, l.tiles.map((m) => m.screen)])).toEqual([
        [0, ["cart"]],
        [1, ["cart-clear", "cart-two-items"]],
        [2, ["cart-clear-confirm", "cart-clear-all", "cart-clear-no-save"]],
      ]);
      expect(model.clusters.find((c) => c.root === "dashboard").expanded).toBe(false);
    }
  });

  it("ignores an expanded entry that names no screen", () => {
    expect(buildBoardModel(clusterScreens, allNames, ["ghost"]).clusters.every((c) => !c.expanded)).toBe(true);
  });

  it("caps each depth level and folds the rest into a hidden list", () => {
    const many = [v("m"), ...Array.from({ length: 11 }, (_, i) => v(`m-${i}`, "m", "overlay"))];
    const model = buildBoardModel(many, many.map((s) => s.name), ["m"]);
    const level = model.clusters[0].levels[1];
    expect(level.tiles).toHaveLength(MAX_TILES_PER_DEPTH);
    expect(level.hidden.map((m) => m.screen)).toEqual(["m-8", "m-9", "m-10"]);
    expect(model.tileNames).toHaveLength(1 + MAX_TILES_PER_DEPTH);
  });

  it("clusters off is exactly the visible set as plain tiles and ignores expanded", () => {
    const model = buildBoardModel(clusterScreens, ["cart-clear", "plain", "dashboard"], ["cart"], { clusters: false });
    expect(model.items).toEqual([
      { type: "tile", screen: "cart-clear" },
      { type: "tile", screen: "plain" },
      { type: "tile", screen: "dashboard" },
    ]);
    expect(model.tileNames).toEqual(["cart-clear", "plain", "dashboard"]);
    expect(model.clusters).toEqual([]);
  });

  it("a project without variants is the flat board in the given order", () => {
    const flat = ["b", "a", "c"].map((n) => v(n));
    const model = buildBoardModel(flat, ["b", "a", "c"], [], {});
    expect(model.tileNames).toEqual(["b", "a", "c"]);
    expect(model.items.every((i) => i.type === "tile")).toBe(true);
  });

  it("visibility stays per screen: a cluster appears for any shown member, unshown members are omitted, shown members' ancestors are dimmed context", () => {
    const visibility = computeBoardVisibility(clusterScreens.map((s) => ({ ...s, tags: s.name.includes("confirm") ? ["x"] : [] })), "x", ["dashboard-empty"]);
    expect(visibility.visibleNames).toEqual(["dashboard-empty", "cart-clear-confirm"]);
    const model = buildBoardModel(clusterScreens, visibility.visibleNames, ["cart"]);
    const cart = model.clusters.find((c) => c.root === "cart");
    expect(cart.members.map((m) => [m.screen, m.context])).toEqual([
      ["cart", true],
      ["cart-clear", true],
      ["cart-clear-confirm", false],
    ]);
    expect(cart.levels.flatMap((l) => l.tiles.map((m) => m.screen))).toEqual(["cart", "cart-clear", "cart-clear-confirm"]);
    expect([...model.contextNames].sort()).toEqual(["cart", "cart-clear", "dashboard"]);
    expect(cart.size).toBe(5); // header still counts the whole subtree
    // collapsed: the main tile shows (dimmed) even though only a variant matched
    expect(buildBoardModel(clusterScreens, visibility.visibleNames, []).tileNames).toEqual(["dashboard", "cart"]);
  });
});

describe("clusterToggleWrite", () => {
  const model = buildBoardModel(clusterScreens, allNames, ["cart", "cart-clear"]);
  const cart = model.clusters.find((c) => c.root === "cart");
  it("collapse removes every member currently in expanded", () => {
    expect(clusterToggleWrite(cart, ["cart", "cart-clear", "dashboard"])).toEqual({ op: "remove", screens: ["cart", "cart-clear"] });
  });
  it("collapse of a cluster expanded through a variant removes that variant", () => {
    const via = buildBoardModel(clusterScreens, allNames, ["cart-clear-all"]).clusters.find((c) => c.root === "cart");
    expect(clusterToggleWrite(via, ["cart-clear-all"])).toEqual({ op: "remove", screens: ["cart-clear-all"] });
  });
  it("expand adds the main screen", () => {
    const collapsed = buildBoardModel(clusterScreens, allNames, []).clusters.find((c) => c.root === "cart");
    expect(clusterToggleWrite(collapsed, [])).toEqual({ op: "add", screens: ["cart"] });
  });
});

describe("computeClusterLayout", () => {
  const layoutOf = (expanded) => {
    const model = buildBoardModel(clusterScreens, allNames, expanded);
    return { model, layout: computeClusterLayout(model.items, sizes, { columns: 3, gapX: 10, gapY: 10, padding: 10 }) };
  };

  it("a collapsed cluster is a frame around its main tile, with a thumbnail per variant", () => {
    const { layout } = layoutOf([]);
    const frame = layout.frames.find((f) => f.root === "cart");
    const main = layout.tiles.find((t) => t.screen === "cart");
    expect(frame.expanded).toBe(false);
    expect(main.x).toBeGreaterThanOrEqual(frame.x);
    expect(main.x + main.width).toBeLessThanOrEqual(frame.x + frame.width);
    expect(main.y).toBeGreaterThanOrEqual(frame.y + frame.headerHeight);
    expect(frame.thumbs.map((t) => [t.screen, t.kind, t.deeper])).toEqual([
      ["cart-clear", "overlay", false],
      ["cart-clear-confirm", "step", true],
      ["cart-clear-all", "step", true],
      ["cart-clear-no-save", "step", true],
      ["cart-two-items", "state", false],
    ]);
    expect(layout.tiles.map((t) => t.screen)).toEqual(["dashboard", "cart", "plain"]);
  });

  it("a collapsed cluster draws a thumbnail for every variant of the family, also those that are not on the board", () => {
    const model = buildBoardModel(clusterScreens, ["cart", "plain"], []); // only the main screen is shown
    const layout = computeClusterLayout(model.items, sizes, { columns: 3 });
    const frame = layout.frames.find((f) => f.root === "cart");
    expect(frame.thumbs.map((t) => t.screen)).toEqual(["cart-clear", "cart-clear-confirm", "cart-clear-all", "cart-clear-no-save", "cart-two-items"]);
  });

  it("no label reaches the card or tile above it at any zoom from the overview zoom up (plain tiles and collapsed clusters)", () => {
    const model = buildBoardModel(clusterScreens, allNames, []);
    const layout = computeClusterLayout(model.items, sizes, { columns: 1, gapX: BASE_GAP, gapY: BASE_GAP_Y, padding: 10 });
    // One column, so every item lies under the one before. A label is 18px high, 8px above its tile, on screen: 26 / zoom board px.
    const boxes = model.items.map((item) => {
      const name = item.type === "tile" ? item.screen : item.root;
      const tile = layout.tiles.find((t) => t.screen === name);
      const frame = layout.frames.find((f) => f.root === name);
      return { name, tileTop: tile.y, cardTop: frame ? frame.y : tile.y - 40, cardBottom: frame ? frame.y + frame.height : tile.y + tile.height + 16 };
    });
    for (let zoom = OVERVIEW_ZOOM_BELOW; zoom <= 200; zoom += 5) {
      const label = 26 / (zoom / 100);
      for (let i = 1; i < boxes.length; i++) {
        expect(boxes[i].tileTop - label, `${boxes[i].name} at ${zoom} %`).toBeGreaterThanOrEqual(boxes[i - 1].cardBottom);
      }
    }
  });

  // CHR-1366: the row's top edge is the tile top for every item; a plain tile's card reaches FRAME_HEADER above it, a cluster's frame starts there.
  it("single screens and clusters in one row share one top edge: cards, main tiles and labels", () => {
    for (const expanded of [[], ["cart"]]) {
      const model = buildBoardModel(clusterScreens, allNames, expanded);
      const layout = computeClusterLayout(model.items, sizes, { columns: 3, gapX: 10, gapY: 10, padding: 60 });
      const rowTop = layout.tiles.find((t) => t.screen === "dashboard").y;
      const cardTops = [];
      for (const item of model.items) {
        const name = item.type === "tile" ? item.screen : item.root;
        const tile = layout.tiles.find((t) => t.screen === name);
        expect(tile.y, `${name} tile (expanded: ${expanded.length > 0})`).toBe(rowTop);
        const frame = layout.frames.find((f) => f.root === name);
        cardTops.push(frame ? frame.y : tile.y - FRAME_HEADER);
      }
      expect(new Set(cardTops).size, `card tops ${cardTops} (expanded: ${expanded.length > 0})`).toBe(1);
    }
  });

  it("the grid's row gap holds a label (26px on screen) down to the overview zoom, with the card's own padding", () => {
    expect(26 / (OVERVIEW_ZOOM_BELOW / 100) + 16).toBeLessThanOrEqual(BASE_GAP_Y);
  });

  it("an expanded cluster is one row: the main screen and its variants side by side at native size, deeper levels as rows below, captions' room under each row", () => {
    const { layout } = layoutOf(["cart"]);
    const frame = layout.frames.find((f) => f.root === "cart");
    const at = (name) => layout.tiles.find((t) => t.screen === name);
    // depth 0 and 1 share a row
    expect(at("cart").y).toBe(at("cart-clear").y);
    expect(at("cart-clear").y).toBe(at("cart-two-items").y);
    expect(at("cart").x).toBeLessThan(at("cart-clear").x);
    expect(at("cart-clear").x).toBeLessThan(at("cart-two-items").x);
    expect(at("cart").width).toBe(100); // native size
    // depth 2 is the next row, with the first row's captions between
    const rowBottom = at("cart").y + at("cart").height;
    expect(at("cart-clear-confirm").y).toBeGreaterThanOrEqual(rowBottom + CAPTION_ROOM);
    expect(at("cart-clear-confirm").y).toBe(at("cart-clear-all").y);
    expect(at("cart-clear-confirm").x).toBe(at("cart").x); // rows start at the card's left padding
    for (const name of ["cart", "cart-clear", "cart-two-items", "cart-clear-no-save"]) {
      const t = at(name);
      expect(t.x).toBeGreaterThanOrEqual(frame.x);
      expect(t.x + t.width).toBeLessThanOrEqual(frame.x + frame.width);
      expect(t.y + t.height + CAPTION_ROOM).toBeLessThanOrEqual(frame.y + frame.height); // the caption room is inside the card
    }
    expect(at("cart").y).toBe(frame.y + frame.headerHeight); // the label of the main screen is in the header zone above
    expect(layout.mores).toEqual([]);
    expect(layout.connectors).toBeUndefined();
  });

  it("puts a '+N more' tile at the end of a capped row", () => {
    const many = [v("m"), ...Array.from({ length: 11 }, (_, i) => v(`m-${i}`, "m", "overlay"))];
    const model = buildBoardModel(many, many.map((s) => s.name), ["m"]);
    const layout = computeClusterLayout(model.items, {}, {});
    expect(layout.mores).toHaveLength(1);
    expect(layout.mores[0].names).toEqual(["m-8", "m-9", "m-10"]);
    const lastTile = layout.tiles.filter((t) => t.screen.startsWith("m-")).sort((a, b) => b.x - a.x)[0];
    expect(layout.mores[0].x).toBeGreaterThanOrEqual(lastTile.x + lastTile.width);
    expect(layout.mores[0].y).toBe(lastTile.y);
    const frame = layout.frames[0];
    expect(layout.mores[0].x + layout.mores[0].width).toBeLessThanOrEqual(frame.x + frame.width);
  });

  it("draws a row smaller when it would run past the maximum row width", () => {
    const many = [v("m"), ...Array.from({ length: 8 }, (_, i) => v(`m-${i}`, "m", "overlay"))];
    const wide = Object.fromEntries(many.map((s) => [s.name, { width: 1100, height: 640 }]));
    const layout = computeClusterLayout(buildBoardModel(many, many.map((s) => s.name), ["m"]).items, wide, {});
    const frame = layout.frames[0];
    expect(layout.tiles[0].width).toBeLessThan(1100);
    expect(layout.tiles[0].width).toBeGreaterThan(0.2 * 1100 - 1);
    expect(frame.width).toBeLessThanOrEqual(MAX_ROW_WIDTH + 2 * 24 + 1);
  });

  it("dimmed context ancestors do not count toward the per-level cap", () => {
    // root -> c0 (context, hidden by filter) and c1 -> eight shown grandchildren
    const screens = [v("r"), v("r-c0", "r", "overlay"), v("r-c1", "r", "overlay"), ...Array.from({ length: 8 }, (_, i) => v(`r-g${i}`, i % 2 ? "r-c1" : "r-c0", "step"))];
    const shown = screens.map((s) => s.name).filter((n) => n !== "r-c0" && n !== "r-c1" && n !== "r");
    const model = buildBoardModel(screens, [...shown, "r-c1"], ["r"]);
    // depth 1: c0 (context) + c1 (shown) - depth 2: 8 shown
    const level2 = model.clusters[0].levels.find((l) => l.depth === 2);
    expect(level2.tiles).toHaveLength(8);
    expect(level2.hidden).toEqual([]);
    const level1 = model.clusters[0].levels.find((l) => l.depth === 1);
    expect(level1.tiles.map((m) => m.screen).sort()).toEqual(["r-c0", "r-c1"]);
  });

  it("context ancestors stay tiles when the shown members of their level overflow the cap", () => {
    const screens = [v("m"), v("m-ctx", "m", "overlay"), ...Array.from({ length: 9 }, (_, i) => v(`m-ctx-${i}`, "m-ctx", "step")), ...Array.from({ length: 8 }, (_, i) => v(`m-${i}`, "m", "overlay"))];
    const shown = screens.map((s) => s.name).filter((n) => n !== "m-ctx");
    const model = buildBoardModel(screens, shown, ["m"]);
    const level1 = model.clusters[0].levels.find((l) => l.depth === 1);
    expect(level1.tiles).toHaveLength(9); // 8 shown + the context ancestor
    expect(level1.tiles.map((m) => m.screen)).toContain("m-ctx");
    expect(level1.hidden).toEqual([]);
    const level2 = model.clusters[0].levels.find((l) => l.depth === 2);
    expect(level2.tiles).toHaveLength(8);
    expect(level2.hidden.map((m) => m.screen)).toEqual(["m-ctx-8"]);
  });

  it("all-plain items lay out exactly like the flat grid", () => {
    const flat = computeBoardLayout(["a", "b", "c"], {}, { columns: 2 });
    expect(computeLayout([{ type: "tile", screen: "a" }, { type: "tile", screen: "b" }, { type: "tile", screen: "c" }], {}, { columns: 2 })).toEqual(flat);
  });
});

describe("edge endpoints on a cluster board", () => {
  const flow = (from, to) => ({ from, event: "tap", to, to_kind: "screen" });
  const build = (expanded, names = allNames) => {
    const model = buildBoardModel(clusterScreens, names, expanded);
    return computeClusterLayout(model.items, sizes, { columns: 3 });
  };

  it("resolves to the exact tile for a visible screen (both directions)", () => {
    const layout = build(["cart"]);
    const edge = resolveFlowEdge(layout, flow("cart-clear-no-save.out", "dashboard.x"));
    expect(edge.from.kind).toBe("tile");
    expect(edge.to.kind).toBe("tile");
    expect(edge.from.screen).toBe("cart-clear-no-save");
    expect(edge.sides).toBeDefined();
  });

  it("docks on the collapsed frame, keeping the real variant as the label, in both directions", () => {
    const layout = build([]);
    const into = resolveFlowEdge(layout, flow("plain.x", "dashboard-empty"));
    expect(into.to).toMatchObject({ kind: "frame", screen: "dashboard-empty" });
    expect(into.to.rect).toBe(layout.frames.find((f) => f.root === "dashboard"));
    expect(into.from.kind).toBe("tile");
    const out = resolveFlowEdge(layout, flow("cart-clear-confirm.go", "plain"));
    expect(out.from).toMatchObject({ kind: "frame", screen: "cart-clear-confirm" });
    expect(out.to.kind).toBe("tile"); // true direction kept: variant -> plain
    // the main screen of a collapsed cluster is still an exact tile
    expect(resolveEdgeEnd(layout, "cart").kind).toBe("tile");
  });

  it("docks on the '+N more' tile for a variant hidden by the per-depth cap", () => {
    const many = [v("m"), ...Array.from({ length: 11 }, (_, i) => v(`m-${i}`, "m", "overlay")), v("other")];
    const model = buildBoardModel(many, many.map((s) => s.name), ["m"]);
    const layout = computeClusterLayout(model.items, {}, {});
    const edge = resolveFlowEdge(layout, flow("other.x", "m-10"));
    expect(edge.to).toMatchObject({ kind: "more", screen: "m-10" });
    expect(edge.to.rect).toBe(layout.mores[0]);
    expect(resolveFlowEdge(layout, flow("other.x", "m-3")).to.kind).toBe("tile");
  });

  it("draws nothing for an edge that stays inside one docked cluster, or touches a screen that is not on the board", () => {
    const layout = build([]);
    expect(resolveFlowEdge(layout, flow("cart.x", "cart-clear"))).toBeNull(); // main tile -> own variant (docked)
    expect(resolveFlowEdge(layout, flow("cart-clear.x", "cart-two-items"))).toBeNull(); // both docked in one frame
    expect(resolveFlowEdge(build([], ["plain"]), flow("plain.x", "dashboard"))).toBeNull(); // dashboard hidden by the filter
  });

  it("an edge from a tile to a variant hidden in its own expanded cluster's '+N more' tile is drawn", () => {
    const many = [v("m"), ...Array.from({ length: 11 }, (_, i) => v(`m-${i}`, "m", "overlay"))];
    const model = buildBoardModel(many, many.map((s) => s.name), ["m"]);
    const layout = computeClusterLayout(model.items, {}, {});
    const edge = resolveFlowEdge(layout, flow("m.x", "m-10"));
    expect(edge).not.toBeNull();
    expect(edge.to).toMatchObject({ kind: "more", screen: "m-10" });
  });

  it("an edge between two exact tiles inside an expanded cluster is drawn", () => {
    expect(resolveFlowEdge(build(["cart"]), flow("cart.x", "cart-clear"))).not.toBeNull();
  });
});

describe("Fit all with clusters", () => {
  const options = { columns: 3, gapX: 20, gapY: 20, padding: 20 };
  it("accounts for cluster sizes: the fitted content is inside the viewport and expanding makes the zoom smaller", () => {
    const collapsed = buildBoardModel(clusterScreens, allNames, []).items;
    const expanded = buildBoardModel(clusterScreens, allNames, ["cart"]).items;
    const viewport = [1200, 800];
    const zoomCollapsed = computeFitAllZoom(collapsed, sizes, ...viewport, options, 1, 400);
    const zoomExpanded = computeFitAllZoom(expanded, sizes, ...viewport, options, 1, 400);
    expect(zoomExpanded).toBeLessThan(zoomCollapsed);
    for (const [items, zoom] of [[collapsed, zoomCollapsed], [expanded, zoomExpanded]]) {
      const layout = computeLayout(items, sizes, { ...options, scale: 1 });
      expect(layout.contentWidth * (zoom / 100)).toBeLessThanOrEqual(viewport[0] + 1e-6);
      expect(layout.contentHeight * (zoom / 100)).toBeLessThanOrEqual(viewport[1] + 1e-6);
    }
  });
  it("still picks a column count for cluster items", () => {
    const items = buildBoardModel(clusterScreens, allNames, ["cart"]).items;
    const columns = computeBoardColumns(items, sizes, 1200, 800, options);
    expect(columns).toBeGreaterThanOrEqual(1);
    expect(columns).toBeLessThanOrEqual(items.length);
  });
});

// A tile's name label is drawn ABOVE the tile, outside its box. The frame layout has to leave that room, or the label lands on the frame header (or on the tile above).
describe("label room in cluster frames", () => {
  const options = { columns: 3, gapX: 10, gapY: 10, padding: 10 };
  const layoutOf = (expanded) => computeClusterLayout(buildBoardModel(clusterScreens, allNames, expanded).items, sizes, options);
  /** The y the tile's label starts at. */
  const top = (tile) => tile.y - tileAboveExtent();

  it("the label of the main tile stays inside the collapsed frame", () => {
    const layout = layoutOf([]);
    for (const root of ["cart", "dashboard"]) {
      const frame = layout.frames.find((f) => f.root === root);
      const main = layout.tiles.find((t) => t.screen === root);
      expect(top(main)).toBeGreaterThanOrEqual(frame.y);
      expect(main.y + main.height).toBeLessThanOrEqual(frame.y + frame.height);
    }
  });

  it("an expanded frame holds the first tile of every column and clears the tile above for the rest", () => {
    const layout = layoutOf(["cart"]);
    const frame = layout.frames.find((f) => f.root === "cart");
    const inFrame = layout.tiles.filter((t) => frame.members.includes(t.screen));
    expect(inFrame.length).toBe(6);
    for (const tile of inFrame) {
      expect(top(tile), `${tile.screen} vs frame top`).toBeGreaterThanOrEqual(frame.y);
      for (const above of inFrame) {
        const sameColumn = above.x < tile.x + tile.width && tile.x < above.x + above.width;
        if (above !== tile && sameColumn && above.y < tile.y) expect(top(tile), `${tile.screen} vs ${above.screen}`).toBeGreaterThanOrEqual(above.y + above.height);
      }
      expect(tile.y + tile.height).toBeLessThanOrEqual(frame.y + frame.height);
    }
  });
});

describe("planTileFocus (CHR-1364)", () => {
  const free = { left: 0, top: 0, width: 1000, height: 800 };
  const base = { free, pad: { left: 0, top: 0 }, scroll: { left: 0, top: 0 }, room: 0 };
  it("leaves a fully visible tile alone", () => {
    expect(planTileFocus({ ...base, zoom: 100, tile: { x: 100, y: 100, width: 300, height: 400 } })).toEqual({ move: false, zoom: 100 });
  });
  it("pans to a tile outside the free area without touching a readable zoom", () => {
    expect(planTileFocus({ ...base, zoom: 80, tile: { x: 3000, y: 100, width: 300, height: 400 } })).toEqual({ move: true, zoom: 80 });
  });
  it("zooms in to 50 % when the tile would be smaller", () => {
    expect(planTileFocus({ ...base, zoom: 15, tile: { x: 9000, y: 100, width: 300, height: 400 } })).toEqual({ move: true, zoom: 50 });
  });
  it("zooms out to fit a tile larger than the free area", () => {
    const plan = planTileFocus({ ...base, zoom: 100, tile: { x: 100, y: 100, width: 600, height: 1600 } });
    expect(plan).toEqual({ move: true, zoom: 50 });
  });
});
