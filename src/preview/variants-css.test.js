// CHR-1365 — the breadcrumb pill's geometry (jsdom lays nothing out, so the rules are pinned as text): ancestors never shrink, the current crumb does, and its name has a 64px floor.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./style.css", import.meta.url), "utf8");
const rule = (selector) => {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start));
};

describe("the variant breadcrumb pill", () => {
  it("never grows past the free width", () => {
    expect(rule("#variant-bar")).toMatch(/max-width:\s*var\(--bar-max/);
  });

  it("ancestors keep their size, capped names; only the current crumb gives way", () => {
    expect(rule(".crumb-group")).toMatch(/flex:\s*none/);
    expect(rule(".crumb-group.on")).toMatch(/flex:\s*0 1 auto/);
    expect(rule(".crumb-group.on")).toMatch(/min-width:\s*0/);
    expect(rule(".crumb-name")).toMatch(/max-width:\s*120px/);
    // 64px is the truncation limit, never a minimum box: a short name keeps its natural width.
    expect(rule(".crumb-group.on .crumb-name")).not.toMatch(/min-width:\s*[1-9]/);
    expect(rule(".crumb-name")).toMatch(/min-width:\s*0/);
    expect(rule(".crumb-group.on .crumb-name")).toMatch(/max-width:\s*180px/);
  });

  it("the width a stage needs is read with the current name at 64px", () => {
    expect(rule("#variant-bar.is-measuring")).toMatch(/width:\s*max-content/);
    expect(rule("#variant-bar.is-measuring")).toMatch(/max-width:\s*none/);
    expect(rule("#variant-bar.is-measuring .crumb-group.on .crumb-name")).toMatch(/max-width:\s*64px/);
    expect(rule("#variant-bar.is-measuring .crumb-group.on .crumb-name")).not.toMatch(/min-width/);
  });

  it("Back, the chips and Single | Compare never shrink", () => {
    expect(rule(".variant-back")).toMatch(/flex:\s*none/);
    expect(rule(".chrome-chip")).toMatch(/flex:\s*none/);
    expect(rule(".chrome-seg")).toMatch(/flex:\s*none/);
  });
});
