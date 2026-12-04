// CHR-1360 — nested tree rows with children hang their chevron in the gutter; leaves do not move. jsdom has no layout engine, so this pins the CSS the layout rests on; the real positions are checked in a browser (see the PR).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

const css = readFileSync(resolve(cwd(), "src/preview/style.css"), "utf8");

function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `rule ${selector}`).not.toBeNull();
  return match[1];
}

const NESTED = '.screen-item-row[data-depth]:not([data-depth="0"])';

describe("screen tree: gutter chevron for nested rows with children", () => {
  it("leaf rows keep the 10px padding: no chevron column is reserved", () => {
    expect(rule(`${NESTED} > .screen-item`)).toMatch(/padding-left:\s*var\(--space-pad\)/);
  });

  it("only rows with children reach 10px into the gutter and keep the icon in place", () => {
    const branch = rule(`.screen-item-row.has-children[data-depth]:not([data-depth="0"]) > .screen-item`);
    expect(branch).toMatch(/margin-left:\s*-10px/);
    expect(branch).toMatch(/padding-left:\s*20px/);
    expect(branch).toMatch(/width:\s*calc\(100% \+ 10px\)/);
  });

  it("every nested level is indented 9px: guide at 9d + 1px, one pad of 13px, no per-level override (CHR-1374)", () => {
    const base = rule(NESTED);
    expect(base).toMatch(/--tree-pad:\s*13px/);
    expect(base).toMatch(/--tree-guide:\s*calc\(var\(--depth, 1\) \* 9px \+ 1px\)/);
    expect(css).not.toMatch(/\.screen-item-row\[data-depth="[12]"\]:not\(\[data-depth="0"\]\)\s*\{/);
  });

  it("a row with children keeps its fill right of the guide line: the reach into the gutter is smaller than the pad", () => {
    const base = rule(NESTED);
    const branch = rule(`.screen-item-row.has-children[data-depth]:not([data-depth="0"]) > .screen-item`);
    const pad = Number(/--tree-pad:\s*(\d+)px/.exec(base)[1]);
    const reach = Number(/margin-left:\s*-(\d+)px/.exec(branch)[1]);
    expect(reach).toBeLessThan(pad);
  });

  it("the toggle is a 24px hit area in the gutter", () => {
    const toggle = rule(`${NESTED} > .screen-item-toggle`);
    expect(toggle).toMatch(/width:\s*24px/);
    expect(toggle).toMatch(/height:\s*24px/);
  });

  it("the root chevron is centred 10.5px from the list edge (left 2.5px of a 16px box)", () => {
    expect(rule('.screen-item-row[data-depth="0"] > .screen-item-toggle')).toMatch(/left:\s*2\.5px/);
  });

  it("the Mockups list keeps its own x: variant leaves guide 11px / pad 4px, mockup rows keep the 4px chevron", () => {
    const v = rule('.screen-item-row.mockup-variant-row[data-depth="1"]');
    expect(v).toMatch(/--tree-guide:\s*11px/);
    expect(v).toMatch(/--tree-pad:\s*var\(--space-xs\)/);
    expect(rule('.screen-item-row[data-depth="0"]:not(.mockup-item-row) > .screen-item-toggle')).toMatch(/left:\s*2\.5px/);
  });
});
