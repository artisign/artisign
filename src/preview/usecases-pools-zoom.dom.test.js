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
