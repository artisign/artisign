// @vitest-environment jsdom
//
// CHR-1364 through app.js: a pick in the Board's side pane selects the tile on the Board and brings it into view; on the Screens view nothing of the kind happens.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const SCREENS = [
  { name: "checkout", tags: [], notes: "" },
  { name: "checkout-error", tags: [], notes: "", variant_of: "checkout", variant_kind: "state" },
  { name: "checkout-error-retry", tags: [], notes: "", variant_of: "checkout-error", variant_kind: "step" },
  { name: "cart", tags: [], notes: "" },
  { name: "cart-empty", tags: [], notes: "", variant_of: "cart", variant_kind: "state" },
  { name: "home", tags: [], notes: "" },
];
const memoryStorage = new Map();
const storageStub = {
  getItem: (k) => memoryStorage.get(k) ?? null,
  setItem: (k, v) => void memoryStorage.set(k, String(v)),
  removeItem: (k) => void memoryStorage.delete(k),
  get length() { return memoryStorage.size; },
  key: (i) => [...memoryStorage.keys()][i] ?? null,
  clear: () => memoryStorage.clear(),
};

let boardState;
let writes;
let sources;
let scrolled;
let panned;

function stubDaemon() {
  boardState = { filter: null, pinned: [], expanded: [] };
  writes = [];
  sources = [];
  scrolled = [];
  panned = [];
  Element.prototype.scrollTo = function (opts) { panned.push(opts); };
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get() { return this.id === "board-surface" ? 500 : 0; } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() { return this.id === "board-surface" ? 500 : 0; } });
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  vi.stubGlobal("EventSource", class { constructor() { sources.push(this); } close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = function (opts) { scrolled.push([this.dataset.screen, opts]); };
  vi.stubGlobal("fetch", async (url, init) => {
    const [path] = String(url).split("?");
    const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => "" });
    if (path === "/api/tools/set_board_state") {
      writes.push(JSON.parse(init.body));
      return json({});
    }
    if (path === "/api/comments") return json({ comments: [], threads: [] });
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "p" }], recent: [] });
    if (path === "/api/screens") return json({ screens: SCREENS });
    if (path === "/api/board-state") return json(boardState);
    if (path === "/api/mockups") return json({ mockups: [{ name: "ideas", title: "Ideas", tags: [], variants: [{ id: "a", title: "A" }, { id: "b", title: "B" }] }] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => `<div id="root"></div>` };
    return json({});
  });
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);

async function boot(expanded = []) {
  boardState.expanded = expanded;
  localStorage.setItem("artisign.last-screen:/p", "home");
  await import("./app.js");
  await flush();
}

beforeEach(() => {
  memoryStorage.clear();
  vi.resetModules();
  document.body.innerHTML = bodyHtml;
  stubDaemon();
});
afterEach(() => vi.unstubAllGlobals());


describe("Board focus from the side pane (CHR-1364)", () => {
  const pick = (name) => $(`#screen-list .screen-item-row[data-screen="${name}"] .screen-item`).click();
  const selectedTiles = () => [...document.querySelectorAll("#board-tiles .board-tile.selected")].map((t) => t.dataset.screen);

  it("a pick on the Board selects the tile and pans to it", async () => {
    await boot();
    $('.view-tab[data-view="board"]').click();
    await flush();
    panned.length = 0;
    pick("cart");
    await flush();
    expect(selectedTiles()).toEqual(["cart"]);
    expect(panned.length).toBeGreaterThan(0);
  });

  it("a pick on the Screens view does not touch the Board", async () => {
    await boot();
    $('.view-tab[data-view="board"]').click();
    await flush();
    $('.view-tab[data-view="screens"]').click();
    await flush();
    pick("cart");
    await flush();
    expect(selectedTiles()).toEqual([]);
  });
});
