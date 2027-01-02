import { describe, expect, it } from "vitest";
import { analyzeModel } from "../analysis/engine.ts";
import { buildModel } from "../analysis/model.ts";
import { graph } from "../http/analysis-parts.ts";
import { analysisEdge, analysisSnapshot, numberedIds, screenStep } from "../tools/test-fixtures.ts";
import { focusGraph, overviewGraph, searchNodes, startFocus } from "./analysis-graph-data.js";
import { accepted, findingsData, flow, mapping, note, stage, unused } from "./analysis.test-helper.js";

/** @typedef {{ ref: string, title: string }} GraphNode */
/** @typedef {{ nodes: GraphNode[], edges: import("./analysis-graph-data.js").GraphEdge[], families: Record<string, string> }} GraphPart */
/** @param {GraphNode | string} node */
const refOf = (node) => typeof node === "string" ? node : node.ref;
/** @param {(GraphNode | string)[]} nodes */
const refs = (nodes) => nodes.map(refOf);
/** @param {unknown[] | number} items */
const size = (items) => Array.isArray(items) ? items.length : items;
/** @param {...string} ids */
const items = (...ids) => ids.map((object) => ({ object, example: { code: "a" } }));
/** @param {...string} screens */
const steps = (...screens) => screens.map((name) => screenStep(name));

// Override the fixture's shared shelf input/output so only the named objects connect cases.
const snapshot = analysisSnapshot({
  personas: [{ id: "reader" }],
  useCases: [
    {
      id: "borrow", title: "Take a book home", group: "Circulation/Desk",
      inputs: items("card", "return-slip"), outputs: items("loan"), steps: steps("catalog", "desk"),
    },
    {
      id: "return", title: "Bring a book back", group: "Circulation/Desk",
      inputs: items("loan"), outputs: items("return-slip"), steps: steps("catalog"),
    },
    {
      id: "register", title: "Get a card", group: "Membership",
      inputs: items("application"), outputs: items("card"),
    },
    {
      id: "renew", title: "Extend a loan", group: "Circulation/Online",
      inputs: items("loan"), outputs: items("reminder"), steps: steps("catalog"),
    },
    {
      id: "read", title: "View books", group: "Reading circles",
      inputs: items("book"), outputs: items("bookmark"), steps: steps("catalog-empty", "desk"),
    },
    {
      id: "join", title: "Enter a reading circle", group: "Reading circles",
      inputs: items("invitation"), outputs: items("membership"), steps: steps("catalog"),
    },
    { id: "archive", title: "Archive a circle", inputs: items("circle"), outputs: items("record") },
  ],
  screens: [
    { name: "catalog" }, { name: "catalog-empty", variant_of: "catalog", variant_kind: "state" },
    { name: "desk" }, { name: "home" }, { name: "loans" }, { name: "notice" },
  ],
  edges: [analysisEdge("home", "catalog"), analysisEdge("catalog", "desk"), analysisEdge("desk", "loans")],
});
/** @param {ReturnType<typeof analysisSnapshot>} snapshot */
function graphAndFindings(snapshot) {
  const model = buildModel(snapshot);
  const result = analyzeModel(model);
  const part = /** @type {GraphPart} */ (graph({
    snapshot, model, result, revision: "r1", unreadable: [],
    acknowledgements: { entries: new Map(), invalid: [] },
  }));
  return { part, findings: result.findings };
}
const { part } = graphAndFindings(snapshot);
const data = {
  ...part,
  titles: Object.fromEntries(snapshot.useCases.map((c) => [`use_case:${c.id}`, c.title])),
  groups: Object.fromEntries(snapshot.useCases.filter((c) => c.group).map((c) => [c.id, c.group])),
};

/** @param {string} from @param {string} to @param {...string} objects */
const provides = (from, to, ...objects) => ({ from, to, kind: "provides", objects });
/** @param {string} from @param {string} to */
const uses = (from, to) => ({ from, to, kind: "uses", count: 1 });
const borrow = "use_case:borrow";

/** @param {GraphNode[]} nodes @param {object[]} edges */
function network(nodes, edges, groups = {}) {
  return { nodes, edges, groups, titles: Object.fromEntries(nodes.map((n) => [n.ref, n.title])) };
}

describe("focusGraph", () => {
  it("maps missing-flow refs to the displayed family nodes even in a variant cycle (ADR-019 §4)", () => {
    const snapshot = analysisSnapshot({
      personas: [{ id: "reader" }],
      useCases: [{ id: "borrow", steps: steps("list", "receipt") }],
      screens: [
        { name: "catalog", variant_of: "list", variant_kind: "overlay" },
        { name: "desk" },
        { name: "list", variant_of: "catalog", variant_kind: "step" },
        { name: "receipt", variant_of: "desk", variant_kind: "overlay" },
      ],
      edges: [analysisEdge("desk", "catalog")],
    });
    const { part, findings } = graphAndFindings(snapshot);
    const gap = findings.find((f) => f.check === "flow.missing_edge");
    expect(gap?.refs).toEqual(["screen:list", "screen:receipt"]);
    expect(refs(focusGraph(part, borrow).screens)).toEqual(["screen:catalog", "screen:desk"]);
    expect(part.families).toEqual({ "screen:list": "screen:catalog", "screen:receipt": "screen:desk" });
  });

  it("places a two-way case upstream once with both edges and gives data priority over sharing", () => {
    const view = focusGraph(data, borrow);
    expect(refOf(view.focus)).toBe(borrow);
    expect(refs(view.upstream)).toEqual(["use_case:return", "use_case:register"]);
    expect(refs(view.downstream)).toEqual(["use_case:renew"]);
    expect(refs(view.screens)).toEqual(["screen:catalog", "screen:desk"]);
    // View books shares two families and precedes Enter a reading circle despite its title.
    expect(refs(view.sharing)).toEqual(["use_case:read", "use_case:join"]);
    expect(view.edges).toEqual(expect.arrayContaining([
      provides("use_case:return", borrow, "return-slip"),
      provides(borrow, "use_case:return", "loan"),
      provides("use_case:register", borrow, "card"),
      provides(borrow, "use_case:renew", "loan"),
      uses(borrow, "screen:catalog"), uses(borrow, "screen:desk"),
      { from: "screen:catalog", to: "screen:desk", kind: "flow", count: 1 },
    ]));
    expect(view.edges.some((e) => e.from === "screen:home" || e.to === "screen:loans")).toBe(false);
  });

  it("uses incoming and outgoing flows and direct users for a screen focus", () => {
    const view = focusGraph(data, "screen:desk");
    expect(refOf(view.focus)).toBe("screen:desk");
    expect(refs(view.upstream)).toEqual(["screen:catalog"]);
    expect(refs(view.downstream)).toEqual(["screen:loans"]);
    expect(view.screens).toEqual([]);
    expect(refs(view.sharing)).toEqual([borrow, "use_case:read"]);
    expect(view.edges).toEqual(expect.arrayContaining([
      { from: "screen:catalog", to: "screen:desk", kind: "flow", count: 1 },
      { from: "screen:desk", to: "screen:loans", kind: "flow", count: 1 },
      uses(borrow, "screen:desk"), uses("use_case:read", "screen:desk"),
    ]));
  });

  it.each(["use_case:archive", "screen:notice"])("keeps an isolated focus %s alone", (ref) => {
    const view = focusGraph(data, ref);
    expect(refOf(view.focus)).toBe(ref);
    expect(view).toMatchObject({ upstream: [], downstream: [], screens: [], sharing: [], edges: [] });
  });

  it("partitions 999 equally named neighbours between visible and more without losing a case", () => {
    const readers = numberedIds("read", 999).map((id) => ({ ref: `use_case:${id}`, title: "Read a loan" }));
    const plan = network([{ ref: borrow, title: "Borrow" }, ...readers],
      readers.map((n) => provides(borrow, n.ref, "loan")));
    const view = focusGraph(plan, borrow);
    expect(view.downstream).toHaveLength(6);
    expect(view.more.downstream).toHaveLength(993);
    expect([...refs(view.downstream), ...view.more.downstream].sort()).toEqual(refs(readers));
    expect(view.edges).toHaveLength(6);
  });

  it("caps each group independently, breaks equal link counts by title and keeps overflow out of edges", () => {
    const nodes = [{ ref: borrow, title: "Borrow" }];
    const edges = [];
    const groups = /** @type {const} */ ([
      ["upstream", "issue", 6], ["downstream", "renew", 6],
      ["screens", "shelf", 5], ["sharing", "browse", 6],
    ]);
    for (const [group, prefix] of groups) {
      for (const [i, id] of numberedIds(prefix, 8).entries()) {
        const ref = `${group === "screens" ? "screen" : "use_case"}:${id}`;
        nodes.push({ ref, title: group === "screens" ? id : `${prefix} ${8 - i}` });
        if (group === "upstream") edges.push(provides(ref, borrow, "card"));
        if (group === "downstream") edges.push(provides(borrow, ref, "loan"));
        if (group === "screens") edges.push(uses(borrow, ref));
        if (group === "sharing") edges.push(uses(ref, "screen:shelf-000"));
      }
    }
    const view = focusGraph(network(nodes, edges), borrow);
    const shown = new Set([borrow]);
    for (const [group, prefix, cap] of groups) {
      const ids = numberedIds(prefix, 8);
      const ordered = group === "screens"
        ? ids.map((id) => `screen:${id}`) : ids.reverse().map((id) => `use_case:${id}`);
      expect(refs(view[group])).toEqual(ordered.slice(0, cap));
      expect([...view.more[group]].sort()).toEqual(ordered.slice(cap).sort());
      for (const ref of ordered.slice(0, cap)) shown.add(ref);
    }
    const visible = edges.filter((e) => shown.has(e.from) && shown.has(e.to));
    expect(view.edges).toHaveLength(visible.length);
    expect(view.edges).toEqual(expect.arrayContaining(visible));
  });
});

describe("startFocus", () => {
  it.each([
    ["use_case:archive", { borrow: 5 }, "use_case:archive"],
    ["use_case:removed", { join: 2, renew: 4 }, "use_case:renew"],
    [null, { return: 3, join: 3, archive: 1 }, "use_case:join"],
    [null, {}, "use_case:archive"],
  ])("starts from %s with counts %j", (last, counts, expected) => {
    expect(startFocus(data, counts, last)).toBe(expected);
  });

  it("returns null with only screens", () => {
    const screens = network(data.nodes.filter((n) => n.ref.startsWith("screen:")), []);
    expect(startFocus(screens, {}, null)).toBeNull();
  });
});

describe("overviewGraph", () => {
  const ticket = {
    ...note, acknowledged: accepted.acknowledged, id: "lifecycle.data_object.never_read|data_object:ticket",
    refs: ["data_object:ticket"], message: 'data object "ticket" is created but never read',
  };
  const findings = findingsData([
    mapping, flow, note, stage, unused("notice"), ticket,
    { id: "cost.unknown_frequency|use_case:reserve", check: "cost.unknown_frequency",
      severity: "hint", refs: ["use_case:reserve"], related: [], message: '"reserve" has no frequency' },
    { id: "flow.dead_end|screen:catalog", check: "flow.dead_end", severity: "gap",
      refs: ["screen:catalog"], related: ["use_case:borrow/pick", "use_case:reserve/choose"],
      message: '"catalog" has no way out and is not marked terminal' },
  ], {
    titles: { ...data.titles, "use_case:reserve": "Hold a copy" },
    groups: { ...data.groups, reserve: "Circulation/Online/Holds" },
  });
  const library = network([...data.nodes, { ref: "use_case:reserve", title: "Hold a copy" }], [
    ...data.edges, uses("use_case:reserve", "screen:catalog"),
    provides("use_case:join", borrow, "membership", "pass"),
    provides("use_case:read", "use_case:reserve", "bookmark"),
  ], findings.groups);

  it("combines subgroups, counts internal data edges and keeps the ungrouped cases", () => {
    const { nodes } = overviewGraph(library, findings);
    expect(nodes).toHaveLength(4);
    const circulation = nodes.find((n) => n.key === "Circulation");
    expect(circulation).toMatchObject({ label: "Circulation", inside: 3 });
    expect(size(circulation.useCases)).toBe(4);
    expect(nodes.find((n) => n.key === "")).toMatchObject({ label: "No group", inside: 0 });
    expect(nodes.filter((n) => n.column === 0).map((n) => n.label)).toEqual([
      "Membership", "Reading circles", "No group",
    ]);
  });

  it("counts providing case pairs separately from objects and distinct common screen families", () => {
    const { edges } = overviewGraph(library, findings);
    const edge = edges.find((e) => e.from === "Reading circles" && e.to === "Circulation");
    expect(edge).toMatchObject({ count: 2, shared: 2 });
    expect([...edge.objects].sort()).toEqual(["bookmark", "membership", "pass"]);
    expect(edges.find((e) => e.from === "Membership" && e.to === "Circulation")).toMatchObject({
      count: 1, objects: ["card"], shared: 0,
    });
    expect(edges.some((e) => e.from === e.to)).toBe(false);
  });

  it("counts each open finding once per group owning a ref or related step, including variant steps", () => {
    const { nodes } = overviewGraph(library, findings);
    expect(Object.fromEntries(nodes.map((n) => [n.key, n.findings]))).toEqual({
      Circulation: { inconsistency: 1, gap: 3, hint: 1 },
      "Reading circles": { inconsistency: 0, gap: 1, hint: 0 },
      Membership: { inconsistency: 0, gap: 0, hint: 0 },
      "": { inconsistency: 0, gap: 0, hint: 0 },
    });
  });

  it("takes the longest data path, ignoring the loop-closing edge in group name order", () => {
    const groups = { read: "Archives", borrow: "Circulation", ask: "Desk", join: "Membership" };
    const nodes = Object.keys(groups).map((id) => ({ ref: `use_case:${id}`, title: id }));
    const edges = [
      provides("use_case:ask", "use_case:read", "receipt"),
      provides("use_case:read", "use_case:ask", "request"),
      provides(borrow, "use_case:ask", "loan"),
      provides("use_case:read", borrow, "book"),
      uses("use_case:ask", "screen:desk"), uses("use_case:join", "screen:desk"),
    ];
    nodes.push({ ref: "screen:desk", title: "desk" });
    const plan = network(nodes, edges, groups);
    const view = overviewGraph(plan, findingsData([], { groups, titles: plan.titles }));
    expect(Object.fromEntries(view.nodes.map((n) => [n.key, n.column]))).toEqual({
      Archives: 0, Circulation: 1, Desk: 2, Membership: 0,
    });
    expect(view.edges).toContainEqual(expect.objectContaining({ from: "Desk", to: "Archives", count: 1 }));
    const shared = view.edges.find((e) => e.shared === 1);
    expect([shared.from, shared.to].sort()).toEqual(["Desk", "Membership"]);
    expect(shared.count).toBe(0);
  });

  it("keeps the 20 linked groups of 25 even when all five isolated groups sort first", () => {
    const ids = numberedIds("branch", 25);
    const groups = Object.fromEntries(ids.map((id, i) => [id, `Branch ${String(i).padStart(2, "0")}`]));
    const nodes = ids.map((id) => ({ ref: `use_case:${id}`, title: id }));
    const edges = nodes.slice(6).map((n, i) => provides(nodes[i + 5].ref, n.ref, "book"));
    const plan = network(nodes, edges, groups);
    const view = overviewGraph(plan, findingsData([], { groups, titles: plan.titles }));
    expect(view.nodes.map((n) => n.key).sort()).toEqual(ids.slice(5).map((id) => groups[id]));
    expect(size(view.more)).toBe(5);
  });
});

describe("searchNodes", () => {
  it.each([
    ["TaKe A", [borrow]],
    ["ORRoW", [borrow]],
    ["SK", ["screen:desk"]],
    ["catalog-empty", []],
    ["use_case:", []],
  ])("matches the title or bare id for %s without regard to case", (text, expected) => {
    expect(refs(searchNodes(data, text))).toEqual(expected);
  });

  it("ranks starts of titles and ids ahead of substrings across both kinds before limiting", () => {
    const plan = network([
      { ref: "use_case:ask", title: "Find a book" },
      { ref: "screen:notebook", title: "notebook" },
      { ref: "use_case:reserve", title: "Book a room" },
      { ref: "use_case:book-club", title: "Join a circle" },
      { ref: "screen:books", title: "books" },
    ], []);
    const first = ["screen:books", "use_case:book-club", "use_case:reserve"];
    expect(refs(searchNodes(plan, "BoOk", 3)).sort()).toEqual(first);
    const all = refs(searchNodes(plan, "book"));
    expect(all.slice(0, 3).sort()).toEqual(first);
    expect(all.slice(3).sort()).toEqual(["screen:notebook", "use_case:ask"]);
  });

  it("defaults to 20 results among 1,000 cases", () => {
    const nodes = numberedIds("read", 1000).map((id) => ({ ref: `use_case:${id}`, title: id }));
    const plan = network(nodes, []);
    expect(searchNodes(plan, "read")).toHaveLength(20);
    expect(searchNodes(plan, "read", 25)).toHaveLength(25);
  });
});
