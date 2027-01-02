// @vitest-environment jsdom
// CHR-1226 — the actual preview shell, routes and SSE connection against a fake daemon.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeModel } from "../analysis/engine.ts";
import { buildModel } from "../analysis/model.ts";
import { cost, coverage, graph, lifecycle } from "../http/analysis-parts.ts";
import { analysisSnapshot, screenStep } from "../tools/test-fixtures.ts";
import html from "./index.html?raw";
import { placeTarget } from "./analysis-findings-data.js";
import { circles, journeysResponse, line } from "./analysis-map.test-helper.js";
import { findingsData, flow, mapping, note, project, stage } from "./analysis.test-helper.js";
import { installDialogStubs, makeNativePopover } from "./dialog-stub.test-helper.js";
import { baseBundle } from "./usecases.test-helper.js";

const body = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const $ = (selector) => document.querySelector(selector);
const tab = (view) => $(`[data-view="${view}"]`);
const rows = () => [...document.querySelectorAll("#analysis-view [data-finding]")].map((el) => el.dataset.finding);
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const route = "#/analysis/findings";
const otherProject = "/town-library";
let projects, sources, requests, changes, townChanges, listeners, documentListeners, cases, parts;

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
      if (parts.journeysFail) return Response.json({ message: "boom" }, { status: 500 });
      return json(parts.journeys ?? circles());
    }
    if (pathname === "/api/analysis") {
      const root = searchParams.get("project");
      const part = searchParams.get("part");
      requests.push({ root, part, tag: new Headers(init?.headers).get("If-None-Match") });
      const data = part === "coverage" && !parts.coverage
        ? {
          revision: changes.revision, titles: changes.titles, groups: changes.groups, warnings: [],
          personas: [{ id: "reader", generated: false, use_cases: ["borrow"] }], dimensions: [],
        }
        : root === project ? parts[part] ?? changes : townChanges;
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
  parts = {};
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
      // Use Cases reads the findings for its own marks; no other tab asks for the analysis.
      if (view !== "usecases") expect(requests).toEqual([]);
      else expect(requests.map(({ part }) => part)).toEqual(requests.map(() => "findings"));
      requests.length = 0;
    }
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
    // Findings, not the journey map the tab opens with: it is the view without a search field here.
    await boot(route);
    await select("screens");
    $("#sidebar-screens-collapse").click();
    await select("analysis");
    expect($('[data-analysis-view="findings"]').getAttribute("aria-selected")).toBe("true");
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

  it("keeps the switch's split mode in the URL when following a finding without a mode", async () => {
    await boot("#/analysis");
    await click('[data-map-mode="split"]');
    expect(location.hash).toBe("#/analysis?view=split");
    await click('[data-analysis-view="findings"]');
    await click('[data-place="stage:answer-late"]');
    expectPanel("answer-late");
    expect.soft($('[data-map-mode="split"]').getAttribute("aria-pressed")).toBe("true");
    expect(new URLSearchParams(location.hash.split("?")[1]).get("view")).toBe("split");
  });

  it("leaves the map and its open panel untouched on a live update answered with 304", async () => {
    const daemon = fetch;
    const revalidated = [];
    vi.stubGlobal("fetch", async (input, init) => {
      const { pathname, searchParams } = new URL(input, location.href);
      if (!["/api/journeys", "/api/analysis"].includes(pathname)) return daemon(input, init);
      const part = searchParams.get("part") ?? "journeys";
      const tag = `"${part}-1"`;
      if (new Headers(init?.headers).get("If-None-Match") === tag) {
        revalidated.push(part);
        return new Response(null, { status: 304 });
      }
      const response = await daemon(input, init);
      response.headers.set("etag", tag);
      return response;
    });
    await boot("#/analysis?stage=pickup");
    expectPanel("pickup");
    const next = $('#analysis-map-panel [data-action="next"]');
    next.focus();
    expect(document.activeElement).toBe(next);
    let mutations = 0;
    const observer = new MutationObserver((records) => { mutations += records.length; });
    for (const selector of ["[data-map-viewport]", "[data-map-strip]", "#analysis-map-panel", "[data-map-summary]"]) {
      observer.observe($(selector), { childList: true, subtree: true, characterData: true });
    }
    emit("usecases");
    await tick(300);
    observer.disconnect();
    expect(revalidated).toEqual(expect.arrayContaining(["journeys", "findings"]));
    expect.soft(document.activeElement === next).toBe(true);
    expect(mutations).toBe(0);
  });

  it.each([
    ["coverage", "#coverage-tool-toggle"],
    ["drawer", '#usecases-view [data-step="pick"]'],
  ])("releases the map's fold but preserves the Use Cases %s fold when hiding Analysis again", async (owner, selector) => {
    cases = [{ id: "borrow", title: "Take a book home", status: "draft", steps: 3 }];
    const folded = () => $("#agent-bar").dataset.collapsed;
    await boot("#/analysis?stage=pickup");
    expect(folded()).toBe("true");
    await select("usecases");
    expect(folded()).toBe("false");
    await click(selector);
    expect($("#tool-panel").dataset.panel).toBe(owner);
    expect(folded()).toBe("true");
    // Reselecting the current tab hides Analysis again while the wide panel is still open.
    await select("usecases");
    expect($("#tool-panel").dataset.panel).toBe(owner);
    expect(folded()).toBe("true");
  });

  it.each(["a finding", "Back", "Forward"])("pans a previously loaded map beside the panel on following %s", async (source) => {
    // The last stage sits inside the viewport but behind the panel at the original pan.
    const ids = ["register", "create-circle", "plan-sessions", "ask-volunteers", "pickup"];
    const host = line("host", [...ids, "answer-late"]);
    host.visits.at(-1).id = "reply";
    parts.journeys = journeysResponse({
      stages: [...ids.map((id) => ({ id, use_case: id })), { id: "answer-late", title: titles["stage:answer-late"] }],
      journeys: [host],
      findings: { "stage:answer-late": [stage.id], "journey:host/reply": [stage.id] },
    });
    await boot("#/analysis");
    const viewport = $("[data-map-viewport]");
    const panel = $("#analysis-map-panel");
    // As in the browser, detached views have no dimensions.
    Object.defineProperties(viewport, {
      clientWidth: { get: () => viewport.isConnected ? 1000 : 0 },
      clientHeight: { get: () => viewport.isConnected ? 700 : 0 },
    });
    Object.defineProperty(panel, "offsetWidth", { get: () => panel.isConnected && !panel.hidden ? 452 : 0 });
    const centre = () => Number(viewport.dataset.panX) +
      Number($('[data-map-stage="answer-late"]').dataset.x) * Number(viewport.dataset.zoom);
    const target = "#/analysis?stage=answer-late";
    expect(centre()).toBeGreaterThan(1000 - 452);
    expect(centre()).toBeLessThan(1000);
    if (source === "Back") history.replaceState(null, "", target);
    await click('[data-analysis-view="findings"]');
    if (source === "a finding") await click('[data-place="stage:answer-late"]');
    else if (source === "Back") await traverse("back");
    else {
      history.pushState(null, "", target);
      await traverse("back");
      await traverse("forward");
    }
    expectPanel("answer-late");
    expect(centre()).toBeGreaterThan(0);
    expect(centre()).toBeLessThan(viewport.clientWidth - panel.offsetWidth);
  });

  describe("project name in the prompts (34)", () => {
    const NAME = "Circles of the library";
    const copied = () => navigator.clipboard.writeText.mock.calls.at(-1)?.[0];

    beforeEach(() => {
      projects.open[0].name = NAME;
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: vi.fn(async () => {}) },
        configurable: true,
      });
    });

    it.each([
      ["a stage without a use case", "#/analysis?stage=answer-late", null, "#analysis-map-panel"],
      [
        "the empty state without journeys",
        "#/analysis",
        () =>
          journeysResponse({ stages: [], journeys: [], titles: { "use_case:borrow": "Take a book home" } }),
        '[data-analysis-empty="no-journeys"]',
      ],
      [
        "the empty state without use cases",
        "#/analysis",
        () => journeysResponse({ stages: [], journeys: [] }),
        '[data-analysis-empty="no-use-cases"]',
      ],
    ])("uses the display name for %s", async (_name, hash, data, where) => {
      if (data) parts.journeys = data();
      await boot(hash);
      await click(`${where} [data-action="copy-prompt"]`);
      expect(copied()).toMatch(new RegExp(` (in|for) ${NAME}$`));
    });

    it("uses the display name in the off-journey prompt", async () => {
      changes = findingsData(
        [
          {
            id: "journey.off_journey.use_case|use_case:borrow",
            check: "journey.off_journey.use_case",
            severity: "gap",
            refs: ["use_case:borrow"],
            related: [],
            message: "m",
          },
        ],
        common,
      );
      await boot("#/analysis");
      await click('[data-action="show-off-journey"]');
      await click('#analysis-map-off [data-action="copy-prompt"]');
      expect(copied()).toMatch(new RegExp(` (in|for) ${NAME}$`));
    });
  });

  it("says that the journeys could not be read again and keeps the map (36)", async () => {
    const notice = () => $("#analysis-view .an-journey .an-page-notice:not([hidden])");
    await boot("#/analysis");
    parts.journeysFail = true;
    emit("usecases");
    await tick(300);
    expect($("[data-map-stage]")).not.toBeNull();
    expect(notice()?.getAttribute("role")).toBe("alert");
    expect(notice().textContent).toContain("boom");
    parts.journeysFail = false;
    emit("usecases");
    await tick(300);
    expect(notice()).toBeNull();
  });

  it("counts journeys on the tab after first load and each live update without leaving the map", async () => {
    const count = () => $('[data-analysis-view="journey"] .uc-view-tab-count').textContent;
    await boot("#/analysis");
    expectView("journey");
    expect.soft(count()).toBe("2");
    for (const data of [circles({ revision: "r2" }), { ...journeys, revision: "r3" }]) {
      parts.journeys = data;
      emit("usecases");
      await tick(300);
      expectView("journey");
      expect($("[data-map-summary]").textContent).toContain(`${data.journeys.length} journeys`);
      expect.soft(count()).toBe(String(data.journeys.length));
    }
  });

  describe("Key to the marks", () => {
    const tool = () => $("#tool-bar-tools button.tool-btn#analysis-key-toggle:not([hidden])");
    const tools = () => [...document.querySelectorAll("#tool-bar-tools .tool-btn:not([hidden])")];
    const key = () => $("#analysis-key");
    const commonGroups = ["findings", "validation"];
    const mapGroups = [...commonGroups, "lines", "stages"];
    const press = (name) => document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
    );

    // Install before boot for shell markup, or on first use for a dynamically mounted key.
    let initial, native;
    beforeEach(() => {
      initial = key();
      if (initial) native = makeNativePopover(initial);
    });

    async function openKey() {
      expect(tool(), "Key to the marks tool on " + location.hash).not.toBeNull();
      expect(document.querySelectorAll("#analysis-key")).toHaveLength(1);
      expect(key().hasAttribute("popover")).toBe(true);
      const popover = initial === key() ? native : makeNativePopover(key());
      expect(popover.isOpen()).toBe(false);
      expect(tool().getAttribute("aria-expanded")).toBe("false");
      await click("#analysis-key-toggle");
      expect(popover.isOpen()).toBe(true);
      expect(tool().getAttribute("aria-expanded")).toBe("true");
      return popover;
    }

    function expectGroups(expected) {
      expect(key().matches(":popover-open")).toBe(true);
      const groups = [...key().querySelectorAll("[data-key-group]")].filter((el) => !el.closest("[hidden]"));
      expect(groups.map((el) => el.dataset.keyGroup).sort()).toEqual([...expected].sort());
    }

    it("adds the last tool only on Analysis, greys every other tool and includes the key in roving focus", async () => {
      await boot();
      expect(tool()).toBeNull();
      await select("analysis");
      const button = tool();
      expect(button, "Key to the marks button").not.toBeNull();
      expect(tools().at(-1)).toBe(button);
      expect(button.getAttribute("aria-label")).toBe("Key to the marks");
      expect(button.dataset.tooltip).toBe("Key to the marks");
      expect(button.getAttribute("aria-controls")).toBe("analysis-key");
      expect(button.disabled).toBe(false);
      expect(button.getAttribute("aria-disabled")).not.toBe("true");
      const others = tools().slice(0, -1);
      expect(others.map((el) => el.id)).toEqual(expect.arrayContaining([
        "comment-mode-toggle", "inspect-mode-toggle", "flow-mode-toggle",
        "notes-tool-toggle", "comments-tool-toggle", "coverage-tool-toggle",
      ]));
      for (const other of others) expect(other.getAttribute("aria-disabled"), other.id).toBe("true");
      others[0].focus();
      press("End");
      expect(document.activeElement).toBe(button);
      expect(tools().filter((el) => el.tabIndex === 0)).toEqual([button]);
      for (const view of ["screens", "board", "design-system", "usecases"]) {
        await select(view);
        expect(tool(), view).toBeNull();
      }
    });

    it.each(["Escape", "outside click", "button"])("closes the native key by %s and restores focus to its tool", async (how) => {
      await boot("#/analysis");
      const popover = await openKey();
      // Start away from the trigger so a missing focus return cannot pass.
      tab("analysis").focus();
      expect(popover.isOpen()).toBe(true);
      if (how === "button") tool().click();
      if (how === "Escape" && press("Escape") && key().getAttribute("popover") !== "manual") {
        popover.lightDismiss();
      }
      if (how === "outside click") {
        document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        document.body.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
        if (key().getAttribute("popover") !== "manual") popover.lightDismiss();
        document.body.click();
      }
      await tick();
      expect(popover.isOpen()).toBe(false);
      expect(tool().getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(tool());
    });

    it.each([
      ["journey", "", mapGroups],
      ["journey", "?view=split", mapGroups],
      ["findings", "/findings", commonGroups],
      ["coverage", "/coverage", commonGroups],
      ["objects", "/data-objects", commonGroups],
      ["cost", "/cost", commonGroups],
      ["graph", "/graph", commonGroups],
    ])("opens with the groups for %s at #/analysis%s", async (view, suffix, groups) => {
      parts.lifecycle = { ...common, ...lifecycle({ snapshot, model }) };
      await boot("#/analysis" + suffix);
      expectView(view);
      await openKey();
      expectGroups(groups);
    });

    it("updates the open key in both directions when the Analysis view changes", async () => {
      // History changes the view without an outside pointer press dismissing the popover.
      history.replaceState(null, "", route);
      history.pushState(null, "", "#/analysis");
      await boot(location.hash);
      const popover = await openKey();
      expectGroups(mapGroups);
      await traverse("back");
      expectView("findings");
      expectGroups(commonGroups);
      await traverse("forward");
      expectView("journey");
      expectGroups(mapGroups);
      expect(popover.isOpen()).toBe(true);
    });

    it("closes the key when leaving Analysis and returns with it closed", async () => {
      await boot("#/analysis");
      const popover = await openKey();
      await select("screens");
      expect(popover.isOpen()).toBe(false);
      expect(tool()).toBeNull();
      await select("analysis");
      expect(tool().getAttribute("aria-expanded")).toBe("false");
    });

    function readMark(selector, station = "[data-map-stage]") {
      const mark = $(`${station} ${selector}`);
      expect(mark, selector).not.toBeNull();
      const word = mark.getAttribute("aria-label").replace(/^\d+\s+/, "");
      const icon = mark.querySelector('[aria-hidden="true"]').textContent;
      return { word, icon };
    }

    function expectMarks(group, marks) {
      const legend = key().querySelector(`[data-key-group="${group}"]`);
      const icons = [...legend.querySelectorAll('[aria-hidden="true"]')];
      for (const { word, icon } of marks) {
        // Match the word beside this icon, so swapping two captions cannot pass.
        const sample = icons.find((el) => el.textContent === icon);
        expect(sample, `${group}: ${icon}`).toBeDefined();
        let entry = sample.parentElement;
        while (entry !== legend && !entry.textContent.replace(icon, "").trim()) entry = entry.parentElement;
        const caption = entry.textContent.replace(icon, "").trim().toLowerCase();
        if (group === "stages") expect(caption, icon).toContain(word.toLowerCase());
        else expect(caption, icon).toBe(word.toLowerCase());
      }
    }

    it("uses the words and icons of all three finding marks", async () => {
      changes = findingsData([...result.findings, { ...note, severity: "hint" }], common);
      await boot("#/analysis");
      const marks = ["inconsistency", "gap", "hint"].map((severity) => readMark(`[data-map-mark="${severity}"]`));
      await openKey();
      expectMarks("findings", marks);
    });

    it("uses the stage and validation marks' own words and icons", async () => {
      const checked = (status, passed = 0) => ({ status, counts: { passed, total: 2 } });
      parts.journeys = circles({ validation: {
        "stage:install": checked("pass", 2),
        "stage:register": checked("partial", 1),
        "stage:create-circle": checked("fail"),
        "stage:plan-sessions": checked("blocked"),
        "stage:ask-volunteers": checked("stale"),
        "stage:session-covered": checked("open"),
      } });
      await boot("#/analysis");
      const stages = [readMark('[data-map-mark="first-value"]'), readMark("[data-map-joint]")];
      const validation = Object.keys(parts.journeys.validation).map((ref) =>
        readMark('[data-map-mark="validation"]', `[data-map-stage="${ref.slice("stage:".length)}"]`),
      );
      expect(validation.map((mark) => mark.word)).toEqual(expect.arrayContaining(["Outdated", "Not validated"]));
      await openKey();
      expectMarks("stages", stages);
      expectMarks("validation", validation);
    });
  });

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
