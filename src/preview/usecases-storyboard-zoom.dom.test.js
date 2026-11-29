// @vitest-environment jsdom
//
// Fit and zoom of the storyboard's flow (CHR-1307): a short flow opens at 100 %, a long one at Fit, Fit follows the canvas width
// until the human zooms by hand, and a manual zoom survives a resize. jsdom has no layout, so the measures are stubbed: the flow
// grid is `natural` px wide (at any scale, as layout units are), the scroller `available` px.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createStoryboard } from "./usecases-storyboard.js";
import { makePool, baseBundle, rawUseCase } from "./usecases.test-helper.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let natural;
let available;
let resizes;
let board;
let changes;

const manySteps = Array.from({ length: 8 }, (_, i) => ({ id: `s${i + 1}`, actor: i % 2 ? "dex" : "dana", action: `Does thing number ${i + 1} on the way through a long flow`, target: { screen: "editor" } }));
const lanes = [
  { id: "a", title: "First way", from: "s3", rejoin: "s5", when: [{ subject: "system", property: "p", op: "eq", value: true }], steps: [{ id: "a-1", actor: "system", action: "Says so", target: { screen: "editor" } }] },
  { id: "b", title: "Second way", from: "s3", steps: [{ id: "b-1", actor: "dana", action: "Goes on", target: { screen: "editor" } }] },
];
const longFlow = { ...baseBundle, use_case: { ...baseBundle.use_case, steps: manySteps, branches: lanes } };
const shortFlow = { ...baseBundle, use_case: { ...baseBundle.use_case, steps: manySteps.slice(0, 2), branches: [] } };

const ctx = (bundle) => ({ project: "/p", bundle, base: bundle, source: rawUseCase, variantId: null, pool: makePool(), paused: null, handlers: {} });

function mount(bundle) {
  const root = document.createElement("div");
  document.body.replaceChildren(root);
  board = createStoryboard({ root, fetchRender: async () => ({ ok: true, html: "<main></main>" }), onZoomChange: () => changes++ });
  board.show(ctx(bundle));
  return root;
}

/** A window resize: the canvas gets another width, the observer fires. */
function resizeTo(width) {
  available = width;
  for (const callback of resizes) callback();
}

beforeEach(() => {
  document.body.innerHTML = "";
  natural = 1400;
  available = 1000;
  resizes = [];
  changes = 0;
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function () {
    return this.classList.contains("sb-flow") ? natural : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function () {
    return this.classList.contains("sb-flow") ? 600 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function () {
    return this.classList.contains("sb-flow-scroll") ? available : 0;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback) {
        resizes.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the Fit decision", () => {
  it("a short flow opens at 100 %, not at Fit", () => {
    natural = 800;
    const root = mount(shortFlow);
    expect(board.zoom.state()).toEqual({ zoom: 1, scale: 1, manual: null });
    expect($(".sb-flow", root).style.transform).toBe("");
    expect($(".sb-flow", root).dataset.size).toBe("full");
  });

  it("a long flow opens at Fit: scaled until the main flow and the outcome fit the canvas", () => {
    const root = mount(longFlow);
    const state = board.zoom.state();
    expect(state.zoom).toBe("fit");
    expect(state.scale).toBeCloseTo(1000 / 1400, 3);
    expect($(".sb-flow", root).style.transform).toBe(`scale(${state.scale})`);
    expect($(".sb-flow-zoom", root).style.width).toBe(`${Math.ceil(1400 * state.scale)}px`);
    expect($(".sb-flow", root).dataset.size).toBe("compact");
  });

  it("the branch lanes are part of the scaled grid, under their fork step", () => {
    const root = mount(longFlow);
    const forks = $$(".sb-flow > .sb-fork[data-fork=step]", root);
    expect(forks).toHaveLength(1);
    expect($$(".sb-lane", forks[0])).toHaveLength(2);
    expect(forks[0].style.gridColumn).toBe("3");
  });

  it("the lanes keep their full size while the main flow shrinks (design), and give up size only when Fit would get unreadable", () => {
    const root = mount(longFlow);
    expect($(".sb-flow", root).style.getPropertyValue("--sb-lane")).toBe("1");
    // A flow so wide that even the lanes at 70 % cannot keep Fit above the readable limit: the lanes end at the smallest size.
    natural = 4000;
    resizeTo(1000);
    expect($(".sb-flow", root).style.getPropertyValue("--sb-lane")).toBe("0.7");
  });

  it("far out, the cards keep number, avatar and shot and drop their text", () => {
    natural = 10000;
    const root = mount(longFlow);
    expect($(".sb-flow", root).dataset.size).toBe("tiny");
  });

  it("the full action text is the accessible name of a card, clamped or not", () => {
    const root = mount(longFlow);
    const card = $("[data-step=s1]", root);
    expect(card.getAttribute("aria-label")).toBe("Step 1, Dana: Does thing number 1 on the way through a long flow");
    expect(card.dataset.tooltip).toBe("Does thing number 1 on the way through a long flow");
  });
});

describe("Fit follows the canvas, a manual zoom does not", () => {
  it("is recomputed when the canvas changes width", () => {
    mount(longFlow);
    resizeTo(700);
    expect(board.zoom.state().scale).toBeCloseTo(0.5, 3);
    resizeTo(1500); // wide enough now: back to 100 %, no longer fitting
    expect(board.zoom.state()).toEqual({ zoom: 1, scale: 1, manual: null });
  });

  it("a manual zoom survives a resize", () => {
    const root = mount(longFlow);
    board.zoom.set(0.75);
    expect(board.zoom.state()).toEqual({ zoom: 0.75, scale: 0.75, manual: 0.75 });
    resizeTo(600);
    expect(board.zoom.state().scale).toBe(0.75);
    expect($(".sb-flow", root).style.transform).toBe("scale(0.75)");
  });

  it("a manual zoom also survives a reload of the same case, but not another case", () => {
    mount(longFlow);
    board.zoom.set(1);
    board.show(ctx({ ...longFlow }));
    expect(board.zoom.state().scale).toBe(1);
    const other = { ...longFlow, use_case: { ...longFlow.use_case, id: "another" } };
    board.show(ctx(other));
    expect(board.zoom.state().zoom).toBe("fit");
  });

  it("Fit hands the decision back to the canvas", () => {
    mount(longFlow);
    board.zoom.set(2);
    resizeTo(700);
    expect(board.zoom.state().scale).toBe(2);
    board.zoom.set("fit");
    expect(board.zoom.state().zoom).toBe("fit");
    expect(board.zoom.state().scale).toBeCloseTo(0.5, 3);
  });

  it("Fit on a short flow stays at 100 % with Fit on", () => {
    natural = 800;
    mount(shortFlow);
    board.zoom.set("fit");
    expect(board.zoom.state()).toEqual({ zoom: "fit", scale: 1, manual: "fit" });
  });

  it("zooms stay inside 5 to 200 %", () => {
    mount(longFlow);
    board.zoom.set(9);
    expect(board.zoom.state().scale).toBe(2);
    board.zoom.set(0.001);
    expect(board.zoom.state().scale).toBe(0.05);
  });

  it("the mouse wheel zooms by hand, around the flow", () => {
    const root = mount(longFlow);
    const before = board.zoom.state().scale;
    $(".sb-flow-section", root).dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
    const after = board.zoom.state();
    expect(after.scale).toBeGreaterThan(before);
    expect(after.manual).toBe(after.scale);
  });

  it("tells the shell when the zoom changes and when the flow goes", () => {
    mount(longFlow);
    const shown = changes;
    board.zoom.set(1);
    expect(changes).toBeGreaterThan(shown);
    board.hide();
    expect(board.zoom.state()).toBeNull();
  });
});
