// @vitest-environment jsdom
//
// CHR-1343 — the avatars of the entry points (agent-entries.js `createEntryPresence`): one group per host, a tab gets the tooltip below it and the description, everything is taken away again.
import { describe, it, expect, beforeEach } from "vitest";
import { createEntryPresence } from "./agent-entries.js";

const view = (key, name, over = {}) => ({ key, name, initial: name[0].toUpperCase(), slot: 1, order: 0, variant: "present", idle: false, event: { at: 1, tool: "get_screen" }, ...over });
let hosts;
let screenList;
let tabs;

beforeEach(() => {
  document.body.innerHTML = `
    <ul id="screen-list"><li data-screen="a"><button class="screen-item"></button></li><li data-screen="b"><button class="screen-item"></button></li></ul>
    <ul id="mockup-list"><li><button data-mockup-name="m1"></button></li></ul>
    <button id="nav-tab-screens" class="seg-tab"></button><button id="nav-tab-mockups" class="seg-tab"></button>
    <nav><button class="view-tab" data-view="design-system"><span class="view-tab-label">Design System</span></button></nav>
    <button id="uc-view-tab-personas"></button><button id="uc-list-button"></button>`;
  screenList = document.getElementById("screen-list");
  tabs = document.querySelector(".view-tab");
  hosts = {
    navScreensTab: document.getElementById("nav-tab-screens"),
    navMockupsTab: document.getElementById("nav-tab-mockups"),
    screenListEl: screenList,
    mockupListEl: document.getElementById("mockup-list"),
    viewTab: (v) => (v === "design-system" ? tabs : null),
    ucSubTab: (section) => document.getElementById(`uc-view-tab-${section}`),
    ucListButton: () => document.getElementById("uc-list-button"),
    ucRow: () => null,
    parentOfScreen: (name) => (name === "a-child" ? "a" : null),
  };
});

describe("createEntryPresence", () => {
  it("puts a group on a row, with its words, and takes it away again", () => {
    const presence = createEntryPresence(hosts);
    presence.render([{ view: view("k1", "ux"), anchor: { place: "screen-row", name: "a" }, where: "a" }]);
    const group = screenList.querySelector('li[data-screen="a"] > .agent-entry');
    expect(group.dataset.mode).toBe("row");
    expect(group.getAttribute("aria-hidden")).toBe("true");
    expect(document.getElementById(`${group.id}-desc`).textContent).toBe("ux is at a");
    expect(group.querySelector(".agent-avatar-initial").textContent).toBe("U");
    expect(group.querySelector(".agent-flag")).toBeNull(); // avatars only: the row is the name
    presence.render([]);
    expect(document.querySelector(".agent-entry")).toBeNull();
  });

  it("leaves an unchanged group alone and rebuilds a changed one", () => {
    const presence = createEntryPresence(hosts);
    const item = (v) => [{ view: v, anchor: { place: "screen-row", name: "a" }, where: "a" }];
    presence.render(item(view("k1", "ux")));
    const first = document.querySelector(".agent-entry");
    presence.render(item(view("k1", "ux")));
    expect(document.querySelector(".agent-entry")).toBe(first);
    presence.render(item(view("k1", "ux", { variant: "writing" })));
    expect(document.getElementById(`${document.querySelector(".agent-entry").id}-desc`).textContent).toBe("ux is writing a");
    expect(document.querySelector(".agent-entry .agent-avatar").dataset.variant).toBe("writing");
  });

  it("stacks several agents on one host and names them all", () => {
    const presence = createEntryPresence(hosts);
    presence.render([
      { view: view("k1", "ux", { event: { at: 1 } }), anchor: { place: "screen-row", name: "b" }, where: "b" },
      { view: view("k2", "pm", { order: 1, slot: 2, event: { at: 2 } }), anchor: { place: "screen-row", name: "b" }, where: "b" },
    ]);
    const group = document.querySelector(".agent-entry");
    expect(group.querySelectorAll(".agent-avatar")).toHaveLength(2);
    expect(document.getElementById(`${group.id}-desc`).textContent).toBe("2 agents on b in the screen list: pm and ux");
  });

  it("a variant under a folded parent hangs on the parent's row; a screen without any row falls back to the card's Screens tab", () => {
    const presence = createEntryPresence(hosts);
    presence.render([{ view: view("k1", "ux"), anchor: { place: "screen-row", name: "a-child" }, where: "a-child" }]);
    expect(document.querySelector('li[data-screen="a"] > .agent-entry')).not.toBeNull();
    presence.render([{ view: view("k1", "ux"), anchor: { place: "screen-row", name: "zzz" }, where: "zzz" }]);
    expect(document.querySelector("#nav-tab-screens > .agent-entry").dataset.mode).toBe("corner");
  });

  it("a mockup row, and the list button", () => {
    const presence = createEntryPresence(hosts);
    presence.render([
      { view: view("k1", "ux"), anchor: { place: "mockup-row", name: "m1" }, where: "m1" },
      { view: view("k2", "pm", { order: 1 }), anchor: { place: "uc-list-button" }, where: "x" },
    ]);
    expect(document.querySelector("#mockup-list li > .agent-entry").dataset.mode).toBe("row");
    expect(document.querySelector("#uc-list-button > .agent-entry").dataset.mode).toBe("button");
  });

  it("under a tab: centred under the label, the tab carries a tooltip below the group and the description; all of it goes with the group", () => {
    const presence = createEntryPresence(hosts);
    presence.render([{ view: view("k1", "builder"), anchor: { place: "view-tab", view: "design-system" }, where: "the design system tokens" }]);
    const group = tabs.querySelector(".view-tab-label > .agent-entry");
    expect(group.dataset.mode).toBe("under");
    expect(tabs.dataset.tooltip).toBe("builder is at the design system tokens");
    expect(tabs.dataset.tooltipAnchor).toBe(group.id);
    expect(tabs.getAttribute("aria-describedby")).toBe(`${group.id}-desc`);
    presence.render([]);
    expect(tabs.hasAttribute("data-tooltip")).toBe(false);
    expect(tabs.hasAttribute("data-tooltip-anchor")).toBe(false);
    expect(tabs.hasAttribute("aria-describedby")).toBe(false);
  });

  it("keeps a tab's own tooltip and description", () => {
    const sub = document.getElementById("uc-view-tab-personas");
    sub.dataset.tooltip = "mine";
    sub.setAttribute("aria-describedby", "other");
    const presence = createEntryPresence(hosts);
    presence.render([{ view: view("k1", "architect"), anchor: { place: "uc-subtab", section: "personas" }, where: "persona dana" }]);
    expect(sub.dataset.tooltip).toBe("mine");
    expect(sub.getAttribute("aria-describedby")).toContain("other");
    presence.render([]);
    expect(sub.dataset.tooltip).toBe("mine");
    expect(sub.getAttribute("aria-describedby")).toBe("other");
  });

  it("builds a group again on a row that a list re-render replaced, and forgets one whose host is gone", () => {
    const presence = createEntryPresence(hosts);
    const items = [{ view: view("k1", "ux"), anchor: { place: "screen-row", name: "a" }, where: "a" }];
    presence.render(items);
    screenList.innerHTML = '<li data-screen="a"><button class="screen-item"></button></li>';
    presence.render(items);
    expect(screenList.querySelectorAll(".agent-entry")).toHaveLength(1);
    presence.clear();
    expect(document.querySelector(".agent-entry")).toBeNull();
  });

  it("draws nothing for an anchor whose element does not exist", () => {
    const presence = createEntryPresence(hosts);
    presence.render([{ view: view("k1", "ux"), anchor: { place: "uc-row", id: "x" }, where: "x" }, { view: view("k2", "pm", { order: 1 }), anchor: { place: "view-tab", view: "board" }, where: "y" }]);
    expect(document.querySelector(".agent-entry")).toBeNull();
  });
});
