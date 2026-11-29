// Layout guards for the Use Cases sidebar and the example tables. jsdom has no layout engine, so these pin the CSS rules that
// keep the "+" inside the sidebar and the Field/Type cells whole; the real widths are checked in a browser (see CHR-1151 PR).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

// vitest's css pipeline does not hand back raw stylesheet text, so read the file (tests run from the package root).
const css = readFileSync(resolve(cwd(), "src/preview/style.css"), "utf8");

/** The declaration block of the one rule with exactly this selector. */
function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `rule ${selector}`).not.toBeNull();
  return match[1];
}

describe("Use Cases sidebar head (CHR-1304: the sections are tools of the tool bar)", () => {
  it("keeps the add button at its full size, never squeezed out of the row", () => {
    expect(rule(".uc-side-head .chrome-icon-btn")).toMatch(/flex:\s*none/);
  });

  it("lets the section's name give way (clipped) instead of pushing the button out", () => {
    const title = rule(".uc-side-title");
    expect(title).toMatch(/min-width:\s*0/);
    expect(title).toMatch(/white-space:\s*nowrap/);
  });

  it("has no section sub-nav any more", () => {
    expect(css).not.toMatch(/\.uc-subnav|\.uc-subtab/);
  });
});

describe("Use Cases in the Stitch chrome (CHR-1304)", () => {
  it("keeps the Agent bar and the tool bar: only the Design System view hides the bar and hands Follow and Live to the top bar", () => {
    expect(css).not.toMatch(/data-shell-view="usecases"\]\s*#agent-bar/);
    expect(css).not.toMatch(/data-shell-view="usecases"\]\s*#topbar-agent/);
    expect(css).not.toMatch(/data-shell-view="usecases"\]\s*#tool-bar\s*,\s*#app\[data-shell-view="design-system"\]\s*#tool-bar\s*\{\s*display:\s*none/);
    expect(rule('#app[data-shell-view="design-system"] #agent-bar')).toMatch(/display:\s*none/);
  });

  it("makes room for the right column and the tool bar's gutter", () => {
    expect(rule('#app[data-shell-view="usecases"] #usecases-view')).toMatch(/right:\s*calc\(var\(--reserve-right\)/);
    expect(rule('#app[data-shell-view="usecases"]')).toMatch(/--reserve-left:\s*calc\(var\(--size-toolbar\)/);
  });
});

describe("example tables", () => {
  it("keep Field and Type words whole and let only the last (Example) column break anywhere", () => {
    expect(rule(".uc-table td")).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(".uc-table td:not(:last-child)")).toMatch(/overflow-wrap:\s*normal/);
  });
});
