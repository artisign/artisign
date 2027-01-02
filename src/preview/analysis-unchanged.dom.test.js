// @vitest-environment jsdom
// CHR-1226 — "not modified" means the daemon has nothing new, not that every view has drawn what it last sent.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { numberedIds } from "../tools/test-fixtures.ts";
import { createAnalysisView } from "./analysis.js";
import { analysisFromRoute } from "./analysis-route.js";
import { circles } from "./analysis-map.test-helper.js";
import { destinations, findingsData, flow, note, project, resetScrollOnMove, stage } from "./analysis.test-helper.js";

const noCosts = {
  revision: "r1", metrics: { use_cases: [], families: [], journeys: [] }, frequency: {}, limits: { frequent_steps: 5 }, factors: {},
  titles: {}, groups: {}, warnings: [],
};
let root, view, findings, parts, onGo, onRoute, projectName;
const tab = (id) => root.querySelector(`[data-analysis-view="${id}"]`);
const row = (ref) => root.querySelector(`[data-row="${ref}"]`);
const rows = () => [...root.querySelectorAll("[data-finding]")].map((el) => el.dataset.finding);
const tick = () => vi.advanceTimersByTimeAsync(0);
const open = async (id) => {
  tab(id).click();
  await tick();
};

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("CSS", { escape: (s) => s });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  root = document.createElement("div");
  document.body.replaceChildren(root);
  findings = findingsData([flow, stage], { revision: "r1" });
  const common = { revision: "r1", titles: findings.titles, groups: findings.groups, warnings: [] };
  parts = {
    cost: noCosts,
    coverage: {
      ...common,
      personas: ["reader", "volunteer"].map((id) => ({ id, generated: false, use_cases: ["join"] })),
      dimensions: ["membership", ...numberedIds("format", 8)].map((id) => ({
        id, scope: "personas", values: [{ id: "child", use_cases: [], any: [] }],
      })),
    },
    lifecycle: {
      ...common,
      data_objects: ["loan", "note"].map((id) => ({
        id, create: ["borrow"], read: [], update: [], delete: [], unknown: [],
      })),
    },
    graph: { ...common, nodes: [{ ref: "use_case:join", title: "Enter a reading circle" }], edges: [] },
  };
  const fetchAnalysis = vi.fn(async (_root, part, tag) => {
    const data = part === "findings" ? findings : await parts[part];
    const etag = `"${data.revision}"`;
    return tag === etag ? { ok: true, notModified: true } : { ok: true, data: structuredClone(data), etag };
  });
  // The journey map, the first tab, loads its own data from the daemon and keeps its mode in the prefs.
  vi.stubGlobal("fetch", async (input) => {
    const { pathname, searchParams } = new URL(input, location.href);
    if (pathname === "/api/journeys") return Response.json(circles());
    if (pathname === "/api/comments") return Response.json({ comments: [] });
    return Response.json(searchParams.get("part") === "graph" ? parts.graph : findings);
  });
  const stored = new Map();
  const prefs = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  onGo = vi.fn();
  onRoute = vi.fn();
  projectName = "reading-circles";
  view = createAnalysisView({
    rootEl: root, project: () => project, projectName: () => projectName, api: { fetchAnalysis }, onGo, onRoute, prefs,
  });
  view.setView("findings");
  await view.show();
});

afterEach(() => {
  view.hide();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("shows the findings another view has fetched meanwhile, though the daemon answers not modified", async () => {
  expect(rows()).toEqual([flow.id, stage.id]);
  await open("cost");
  findings = findingsData([note], { revision: "r2" });
  await view.refresh();
  await open("findings");
  expect(rows()).toEqual([note.id]);
});

it("leaves a view alone that has drawn the last answer", async () => {
  const first = root.querySelector("[data-finding]");
  await open("cost");
  await open("findings");
  expect(root.querySelector("[data-finding]")).toBe(first);
});

function libraryCases(revision, hasCase) {
  const titles = { "screen:catalog": "catalog" };
  if (hasCase) Object.assign(titles, { "use_case:borrow": "Take a book home", "persona:reader": "Sam", "data_object:loan": "Loan" });
  const common = { revision, titles, groups: {}, warnings: [] };
  const skipped = hasCase ? [] : ["plan", "screens", "flows", "journeys"].map((level) => ({ level, reason: "no_use_cases" }));
  findings = findingsData([], { ...common, skipped });
  const nodes = [{ ref: "screen:catalog", title: "catalog" }];
  if (hasCase) nodes.push({ ref: "use_case:borrow", title: titles["use_case:borrow"] });
  parts = {
    coverage: { ...common, personas: hasCase ? [{ id: "reader", generated: false, use_cases: ["borrow"] }] : [], dimensions: [] },
    lifecycle: {
      ...common,
      data_objects: hasCase ? [{ id: "loan", create: ["borrow"], read: [], update: [], delete: [], unknown: [] }] : [],
    },
    cost: {
      ...noCosts, ...common,
      metrics: { ...noCosts.metrics, use_cases: hasCase ? [{ id: "borrow", user_steps: 1, entry_depth: null, weighted_cost: null }] : [] },
    },
    graph: { ...common, families: {}, edges: [], nodes },
  };
}

it.each([
  ["coverage", '[data-row="persona:reader"]'],
  ["objects", '[data-row="data_object:loan"]'],
  ["cost", '[data-row="use_case:borrow"]'],
  ["graph", '[data-graph-node="use_case:borrow"]'],
])("shows the Findings prompt in %s until the first case and again after the last is deleted", async (id, content) => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const state = () => root.querySelector('[data-analysis-empty="no-use-cases"]');
  const words = (el) => {
    const copy = el.cloneNode(true);
    for (const other of copy.querySelectorAll('[role="tablist"], [hidden], [aria-hidden="true"]')) other.remove();
    return copy.textContent.replace(/\s+/g, " ").trim();
  };
  libraryCases("r2", false);
  await view.refresh();
  const message = words(state());
  const prompt = state().querySelector("code").textContent;
  expect(prompt).toContain("reading-circles");

  async function expectEmpty() {
    expect(view.view()).toBe(id);
    expect.soft(state()).not.toBeNull();
    expect.soft(words(root)).toBe(message);
    expect.soft(root.querySelectorAll("table, [data-graph-search], [data-graph-node]")).toHaveLength(0);
    if (!state()) return;
    expect(words(state())).toBe(message);
    expect(state().querySelector("code").textContent).toBe(prompt);
    writeText.mockClear();
    state().querySelector('[aria-label="Copy the prompt"]').click();
    await tick();
    expect(writeText.mock.calls).toEqual([[prompt]]);
  }

  await open(id);
  await expectEmpty();
  libraryCases("r3", true);
  await view.refresh();
  expect(state()).toBeNull();
  expect(root.querySelector(content)).not.toBeNull();
  libraryCases("r4", false);
  await view.refresh();
  await expectEmpty();
});

function selectRoute(hash) {
  const route = analysisFromRoute(hash);
  view.setView(route.view, route.filters);
}

it("restores the latest Coverage rows on Back after an update arrived while leaving it", async () => {
  await open("coverage");
  expect(row("persona:reader").textContent).toContain("Sam");
  const updated = {
    ...parts.coverage, revision: "r2", titles: { ...findings.titles, "persona:reader": "Library member" },
  };
  const pending = Promise.withResolvers();
  parts.coverage = pending.promise;
  const refresh = view.refresh();
  selectRoute("#/analysis/cost");
  pending.resolve(updated);
  await refresh;
  await view.refresh();

  selectRoute("#/analysis/coverage");
  await view.refresh();
  expect(row("persona:reader")?.textContent ?? "").toContain("Library member");
});

it("keeps a late Coverage answer out of Cost and draws all of Coverage on return", async () => {
  const pending = Promise.withResolvers();
  const coverage = parts.coverage;
  parts.coverage = pending.promise;
  await open("coverage");
  selectRoute("#/analysis/cost");
  pending.resolve(coverage);
  await tick();
  expect(view.view()).toBe("cost");
  expect(row("persona:reader")).toBeNull();
  await open("coverage");
  expect([...root.querySelectorAll("[data-row]")].map((el) => el.dataset.row)).toEqual(
    expect.arrayContaining(["persona:reader", "persona:volunteer"]),
  );
});

it("finishes a late table refresh safely when the restored view already has findings", async () => {
  await open("objects");
  const pending = Promise.withResolvers();
  const updated = {
    ...parts.lifecycle, revision: "r2", titles: { ...findings.titles, "data_object:loan": "Book loan" },
  };
  parts.lifecycle = pending.promise;
  const refresh = view.refresh();
  selectRoute("#/analysis/findings");
  pending.resolve(updated);
  await refresh;
  expect(rows()).toEqual([flow.id, stage.id]);
  await open("objects");
  expect(row("data_object:loan").textContent).toContain("Book loan");
});

it.each([
  ["findings", "ArrowRight", "coverage", '[data-row="persona:reader"]'],
  ["objects", "ArrowLeft", "coverage", '[data-row="persona:reader"]'],
  ["coverage", "Home", "journey", "[data-map-stage]"],
  ["coverage", "End", "graph", "[data-graph-search]"],
  ["graph", "ArrowRight", "journey", "[data-map-stage]"],
  ["findings", "ArrowLeft", "journey", "[data-map-stage]"],
  ["journey", "ArrowLeft", "graph", "[data-graph-search]"],
])("from %s, %s focuses and opens %s as the only tab stop", async (from, key, to, content) => {
  await open(from);
  onRoute.mockClear();
  tab(from).focus();
  tab(from).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  await tick();
  expect(view.view()).toBe(to);
  expect(document.activeElement).toBe(tab(to));
  expect(tab(to).getAttribute("aria-selected")).toBe("true");
  expect([...root.querySelectorAll("[data-analysis-view]")].filter((el) => el.tabIndex === 0)).toEqual([tab(to)]);
  // The journey map reads its answers over several turns.
  await vi.waitFor(() => expect(root.querySelector(content)).not.toBeNull());
  const pushes = onRoute.mock.calls.filter(([, options]) => !options.replace);
  // The first tab has the route of Analysis itself.
  expect(pushes.map(([hash]) => hash.split("?")[0])).toEqual([to === "journey" ? "#/analysis" : `#/analysis/${to}`]);
});

it("restores the scroll position and visible rows of a long Coverage grid after a tab switch", async () => {
  parts.coverage.personas = numberedIds("reader", 150).map((id) => ({ id, generated: false, use_cases: ["join"] }));
  parts.coverage.dimensions = [];
  // Give jsdom uniform rows and a table body that moves with the scroller.
  const height = 40;
  const tableHeight = (parts.coverage.personas.length + 1) * height;
  const bottom = tableHeight - window.innerHeight;
  vi.spyOn(HTMLTableRowElement.prototype, "offsetHeight", "get").mockReturnValue(height);
  vi.spyOn(HTMLTableSectionElement.prototype, "getBoundingClientRect").mockImplementation(function () {
    return new DOMRect(0, -(this.closest("[data-scroll]")?.scrollTop ?? 0), 400, tableHeight);
  });
  await open("coverage");
  vi.advanceTimersToNextFrame();
  const grid = root.querySelector("[data-scroll]");
  expect(row("persona:reader-149")).toBeNull();
  grid.scrollTop = bottom;
  grid.dispatchEvent(new Event("scroll"));
  vi.advanceTimersToNextFrame();
  expect(row("persona:reader-149")).not.toBeNull();

  // The final scroll event may be drawn after the scroller lost its layout on detach.
  grid.dispatchEvent(new Event("scroll"));
  await open("cost");
  if (!grid.isConnected) grid.scrollTop = 0;
  vi.advanceTimersToNextFrame();
  await open("coverage");
  vi.advanceTimersToNextFrame();
  expect.soft(root.querySelector("[data-scroll]").scrollTop).toBe(bottom);
  expect(row("persona:reader-149")).not.toBeNull();
});

it.each(destinations.filter(([, target]) => ["coverage", "objects"].includes(target.section)))(
  "opens the exact place %s from Findings, including on an unchanged response",
  async (ref, target, finding) => {
    findings = findingsData([finding], { revision: "r2" });
    // First follow a place that no longer exists, then a live one in the same cached view.
    const missing = target.object ? { object: "old-loan" }
      : target.persona ? { persona: "former-reader" } : { dimension: target.dimension, value: "former" };
    view.setView(target.section, { ...target, ...missing });
    await view.refresh();
    expect(view.view()).toBe(target.section);
    expect(root.querySelector("[data-scroll]")).not.toBeNull();
    expect(root.querySelector('[data-analysis-empty="error"]')).toBeNull();
    await open("findings");
    Element.prototype.scrollIntoView.mockClear();
    root.querySelector(`[data-place="${ref}"]`).click();
    expect(onGo).toHaveBeenCalledWith(target);
    view.setView(target.section, target);
    await view.refresh();
    vi.advanceTimersToNextFrame();
    expect(view.view()).toBe(target.section);
    expect(row(ref)).not.toBeNull();
    expect(document.activeElement.closest("[data-row]")?.dataset.row).toBe(ref);
    expect(Element.prototype.scrollIntoView.mock.contexts.map((el) => el.closest("[data-row]")?.dataset.row)).toContain(ref);
  },
);

// What scrolls, as the stylesheets say it.
const SCROLLERS = ".an-page-scroll, .an-matrix, .an-popover, .an-graph-canvas, .an-graph-lists, .an-checks, .an-column";
const identity = (el) => [el.tagName, JSON.stringify(el.dataset), el.getAttribute("aria-label"), el.textContent].join("|");

it.each([
  ["findings", "#/analysis/findings"],
  ["coverage", "#/analysis/coverage"],
  ["data objects", "#/analysis/data-objects"],
  ["cost", "#/analysis/cost"],
  ["the focus graph", "#/analysis/graph"],
  ["the graph of all groups", "#/analysis/graph?view=overview"],
])("keeps every scroll position and the focus on every control of %s across a live update", async (_, hash) => {
  parts.cost = {
    ...noCosts,
    metrics: { ...noCosts.metrics, use_cases: [{ id: "join", user_steps: 1, entry_depth: null, weighted_cost: null }] },
  };
  const restore = resetScrollOnMove();
  try {
    selectRoute(hash);
    await view.refresh();
    const controls = () =>
      [...root.querySelectorAll("button, input, a[href], select, [tabindex]")].filter(
        (el) => !el.disabled && !el.closest("[hidden]"),
      );
    const named = () => {
      const seen = new Map();
      return controls().map((el) => {
        const key = identity(el);
        seen.set(key, (seen.get(key) ?? 0) + 1);
        return [`${key}#${seen.get(key)}`, el];
      });
    };
    const names = named().map(([name]) => name);
    expect(names.length).toBeGreaterThan(5);
    const lost = [];
    let revision = 1;
    for (const name of names) {
      const control = new Map(named()).get(name);
      control.focus();
      if (document.activeElement !== control) continue;
      const scrollers = [...root.querySelectorAll(SCROLLERS)];
      for (const el of scrollers) Object.assign(el, { scrollTop: 30, scrollLeft: 20 });
      revision += 1;
      findings = { ...findings, revision: `r${revision}` };
      for (const part of Object.keys(parts)) parts[part] = { ...parts[part], revision: `r${revision}` };
      await view.refresh();
      if (new Map(named()).get(name) !== document.activeElement) lost.push(`focus: ${name}`);
      const after = [...root.querySelectorAll(SCROLLERS)];
      const moved = after.filter((el) => el.scrollTop !== 30 || el.scrollLeft !== 20);
      if (after.length !== scrollers.length || moved.length) {
        lost.push(`scroll: ${moved.map((el) => el.className).join(", ")} with the focus on ${name}`);
      }
    }
    expect(lost).toEqual([]);
  } finally {
    restore();
  }
});

it.each(["findings", "coverage", "objects", "cost", "graph"])(
  "does not rebuild the state without use cases in %s when an agent writes",
  async (id) => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(async () => {}) } });
    const state = () => root.querySelector('[data-analysis-empty="no-use-cases"]');
    libraryCases("r2", false);
    await view.refresh();
    await open(id);
    const block = state();
    const copy = block.querySelector('[aria-label="Copy the prompt"]');
    const code = block.querySelector("code");
    copy.focus();
    copy.click();
    await tick();
    const copied = copy.textContent;
    expect(copied).not.toBe("content_copy");
    getSelection().selectAllChildren(code);
    const prompt = code.textContent;

    libraryCases("r3", false);
    await view.refresh();
    expect.soft(state()).toBe(block);
    expect.soft(document.activeElement).toBe(copy);
    expect.soft(getSelection().toString()).toBe(prompt);
    expect.soft(getSelection().anchorNode?.isConnected).toBe(true);
    expect.soft(copy.isConnected).toBe(true);
    expect.soft(copy.textContent).toBe(copied);

    // Only a changed project name changes its text, in place.
    projectName = "lending-circles";
    libraryCases("r4", false);
    await view.refresh();
    expect.soft(state()).toBe(block);
    expect.soft(document.activeElement).toBe(copy);
    expect(state().querySelector("code").textContent).toContain("lending-circles");
    expect(state().querySelector("code").textContent).not.toContain("reading-circles");
    const writeText = navigator.clipboard.writeText;
    state().querySelector('[aria-label="Copy the prompt"]').click();
    await tick();
    expect(writeText.mock.lastCall[0]).toContain("lending-circles");
  },
);
