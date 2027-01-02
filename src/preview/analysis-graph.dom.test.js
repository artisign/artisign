// @vitest-environment jsdom
//
// CHR-1226 — the graph in the DOM. It is driven through the shell, because focus and overview live in the route: the view
// asks for a new one, the shell writes the route, and Back sets the previous route again.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildModel } from "../analysis/model.ts";
import { graph } from "../http/analysis-parts.ts";
import { analysisEdge, analysisSnapshot, numberedIds, screenStep } from "../tools/test-fixtures.ts";
import { focusGraph, overviewGraph } from "./analysis-graph-data.js";
import { analysisFromRoute } from "./analysis-route.js";
import { createAnalysisView } from "./analysis.js";
import { findingsData, project } from "./analysis.test-helper.js";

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
const edges = () =>
  $$("[data-graph-edge]")
    .map((el) => `${el.dataset.from}>${el.dataset.to} ${el.dataset.kind}`)
    .sort();
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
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

let root, shell, api, onGo, onRoute, data, findings;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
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
  vi.unstubAllGlobals();
});

async function go(hash) {
  const { view, filters } = analysisFromRoute(hash);
  shell.setView(view, filters);
  shell.show();
  await flush();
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

describe("around a use case", () => {
  it("starts with the case that has the most open findings", async () => {
    await open();
    expect(focusRef()).toBe(borrow);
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

  it("counts the objects on an edge that carries several", async () => {
    data = {
      ...plan,
      edges: plan.edges.map((e) =>
        e.kind === "provides" && e.to === "use_case:renew" ? { ...e, objects: ["a", "b", "c"] } : e,
      ),
    };
    await open(borrow);
    expect(text(root)).toContain("3 objects");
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

  it("caps a group and lists the rest in a popover", async () => {
    const extra = numberedIds("issue", 8).map((id) => ({ ref: `use_case:${id}`, title: id }));
    data = {
      ...plan,
      nodes: [...plan.nodes, ...extra],
      edges: [
        ...plan.edges,
        ...extra.map((n) => ({ from: n.ref, to: borrow, kind: "provides", objects: ["card"] })),
      ],
      titles: { ...titles, ...Object.fromEntries(extra.map((n) => [n.ref, n.title])) },
    };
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

describe("all groups", () => {
  const overview = () => go("#/analysis/graph?view=overview");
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
    const edge = $('[data-graph-edge][data-from="Membership"][data-to="Circulation"]');
    expect(text(edge)).toContain("The card");
    expect(text(edge)).toContain("1");
  });

  it("lists the cases of a group, each leading to its graph", async () => {
    await overview();
    await click(node("Membership"));
    await click($('[data-place="use_case:register"]', popover()));
    expect(focusRef()).toBe("use_case:register");
    expect(routed().searchParams.get("focus")).toBe("use_case:register");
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
