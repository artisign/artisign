// @vitest-environment jsdom
// CHR-1226 — the actual preview shell, routes and SSE connection against a fake daemon.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeModel } from "../analysis/engine.ts";
import { buildModel } from "../analysis/model.ts";
import { cost, coverage, graph } from "../http/analysis-parts.ts";
import { analysisSnapshot, screenStep } from "../tools/test-fixtures.ts";
import html from "./index.html?raw";
import { placeTarget } from "./analysis-findings-data.js";
import { circles, journeysResponse } from "./analysis-map.test-helper.js";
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
let projects, sources, requests, changes, listeners, cases, parts;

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
    if (pathname === "/api/journeys") {
      requests.push({ root: searchParams.get("project"), part: "journeys" });
      return json(parts.journeys ?? circles());
    }
    if (pathname === "/api/analysis") {
      const root = searchParams.get("project");
      const part = searchParams.get("part");
      requests.push({ root, part, tag: new Headers(init?.headers).get("If-None-Match") });
      const data = root === project ? parts[part] ?? changes : findingsData([note], { revision: "town" });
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
  const name = { usecases: "cases/join", flows: "flows", screen: "catalog" }[kind];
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
  parts = {};
  requests = [];
  sources = [];
  cases = [];
  installDialogStubs();
  listeners = vi.spyOn(window, "addEventListener");
  stubDaemon();
});

afterEach(() => {
  // A fresh app import must not inherit another preview's history handlers.
  for (const [type, handler, options] of listeners.mock.calls) window.removeEventListener(type, handler, options);
  history.replaceState(null, "", location.pathname);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Analysis in the preview", () => {
  it("places Analysis Beta after Use Cases, opens the Journey map, loads Findings when selected and removes its route on exit", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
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
    expect(location.hash).toBe("#/analysis");
    expect($('[data-analysis-view="journey"]').getAttribute("aria-selected")).toBe("true");
    expect($('[data-map-stage="answer-late"]')).not.toBeNull();
    // The map also reads findings for its marks. Count the Findings tab's own request.
    requests.length = 0;
    $('[data-analysis-view="findings"]').click();
    await tick();
    expect($('[data-analysis-view="findings"]').getAttribute("aria-selected")).toBe("true");
    expect(location.hash).toBe(route);
    expect(requests).toEqual([{ root: project, part: "findings", tag: null }]);
    expect(rows()).toEqual([flow.id, stage.id]);
    await select("screens");
    expect(location.hash).toBe("");
    expect($("#analysis-view").hidden).toBe(true);
    expect($("#screens-view").hidden).toBe(false);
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

describe("live analysis", () => {
  it.each(["usecases", "flows", "screen"])("refetches 300 ms after the last %s change with the current tag", async (kind) => {
    await boot(route);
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
    await boot(route);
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

// CHR-1246 — follow places through the real app, including the first load of the map.
describe("journey map navigation in Analysis", () => {
  const snapshot = analysisSnapshot({
    personas: [{ id: "host" }, { id: "reader", name: "Sam" }],
    screens: [{ name: "library" }],
    useCases: [
      { id: "borrow", title: "Take a book home", steps: [screenStep("desk"), screenStep("shelf")] },
      { id: "join", title: "Join the circle", steps: [screenStep("library")] },
    ],
    stages: [
      { id: "membership", title: "Sign up", use_case: "join" },
      { id: "pickup", title: "Collect the book", use_case: "borrow" },
      { id: "answer-late", title: "Say yes later" },
    ],
    journeys: [
      { id: "host", visits: [
        { id: "prepare", stage: "pickup", start: "self" },
        { id: "reply", stage: "answer-late", end: true },
      ] },
      // The second visit is unreachable so it gets its own place in Findings.
      { id: "reader", visits: [
        { id: "enter", stage: "membership", start: "self", end: true },
        { id: "collect", stage: "pickup", end: true },
      ] },
    ],
  });
  const model = buildModel(snapshot);
  const result = analyzeModel(model);
  const visitFindingId = "journey.unreachable_visit|journey:reader/collect";
  const journeys = journeysResponse({
    stages: snapshot.stages, journeys: snapshot.journeys,
    titles: { "persona:reader": "Sam", "use_case:join": "Join the circle", "use_case:borrow": "Take a book home" },
    findings: { "stage:answer-late": [stage.id], "journey:host/reply": [stage.id], "journey:reader/collect": [visitFindingId] },
  });
  const { titles, groups, revision, warnings } = journeys;
  const common = { titles, groups, revision, warnings };

  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    changes = findingsData(result.findings, common);
    parts = {
      journeys,
      cost: { ...common, ...cost({ snapshot, result }) },
      graph: { ...common, ...graph({ snapshot, model }) },
      coverage: { ...common, ...coverage({ snapshot, model }) },
    };
  });

  async function click(selector) {
    const button = $(selector);
    expect(button, selector).not.toBeNull();
    button.click();
    await tick();
  }

  function expectView(view) {
    expect($("#analysis-view").hidden).toBe(false);
    expect($('[data-analysis-view][aria-selected="true"]').dataset.analysisView).toBe(view);
  }

  function expectPanel(id) {
    expectView("journey");
    expect($("#analysis-map-panel:not([hidden])")?.dataset.stage).toBe(id);
    expect($("#analysis-map-panel [data-panel-heading]").textContent).toBe(titles[`stage:${id}`]);
  }

  const links = [
    { name: "stage finding", view: "findings", link: `[data-finding="${stage.id}"] [data-place="stage:answer-late"]`, id: "answer-late" },
    { name: "visit finding", view: "findings", link: `[data-finding="${visitFindingId}"] [data-place="journey:reader/collect"]`, id: "pickup" },
    { name: "journey name in Cost", view: "cost", link: '[data-row="journey:reader"] th :is(button, a)', id: "membership" },
  ];

  it.each(links)("opens the right panel from a $name before the map has loaded", async ({ view, link, id }) => {
    await boot(`#/analysis/${view}`);
    expect(requests.some((r) => r.part === "journeys")).toBe(false);
    await click(link);
    expectPanel(id);
  });

  it.each(links)("replaces an earlier selection from a $name", async ({ view, link, id }) => {
    const previous = id === "pickup" ? "membership" : "pickup";
    await boot(`#/analysis?stage=${previous}`);
    expectPanel(previous);
    await click(`[data-analysis-view="${view}"]`);
    await click(link);
    expectPanel(id);
  });

  it.each([
    ["stage=answer-late", "answer-late"],
    ["visit=reader%2Fcollect", "pickup"],
    ["view=split&visit=reader%2Fcollect", "pickup"],
    ["visit=reader", "membership"],
  ])("opens the selected panel on page load at #/analysis?%s", async (query, id) => {
    await boot("#/analysis?" + query);
    expectPanel(id);
    if (query.startsWith("view=split")) {
      expect($('[data-map-visit][tabindex="0"]')?.dataset.mapVisit).toBe("journey:reader/collect");
    }
  });

  it("opens the graph focused on the stage's use case via Show in the graph", async () => {
    await boot("#/analysis?stage=membership");
    await click('#analysis-map-panel [data-action="show-in-graph"]');
    expectView("graph");
    expect($('[data-graph-node][data-role="focus"]')?.dataset.graphNode).toBe("use_case:join");
    expect(decodeURIComponent(location.hash)).toBe("#/analysis/graph?focus=use_case:join");
  });

  it("leads from the map without journeys to the findings that are there", async () => {
    parts.journeys = journeysResponse({ stages: [], journeys: [], titles: { "use_case:borrow": "Take a book home" } });
    await boot("#/analysis");
    const empty = $('[data-analysis-empty="no-journeys"]');
    expect(empty).not.toBeNull();
    const show = empty.querySelector('[data-action="show-findings"]');
    expect(show.textContent).toMatch(/^Show \d+ findings?$/);
    show.click();
    await tick();
    expectView("findings");
    expect(location.hash).toBe(route);
    expect(rows()).not.toHaveLength(0);
    expect(show.textContent).toContain(`Show ${rows().length} finding`);
  });

  it("reloads filtered Findings on Back and the selected stage on Forward", async () => {
    const filtered = route + "?q=answer-late";
    // Two different selections keep a stale panel from passing for a restored one.
    history.replaceState(null, "", "#/analysis?stage=pickup");
    history.pushState(null, "", filtered);
    await boot(filtered);
    await click('[data-place="stage:answer-late"]');
    expectPanel("answer-late");
    requests.length = 0;
    await traverse("back");
    expectView("findings");
    expect(requests).toContainEqual(expect.objectContaining({ root: project, part: "findings" }));
    expect(location.hash).toBe(filtered);
    expect(rows()).toEqual([stage.id]);
    await traverse("back");
    expectPanel("pickup");
    await traverse("forward");
    expectView("findings");
    expect(rows()).toEqual([stage.id]);
    requests.length = 0;
    await traverse("forward");
    expect(requests).toContainEqual(expect.objectContaining({ root: project, part: "journeys" }));
    expectPanel("answer-late");
    expect(location.hash).toBe("#/analysis?stage=answer-late");
  });

  it("starts with the cardless map and wires dragging for every view that supplies a card", async () => {
    // Only Findings supplies a card today. Give a second view a grip to catch wiring just the first.
    const { TABLE_VIEW_FACTORIES } = await import("./analysis-adapters.js");
    const createCoverage = TABLE_VIEW_FACTORIES.coverage;
    const cardEl = document.createElement("aside");
    const gripEl = document.createElement("button");
    cardEl.append(gripEl);
    vi.spyOn(TABLE_VIEW_FACTORIES, "coverage").mockImplementation((options) => {
      const view = createCoverage(options);
      const el = document.createElement("div");
      el.append(cardEl, view.el);
      return { ...view, el, card: { cardEl, gripEl } };
    });

    await boot("#/analysis");
    expectView("journey");
    expect($('[data-map-stage="membership"]')).not.toBeNull();
    await click('[data-analysis-view="findings"]');
    const filters = $('[data-filter="q"]').closest("aside");
    drag(filters, filters.querySelector('[aria-label*="handle"]'));
    await click('[data-analysis-view="coverage"]');
    drag(cardEl, gripEl);

    function drag(card, grip) {
      expect(card.isConnected).toBe(true);
      const start = card.style.left;
      grip.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 10 }));
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 110 }));
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 110 }));
      expect(card.style.left).not.toBe(start);
    }
  });

  it.each([
    ["stage:answer-late", "answer-late"],
    ["journey:reader", "membership"],
  ])("opens the map when Coverage sends the place %s", async (ref, id) => {
    // Coverage has no journey chip yet. Exercise the onGo supplied to the mounted view.
    const tables = await import("./analysis-tables.js");
    const coverageView = vi.spyOn(tables, "createCoverageView");
    await boot("#/analysis/coverage");
    expectView("coverage");
    coverageView.mock.calls[0][0].onGo(placeTarget(ref));
    await tick();
    expectPanel(id);
  });
});
