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
    ["--sb-card-max", "uc-card-max"],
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

// CHR-1319 — the use case is one block on the free-moving canvas, not a panel with its own scroller.
describe("the canvas layer", () => {
  const body = (selector) => {
    const start = css.indexOf(`\n${selector} {`);
    expect(start, `rule ${selector}`).toBeGreaterThan(-1);
    return css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
  };

  it("the block starts beside the tool bar and under the view switch, as wide as the free area", () => {
    const block = body(".sb");
    expect(block).toMatch(/position:\s*absolute/);
    expect(block).toMatch(/top:\s*var\(--content-top-view-switch\)/);
    expect(block).toMatch(/left:\s*var\(--reserve-left\)/);
    expect(block).toMatch(/width:\s*calc\(100% - var\(--reserve-left\) - var\(--sb-free-right\)\)/);
  });

  it("the view is a window-sized, unpainted layer that never scrolls by itself", () => {
    const view = body('#app[data-shell-view="usecases"] #usecases-view:has(> .uc-root .sb)');
    expect(view).toMatch(/inset:\s*0/);
    expect(view).toMatch(/background:\s*none/);
    expect(view).toMatch(/overflow:\s*clip/);
  });

  it("the flow neither scrolls nor clips", () => {
    expect(body(".sb-flow-scroll")).not.toMatch(/overflow/);
    expect(body("#usecases-view:has(> .uc-root .sb) .uc-main")).toMatch(/overflow:\s*visible/);
  });

  it("the free area ends where the right column or the open pane starts", () => {
    expect(body('#app[data-shell-view="usecases"]')).toMatch(/--sb-free-right:\s*calc\(var\(--reserve-right\)/);
    expect(body('#app[data-shell-view="usecases"][data-panel="drawer"],\n#app[data-shell-view="usecases"][data-panel="coverage"]')).toMatch(/--sb-free-right:\s*calc\(var\(--size-uc-drawer\)/);
  });

  it("pan and zoom are one transform around the block's top left corner", () => {
    expect(body(".sb")).toMatch(/transform-origin:\s*0 0/);
  });

  it("the zoom pill is centred on the free area (CHR-1320) by moving the pill, not the wrap the tool bar docks against; the flow head is counter-scaled", () => {
    expect(css).not.toMatch(/#zoom-pill-wrap\s*\{[^}]*(left|right):/);
    const pill = body('#app[data-shell-view="usecases"] #zoom-pill-wrap:not([style*="padding"]) #canvas-controls');
    expect(body('#app[data-shell-view="usecases"] #zoom-pill-wrap:not([style*="padding"]) #zoom-menu')).toMatch(/left:\s*calc\(50vw - 136px \+ \(var\(--reserve-left\) - var\(--sb-free-right\)\) \/ 2\)/);
    expect(pill).toMatch(/translateX\(calc\(\(var\(--reserve-left\) - var\(--sb-free-right\)\) \/ 2\)\)/);
    expect(body('.sb[data-scaled="true"] .sb-flow-head')).toMatch(/zoom:\s*max\(1, calc\(1 \/ var\(--sb-zoom/);
    expect(css).not.toMatch(/\.sb-lanes\s*\{[^}]*zoom:/); // CHR-1356: the lanes scale with the block, no counter-scale of their own
    expect(css).not.toMatch(/\.sb-flow\[data-scaled="true"\] \.sb-lane\s*\{/);
  });

  it("long text stays inside its card (CHR-1322): capped height, scrolling text, foot at the bottom", () => {
    expect(body(".sb-step")).toMatch(/max-height:\s*var\(--sb-card-max\)/);
    expect(body(".sb-outcome")).toMatch(/max-height:\s*var\(--sb-card-max\)/);
    expect(body(".sb-lane-step")).toMatch(/max-height:\s*var\(--sb-card-max\)/);
    expect(body(".sb-action")).toMatch(/overflow-y:\s*auto/);
    expect(body(".sb-action")).toMatch(/overscroll-behavior:\s*contain/);
    expect(body(".sb-outcome-text")).toMatch(/overflow-y:\s*auto/);
    expect(body(".sb-foot")).toMatch(/margin-top:\s*auto/);
    expect(body(".sb-step-item")).toMatch(/align-self:\s*stretch/);
    expect(body('.sb-action[data-scroll="true"],\n.sb-outcome-text[data-scroll="true"]')).toMatch(/mask-image:[^;]*28px/);
  });

  it("the no-screen placeholder stays inside its box at every zoom (CHR-1322)", () => {
    expect(body(".sb-no-shot")).toMatch(/overflow:\s*hidden/);
    const scaled = body('.sb-flow[data-scaled="true"] .sb-no-shot');
    expect(scaled).toMatch(/--ui-sm:\s*12px/);
    expect(scaled).toMatch(/--ui-xs:\s*11\.5px/);
    expect(body(".sb-no-shot-detail")).toMatch(/line-clamp:\s*3/);
    expect(body('.sb-flow[data-size="tiny"] .sb-step,\n.sb-flow[data-size="tiny"] .sb-outcome')).toMatch(/overflow:\s*hidden/);
  });
});
