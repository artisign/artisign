// @vitest-environment jsdom
//
// CHR-1328 — comments on the cards of the Use Cases views, end to end through app.js against a fake daemon: the Comment and Comments tools apply
// there, one request (GET /api/comments?scope=usecases) feeds the view on screen, a pin sits on its card, a row of the pane names the card and
// brings it into view, and a new thread posts `{ item, node_id, text }`. Neutral fixtures.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { personas, dimensions } from "./usecases.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));

const memoryStorage = new Map();
const storageStub = {
  getItem: (k) => memoryStorage.get(k) ?? null,
  setItem: (k, v) => void memoryStorage.set(k, String(v)),
  removeItem: (k) => void memoryStorage.delete(k),
  get length() {
    return memoryStorage.size;
  },
  key: (i) => [...memoryStorage.keys()][i] ?? null,
  clear: () => memoryStorage.clear(),
};

let sources;
let calls;
let posts;
let threadData;
let screenThreads;
const TS = "2026-12-01T10:00:00.000Z";

function stubDaemon() {
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  sources = [];
  calls = [];
  posts = [];
  vi.stubGlobal("EventSource", class { constructor() { sources.push(this); } close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ path, query: String(url).split("?")[1] ?? "", body, method: init?.method ?? "GET" });
    const json = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => "" });
    if (path === "/api/comments" && init?.method === "POST") {
      posts.push(body);
      return json({});
    }
    if (path === "/api/comments") return json(String(url).includes("scope=usecases") ? threadData : screenThreads);
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "demo" }], recent: [] });
    if (path === "/api/screens") return json({ screens: [{ name: "editor", tags: [], notes: "" }] });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/mockups") return json({ mockups: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => `<main id="m"></main>` };
    if (path === "/api/tools/list_use_cases") {
      const response = { total: 0, use_cases: [], counts: { use_cases: 0, personas: personas.length, dimensions: dimensions.length, data_objects: 0 }, facets: { status: {}, group: {}, tag: {}, persona: {} } };
      if (body?.include?.includes("personas")) response.personas = personas;
      if (body?.include?.includes("dimensions")) response.dimensions = dimensions;
      if (body?.include?.includes("data_objects")) response.data_objects = [];
      return json(response);
    }
    if (path === "/api/world") return json({ entities: [], relationship_types: [], constellations: [] });
    return json({});
  });
}

// jsdom has no HTMLDialogElement.show()/close(); the comment popover is a non-modal <dialog>.
HTMLDialogElement.prototype.show ??= function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); };

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const useCaseReads = () => calls.filter((c) => c.path === "/api/comments" && c.method === "GET" && c.query.includes("scope=usecases"));

const ana = personas[0];
const thread = (id, anchor, extra = {}) => ({ id, item: anchor.split("/")[0], node_id: anchor, author: "human", status: "open", detached: false, reply_count: 0, ...extra });
const message = (id, anchor, text, extra = {}) => ({ id, item: anchor.split("/")[0], node_id: anchor, text, author: "human", parent_id: null, resolved: false, ts: TS, ...extra });

async function openPersonas() {
  await import("./app.js");
  await flush();
  $('[data-view="usecases"]').click();
  await flush();
  $("#uc-view-tab-personas").click();
  await flush();
}

beforeEach(() => {
  memoryStorage.clear();
  vi.resetModules();
  history.replaceState(null, "", location.pathname);
  document.body.innerHTML = bodyHtml;
  threadData = {
    comments: [message("c1", `persona:${ana.id}`, "Too generic"), message("c2", "persona:retired", "Persona was deleted.")],
    threads: [thread("c1", `persona:${ana.id}`), thread("c2", "persona:retired", { detached: true })],
  };
  screenThreads = { comments: [], threads: [] };
  stubDaemon();
});
// app.js registers document-level listeners on import; drop them between tests so a previous boot's handlers do not also react.
let documentListeners = [];
const nativeAddEventListener = document.addEventListener.bind(document);
beforeEach(() => {
  documentListeners = [];
  document.addEventListener = (type, fn, opts) => {
    documentListeners.push([type, fn, opts]);
    nativeAddEventListener(type, fn, opts);
  };
});
afterEach(() => {
  for (const [type, fn, opts] of documentListeners) document.removeEventListener(type, fn, opts);
  document.addEventListener = nativeAddEventListener;
  vi.unstubAllGlobals();
});

describe("comments on the cards of the Use Cases views", () => {
  it("the Comment and Comments tools apply there; Inspect, Notes and Flow do not", async () => {
    await openPersonas();
    expect($("#comment-mode-toggle").getAttribute("aria-disabled")).not.toBe("true");
    expect($("#comments-tool-toggle").getAttribute("aria-disabled")).not.toBe("true");
    for (const id of ["inspect-mode-toggle", "notes-tool-toggle", "flow-mode-toggle"]) expect($(`#${id}`).getAttribute("aria-disabled")).toBe("true");
  });

  it("reads every use-case thread in one request, pins the card of the view on screen and counts what is open there", async () => {
    await openPersonas();
    expect(useCaseReads().length).toBeGreaterThan(0);
    const pin = $("#usecases-comment-layer .comment-pin[data-thread='c1']");
    expect(pin.getAttribute("aria-label")).toBe(`Comment 1 on Persona · ${ana.name}`);
    expect($("#comment-count-badge").textContent).toBe("2");
  });

  it("a card pin and its open popover take an agent's palette slot when the agent connects after its comment arrived (CHR-1359)", async () => {
    threadData.comments[0] = message("c1", `persona:${ana.id}`, "Too generic", { author: "agent", agent: "late-agent" });
    threadData.threads[0] = thread("c1", `persona:${ana.id}`, { author: "agent", agent: "late-agent" });
    await openPersonas();
    const pin = () => $("#usecases-comment-layer .comment-pin[data-thread='c1']");
    pin().click();
    await flush();
    const popover = $("#usecases-comment-layer .comment-popover");
    expect([pin().dataset.last, pin().dataset.lastSlot ?? null, popover.dataset.lastSlot ?? null]).toEqual(["agent", null, null]);
    sources.at(-1).onmessage({ data: JSON.stringify({ type: "activity", tool: "get_project", kind: "read", target: null, nodes: [], ok: true, at: Date.now(), agent: { name: "late-agent" } }) });
    await flush();
    expect([pin().dataset.lastSlot, popover.dataset.lastSlot]).toEqual(["1", "1"]);
  });

  it("the pane names each card; the detached thread shows its raw anchor and the foot line speaks of cards", async () => {
    await openPersonas();
    $("#comments-tool-toggle").click();
    await flush();
    const rows = $$("#comments-list .comment-row");
    expect(rows.map((r) => r.querySelector(".comment-row-node").textContent)).toEqual(["persona:retired", `Persona · ${ana.name}`]);
    expect($("#comments-foot").textContent).toBe("Detached threads lost their card. Open one to move it or resolve it.");
    rows[1].click();
    await flush();
    expect($("#usecases-comment-layer .comment-popover-node").textContent).toBe(`Persona · ${ana.name}`);
  });

  it("a new thread on a card posts the item and the anchor", async () => {
    await openPersonas();
    $("#comment-mode-toggle").click();
    await flush();
    expect($("#usecases-view").hasAttribute("data-comment-mode")).toBe(true);
    $(".uc-persona-card .uc-persona-open").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const input = $("#usecases-comment-layer .comment-popover-input");
    input.value = "Which role is this?";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    $("#usecases-comment-layer .comment-popover-composer").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await flush();
    expect(posts).toEqual([{ item: `persona:${ana.id}`, node_id: `persona:${ana.id}`, text: "Which role is this?" }]);
  });

  it("the badge keeps the cards' count when the open screen's threads reload (an SSE comments event)", async () => {
    await openPersonas();
    expect($("#comment-count-badge").textContent).toBe("2");
    screenThreads = { comments: [message("s1", "editor.btn", "Bigger"), message("s2", "editor.cta", "Colour")], threads: [thread("s1", "editor.btn", { item: undefined }), thread("s2", "editor.cta", { item: undefined }), thread("s3", "editor.x", { item: undefined })] };
    sources.at(-1).onmessage({ data: JSON.stringify({ type: "change", kind: "comments", name: "comments" }) });
    await flush();
    expect($("#comment-count-badge").textContent).toBe("2");
    expect($("#comments-tool-toggle").getAttribute("aria-label")).toBe("Comments, 2 open");
    $('[data-view="screens"]').click();
    await flush();
    expect($("#comment-count-badge").textContent).toBe("3"); // back in Screens the screen's count shows again
  });

  it("refetches on the comments and usecases change events", async () => {
    await openPersonas();
    const before = useCaseReads().length;
    sources.at(-1).onmessage({ data: JSON.stringify({ type: "change", kind: "comments", name: "comments" }) });
    await flush();
    sources.at(-1).onmessage({ data: JSON.stringify({ type: "change", kind: "usecases", name: "personas" }) });
    await flush();
    expect(useCaseReads().length).toBe(before + 2);
  });
});
