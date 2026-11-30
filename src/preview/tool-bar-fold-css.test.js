// CHR-1324 — the folded tool bar in the stylesheet (design `tool-bar` default and `folded`). jsdom lays nothing out, so the rules are pinned as text;
// the real sizes are checked in a browser (see the PR).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./style.css", import.meta.url), "utf8");
const rule = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `rule ${selector}`).not.toBeNull();
  return match[1];
};

describe("the folded tool bar", () => {
  it("is the head pill alone: the tools are hidden by CSS (not `hidden`, so their keys keep working), the width stays the toolbar's", () => {
    expect(rule('#tool-bar[data-collapsed="true"] #tool-bar-tools')).toMatch(/display:\s*none/);
    expect(rule("#tool-bar")).toMatch(/width:\s*var\(--size-toolbar\)/);
    expect(css).not.toMatch(/#tool-bar\[data-collapsed="true"\]\s*\{[^}]*width/);
  });

  it("has the design's head: 14px grip and chevron marks, the chevron a 20x22 pill", () => {
    expect(rule("#tool-bar-fold")).toMatch(/width:\s*20px/);
    expect(rule("#tool-bar-fold")).toMatch(/height:\s*22px/);
    expect(rule("#tool-bar-fold")).toMatch(/border-radius:\s*var\(--radius-pill\)/);
    expect(rule("#tool-bar-grip .icon,\n#tool-bar-fold .icon")).toMatch(/font-size:\s*var\(--size-icon-xs\)/);
  });
});
