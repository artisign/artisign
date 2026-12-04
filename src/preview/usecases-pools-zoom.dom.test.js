// @vitest-environment jsdom
//
// CHR-1326 — the pools on the free-moving canvas: opens at 100 %, Fit frames the whole block inside the free area, a pan or zoom by hand turns Fit
// off, each pool keeps its own zoom for the session, the limits are the pill's. jsdom has no layout, so the sizes a block "has" are stubbed.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { createPoolsZoom } from "./usecases-pools-zoom.js";

let surface;
let onChange;

/** A block at (352, 122) in a 1440 x 900 surface, `width` x `height` unscaled. */
function block(width = 808, height = 2000) {
  const el = document.createElement("div");
  for (const [prop, value] of Object.entries({ offsetWidth: width, offsetHeight: height, scrollWidth: width, scrollHeight: height, offsetLeft: 352, offsetTop: 122 })) Object.defineProperty(el, prop, { configurable: true, get: () => value });
  surface.append(el);
  return el;
}

beforeEach(() => {
  document.body.innerHTML = '<div id="surface"></div>';
  surface = document.getElementById("surface");
  surface.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900, x: 0, y: 0 });
  Object.defineProperty(surface, "clientWidth", { configurable: true, get: () => 1440 });
  onChange = vi.fn();
});

describe("pools zoom", () => {
  it("opens a pool at 100 % at its start position, with nothing pinned", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    const el = block();
    zoom.attach("personas", el);
    expect(zoom.state()).toEqual({ zoom: 1, scale: 1, manual: null });
    expect(el.style.transform).toBe("");
  });

  it("has no zoom while no pool page is on screen", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    expect(zoom.state()).toBeNull();
    zoom.attach("personas", block());
    zoom.detach();
    expect(zoom.state()).toBeNull();
  });

  it("zooms by the pill and clamps to the pill's limits (5-200 %)", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    const el = block();
    zoom.attach("personas", el);
    zoom.set(1.5);
    expect(zoom.state()).toMatchObject({ scale: 1.5, manual: 1.5 });
    expect(el.style.transform).toContain("scale(1.5)");
    zoom.set(10);
    expect(zoom.state().scale).toBe(2);
    zoom.set(0.001);
    expect(zoom.state().scale).toBe(0.05);
  });

  it("a zoom keeps the point under the cursor, and the centre of the free area for the pill, in place (CHR-1361)", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    const el = block();
    zoom.attach("personas", el);
    // jsdom has no layout: the block's rect follows its own transform,
    const pose = () => {
      const [, tx = "0", ty = "0"] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(el.style.transform) ?? [];
      return { x: 352 + Number(tx), y: 122 + Number(ty), z: Number(/scale\(([\d.]+)\)/.exec(el.style.transform)?.[1] ?? 1) };
    };
    el.getBoundingClientRect = () => {
      const { x, y, z } = pose();
      return { left: x, top: y, right: x + 808 * z, bottom: y + 2000 * z, width: 808 * z, height: 2000 * z, x, y, toJSON: () => ({}) };
    };
    const near = (actual, wanted) => {
      expect(Math.abs(actual[0] - wanted[0])).toBeLessThanOrEqual(1);
      expect(Math.abs(actual[1] - wanted[1])).toBeLessThanOrEqual(1);
    };
    // a pinch: the point under the cursor stays
    const cursor = [500, 300];
    for (let step = 0; step < 3; step++) {
      const { x, y, z } = pose();
      const content = [(cursor[0] - x) / z, (cursor[1] - y) / z];
      zoom.zoomAt(1.25, cursor[0], cursor[1]);
      const after = pose();
      near([after.x + content[0] * after.z, after.y + content[1] * after.z], cursor);
    }
    // the pill: the centre of the free area (the block's width, down to 74 px above the window's bottom) stays
    const centre = [352 + 808 / 2, (122 + 900 - 74) / 2];
    for (const target of [0.5, 0.8, 1.4]) {
      const { x, y, z } = pose();
      const content = [(centre[0] - x) / z, (centre[1] - y) / z];
      zoom.set(target);
      const after = pose();
      near([after.x + content[0] * after.z, after.y + content[1] * after.z], centre);
    }
  });

  it("Fit frames the whole block in the free area and centres it on the axis with room left", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    const el = block(808, 1408); // free height: 900 - 74 - 122 = 704, so half the height
    zoom.attach("personas", el);
    zoom.set("fit");
    expect(zoom.state()).toMatchObject({ zoom: "fit", manual: "fit" });
    expect(zoom.state().scale).toBeCloseTo(0.5, 2);
    expect(el.style.transform).toMatch(/translate\(202px, 0px\) scale\(0\.5/); // (808 - 404) / 2 across, nothing down
  });

  it("a block that fits stays at 100 % when Fit is asked for", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    zoom.attach("personas", block(808, 300));
    zoom.set("fit");
    expect(zoom.state()).toMatchObject({ zoom: "fit", scale: 1 });
  });

  it("a pan by hand turns Fit off and pins the view where it is", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    const el = block(808, 1408);
    zoom.attach("personas", el);
    zoom.set("fit");
    surface.dispatchEvent(new WheelEvent("wheel", { deltaX: 12.5, deltaY: 7.5, bubbles: true, cancelable: true, clientX: 700, clientY: 400 }));
    expect(zoom.state().zoom).not.toBe("fit");
    expect(typeof zoom.state().manual).toBe("number");
  });

  it("each pool keeps its own zoom and pan: switching returns to where it was left, and a redraw keeps it", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    zoom.attach("personas", block());
    zoom.set(1.5);
    zoom.attach("world", block());
    expect(zoom.state()).toEqual({ zoom: 1, scale: 1, manual: null });
    zoom.set("fit");
    const redrawn = block();
    zoom.attach("personas", redrawn); // the tab switch (or a redraw after a data change) draws a new page
    expect(zoom.state()).toMatchObject({ scale: 1.5, manual: 1.5 });
    expect(redrawn.style.transform).toContain("scale(1.5)");
    zoom.attach("world", block());
    expect(zoom.state().zoom).toBe("fit");
  });

  it("tells the shell when the state the pill shows changes", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    zoom.attach("personas", block());
    onChange.mockClear();
    zoom.set(1.25);
    expect(onChange).toHaveBeenCalled();
  });
});

describe("pools zoom, review round 1", () => {
  it("forgets every pool's zoom and pan on a project switch (reset): the next project's pools open at 100 %", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    zoom.attach("personas", block());
    zoom.set(1.5);
    zoom.reset();
    expect(zoom.state()).toBeNull();
    const el = block();
    zoom.attach("personas", el);
    expect(zoom.state()).toEqual({ zoom: 1, scale: 1, manual: null });
    expect(el.style.transform).toBe("");
  });

  /** A world table that can scroll sideways, inside the block. */
  function withTable(el, { scrollable }) {
    const table = document.createElement("div");
    table.className = "uc-ps-table";
    Object.defineProperty(table, "scrollWidth", { configurable: true, get: () => (scrollable ? 1200 : 400) });
    Object.defineProperty(table, "clientWidth", { configurable: true, get: () => 400 });
    const cell = document.createElement("span");
    table.append(cell);
    el.append(table);
    return cell;
  }
  const wheel = (target, init) => {
    const evt = new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: 700, clientY: 400, ...init });
    target.dispatchEvent(evt);
    return evt;
  };

  it("zooms the canvas, not the page, on a pinch or Ctrl+wheel over a table", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    const el = block();
    zoom.attach("world", el);
    const cell = withTable(el, { scrollable: true });
    const evt = wheel(cell, { ctrlKey: true, deltaY: -10 });
    expect(evt.defaultPrevented).toBe(true); // the browser's page zoom never happens
    expect(zoom.state().scale).toBeGreaterThan(1);
  });

  it("pans the canvas on a vertical two-finger scroll over a table", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    const el = block();
    zoom.attach("world", el);
    const cell = withTable(el, { scrollable: true });
    const evt = wheel(cell, { deltaX: 0.5, deltaY: 12.5 });
    expect(evt.defaultPrevented).toBe(true);
    expect(el.style.transform).toMatch(/translate\(/);
  });

  it("leaves a sideways scroll to a table that can scroll sideways, and pans when it cannot", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    const el = block();
    zoom.attach("world", el);
    const scrolls = withTable(el, { scrollable: true });
    const sideways = wheel(scrolls, { deltaX: 40.5, deltaY: 2.5 });
    expect(sideways.defaultPrevented).toBe(false); // the table scrolls itself
    expect(el.style.transform).toBe("");
    const fixed = withTable(el, { scrollable: false });
    const panned = wheel(fixed, { deltaX: 40.5, deltaY: 2.5 });
    expect(panned.defaultPrevented).toBe(true);
    expect(el.style.transform).toMatch(/translate\(/);
  });

  it("reveals an element outside the free area by the least pan, and pins the view there", () => {
    const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
    const el = block();
    zoom.attach("personas", el);
    const far = document.createElement("div");
    far.getBoundingClientRect = () => ({ left: 400, right: 600, top: 900, bottom: 1000, width: 200, height: 100, x: 400, y: 900 });
    el.append(far);
    zoom.reveal(far);
    expect(el.style.transform).toBe("translate(0px, -174px)"); // its bottom (1000) lands at the free area's bottom line (900 - 74 = 826)
    expect(typeof zoom.state().manual).toBe("number");
  });

  describe("focusing a card (CHR-1328)", () => {
    const card = (el) => {
      const c = document.createElement("div");
      c.getBoundingClientRect = () => ({ left: 600, right: 700, top: 300, bottom: 350, width: 100, height: 50, x: 600, y: 300 });
      el.append(c);
      return c;
    };

    it("brings the card to the middle of the free area and pins the view there", () => {
      const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
      const el = block();
      zoom.attach("personas", el);
      zoom.focusOn(card(el));
      // the free area is x 352-1160, y 122-826: its middle (756, 474) minus the card's (650, 325)
      expect(el.style.transform).toBe("translate(106px, 149px)");
      expect(zoom.state()).toMatchObject({ scale: 1, manual: 1 });
    });

    it("zooms a smaller view to 100 %, and keeps a larger one", () => {
      const zoom = createPoolsZoom({ surfaceEl: surface, onChange });
      const el = block();
      zoom.attach("personas", el);
      zoom.set(0.5);
      zoom.focusOn(card(el));
      expect(zoom.state().scale).toBe(1);
      zoom.set(1.5);
      zoom.focusOn(card(el));
      expect(zoom.state().scale).toBe(1.5);
    });
  });
});
