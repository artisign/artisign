// @vitest-environment jsdom
//
// Fit and zoom of the storyboard's flow (CHR-1307): a short flow opens at 100 %, a long one at Fit, Fit follows the canvas width
// until the human zooms by hand, and a manual zoom survives a resize. jsdom has no layout, so the measures are stubbed: the flow
// grid is `natural` px wide (at any scale, as layout units are), the scroller `available` px.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createStoryboard } from "./usecases-storyboard.js";
import { makePool, baseBundle, rawUseCase } from "./usecases.test-helper.js";

/** The block's transform without its scale: where the pan has put it. */
const placed = (root) => ($(".sb", root).style.transform.replace(/\s*scale\([^)]*\)/, ""));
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
    expect($(".sb", root).style.transform).toBe("");
    expect($(".sb-flow", root).dataset.size).toBe("full");
  });

  it("a long flow opens at Fit: scaled until the main flow and the outcome fit the canvas", () => {
    const root = mount(longFlow);
    const state = board.zoom.state();
    expect(state.zoom).toBe("fit");
    expect(state.scale).toBeCloseTo(1000 / 1400, 3);
    expect($(".sb", root).style.transform).toBe(`scale(${state.scale})`); // the whole block scales, header included
    expect($(".sb-flow", root).dataset.size).toBe("compact");
  });

  it("the branch lanes are part of the scaled grid, under their fork step", () => {
    const root = mount(longFlow);
    const forks = $$(".sb-flow > .sb-fork[data-fork=step]", root);
    expect(forks).toHaveLength(1);
    expect($$(".sb-lane", forks[0])).toHaveLength(2);
    expect(forks[0].style.gridColumn).toBe("3");
  });

  it("the branch lanes scale with the block, like every other card (CHR-1356): no counter-scale of their own", () => {
    const root = mount(longFlow);
    natural = 4000;
    resizeTo(1000);
    expect($(".sb", root).style.getPropertyValue("--sb-lane")).toBe("");
    expect($(".sb", root).style.transform).toMatch(/^scale\(0\./); // the block shrinks, the lanes with it
    expect($(".sb", root).contains($(".sb-lane", root))).toBe(true); // inside the transformed block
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
    expect($(".sb", root).style.transform).toBe("scale(0.75)");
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
    root.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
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

// CHR-1319 — the use case lies on the free-moving canvas: the whole block pans with the shared canvas controller, nothing scrolls or clips.
describe("the block on the canvas (CHR-1319)", () => {
  const wheelPan = (root, deltaX, deltaY) => root.dispatchEvent(new WheelEvent("wheel", { deltaX, deltaY, bubbles: true, cancelable: true }));
  const pointer = (target, type, x, y) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === "pointerup" ? 0 : 1 }));

  it("starts at its place, with no scroller and no pan", () => {
    const root = mount(longFlow);
    expect(placed(root)).toBe("");
    expect($(".sb-flow-scroll", root).scrollLeft).toBe(0);
  });

  it("a trackpad scroll pans the whole block: header, flow and lanes move together", () => {
    const root = mount(longFlow);
    wheelPan(root, -30, -12);
    expect(placed(root)).toBe("translate(30px, 12px)");
    wheelPan(root, 10, 2);
    expect(placed(root)).toBe("translate(20px, 10px)");
    expect($(".sb-head", root).style.transform).toBe(""); // the pan is on the block, the layout inside it is untouched
    expect($(".sb-flow", root).style.transform).toBe("");
  });

  it("a left-drag pans, a click stays a click", async () => {
    const root = mount(longFlow);
    const card = $("[data-step=s1]", root);
    pointer(card, "pointerdown", 100, 100);
    pointer(card, "pointermove", 160, 130);
    pointer(card, "pointerup", 160, 130);
    expect(placed(root)).toBe("translate(60px, 30px)");
    expect(board.selected).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 5)); // the click that closes a drag is swallowed; the next press is a new gesture
    pointer(card, "pointerdown", 100, 100);
    pointer(card, "pointerup", 100, 100);
    card.click();
    expect(board.selected).toBe("s1");
  });

  it("panning turns Fit off and keeps the scale", () => {
    mount(longFlow);
    const fit = board.zoom.state();
    expect(fit.zoom).toBe("fit");
    document.body.firstElementChild.dispatchEvent(new WheelEvent("wheel", { deltaX: 5, deltaY: 5, bubbles: true, cancelable: true }));
    const after = board.zoom.state();
    expect(after.zoom).toBe(fit.scale);
    expect(after.manual).toBe(fit.scale);
  });

  it("Fit puts the block back at its start position", () => {
    const root = mount(longFlow);
    wheelPan(root, -200, -100);
    expect(placed(root)).not.toBe("");
    board.zoom.set("fit");
    expect(placed(root)).toBe("");
  });

  it("the pan survives a reload of the same case, but not another case", () => {
    const root = mount(longFlow);
    wheelPan(root, -40, -20);
    board.show(ctx({ ...longFlow }));
    expect(placed(root)).toBe("translate(40px, 20px)");
    board.show(ctx({ ...longFlow, use_case: { ...longFlow.use_case, id: "another" } }));
    expect(placed(root)).toBe("");
  });

  it("a zoom around the pointer moves the block so the point under the pointer stays", () => {
    const root = mount(longFlow);
    const rect = (left, top) => ({ left, top, right: left + 100, bottom: top + 100, width: 100, height: 100, x: left, y: top, toJSON: () => ({}) });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      return this.classList.contains("sb") ? rect(100, 100) : { ...rect(0, 0), width: 0, height: 0, right: 0, bottom: 0 };
    });
    const before = board.zoom.state().scale;
    root.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, clientX: 300, clientY: 200, bubbles: true, cancelable: true }));
    const after = board.zoom.state().scale;
    expect(after).toBeGreaterThan(before);
    // the point (300, 200) lies (200, 100) px right of / below the block's corner; after the zoom the corner has moved so it still does
    const left = 300 - (300 - 100) * (after / before);
    const top = 200 - (200 - 100) * (after / before);
    expect(placed(root)).toBe(`translate(${Math.round(left - 100)}px, ${Math.round(top - 100)}px)`);
  });

  describe("the focus point stays put although the text is counter-scaled (CHR-1361)", () => {
    // jsdom has no layout: model a block whose content does NOT scale linearly, as the real one does below 100 % (the flow head is counter-scaled,
    // so the cards sit lower in block units the further out it is). A card's centre is the block's corner + translate + (content + head(z)) * z.
    const HEAD = (z) => 100 * Math.max(1, 1 / z);
    const cardOffset = [300, 200]; // in block units, without the head
    const rectOf = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) });

    function stubLayout(root) {
      const sizes = { offsetWidth: 1076, offsetHeight: 478, offsetLeft: 84, offsetTop: 122 };
      for (const [name, value] of Object.entries(sizes)) vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(function () { return this.classList.contains("sb") ? value : 0; });
      const block = $(".sb", root);
      const pose = () => {
        const [, tx = "0", ty = "0"] = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(block.style.transform) ?? [];
        const z = Number(/scale\(([\d.]+)\)/.exec(block.style.transform)?.[1] ?? 1);
        return { x: 84 + Number(tx), y: 122 + Number(ty), z };
      };
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
        const { x, y, z } = pose();
        if (this.classList.contains("sb")) return rectOf(x, y, 1076 * z, 478 * z);
        if (this.classList.contains("sb-outcome")) return rectOf(0, 0, 0, 0); // not drawn in this model
        if (this.classList.contains("sb-step")) return rectOf(x + cardOffset[0] * z, y + (cardOffset[1] + HEAD(z)) * z, 200 * z, 80 * z);
        // a branch card hangs under its fork step, with a counter-scaled lane head of its own in between: not linear either
        if (this.classList.contains("sb-lane-step")) return rectOf(x + cardOffset[0] * z, y + (cardOffset[1] + 400 + 2 * HEAD(z)) * z, 200 * z, 80 * z);
        return rectOf(0, 0, 1440, 900);
      });
      return { pose, lane: () => { const r = $(".sb-lane-step", root).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, card: () => { const r = $(".sb-step", root).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; } };
    }

    /** Where the card centre must be after a zoom around `focus`: a plain scale around the point. */
    const expected = (before, focus, ratio) => [focus[0] + (before[0] - focus[0]) * ratio, focus[1] + (before[1] - focus[1]) * ratio];

    it("a pinch or Ctrl/Cmd + scroll keeps the card under the cursor where it is, over three steps", () => {
      const root = mount(longFlow);
      const view = stubLayout(root);
      for (let step = 0; step < 3; step++) {
        const before = view.card();
        const zBefore = board.zoom.state().scale;
        root.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, clientX: before[0] + 10, clientY: before[1] + 5, bubbles: true, cancelable: true }));
        const ratio = board.zoom.state().scale / zBefore;
        expect(ratio).toBeGreaterThan(1);
        const [x, y] = expected(before, [before[0] + 10, before[1] + 5], ratio);
        const after = view.card();
        expect(Math.abs(after[0] - x)).toBeLessThanOrEqual(1);
        expect(Math.abs(after[1] - y)).toBeLessThanOrEqual(1);
      }
    });

    it("a branch card under a fork keeps its place too: wheel and pill, three steps each (focus on the lane card)", () => {
      const root = mount(longFlow);
      const view = stubLayout(root);
      expect($(".sb-lane-step", root)).not.toBeNull();
      for (let step = 0; step < 3; step++) {
        const before = view.lane();
        const zBefore = board.zoom.state().scale;
        root.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, clientX: before[0], clientY: before[1], bubbles: true, cancelable: true }));
        const [x, y] = expected(before, before, board.zoom.state().scale / zBefore);
        const after = view.lane();
        expect(Math.abs(after[0] - x)).toBeLessThanOrEqual(1);
        expect(Math.abs(after[1] - y)).toBeLessThanOrEqual(1);
      }
      const centre = [84 + 1076 / 2, (122 + 900 - 74) / 2];
      for (const zoom of [0.9, 1.1, 1.4]) {
        const before = view.lane();
        const zBefore = board.zoom.state().scale;
        board.zoom.set(zoom);
        const [x, y] = expected(before, centre, board.zoom.state().scale / zBefore);
        const after = view.lane();
        expect(Math.abs(after[0] - x)).toBeLessThanOrEqual(1);
        expect(Math.abs(after[1] - y)).toBeLessThanOrEqual(1);
      }
    });

    it("the pill, the slider and the keys keep the card at the centre of the free area where it is, over three steps", () => {
      const root = mount(longFlow);
      const view = stubLayout(root);
      const centre = [84 + 1076 / 2, (122 + 900 - 74) / 2];
      for (const zoom of [0.75, 0.9, 1.1]) {
        const before = view.card();
        const zBefore = board.zoom.state().scale;
        board.zoom.set(zoom);
        const [x, y] = expected(before, centre, board.zoom.state().scale / zBefore);
        const after = view.card();
        expect(Math.abs(after[0] - x)).toBeLessThanOrEqual(1);
        expect(Math.abs(after[1] - y)).toBeLessThanOrEqual(1);
      }
    });
  });

  it("a reveal (a pane opened, a card focused) keeps Fit and follows the narrower free area", () => {
    mount(longFlow);
    expect(board.zoom.state().zoom).toBe("fit");
    available = 700; // the drawer took room: the observer has not fired yet when the reveal runs
    board.select("s1", { reveal: true });
    const state = board.zoom.state();
    expect(state.zoom).toBe("fit");
    expect(state.manual).toBeNull();
    expect(state.scale).toBeCloseTo(0.5, 3);
  });

  it("focusing a card (a comment's card, CHR-1328) zooms a smaller view to 100 % and pins it there; a larger zoom stays", () => {
    const root = mount(longFlow);
    expect(board.zoom.state().zoom).toBe("fit");
    const card = $('[data-step="s3"]', root);
    const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      return this === root ? box(0, 0, 1440, 900) : this === card ? box(600, 300, 100, 50) : this.classList.contains("sb") ? box(100, 100, 100, 100) : box(0, 0, 0, 0);
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function () {
      return this.classList.contains("sb") ? 1000 : 0;
    });
    board.focusOn(card);
    expect(board.zoom.state()).toMatchObject({ scale: 1, manual: 1 });
    board.zoom.set(1.5);
    board.focusOn(card);
    expect(board.zoom.state().scale).toBe(1.5);
  });

  it("wheel and press over an exempt panel (the World panel) leave the block alone", () => {
    const root = mount(longFlow);
    const panel = document.createElement("div");
    panel.className = "sb-world";
    const inner = document.createElement("p");
    panel.append(inner);
    $(".sb", root).append(panel);
    inner.dispatchEvent(new WheelEvent("wheel", { deltaX: 5.5, deltaY: 9.5, bubbles: true, cancelable: true }));
    inner.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
    pointer(inner, "pointerdown", 10, 10);
    pointer(inner, "pointermove", 90, 90);
    pointer(inner, "pointerup", 90, 90);
    expect(placed(root)).toBe("");
    expect(board.zoom.state().zoom).toBe("fit");
  });

  it("Fit frames the block high as well as wide: a tall block shrinks until it fits above the zoom pill, and is centred in the free area", () => {
    natural = 800; // wide enough at 100 %
    const root = mount(shortFlow);
    expect(board.zoom.state().zoom).toBe(1);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function () {
      return this.classList.contains("sb") ? 1000 : 0;
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      return this.classList.contains("sb") ? { left: 84, top: 122, right: 1160, bottom: 1122, width: 1076, height: 1000, x: 84, y: 122, toJSON: () => ({}) } : { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900, x: 0, y: 0, toJSON: () => ({}) };
    });
    board.zoom.set("fit");
    const state = board.zoom.state();
    expect(state.zoom).toBe("fit");
    expect(state.scale).toBeCloseTo((900 - 74) / 1000, 2); // the free height runs from the block's start line (offsetTop 0 here) to 74 px above the window's bottom
    expect($(".sb", root).style.transform).toBe("scale(0.826)"); // exactly as high as the free area: no room left to centre in
  });

  it("the header scales with the flow: it is inside the one block that carries the scale", () => {
    const root = mount(longFlow);
    const scaled = $(".sb", root);
    expect(scaled.style.transform).toMatch(/scale\(/);
    expect(scaled.contains($(".sb-head", root))).toBe(true);
    expect(scaled.contains($(".sb-flow", root))).toBe(true);
    expect($(".sb-flow", root).style.transform).toBe("");
  });

  it("the pill and the keys zoom around the centre of the free area", () => {
    const root = mount(longFlow);
    const sizes = { offsetWidth: 1076, offsetHeight: 478, offsetLeft: 84, offsetTop: 122 };
    for (const [name, value] of Object.entries(sizes)) vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(function () { return this.classList.contains("sb") ? value : 0; });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (this.matches(".sb-step, .sb-lane-step, .sb-outcome")) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }; // no card is drawn: the zoom falls back to the block's corner
      return this.classList.contains("sb") ? { left: 84, top: 122, right: 1160, bottom: 600, width: 1076, height: 478, x: 84, y: 122, toJSON: () => ({}) } : { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900, x: 0, y: 0, toJSON: () => ({}) };
    });
    board.zoom.set(1);
    // the free area's centre is (622, 474); the block corner at (84, 122) moves away from it when zooming in from 71 % to 100 %
    const grown = 1 / (1000 / 1400);
    const left = 622 - (622 - 84) * grown;
    const top = 474 - (474 - 122) * grown;
    expect(placed(root)).toBe(`translate(${Math.round(left - 84)}px, ${Math.round(top - 122)}px)`);
  });

  it("a pan at the automatic 100 % pins the view: a pane opening and closing neither refits nor throws the pan away", () => {
    natural = 800;
    const root = mount(shortFlow);
    expect(board.zoom.state()).toEqual({ zoom: 1, scale: 1, manual: null });
    wheelPan(root, -50, -30);
    expect(board.zoom.state().manual).toBe(1);
    resizeTo(600); // the drawer opens: the free area is narrower than the flow
    expect(board.zoom.state()).toEqual({ zoom: 1, scale: 1, manual: 1 });
    expect(placed(root)).toBe("translate(50px, 30px)");
    resizeTo(1000); // and closes
    expect(board.zoom.state().scale).toBe(1);
    expect(placed(root)).toBe("translate(50px, 30px)");
  });

  it("Fit hands the decision back after such a pan", () => {
    natural = 800;
    const root = mount(shortFlow);
    wheelPan(root, -50, -30);
    board.zoom.set("fit");
    expect(placed(root)).toBe("");
    resizeTo(600);
    expect(board.zoom.state().zoom).toBe("fit");
  });

  it("nobody panned: the automatic Fit with the drawer open centres the block, and closing the drawer puts it back at 100 % at its start position", () => {
    natural = 1000;
    available = 1200;
    const sizes = { offsetWidth: 1076, offsetHeight: 400, offsetLeft: 84, offsetTop: 122 };
    for (const [name, value] of Object.entries(sizes)) vi.spyOn(HTMLElement.prototype, name, "get").mockImplementation(function () { return this.classList.contains("sb") ? value : 0; });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      return this.classList.contains("sb") ? { left: 84, top: 122, right: 1160, bottom: 522, width: 1076, height: 400, x: 84, y: 122, toJSON: () => ({}) } : { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900, x: 0, y: 0, toJSON: () => ({}) };
    });
    const root = mount(shortFlow);
    expect(board.zoom.state()).toEqual({ zoom: 1, scale: 1, manual: null });
    expect(placed(root)).toBe("");
    resizeTo(600); // the drawer opens: Fit, centred in the free area
    expect(board.zoom.state().zoom).toBe("fit");
    expect(placed(root)).not.toBe("");
    resizeTo(1200); // and closes
    expect(board.zoom.state()).toEqual({ zoom: 1, scale: 1, manual: null });
    expect(placed(root)).toBe("");
  });
});
