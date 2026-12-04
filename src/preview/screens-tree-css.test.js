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

  it("the child group indent is 12px from level 3 on, with 9px per level", () => {
    const base = rule(NESTED);
    expect(base).toMatch(/--tree-pad:\s*12px/);
    expect(base).toMatch(/--depth, 1\) \* 9px/);
  });

  it("the toggle is a 24px hit area in the gutter", () => {
    const toggle = rule(`${NESTED} > .screen-item-toggle`);
    expect(toggle).toMatch(/width:\s*24px/);
    expect(toggle).toMatch(/height:\s*24px/);
  });
});
