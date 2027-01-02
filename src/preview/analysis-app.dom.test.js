// @vitest-environment jsdom
// CHR-1226 — the actual preview shell, routes and SSE connection against a fake daemon.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import html from "./index.html?raw";
import { findingsData, flow, mapping, note, project, stage } from "./analysis.test-helper.js";
import { installDialogStubs } from "./dialog-stub.test-helper.js";
import { baseBundle } from "./usecases.test-helper.js";

const body = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const $ = (selector) => document.querySelector(selector);
const tab = (view) => $(`[data-view="${view}"]`);
const rows = () => [...document.querySelectorAll("#analysis-view [data-finding]")].map((el) => el.dataset.finding);
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const route = "#/analysis/findings";
const otherProject = "/town-library";
let projects, sources, requests, changes, townChanges, listeners, documentListeners, cases;

function stubDaemon() {
  vi.stubGlobal("EventSource", class {
    constructor() { sources.push(this); }
    close() {}
  });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (s) => s });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (input, init) => {
    const { pathname, searchParams } = new URL(input, location.href);
    const json = (body) => Response.json(body);
    if (pathname === "/api/projects") return json(projects);
    if (pathname === "/api/analysis") {
      const root = searchParams.get("project");
      requests.push({ root, part: searchParams.get("part"), tag: new Headers(init?.headers).get("If-None-Match") });
      const data = searchParams.get("part") === "coverage"
        ? {
          revision: changes.revision, titles: changes.titles, groups: changes.groups, warnings: [],
          personas: [{ id: "reader", generated: false, use_cases: ["borrow"] }], dimensions: [],
        }
        : root === project ? changes : townChanges;
      return Response.json(data, { headers: { etag: `"${data.revision}"` } });
    }
    if (pathname === "/api/screens") return json({ screens: [] });
    if (pathname === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (pathname === "/api/mockups") return json({ mockups: [] });
    if (pathname === "/api/tags") return json({ tags: [] });
    if (pathname === "/api/flows") return json({ flows: [] });
    if (pathname === "/api/comments") return json({ comments: [] });
    if (pathname === "/api/tools/list_use_cases") return json({
      total: cases.length, use_cases: cases, personas: [], dimensions: [], data_objects: [],
      counts: { use_cases: cases.length, personas: 0, dimensions: 0, data_objects: 0 },
    });
    if (pathname === "/api/tools/get_use_case") {
      return json({ ...baseBundle, use_case: { ...baseBundle.use_case, id: "borrow", title: "Take a book home" } });
    }
    if (pathname === "/api/world") return json({ entities: [], relationship_types: [], constellations: [] });
    return json({});
  });
}

function emit(kind) {
  const name = { usecases: "cases/join", flows: "flows", screen: "catalog", component: "book-card", tokens: "tokens" }[kind];
  sources.at(-1).onmessage({ data: JSON.stringify({ type: "change", kind, name }) });
}

async function boot(hash = "") {
  history.replaceState(null, "", location.pathname + hash);
  await import("./app.js");
  await tick();
}

async function select(view) {
  const button = tab(view);
  expect(button, `${view} tab`).not.toBeNull();
  button.click();
  await tick();
}

async function traverse(direction) {
  history[direction]();
  // jsdom queues the history traversal and then the popstate delivery.
  await vi.advanceTimersToNextTimerAsync();
  await vi.advanceTimersToNextTimerAsync();
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  document.body.innerHTML = body;
  const memory = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => void memory.set(key, String(value)),
    removeItem: (key) => void memory.delete(key),
    get length() { return memory.size; },
    key: (i) => [...memory.keys()][i] ?? null,
    clear: () => memory.clear(),
  });
  projects = {
    active: project, recent: [],
    open: [{ root: project, name: "reading-circles" }, { root: otherProject, name: "town-library" }],
  };
  changes = findingsData([flow, stage]);
  townChanges = findingsData([note], { revision: "town" });
  requests = [];
  sources = [];
  cases = [];
  installDialogStubs();
  listeners = vi.spyOn(window, "addEventListener");
  documentListeners = vi.spyOn(document, "addEventListener");
  stubDaemon();
});

afterEach(() => {
  // A fresh app import must not inherit another preview's history or shortcut handlers.
  for (const [type, handler, options] of listeners.mock.calls) window.removeEventListener(type, handler, options);
  for (const [type, handler, options] of documentListeners.mock.calls) {
    if (type === "keydown") document.removeEventListener(type, handler, options);
  }
  history.replaceState(null, "", location.pathname);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Analysis in the preview", () => {
  it("places Analysis Beta after Use Cases, loads Findings on open and removes its route on exit", async () => {
    await boot();
    expect(requests).toEqual([]);
    const tabs = [...document.querySelectorAll("#view-tabs [data-view]")].map((el) => el.dataset.view);
    expect(tabs.slice(0, 5)).toEqual(["screens", "board", "design-system", "usecases", "analysis"]);
    expect(tab("analysis").textContent).toMatch(/Analysis.*Beta/s);
    expect($("#analysis-view").hidden).toBe(true);
    await select("analysis");
    expect(tab("analysis").getAttribute("aria-pressed")).toBe("true");
    expect($("#analysis-view").hidden).toBe(false);
    expect($("#screens-view").hidden).toBe(true);
    expect(location.hash).toBe(route);
    expect(requests).toEqual([{ root: project, part: "findings", tag: null }]);
    expect(rows()).toEqual([flow.id, stage.id]);
    await select("screens");
    expect(location.hash).toBe("");
    expect($("#analysis-view").hidden).toBe(true);
    expect($("#screens-view").hidden).toBe(false);
  });

  it("uses the project display name in the empty prompt, falling back to the folder only without a name", async () => {
    const skipped = ["plan", "screens", "flows", "journeys"].map((level) => ({ level, reason: "no_use_cases" }));
    changes = findingsData([], { skipped });
    townChanges = findingsData([], { skipped });
    projects.open[0].name = "";
    const prompt = () => $('[data-analysis-empty="no-use-cases"] code').textContent;
    await boot(route);
    expect(prompt()).toContain("reading-circles");

    projects = { active: otherProject, open: [{ root: otherProject, name: "Riverside Library" }], recent: [] };
    sources.at(-1).onmessage({ data: JSON.stringify({ type: "project-closed", root: project }) });
    await tick();
    if ($("#analysis-view").hidden) await select("analysis");
    expect(prompt()).toContain("Riverside Library");
    expect(prompt()).not.toContain("town-library");
  });

  it("restores a filtered Findings URL on reload and replaces it on a filter edit", async () => {
    await boot(route + "?q=book%2Ddetail&on_journey=1");
    expect(rows()).toEqual([flow.id]);
    expect(tab("analysis").getAttribute("aria-pressed")).toBe("true");
    const length = history.length;
    const search = $('[data-filter="q"]');
    expect(search.value).toBe("book-detail");
    search.value = "answer-late";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await tick(150);
    expect(rows()).toEqual([stage.id]);
    expect(history.length).toBe(length);
    expect(location.hash.split("?")[0]).toBe(route);
    expect(Object.fromEntries(new URLSearchParams(location.hash.split("?")[1]))).toEqual({ q: "answer-late", on_journey: "1" });
  });

  it("restores the corresponding filter and rows on Back and Forward", async () => {
    // Two existing history entries, as when following links to filtered findings.
    history.replaceState(null, "", route + "?q=catalog");
    history.pushState(null, "", route + "?q=late");
    await boot(location.hash);
    expect(rows()).toEqual([stage.id]);
    for (const [direction, q, finding] of [["back", "catalog", flow], ["forward", "late", stage]]) {
      await traverse(direction);
      expect(location.hash).toBe(route + "?q=" + q);
      expect($('[data-filter="q"]').value).toBe(q);
      expect(rows()).toEqual([finding.id]);
    }
  });

  it("loads unvisited Coverage on Back and updated Findings on Forward within Analysis", async () => {
    history.replaceState(null, "", "#/analysis/coverage");
    history.pushState(null, "", route);
    await boot(location.hash);
    expect(rows()).toEqual([flow.id, stage.id]);

    await traverse("back");
    expect(location.hash).toBe("#/analysis/coverage");
    expect.soft($('#analysis-view [data-row="persona:reader"]')?.textContent ?? "").toContain("Sam");

    changes = findingsData([mapping], { revision: "r2" });
    await traverse("forward");
    expect(location.hash).toBe(route);
    expect(rows()).toEqual([mapping.id]);
  });

  it("drops the old project's filters, etag and rows when the current project closes", async () => {
    await boot(route + "?q=catalog");
    expect(rows()).toEqual([flow.id]);
    projects = { active: otherProject, open: projects.open.slice(1), recent: [] };
    sources.at(-1).onmessage({ data: JSON.stringify({ type: "project-closed", root: project }) });
    await tick();
    if ($("#analysis-view").hidden) await select("analysis");
    expect(requests.at(-1)).toEqual({ root: otherProject, part: "findings", tag: null });
    expect(location.hash).toBe(route);
    expect(rows()).toEqual([note.id]);
    expect($('[data-filter="q"]').value).toBe("");
  });

  it("keeps the original tab behavior and Use Cases routes intact", async () => {
    await boot();
    for (const view of ["board", "design-system", "usecases", "screens"]) {
      await select(view);
      expect(tab(view).getAttribute("aria-pressed")).toBe("true");
      expect($(`#${view}-view`).hidden).toBe(false);
      expect(location.hash).toBe(view === "usecases" ? "#/usecases" : "");
      if (view === "usecases") {
        $("#uc-view-tab-personas").click();
        await tick();
        expect(location.hash).toBe("#/usecases/personas");
        await traverse("back");
        expect(location.hash).toBe("#/usecases");
        await traverse("forward");
        expect(location.hash).toBe("#/usecases/personas");
      }
    }
    expect(requests).toEqual([]);
  });
});

describe("the / shortcut", () => {
  function pressSlash(view) {
    tab(view).focus();
    tab(view).dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }));
  }

  it("focuses the search of Screens, Use Cases and Findings without changing the findings", async () => {
    await boot(route + "?q=catalog");
    const screenSearch = $("#screen-filter-input");
    const focused = vi.fn();
    screenSearch.addEventListener("focus", focused);
    pressSlash("analysis");
    expect.soft(document.activeElement).toBe($('[data-filter="q"]'));
    expect.soft(focused).not.toHaveBeenCalled();
    expect(location.hash).toBe(route + "?q=catalog");
    expect(rows()).toEqual([flow.id]);

    await select("screens");
    pressSlash("screens");
    expect(document.activeElement).toBe(screenSearch);
    await select("usecases");
    pressSlash("usecases");
    expect(document.activeElement).toBe($("#uc-list-card .uc-search-input"));
  });

  it("leaves focus and the folded Screens card alone when Analysis has no search", async () => {
    changes = findingsData([]);
    await boot();
    $("#sidebar-screens-collapse").click();
    await select("analysis");
    expect($('[data-filter="q"]')).toBeNull();
    expect($("#sidebar-screens").dataset.collapsed).toBe("true");
    pressSlash("analysis");
    expect($("#sidebar-screens").dataset.collapsed).toBe("true");
    expect(document.activeElement).toBe(tab("analysis"));
    expect(location.hash).toBe(route);
  });
});

describe("live analysis", () => {
  it.each(["usecases", "flows", "screen", "component", "tokens"])("refetches 300 ms after the last %s change with the current tag", async (kind) => {
    await boot();
    await select("analysis");
    requests.length = 0;
    changes = findingsData([note], { revision: "r2" });
    emit(kind);
    await tick(200);
    emit(kind);
    await tick(299);
    expect(requests).toEqual([]);
    await tick(1);
    expect(requests).toEqual([{ root: project, part: "findings", tag: '"r1"' }]);
    expect(rows()).toEqual([note.id]);
  });

  it("coalesces a mixed burst into a single refresh", async () => {
    await boot(route);
    expect(rows()).toHaveLength(2);
    requests.length = 0;
    emit("usecases");
    await tick(100);
    emit("flows");
    await tick(100);
    emit("screen");
    await tick(299);
    expect(requests).toEqual([]);
    await tick(1);
    expect(requests).toHaveLength(1);
  });

  it("stops pending refreshes on exit, ignores hidden changes and fetches again on return", async () => {
    await boot();
    await select("analysis");
    requests.length = 0;
    emit("screen");
    await select("screens");
    await tick(300);
    changes = findingsData([note], { revision: "r2" });
    for (const kind of ["usecases", "flows", "screen"]) emit(kind);
    await tick(300);
    expect(requests).toEqual([]);
    await select("analysis");
    expect(requests).toHaveLength(1);
    expect(rows()).toEqual([note.id]);
  });
});

describe("leaving Analysis for a finding's place", () => {
  const filtered = route + "?q=shelf";

  it("opens the step in Use Cases with one click and comes back to the filtered findings", async () => {
    cases = [{ id: "borrow", title: "Take a book home", status: "draft", steps: 3 }];
    changes = findingsData([mapping, note]);
    await boot(filtered);
    expect(rows()).toEqual([mapping.id]);
    $('[data-place="use_case:borrow/pick"]').click();
    await tick(50);
    expect($("#usecases-view").hidden).toBe(false);
    expect($("#analysis-view").hidden).toBe(true);
    expect(location.hash.startsWith("#/usecases")).toBe(true);
    expect($('#usecases-view [data-step="pick"]').getAttribute("aria-current")).toBe("step");
    await traverse("back");
    await tick(50);
    expect($("#analysis-view").hidden).toBe(false);
    expect($("#usecases-view").hidden).toBe(true);
    expect(location.hash).toBe(filtered);
    expect($('[data-filter="q"]').value).toBe("shelf");
    expect(rows()).toEqual([mapping.id]);
  });

  it("opens Use Cases from the empty state, and Back returns", async () => {
    changes = findingsData([], {
      skipped: ["plan", "screens", "flows", "journeys"].map((level) => ({ level, reason: "no_use_cases" })),
    });
    await boot(route);
    const button = [...document.querySelectorAll("#analysis-view button")].find((el) => el.textContent === "Open Use Cases");
    button.click();
    await tick(50);
    expect($("#usecases-view").hidden).toBe(false);
    expect(location.hash).toBe("#/usecases");
    await traverse("back");
    await tick(50);
    expect($("#analysis-view").hidden).toBe(false);
    expect(location.hash).toBe(route);
  });
});

describe("after the live connection was lost", () => {
  async function reconnect() {
    sources.at(-1).onopen();
    await tick();
    sources.at(-1).onerror();
    changes = findingsData([note], { revision: "r2" });
    sources.at(-1).onopen();
    await tick(300);
  }

  it("reads the findings again", async () => {
    await boot(route);
    requests.length = 0;
    await reconnect();
    expect(requests).toEqual([{ root: project, part: "findings", tag: '"r1"' }]);
    expect(rows()).toEqual([note.id]);
  });

  it("reads nothing while another tab is open", async () => {
    await boot(route);
    await select("screens");
    requests.length = 0;
    await reconnect();
    expect(requests).toEqual([]);
  });
});
