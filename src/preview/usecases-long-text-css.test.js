// CHR-1325 (design CHR-1331, decision chr1331-long-text) — long text in the pools. jsdom lays nothing out, so these tests pin the rules the
// behaviour rests on; the real wrapping is checked in a browser (see the PR).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

const read = (name) => readFileSync(resolve(cwd(), "src/preview", name), "utf8");
const style = read("style.css");
const world = read("usecases-world.css");

function rule(css, selector) {
  const start = css.lastIndexOf(`\n${selector} {`);
  expect(start, `rule ${selector}`).toBeGreaterThan(-1);
  return css.slice(css.indexOf("{", start) + 1, css.indexOf("\n}", start));
}

describe("card titles and chips wrap", () => {
  it("lets a persona, constellation or data object name wrap, with the avatar or icon on its first line", () => {
    expect(rule(style, ".uc-persona-open")).toMatch(/white-space:\s*normal/);
    expect(rule(style, ".uc-persona-open")).toMatch(/overflow-wrap:\s*break-word/); // CHR-1362: word boundaries, never `anywhere` in a flex row
    expect(rule(style, ".uc-pool-card-head")).toMatch(/align-items:\s*flex-start/);
    expect(rule(style, ".uc-object-name")).toMatch(/overflow-wrap:\s*break-word/);
    expect(rule(style, ".uc-object-name")).not.toMatch(/nowrap|ellipsis/);
    expect(rule(style, ".uc-object-head")).toMatch(/align-items:\s*flex-start/);
    expect(style).not.toMatch(/\.uc-pool-card\.is-generated \.uc-persona-open\s*\{/); // no line clamp any more
  });

  it("keeps the mono ids on one line with an ellipsis", () => {
    expect(rule(style, ".uc-pool-card-role")).toMatch(/white-space:\s*nowrap/);
    expect(rule(style, ".uc-object-code")).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("wraps a trait chip's value on the first baseline, the dimension label at spaces", () => {
    const chip = rule(style, ".uc-pool-trait");
    expect(chip).toMatch(/align-items:\s*baseline/);
    expect(chip).toMatch(/max-width:\s*100%/);
    expect(chip).toMatch(/min-width:\s*0/);
    expect(chip).toMatch(/border-radius:\s*var\(--radius-md\)/);
    expect(chip).not.toMatch(/white-space:\s*nowrap/);
    expect(rule(style, ".uc-pool-trait-dim")).not.toMatch(/white-space:\s*nowrap/); // CHR-1362: the label may wrap at spaces
  });

  it("wraps chips as a whole, and shortens a value chip's label only when that chip alone is wider than its cell", () => {
    expect(rule(style, ".uc-pool-traits")).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(style, ".uc-dim-values")).toMatch(/flex-wrap:\s*wrap/);
    expect(rule(style, ".uc-value-chip-sm > :first-child")).toMatch(/text-overflow:\s*ellipsis/);
  });
});

describe("grids and tables", () => {
  it("stretches the data object cards of a row to the same height", () => {
    expect(rule(style, ".uc-object-grid")).toMatch(/align-items:\s*stretch/);
  });

  it("wraps the field name and sits the cells on its first baseline", () => {
    expect(rule(style, ".uc-object-table tbody th")).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(style, ".uc-object-table tbody th,\n.uc-object-table tbody td")).toMatch(/vertical-align:\s*baseline/);
  });

  it("puts the world tables' row header (avatar and name) on one baseline, so the cells line up with the name's first line", () => {
    expect(rule(world, ".uc-ps-table .uc-subject")).toMatch(/align-items:\s*baseline/);
  });

  it("wraps the world tables' cells and keeps a mono id on one line", () => {
    expect(rule(world, ".uc-ps-table tbody th,\n.uc-ps-table tbody td")).toMatch(/vertical-align:\s*baseline/);
    expect(rule(world, ".uc-ps-table .uc-mono")).toMatch(/white-space:\s*nowrap/);
    expect(rule(world, ".uc-ps-table .uc-mono")).toMatch(/text-overflow:\s*ellipsis/);
  });
});

describe("left pane rows", () => {
  it("ellipsizes the name and keeps the tag visible up to 45% of the row", () => {
    expect(rule(style, ".uc-persona-row-name")).toMatch(/text-overflow:\s*ellipsis/);
    const tag = rule(style, ".uc-persona-row-role");
    expect(tag).toMatch(/flex:\s*none/);
    expect(tag).toMatch(/max-width:\s*45%/);
    expect(tag).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("gives every row the same icon slot, whatever icon or avatar sits in it", () => {
    const slot = style.slice(style.indexOf(".uc-persona-row > .uc-avatar,"));
    const block = slot.slice(0, slot.indexOf("}"));
    expect(block).toContain(".uc-persona-row > .uc-row-icon");
    expect(block).toContain(".uc-persona-row > .uc-object-row-icon");
    expect(block).toMatch(/width:\s*var\(--size-icon\)/);
    expect(rule(world, ".uc-row-icon")).toMatch(/width:\s*var\(--size-icon\)/);
  });
});

describe("the pools on the canvas (CHR-1326)", () => {
  it("makes the view a window-sized canvas layer while a pool shows, and the pool page one block that nothing inside scrolls", () => {
    expect(world).toMatch(/#usecases-view:has\(> \.uc-root\[data-shell="pool"\]\)\s*\{[^}]*inset:\s*0[^}]*overflow:\s*clip/);
    expect(world).toMatch(/\.uc-root\[data-shell="pool"\] \.uc-main\s*\{[^}]*padding:\s*var\(--content-top-view-switch\) 0 0 var\(--pool-canvas-left\)/);
    expect(world).toMatch(/\.uc-root\[data-shell="pool"\] \.uc-pool-scroll\s*\{[^}]*overflow:\s*visible[^}]*mask-image:\s*none/);
    expect(world).toMatch(/--pool-canvas-left:\s*calc\(var\(--space-xl\) \+ var\(--size-nav-card\) \+ var\(--space-lg\) \+ var\(--size-toolbar\) \+ var\(--space-xl\)\)/);
  });

  it("centres the zoom pill and its slider on the free canvas area", () => {
    expect(world).toMatch(/#canvas-controls\s*\{\s*transform:\s*translateX\(calc\(\(var\(--pool-canvas-left\) - var\(--sb-free-right\)\) \/ 2\)\)/);
    expect(world).toMatch(/#zoom-menu\s*\{\s*left:\s*calc\(50vw - 136px \+ \(var\(--pool-canvas-left\) - var\(--sb-free-right\)\) \/ 2\)/);
  });
});
