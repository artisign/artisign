// CHR-1302 — the storyboard's sizes and the connector colour are the design system's, by value (the design project
// `design/design-system/tokens.json` is the source; usecases-storyboard.css mirrors them as custom properties, usecases-shot.js as the
// px of the shot boxes).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";
import { SHOT_SIZES } from "./usecases-shot.js";

const css = readFileSync(resolve(cwd(), "src/preview/usecases-storyboard.css"), "utf8");
const tokens = JSON.parse(readFileSync(resolve(cwd(), "design/design-system/tokens.json"), "utf8"));

/** The declarations of the first rule whose selector is exactly `selector`. */
function declarations(selector) {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThan(-1);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  const map = new Map();
  for (const match of body.matchAll(/^\s*(--[\w-]+):\s*(.+?);\s*$/gm)) map.set(match[1], match[2]);
  return map;
}

describe("storyboard sizes", () => {
  const vars = declarations(".sb");
  it.each([
    ["--sb-card", "uc-card-w"],
    ["--sb-shot-w", "uc-shot-w"],
    ["--sb-shot-h", "uc-shot-h"],
    ["--sb-outcome", "uc-outcome"],
    ["--sb-lane-step", "uc-lane-step-w"],
    ["--sb-mini-w", "uc-shot-mini-w"],
    ["--sb-mini-h", "uc-shot-mini-h"],
    ["--sb-ghost", "uc-ghost-w"],
  ])("%s mirrors size.%s", (name, role) => {
    expect(vars.get(name)).toBe(tokens.size[role]);
  });

  it("the shot boxes of usecases-shot.js are the same sizes", () => {
    expect(`${SHOT_SIZES.card.width}px`).toBe(tokens.size["uc-shot-w"]);
    expect(`${SHOT_SIZES.card.height}px`).toBe(tokens.size["uc-shot-h"]);
    expect(`${SHOT_SIZES.mini.width}px`).toBe(tokens.size["uc-shot-mini-w"]);
    expect(`${SHOT_SIZES.mini.height}px`).toBe(tokens.size["uc-shot-mini-h"]);
  });
});

describe("the right slot", () => {
  it(":root --size-uc-drawer mirrors size.uc-drawer", () => {
    expect(declarations(":root").get("--size-uc-drawer")).toBe(tokens.size["uc-drawer"]);
  });
});

describe("connector colour", () => {
  it.each([
    [":root", "chrome-light"],
    [':root[data-theme="dark"]', "chrome-dark"],
  ])("%s --chrome-connector mirrors %s.connector", (selector, group) => {
    expect(declarations(selector).get("--chrome-connector")).toBe(tokens[group].connector);
  });
});
