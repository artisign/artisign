// CHR-1303 — the drawer's sizes are the design system's, by value (design/design-system/tokens.json is the source).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";
import { SHOT_SIZES } from "./usecases-shot.js";

const css = readFileSync(resolve(cwd(), "src/preview/usecases-drawer.css"), "utf8");
const tokens = JSON.parse(readFileSync(resolve(cwd(), "design/design-system/tokens.json"), "utf8"));

describe("the step drawer's sizes", () => {
  it("the large shot of usecases-shot.js is size.uc-shot-drawer-w/h", () => {
    expect(`${SHOT_SIZES.drawer.width}px`).toBe(tokens.size["uc-shot-drawer-w"]);
    expect(`${SHOT_SIZES.drawer.height}px`).toBe(tokens.size["uc-shot-drawer-h"]);
  });

  it("the drawer is as wide as the slot it shares with the Coverage panel (size.uc-drawer)", () => {
    expect(css).toContain('#tool-panel[data-panel="drawer"] {\n  width: var(--size-uc-drawer);');
  });

  it("the canvas keeps clear of the drawer: the use-case view ends where the slot starts", () => {
    expect(css).toMatch(/#app\[data-shell-view="usecases"\]\[data-panel="drawer"\] #usecases-view \{\s*right: calc\(var\(--size-uc-drawer\) \+ 2 \* var\(--space-xl\)\);/);
  });

  it("the expanded width is the one usecases-drawer.js sizes the shot for", () => {
    const js = readFileSync(resolve(cwd(), "src/preview/usecases-drawer.js"), "utf8");
    const max = /const EXPANDED_MAX = (\d+);/.exec(js)[1];
    const room = /const EXPANDED_ROOM = (\d+);/.exec(js)[1];
    expect(css).toContain(`width: min(${max}px, calc(100vw - ${room}px));`);
  });
});
