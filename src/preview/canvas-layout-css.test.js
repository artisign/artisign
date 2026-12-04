// CHR-1299 / CHR-1280 — layout guards for the full-window canvases. jsdom has no layout engine, so these pin the CSS rules the one layout model rests on; the real positions are checked in a browser (see the PR).
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cwd } from "node:process";

const css = readFileSync(resolve(cwd(), "src/preview/style.css"), "utf8");

/** The declaration block of the one rule with exactly this selector. */
function rule(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(match, `rule ${selector}`).not.toBeNull();
  return match[1];
}

describe("canvases fill the window; the cards float over them", () => {
  it("the Screens and Board canvases cover the whole window", () => {
    expect(rule("#screens-view")).toMatch(/inset:\s*0/);
    expect(rule("#board-view")).toMatch(/inset:\s*0/);
  });

  it("no card state feeds a canvas: the left reserve the canvases use is a constant", () => {
    expect(rule("#board-surface")).toMatch(/var\(--canvas-pad-left\)/);
    expect(rule("#board-surface")).not.toMatch(/--reserve-left/);
    expect(css).toMatch(/--canvas-pad-left:\s*356px/);
  });

  it("the zoom pill is anchored to the window, not to the canvas between the cards", () => {
    const pill = rule("#zoom-pill-wrap");
    expect(pill).toMatch(/left:\s*0/);
    expect(pill).toMatch(/right:\s*0/);
    expect(pill).not.toMatch(/--reserve/);
    expect(rule("#zoom-menu")).not.toMatch(/--reserve/);
  });

  it("the variant breadcrumb is centred on a point app.js sets, never on a card's edge", () => {
    const bar = rule("#variant-bar");
    expect(bar).toMatch(/left:\s*var\(--bar-center/);
    expect(bar).toMatch(/translateX\(-50%\)/);
    expect(bar).not.toMatch(/--reserve|--frame-left/);
  });

  it("the mockup comment banner keeps its place above the zoom pill", () => {
    expect(rule('#comment-banner[data-placement="bottom"]')).toMatch(/bottom:\s*var\(--shell-bottom\)/);
  });

  it("the breadcrumb's free span is the constant open-card area, not a card's state", () => {
    const view = rule("#screens-view");
    expect(view).toMatch(/padding:[^;]*var\(--canvas-pad-left\)/);
    expect(view).not.toMatch(/--reserve-left/);
  });
});

describe("the tool bar is fixed to the window (CHR-1282)", () => {
  it("its default place comes from the window and the Screens card alone, never from the canvas frame", () => {
    const bar = rule("#tool-bar");
    expect(bar).toMatch(/top:\s*var\(--shell-top\)/);
    expect(bar).toMatch(/position:\s*absolute/);
    expect(css).not.toMatch(/--toolbar-top/); // the frame-aligned top moved with the zoom
  });
});

describe("the Mockups canvas is the Screens canvas's twin (CHR-1357)", () => {
  it("covers the whole window with no padding and no clipping holder, so frames run under the cards", () => {
    expect(rule("#mockup-view")).toMatch(/inset:\s*0/);
    expect(rule(".mockup-columns-wrap")).not.toMatch(/overflow/);
    expect(rule("#mockup-comment-layer")).toMatch(/inset:\s*0/);
    expect(rule("#mockup-agent-clip")).toMatch(/inset:\s*0/);
    for (const name of ["--reserve-left", "--reserve-right", "--shell-top"]) expect(rule("#mockup-view")).not.toContain(name);
  });

  it("lays the frames out in one top-aligned row with an 80 px canvas gap (it scales with the holder)", () => {
    const row = rule(".mockup-columns");
    expect(row).toMatch(/align-items:\s*flex-start/);
    expect(row).toMatch(/gap:\s*80px/);
    expect(row).not.toMatch(/var\(--zoom/); // a gap counter-scaled by the zoom would stay 80 px on screen
  });

  it("scrolls past the row's far edge like #canvas and pans with the same cursor states", () => {
    expect(rule("#mockup-view::after")).toMatch(/var\(--room-w/);
    expect(rule('#mockup-view[data-pan="grab"]')).toMatch(/cursor:\s*grab/);
  });
});
