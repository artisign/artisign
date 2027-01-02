// @vitest-environment jsdom
//
// CHR-1226 — the graph in the DOM. It is driven through the shell, because focus and overview live in the route: the view
// asks for a new one, the shell writes the route, and Back sets the previous route again.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildModel } from "../analysis/model.ts";
import { graph } from "../http/analysis-parts.ts";
import { analysisEdge, analysisSnapshot, numberedIds, screenStep } from "../tools/test-fixtures.ts";
import { focusGraph, overviewGraph } from "./analysis-graph-data.js";
import { analysisFromRoute } from "./analysis-route.js";
import { createAnalysisView } from "./analysis.js";
import { accepted, findingsData, project, resetScrollOnMove } from "./analysis.test-helper.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const node = (ref) => $(`[data-graph-node="${ref}"]`);
const byRole = (role) =>
  $$(`[data-graph-node][data-role="${role}"]`).map((el) => el.dataset.graphNode);
const focusRef = () => byRole("focus")[0];
const popover = () => $("[data-popover]:not([hidden])");
const more = (group) => $(`[data-graph-more="${group}"]`);
const toggle = (kind) => $(`[data-graph-kind="${kind}"]`);
const edgeKey = ({ from, to, kind }) => `${from}>${to} ${kind}`;
const edgeKeys = (els) => els.map((el) => edgeKey(el.dataset)).sort();
const edges = () => edgeKeys($$("[data-graph-edge]"));
const visibleEdges = () => $$("[data-graph-edge]:not([hidden])");
const dataLabel = (from, to) =>
  $(`[data-graph-edge][data-kind="provides"][data-from="${from}"][data-to="${to}"]:not([hidden])`);
const flush = () => vi.advanceTimersByTimeAsync(0);
const key = (el, name) => {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  if (name === "Enter" && !event.defaultPrevented && el.tagName === "BUTTON") el.click();
};

const items = (...ids) => ids.map((object) => ({ object, example: { code: "a" } }));
const steps = (...screens) => screens.map((name) => screenStep(name));

const snapshot = analysisSnapshot({
  personas: [{ id: "reader" }],
  useCases: [
    {
      id: "borrow",
      title: "Take a book home",
      group: "Circulation/Desk",
      inputs: items("card", "return-slip"),
      outputs: items("loan"),
      steps: steps("catalog", "desk"),
    },
    {
      id: "return",
      title: "Bring a book back",
      group: "Circulation/Desk",
      inputs: items("loan"),
      outputs: items("return-slip"),
      steps: steps("catalog"),
    },
    {
      id: "register",
      title: "Get a card",
      group: "Membership",
      inputs: items("application"),
      outputs: items("card"),
    },
    {
      id: "renew",
      title: "Extend a loan",
      group: "Circulation/Online",
      inputs: items("loan"),
      outputs: items("reminder"),
      steps: steps("catalog"),
    },
    {
      id: "read",
      title: "View books",
      group: "Reading circles",
      inputs: items("book"),
      outputs: items("bookmark"),
      steps: steps("catalog", "desk"),
    },
    {
      id: "join",
      title: "Enter a reading circle",
      group: "Reading circles",
      inputs: items("invitation"),
      outputs: items("membership"),
      steps: steps("catalog"),
    },
    { id: "archive", title: "Archive a circle", inputs: items("circle"), outputs: items("record") },
  ],
  screens: [
    { name: "catalog" },
    { name: "desk" },
    { name: "home" },
    { name: "loans" },
    { name: "notice" },
  ],
  edges: [
    analysisEdge("home", "catalog"),
    analysisEdge("catalog", "desk"),
    analysisEdge("desk", "loans"),
  ],
});
const titles = {
  ...Object.fromEntries(snapshot.useCases.map((c) => [`use_case:${c.id}`, c.title])),
  ...Object.fromEntries(
    ["card", "loan", "return-slip"].map((id) => [`data_object:${id}`, `The ${id}`]),
  ),
};
const groups = Object.fromEntries(
  snapshot.useCases.filter((c) => c.group).map((c) => [c.id, c.group]),
);
const plan = {
  ...graph({ snapshot, model: buildModel(snapshot) }),
  titles,
  groups,
  revision: "r1",
  warnings: [],
};
const missing = {
  id: "flow.missing_edge|screen:desk|screen:catalog",
  check: "flow.missing_edge",
  severity: "gap",
  refs: ["screen:desk", "screen:catalog"],
  related: ["use_case:borrow/open-catalog"],
  message: 'no flow from "desk" to "catalog"',
};
const gapOf = (id) => ({
  id: `coverage.persona|use_case:${id}`,
  check: "state.producer",
  severity: "gap",
  refs: [`use_case:${id}`],
  related: [],
  message: `something is missing in "${id}"`,
});
const borrow = "use_case:borrow";

function labelText(el, leaveOut = '[aria-hidden="true"], [hidden], .visually-hidden') {
  const copy = el.cloneNode(true);
  for (const part of $$(leaveOut, copy)) part.remove();
  return text(copy);
}

// With the words that only a screen reader gets.
const spokenText = (el) => labelText(el, '[aria-hidden="true"], [hidden]');

function pairs(items) {
  return items.flatMap((a, i) => items.slice(i + 1).map((b) => [a, b]));
}

// jsdom has no layout. The drawing supplies box corners and label centres in stage coordinates.
function rectangle(el) {
  const { left, top, width, height, minHeight } = el.style;
  const label = el.hasAttribute("data-graph-edge");
  const w = label ? Math.min(parseFloat(width) || 170, 170) : parseFloat(width);
  const h = label ? Math.min(parseFloat(height) || 22, 22) : parseFloat(height || minHeight);
  const x = parseFloat(left) - (label ? w / 2 : 0);
  const y = parseFloat(top) - (label ? h / 2 : 0);
  const name = label ? edgeKey(el.dataset) : el.dataset.graphNode;
  expect([x, y, w, h].every(Number.isFinite), name).toBe(true);
  return { name, left: x, right: x + w, top: y, bottom: y + h };
}

function expectClearLabels({ avoidBoxes = false } = {}) {
  const labels = visibleEdges()
    .filter((el) => text(el))
    .map(rectangle);
  const checks = pairs(labels);
  if (avoidBoxes) {
    const boxes = $$("[data-graph-node]").map(rectangle);
    for (const label of labels) for (const box of boxes) checks.push([label, box]);
  }
  const overlaps = checks.filter(
    ([a, b]) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom,
  );
  const names = overlaps.map(([a, b]) => [a.name, b.name]);
  expect.soft(names, "overlaps").toEqual([]);
}

// Read the ends of SVG segments, including the implicit coordinate in H and V.
function pathGeometry(d) {
  const tokens = d.match(/[a-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi);
  const arity = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };
  const vertical = [];
  let command, start;
  let end = { x: 0, y: 0 };
  for (let i = 0; i < tokens.length;) {
    if (/[a-z]/i.test(tokens[i][0])) command = tokens[i++];
    const kind = command.toUpperCase();
    const size = arity[kind];
    if (!size) throw new Error(`Unexpected SVG command in ${d}`);
    const args = tokens.slice(i, i + size).map(Number);
    i += size;
    const relative = kind !== command;
    const x = kind === "V" ? end.x : args.at(kind === "H" ? -1 : -2) + (relative ? end.x : 0);
    const y = kind === "H" ? end.y : args.at(-1) + (relative ? end.y : 0);
    if (["L", "V"].includes(kind) && x === end.x && y !== end.y) {
      vertical.push({ x, top: Math.min(end.y, y), bottom: Math.max(end.y, y) });
    }
    end = { x, y };
    start ??= end;
    if (kind === "M") command = relative ? "l" : "L";
  }
  return { start, end, vertical };
}

// Distance clockwise from the top left, so two ports near a corner also count as neighbours.
function port(ref, { x, y }) {
  const { left, right, top, bottom } = rectangle(node(ref));
  const w = right - left;
  const h = bottom - top;
  const perimeter = 2 * (w + h);
  expect(x >= left && x <= right && y >= top && y <= bottom, ref).toBe(true);
  let offset;
  if (y === top) offset = x - left;
  else if (x === right) offset = w + y - top;
  else if (y === bottom) offset = w + h + right - x;
  else if (x === left) offset = perimeter - (y - top);
  else throw new Error(`(${x}, ${y}) is not on the edge of ${ref}`);
  return { ref, offset, perimeter, x, y };
}

function readLines() {
  const paths = $$("path[data-graph-line]");
  expect(edgeKeys(paths), "lines for the visible edges").toEqual(edgeKeys(visibleEdges()));
  return paths.map((path) => {
    const { from, to, kind } = path.dataset;
    expect(path.hasAttribute("marker-start"), edgeKey(path.dataset)).toBe(false);
    if (kind !== "uses") expect(path.getAttribute("marker-end")).toMatch(/^url\(.+\)$/);
    const d = path.getAttribute("d");
    const { start, end, vertical } = pathGeometry(d);
    return { d, from: port(from, start), to: port(to, end), vertical };
  });
}

function circles(links, shared = []) {
  const ids = [...new Set(links.flatMap(([from, to]) => [from, to]))];
  const nodes = ids.map((id) => ({ ref: `use_case:${id}`, title: id }));
  const edges = links.map(([from, to, ...objects]) => ({
    from: `use_case:${from}`,
    to: `use_case:${to}`,
    kind: "provides",
    objects,
  }));
  if (shared.length) {
    nodes.push({ ref: "screen:calendar", title: "calendar" });
    for (const id of shared) {
      edges.push({ from: `use_case:${id}`, to: "screen:calendar", kind: "uses", count: 1 });
    }
  }
  return {
    ...plan,
    nodes,
    edges,
    groups: Object.fromEntries(ids.map((id) => [id, id])),
    titles: {
      ...Object.fromEntries(nodes.map((n) => [n.ref, n.title])),
      "data_object:event": "Session",
      "data_object:invite": "Invitation",
    },
  };
}

function withProviders() {
  const extra = numberedIds("issue", 8).map((id) => ({ ref: `use_case:${id}`, title: id }));
  return {
    ...plan,
    nodes: [...plan.nodes, ...extra],
    edges: [
      ...plan.edges,
      ...extra.map((n) => ({ from: n.ref, to: borrow, kind: "provides", objects: ["card"] })),
    ],
    titles: { ...titles, ...Object.fromEntries(extra.map((n) => [n.ref, n.title])) },
  };
}

function withMoreGroups() {
  const branches = numberedIds("branch", 20);
  const nodes = [
    ...branches.map((id) => ({ ref: `use_case:${id}`, title: id })),
    ...plan.nodes.filter((n) =>
      ["use_case:join", "use_case:read", "screen:notice"].includes(n.ref),
    ),
  ];
  return {
    ...plan,
    nodes,
    edges: [],
    titles: Object.fromEntries(nodes.map((n) => [n.ref, n.title])),
    groups: {
      ...Object.fromEntries(branches.map((id, i) => [id, `Branch ${i + 1}`])),
      join: "Reading circles",
      read: "Reading circles/Books",
    },
  };
}

let root, shell, api, onGo, onRoute, data, findings;
const observers = new Map();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback) {
        this.callback = callback;
      }
      observe(target) {
        observers.set(target, this.callback);
      }
      disconnect() {
        for (const [target, callback] of observers) {
          if (callback === this.callback) observers.delete(target);
        }
      }
    },
  );
  vi.stubGlobal("CSS", { escape: (s) => s });
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  Element.prototype.scrollIntoView = () => {};
  root = document.createElement("div");
  document.body.replaceChildren(root);
  data = plan;
  findings = findingsData([missing, gapOf("borrow"), gapOf("join")], { titles, groups });
  findings.open_by_use_case = { borrow: 3, join: 1 };
  onGo = vi.fn();
  onRoute = vi.fn();
  api = {
    fetchAnalysis: vi.fn(async (_project, part) => ({
      ok: true,
      data: structuredClone(part === "graph" ? data : findings),
      etag: `${part}-1`,
    })),
    acknowledgeFinding: vi.fn(),
    reopenFinding: vi.fn(),
  };
  shell = createAnalysisView({ rootEl: root, project: () => project, api, onGo, onRoute });
});

afterEach(() => {
  shell?.hide();
  document.body.replaceChildren();
  observers.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function go(hash) {
  const { view, filters } = analysisFromRoute(hash);
  shell.setView(view, filters);
  await shell.show();
}
const focusHash = (ref) => `#/analysis/graph?focus=${encodeURIComponent(ref)}`;
const open = (ref) => go(ref ? focusHash(ref) : "#/analysis/graph");
const pushed = () =>
  onRoute.mock.calls.filter(([, options]) => !options?.replace).map(([hash]) => hash);
const routed = () => new URL(pushed().at(-1).slice(1), "http://x");
/** What the app does with a route the view asks for. */
const click = async (el) => {
  el.click();
  await flush();
};

describe("what the focused case needs and provides", () => {
  const focus = "use_case:join";
  const bothWays = (id) => [
    [id, "join", "invite"],
    ["join", id, "event"],
  ];

  it.each([
    ["one two-way neighbour", ["host"], []],
    // Two-way neighbours stand upstream once. Fill the other side with outgoing links.
    ["six neighbours on each side", numberedIds("host", 6), numberedIds("reader", 6)],
    ["twelve two-way neighbours before the caps", numberedIds("host", 12), []],
  ])("separates the lines and labels for %s", async (_name, hosts, readers) => {
    data = circles([...hosts.flatMap(bothWays), ...readers.map((id) => ["join", id, "event"])]);
    await open(focus);
    const shown = focusGraph(data, focus).edges;
    expect(edgeKeys(visibleEdges())).toEqual(shown.map(edgeKey).sort());
    const labels = shown.map(({ from, to }) => labelText(dataLabel(from, to)));
    const expected = shown.map(({ to }) =>
      to === focus ? "Needs Invitation" : "Provides Session",
    );
    expect.soft(labels).toEqual(expected);
    expectClearLabels();
    const lines = readLines();
    for (const incoming of lines.filter((line) => line.to.ref === focus)) {
      const ref = incoming.from.ref;
      const outgoing = lines.find((line) => line.to.ref === ref);
      expect(outgoing, ref).toBeDefined();
      expect(incoming.d).not.toBe(outgoing.d);
      const a = incoming.from;
      const b = outgoing.to;
      expect(Math.hypot(a.x - b.x, a.y - b.y), ref).toBeGreaterThanOrEqual(12);
    }
  });

  it("counts incoming objects and lists their titles alphabetically in the tooltip", async () => {
    data = circles([["host", "join", "event", "invite"]]);
    await open(focus);
    const label = dataLabel("use_case:host", focus);
    expect.soft(labelText(label)).toBe("Needs 2 objects");
    expect(label.title).toBe("Invitation, Session");
  });

  it.each([
    ["upstream", "host", ["Needs Invitation, Session", "Provides Session"]],
    ["upstream", "library", ["Needs Invitation"]],
    ["downstream", "reader", ["Provides Invitation, Session"]],
  ])("names the data for %s neighbour %s in the list", async (side, id, directions) => {
    data = circles([
      ["host", "join", "invite", "event"],
      ["join", "host", "event"],
      ["library", "join", "invite"],
      ["join", "reader", "invite", "event"],
    ]);
    await open(focus);
    const entry = $$(`[data-graph-list="${side}"] li`).find((li) => text(li).includes(id));
    expect(entry).toBeDefined();
    const words = text(entry);
    for (const direction of directions) expect(words).toContain(direction);
    if (directions.length === 2)
      expect(words.indexOf("Needs")).toBeLessThan(words.indexOf("Provides"));
    else expect(words).not.toContain(side === "upstream" ? "Provides" : "Needs");
  });
});

describe("around a use case", () => {
  it("starts with the case that has the most open findings", async () => {
    await open();
    expect(focusRef()).toBe(borrow);
  });

  it.each([
    ["absent", null],
    ["unknown", "use_case:removed"],
  ])(
    "replaces an %s focus in the route so Back restores the chosen case",
    async (_reason, initial) => {
      await open(initial);
      expect(focusRef()).toBe(borrow);
      expect(pushed()).toEqual([]);
      expect(onRoute).toHaveBeenLastCalledWith(focusHash(borrow), { replace: true });
      const previous = onRoute.mock.calls.at(-1)[0];
      await click(node("use_case:renew"));
      expect(pushed()).toEqual([focusHash("use_case:renew")]);
      await go(previous);
      expect(focusRef()).toBe(borrow);
      expect(pushed()).toHaveLength(1);
    },
  );

  it("replaces a deleted focus with the new choice without pushing another entry", async () => {
    await open("use_case:archive");
    expect(focusRef()).toBe("use_case:archive");
    data = { ...plan, nodes: plan.nodes.filter((n) => n.ref !== "use_case:archive") };
    await shell.refresh();
    expect(focusRef()).toBe(borrow);
    expect(pushed()).toEqual([]);
    expect(onRoute).toHaveBeenLastCalledWith(focusHash(borrow), { replace: true });
  });

  it("draws the groups and the edges of the focus", async () => {
    await open(borrow);
    const view = focusGraph(plan, borrow);
    const refs = (list) => list.map((n) => n.ref ?? n);
    for (const [role, group] of [
      ["upstream", "upstream"],
      ["downstream", "downstream"],
      ["screen", "screens"],
      ["sharing", "sharing"],
    ]) {
      expect(byRole(role), role).toEqual(refs(view[group]));
    }
    expect(edges().filter((e) => !e.endsWith(" missing"))).toEqual(
      view.edges.map((e) => `${e.from}>${e.to} ${e.kind}`).sort(),
    );
    expect(text(node(borrow))).toContain("Take a book home");
    expect(text(root)).toContain("The return-slip");
    expect(text(node("screen:catalog"))).toMatch(/4 other/);
    for (const id of ["upstream", "downstream", "screens", "sharing"]) {
      expect($$("li", $(`[data-graph-list="${id}"]`)).length, id).toBe(view[id].length);
    }
  });

  it("shows a missing flow between two shown screens and leads to the finding", async () => {
    await open(borrow);
    const edge = $('[data-graph-edge][data-from="screen:desk"][data-to="screen:catalog"]');
    expect(text(edge)).toContain("No flow");
    await click(edge);
    // The shell opens Findings without other filters and shows that row.
    expect(shell.view()).toBe("findings");
    expect(shell.filters()).toMatchObject({
      q: "",
      severity: [],
      check: [],
      group: null,
      persona: null,
    });
    expect($(`[data-finding="${missing.id}"]`)).not.toBeNull();
  });

  it("keeps No flow clear of the lower screen and other labels with a screen in focus", async () => {
    // Both screens lead to home. The desk stands above loans in the same column.
    const home = "screen:home";
    const loans = "screen:loans";
    const sources = [home, "screen:desk"];
    data = {
      ...plan,
      edges: ["screen:desk", loans].map((from) => ({ kind: "flow", from, to: home, count: 1 })),
    };
    findings = findingsData(
      sources.map((from) => ({
        ...missing,
        id: `flow.missing_edge|${from}|${loans}`,
        refs: [from, loans],
        related: ["use_case:borrow/open-loans"],
        message: `no flow from "${from.slice(7)}" to "loans", needed by 1 use case(s)`,
      })),
      { titles, groups },
    );
    await open(home);
    for (const from of sources) {
      const label = $(
        `[data-graph-edge][data-kind="missing"][data-from="${from}"][data-to="${loans}"]:not([hidden])`,
      );
      expect(labelText(label)).toBe("No flow");
    }
    expectClearLabels({ avoidBoxes: true });
    readLines();
  });

  it.each([
    ["desk-help", "catalog"],
    ["desk", "catalog-list"],
    ["desk-help", "catalog-list"],
  ])("draws %s → %s between families and opens the original finding", async (from, to) => {
    data = {
      ...plan,
      families: { "screen:desk-help": "screen:desk", "screen:catalog-list": "screen:catalog" },
    };
    const gap = {
      ...missing,
      id: `flow.missing_edge|screen:${from}|screen:${to}`,
      refs: [`screen:${from}`, `screen:${to}`],
      related: [`use_case:borrow/open-${to}`],
      message: `no flow from "${from}" to "${to}", needed by 1 use case(s)`,
    };
    const inside = {
      ...missing,
      id: "flow.missing_edge|screen:desk|screen:desk-help",
      severity: "hint",
      refs: ["screen:desk", "screen:desk-help"],
      related: ["use_case:borrow/open-desk-help"],
      message: 'no flow from "desk" to "desk-help" inside one screen family',
    };
    findings = findingsData([gap, inside], { titles, groups });
    await open(borrow);
    const missingEdges = () => edges().filter((e) => e.endsWith(" missing"));
    expect(missingEdges()).toEqual(["screen:desk>screen:catalog missing"]);
    await click(toggle("flow"));
    expect(missingEdges()).toEqual([]);
    await click(toggle("flow"));
    await click($('[data-graph-edge][data-kind="missing"]'));
    expect(shell.view()).toBe("findings");
    expect(shell.filters().finding).toBe(gap.id);

    findings = findingsData([{ ...gap, acknowledged: accepted.acknowledged }, inside], {
      titles,
      groups,
    });
    await open(borrow);
    expect(missingEdges()).toEqual([]);
  });

  it.each([
    ["screen:desk", "screen:loans", "screen:catalog"],
    ["screen:catalog", "screen:home", "screen:desk"],
  ])(
    "distinguishes unused neighbours of %s from a screen used only by the focused case",
    async (focus, unused, used) => {
      data = {
        ...plan,
        edges: plan.edges.filter((e) => e.kind !== "uses" || e.to !== used || e.from === borrow),
      };
      await open(focus);
      expect(text(node(unused))).toContain("in no use case");
      expect(text(node(unused))).not.toContain("only here");
      expect(node(used)).not.toBeNull();
      expect(text(node(used))).not.toMatch(/only here|in no use case/);
      await click(node(borrow));
      expect(text(node(used))).toContain("only here");
    },
  );

  it("counts the objects the focus provides and names them in title order", async () => {
    data = {
      ...plan,
      edges: plan.edges.map((e) =>
        e.kind === "provides" && e.to === "use_case:renew"
          ? { ...e, objects: ["card", "loan", "return-slip"] }
          : e,
      ),
    };
    await open(borrow);
    const label = dataLabel(borrow, "use_case:renew");
    expect.soft(labelText(label)).toBe("Provides 3 objects");
    expect(label.title).toBe("The card, The loan, The return-slip");
  });

  it("makes a clicked node the focus as a new history entry, and Back returns", async () => {
    await open(borrow);
    await click(node("use_case:renew"));
    expect(routed().pathname).toBe("/analysis/graph");
    expect(routed().searchParams.get("focus")).toBe("use_case:renew");
    expect(focusRef()).toBe("use_case:renew");
    await go(focusHash(borrow));
    expect(focusRef()).toBe(borrow);
  });

  it("opens the focused case in Use Cases and a focused screen in Screens", async () => {
    await open(borrow);
    await click(node(borrow));
    expect(onGo).toHaveBeenLastCalledWith({ view: "usecases", useCase: "borrow" });
    await click(node("screen:desk"));
    expect(focusRef()).toBe("screen:desk");
    expect(byRole("upstream")).toEqual(["screen:catalog"]);
    expect(byRole("downstream")).toEqual(["screen:loans"]);
    expect(byRole("sharing")).toEqual([borrow, "use_case:read"]);
    await click(node("screen:desk"));
    expect(onGo).toHaveBeenLastCalledWith({ view: "screens", screen: "desk" });
  });

  it("says that nothing is around a lonely case", async () => {
    await open("use_case:archive");
    expect($$("[data-graph-node]")).toHaveLength(1);
    expect(text(root)).toContain("No other use case shares data or a screen with this one.");
  });

  it("hides a kind of link with its toggle", async () => {
    await open(borrow);
    expect(toggle("provides").getAttribute("aria-pressed")).toBe("true");
    await click(toggle("provides"));
    expect(toggle("provides").getAttribute("aria-pressed")).toBe("false");
    expect(byRole("upstream")).toEqual([]);
    expect(edges().filter((e) => e.endsWith(" provides"))).toEqual([]);
    await click(toggle("provides"));
    expect(byRole("upstream")).toHaveLength(2);
  });

  it("finds a case by its title and focuses it", async () => {
    await open(borrow);
    const search = $("[data-graph-search]");
    search.value = "circle";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    const results = $$("[data-search-result]");
    expect(results.map((r) => r.dataset.searchResult).sort()).toEqual([
      "use_case:archive",
      "use_case:join",
    ]);
    await click($('[data-search-result="use_case:join"]'));
    expect(focusRef()).toBe("use_case:join");
    expect(routed().searchParams.get("focus")).toBe("use_case:join");
  });

  it.each([
    ["the same result when it still matches", "Circle membership", true],
    ["the search field when the result stops matching", "Join the library", false],
  ])("returns focus to %s on a live update", async (_where, title, matches) => {
    await open(borrow);
    const search = () => $("[data-graph-search]");
    const result = () => $('[data-search-result="use_case:join"]');
    search().value = "circle";
    search().dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    result().focus();
    expect(document.activeElement).toBe(result());

    data = {
      ...plan,
      titles: { ...titles, "use_case:join": title },
      nodes: plan.nodes.map((n) => (n.ref === "use_case:join" ? { ...n, title } : n)),
    };
    await shell.refresh();
    expect($('[data-search-result="use_case:archive"]')).not.toBeNull();
    if (matches) expect(text(result())).toContain(title);
    else expect(result()).toBeNull();
    expect(document.activeElement.tagName).not.toBe("BODY");
    expect(document.activeElement).toBe(matches ? result() : search());
  });

  it("caps a group and lists the rest in a popover", async () => {
    data = withProviders();
    await open(borrow);
    expect(byRole("upstream")).toHaveLength(6);
    expect(text(more("upstream"))).toContain("4 more");
    await click(more("upstream"));
    const listed = $$("[data-place]", popover()).map((el) => el.dataset.place);
    expect(listed).toEqual(focusGraph(data, borrow).more.upstream);
    await click($(`[data-place="${listed[0]}"]`, popover()));
    expect(focusRef()).toBe(listed[0]);
  });

  it("is one tab stop, moves with the arrows, focuses with Enter and opens with O", async () => {
    await open(borrow);
    const stops = () => $$('[data-graph-node][tabindex="0"]');
    expect(stops()).toHaveLength(1);
    const direction = { ArrowLeft: "upstream", ArrowRight: "downstream", ArrowDown: "screen" };
    for (const [name, role] of Object.entries(direction)) {
      node(borrow).focus();
      key(node(borrow), name);
      expect(document.activeElement.dataset.role, name).toBe(role);
      expect(stops()).toEqual([document.activeElement]);
    }
    node(borrow).focus();
    key(node(borrow), "ArrowRight");
    key(document.activeElement, "Enter");
    await flush();
    expect(focusRef()).toBe("use_case:renew");
    key(node("use_case:renew"), "o");
    expect(onGo).toHaveBeenLastCalledWith({ view: "usecases", useCase: "renew" });
  });

  it("keeps the focused node and the keyboard focus when the data is fetched again", async () => {
    await open(borrow);
    node("use_case:renew").focus();
    data = {
      ...plan,
      titles: { ...titles, "use_case:renew": "Extend it" },
      nodes: plan.nodes.map((n) => (n.ref === "use_case:renew" ? { ...n, title: "Extend it" } : n)),
    };
    await shell.refresh();
    await flush();
    expect(focusRef()).toBe(borrow);
    expect(text(node("use_case:renew"))).toContain("Extend it");
    expect(document.activeElement).toBe(node("use_case:renew"));
  });

  it("writes server strings as text", async () => {
    const evil = '<img src=x onerror="boom()">';
    data = {
      ...plan,
      titles: { ...titles, [borrow]: evil, "data_object:card": evil },
      nodes: plan.nodes.map((n) => (n.ref === borrow ? { ...n, title: evil } : n)),
    };
    await open(borrow);
    expect(text(node(borrow))).toContain(evil);
    expect($("img", root)).toBeNull();
  });
});

const overview = () => go("#/analysis/graph?view=overview");

describe("graph popovers across a live update", () => {
  const place = (ref) => $(`[data-place="${ref}"]`, popover());
  const anchors = [
    {
      label: "a group",
      setup: () => plan,
      show: overview,
      anchor: () => node("Reading circles"),
      ref: "use_case:read",
      moved: { ...plan, groups: { ...groups, read: "Library", join: "Library" } },
    },
    {
      label: "more providers",
      setup: withProviders,
      show: () => open(borrow),
      anchor: () => more("upstream"),
      ref: "use_case:issue-007",
      moved: plan,
    },
    {
      label: "more groups",
      setup: withMoreGroups,
      show: overview,
      anchor: () => more("groups"),
      ref: "use_case:read",
      moved: plan,
    },
  ];

  it.each(anchors)(
    "keeps $label open with fresh content, the same focused link and its scroll position",
    async ({ setup, show, anchor, ref }) => {
      data = setup();
      await show();
      await click(anchor());
      place(ref).focus();
      popover().scrollTop = 52;
      const title = `${data.titles[ref]} (revised)`;
      data = {
        ...data,
        titles: { ...data.titles, [ref]: title },
        nodes: data.nodes.map((n) => (n.ref === ref ? { ...n, title } : n)),
      };
      await shell.refresh();
      expect(popover()).not.toBeNull();
      expect(text(place(ref))).toContain(title);
      expect(document.activeElement).toBe(place(ref));
      expect(popover().scrollTop).toBe(52);
    },
  );

  it.each(anchors)(
    "keeps $label open without pulling the focus back when it was outside",
    async ({ setup, show, anchor }) => {
      data = setup();
      await show();
      await click(anchor());
      const outside = document.body.appendChild(document.createElement("input"));
      outside.focus();
      data = { ...data, revision: "r2" };
      await shell.refresh();
      expect(popover()).not.toBeNull();
      expect(document.activeElement).toBe(outside);
    },
  );

  it.each(anchors)(
    "closes $label and focuses the graph heading or container when its anchor disappears",
    async ({ setup, show, anchor, ref, moved }) => {
      data = setup();
      await show();
      await click(anchor());
      place(ref).focus();
      data = moved;
      await shell.refresh();
      expect(anchor()).toBeNull();
      expect(popover()).toBeNull();
      const active = document.activeElement;
      expect(root.contains(active)).toBe(true);
      const heading = active.matches("h1, h2, h3, h4, h5, h6, [role=heading]");
      expect(heading || active.contains($("[data-graph-node]"))).toBe(true);
    },
  );
});

describe("narrow graph", () => {
  // The drawing can still be in the DOM while the stylesheet hides it and shows the lists.
  const css = readFileSync("src/preview/analysis-views.css", "utf8");
  let style;
  beforeEach(() => {
    style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
  });
  afterEach(() => style.remove());

  function narrow() {
    for (const [target, callback] of observers) {
      if (root.contains(target)) callback([{ target, contentRect: { width: 640 } }]);
    }
  }

  function visible(element) {
    for (let el = element; el; el = el.parentElement) {
      const { display, visibility, clipPath } = getComputedStyle(el);
      if (el.hidden || display === "none" || visibility === "hidden" || clipPath === "inset(50%)")
        return false;
    }
    return true;
  }

  it.each([
    [borrow, "Take a book home", { view: "usecases", useCase: "borrow" }],
    ["screen:desk", "desk", { view: "screens", screen: "desk" }],
  ])("shows %s above the lists and opens it", async (ref, title, target) => {
    await open(ref);
    narrow();
    const list = $$("[data-graph-list]").find(visible);
    expect(list).toBeDefined();
    const focus = $$('[data-graph-node][data-role="focus"]').find(visible);
    expect(text(focus)).toContain(title);
    expect(focus.dataset.graphNode).toBe(ref);
    expect(focus.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await click($("button, a", focus) ?? focus);
    expect(onGo).toHaveBeenLastCalledWith(target);
  });

  it.each([
    ["use_case:archive", "No other use case shares data or a screen with this one."],
    ["screen:notice", "Nothing is next to this"],
  ])("keeps the empty neighbourhood message visible for %s", async (ref, message) => {
    await open(ref);
    narrow();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const shown = [];
    while (walker.nextNode()) {
      if (walker.currentNode.data.trim() && visible(walker.currentNode.parentElement)) {
        shown.push(walker.currentNode.data);
      }
    }
    expect(shown.join(" ").replace(/\s+/g, " ")).toContain(message);
  });

  it.each([
    ["upstream", withProviders, () => open(borrow), "use_case:issue-007"],
    ["groups", withMoreGroups, overview, "use_case:read"],
  ])("reaches a case behind more in %s from the lists", async (group, setup, show, ref) => {
    data = setup();
    await show();
    narrow();
    const button = $$(`[data-graph-more="${group}"]`).find(visible);
    if (button) await click(button);
    const link = $$(`[data-place="${ref}"], [data-graph-list="${group}"] button`).find(
      (el) => visible(el) && (el.dataset.place === ref || text(el) === data.titles[ref]),
    );
    expect(link, `reachable ${ref}`).toBeDefined();
    await click(link);
    expect(routed().searchParams.get("focus")).toBe(ref);
  });
});

describe("all groups", () => {
  const drawn = () =>
    $$("[data-graph-node]")
      .map((el) => el.dataset.graphNode)
      .sort();

  it("is reached by its switch as a new history entry", async () => {
    await open(borrow);
    await click($('[data-graph-mode="overview"]'));
    expect(routed().searchParams.get("view")).toBe("overview");
    expect(drawn()).toEqual(
      overviewGraph(plan, findings)
        .nodes.map((n) => n.key)
        .sort(),
    );
    await click($('[data-graph-mode="focus"]'));
    expect(focusRef()).toBe(borrow);
  });

  it("draws groups with their counts, without flows at first", async () => {
    await overview();
    expect(drawn()).toEqual(["", "Circulation", "Membership", "Reading circles"]);
    expect(text(node(""))).toContain("No group");
    expect(text(node("Circulation"))).toMatch(/\d+ links? inside/);
    expect(text(root)).toContain("Computed from data, screens and flows.");
    expect(toggle("flow").getAttribute("aria-pressed")).toBe("false");
    const label = dataLabel("Membership", "Circulation");
    expect.soft(labelText(label)).toBe("The card, 1");
    expect(spokenText(label)).toBe("Membership to Circulation: The card, 1");
  });

  it("names the direction, object and number of links between groups", async () => {
    const hosts = numberedIds("host", 8);
    data = circles(hosts.map((id) => [id, "sessions", "event"]));
    for (const id of hosts) data.groups[id] = "circles";
    await overview();
    const label = dataLabel("circles", "sessions");
    expect.soft(labelText(label)).toBe("Session, 8");
    expect.soft(label.title).toBe("circles to sessions: Session, 8");
    expect(spokenText(label)).toBe("circles to sessions: Session, 8");
  });

  const groups = ["circles", "meetings", "sessions"];
  it.each([
    [
      "opposite links skipping a group",
      [
        ["circles", "meetings", "invite"],
        ["meetings", "sessions", "event"],
        ["circles", "sessions", "event"],
        ["sessions", "circles", "invite"],
      ],
      [],
    ],
    [
      "three groups linked both ways and sharing a screen",
      pairs(groups).flatMap(([a, b]) => [
        [a, b, "event"],
        [b, a, "invite"],
      ]),
      groups,
    ],
    [
      "one group linked to twelve others",
      numberedIds("branch", 12).map((id) => ["circles", id, "event"]),
      [],
    ],
  ])("separates ports, vertical segments and labels for %s", async (_name, links, shared) => {
    data = circles(links, shared);
    await overview();
    const labels = visibleEdges();
    const provides = labels.filter((el) => el.dataset.kind === "provides");
    expect(edgeKeys(provides)).toEqual(links.map(([from, to]) => `${from}>${to} provides`).sort());
    const words = links.map(([from, to]) => spokenText(dataLabel(from, to)));
    const expected = links.map(
      ([from, to, id]) => `${from} to ${to}: ${data.titles[`data_object:${id}`]}, 1`,
    );
    expect.soft(words).toEqual(expected);
    const screens = labels.filter((el) => el.dataset.kind === "uses");
    expect(screens.map((el) => [el.dataset.from, el.dataset.to].sort()).sort()).toEqual(
      pairs(shared).sort(),
    );
    for (const label of screens) expect(labelText(label)).toBe("1 shared screen");
    expectClearLabels({ avoidBoxes: true });
    const lines = readLines();
    const ports = lines.flatMap(({ from, to }) => [from, to]);
    for (const [a, b] of pairs(ports)) {
      if (a.ref !== b.ref) continue;
      const gap = Math.abs(a.offset - b.offset);
      expect(Math.min(gap, a.perimeter - gap), a.ref).toBeGreaterThanOrEqual(8);
    }
    for (const [a, b] of pairs(lines.flatMap((line) => line.vertical))) {
      if (a.x === b.x)
        expect(Math.max(a.top, b.top), `x = ${a.x}`).toBeGreaterThanOrEqual(
          Math.min(a.bottom, b.bottom),
        );
    }
  });

  it("lists the cases of a group, each leading to its graph", async () => {
    await overview();
    await click(node("Membership"));
    await click($('[data-place="use_case:register"]', popover()));
    expect(focusRef()).toBe("use_case:register");
    expect(routed().searchParams.get("focus")).toBe("use_case:register");
  });

  it("counts both cases in the overflow group and excludes screens from the total", async () => {
    data = withMoreGroups();
    findings = findingsData([], { titles: data.titles, groups: data.groups });
    await overview();
    expect(drawn()).toHaveLength(20);
    expect(node("Reading circles")).toBeNull();
    expect(text($("header", root))).toMatch(/\b22 use cases\b/);
  });

  it("puts the groups past 20 into one node", async () => {
    const ids = numberedIds("branch", 25);
    const nodes = ids.map((id) => ({ ref: `use_case:${id}`, title: id }));
    data = {
      ...plan,
      nodes,
      titles: {},
      groups: Object.fromEntries(ids.map((id, i) => [id, `Branch ${String(i).padStart(2, "0")}`])),
      edges: nodes
        .slice(1)
        .map((n, i) => ({ from: nodes[i].ref, to: n.ref, kind: "provides", objects: ["book"] })),
    };
    findings = findingsData([], { titles: {}, groups: data.groups });
    await overview();
    expect(drawn()).toHaveLength(20);
    expect(text(more("groups"))).toContain("5 more groups");
  });
});

describe("long data object names between groups", () => {
  const long = "Invitation to the yearly meeting of all reading circles";

  it("cuts only the name: the number stands outside it, and title and hidden text hold everything", async () => {
    data = { ...plan, titles: { ...titles, "data_object:card": long } };
    await overview();
    const label = $$('[data-graph-edge][data-kind="provides"]').find((el) => text(el).includes(long));
    expect(label).toBeDefined();
    expect(text($(".an-edge-name", label))).toBe(long);
    expect(labelText(label)).toMatch(new RegExp(`^${long}, \\d+$`));
    const { from, to } = label.dataset;
    for (const said of [label.title, spokenText(label)]) {
      expect(said).toContain(`${from || "No group"} to ${to || "No group"}`);
      expect(said).toContain(long);
      expect(said).toMatch(/, \d+$/);
    }
  });
});

describe("the search results across a live update", () => {
  let restore;
  beforeEach(() => {
    restore = resetScrollOnMove();
  });
  afterEach(() => restore());

  it.each([
    ["by keyboard, on a result far down", () => $$("[data-search-result]")[3]],
    ["by mouse, with the focus in the search field", () => $("[data-graph-search]")],
  ])("keeps the scroll position of the list %s", async (_, focused) => {
    await open(borrow);
    const search = $("[data-graph-search]");
    search.focus();
    search.value = "a";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect($$("[data-search-result]").length).toBeGreaterThan(3);
    focused().focus();
    const here = focused().dataset.searchResult;
    $(".an-search-results").scrollTop = 189;
    data = { ...data, revision: "r2" };
    await shell.refresh();
    expect.soft($(".an-search-results").scrollTop).toBe(189);
    expect(document.activeElement).toBe(focused());
    expect(focused().dataset.searchResult).toBe(here);
  });
});
