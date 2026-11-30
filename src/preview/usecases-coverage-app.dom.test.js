// @vitest-environment jsdom
//
// The Coverage tool and panel inside the whole app (CHR-1311): the tool's states (Use Cases with and without an open case, the other views), the panel in the
// right column (toggle, close button, Escape, focus back to the tool, the Agent bar folding), and the matrix of the open case.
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
  history.replaceState(null, "", location.pathname); // the Use Cases route of an earlier test must not open the tab (CHR-1327)
  document.body.innerHTML = bodyHtml;
  cases = [{ ...rawUseCase, id: "map-step", variants: undefined }];
  stubDaemon();
});
afterEach(() => vi.unstubAllGlobals());

describe("the Coverage tool's states", () => {
  it("is a toggle button with the grid_on icon, at the bottom, after Show resolved and the section separator", async () => {
    await import("./app.js");
    await flush();
    const tools = $$("#tool-bar-tools > *").map((el) => el.id);
    expect(tool().getAttribute("aria-pressed")).toBe("false");
    expect(tool().querySelector(".icon").textContent).toBe("grid_on");
    expect(tool().textContent.trim()).toBe("grid_on"); // icon only
    expect(tools.indexOf("coverage-tool-toggle")).toBeGreaterThan(tools.indexOf("resolved-toggle"));
    expect(tools.indexOf("tool-section-sep")).toBe(tools.indexOf("coverage-tool-toggle") - 1); // CHR-1327: the section's tools come after a separator
    expect(tools.at(-1)).toBe("coverage-tool-toggle");
  });

  it("is greyed out on Screens and on the Board: only on Use Cases", async () => {
    await import("./app.js");
    await flush();
    for (const view of ["screens", "board"]) {
      $(`[data-view="${view}"]`).click();
      await flush();
      expect(tool().getAttribute("aria-disabled")).toBe("true");
      expect(tool().getAttribute("aria-label")).toBe("Coverage, only on Use Cases");
      expect(tool().dataset.toolReason).toBe("Coverage, only on Use Cases");
    }
  });

  it("is live on the storyboard of an open case", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".sb")).not.toBeNull();
    expect(tool().hasAttribute("aria-disabled")).toBe(false);
    expect(tool().getAttribute("aria-label")).toBe("Coverage");
  });

  it("is greyed out on the unfolded list and on a pool: open a use case first", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $("#uc-list-button").click();
    await flush();
    expect(tool().getAttribute("aria-disabled")).toBe("true");
    expect(tool().getAttribute("aria-label")).toBe("Coverage, open a use case first");
    $("#uc-list-card-fold").click();
    await flush();
    expect(tool().hasAttribute("aria-disabled")).toBe(false);
    $("#uc-view-tab-personas").click();
    await flush();
    expect(tool().getAttribute("aria-disabled")).toBe("true");
  });

  it("is greyed out in a project without use cases", async () => {
    cases = [];
    await import("./app.js");
    await flush();
    await openTab();
    expect(tool().getAttribute("aria-disabled")).toBe("true");
    expect(tool().getAttribute("aria-label")).toBe("Coverage, open a use case first");
  });
});

describe("the Coverage panel", () => {
  it("opens in the right column with the matrix of the open case, and folds the Agent bar to its head", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    tool().click();
    await flush();
    expect(tool().getAttribute("aria-pressed")).toBe("true");
    expect($("#tool-panel").hidden).toBe(false);
    expect($("#tool-panel").dataset.panel).toBe("coverage");
    expect($("#tool-panel-title").textContent).toBe("Coverage");
    expect($("#tool-panel-context").textContent).toBe("map-step");
    expect($("#tool-panel").getAttribute("aria-labelledby")).toBe("tool-panel-title");
    expect($("#coverage-panel").hidden).toBe(false);
    expect($("#coverage-panel table.cov-table")).not.toBeNull();
    expect($("#coverage-panel .cov-summary").textContent).toContain("1 of 5 trait values have no variant");
    expect($("#coverage-panel .cov-prompt code").textContent).toBe("Suggest variants for map-step");
    expect($("#agent-bar").dataset.collapsed).toBe("true");
  });

  it("the pressed tool closes it, and the Agent bar comes back as the user had it", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    tool().click();
    await flush();
    tool().click();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
    expect(tool().getAttribute("aria-pressed")).toBe("false");
    expect($("#agent-bar").dataset.collapsed).toBe("false");
  });

  it("the close button and Escape close it, and focus returns to the tool", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    tool().click();
    await flush();
    $("#tool-panel-close").click();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
    expect(document.activeElement).toBe(tool());
    tool().blur();
    tool().click();
    await flush();
    escape();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
    expect(document.activeElement).toBe(tool());
  });

  it("closes when the case goes away: the unfolded list and the other views", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    tool().click();
    await flush();
    $("#uc-list-button").click();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
    $("#uc-list-card-fold").click();
    await flush();
    tool().click();
    await flush();
    $('[data-view="screens"]').click();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
  });

  it("clicking a flow switches the storyboard and keeps the panel open", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    tool().click();
    await flush();
    expect($$("#coverage-panel .cov-flow").map((f) => f.getAttribute("aria-current"))).toEqual(["true", null, null]);
    $$("#coverage-panel .cov-flow")[1].click();
    await flush();
    expect($("#tool-panel").hidden).toBe(false);
  });

  it("a flow picked there is named by the variant pill in the header (CHR-1308)", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    expect($("#sb-variant-trigger").textContent).toContain("Base");
    tool().click();
    await flush();
    $$("#coverage-panel .cov-flow")[1].click();
    await flush();
    expect($("#sb-variant-trigger").textContent).toContain("No human");
    expect($("#sb-variant-trigger").getAttribute("aria-label")).toBe("Variant: No human");
  });

  it("Show coverage in the variant menu opens the panel (CHR-1308)", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    expect($("#tool-panel").hidden).toBe(true);
    $("#sb-variant-trigger").click();
    $("#sb-variant-coverage").click();
    await flush();
    expect($("#tool-panel").hidden).toBe(false);
    expect($("#tool-panel").dataset.panel).toBe("coverage");
    expect($("#coverage-panel table.cov-table")).not.toBeNull();
  });
});
