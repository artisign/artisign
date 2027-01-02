// @vitest-environment jsdom
//
// CHR-1343 end to end through app.js (real index.html, stubbed daemon): an agent that works on something the open view does not show hangs on the nav card entry or the top-bar tab that leads there; the Agent bar names every agent, shows the dashed seat while it works and its avatar once it is idle. One place per agent, and nothing moves the view without Follow.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { IDLE_AFTER_MS } from "./agent-bar.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const s = (name, extra = {}) => ({ name, tags: [], notes: "", ...extra });
const m = (name) => ({ name, title: name, tags: [], variants: [{ id: "a", title: "A" }] });
let sources;
let screens;
let mockups;

const memoryStorage = new Map();
const storageStub = {
  getItem: (k) => memoryStorage.get(k) ?? null,
  setItem: (k, v) => void memoryStorage.set(k, String(v)),
  removeItem: (k) => void memoryStorage.delete(k),
  get length() { return memoryStorage.size; },
  key: (i) => [...memoryStorage.keys()][i] ?? null,
  clear: () => memoryStorage.clear(),
};

function stubDaemon() {
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  sources = [];
  vi.stubGlobal("EventSource", class { constructor() { sources.push(this); } close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (v) => v });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", async (url) => {
    const path = String(url).split("?")[0];
    const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => "" });
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "p" }], recent: [] });
    if (path === "/api/screens") return json({ screens });
    if (path === "/api/mockups") return json({ mockups });
    if (path === "/api/design-system") return json({ component_definitions: [{ name: "dialog", variants: [] }] });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") return json({ comments: [], threads: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path === "/api/compare") return json({ base: "a", members: [{ screen: "d", status: "ok", overlap: { shared: 1, base: 1, member: 1, ratio: 1 }, added: [], removed: [], changed: [], counts: { added: 0, removed: 0, changed: 0 } }] });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => '<div id="root"><p id="btn-a">A</p></div>' };
    if (path.startsWith("/api/mockups/")) return json({ name: "m", variants: [] });
    return json({});
  });
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const emit = (event) => sources.at(-1).onmessage({ data: JSON.stringify(event) });
let tick = 0;
const UX = { id: "b1", name: "ux", client: "Claude Code" };
const BUILDER = { id: "b2", name: "builder", client: "Claude Code" };
const PM = { id: "b3", name: "pm", client: "Claude Code" };
const call = (agent, tool, kind, target, over = {}) => emit({ type: "activity", tool, kind, target, nodes: [], ok: true, at: Date.now() + tick++, ...(agent ? { agent } : {}), ...over });
const screenCall = (agent, name, kind = "read") => call(agent, kind === "read" ? "get_screen" : "write_html", kind, { kind: "screen", name });
const entries = () => $$(".agent-entry").map((e) => [e.dataset.mode, e.parentElement, $(`#${e.id}-desc`).textContent]);
const canvasGroups = () => $$("#agent-layer .agent-presence").filter((g) => g.dataset.fade !== "out");
const tab = (view) => $(`.view-tab[data-view="${view}"]`);

function loadFrame() {
  const frame = $("#screen-frame");
  frame.contentDocument.body.innerHTML = '<div id="root"><p id="btn-a">A</p></div>';
  frame.dispatchEvent(new Event("load"));
}
async function boot() {
  localStorage.setItem("artisign.last-screen:/p", "a");
  await import("./app.js");
  await flush();
  loadFrame();
  await flush();
}

let documentListeners = [];
const nativeAddEventListener = document.addEventListener.bind(document);
beforeEach(() => {
  memoryStorage.clear();
  vi.resetModules();
  history.replaceState(null, "", location.pathname);
  document.body.innerHTML = bodyHtml;
  documentListeners = [];
  document.addEventListener = (type, fn, opts) => {
    documentListeners.push([type, fn, opts]);
    nativeAddEventListener(type, fn, opts);
  };
  screens = [s("a"), s("b"), s("c", { variant_of: "b" }), s("d", { variant_of: "a" })];
  mockups = [m("onboarding"), m("checkout-steps")];
  stubDaemon();
});
afterEach(() => {
  for (const [type, fn, opts] of documentListeners) document.removeEventListener(type, fn, opts);
  document.addEventListener = nativeAddEventListener;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the nav card", () => {
  it("an agent on another screen hangs on that screen's row, not on the canvas, and the view stays", async () => {
    await boot();
    screenCall(UX, "b");
    const [[mode, host, label]] = entries();
    expect(mode).toBe("row");
    expect(host).toBe($('#screen-list li[data-screen="b"]'));
    expect(label).toBe("ux is reading b");
    expect(canvasGroups()).toHaveLength(0);
    expect($('#screen-list li[data-screen="a"] button.screen-item').getAttribute("aria-current")).toBe("true");
  });

  it("a variant under a folded parent hangs on the parent's row", async () => {
    await boot();
    screenCall(UX, "c");
    expect(entries().map(([, host]) => host.dataset.screen)).toEqual(["b"]);
  });

  it("the avatar moves to the canvas when the agent works on the open screen, and never shows twice", async () => {
    await boot();
    screenCall(UX, "b");
    expect(entries()).toHaveLength(1);
    screenCall(UX, "a");
    expect(entries()).toHaveLength(0);
    expect(canvasGroups()).toHaveLength(1);
  });

  it("two agents on one row are one stack", async () => {
    await boot();
    screenCall(UX, "b");
    screenCall(BUILDER, "b");
    const rows = entries();
    expect(rows).toHaveLength(1);
    expect(rows[0][2]).toMatch(/^2 agents on b in the screen list/);
    expect(rows[0][1].querySelectorAll(".agent-avatar")).toHaveLength(2);
  });

  it("a mockup, with the Screens list open, hangs on the Mockups tab of the card; with the Mockups list open, on its row", async () => {
    await boot();
    call(UX, "get_mockup", "read", { kind: "mockup", name: "checkout-steps" });
    expect(entries().map(([mode, host]) => [mode, host.id])).toEqual([["corner", "nav-tab-mockups"]]);
    $("#nav-tab-mockups").click();
    await flush();
    expect(entries().map(([mode, host]) => [mode, host.querySelector?.("[data-mockup-name]")?.dataset.mockupName])).toEqual([["row", "checkout-steps"]]);
    call(UX, "get_screen", "read", { kind: "screen", name: "b" });
    expect(entries().map(([mode, host]) => [mode, host.id])).toEqual([["corner", "nav-tab-screens"]]);
  });

  it("a screen that was deleted (no row any more) hangs on the Screens tab of the card", async () => {
    await boot();
    screenCall(UX, "gone");
    expect(entries().map(([mode, host]) => [mode, host.id])).toEqual([["corner", "nav-tab-screens"]]);
  });

  it("the avatar is rebuilt on the new row after the list re-renders", async () => {
    await boot();
    screenCall(UX, "b");
    $("#nav-tab-mockups").click();
    await flush();
    $("#nav-tab-screens").click();
    await flush();
    expect(entries().map(([, host]) => host.dataset.screen)).toEqual(["b"]);
  });
});

describe("Compare", () => {
  it("with Compare on the canvas is not drawn: the agent on the open screen hangs on its row; with Compare off it is back on the canvas, never in two places", async () => {
    await boot();
    screenCall(UX, "a", "write");
    expect(entries()).toHaveLength(0);
    expect(canvasGroups()).toHaveLength(1);
    $('.compare-seg-button[data-mode="compare"]').click();
    await flush();
    expect($("#screens-stage").hidden).toBe(true);
    expect(entries().map(([mode, host]) => [mode, host.dataset.screen])).toEqual([["row", "a"]]);
    expect(canvasGroups()).toHaveLength(0);
    $('.compare-seg-button[data-mode="single"]').click();
    await flush();
    expect(entries()).toHaveLength(0);
    expect(canvasGroups()).toHaveLength(1);
  });
});

describe("accessible names", () => {
  const nameOf = (el) => {
    const clone = el.cloneNode(true);
    clone.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.parentNode.removeChild(n));
    return clone.textContent.replace(/\s+/g, " ").trim();
  };

  it("an avatar group on a tab, a seg tab or a row stays out of the host's name; aria-describedby resolves to the agent sentence", async () => {
    await boot();
    const names = () => [tab("design-system"), $("#nav-tab-mockups"), $("#nav-tab-screens"), $('#screen-list li[data-screen="b"] button.screen-item')].map(nameOf);
    const before = names();
    call(BUILDER, "get_design_system", "read", null);
    call(UX, "get_mockup", "read", { kind: "mockup", name: "onboarding" });
    screenCall(PM, "b");
    expect(entries()).toHaveLength(3);
    expect(names()).toEqual(before);
    for (const el of $$(".agent-entry")) expect(el.getAttribute("aria-hidden")).toBe("true");
    const described = (host) => host.getAttribute("aria-describedby").split(" ").map((id) => document.getElementById(id).textContent);
    expect(described(tab("design-system"))).toEqual(["builder is reading the design system"]);
    expect(described($("#nav-tab-mockups"))).toEqual(["ux is reading mockup onboarding"]);
    expect(described($('#screen-list li[data-screen="b"] button.screen-item'))).toEqual(["pm is reading b"]);
    // the descriptions live outside every host
    for (const desc of $$(".agent-entry").map((e) => document.getElementById(`${e.id}-desc`))) expect(desc.closest("button, li, nav")).toBeNull();
  });

  it("the descriptions go with the avatars", async () => {
    await boot();
    call(BUILDER, "get_design_system", "read", null);
    // By id: on a slow machine the app of the test before may still draw a description with the same text.
    const id = tab("design-system").getAttribute("aria-describedby");
    expect(document.getElementById(id).textContent).toBe("builder is reading the design system");
    screenCall(BUILDER, "a");
    expect($$(".agent-entry")).toHaveLength(0);
    expect(tab("design-system").hasAttribute("aria-describedby")).toBe(false);
    expect(document.getElementById(id)).toBeNull();
  });
});

describe("the top-bar tabs", () => {
  it("a component hangs under the Design System tab, centred under its label, with a tooltip and a description", async () => {
    await boot();
    call(BUILDER, "get_design_system", "read", null);
    const [[mode, host, label]] = entries();
    expect(mode).toBe("under");
    expect(host).toBe(tab("design-system").querySelector(".view-tab-label"));
    expect(label).toBe("builder is reading the design system");
    expect(tab("design-system").dataset.tooltip).toBe(label);
    expect(tab("design-system").getAttribute("aria-describedby")).toBe(`${$(".agent-entry").id}-desc`);
    expect(tab("design-system").dataset.tooltipAnchor).toBe($(".agent-entry").id);
  });

  it("use cases, personas and data objects hang under the Use Cases tab, several stacked", async () => {
    await boot();
    call(PM, "get_use_case", "read", { kind: "use_case", name: "uc-1" });
    call(UX, "list_use_cases", "read", { kind: "persona", name: "dana" });
    const rows = entries();
    expect(rows).toHaveLength(1);
    expect(rows[0][1]).toBe(tab("usecases").querySelector(".view-tab-label"));
    expect(rows[0][2]).toMatch(/^2 agents on the Use Cases tab/);
  });

  it("a call about no view (the project, the comments) is in no place; the roster still lists the agent", async () => {
    await boot();
    call(UX, "get_project", "read", null);
    expect(entries()).toHaveLength(0);
    expect($("#agent-roster").textContent).toContain("ux");
  });

  it("another view: screens and mockups hang under the Screens tab", async () => {
    await boot();
    tab("design-system").click();
    await flush();
    screenCall(UX, "b");
    call(BUILDER, "get_mockup", "read", { kind: "mockup", name: "onboarding" });
    const rows = entries();
    expect(rows).toHaveLength(1);
    expect(rows[0][1]).toBe(tab("screens").querySelector(".view-tab-label"));
  });

  it("where the open view shows the target, no entry avatar is drawn (the in-view anchors of the Design System and the Use Cases view are drawn in the view, CHR-1345)", async () => {
    await boot();
    tab("design-system").click();
    await flush();
    call(BUILDER, "get_design_system", "read", null);
    call(UX, "get_node", "read", { kind: "component", name: "dialog" });
    expect(entries()).toHaveLength(0);
    tab("screens").click();
    await flush();
    expect(entries().map(([mode]) => mode)).toEqual(["under"]);
  });

  it("the tab loses the avatar, the tooltip and the description when the agent works elsewhere", async () => {
    await boot();
    call(BUILDER, "get_design_system", "read", null);
    expect(tab("design-system").dataset.tooltip).toBeTruthy();
    screenCall(BUILDER, "a");
    expect(tab("design-system").dataset.tooltip).toBeUndefined();
    expect(tab("design-system").getAttribute("aria-describedby")).toBeNull();
    expect($$(".agent-entry")).toHaveLength(0);
  });
});

describe("the Agent bar", () => {
  it("the status and the feed name the agent of each entry; the roster has one row per agent, with the dashed seat while it works", async () => {
    await boot();
    screenCall(UX, "a", "write");
    screenCall(BUILDER, "b");
    expect($("#agent-status-text").textContent).toBe("builder is reading b");
    expect($("#agent-status-avatar .agent-avatar")).not.toBeNull();
    const feed = $$("#agent-feed .agent-activity-text").map((t) => t.textContent);
    expect(feed).toEqual(["builder is reading b", "ux is writing a"]);
    const rows = $$("#agent-roster .agent-row");
    expect(rows.map((r) => r.querySelector(".agent-row-name b").textContent)).toEqual(["ux", "builder"]);
    expect(rows[0].querySelector(".agent-avatar").dataset.variant).toBe("away");
    expect(rows[0].querySelector(".agent-avatar").getAttribute("aria-label")).toBe("ux, on the canvas");
    expect(rows[1].querySelector(".agent-avatar").getAttribute("aria-label")).toBe("builder, in the screen list");
    expect($("#agent-roster-meta").textContent).toBe("2 agents");
    expect($("#agent-bar-title").textContent).toBe("Agents");
  });

  it("an agent that sent no identity is one unnamed agent: the words stay plain, its avatar and roster row are there", async () => {
    await boot();
    screenCall(null, "b");
    expect($("#agent-status-text").textContent).toBe("Reading b");
    expect($$("#agent-roster .agent-row")).toHaveLength(1);
    expect($("#agent-roster .agent-row-name b").textContent).toBe("Agent");
    expect($("#agent-bar-title").textContent).toBe("Agent");
  });

  it("Follow on: 'Following <name>', that agent's row is followed, and the view moves as before", async () => {
    await boot();
    $("#follow-switch").click();
    screenCall(UX, "b");
    await flush();
    expect($("#agent-status-text").textContent).toBe("Following ux");
    expect($("#agent-roster .agent-row").dataset.variant).toBe("followed");
    expect($("#agent-roster .agent-row-followed").textContent).toContain("Followed");
    expect($('#screen-list li[data-screen="b"] button.screen-item').getAttribute("aria-current")).toBe("true");
  });

  it("a failed call keeps its '!' on the avatar and the row until that agent's next call", async () => {
    await boot();
    call(BUILDER, "get_screen", "read", { kind: "screen", name: "b" }, { ok: false });
    expect($("#agent-roster .agent-row").dataset.variant).toBe("failed");
    expect($(".agent-entry .agent-avatar").dataset.variant).toBe("failed");
    screenCall(BUILDER, "b");
    expect($("#agent-roster .agent-row").dataset.variant).toBe("default");
  });

  it("an idle agent rests in its roster row with its filled avatar, and in the folded head; it is not in the nav card", async () => {
    await boot();
    const old = Date.now() - IDLE_AFTER_MS - 5000;
    screenCall(UX, "b");
    call(BUILDER, "get_screen", "read", { kind: "screen", name: "c" }, { at: old });
    call(PM, "get_design_system", "read", null, { at: old - 1000 });
    expect(entries().map(([, host]) => host.dataset.screen)).toEqual(["b"]); // only the agent that works
    const rows = $$("#agent-roster .agent-row");
    expect(rows.map((r) => [r.querySelector(".agent-row-name b").textContent, r.dataset.variant])).toEqual([["ux", "default"], ["builder", "idle"], ["pm", "idle"]]);
    expect(rows[0].querySelector(".agent-avatar").dataset.variant).toBe("away");
    expect(rows[1].querySelector(".agent-avatar").dataset.variant).toBeUndefined(); // filled: it rests here
    expect(rows[1].querySelector(".agent-row-status").textContent).toBe("Idle for 1 min");
    expect($("#agent-bar-folded-avatars").hidden).toBe(false);
    expect($("#agent-bar-folded-avatars").getAttribute("aria-label")).toBe("2 agents are idle: builder, pm");
    expect($("#agent-bar-folded-avatars").querySelectorAll(".agent-avatar")).toHaveLength(2);
    expect($("#agent-bar").dataset.idleAgents).toBe("true");
  });
});
