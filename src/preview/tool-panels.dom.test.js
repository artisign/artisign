// @vitest-environment jsdom
//
// CHR-1268 / CHR-1332 — the right column's tool panels: several open at once, each in a shell of its own; Coverage and the step drawer share one; Compare's Differences show by themselves and give way to a tool panel.
import { describe, it, expect, beforeEach } from "vitest";
import { createToolPanels } from "./tool-panels.js";

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, String(v)), map };
}

const IDS = ["inspect", "notes", "comments", "coverage", "drawer", "compare"];
let ctx;
beforeEach(() => {
  document.body.innerHTML = `<div id="app"><aside id="tool-panel" class="float-card" hidden aria-labelledby="tool-panel-title">
    <div id="tool-panel-resize" class="panel-resize"></div>
    <div class="float-card-head"><button id="tool-panel-grip" class="float-grip"></button><h2 id="tool-panel-title" class="float-card-title"></h2><span id="tool-panel-context" class="tool-panel-context"></span><button id="tool-panel-close" data-part="close"></button></div>
    <span id="tool-panel-live" role="status"></span>
    <div class="float-card-body">${IDS.map((id) => `<section id="${id}" hidden></section>`).join("")}</div></aside></div>`;
  const $ = (id) => document.getElementById(id);
  const calls = { change: [], close: [], leave: [] };
  const panels = createToolPanels({
    panelEl: $("tool-panel"),
    sections: Object.fromEntries(IDS.map((id) => [id, $(id)])),
    storage: memoryStorage(),
    onChange: (shown, opened) => calls.change.push([shown, opened]),
    onClose: (id, returnFocus) => calls.close.push([id, returnFocus]),
    onLeaveCompare: () => calls.leave.push(true),
  });
  ctx = { $, panels, calls };
});

const shellOf = (id) => ctx.$(id).closest(".tool-shell");
const title = (id) => shellOf(id).querySelector(".float-card-title").textContent;
const visibleShells = () => IDS.filter((id) => !shellOf(id).hidden && !ctx.$(id).hidden);

describe("several panels at once", () => {
  it("each panel has its own shell with its title; opening a second one leaves the first open", () => {
    ctx.panels.open("notes");
    ctx.panels.open("comments");
    expect(visibleShells()).toEqual(["notes", "comments"]);
    expect([title("notes"), title("comments")]).toEqual(["Notes", "Comments"]);
    expect(shellOf("notes")).not.toBe(shellOf("comments"));
    expect(ctx.panels.openedIds()).toEqual(["notes", "comments"]);
    expect([ctx.panels.isOpen("notes"), ctx.panels.isOpen("comments"), ctx.panels.isOpen("inspect")]).toEqual([true, true, false]);
    expect(ctx.calls.close).toEqual([]);
    expect(ctx.panels.shellEls()).toHaveLength(5);
  });

  it("toggle opens and closes only its own panel", () => {
    ctx.panels.open("notes");
    ctx.panels.toggle("inspect");
    ctx.panels.toggle("inspect");
    expect(ctx.panels.openedIds()).toEqual(["notes"]);
    expect(shellOf("notes").hidden).toBe(false);
    expect(shellOf("inspect").hidden).toBe(true);
  });

  it("a cross closes its own panel and hands the focus back to the owner; close() takes the newest", () => {
    ctx.panels.open("notes");
    ctx.panels.open("comments");
    shellOf("notes").querySelector('[data-part="close"]').click();
    expect(ctx.calls.close.at(-1)).toEqual(["notes", true]);
    expect(ctx.panels.openedIds()).toEqual(["comments"]);
    ctx.panels.open("inspect");
    expect(ctx.panels.close(true)).toBe(true);
    expect(ctx.calls.close.at(-1)).toEqual(["inspect", true]);
    expect(ctx.panels.close(true)).toBe(true);
    expect(ctx.panels.close(true)).toBe(false); // nothing left to close
  });

  it("closeAll closes every panel and tells each owner", () => {
    ctx.panels.open("notes");
    ctx.panels.open("comments");
    ctx.panels.closeAll(false);
    expect(ctx.calls.close).toEqual([["notes", false], ["comments", false]]);
    expect(ctx.panels.shownIds()).toEqual([]);
  });

  it("Coverage and the step drawer share one shell: opening one replaces the other (telling its owner)", () => {
    ctx.panels.open("coverage");
    ctx.panels.open("notes");
    ctx.panels.open("drawer");
    expect(ctx.calls.close).toEqual([["coverage", false]]);
    expect(shellOf("coverage")).toBe(shellOf("drawer"));
    expect(shellOf("drawer").dataset.panel).toBe("drawer");
    expect(visibleShells()).toEqual(["notes", "drawer"]);
    expect(ctx.panels.openedIds()).toEqual(["notes", "drawer"]);
  });

  it("reports every change of what shows, with the panels on screen", () => {
    ctx.panels.open("notes");
    ctx.panels.open("notes"); // no change
    ctx.panels.open("comments");
    ctx.panels.close(false);
    expect(ctx.calls.change).toEqual([[["notes"], ["notes"]], [["notes", "comments"].sort((a, b) => IDS.indexOf(a) - IDS.indexOf(b)), ["notes", "comments"]], [["notes"], ["notes"]]]);
  });

  it("the context line belongs to its panel and is cleared when the panel shows anew", () => {
    ctx.panels.open("notes");
    ctx.panels.open("comments");
    ctx.panels.setContext("notes", "home");
    ctx.panels.setContext("comments", "two");
    expect(shellOf("notes").querySelector(".tool-panel-context").textContent).toBe("home");
    expect(shellOf("comments").querySelector(".tool-panel-context").textContent).toBe("two");
    ctx.panels.setContext("inspect", "x"); // not shown: ignored
    expect(shellOf("inspect").querySelector(".tool-panel-context").textContent).toBe("");
  });
});

describe("Compare's Differences", () => {
  it("show by themselves while comparing; their cross leaves Compare (it is not a tool panel)", () => {
    ctx.panels.setComparing(true);
    expect([shellOf("compare").hidden, title("compare"), visibleShells()]).toEqual([false, "Differences", ["compare"]]);
    const close = shellOf("compare").querySelector('[data-part="close"]');
    expect(close.getAttribute("aria-label")).toBe("Close Differences and leave Compare");
    expect(ctx.panels.openedIds()).toEqual([]);
    close.click();
    expect(ctx.calls.leave).toEqual([true]);
    expect(ctx.calls.close).toEqual([]);
  });

  it("give way to a tool panel and come back when the last one closes", () => {
    ctx.panels.setComparing(true);
    ctx.panels.open("notes");
    ctx.panels.open("comments");
    expect(visibleShells()).toEqual(["notes", "comments"]);
    ctx.panels.close(true);
    expect(visibleShells()).toEqual(["notes"]);
    ctx.panels.close(true);
    expect(visibleShells()).toEqual(["compare"]);
    ctx.panels.setComparing(false);
    expect(shellOf("compare").hidden).toBe(true);
  });
});
