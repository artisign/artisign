// @vitest-environment jsdom
//
// jsdom needed (not the fast node environment other pure-math modules use
// like canvas.test.js) since applyMockupZoom reads/writes real DOM
// elements — but layout (clientWidth/scrollWidth) is stubbed since jsdom
// never actually lays anything out. Mirrors the applyCanvas/fitScale split.
import { describe, it, expect } from "vitest";
import { applyMockupZoom, applyMockupCanvas } from "./mockup-zoom.js";

/** Builds a paneEl > wrapperEl > columnsEl chain with stubbed layout sizes. */
function setup({ paneW, paneH, columnsW, columnsH }) {
  const paneEl = document.createElement("div");
  Object.defineProperty(paneEl, "clientWidth", { value: paneW });
  Object.defineProperty(paneEl, "clientHeight", { value: paneH });

  const wrapperEl = document.createElement("div");
  const columnsEl = document.createElement("div");
  Object.defineProperty(columnsEl, "scrollWidth", { value: columnsW, configurable: true });
  Object.defineProperty(columnsEl, "scrollHeight", { value: columnsH, configurable: true });

  wrapperEl.appendChild(columnsEl);
  paneEl.appendChild(wrapperEl);
  return { paneEl, wrapperEl, columnsEl };
}

describe("applyMockupZoom", () => {
  it("scales the columns row down to fit the pane at zoom 'fit'", () => {
    const { paneEl, wrapperEl, columnsEl } = setup({ paneW: 500, paneH: 900, columnsW: 1000, columnsH: 400 });
    applyMockupZoom({ paneEl, columnsEl, zoom: "fit" });

    expect(columnsEl.style.transform).toBe("scale(0.5)");
    expect(columnsEl.style.transformOrigin).toBe("top left");
    expect(wrapperEl.style.width).toBe("500px");
    expect(wrapperEl.style.height).toBe("200px");
  });

  it("caps 'fit' at 1 instead of upscaling a row smaller than the pane", () => {
    const { paneEl, wrapperEl, columnsEl } = setup({ paneW: 2000, paneH: 2000, columnsW: 400, columnsH: 200 });
    applyMockupZoom({ paneEl, columnsEl, zoom: "fit" });

    expect(columnsEl.style.transform).toBe("scale(1)");
    expect(wrapperEl.style.width).toBe("400px");
    expect(wrapperEl.style.height).toBe("200px");
  });

  it("applies a fixed zoom level as-is, ignoring the pane size", () => {
    const { paneEl, wrapperEl, columnsEl } = setup({ paneW: 100, paneH: 100, columnsW: 400, columnsH: 200 });
    applyMockupZoom({ paneEl, columnsEl, zoom: 2 });

    expect(columnsEl.style.transform).toBe("scale(2)");
    expect(wrapperEl.style.width).toBe("800px");
    expect(wrapperEl.style.height).toBe("400px");
  });

  it("subtracts the pane's own padding from the available space instead of overestimating room by it", () => {
    const { paneEl, wrapperEl, columnsEl } = setup({ paneW: 520, paneH: 500, columnsW: 1000, columnsH: 400 });
    paneEl.style.padding = "20px"; // matches #mockup-view's real padding: $spacing-2xl in style.css
    applyMockupZoom({ paneEl, columnsEl, zoom: "fit" });

    // Content-box width is 520 - 2*20 = 480, not the raw clientWidth (520).
    expect(columnsEl.style.transform).toBe("scale(0.48)");
    expect(wrapperEl.style.width).toBe("480px");
  });

  it("re-measures scrollHeight on every call — a wrapper sized while a column was still at its placeholder height is corrected once the real (taller) content is known", () => {
    const { paneEl, wrapperEl, columnsEl } = setup({ paneW: 900, paneH: 900, columnsW: 800, columnsH: 200 });
    applyMockupZoom({ paneEl, columnsEl, zoom: "fit" });
    expect(wrapperEl.style.height).toBe("200px"); // content still shorter than the pane, no shrink needed yet

    // The real variant turns out to be much taller than the pane (e.g. an
    // iframe whose height only settles one rAF after `load` — see
    // iframe-fit.js's onFitted). A later re-application must reflect the
    // NEW scrollHeight, not keep sizing the wrapper off the stale one.
    Object.defineProperty(columnsEl, "scrollHeight", { value: 1800, configurable: true });
    applyMockupZoom({ paneEl, columnsEl, zoom: "fit" });

    expect(columnsEl.style.transform).toBe("scale(0.5)"); // now height-bound: 900/1800
    expect(wrapperEl.style.height).toBe("900px");
    expect(wrapperEl.style.width).toBe("400px"); // 800 * 0.5, not the earlier call's width
  });

  it("does nothing when columnsEl has no parent (not yet attached)", () => {
    const paneEl = document.createElement("div");
    const columnsEl = document.createElement("div");
    expect(() => applyMockupZoom({ paneEl, columnsEl, zoom: "fit" })).not.toThrow();
  });

  it("publishes --zoom and pushes the frame down by what the counter-scaled header lacks", () => {
    const { paneEl, wrapperEl, columnsEl } = setup({ paneW: 500, paneH: 900, columnsW: 1000, columnsH: 400 });
    const head = document.createElement("div");
    head.className = "mockup-column-head";
    Object.defineProperty(head, "offsetHeight", { value: 40 });
    columnsEl.appendChild(head);
    applyMockupZoom({ paneEl, columnsEl, zoom: "fit" });

    expect(columnsEl.style.getPropertyValue("--zoom")).toBe("0.5");
    // Painted at 40px after counter-scaling, allotted 40 * 0.5: the row (pre-scale units) needs 40 / 0.5 - 40 more.
    expect(head.style.marginBottom).toBe("40px");
    expect(wrapperEl.style.width).toBe("500px");
  });

  it("settles Fit on the first call and again after 200% -> Fit, header margins included", () => {
    const { paneEl, wrapperEl, columnsEl } = setup({ paneW: 500, paneH: 900, columnsW: 1000, columnsH: 400 });
    const head = document.createElement("div");
    head.className = "mockup-column-head";
    Object.defineProperty(head, "offsetHeight", { value: 40 });
    columnsEl.appendChild(head);
    // The row is 400px of frames plus whatever the header margin adds — so the measured height depends on the zoom.
    Object.defineProperty(columnsEl, "scrollHeight", { get: () => 400 + parseFloat(head.style.marginBottom || "0"), configurable: true });

    applyMockupZoom({ paneEl, columnsEl, zoom: "fit" });
    expect(wrapperEl.style.width).toBe("500px");
    expect(wrapperEl.style.height).toBe("220px"); // (400 + 40) * 0.5, not 400 * 0.5

    applyMockupZoom({ paneEl, columnsEl, zoom: 2 });
    expect(wrapperEl.style.width).toBe("2000px");
    expect(wrapperEl.style.height).toBe("760px"); // (400 - 20) * 2: no overflow beyond the measured row

    applyMockupZoom({ paneEl, columnsEl, zoom: "fit" });
    expect(columnsEl.style.getPropertyValue("--zoom")).toBe("0.5");
    expect(wrapperEl.style.height).toBe("220px");
  });

  it("adds no margin at zoom 1 and removes room above 1", () => {
    const { paneEl, columnsEl } = setup({ paneW: 2000, paneH: 2000, columnsW: 400, columnsH: 200 });
    const head = document.createElement("div");
    head.className = "mockup-column-head";
    Object.defineProperty(head, "offsetHeight", { value: 40 });
    columnsEl.appendChild(head);
    applyMockupZoom({ paneEl, columnsEl, zoom: 1 });
    expect(head.style.marginBottom).toBe("0px");
    applyMockupZoom({ paneEl, columnsEl, zoom: 2 });
    expect(head.style.marginBottom).toBe("-20px");
  });

  it("sizes the wrapper to the full scaled content at every fixed zoom, content far taller than the header", () => {
    const { paneEl, wrapperEl, columnsEl } = setup({ paneW: 1200, paneH: 800, columnsW: 2000, columnsH: 900 });
    const head = document.createElement("div");
    head.className = "mockup-column-head";
    Object.defineProperty(head, "offsetHeight", { value: 120 });
    columnsEl.appendChild(head);
    // 900px of frame plus whatever the header margin adds.
    Object.defineProperty(columnsEl, "scrollHeight", { get: () => 900 + parseFloat(head.style.marginBottom || "0"), configurable: true });

    for (const [zoom, height] of [
      [1, 900],
      [0.5, (900 + 120 / 0.5 - 120) * 0.5],
      [2, (900 + 120 / 2 - 120) * 2],
    ]) {
      applyMockupZoom({ paneEl, columnsEl, zoom });
      expect(wrapperEl.style.height, `zoom ${zoom}`).toBe(`${height}px`);
      expect(wrapperEl.style.width, `zoom ${zoom}`).toBe(`${2000 * zoom}px`);
      expect(columnsEl.style.transform, `zoom ${zoom}`).toBe(`scale(${zoom})`);
    }
  });
});


/** A pane > holder > row chain like mockup-view.js renders, with the pane's and the row's layout sizes stubbed. */
function canvasSetup({ paneW, paneH, rowW, rowH }) {
  const paneEl = document.createElement("div");
  Object.defineProperty(paneEl, "clientWidth", { value: paneW });
  Object.defineProperty(paneEl, "clientHeight", { value: paneH });
  const holderEl = document.createElement("div");
  holderEl.className = "mockup-columns-wrap";
  const rowEl = document.createElement("div");
  rowEl.className = "mockup-columns";
  Object.defineProperty(rowEl, "offsetWidth", { value: rowW });
  Object.defineProperty(rowEl, "offsetHeight", { value: rowH });
  holderEl.appendChild(rowEl);
  paneEl.appendChild(holderEl);
  return { paneEl, holderEl };
}

describe("applyMockupCanvas (CHR-1357)", () => {
  const insets = { left: 100, right: 100, top: 50, bottom: 50 };

  it("does nothing while no row is rendered", () => {
    expect(applyMockupCanvas({ paneEl: document.createElement("div"), zoom: "fit" })).toBeNull();
  });

  it("sizes the holder to the row's own box and fits it into the free area, centred like a screen", () => {
    const { paneEl, holderEl } = canvasSetup({ paneW: 1000, paneH: 800, rowW: 1600, rowH: 400 });
    const applied = applyMockupCanvas({ paneEl, zoom: "fit", topInset: 30, insets });
    // free area 800 x (800 - 100 - 30) = 800 x 670 -> width limits the fit
    expect(holderEl.style.width).toBe("1600px");
    expect(holderEl.style.height).toBe("400px");
    expect(holderEl.style.transform).toBe("scale(0.5)");
    expect(holderEl.style.getPropertyValue("--zoom")).toBe("0.5");
    expect(holderEl.style.left).toBe("100px");
    expect(holderEl.style.top).toBe("315px"); // 50 + 30 + (670 - 200) / 2
    expect(applied).toMatchObject({ width: 1600, height: 400 });
  });

  it("never clips: a row wider than the pane at a fixed zoom keeps its full box and scrolls", () => {
    const { paneEl, holderEl } = canvasSetup({ paneW: 500, paneH: 500, rowW: 2000, rowH: 300 });
    applyMockupCanvas({ paneEl, zoom: 1, insets });
    expect(holderEl.style.width).toBe("2000px");
    expect(holderEl.style.left).toBe("100px"); // an overflowing axis starts at the free area's edge and scrolls
    expect(paneEl.style.getPropertyValue("--room-w")).toBe("2200px"); // far edge + the right inset: scroll room under the cards
  });

  it("moves a row that fits by the pan offset, kept inside the pane", () => {
    const { paneEl, holderEl } = canvasSetup({ paneW: 1000, paneH: 800, rowW: 400, rowH: 200 });
    const applied = applyMockupCanvas({ paneEl, zoom: 1, insets, pan: { x: 40, y: -10 } });
    expect(holderEl.style.left).toBe("340px"); // centred at 100 + (800 - 400) / 2, plus 40
    expect(applied?.pan).toEqual({ x: 40, y: -10 });
  });
});
