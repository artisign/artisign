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
const openTab = async () => {
  $('[data-view="usecases"]').click();
  await flush();
};

beforeEach(() => {
  memory.clear();
  vi.resetModules();
  history.replaceState(null, "", location.pathname); // the Use Cases route of an earlier test must not open the tab (CHR-1327)
  document.body.innerHTML = bodyHtml;
  cases = [{ ...rawUseCase, id: "map-step", variants: undefined }];
  stubDaemon();
});
afterEach(() => vi.unstubAllGlobals());

const pill = () => $("#canvas-controls");
const press = (init) => document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));

describe("the zoom pill on Use Cases", () => {
  it("shows over the flow of an open case, without a hint line (CHR-1319)", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".sb-flow")).not.toBeNull();
    expect(pill().hidden).toBe(false);
    expect($("#zoom-hint").hidden).toBe(true);
  });

  it("shows over a pool too (CHR-1326): the pools lie on the same canvas, zoomed by the same pill and keys", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $("#uc-view-tab-personas").click();
    await flush();
    expect($(".sb-flow")).toBeNull();
    expect($(".uc-pool-page")).not.toBeNull();
    expect(pill().hidden).toBe(false);
    expect($("#zoom-label").textContent.trim()).toBe("100%");
    press({ key: "+" });
    await flush();
    expect($("#zoom-label").textContent.trim()).not.toBe("100%");
    expect($(".uc-pool-page").style.transform).toContain("scale(");
  });

  it("each pool keeps its own zoom for the session: switching tabs returns to where it was left", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $("#uc-view-tab-personas").click();
    await flush();
    press({ key: "+" });
    await flush();
    const zoomed = $("#zoom-label").textContent.trim();
    expect(zoomed).not.toBe("100%");
    $("#uc-view-tab-world").click();
    await flush();
    expect($("#zoom-label").textContent.trim()).toBe("100%"); // World has its own
    $("#uc-view-tab-personas").click();
    await flush();
    expect($("#zoom-label").textContent.trim()).toBe(zoomed);
    expect($(".uc-pool-page").style.transform).toContain("scale(");
  });

  it("a card reached by the keyboard comes into view: nothing scrolls any more, the block pans (CHR-1326)", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $("#uc-view-tab-personas").click();
    await flush();
    const page = $(".uc-pool-page");
    const view = $("#usecases-view");
    view.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900, x: 0, y: 0 });
    for (const [prop, value] of Object.entries({ offsetWidth: 808, offsetHeight: 2000, offsetLeft: 352, offsetTop: 122 })) Object.defineProperty(page, prop, { configurable: true, get: () => value });
    const card = $(".uc-pool-card");
    card.getBoundingClientRect = () => ({ left: 400, right: 600, top: 900, bottom: 1000, width: 200, height: 100, x: 400, y: 900 });
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (selector) {
      return selector === ":focus-visible" ? true : matches.call(this, selector);
    });
    card.querySelector("button").dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    expect(page.style.transform).toBe("translate(0px, -174px)"); // the card's bottom lands on the free area's bottom line
    vi.restoreAllMocks();
  });

  it("Fit is a mode of the pool: the pill reads Fit while it is on, and a zoom by hand turns it off", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $("#uc-view-tab-personas").click();
    await flush();
    $("#zoom-fit").click();
    await flush();
    expect($("#zoom-fit").getAttribute("aria-pressed")).toBe("true");
    press({ key: "+" });
    await flush();
    expect($("#zoom-fit").getAttribute("aria-pressed")).toBe("false");
  });

  it("comes back with the case: case -> pool -> case", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $("#uc-view-tab-personas").click();
    await flush();
    expect(pill().hidden).toBe(false);
    $("#uc-view-tab-cases").click(); // the Use cases tab returns to the case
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
