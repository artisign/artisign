// CHR-1360 — nested tree rows use the same chevron column as the top level. jsdom has no layout engine, so this pins the CSS the layout rests on; the real positions are checked in a browser (see the PR).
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

describe("screen tree: one row layout at every level", () => {
  it("nested select buttons reserve the same chevron column as the top level", () => {
    const top = /padding:[^;]*\s(\d+px);/.exec(rule(".screen-item"))[1];
    const nested = /padding-left:\s*(\d+px)/.exec(rule('.screen-item-row[data-depth]:not([data-depth="0"]) > .screen-item'));
    expect(nested, "nested padding-left is a fixed px column").not.toBeNull();
    expect(nested[1]).toBe(top);
  });

  it("the nested toggle sits inside that column, left of the icon", () => {
    const left = rule('.screen-item-row[data-depth]:not([data-depth="0"]) > .screen-item-toggle');
    expect(left).toMatch(/left:\s*calc\(var\(--space-xs\) \+ var\(--space-xs\)\)/);
  });
});
