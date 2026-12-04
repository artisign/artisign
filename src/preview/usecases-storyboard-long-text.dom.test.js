// @vitest-environment jsdom
//
// CHR-1322 (design chr-1331, usecases-storyboard-long-text): text that does not fit its card scrolls inside it and never moves the canvas;
// chips that ellipsize show their full text on hover. jsdom has no layout, so the overflow is stubbed per element.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createStoryboard } from "./usecases-storyboard.js";
import { makePool, baseBundle, rawUseCase } from "./usecases.test-helper.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const steps = [
  { id: "s1", actor: "dana", action: "A short action", target: { screen: "editor", node: "btn-a-very-long-node-id-for-the-chip" } },
  { id: "s2", actor: "dex", action: "A very long action ".repeat(40), target: { screen: "editor" } },
];
const bundle = {
  ...baseBundle,
  use_case: {
    ...baseBundle.use_case,
    steps,
    outcome: "A long outcome ".repeat(60),
    branches: [{ id: "a", title: "A way", from: "s1", rejoin: "s2", when: [{ subject: "system", property: "p", op: "eq", value: true }], steps: [{ id: "a-1", actor: "dana", action: "Goes on", target: { screen: "editor" } }] }],
  },
};

let root;
let board;
let overflowing;

function mount() {
  root = document.createElement("div");
  document.body.replaceChildren(root);
  board = createStoryboard({ root, fetchRender: async () => ({ ok: true, html: "<main></main>" }) });
  board.show({ project: "/p", bundle, base: bundle, source: rawUseCase, variantId: null, pool: makePool(), paused: null, handlers: {} });
}

beforeEach(() => {
  overflowing = new Set(["s2", "outcome"]);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function () {
    const key = this.closest?.("[data-step]")?.dataset.step ?? (this.classList.contains("sb-outcome-text") ? "outcome" : "");
    return overflowing.has(key) && (this.classList.contains("sb-action") || this.classList.contains("sb-outcome-text")) ? 300 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function () {
    return this.classList.contains("sb-action") || this.classList.contains("sb-outcome-text") ? 120 : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function () {
    return this.classList.contains("sb-flow-scroll") ? 1000 : 0;
  });
  mount();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("text that scrolls inside its card", () => {
  it("is marked, reachable by Tab and named, only where it overflows", () => {
    const long = $("[data-step=s2] .sb-action");
    expect(long.dataset.scroll).toBe("true");
    expect(long.tabIndex).toBe(0);
    expect(long.getAttribute("role")).toBe("region");
    expect(long.getAttribute("aria-label")).toBe("Step 2 text");
    const short = $("[data-step=s1] .sb-action");
    expect(short.dataset.scroll).toBeUndefined();
    expect(short.hasAttribute("tabindex")).toBe(false);
    const outcome = $(".sb-outcome-text");
    expect(outcome.dataset.scroll).toBe("true");
    expect(outcome.getAttribute("aria-label")).toBe("Outcome text");
  });

  it("is unmarked again when it fits", () => {
    overflowing.clear();
    board.zoom.set(1);
    expect($$("[data-scroll]")).toHaveLength(0);
    expect($(".sb-action[tabindex]")).toBeNull();
  });

  it("zoomed out, the cards look as at 100 % (CHR-1373): step and outcome text keep scrolling, nothing is clamped away", () => {
    board.zoom.set(0.5);
    expect($("[data-step=s2] .sb-action").dataset.scroll).toBe("true");
    expect($(".sb-outcome-text").dataset.scroll).toBe("true");
  });

  it("the wheel over it zooms the canvas around the pointer and never scrolls the text; the text stays keyboard-reachable (CHR-1375)", () => {
    const wheel = (target, init) => target.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaX: 0, deltaY: -100, clientX: 400, clientY: 300, ...init }));
    for (const target of [$("[data-step=s2] .sb-action"), $(".sb-outcome-text")]) {
      const before = JSON.stringify(board.zoom.state());
      const text = target;
      const top = text.scrollTop;
      const notPrevented = wheel(target, {});
      expect(notPrevented).toBe(false); // the canvas took it: the browser does not scroll the text
      expect(text.scrollTop).toBe(top);
      expect(JSON.stringify(board.zoom.state())).not.toBe(before);
      expect(text.tabIndex).toBe(0);
    }
    expect(wheel($("[data-step=s2] .sb-action"), { ctrlKey: true })).toBe(false); // pinch
    wheel($("[data-step=s1] .sb-action"), { deltaX: 3.5, deltaY: 12.5 }); // trackpad pan still pans
    expect($(".sb").style.transform).toMatch(/translate\(/);
  });
});

describe("lane steps and keyboard focus", () => {
  it("a lane step and a main-flow step both keep their scrolling text when zoomed out", () => {
    overflowing.add("a-1");
    board.zoom.set(0.5);
    expect($("[data-step=a-1] .sb-action").dataset.scroll).toBe("true");
    expect($("[data-step=a-1] .sb-action").getAttribute("aria-label")).toBe("Step 1A.1 text");
    expect($("[data-step=s2] .sb-action").dataset.scroll).toBe("true");
  });

  it("focusing the scrolling text by keyboard reveals its card, a pointer focus does not", () => {
    const text = $("[data-step=s2] .sb-action");
    const card = $("[data-step=s2]");
    const rect = vi.spyOn(card, "getBoundingClientRect").mockReturnValue({ left: -300, right: -50, top: 100, bottom: 400, width: 250, height: 300, x: -300, y: 100, toJSON: () => ({}) });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function () {
      return this.classList.contains("sb") ? 1000 : 0;
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
      return this === card ? rect() : { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900, x: 0, y: 0, toJSON: () => ({}) };
    });
    let keyboard = false;
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (selector) {
      return selector === ":focus-visible" ? keyboard : matches.call(this, selector);
    });
    text.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect($(".sb").style.transform).toBe("");
    keyboard = true;
    text.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect($(".sb").style.transform).toMatch(/^translate\(\d+px/);
  });
});

describe("the outcome text", () => {
  it("focusing it by keyboard reveals the outcome card (it is no step card)", () => {
    const text = $(".sb-outcome-text");
    const outcome = $(".sb-outcome");
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function () {
      return this.classList.contains("sb") ? 1000 : 0;
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
      return this === outcome ? { left: 1500, right: 1750, top: 100, bottom: 400, width: 250, height: 300, x: 1500, y: 100, toJSON: () => ({}) } : { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900, x: 0, y: 0, toJSON: () => ({}) };
    });
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (selector) {
      return selector === ":focus-visible" ? true : matches.call(this, selector);
    });
    text.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect($(".sb").style.transform).toMatch(/^translate\(-\d+px/);
  });
});

describe("chips that ellipsize", () => {
  it("the target chip and a condition chip carry their full text as title", () => {
    expect($("[data-step=s1] .uc-target").title).toContain("btn-a-very-long-node-id-for-the-chip");
    expect($("[data-step=s1] .uc-target").title).toContain("editor");
    expect($(".sb-lane .uc-cond").title).toBe($(".sb-lane .uc-cond").getAttribute("aria-label"));
    expect($(".sb-lane .uc-cond").title.length).toBeGreaterThan(0);
  });
});
