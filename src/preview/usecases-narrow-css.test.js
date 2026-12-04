// CHR-1362 (design CHR-1367, tag note chr-1362) — Use Cases cards and tables in narrow windows. jsdom lays nothing out, so these tests pin the
// rules the behaviour rests on (container queries with the designed thresholds, the wrap rules, the pool column minimums); the real layout is
// checked in a browser (see the PR).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

const read = (name) => readFileSync(resolve(cwd(), "src/preview", name), "utf8");
const style = read("style.css");
const world = read("usecases-world.css");
const storyboard = read("usecases-storyboard.css");

/** The body of an `@container <name> (<condition>) { … }` block (brace-matched). */
function container(css, name, condition) {
  const head = `@container ${name} (${condition}) {`;
  const start = css.indexOf(head);
  expect(start, head).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = start + head.length - 1; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(start + head.length, i);
  }
  throw new Error(`unterminated ${head}`);
}

function rule(css, selector) {
  const start = css.lastIndexOf(`\n${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
}

describe("pool grids", () => {
  it("shows at most three persona and constellation columns, never a card below 200px", () => {
    const grid = rule(style, ".uc-pool-grid");
    expect(grid).toMatch(/--card-min:\s*var\(--size-uc-pool-card-min\)/);
    expect(grid).toMatch(/repeat\(auto-fill,\s*minmax\(max\(var\(--card-min\),\s*\(100% - 2 \* var\(--grid-gap\)\) \/ 3\),\s*1fr\)\)/);
    expect(style).toMatch(/--size-uc-pool-card-min:\s*200px/);
  });

  it("shows at most two data object columns, never a card below 240px", () => {
    const grid = rule(style, ".uc-object-grid");
    expect(grid).toMatch(/--card-min:\s*var\(--size-uc-object-card-min\)/);
    expect(grid).toMatch(/\(100% - var\(--grid-gap\)\) \/ 2/);
    expect(style).toMatch(/--size-uc-object-card-min:\s*240px/);
  });
});

describe("container queries use the card's, table's and header's own width", () => {
  it("makes the pool card, the object card, the table and the header size containers", () => {
    expect(rule(style, ".uc-pool-card")).toMatch(/container:\s*uc-pool-card \/ inline-size/);
    expect(rule(style, ".uc-object-card")).toMatch(/container:\s*uc-object-card \/ inline-size/);
    expect(rule(world, ".uc-ps-table")).toMatch(/container:\s*uc-ps-table \/ inline-size/);
    expect(rule(storyboard, ".sb-head-wrap")).toMatch(/container:\s*sb-head \/ inline-size/);
  });

  it("stacks a trait chip below 240px: the label on its own line, small, the value under it", () => {
    const stacked = container(style, "uc-pool-card", "width < 240px");
    expect(stacked).toMatch(/\.uc-pool-trait \{[^}]*flex-direction:\s*column/);
    expect(stacked).toMatch(/\.uc-pool-trait-dim \{[^}]*font-size:\s*var\(--ui-2xs\)/);
  });

  it("stacks the data object field table below 360px with the head row hidden and the example on line 2", () => {
    const stacked = container(style, "uc-object-card", "width < 360px");
    expect(stacked).toMatch(/\.uc-object-table thead \{[^}]*display:\s*none/);
    expect(stacked).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) auto/);
    expect(stacked).toMatch(/\.uc-object-example \{[^}]*grid-column:\s*1 \/ -1/);
  });

  it("stacks the entity and relationship type tables below 600px, the data object cell labelled", () => {
    const stacked = container(world, "uc-ps-table", "width < 600px");
    expect(stacked).toMatch(/\.uc-ps-table thead \{[^}]*display:\s*none/);
    expect(stacked).toMatch(/flex-wrap:\s*wrap/);
    expect(stacked).toMatch(/td > \.uc-mono \{[^}]*display:\s*inline-block[^}]*max-width:\s*100%/);
    expect(stacked).toMatch(/\.uc-orphan-note \{[^}]*max-width:\s*100%[^}]*overflow-wrap:\s*anywhere/);
    expect(stacked).toMatch(/td:has\(> \.uc-pool-traits > \.uc-muted:only-child\)/);
    expect(stacked).toMatch(/td:has\(> \.uc-mono > \.uc-muted:only-child\)/);
    expect(stacked).toMatch(/td:last-child::before \{[^}]*content:\s*attr\(data-label\)/);
  });

  it("moves the use case header's chips to a second row below 760px, and the band to one column below 440px", () => {
    const narrow = container(storyboard, "sb-head", "width < 760px");
    expect(narrow).toMatch(/\.sb-head-row > \.sb-chips \{[^}]*grid-row:\s*2/);
    expect(narrow).toMatch(/\.sb-head \.sb-band \{[^}]*repeat\(2, minmax\(0, 1fr\)\)/);
    expect(container(storyboard, "sb-head", "width < 440px")).toMatch(/\.sb-head \.sb-band \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  });
});

describe("wrap rules", () => {
  it("never lets a flex row or chip break anywhere: names, chips and prose break at word boundaries", () => {
    expect(rule(style, ".uc-pool-card-name")).toMatch(/overflow-wrap:\s*break-word/);
    expect(rule(style, ".uc-persona-open")).toMatch(/overflow-wrap:\s*break-word/);
    expect(rule(style, ".uc-object-name")).toMatch(/overflow-wrap:\s*break-word/);
    expect(rule(style, ".uc-pool-trait")).toMatch(/overflow-wrap:\s*break-word/);
    expect(rule(style, ".uc-pool-trait")).not.toMatch(/anywhere/);
    expect(rule(style, ".uc-pool-trait-value")).toMatch(/overflow-wrap:\s*break-word/);
    // The label wraps at spaces only: no `min-width: 0` (it would shrink below the longest word), no break-word.
    expect(rule(style, ".uc-pool-trait-dim")).not.toMatch(/min-width:\s*0|break-word|nowrap/);
  });

  it("keeps `anywhere` in table cells, so a long snake_case field name still breaks", () => {
    expect(rule(style, ".uc-object-table tbody th")).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(world, ".uc-ps-table tbody th")).toMatch(/overflow-wrap:\s*anywhere/);
  });
});

describe("footers stay inside the card", () => {
  it("keeps the usage count on one line with an ellipsis and lets the Generated chip drop to its own line", () => {
    expect(rule(style, ".uc-pool-card-usage")).toMatch(/flex-wrap:\s*wrap/);
    const text = rule(style, ".uc-pool-card-usage-text");
    expect(text).toMatch(/white-space:\s*nowrap/);
    expect(text).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("wraps the member summary under the faces and draws the +N as a pill", () => {
    expect(rule(world, ".uc-cstc-members")).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(world, ".uc-cstc-summary")).not.toMatch(/nowrap/);
    expect(rule(world, ".uc-cstc-more")).toMatch(/border-radius:\s*var\(--radius-pill\)/);
    expect(rule(world, ".uc-cstc-more")).toMatch(/position:\s*relative/); // above the name button's stretched ::after
    expect(rule(world, ".uc-cstc-more")).toMatch(/z-index:\s*1/);
  });

  it("wraps the pool header's actions instead of letting them leave the header", () => {
    expect(rule(style, ".uc-pool-header-row")).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(style, ".uc-pool-actions")).toMatch(/flex-wrap:\s*wrap/);
  });
});
