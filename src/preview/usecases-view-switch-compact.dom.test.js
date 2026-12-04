// @vitest-environment jsdom
// CHR-1365 — the Use Cases view switch goes compact when its full width does not fit symmetrically between the columns. jsdom lays nothing out, so the switch's natural width is stubbed.
import { describe, it, expect, beforeEach } from "vitest";
import { createViewSwitch, switchNeedsCompact } from "./usecases-view-switch.js";

const COUNTS = { cases: 41, personas: 9, world: 20, objects: 17 };

describe("switchNeedsCompact", () => {
  it("is compact when the full width is larger than the window minus both reserves (704px)", () => {
    expect(switchNeedsCompact(494, 1024)).toBe(true); // 320px of room
    expect(switchNeedsCompact(494, 1198)).toBe(false); // 494px of room
    expect(switchNeedsCompact(494, 1197)).toBe(true);
    expect(switchNeedsCompact(494, 1440)).toBe(false);
  });

  it("decides nothing while a width is unknown", () => {
    expect(switchNeedsCompact(0, 1024)).toBe(false);
    expect(switchNeedsCompact(494, 0)).toBe(false);
  });
});

describe("the switch in the shell", () => {
  let parent;
  /** Stubs the natural width of the bar: wide with every label, as long as it is not compact. */
  function setup(windowWidth) {
    document.body.innerHTML = '<div id="app"></div>';
    parent = document.getElementById("app");
    Object.defineProperty(parent, "clientWidth", { value: windowWidth, configurable: true });
    const gone = [];
    const sw = createViewSwitch({ parent, onGo: (id) => gone.push(id) });
    const bar = sw.el.firstElementChild;
    bar.getBoundingClientRect = () => ({ width: bar.classList.contains("is-compact") ? 320 : 494, height: 0, left: 0, right: 0, top: 0, bottom: 0 });
    sw.setShown(true);
    sw.update({ section: "personas", counts: COUNTS });
    return { sw, bar, gone };
  }

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("stays full where it fits", () => {
    const { bar } = setup(1280);
    expect(bar.classList.contains("is-compact")).toBe(false);
    expect(bar.querySelectorAll("[data-tooltip]")).toHaveLength(0);
  });

  it("goes compact at 1024: the selected view keeps its label, the others are icon-only with name and count as their accessible name and tooltip", () => {
    const { bar, gone } = setup(1024);
    expect(bar.classList.contains("is-compact")).toBe(true);
    const tabs = [...bar.querySelectorAll(".uc-view-tab")];
    expect(tabs.map((t) => t.getAttribute("aria-label"))).toEqual(["Use cases, 41", "Personas, 9", "World, 20", "Data objects, 17"]);
    expect(tabs.map((t) => t.dataset.tooltip)).toEqual(["Use cases, 41", undefined, "World, 20", "Data objects, 17"]);
    tabs[2].click(); // still one click to any view
    expect(gone).toEqual(["world"]);
  });

  it("measures again on a window resize and on a change of the counts", () => {
    const { sw, bar } = setup(1024);
    expect(bar.classList.contains("is-compact")).toBe(true);
    Object.defineProperty(parent, "clientWidth", { value: 1300, configurable: true });
    window.dispatchEvent(new Event("resize"));
    expect(bar.classList.contains("is-compact")).toBe(false);
    expect(bar.querySelectorAll("[data-tooltip]")).toHaveLength(0);
    Object.defineProperty(parent, "clientWidth", { value: 1100, configurable: true });
    sw.update({ section: "world", counts: COUNTS });
    expect(bar.classList.contains("is-compact")).toBe(true);
    expect(bar.querySelector('[data-view="world"]').dataset.tooltip).toBeUndefined(); // the selected view is never icon-only
    expect(bar.querySelector('[data-view="personas"]').dataset.tooltip).toBe("Personas, 9");
  });

  it("does not measure while hidden", () => {
    const { sw, bar } = setup(1024);
    sw.setShown(false);
    bar.classList.remove("is-compact");
    window.dispatchEvent(new Event("resize"));
    expect(bar.classList.contains("is-compact")).toBe(false);
  });
});
