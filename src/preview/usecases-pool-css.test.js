// CHR-1312 — the pool shell's geometry lives in style.css; jsdom lays nothing out, so these tests hold the rules that place the nav card,
// the tool bar and the main column (a pool takes the whole width of the view, the old side bar steps aside) and that the float dialogs
// stay on the shared dialog classes.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

const css = readFileSync(resolve(cwd(), "src/preview/style.css"), "utf8");

function rule(selector) {
  const start = css.lastIndexOf(`\n${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
}

describe("pool shell geometry (CHR-1312)", () => {
  it("takes the whole view while a pool shows, on the dotted workspace", () => {
    const view = rule('#app[data-shell-view="usecases"] #usecases-view:has(.uc-root[data-shell="pool"])');
    expect(view).toMatch(/left:\s*0/);
    expect(view).toMatch(/background:\s*transparent/);
  });

  it("puts the tool bar right of the nav card and the main column right of the tool bar", () => {
    expect(rule('#app[data-shell-view="usecases"]:has(.uc-root[data-shell="pool"]) #tool-bar')).toMatch(/left:\s*calc\(var\(--space-xl\) \+ var\(--size-nav-card\) \+ var\(--space-lg\)\)/);
    expect(rule('.uc-root[data-shell="pool"] .uc-main')).toMatch(/margin-left:\s*calc\(var\(--space-xl\) \+ var\(--size-nav-card\) \+ var\(--space-lg\) \+ var\(--size-toolbar\) \+ var\(--space-xl\)\)/);
  });

  it("gives the nav card the nav-card width and hides the old side bar", () => {
    expect(rule(".uc-pool-nav")).toMatch(/width:\s*var\(--size-nav-card\)/);
    expect(rule('.uc-root[data-shell="pool"] .uc-side')).toMatch(/display:\s*none/);
  });

  it("keeps the header visible and scrolls the grid under it", () => {
    expect(rule(".uc-pool-scroll")).toMatch(/overflow-y:\s*auto/);
    expect(rule(".uc-pool-page")).toMatch(/min-height:\s*0/);
  });

  it("hides the page title visually; the current tab names the page", () => {
    expect(rule(".uc-pool-title")).toMatch(/clip-path:\s*inset\(50%\)/);
  });

  it("uses the chrome variables only: no colour of its own (the select chevron is a data URI, a mask is #000)", () => {
    const block = css.slice(css.indexOf("CHR-1312 — the pool shell")).replaceAll(/url\("data:[^"]*"\)/g, "");
    expect(block).not.toMatch(/#(?!000\b)[0-9a-fA-F]{3,8}\b/);
    expect(block).not.toMatch(/\brgba?\(/);
  });
});
