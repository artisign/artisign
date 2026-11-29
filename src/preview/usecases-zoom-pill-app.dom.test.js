// @vitest-environment jsdom
//
// The zoom pill on the Use Cases tab inside the whole app (CHR-1307): it is there for the flow of an open case only, and gone over a pool, the unfolded list and other views.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { rawUseCase, personas, dimensions, objects, baseBundle } from "./usecases.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const memory = new Map();
const storageStub = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, String(v)), removeItem: (k) => void memory.delete(k), get length() { return memory.size; }, key: (i) => [...memory.keys()][i] ?? null, clear: () => memory.clear() };

let cases;

function stubDaemon() {
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  vi.stubGlobal("EventSource", class { close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const body = init?.body ? JSON.parse(init.body) : null;
    const json = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => "" });
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "demo" }], recent: [] });
    if (path === "/api/screens") return json({ screens: [{ name: "editor", tags: [], notes: "" }] });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/mockups") return json({ mockups: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") return json({ comments: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => "<main></main>" };
    if (path === "/api/tools/list_use_cases") {
      if (body?.screen) return json({ total: 0, use_cases: [] });
      const items = cases.map((u) => ({ id: u.id, title: u.title, group: u.group, status: u.status, steps: u.steps.length, variants: 2 }));
      return json({ total: items.length, use_cases: items, counts: { use_cases: items.length, personas: personas.length, dimensions: dimensions.length, data_objects: objects.length }, personas, dimensions, data_objects: objects });
    }
    if (path === "/api/tools/get_use_case") return json(baseBundle);
    if (path === "/api/use-case") return json({ use_case: rawUseCase });
    if (path === "/api/tools/suggest_use_case_variants") return json({ coverage: [{ dimension: "size", covered: ["small", "large"], uncovered: ["medium"] }, { dimension: "actor", covered: ["human", "agent"], uncovered: [] }] });
    if (path === "/api/world") return json({ entities: [], relationship_types: [], constellations: [] });
    return json({});
  });
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const tool = () => $("#coverage-tool-toggle");
const openTab = async () => {
  $('[data-view="usecases"]').click();
  await flush();
};
const escape = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

beforeEach(() => {
  memory.clear();
  vi.resetModules();
  document.body.innerHTML = bodyHtml;
  cases = [{ ...rawUseCase, id: "map-step", variants: undefined }];
  stubDaemon();
});
afterEach(() => vi.unstubAllGlobals());

const pill = () => $("#canvas-controls");
const press = (init) => document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));

describe("the zoom pill on Use Cases", () => {
  it("shows over the flow of an open case, with the storyboard hint", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".sb-flow")).not.toBeNull();
    expect(pill().hidden).toBe(false);
    expect($("#zoom-hint").hidden).toBe(false);
  });

  it("is gone over a pool, and its keys do nothing there: case -> pool", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $("#personas-tool-toggle").click();
    await flush();
    expect($(".sb-flow")).toBeNull();
    expect(pill().hidden).toBe(true);
    for (const section of ["objects", "world"]) {
      $(`#${section}-tool-toggle`).click();
      await flush();
      expect(pill().hidden).toBe(true);
    }
    press({ code: "Digit1", key: "!", shiftKey: true });
    press({ key: "+" });
    await flush();
    expect(pill().hidden).toBe(true);
  });

  it("comes back with the case: case -> pool -> case", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $("#personas-tool-toggle").click();
    await flush();
    expect(pill().hidden).toBe(true);
    $("#personas-tool-toggle").click(); // pressing the pressed tool returns to the case
    await flush();
    expect($(".sb-flow")).not.toBeNull();
    expect(pill().hidden).toBe(false);
  });

  it("is gone on the other views", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $('[data-view="board"]').click();
    await flush();
    expect($("#zoom-hint").hidden).toBe(true);
  });
});
