// @vitest-environment jsdom
//
// CHR-1342 end to end through app.js (real index.html, stubbed daemon): an avatar for each agent that works on the open screen or on a Board tile, at its node or on the frame / tile edge; it leaves with the agent's next call elsewhere and when the agent goes idle; the view never moves because of it. Geometry is all zero in jsdom: the placement arithmetic is tested in agent-anchors.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { IDLE_AFTER_MS } from "./agent-bar.js";
import { FADE_MS } from "./agent-presence.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const s = (name) => ({ name, tags: [], notes: "" });
let sources;
let screens;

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
    if (path === "/api/mockups") return json({ mockups: [] });
    if (path === "/api/design-system") return json({ component_definitions: [] });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") return json({ comments: [], threads: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => '<div id="root"><p id="btn-a">A</p><p id="btn-b">B</p></div>' };
    return json({});
  });
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (sel) => document.querySelector(sel);
const emit = (event) => sources.at(-1).onmessage({ data: JSON.stringify(event) });
let tick = 0; // calls come in order: one millisecond apart, so the newest is clear
const call = (agent, tool, kind, screen, nodes = [], over = {}) =>
  emit({ type: "activity", tool, kind, target: screen ? { kind: "screen", name: screen } : null, nodes, ok: true, at: Date.now() + tick++, ...(agent ? { agent } : {}), ...over });
const canvasGroups = () => [...document.querySelectorAll("#agent-layer .agent-presence")].filter((g) => g.dataset.fade !== "out");
const boardGroups = () => [...document.querySelectorAll("#board-agent-layer .agent-presence")].filter((g) => g.dataset.fade !== "out");
const labels = (groups) => groups.map((g) => g.getAttribute("aria-label"));

function loadFrame() {
  const frame = $("#screen-frame");
  frame.contentDocument.body.innerHTML = '<div id="root"><p id="btn-a">A</p><p id="btn-b">B</p></div>';
  frame.dispatchEvent(new Event("load"));
}

async function boot() {
  localStorage.setItem("artisign.last-screen:/p", "a");
  await import("./app.js");
  await flush();
  loadFrame();
  await flush();
}
async function openBoard() {
  $('.view-tab[data-view="board"]').click();
  await flush();
  for (const iframe of document.querySelectorAll(".board-tile-iframe")) {
    iframe.contentDocument.body.innerHTML = '<div id="root"><p id="btn-a">A</p><p id="btn-b">B</p></div>';
    iframe.dispatchEvent(new Event("load"));
  }
  await wait(120);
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
  screens = [s("a"), s("b")];
  stubDaemon();
});
afterEach(() => {
  for (const [type, fn, opts] of documentListeners) document.removeEventListener(type, fn, opts);
  document.addEventListener = nativeAddEventListener;
  vi.unstubAllGlobals();
});

describe("avatars on the open screen", () => {
  it("an agent that touches a node of the open screen gets an avatar there, with its name and what it does, and the view stays where it is", async () => {
    await boot();
    call({ id: "b1", name: "ux", client: "Claude Code" }, "patch_html", "write", "a", ["a.btn-a"]);
    const [group] = canvasGroups();
    expect(group.getAttribute("aria-label")).toBe("ux is writing btn-a on a");
    expect(group.querySelector(".agent-avatar-initial").textContent).toBe("U");
    expect(group.querySelector(".agent-avatar").dataset.variant).toBe("writing");
    expect(group.querySelector(".agent-flag").textContent).toBe("ux");
    expect($("#screen-list li[data-screen=\"a\"] button.screen-item").getAttribute("aria-current")).toBe("true");
  });

  it("a call without a node hangs it on the frame's top edge (the whole screen), one stack for everyone there", async () => {
    await boot();
    call({ id: "b1", name: "ux" }, "write_html", "write", "a", ["a.root"]);
    call({ id: "b2", name: "pm" }, "get_screen", "read", "a");
    call({ id: "b3", name: "builder" }, "get_screen", "read", "b");
    expect(labels(canvasGroups())).toEqual(["2 agents on the whole screen of a: pm reading and ux writing"]);
  });

  it("two agents are two avatars in two colours; the same agent calling again stays one", async () => {
    await boot();
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"]);
    call({ id: "b2", name: "builder" }, "get_node", "read", "a", ["a.btn-b"]);
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-b"]);
    await wait(10);
    // both agents now read btn-b: one stack of two, newest (ux) rightmost, not three avatars
    const stack = canvasGroups().find((g) => g.getAttribute("aria-label").startsWith("2 agents"));
    expect(stack.getAttribute("aria-label")).toBe("2 agents on btn-b on a: ux reading and builder reading");
    expect(stack.querySelectorAll(".agent-avatar")).toHaveLength(2);
    const colours = [...stack.querySelectorAll(".agent-avatar")].map((a) => a.style.getPropertyValue("--agent-color"));
    expect(colours).toEqual(["var(--chrome-agent-2)", "var(--chrome-agent-1)"]);
  });

  it("an event without an agent is one unnamed agent", async () => {
    await boot();
    call(null, "get_node", "read", "a", ["a.btn-a"]);
    call(null, "get_node", "read", "a", ["a.btn-b"]);
    expect(labels(canvasGroups())).toEqual(["Agent is reading btn-b on a"]);
    expect(canvasGroups()[0].querySelector(".agent-avatar-initial").textContent).toBe("A");
  });

  it("a failed call shows the red badge until the agent's next call", async () => {
    await boot();
    call({ id: "b1", name: "ux" }, "patch_html", "write", "a", ["a.btn-a"], { ok: false });
    expect(canvasGroups()[0].querySelector(".agent-avatar").dataset.variant).toBe("failed");
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"]);
    expect(canvasGroups()[0].querySelector(".agent-avatar").dataset.variant).toBe("reading");
  });

  it("an agent that works on another screen has no avatar on this one, and one that moves on leaves", async () => {
    await boot();
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"]);
    call({ id: "b2", name: "pm" }, "get_node", "read", "b", ["b.btn-a"]);
    expect(labels(canvasGroups())).toEqual(["ux is reading btn-a on a"]);
    call({ id: "b1", name: "ux" }, "get_node", "read", "b", ["b.btn-a"]);
    await wait(FADE_MS + 60);
    expect(document.querySelectorAll("#agent-layer .agent-presence")).toHaveLength(0);
    expect($("#screen-list li[data-screen=\"a\"] button.screen-item").getAttribute("aria-current")).toBe("true"); // without follow the view stays on a
  });

  it("a call without a screen (the whole project, the guide) is not on the canvas", async () => {
    await boot();
    call({ id: "b1", name: "ux" }, "get_project", "read", null);
    expect(canvasGroups()).toHaveLength(0);
  });

  it("an agent leaves the canvas when it turns idle", async () => {
    await boot();
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"], { at: Date.now() - IDLE_AFTER_MS + 250 });
    expect(canvasGroups()).toHaveLength(1);
    await wait(250 + FADE_MS + 120);
    expect(document.querySelectorAll("#agent-layer .agent-presence")).toHaveLength(0);
    call({ id: "b2", name: "pm" }, "get_node", "read", "a", ["a.btn-a"], { at: Date.now() - IDLE_AFTER_MS - 5 }); // already idle: never drawn
    expect(canvasGroups()).toHaveLength(0);
  });

  it("the avatars belong to the view that shows: none over the Design System, back with the Screens view", async () => {
    await boot();
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"]);
    $('.view-tab[data-view="design-system"]').click();
    await wait(FADE_MS + 60);
    expect(document.querySelectorAll("#agent-layer .agent-presence")).toHaveLength(0);
    $('.view-tab[data-view="screens"]').click();
    await flush();
    expect(canvasGroups()).toHaveLength(1);
  });

  it("a write's node that the re-render has not brought yet: the agent waits on the frame's edge, then moves to the node", async () => {
    await boot();
    call({ id: "b1", name: "ux" }, "patch_html", "write", "a", ["a.new-node"]);
    expect(labels(canvasGroups())).toEqual(["ux is writing the whole screen of a"]);
    $("#screen-frame").contentDocument.body.innerHTML = '<div id="root"><p id="new-node">N</p></div>';
    $("#screen-frame").dispatchEvent(new Event("load"));
    await flush();
    expect(labels(canvasGroups())).toEqual(["ux is writing new-node on a"]);
  });

  it("an agent that is placed and moves to a node the re-render has not brought yet stays put, and glides when it lands: one element, never gone", async () => {
    await boot();
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"]);
    const element = canvasGroups()[0];
    call({ id: "b1", name: "ux" }, "patch_html", "write", "a", ["a.new-node"]);
    expect(document.querySelectorAll("#agent-layer .agent-presence")).toHaveLength(1);
    expect(canvasGroups()[0]).toBe(element);
    expect(element.dataset.fade).toBeUndefined();
    expect(element.getAttribute("aria-label")).toBe("ux is writing btn-a on a"); // still at its old node
    $("#screen-frame").contentDocument.body.innerHTML = '<div id="root"><p id="btn-a">A</p><p id="new-node">N</p></div>';
    $("#screen-frame").dispatchEvent(new Event("load"));
    // Not flush(): its 30 timer rounds take longer than the glide (370 ms) where a timer needs 15 ms, as on Windows.
    await vi.waitFor(() => expect(element.getAttribute("aria-label")).toBe("ux is writing new-node on a"), { interval: 1 });
    expect(element.dataset.glide).toBe("on");
    expect(canvasGroups()).toEqual([element]);
    expect(element.dataset.fade).toBeUndefined();
  });

  it("two agents on one node show as one stack of two, not as a third avatar", async () => {
    await boot();
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"]);
    call({ id: "b3", name: "builder" }, "get_node", "read", "a", ["a.btn-a"]);
    expect(canvasGroups()).toHaveLength(1);
    expect(canvasGroups()[0].getAttribute("aria-label")).toBe("2 agents on btn-a on a: builder reading and ux reading");
  });
});

describe("avatars on the Board", () => {
  it("hang at the node inside the tile, or on the tile's top edge for a call without a node", async () => {
    await boot();
    await openBoard();
    call({ id: "b1", name: "ux" }, "patch_html", "write", "b", ["b.btn-a"]);
    call({ id: "b2", name: "builder" }, "get_screen", "read", "a");
    expect(labels(boardGroups())).toEqual(["ux is writing btn-a on b", "builder is reading the whole of a"]);
    expect(canvasGroups()).toHaveLength(0);
  });

  it("two agents on one tile stack; an agent moving to another tile moves its avatar", async () => {
    await boot();
    await openBoard();
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"]);
    call({ id: "b2", name: "builder" }, "get_node", "read", "a", ["a.btn-a"]);
    expect(labels(boardGroups())).toEqual(["2 agents on btn-a on a: builder reading and ux reading"]);
    call({ id: "b1", name: "ux" }, "get_node", "read", "b", ["b.btn-b"]);
    await wait(30);
    expect(labels(boardGroups()).sort()).toEqual(["builder is reading btn-a on a", "ux is reading btn-b on b"]);
  });

  it("the node highlight of each agent shows inside its tile, and comes back when the tile reloads", async () => {
    await boot();
    await openBoard();
    call({ id: "b1", name: "ux" }, "patch_html", "write", "a", ["a.btn-a"]);
    call({ id: "b2", name: "builder" }, "get_node", "read", "b", ["b.btn-b"]);
    const doc = (name) => $(`.board-tile[data-screen="${name}"] iframe`).contentDocument;
    expect(doc("a").getElementById("btn-a").getAttribute("style")).toContain("dashed #7c3aed");
    expect(doc("b").getElementById("btn-b").getAttribute("style")).toContain("solid #0d9488");
    const iframe = $('.board-tile[data-screen="a"] iframe');
    iframe.contentDocument.body.innerHTML = '<div id="root"><p id="btn-a">A</p></div>'; // a reload brings a fresh document
    iframe.dispatchEvent(new Event("load"));
    await wait(120);
    expect(doc("a").getElementById("btn-a").getAttribute("style")).toContain("dashed #7c3aed");
  });

  it("an agent that moves to a tile node the tile has not rendered yet stays where it was and glides when it lands", async () => {
    await boot();
    await openBoard();
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"]);
    const element = boardGroups()[0];
    call({ id: "b1", name: "ux" }, "patch_html", "write", "a", ["a.new-node"]);
    expect(boardGroups()).toEqual([element]);
    expect(element.dataset.fade).toBeUndefined();
    const iframe = $('.board-tile[data-screen="a"] iframe');
    iframe.contentDocument.body.innerHTML = '<div id="root"><p id="btn-a">A</p><p id="new-node">N</p></div>';
    iframe.dispatchEvent(new Event("load"));
    await wait(120);
    expect(boardGroups()).toEqual([element]);
    expect(element.getAttribute("aria-label")).toBe("ux is writing new-node on a");
    expect(element.dataset.glide).toBe("on");
  });

  it("two agents' highlights on one Board node share it: when the older expires the outline stays for the newer, and none is left after the last", async () => {
    await boot();
    await openBoard();
    const node = () => $('.board-tile[data-screen="a"] iframe').contentDocument.getElementById("btn-a");
    expect(node().getAttribute("style")).toBeNull();
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"]);
    await wait(500);
    call({ id: "b2", name: "builder" }, "get_node", "read", "a", ["a.btn-a"]);
    await wait(900); // the first read's 1.2 s are over, the second's are not
    expect(node().getAttribute("style")).toContain("solid #0d9488");
    await wait(600); // both are over
    expect(node().getAttribute("style")).toBeNull();
  });

  it("leaving the Board takes the avatars off with it", async () => {
    await boot();
    await openBoard();
    call({ id: "b1", name: "ux" }, "get_node", "read", "a", ["a.btn-a"]);
    expect(boardGroups()).toHaveLength(1);
    $('.view-tab[data-view="screens"]').click();
    await wait(FADE_MS + 60);
    expect(document.querySelectorAll("#board-agent-layer .agent-presence")).toHaveLength(0);
  });
});
