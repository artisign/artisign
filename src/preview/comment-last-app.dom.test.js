// @vitest-environment jsdom
//
// CHR-1359 end to end through app.js: pin, popover and Comments row follow the thread's LAST author, live when a reply arrives (SSE), on the screen canvas and on the Board. The colour itself is CSS (comment-last-css.test.js); here the markers it keys on are checked.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const SCREENS = [{ name: "one", tags: [], notes: "" }];
const TS = "2026-12-04T10:00:00.000Z";

const memoryStorage = new Map();
const storageStub = {
  getItem: (k) => memoryStorage.get(k) ?? null,
  setItem: (k, v) => void memoryStorage.set(k, String(v)),
  removeItem: (k) => void memoryStorage.delete(k),
  get length() { return memoryStorage.size; },
  key: (i) => [...memoryStorage.keys()][i] ?? null,
  clear: () => memoryStorage.clear(),
};

let data;
let sources;

function stubDaemon() {
  data = { comments: [], threads: [] };
  sources = [];
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  vi.stubGlobal("EventSource", class { constructor() { sources.push(this); } close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", async (url) => {
    const path = String(url).split("?")[0];
    const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => "" });
    if (path === "/api/comments") return json({ comments: data.comments, threads: data.threads });
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "p" }], recent: [] });
    if (path === "/api/screens") return json({ screens: SCREENS });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/mockups") return json({ mockups: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => '<div id="root"><p id="btn-a">A</p><p id="btn-b">B</p></div>' };
    return json({});
  });
}

HTMLDialogElement.prototype.show ??= function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); };

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);
const emit = (event) => sources.at(-1).onmessage({ data: JSON.stringify(event) });
let tick = 0;
const activity = (name) => emit({ type: "activity", tool: "get_screen", kind: "read", target: { kind: "screen", name: "one" }, nodes: [], ok: true, at: Date.now() + tick++, agent: { name } });
const msg = (id, parent_id, author, agent, node = "btn-a") => ({ id, screen: "one", node_id: `one.${node}`, text: `text ${id}`, author, ...(agent ? { agent } : {}), parent_id, resolved: false, ts: TS });
const thread = (root, replies, over = {}) => ({ id: root.id, node_id: root.node_id, author: root.author, ...(root.agent ? { agent: root.agent } : {}), status: "open", detached: false, reply_count: replies, ...over });

function seed() {
  data = {
    comments: [msg("t1", null, "human"), msg("t1a", "t1", "agent", "ux-agent"), msg("t1b", "t1", "agent", "review-agent"), msg("t2", null, "human", undefined, "btn-b"), msg("t3", null, "agent", "stranger", "btn-b")],
    threads: [thread(msg("t1", null, "human"), 2), thread(msg("t2", null, "human", undefined, "btn-b"), 0), thread(msg("t3", null, "agent", "stranger", "btn-b"), 0)],
  };
}
/** A reply arrives: the daemon has it, the SSE "comments" event follows. */
async function reply(threadId, author, agent) {
  const id = `new-${threadId}-${data.comments.length}`;
  data.comments.push({ ...msg(id, threadId, author, agent), ts: TS });
  const t = data.threads.find((x) => x.id === threadId);
  t.reply_count += 1;
  emit({ type: "change", kind: "comments", name: "comments" });
  await flush();
}

async function boot() {
  localStorage.setItem("artisign.last-screen:/p", "one");
  await import("./app.js");
  await flush();
  const frame = $("#screen-frame");
  frame.contentDocument.body.innerHTML = '<div id="root"><p id="btn-a">A</p><p id="btn-b">B</p></div>';
  frame.dispatchEvent(new Event("load"));
  await flush();
  // Two agents connect: they take slots 1 and 2 of the palette, in this order.
  activity("ux-agent");
  activity("review-agent");
  await flush();
}

beforeEach(() => {
  memoryStorage.clear();
  vi.resetModules();
  document.body.innerHTML = bodyHtml;
  stubDaemon();
});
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

const pin = (id) => document.querySelector(`#comment-layer .comment-pin[data-thread="${id}"]`);
const marks = (el) => [el.dataset.kind, el.dataset.last, el.dataset.lastSlot ?? null];

describe("comment colour by last author (CHR-1359)", () => {
  it("a pin takes the kind and the palette slot of the newest message's author, whoever opened the thread", async () => {
    seed();
    await boot();
    expect(marks(pin("t1"))).toEqual(["agent", "agent", "2"]); // human opened, ux-agent then review-agent replied
    expect(marks(pin("t2"))).toEqual(["human", "human", null]);
    expect(marks(pin("t3"))).toEqual(["agent", "agent", null]); // an agent without a slot this session: the generic agent edge
    expect(pin("t1").getAttribute("aria-label")).toBe("Comment 1 on btn-a, last reply by review-agent");
    expect(pin("t2").getAttribute("aria-label")).toBe("Comment 2 on btn-b");
  });

  it("two agents under one user keep their own colours", async () => {
    seed();
    await boot();
    await reply("t2", "agent", "ux-agent");
    const first = marks(pin("t2"));
    await reply("t2", "agent", "review-agent");
    expect(first).toEqual(["agent", "agent", "1"]);
    expect(marks(pin("t2"))).toEqual(["agent", "agent", "2"]);
  });

  it("changes live when a reply arrives, from a human or an agent, and flips back", async () => {
    seed();
    await boot();
    await reply("t1", "human");
    expect(marks(pin("t1"))).toEqual(["human", "human", null]);
    expect(pin("t1").getAttribute("aria-label")).toBe("Comment 1 on btn-a, last reply by you");
    await reply("t1", "agent", "ux-agent");
    expect(marks(pin("t1"))).toEqual(["agent", "agent", "1"]);
  });

  it("an agent that connects after its comment arrived gets its colour then", async () => {
    seed();
    await boot();
    expect(marks(pin("t3"))[2]).toBeNull();
    activity("stranger");
    await flush();
    expect(marks(pin("t3"))).toEqual(["agent", "agent", "3"]);
  });

  it("an open popover takes an agent's slot when the agent connects after its comment arrived", async () => {
    seed();
    await boot();
    pin("t3").click();
    expect(marks($(".comment-popover"))).toEqual(["agent", "agent", null]);
    activity("stranger");
    await flush();
    expect(marks($(".comment-popover"))).toEqual(["agent", "agent", "3"]);
  });

  it("the popover and the open popover follow a new reply; a resolved thread keeps its state and takes the rule too", async () => {
    seed();
    data.comments.push(msg("t4", null, "human", undefined, "btn-b"), msg("t4a", "t4", "agent", "review-agent", "btn-b"));
    data.threads.push(thread(msg("t4", null, "human", undefined, "btn-b"), 1, { status: "resolved" }));
    await boot();
    pin("t1").click();
    const popover = $(".comment-popover");
    expect([popover.dataset.state, ...marks(popover)]).toEqual(["open", "agent", "agent", "2"]);
    await reply("t1", "human");
    expect([popover.dataset.state, ...marks(popover)]).toEqual(["open", "human", "human", null]);
    // Resolved threads show with Show resolved on the Resolved tab.
    $("#comments-tool-toggle").click();
    $("#comments-tab-resolved").click();
    const row = document.querySelector("#comments-list .comment-row");
    expect([row.dataset.state, ...marks(row)]).toEqual(["resolved", "agent", "agent", "2"]);
  });

  it("Comments rows (Open tab) follow the last author", async () => {
    seed();
    await boot();
    $("#comments-tool-toggle").click();
    const rows = () => [...document.querySelectorAll("#comments-list .comment-row")].map((r) => [r.dataset.thread, ...marks(r)]);
    expect(rows()).toEqual([["t1", "agent", "agent", "2"], ["t2", "human", "human", null], ["t3", "agent", "agent", null]]);
    await reply("t2", "agent", "ux-agent");
    expect(rows()[1]).toEqual(["t2", "agent", "agent", "1"]);
  });
});
