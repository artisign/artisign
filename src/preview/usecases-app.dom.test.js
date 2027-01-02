// @vitest-environment jsdom
//
// The Use Cases tab inside the whole app (index.html + app.js against a fake daemon): optional by construction.
// A project without usecases/ gets the empty guide, opening the tab only ever reads (list_use_cases / get_use_case /
// GET /api/use-case), every other view is untouched, the list is paged from the server, and SSE `usecases` events
// reload what is shown.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { rawUseCase, personas, dimensions, objects, baseBundle } from "./usecases.test-helper.js";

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
let calls; // every request the page made: { path, tool, body, method }
let store; // the fake use-case store; null = a project without usecases/
let screens;

function summarize(u) {
  return { id: u.id, title: u.title, ...(u.group ? { group: u.group } : {}), status: u.status, steps: u.steps.length, ...(u.variants?.length ? { variants: u.variants.length } : {}) };
}

/** A small stand-in for list_use_cases: group prefix, status, query, limit/cursor, include, counts and facets on the first page. */
function listUseCases(input) {
  if (store?.failCursor && input.cursor !== undefined) return { __fail: true };
  if (store?.failFlatFirst && input.sort === "group" && input.limit === 100 && input.cursor === undefined) return { __fail: true };
  if (store?.failAll) return { __fail: true, status: 422, code: "invalid_state", message: store.failAll };
  if (store?.failInclude && input.include) return { __fail: true, status: 422, code: "invalid_state", message: "invalid usecases/personas.json: not valid JSON" };
  const all = store?.cases ?? [];
  let list = all.filter((u) => (!input.screen || u.steps.some((s) => s.target?.screen === input.screen)) && (!input.group || u.group === input.group || u.group?.startsWith(`${input.group}/`)) && (!input.status || u.status === input.status) && (!input.query || u.title.toLowerCase().includes(input.query.toLowerCase())));
  list = [...list].sort((a, b) => (a.group ?? "\uffff").localeCompare(b.group ?? "\uffff") || a.title.localeCompare(b.title));
  const offset = input.cursor ? Number(input.cursor) : 0;
  const limit = input.limit ?? 50;
  const response = { total: list.length, use_cases: list.slice(offset, offset + limit).map(summarize) };
  if (offset + limit < list.length) response.next_cursor = String(offset + limit);
  if (input.cursor === undefined) {
    const count = (key) => list.reduce((acc, u) => (u[key] === undefined ? acc : { ...acc, [u[key]]: (acc[u[key]] ?? 0) + 1 }), {});
    response.counts = { use_cases: all.length, personas: store?.personas.length ?? 0, dimensions: store?.dimensions.length ?? 0, data_objects: store?.objects.length ?? 0 };
    response.facets = { status: count("status"), group: count("group"), tag: {}, persona: {} };
    if (store?.truncated) response.facets_truncated = store.truncated;
  }
  if (store?.invalid) Object.assign(response, store.invalid);
  if (input.include?.includes("personas")) response.personas = store?.personas ?? [];
  if (input.include?.includes("dimensions")) response.dimensions = store?.dimensions ?? [];
  if (input.include?.includes("data_objects")) response.data_objects = store?.objects ?? [];
  return response;
}

function stubDaemon() {
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  sources = [];
  calls = [];
  vi.stubGlobal("EventSource", class { constructor() { sources.push(this); } close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ path, tool: path.startsWith("/api/tools/") ? path.slice(11) : null, body, method: init?.method ?? "GET" });
    const json = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => "" });
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "demo" }], recent: [] });
    if (path === "/api/screens") return json({ screens });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/mockups") return json({ mockups: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") return json({ comments: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => `<main id="m"><div id="btn-map">x</div></main>` };
    if (path === "/api/tools/list_use_cases") {
      const answer = listUseCases(body ?? {});
      if (answer.__fail) return { ok: false, status: answer.status ?? 500, json: async () => ({ code: answer.code ?? "io_error", message: answer.message ?? "disk on fire" }) };
      return json(answer);
    }
    if (path === "/api/tools/get_use_case") {
      const found = store?.cases.find((u) => u.id === body?.id);
      return json(found ? { ...baseBundle, use_case: { ...baseBundle.use_case, id: found.id, title: found.title, group: found.group } } : baseBundle);
    }
    if (path === "/api/use-case") return json({ use_case: rawUseCase });
    if (path === "/api/world" && store?.worldFail) return { ok: false, status: 422, json: async () => ({ code: "invalid_state", message: "usecases/world.json is not valid JSON" }) };
    if (path === "/api/world") return json(store?.world ?? { entities: [], relationship_types: [], constellations: [] });
    return json({});
  });
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
/** The text of a control without its icon ligature ("add" + "Dimension" reads "Dimension"). */
const labelOf = (el) => {
  const copy = el.cloneNode(true);
  for (const mark of copy.querySelectorAll(".icon")) mark.replaceWith("");
  return copy.textContent.trim();
};
const emit = (event) => sources.at(-1).onmessage({ data: JSON.stringify(event) });
const openTab = async () => {
  $('[data-view="usecases"]').click();
  await flush();
};
/** Shows a section the way a person does (CHR-1327): through its tab of the view switch under the view tabs. */
const goTo = (section) => {
  $(`#uc-view-tab-${section}`).click(); // the selected tab does nothing
};
const useCaseCalls = () => calls.filter((c) => c.tool && /use_case|personas|delete_entity/.test(c.tool) || c.path === "/api/use-case");

const caseOf = (i, group, status = "draft") => ({ ...rawUseCase, id: `uc-${i}`, title: `Case ${i}`, group, status, variants: undefined });

beforeEach(() => {
  memoryStorage.clear();
  vi.resetModules();
  history.replaceState(null, "", location.pathname); // the Use Cases route of an earlier test must not open the tab (CHR-1327)
  document.body.innerHTML = bodyHtml;
  screens = [{ name: "editor", tags: [], notes: "" }];
  store = null;
  stubDaemon();
});
afterEach(() => vi.unstubAllGlobals());

describe("optionality", () => {
  it("adds its tab, the fourth, and fetches nothing use-case related until it is opened", async () => {
    await import("./app.js");
    await flush();
    expect($$(".view-tab").map((t) => t.textContent)).toEqual(["Screens", "Board", "Design System", "Use Cases, Beta", "Analysis, Beta"]);
    expect($("#usecases-view").hidden).toBe(true);
    // The only read is the Notes panel's reverse entry (list_use_cases scoped to the open screen); the Use Cases tab fetches nothing itself.
    expect(useCaseCalls().every((c) => c.tool === "list_use_cases" && c.body.screen === "editor")).toBe(true);
    expect(calls.some((c) => c.tool === "list_use_cases" && c.body.include)).toBe(false);
    expect($(".uc-guide")).toBeNull(); // nothing is rendered either, not even the empty guide
  });

  it("a project without usecases/ shows the empty guide, and opening the tab writes nothing", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    expect($("#usecases-view").hidden).toBe(false);
    expect($(".uc-guide-title").textContent).toBe("Describe what people do with your screens");
    expect($(".uc-guide-lede").textContent).toContain("Use case specs are optional");
    expect($(".uc-guide").textContent).toContain("Write use cases for the screens in demo");
    expect($(".uc-list-status").textContent).toBe("0 use cases · 0 personas");
    const tools = useCaseCalls().map((c) => c.tool ?? c.path);
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((t) => t === "list_use_cases")).toBe(true); // reads only
    expect(calls.some((c) => c.method !== "GET" && /set_use_cases|generate_personas|delete_entity/.test(c.tool ?? ""))).toBe(false);
  });

  it("while it shows, the Screens card makes way; every other view comes back unchanged", async () => {
    await import("./app.js");
    await flush();
    expect($("#sidebar-screens").hidden).toBe(false);
    await openTab();
    expect($("#sidebar-screens").hidden).toBe(true);
    expect($("#screens-view").hidden).toBe(true);
    expect($("#flow-mode-toggle").getAttribute("aria-disabled")).toBe("true");
    expect($("#comment-mode-toggle").getAttribute("aria-disabled")).not.toBe("true"); // CHR-1328: the cards take comments
    expect($("#inspect-mode-toggle").getAttribute("aria-disabled")).toBe("true");
    $('[data-view="screens"]').click();
    await flush();
    expect($("#usecases-view").hidden).toBe(true);
    expect($("#sidebar-screens").hidden).toBe(false);
    expect($("#screens-view").hidden).toBe(false);
    expect($("#flow-mode-toggle").getAttribute("aria-disabled")).toBe(null);
    expect($("#inspect-mode-toggle").getAttribute("aria-disabled")).toBe(null);
    $('[data-view="board"]').click();
    await flush();
    expect($("#usecases-view").hidden).toBe(true);
    expect($("#board-view").hidden).toBe(false);
  });

  it("reopening the tab does not fetch again (live events keep it current)", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    const tabCalls = () => useCaseCalls().filter((c) => !c.body?.screen).length; // the Screens tab's own reverse-entry reads are not the tab's
    const before = tabCalls();
    $('[data-view="screens"]').click();
    await openTab();
    expect(tabCalls()).toBe(before);
  });
});

describe("with use cases", () => {
  beforeEach(() => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements", "ready"), caseOf(2, "mapping/elements"), caseOf(3, "personas")] };
  });

  it("lands on the first group's first case: tree with counts from the facets, the detail from get_use_case", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".uc-result-text").textContent).toBe("3 use cases");
    expect($$(".uc-group-row .uc-group-name").map((n) => n.textContent)).toEqual(["mapping", "elements", "personas"]);
    expect($$(".uc-group-row .uc-group-count").map((n) => n.textContent)).toEqual(["2", "2", "1"]);
    expect($(".uc-list-row.is-selected .uc-list-title").textContent).toBe("Case 1");
    expect($(".sb-title").textContent).toBe("Case 1"); // the detail comes from get_use_case
    expect(calls.some((c) => c.tool === "get_use_case")).toBe(true);
    expect($(".uc-guide")).toBeNull();
  });

  describe("the left card (CHR-1305)", () => {
    const card = () => $("#uc-list-card");
    const button = () => $("#uc-list-button");

    it("with a case open the card is folded to the icon-only list button", async () => {
      await import("./app.js");
      await flush();
      await openTab();
      expect(card().hidden).toBe(true);
      expect(button().hidden).toBe(false);
      expect(button().textContent).toBe("format_list_bulleted"); // icon only: the count is on the Use cases tab of the view switch
      expect(button().getAttribute("aria-label")).toBe("Unfold the use case list");
      expect($("#uc-view-tab-cases").getAttribute("aria-label")).toBe("Use cases, 3");
      expect(button().getAttribute("aria-controls")).toBe("uc-list-card");
      expect(button().getAttribute("aria-expanded")).toBe("false");
      expect($("#usecases-view .uc-side .uc-side-panel[data-section=cases]")).toBe(null); // no longer a column of the side bar
    });

    it("the button unfolds the list with search, filters, sort, tree and + New use case; the fold button folds it again", async () => {
      await import("./app.js");
      await flush();
      await openTab();
      button().click();
      expect(card().hidden).toBe(false);
      expect(button().hidden).toBe(true);
      expect(document.activeElement).toBe($("#uc-list-card .uc-search-input"));
      expect($("#uc-list-card-title").textContent).toBe("Use cases");
      expect($(".uc-list-card-count").textContent).toBe("3");
      expect($$("#uc-list-card .uc-filters button").map((b) => b.textContent.replace(/expand_more|close|check_box_outline_blank/g, "").trim())).toEqual(["Persona", "Constellation", "Status", "Tag", "Screen", "Has variants"]);
      expect($("#uc-list-card .uc-sort")).not.toBe(null);
      expect($$("#uc-list-card .uc-group-row")).toHaveLength(3);
      expect($("#uc-list-card-new").getAttribute("aria-label")).toBe("New use case");
      $("#uc-list-card-fold").click();
      expect(card().hidden).toBe(true);
      expect(button().hidden).toBe(false);
      expect(document.activeElement).toBe(button());
    });

    it("the sort menu opens end-aligned under the sort control, 220px wide, so it stays inside the card", async () => {
      await import("./app.js");
      await flush();
      await openTab();
      button().click();
      const sort = $("#uc-list-card .uc-sort");
      sort.getBoundingClientRect = () => ({ left: 160, right: 262, top: 250, bottom: 268, width: 102, height: 18 });
      sort.click();
      const menu = $("[role=menu][aria-label=Sort]");
      expect(menu).not.toBe(null);
      expect(menu.style.width).toBe("220px");
      expect(menu.style.left).toBe("42px"); // 262 - 220: the right edge sits under the control's right edge
      expect(menu.style.top).toBe("272px");
    });

    it("picking a case from the unfolded list opens it and leaves the card unfolded with the focus in the list; a search does not fold it", async () => {
      await import("./app.js");
      await flush();
      await openTab();
      button().click();
      const input = $("#uc-list-card .uc-search-input");
      input.value = "Case 3";
      input.dispatchEvent(new Event("input"));
      await new Promise((r) => setTimeout(r, 400));
      await flush();
      expect($(".sb-title").textContent).toBe("Case 3"); // the search moved the detail to the first hit
      expect(card().hidden).toBe(false); // while the list is being used it stays open
      input.value = "";
      input.dispatchEvent(new Event("input"));
      await new Promise((r) => setTimeout(r, 400));
      await flush();
      for (const name of ["mapping", "elements"]) {
        $$("#uc-list-card .uc-group-row").find((row) => row.querySelector(".uc-group-name").textContent === name)?.click();
        await flush();
      }
      const row2 = $$("#uc-list-card .uc-list-row").find((row) => row.textContent.includes("Case 2"));
      row2.focus?.();
      row2.click();
      await flush();
      expect($(".sb-title").textContent).toBe("Case 2");
      expect(card().hidden).toBe(false); // CHR-1346: the card stays unfolded after a pick
      expect(button().hidden).toBe(true);
      expect($("#uc-list-card").contains(document.activeElement)).toBe(true); // the focus stays in the list, not on the list button
      expect(document.activeElement).not.toBe(button());
      $$("#uc-list-card .uc-list-row").find((row) => row.textContent.includes("Case 3")).click(); // a second pick behaves the same
      await flush();
      expect($(".sb-title").textContent).toBe("Case 3");
      expect(card().hidden).toBe(false);
    });

    it("a real mouse press-and-release on a row (pointer, mouse and click events) keeps the card unfolded (CHR-1346)", async () => {
      await import("./app.js");
      await flush();
      await openTab();
      button().click();
      await flush();
      const row = $$("#uc-list-card .uc-list-row").find((r) => r.textContent.includes("Case 2"));
      const PointerOrMouse = typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
      const fire = (Type, type, init = {}) => row.dispatchEvent(new Type(type, { bubbles: true, cancelable: true, composed: true, button: 0, clientX: 10, clientY: 10, ...init }));
      fire(PointerOrMouse, "pointerdown", { buttons: 1, pointerId: 1, pointerType: "mouse" });
      fire(MouseEvent, "mousedown", { buttons: 1 });
      fire(PointerOrMouse, "pointerup", { pointerId: 1, pointerType: "mouse" });
      fire(MouseEvent, "mouseup");
      fire(MouseEvent, "click");
      await flush();
      expect($(".sb-title").textContent).toBe("Case 2");
      expect(card().hidden).toBe(false);
      expect(button().hidden).toBe(true);
    });

    it("with no use case at all the card shows the list and cannot fold", async () => {
      store.cases = [];
      store.personas = [];
      store.dimensions = [];
      store.objects = [];
      await import("./app.js");
      await flush();
      await openTab();
      expect(card().hidden).toBe(false);
      expect(button().hidden).toBe(true);
      expect($("#uc-list-card-fold").hidden).toBe(true);
      expect($("#uc-list-card .uc-list-status").textContent).toBe("0 use cases · 0 personas");
    });

    it("the / key unfolds the card and focuses the search", async () => {
      await import("./app.js");
      await flush();
      await openTab();
      expect(card().hidden).toBe(true);
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
      await flush();
      expect(card().hidden).toBe(false);
      expect(document.activeElement).toBe($("#uc-list-card .uc-search-input"));
    });

    it("there is one New entry for use cases: the card's, not a second one in the side bar", async () => {
      await import("./app.js");
      await flush();
      await openTab();
      expect($("#uc-add").hidden).toBe(true);
      expect($("#uc-list-card-new")).not.toBe(null);
      $("#uc-view-tab-personas").click();
      await flush();
      expect($("#uc-add").hidden).toBe(false); // the pools keep their own "+"
    });

    it("the card and the button belong to the use cases section of the tab only", async () => {
      await import("./app.js");
      await flush();
      await openTab();
      $("#uc-view-tab-personas").click(); // the Personas tab of the view switch opens the pool
      await flush();
      expect(card().hidden).toBe(true);
      expect(button().hidden).toBe(true);
      $("#uc-view-tab-cases").click(); // the Use cases tab: back to the cases
      await flush();
      expect(button().hidden).toBe(false);
      $('[data-view="screens"]').click();
      await flush();
      expect(card().hidden).toBe(true);
      expect(button().hidden).toBe(true);
    });
  });

  it("filters, search and sort are server-side requests", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    calls.length = 0;
    const input = $("#uc-list-card .uc-search-input");
    input.value = "Case 3";
    input.dispatchEvent(new Event("input"));
    await new Promise((r) => setTimeout(r, 400));
    await flush();
    const query = calls.filter((c) => c.tool === "list_use_cases").map((c) => c.body);
    expect(query.length).toBeGreaterThan(0);
    expect(query.every((b) => b.query === "Case 3")).toBe(true);
    expect($(".uc-result-text").textContent).toBe("1 of 3 use cases");
    // the hit sits in a group the search opens, and the detail moves to it
    expect($$(".uc-list-row .uc-list-title").map((el) => el.textContent)).toEqual(["Case 3"]);
    expect($(".uc-list-row.is-selected .uc-list-title").textContent).toBe("Case 3");
    expect($(".sb-title").textContent).toBe("Case 3");
  });

  it("an SSE usecases event reloads the list and the open detail", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    store.cases.push(caseOf(4, "personas"));
    calls.length = 0;
    emit({ type: "change", kind: "usecases", name: "cases/uc-4" });
    await new Promise((r) => setTimeout(r, 300));
    await flush();
    expect($(".uc-result-text").textContent).toBe("4 use cases");
    expect(calls.some((c) => c.tool === "get_use_case")).toBe(true);
  });

  it("a reload keeps the loaded rows of an expanded group and of No group, and never shrinks the list while it runs", async () => {
    store.cases = [...Array.from({ length: 9 }, (_, i) => caseOf(i + 1, "alpha")), ...Array.from({ length: 10 }, (_, i) => caseOf(i + 20, undefined))];
    await import("./app.js");
    await flush();
    await openTab();
    const titles = () => $$(".uc-list-row .uc-list-title").map((n) => n.textContent);
    $$(".uc-group-row").find((r) => r.textContent.includes("No group")).click();
    await flush();
    for (let i = 0; i < 2; i++) {
      $$(".uc-more-row").at(-1)?.click();
      await flush();
    }
    const before = titles().length;
    expect(before).toBeGreaterThan(8);
    // Hold the page requests back so the rows while the reload runs can be observed.
    const real = globalThis.fetch;
    let release;
    const gate = new Promise((r) => (release = r));
    vi.stubGlobal("fetch", async (url, init) => {
      if (String(url).includes("list_use_cases")) await gate;
      return real(url, init);
    });
    emit({ type: "change", kind: "usecases", name: "cases/uc-1" });
    await new Promise((r) => setTimeout(r, 350));
    expect(titles().length).toBe(before); // rows stay while the reload runs
    release();
    await new Promise((r) => setTimeout(r, 300));
    await flush();
    expect(titles().length).toBe(before); // and the same number is back afterwards
  });

  it("unreadable case files show the toast with the first five and the real count, and the list still loads", async () => {
    const warnings = Array.from({ length: 5 }, (_, i) => ({ kind: "invalid_file", message: "usecases/cases/bad-" + i + ".json is not loaded" }));
    store.invalid = { warnings, invalid_file_count: 8 };
    await import("./app.js");
    await flush();
    await openTab();
    const toast = $(".uc-toast");
    expect(toast.hidden).toBe(false);
    expect(toast.textContent).toContain("Some use case files could not be loaded.");
    expect($$(".uc-toast li")).toHaveLength(5);
    expect(toast.textContent).toContain("and 3 more");
    expect($(".uc-result-text").textContent).toBe("3 use cases");
  });

  it("a pool file that cannot be read shows a state for people with the file, what to do and Retry, not an empty tab", async () => {
    store.failInclude = true;
    await import("./app.js");
    await flush();
    await openTab();
    const problem = $(".uc-problem");
    expect(problem).not.toBeNull();
    expect(problem.textContent).toContain("A use case file could not be read");
    expect(problem.querySelector("code").textContent).toBe("usecases/personas.json");
    expect(problem.textContent).toContain("not valid JSON");
    expect(problem.textContent).toContain("press Retry");
    expect(problem.textContent).not.toContain("invalid usecases/");
    expect($(".uc-content").textContent).not.toContain("Select a use case.");
    expect($(".uc-toast").hidden).toBe(true);
    // The pool sections do not look empty either.
    goTo("personas");
    await flush();
    expect($(".uc-problem")).not.toBeNull();
    expect($(".uc-content").textContent).not.toContain("No personas yet.");
    // Repaired: Retry reads again and the problem gives way to the tab.
    store.failInclude = false;
    $(".uc-problem [data-action=retry]").click();
    await flush();
    expect($(".uc-problem")).toBeNull();
  });

  it("a list read that fails with an agent-oriented message is translated: no remedy text, the sidebar only says it could not load", async () => {
    store.failAll = "invalid usecases/personas.json: personas.0.name: Invalid input: expected string, received undefined — repair or remove the file by hand (the one case where usecases/ may be edited directly)";
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".uc-problem-detail").textContent).toBe("personas.0.name: Invalid input: expected string, received undefined");
    expect($(".uc-content").textContent).not.toContain("by hand");
    expect($(".uc-content").textContent).not.toContain("Select a use case.");
    expect($("#uc-list-card .uc-list-status").textContent).toBe("Use cases could not be loaded.");
    expect($("#uc-list-card .uc-result").hidden).toBe(true); // no "0 use cases"
    expect($$(".uc-list-row")).toHaveLength(0);
    // A failure without a file (daemon unreachable) says so in plain words.
    store.failAll = "disk on fire";
    $(".uc-problem [data-action=retry]").click();
    await flush();
    expect($(".uc-problem-title").textContent).toBe("Use cases could not be loaded");
    expect($(".uc-problem code")).toBeNull();
    store.failAll = undefined;
    $(".uc-problem [data-action=retry]").click();
    await flush();
    expect($(".uc-problem")).toBeNull();
    expect($(".uc-result-text").textContent).toBe("3 use cases");
  });

  it("skipped pool entries show a notice with Retry above the content while the rest of the tab keeps working", async () => {
    const entry = { kind: "invalid_file", target: "persona:x", message: "usecases/personas.json personas[0] (x) is not loaded: name: Invalid input" };
    store.invalid = { warnings: [entry], invalid_file_count: 1 };
    await import("./app.js");
    await flush();
    await openTab();
    const notice = $(".uc-notice");
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain("1 entry in usecases/personas.json could not be loaded and is left out.");
    expect(notice.textContent).toContain("personas[0] (x)");
    expect(notice.textContent).toContain("press Retry");
    expect($(".uc-toast:not(.uc-notice)").hidden).toBe(true); // an entry is not an unreadable case file
    expect($(".uc-problem")).toBeNull();
    expect($(".uc-result-text").textContent).toBe("3 use cases");
    store.invalid = undefined;
    notice.querySelector("[data-action=retry]").click();
    await flush();
    expect($(".uc-notice").hidden).toBe(true);
  });

  it("a pool that breaks while the tab is open leaves no old rows in the sidebars, the add button is off, and the world read still applies", async () => {
    store.world = { entities: [], relationship_types: [], constellations: [] };
    await import("./app.js");
    await flush();
    await openTab();
    goTo("personas");
    await flush();
    expect($(".uc-pool-nav-list").textContent).not.toBe("");
    store.failInclude = true;
    store.world = { entities: [{ id: "leo", name: "Leo", traits: {} }], relationship_types: [], constellations: [] };
    emit({ type: "change", kind: "usecases", name: "personas" });
    await new Promise((r) => setTimeout(r, 300));
    await flush();
    expect($(".uc-pool-nav-list").textContent).toBe("Personas could not be loaded.");
    expect($("#uc-add").getAttribute("aria-disabled")).toBe("true");
    expect($("#uc-add").dataset.tooltip).toBe("Saving is paused until usecases/personas.json is fixed.");
    goTo("objects");
    await flush();
    expect($("#uc-objects-nav .uc-pool-nav-list").textContent).toBe("Data objects could not be loaded.");
    goTo("world");
    await flush();
    expect($("#uc-world-entities tr[data-id=leo]")).not.toBeNull(); // the world read applies although the pool read failed
    store.failInclude = false;
    goTo("cases");
    $(".uc-problem [data-action=retry]").click();
    await flush();
    expect($("#uc-add").getAttribute("aria-disabled")).toBe("false");
  });

  it("the notice counts from invalid_pool_entry_count and keeps the case-file toast", async () => {
    const entries = Array.from({ length: 10 }, (_, i) => ({ kind: "invalid_file", target: `persona:p-${i}`, message: `usecases/personas.json personas[${i}] (p-${i}) is not loaded: x` }));
    const caseFile = { kind: "invalid_file", target: "use_case:broken", message: "usecases/cases/broken.json is not loaded: x" };
    store.invalid = { warnings: [...entries, caseFile], invalid_pool_entry_count: 12 };
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".uc-notice").textContent).toContain("12 entries in usecases/personas.json could not be loaded");
    expect($(".uc-notice").textContent).toContain("and 7 more");
    expect($(".uc-toast:not(.uc-notice)").hidden).toBe(false);
    expect($(".uc-toast:not(.uc-notice)").textContent).toContain("broken.json");
  });

  it("while entries are skipped, + / Edit say saving is paused (focusable, not disabled) and open nothing; the copy says \"agent\"", async () => {
    store.invalid = { warnings: [{ kind: "invalid_file", target: "persona:x", message: "usecases/personas.json personas[0] (x) is not loaded: name: Invalid input" }] };
    await import("./app.js");
    await flush();
    await openTab();
    const reason = "Saving is paused until usecases/personas.json is fixed.";
    const add = $("#uc-add");
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(add.disabled).toBe(false);
    expect(add.dataset.tooltip).toBe(reason);
    const edit = $("#sb-edit");
    expect(edit.getAttribute("aria-disabled")).toBe("true");
    expect(edit.dataset.tooltip).toBe(reason);
    calls.length = 0;
    add.click();
    edit.click();
    await flush();
    expect(calls.some((c) => c.path === "/api/use-case")).toBe(false);
    expect($(".uc-dialog")).toBeNull();
    expect($(".uc-notice").textContent).toContain("ask your agent");
    expect($(".uc-notice").textContent).not.toContain("AI agent");
  });

  describe("pool pages while entries are skipped", () => {
    const reason = "Saving is paused until usecases/personas.json is fixed.";
    const entry = { kind: "invalid_file", target: "persona:x", message: "usecases/personas.json personas[0] (x) is not loaded: name: Invalid input" };
    const visit = async (section) => {
      store.invalid = { warnings: [entry] };
      store.world = { entities: [{ id: "leo", name: "Leo", traits: {} }], relationship_types: [{ id: "parent-of", label: "parent of" }], constellations: [{ id: "fam", name: "Family", traits: {}, relationships: [] }] };
      await import("./app.js");
      await flush();
      await openTab();
      goTo(section);
      await flush();
    };
    const checkPaused = async (selectors) => {
      calls.length = 0;
      for (const selector of selectors) {
        const controls = $$(`.uc-content ${selector}`);
        expect(controls.length, selector).toBeGreaterThan(0);
        for (const control of controls) {
          expect(control.getAttribute("aria-disabled"), selector).toBe("true");
          expect(control.disabled).toBeFalsy();
          expect(control.dataset.tooltip, selector).toBe(reason);
          control.click();
        }
      }
      await flush();
      expect($(".uc-dialog")).toBeNull();
      expect(calls.some((c) => c.tool === "generate_personas" || c.tool === "set_use_cases")).toBe(false);
    };

    it("Personas: New persona, Generate, + Dimension, persona and dimension edit", async () => {
      await visit("personas");
      await checkPaused([".uc-persona-open", ".uc-dim-name", ".uc-persona-new", ".uc-pool-action"]);
    });

    it("a world.json that cannot be read pauses saving too, on every page", async () => {
      store.worldFail = true;
      await import("./app.js");
      await flush();
      await openTab();
      const worldReason = "Saving is paused until usecases/world.json is fixed.";
      expect($("#uc-add").getAttribute("aria-disabled")).toBe("true");
      expect($("#uc-add").dataset.tooltip).toBe(worldReason);
      const edit = $("#sb-edit");
      expect(edit.getAttribute("aria-disabled")).toBe("true");
      goTo("personas");
      await flush();
      const persona = $(".uc-content .uc-persona-new");
      expect(persona.getAttribute("aria-disabled")).toBe("true");
      expect(persona.dataset.tooltip).toBe(worldReason);
      persona.click();
      await flush();
      expect($(".uc-dialog")).toBeNull();
    });

    it("Data objects: New data object and the object pencil", async () => {
      await visit("objects");
      await checkPaused([".uc-io-pencil", ".uc-pool-actions button"]);
    });

    it("World: the New … buttons, Generate and the edit links", async () => {
      store.dimensions = [...dimensions, { id: "household", name: "Household", scope: "constellations", values: [{ id: "single", label: "Single" }] }]; // Generate needs a constellation dimension to be enabled
      await visit("world");
      await checkPaused([".uc-ps [data-opens]", ".uc-pool-action"]);
    });
  });

  it("the problem panel is not rebuilt (and so not announced again) while it says the same", async () => {
    store.failInclude = true;
    await import("./app.js");
    await flush();
    await openTab();
    const first = $(".uc-problem");
    expect(first.textContent).toContain("fix it (or restore it from git), or ask your agent to");
    expect(first.textContent).not.toContain("Nothing is lost");
    goTo("cases");
    goTo("personas");
    goTo("cases");
    await flush();
    expect($(".uc-problem")).toBe(first);
    expect($(".uc-pool-result").hidden).toBe(true);
  });

  it("a world with skipped entries is named in the same notice", async () => {
    store.world = { entities: [], relationship_types: [], constellations: [], warnings: [{ kind: "invalid_file", target: "entity:oops", message: "usecases/world.json entities[1] (oops) is not loaded: name: Invalid input" }] };
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".uc-notice").hidden).toBe(false);
    expect($(".uc-notice").textContent).toContain("usecases/world.json");
  });

  it("the folder-level events of usecases/ and usecases/cases reload too (a case written with its new folder has no file event)", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    for (const name of ["cases", "usecases"]) {
      store.cases.push(caseOf(store.cases.length + 1, "personas"));
      calls.length = 0;
      emit({ type: "change", kind: "usecases", name });
      await new Promise((r) => setTimeout(r, 300));
      await flush();
      expect($(".uc-result-text").textContent).toBe(`${store.cases.length} use cases`);
      expect(calls.some((c) => c.tool === "list_use_cases")).toBe(true);
    }
  });

});

describe("reverse entry", () => {
  it("a screen lists the use cases that map to it, on a cold load too; one click opens it in the tab", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements", "ready"), caseOf(2, "personas")] };
    await import("./app.js");
    await flush();
    expect($("#screen-usecases").hidden).toBe(false); // straight into Screens, the Use Cases tab never opened (it lives in the Notes panel, CHR-1268)
    expect(calls.some((c) => c.tool === "list_use_cases" && c.body.include)).toBe(false);
    expect($(".screen-usecases-sub").textContent).toBe("Steps that map to editor");
    expect($$(".screen-usecases-row").map((r) => r.textContent)).toEqual(["Case 1", "Case 2"]);
    calls.length = 0;
    $$(".screen-usecases-row")[1].click();
    await flush();
    expect($("#usecases-view").hidden).toBe(false);
    expect($(".uc-list-row.is-selected .uc-list-title").textContent).toBe("Case 2");
  });

  it("stays hidden when nothing maps to the screen", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements")] };
    screens = [{ name: "other", tags: [], notes: "" }];
    await import("./app.js");
    await flush();
    expect($("#screen-usecases").hidden).toBe(true);
  });

  it("stays out of the way for a project without use cases", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $('[data-view="screens"]').click();
    await flush();
    expect($("#screen-usecases").hidden).toBe(true);
  });
});

describe("review round 1", () => {
  it("global shortcuts do not fire behind an open use case dialog", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements")] };
    await import("./app.js");
    await flush();
    await openTab();
    const dialog = document.createElement("dialog");
    dialog.className = "uc-dialog";
    document.body.append(dialog);
    dialog.setAttribute("open", "");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    await flush();
    expect($("#usecases-view").hidden).toBe(false); // "1" would switch to Screens
    dialog.removeAttribute("open");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    await flush();
    expect($("#usecases-view").hidden).toBe(true);
  });
});

describe("review fixes", () => {
  it("the shell markup keeps unique ids", async () => {
    await import("./app.js");
    await flush();
    const ids = $$("[id]").map((e) => e.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect($("#notes-panel").contains($("#screen-usecases"))).toBe(true);
  });

  it("events that arrive while the tab is hidden are applied: coming back shows the new state", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements")] };
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".uc-result-text").textContent).toBe("1 use case");
    $('[data-view="screens"]').click();
    await flush();
    store.cases.push(caseOf(2, "mapping/elements"), caseOf(3, "personas"));
    emit({ type: "change", kind: "usecases", name: "cases/uc-3" });
    await new Promise((r) => setTimeout(r, 300));
    await flush();
    await openTab();
    expect($(".uc-result-text").textContent).toBe("3 use cases");
  });

  it("an edit always starts from the stored file, not from the copy the detail view loaded earlier", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements")] };
    await import("./app.js");
    await flush();
    await openTab();
    calls.length = 0;
    $("#sb-edit").click();
    await flush();
    expect(calls.some((c) => c.path === "/api/use-case")).toBe(true);
    expect($("dialog.uc-dialog")).not.toBeNull();
  });

  it("a group with a trailing slash (not addressable as a tree path) switches to the flat list, so every case is reachable", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/"), caseOf(2, "a//b"), caseOf(3, "mapping")] };
    await import("./app.js");
    await flush();
    await openTab();
    const titles = $$(".uc-list-title").map((n) => n.textContent);
    expect(titles).toEqual(expect.arrayContaining(["Case 1", "Case 2", "Case 3"]));
    expect($(".uc-group-row")).toBeNull();
  });

  it("group paging uses the cursor and never asks for more than 100 rows at once", async () => {
    store = { personas, dimensions, objects, cases: Array.from({ length: 140 }, (_, i) => caseOf(i, "big")) };
    await import("./app.js");
    await flush();
    await openTab();
    expect($$(".uc-list-row")).toHaveLength(4);
    calls.length = 0;
    $(".uc-more-row").click();
    await flush();
    const more = calls.filter((c) => c.tool === "list_use_cases").map((c) => c.body);
    expect(more).toHaveLength(1);
    expect(more[0]).toMatchObject({ group: "big", limit: 25 });
    expect(more[0].cursor).toBe("4");
    expect($(".uc-tree-spacer").style.height).toBe(`${28 + 29 * 46 + 26}px`); // group row, 29 cases, "Show more"
    // a refresh of what is loaded pages by cursor too
    emit({ type: "change", kind: "usecases", name: "cases/uc-1" });
    await new Promise((r) => setTimeout(r, 300));
    await flush();
    expect(Math.max(...calls.filter((c) => c.tool === "list_use_cases").map((c) => c.body.limit ?? 50))).toBeLessThanOrEqual(100);
    expect($(".uc-tree-spacer").style.height).toBe(`${28 + 29 * 46 + 26}px`); // the 29 loaded rows survive the refresh
  });

  it("a failed flat page stops auto-paging and offers Retry", async () => {
    store = { personas, dimensions, objects, cases: Array.from({ length: 150 }, (_, i) => caseOf(i, "g//x")), failCursor: true };
    await import("./app.js");
    await flush();
    await openTab();
    await flush();
    $(".uc-tree").scrollTop = 99999; // the end of the 100 loaded rows: the list asks for the next page
    $(".uc-tree").dispatchEvent(new Event("scroll"));
    await flush();
    const failing = () => calls.filter((c) => c.tool === "list_use_cases" && c.body.cursor !== undefined).length;
    expect($(".uc-error-row").textContent).toContain("disk on fire");
    const afterFirst = failing();
    expect(afterFirst).toBe(1);
    await flush();
    expect(failing()).toBe(afterFirst); // no request loop
    const heightBefore = $(".uc-tree-spacer").style.height;
    store.failCursor = false;
    $(".uc-error-row button").click();
    await flush();
    expect($(".uc-error-row")).toBeNull();
    expect($(".uc-tree-spacer").style.height).not.toBe(heightBefore);
  });

  it("a failed page inside a group shows the error row with Retry; nothing retries by itself and Retry loads the page", async () => {
    store = { personas, dimensions, objects, cases: Array.from({ length: 140 }, (_, i) => caseOf(i, "big")), failCursor: true };
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".uc-more-row")).not.toBeNull();
    calls.length = 0;
    $(".uc-more-row").click();
    await flush();
    expect($(".uc-error-row .uc-error-text").textContent).toBe("Could not load more: disk on fire");
    expect($(".uc-more-row")).toBeNull();
    const failing = () => calls.filter((c) => c.tool === "list_use_cases").length;
    const afterFirst = failing();
    expect(afterFirst).toBe(1);
    await new Promise((r) => setTimeout(r, 50));
    await flush();
    expect(failing()).toBe(afterFirst); // no request loop
    store.failCursor = false;
    $(".uc-error-row button").click();
    await flush();
    expect($(".uc-error-row")).toBeNull();
    expect($$(".uc-list-row").length).toBeGreaterThan(4);
    expect($(".uc-tree-spacer").style.height).toBe(`${28 + 29 * 46 + 26}px`);
  });

  it("a failed first page in flat-with-headers mode shows the error row with Retry and Retry loads it", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/"), caseOf(2, "a//b"), caseOf(3, "mapping")], failFlatFirst: true };
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".uc-group-row")).toBeNull();
    expect($$(".uc-list-row")).toHaveLength(0);
    expect($(".uc-error-row .uc-error-text").textContent).toBe("Could not load more: disk on fire");
    const pages = () => calls.filter((c) => c.tool === "list_use_cases" && c.body.limit === 100).length;
    const afterFirst = pages();
    await new Promise((r) => setTimeout(r, 50));
    await flush();
    expect(pages()).toBe(afterFirst); // no request loop
    store.failFlatFirst = false;
    $(".uc-error-row button").click();
    await flush();
    expect($(".uc-error-row")).toBeNull();
    expect($$(".uc-list-title").map((n) => n.textContent)).toEqual(expect.arrayContaining(["Case 1", "Case 2", "Case 3"]));
  });

  it("with truncated persona facets the persona menu still lists every persona of the pool", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements")], truncated: ["persona"] };
    await import("./app.js");
    await flush();
    await openTab();
    $$(".uc-filter-chip-main")
      .find((b) => b.textContent.startsWith("Persona"))
      .click();
    await flush();
    expect($$(".uc-menu .uc-menu-label").map((l) => l.textContent)).toEqual(["Dana", "Dex", "Medium project"]);
  });
});

describe("world pool", () => {
  const world = {
    entities: [{ id: "leo", name: "Leo", type: "Child", avatar: { emoji: "🧒" }, traits: {} }],
    relationship_types: [{ id: "parent-of", label: "is parent of", inverse_label: "is child of" }],
    constellations: [{ id: "single-parent", name: "Single parent, one child", traits: {}, relationships: [{ from: "dana", type: "parent-of", to: "leo" }] }, { id: "couple", name: "Couple without children", traits: {}, relationships: [] }],
  };
  beforeEach(() => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements")], world };
  });

  it("the Constellation filter menu lists the names from the pool and sends the id as the filter", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    expect(calls.some((c) => c.path === "/api/world" && c.method === "GET")).toBe(true);
    $$(".uc-filter-chip-main").find((b) => b.textContent.startsWith("Constellation")).click();
    await flush();
    expect($$(".uc-menu .uc-menu-label").map((l) => l.textContent)).toEqual(["Single parent, one child", "Couple without children"]);
    $$(".uc-menu .uc-menu-item").find((b) => b.textContent.includes("Couple")).click();
    await flush();
    expect(calls.filter((c) => c.tool === "list_use_cases").at(-1).body.constellation).toBe("couple");
    expect($$(".uc-filter-chip").some((c) => c.textContent.includes("Constellation: Couple without children"))).toBe(true);
  });

  it("the World tab reads the pool: counts in the side panel, three sections, each with its New button", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    goTo("world");
    await flush();
    expect($$("#uc-world-nav .uc-pool-section-head").map((n) => n.textContent)).toEqual(["Constellations2", "Entities1", "Relationship types1"]);
    expect($$(".uc-ps-title").map((h) => h.textContent)).toEqual(["Constellations", "Entities", "Relationship types"]);
    expect($("#uc-world-entities tr[data-id=leo]").textContent).toContain("Child");
    expect($$(".uc-cstc").map((c) => c.querySelector(".uc-pool-card-name").textContent)).toEqual(["Single parent, one child", "Couple without children"]);
    expect($("#uc-add").hidden).toBe(true);
    expect($$("#usecases-view .uc-pool-actions button, #usecases-view .uc-ps-actions button").map((b) => labelOf(b))).toEqual(["Dimension", "Generate", "New constellation", "New entity", "New relationship type"]);
  });

  it("New entity writes through set_use_cases { entities }; the entry opens its dialog; delete goes through the entity kind", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    goTo("world");
    await flush();
    $$("#usecases-view .uc-ps-actions button").find((b) => labelOf(b) === "New entity").click();
    await flush();
    const field = document.querySelector("dialog.uc-dialog input[autofocus]");
    field.value = "Household policy";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    [...document.querySelectorAll("dialog .uc-foot-actions button")].find((b) => b.textContent === "Create entity").click();
    await flush();
    const write = calls.find((c) => c.tool === "set_use_cases");
    expect(write.body).toEqual({ entities: [{ id: "household-policy", name: "Household policy" }] });
    expect($(".uc-toast").textContent).toContain("Entity saved.");
    // an entry opens its dialog, and a delete names the entity kind (and nothing else)
    $("#uc-world-entities tr[data-id=leo] .uc-link-row").click();
    await flush();
    expect(document.querySelector("dialog.uc-dialog h1").textContent).toBe("Edit entity");
    [...document.querySelectorAll("dialog .uc-foot-actions button")].find((b) => b.textContent === "Delete").click();
    await flush();
    [...document.querySelectorAll("dialog .uc-foot-actions button")].find((b) => b.textContent === "Delete Leo").click();
    await flush();
    expect(calls.find((c) => c.tool === "delete_entity").body).toEqual({ kind: "entity", name: "leo" });
    expect(calls.filter((c) => c.tool === "list_use_cases" && c.body.entity === "leo" && c.body.limit === 1).length).toBeGreaterThan(0); // "Used by …" is a read of the list, not a new route
  });

  it("the other two pool dialogs write relationship_types and constellations and delete with their own kinds", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    goTo("world");
    await flush();
    const dialogButton = (label) => [...document.querySelectorAll("dialog .uc-foot-actions button")].find((b) => b.textContent === label);
    $$("#usecases-view .uc-ps-actions button").find((b) => labelOf(b) === "New relationship type").click();
    await flush();
    const label = document.querySelector("dialog.uc-dialog input[autofocus]");
    label.value = "holds";
    label.dispatchEvent(new Event("input", { bubbles: true }));
    dialogButton("Create relationship type").click();
    await flush();
    expect(calls.filter((c) => c.tool === "set_use_cases").at(-1).body).toEqual({ relationship_types: [{ id: "holds", label: "holds" }] });
    $(".uc-cstc[data-constellation=couple] .uc-persona-open").click();
    await flush();
    expect(document.querySelector("dialog.uc-dialog h1").textContent).toBe("Edit constellation");
    dialogButton("Delete").click();
    await flush();
    dialogButton("Delete Couple without children").click();
    await flush();
    expect(calls.filter((c) => c.tool === "delete_entity").at(-1).body).toEqual({ kind: "constellation", name: "couple" });
    $("#uc-world-relationship-types tr[data-id=parent-of] .uc-link-row").click();
    await flush();
    dialogButton("Delete").click();
    await flush();
    dialogButton("Delete is parent of").click();
    await flush();
    expect(calls.filter((c) => c.tool === "delete_entity").at(-1).body).toEqual({ kind: "relationship_type", name: "parent-of" });
  });

  it("Generate… on the World tab opens the constellations target and sends it", async () => {
    store = { ...store, dimensions: [...dimensions, { id: "household", name: "Household", scope: "constellations", values: [{ id: "single", label: "Single" }, { id: "couple", label: "Couple" }] }] };
    await import("./app.js");
    await flush();
    await openTab();
    goTo("world");
    await flush();
    $$("#usecases-view .uc-pool-action").find((b) => labelOf(b) === "Generate").click();
    await flush();
    expect(document.querySelector("dialog.uc-dialog .uc-segmented [aria-checked=true]").textContent).toBe("Constellations");
    [...document.querySelectorAll("dialog button")].find((b) => b.textContent.includes("Preview")).click();
    await flush();
    const dry = calls.find((c) => c.tool === "generate_personas");
    expect(dry.body).toEqual({ strategy: "pairwise", target: "constellations", limit: 100, dry_run: true });
  });

  it("the empty World guide has the three steps as buttons, with Generate constellations", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements")] };
    await import("./app.js");
    await flush();
    await openTab();
    goTo("world");
    await flush();
    expect($$(".uc-world-guide-steps button").map((b) => labelOf(b))).toEqual(["New entity", "New relationship type", "Generate", "New constellation"]);
    $$(".uc-world-guide-steps button").find((b) => labelOf(b) === "New constellation").click();
    await flush();
    expect(document.querySelector("dialog.uc-dialog h1").textContent).toBe("New constellation");
  });

  it("a world that cannot be read says so in the World tab, the filter menu and a toast, never an empty world", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements")], worldFail: true };
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".uc-toast").textContent).toContain("The world could not be read: usecases/world.json is not valid JSON");
    $$(".uc-filter-chip-main").find((b) => b.textContent.startsWith("Constellation")).click();
    await flush();
    expect($(".uc-menu").textContent).toContain("The world could not be read");
    expect($(".uc-menu").textContent).not.toContain("No constellations in the world yet.");
    goTo("world");
    await flush();
    expect($(".uc-world-guide-error").textContent).toBe("The world could not be read");
    expect($("#uc-world-nav .uc-list-status").textContent).toBe("The world could not be read.");
    expect($("[role=alert]").textContent).toBe("usecases/world.json is not valid JSON");
  });

  it("an empty world shows the guide instead of tables", async () => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements")] };
    await import("./app.js");
    await flush();
    await openTab();
    goTo("world");
    await flush();
    expect($("#uc-world-guide-title").textContent).toBe("Describe the world your use cases start in");
    expect($(".uc-ps")).toBeNull();
  });
});

describe("the view switch (CHR-1327)", () => {
  beforeEach(() => {
    store = { personas, dimensions, objects, cases: [caseOf(1, "mapping/elements")] };
  });
  const selected = () => [...document.querySelectorAll("#uc-view-switch [role=tab]")].filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.dataset.view);

  it("is a tablist of four tabs under the view tabs, on the Use Cases tab only, each with its count and the current one selected", async () => {
    await import("./app.js");
    await flush();
    expect($("#uc-view-switch-anchor").hidden).toBe(true);
    await openTab();
    expect($("#uc-view-switch-anchor").hidden).toBe(false);
    const bar = $("#uc-view-switch");
    expect(bar.getAttribute("role")).toBe("tablist");
    expect(bar.getAttribute("aria-label")).toBe("Use Cases views");
    expect(bar.getAttribute("focusgroup")).toBe("tablist inline nomemory");
    expect([...bar.querySelectorAll("[role=tab]")].map((t) => t.getAttribute("aria-label"))).toEqual(["Use cases, 1", `Personas, ${personas.length}`, "World, 0", `Data objects, ${objects.length}`]);
    expect(selected()).toEqual(["cases"]);
    expect([...bar.querySelectorAll("[role=tab]")].map((t) => t.tabIndex)).toEqual([0, -1, -1, -1]); // one tab stop
    $('[data-view="screens"]').click();
    await flush();
    expect($("#uc-view-switch-anchor").hidden).toBe(true);
  });

  it("a tab opens its view and selects it; the selected tab does nothing; Use cases brings the open case back", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    goTo("personas");
    await flush();
    expect(selected()).toEqual(["personas"]);
    expect($("h1.uc-pool-title").textContent).toBe("Personas");
    expect($("#uc-personas-nav").hidden).toBe(false);
    expect($('nav[aria-label="Pools"]')).toBeNull(); // the in-panel tab bar is gone
    goTo("objects");
    await flush();
    expect(selected()).toEqual(["objects"]);
    expect($("#uc-view-tab-objects").tabIndex).toBe(0);
    const before = $(".uc-root").innerHTML;
    $("#uc-view-tab-objects").click();
    await flush();
    expect($(".uc-root").innerHTML).toBe(before);
    goTo("cases");
    await flush();
    expect(selected()).toEqual(["cases"]);
    expect($("#uc-personas-nav").hidden).toBe(true);
    expect($(".uc-root").dataset.shell).toBe("");
    expect($(".sb-title")).not.toBeNull(); // the open case is back
  });

  it("arrow keys move between the tabs without activating them; Home and End jump", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    const tab = (id) => $(`#uc-view-tab-${id}`);
    tab("cases").focus();
    tab("cases").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.activeElement).toBe(tab("personas"));
    expect(selected()).toEqual(["cases"]);
    tab("personas").dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    expect(document.activeElement).toBe(tab("objects"));
    tab("objects").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.activeElement).toBe(tab("cases")); // wraps
    tab("objects").click();
    await flush();
    expect(selected()).toEqual(["objects"]);
    expect(document.activeElement).not.toBe($("#uc-pool-find")); // the tabs keep the focus
  });

  it("keeps each view's state: the search of a pool survives a trip through the other views", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    goTo("personas");
    await flush();
    const find = $("#uc-personas-nav input[type=search]");
    find.value = "zzz";
    find.dispatchEvent(new Event("input", { bubbles: true }));
    goTo("world");
    await flush();
    goTo("personas");
    await flush();
    expect($("#uc-personas-nav input[type=search]").value).toBe("zzz");
  });

  it("puts the view in the URL, so a reload or a link opens it; back steps to the previous view", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    expect(location.hash).toBe("#/usecases");
    goTo("world");
    await flush();
    expect(location.hash).toBe("#/usecases/world");
    goTo("objects");
    await flush();
    expect(location.hash).toBe("#/usecases/data-objects");
    history.back();
    await new Promise((r) => setTimeout(r, 50));
    await flush();
    expect(selected()).toEqual(["world"]);
    $('[data-view="screens"]').click();
    await flush();
    expect(location.hash).toBe("");
  });

  it("Back and Forward across a tab switch never leave the Use Cases tab with a bare URL", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    goTo("personas");
    await flush();
    $('[data-view="screens"]').click(); // replaces the personas entry with the bare URL
    await flush();
    const settle = async () => {
      await new Promise((r) => setTimeout(r, 50));
      await flush();
    };
    history.back();
    await settle();
    expect($('[data-view="usecases"]').getAttribute("aria-pressed")).toBe("true");
    history.forward(); // the bare entry
    await settle();
    expect($('[data-view="usecases"]').getAttribute("aria-pressed")).toBe("true"); // still on screen, so also in the URL
    expect(location.hash).toMatch(/^#\/usecases/);
  });
});

describe("scale", () => {
  it("2,500 use cases: the list keeps a handful of rows in the DOM and asks the server for pages, never for everything", async () => {
    const groups = Array.from({ length: 25 }, (_, g) => `area-${String(g).padStart(2, "0")}/sub`);
    store = { personas, dimensions, objects, cases: Array.from({ length: 2500 }, (_, i) => caseOf(i, groups[i % 25])) };
    await import("./app.js");
    await flush();
    await openTab();
    expect($(".uc-result-text").textContent).toBe("2,500 use cases");
    expect($$("#usecases-view .uc-tree-window > *").length).toBeLessThan(40);
    expect($$("#usecases-view *").length).toBeLessThan(900); // the whole tab, detail included
    const requested = calls.filter((c) => c.tool === "list_use_cases").map((c) => c.body.limit ?? 50);
    expect(Math.max(...requested)).toBeLessThanOrEqual(100);
    const rowsFetched = calls.filter((c) => c.tool === "list_use_cases").reduce((sum, c) => sum + (c.body.limit ?? 50), 0);
    expect(rowsFetched).toBeLessThan(200);
  });
});
