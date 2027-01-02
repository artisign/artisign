import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  analysisSnapshot,
  analysisStep,
  findingsOf,
  notCheckableOf,
  setupProject,
  type ProjectFixture,
  type SnapshotSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot } from "./engine.js";
import { buildModel } from "./model.js";
import type { Edge, Finding, Snapshot } from "./types.js";

// Override both fixture defaults so unrelated cases have no shared baseline object.
const io = (object: string) => ({ object, example: { code: "a" } });
const exchange = (id: string, inputs: string[], outputs: string[]) => ({
  id,
  inputs: inputs.map(io),
  outputs: outputs.map(io),
});
const on = (id: string, screen: string, node?: string) =>
  analysisStep(id, { actor: "reader", target: { screen, node } });
const branch = (id: string, steps: unknown[]) => ({
  id,
  title: id,
  when: [{ subject: "system", property: id, value: true }],
  steps,
});
const junior = (steps: unknown[]) => ({
  id: "junior",
  title: "Junior",
  when: { membership: ["child"] },
  steps,
});
const edge = (from_screen: string, from_node: string, to_screen: string, event = "tap"): Edge => ({
  from_screen,
  from_node,
  event,
  to_screen,
});

type CaseContext = {
  use_case: { id: string; title: string; group?: string; status: string; metrics: unknown };
  related: {
    shares_screens: { id: string; screens: string[] }[];
    shares_objects: { id: string; objects: string[] }[];
    upstream: { id: string; provides: string[] }[];
    downstream: { id: string; uses: string[] }[];
  };
  screens: { screen: string; family: string; nodes: string[]; use_cases: string[] }[];
  data_objects: { id: string }[];
  findings: Finding[];
};

type ScreenContext = {
  screen: { name: string; family: string; flow_role?: string };
  use_cases: { id: string; title: string; steps: unknown[] }[];
  flows: Record<"in" | "out", { screen: string; triggers: unknown[] }[]>;
  missing_edges: { from: string; to: string; use_cases: string[] }[];
  variants: { screen: string; kind: string; use_cases: unknown[] }[];
  findings: Finding[];
};

// Feed the dispatcher the same in-memory analysis with or without acknowledgements.
let fx: ProjectFixture;
beforeEach(async () => {
  fx = await setupProject();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fx.cleanup();
});

async function context(snapshot: Snapshot, scope: string) {
  const result = analyzeSnapshot(snapshot);
  const cache = await import("./cache.js");
  const analysis = { revision: "fixture", snapshot, result, unreadable: [] };
  vi.spyOn(cache, "analyzeStore").mockResolvedValue(analysis);
  vi.spyOn(cache, "analyzeReviewed").mockResolvedValue({
    ...analysis,
    model: buildModel(snapshot),
    etag: '"fixture"',
    acknowledgements: { entries: new Map(), invalid: [] },
  });
  const { analyze } = await import("../tools/analyze.js");
  return analyze(fx.store, { mode: "context", scope });
}

const forCase = (spec: SnapshotSpec, id: string): Promise<CaseContext> =>
  context(analysisSnapshot(spec), `use_case:${id}`) as Promise<CaseContext>;
const forScreen = (spec: SnapshotSpec, name: string): Promise<ScreenContext> =>
  context(analysisSnapshot(spec), `screen:${name}`) as Promise<ScreenContext>;

describe("use case context", () => {
  it("reports base metrics and includes screens reached only on a branch or in a variant", async () => {
    const page = await forCase(
      {
        personas: [{ id: "reader" }],
        stages: [{ id: "choose", use_case: "borrow" }],
        journeys: [
          { id: "reader", visits: [{ id: "start", stage: "choose", start: "self", end: true }] },
        ],
        screens: [
          { name: "catalog", flow_role: "start" },
          { name: "catalog-empty", variant_of: "catalog", variant_kind: "state" },
          { name: "permission" },
          { name: "help" },
        ],
        useCases: [
          {
            id: "borrow",
            title: "Borrow a book",
            group: "Lending",
            status: "ready",
            steps: [on("choose", "catalog", "book"), analysisStep("check")],
            branches: [branch("unavailable", [on("wait", "catalog-empty", "notify")])],
            variants: [junior([{ op: "append", step: on("ask", "permission") }])],
          },
        ],
      },
      "borrow",
    );
    expect(page.use_case).toMatchObject({
      id: "borrow",
      title: "Borrow a book",
      group: "Lending",
      status: "ready",
      metrics: { user_steps: 1, steps: 2, branches: 1, entry_depth: 0, basis: "proxy" },
    });
    expect(page).not.toHaveProperty("journeys");
    expect(page.use_case).not.toHaveProperty("journeys");
    expect(page.screens).toHaveLength(3);
    expect(page.screens).toEqual(
      expect.arrayContaining([
        { screen: "catalog", family: "catalog", nodes: ["book"], use_cases: [] },
        { screen: "catalog-empty", family: "catalog", nodes: ["notify"], use_cases: [] },
        { screen: "permission", family: "permission", nodes: [], use_cases: [] },
      ]),
    );
  });

  it("ranks shared screens by overlap then id and lists only the other cases on each screen", async () => {
    const page = await forCase(
      {
        screens: [{ name: "catalog" }, { name: "detail" }, { name: "desk" }],
        useCases: [
          { id: "borrow", steps: [on("find", "catalog", "search"), on("open", "detail")] },
          { id: "browse", steps: [on("select", "catalog", "topic")] },
          { id: "review", steps: [on("inspect", "detail")] },
          { id: "reserve", steps: [on("view", "catalog"), on("hold", "detail")] },
          { id: "return", steps: [on("drop", "desk")] },
        ],
      },
      "borrow",
    );
    expect(page.related.shares_screens).toEqual([
      { id: "reserve", screens: expect.arrayContaining(["catalog", "detail"]) },
      { id: "browse", screens: ["catalog"] },
      { id: "review", screens: ["detail"] },
    ]);
    expect(page.related.shares_screens[0]!.screens).toHaveLength(2);
    expect(page.screens).toHaveLength(2);
    expect(page.screens).toContainEqual({
      screen: "catalog",
      family: "catalog",
      nodes: ["search"],
      use_cases: expect.arrayContaining(["browse", "reserve"]),
    });
    expect(page.screens).toContainEqual({
      screen: "detail",
      family: "detail",
      nodes: [],
      use_cases: expect.arrayContaining(["reserve", "review"]),
    });
    for (const screen of page.screens) expect(screen.use_cases).toHaveLength(2);
  });

  it("separates shared objects from directed dependencies and ranks each list independently", async () => {
    const page = await forCase(
      {
        useCases: [
          exchange("borrow", ["card", "copy"], ["loan", "slip"]),
          exchange("renew", ["copy"], ["copy"]),
          exchange("supply", ["order"], ["card", "copy"]),
          exchange("archive", ["slip"], ["record"]),
          exchange("return", ["loan", "slip"], ["receipt"]),
          exchange("browse", ["copy"], ["selection"]),
          exchange("report", ["session"], ["summary"]),
        ],
      },
      "borrow",
    );
    const { shares_objects, upstream, downstream, shares_screens } = page.related;
    expect(shares_screens).toEqual([]);
    expect(shares_objects.map((row) => row.id)).toEqual([
      "return",
      "supply",
      "archive",
      "browse",
      "renew",
    ]);
    expect(shares_objects.map((row) => [...row.objects].sort())).toEqual([
      ["loan", "slip"],
      ["card", "copy"],
      ["slip"],
      ["copy"],
      ["copy"],
    ]);
    expect(upstream.map(({ id, provides }) => [id, [...provides].sort()])).toEqual([
      ["supply", ["card", "copy"]],
      ["renew", ["copy"]],
    ]);
    expect(downstream.map(({ id, uses }) => [id, [...uses].sort()])).toEqual([
      ["return", ["loan", "slip"]],
      ["archive", ["slip"]],
    ]);
    expect(page.data_objects.map((row) => row.id).sort()).toEqual(["card", "copy", "loan", "slip"]);
  });

  it("matches required state by resolved object and normalised property without evaluating the value", async () => {
    const page = await forCase(
      {
        entities: [{ id: "west-copy", object: "copy" }],
        useCases: [
          {
            ...exchange("collect", ["card"], ["loan"]),
            state: [{ subject: "west-copy", property: "is-reserved", value: true }],
          },
          {
            id: "reserve",
            steps: [
              analysisStep("hold", { data: [{ object: "copy", after: { isReserved: false } }] }),
            ],
          },
          { id: "bind", outputs: [{ object: "copy", example: { bound: true } }] },
          { id: "book-room", outputs: [{ object: "room", example: { isReserved: true } }] },
        ],
      },
      "collect",
    );
    expect(page.related.upstream.map((row) => row.id)).toEqual(["reserve"]);
  });

  it("names shared state as state:<object>.<property> on both sides (C22.8)", async () => {
    const spec: SnapshotSpec = {
      entities: [{ id: "west-copy", object: "copy" }],
      useCases: [
        {
          ...exchange("collect", ["card"], ["loan"]),
          state: [{ subject: "west-copy", property: "reserved", value: true }],
        },
        {
          id: "reserve",
          steps: [analysisStep("hold", { data: [{ object: "copy", after: { reserved: true } }] })],
        },
      ],
    };
    expect((await forCase(spec, "collect")).related.upstream).toEqual([
      { id: "reserve", provides: ["state:copy.reserved"] },
    ]);
    expect((await forCase(spec, "reserve")).related.downstream).toEqual([
      { id: "collect", uses: ["state:copy.reserved"] },
    ]);
  });

  it("accepts a producer for system state without linking the cases (C36.4)", async () => {
    const spec: SnapshotSpec = {
      useCases: [
        {
          ...exchange("collect", ["card"], ["loan"]),
          state: [{ subject: "system", property: "ready", value: true }],
        },
        { id: "prepare", outputs: [{ object: "copy", example: { ready: true } }] },
      ],
    };
    const result = analyzeSnapshot(analysisSnapshot(spec));
    expect(findingsOf(result, "state.producer")).toEqual([]);
    expect(notCheckableOf(result, "state.producer")).toEqual([]);
    expect((await forCase(spec, "collect")).related.upstream).toEqual([]);
    expect((await forCase(spec, "prepare")).related.downstream).toEqual([]);
  });

  it("includes the inputs and outputs of variants and step data from branches", async () => {
    const page = await forCase(
      {
        useCases: [
          {
            ...exchange("join", ["card"], ["seat"]),
            branches: [
              branch("full", [
                analysisStep("queue", { data: [{ object: "waitlist", after: { size: 1 } }] }),
              ]),
            ],
            variants: [{ ...junior([]), inputs: [io("consent")], outputs: [io("badge")] }],
          },
          exchange("approve", ["request"], ["consent"]),
          exchange("admit", ["badge"], ["ticket"]),
        ],
      },
      "join",
    );
    expect(page.data_objects.map((row) => row.id).sort()).toEqual([
      "badge",
      "card",
      "consent",
      "seat",
      "waitlist",
    ]);
    expect(page.data_objects).toContainEqual(
      expect.objectContaining({ id: "waitlist", create: ["join"] }),
    );
    expect(page.related.upstream).toEqual([{ id: "approve", provides: ["consent"] }]);
    expect(page.related.downstream).toEqual([{ id: "admit", uses: ["badge"] }]);
  });

  it("lists project-wide operations as case ids and unknown uses as step refs", async () => {
    const page = await forCase(
      {
        useCases: [
          { id: "borrow", reads: ["copy"] },
          { id: "add", creates: ["copy"] },
          { id: "repair", reads: ["copy"], creates: ["copy"] },
          {
            id: "discard",
            steps: [analysisStep("drop", { data: [{ object: "copy", before: { worn: true } }] })],
          },
          {
            id: "check",
            variants: [junior([{ op: "append", step: analysisStep("inspect-copies") }])],
          },
          { id: "index", steps: [analysisStep("inspect-copyright")] },
        ],
      },
      "borrow",
    );
    expect(page.data_objects).toContainEqual({
      id: "copy",
      create: ["add"],
      read: expect.arrayContaining(["borrow", "repair"]),
      update: ["repair"],
      delete: ["discard"],
      unknown: ["use_case:check#junior/inspect-copies"],
    });
    expect(page.data_objects.find((row) => row.id === "copy")).toHaveProperty("read.length", 2);
  });

  const before = { available: true };
  const after = { available: false };
  it.each([
    ["create", { after }],
    ["create", { before: {}, after }],
    ["update", { before, after }],
    ["delete", { before }],
    ["delete", { before, after: {} }],
    ["read", {}],
    ["read", { before: {}, after: {} }],
    ["read", { before, after: before }],
  ] as const)("classifies step data as %s for %j (C7)", async (operation, change) => {
    const step = analysisStep("handle", { data: [{ object: "copy", ...change }] });
    const page = await forCase({ useCases: [{ id: "manage", steps: [step] }] }, "manage");
    expect(page.data_objects).toContainEqual({
      id: "copy",
      create: [],
      read: [],
      update: [],
      delete: [],
      unknown: [],
      [operation]: ["manage"],
    });
  });
});

describe("screen family context", () => {
  const family: SnapshotSpec = {
    screens: [
      { name: "catalog", flow_role: "start" },
      { name: "empty", variant_of: "catalog", variant_kind: "state" },
      { name: "filter", variant_of: "catalog", variant_kind: "overlay" },
      { name: "sort", variant_of: "filter", variant_kind: "step" },
      { name: "loading", variant_of: "catalog", variant_kind: "state" },
      { name: "desk" },
    ],
    useCases: [
      { id: "browse", title: "Browse books", steps: [on("open", "catalog"), on("leave", "desk")] },
      { id: "search", branches: [branch("none", [on("retry", "empty", "clear")])] },
      {
        id: "choose",
        variants: [
          junior([
            { op: "append", step: on("narrow", "filter", "age") },
            { op: "add_branch", branch: branch("many", [on("order", "sort", "title")]) },
          ]),
        ],
      },
      { id: "return", steps: [on("drop", "desk")] },
    ],
  };

  it.each(["catalog", "sort"])(
    "shows only the family's steps from %s with branch and variant provenance",
    async (name) => {
      const page = await forScreen(family, name);
      expect(page.screen.family).toBe("catalog");
      if (name === "catalog") expect(page.screen).toMatchObject({ name, flow_role: "start" });
      expect(page.use_cases.map((row) => row.id).sort()).toEqual(["browse", "choose", "search"]);
      expect(page.use_cases).toContainEqual({
        id: "browse",
        title: "Browse books",
        steps: [{ step: "open", screen: "catalog" }],
      });
      expect(page.use_cases).toContainEqual({
        id: "search",
        title: "search",
        steps: [{ step: "retry", screen: "empty", node: "clear", branch: "none" }],
      });
      const steps = page.use_cases.find((row) => row.id === "choose")!.steps;
      expect(steps).toHaveLength(2);
      expect(steps).toEqual(
        expect.arrayContaining([
          { step: "narrow", screen: "filter", node: "age", variant: "junior" },
          { step: "order", screen: "sort", node: "title", branch: "many", variant: "junior" },
        ]),
      );
    },
  );

  const narrow = on("narrow", "filter", "age");
  const extra = [{ op: "append", step: narrow }];
  const variantOnly: SnapshotSpec = {
    screens: [
      { name: "catalog" },
      { name: "filter", variant_of: "catalog", variant_kind: "overlay" },
    ],
    useCases: [
      {
        id: "choose",
        variants: [
          junior(extra),
          { id: "senior", title: "Senior", when: { membership: ["adult"] }, steps: extra },
        ],
      },
    ],
  };

  it("keeps both variants that add the same step absent from the base (C36.2)", async () => {
    const page = await forScreen(variantOnly, "catalog");
    expect(page.use_cases).toEqual([
      {
        id: "choose",
        title: "choose",
        steps: [
          { step: "narrow", screen: "filter", node: "age", variant: "junior" },
          { step: "narrow", screen: "filter", node: "age", variant: "senior" },
        ],
      },
    ]);
  });

  it("attributes the overlay to both variants that add the same step (C36.2)", async () => {
    const page = await forScreen(variantOnly, "filter");
    expect(page.variants).toEqual([
      {
        screen: "filter",
        kind: "overlay",
        use_cases: [
          { id: "choose", variant: "junior" },
          { id: "choose", variant: "senior" },
        ],
      },
    ]);
  });

  it("lists a step inherited from the base only once on the overlay (C36.2)", async () => {
    const page = await forScreen(
      { ...variantOnly, useCases: [{ id: "choose", steps: [narrow], variants: [junior([])] }] },
      "filter",
    );
    expect(page.use_cases[0]?.steps).toEqual([{ step: "narrow", screen: "filter", node: "age" }]);
    expect(page.variants[0]?.use_cases).toEqual([{ id: "choose" }]);
  });

  it("inherits the flow role from another member of the family", async () => {
    const page = await forScreen(family, "sort");
    expect(page.screen).toEqual({ name: "sort", family: "catalog", flow_role: "start" });
  });

  it("attributes each variant to its users and includes unused family members", async () => {
    const page = await forScreen(family, "filter");
    expect(page.variants).toHaveLength(4);
    expect(page.variants).toEqual(
      expect.arrayContaining([
        { screen: "empty", kind: "state", use_cases: [{ id: "search", branch: "none" }] },
        { screen: "filter", kind: "overlay", use_cases: [{ id: "choose", variant: "junior" }] },
        {
          screen: "sort",
          kind: "step",
          use_cases: [{ id: "choose", branch: "many", variant: "junior" }],
        },
        { screen: "loading", kind: "state", use_cases: [] },
      ]),
    );
  });

  it("groups incoming and outgoing edges by screen and counts each trigger node once across events", async () => {
    const page = await forScreen(
      {
        ...family,
        screens: [...family.screens!, { name: "home" }],
        edges: [
          edge("home", "books", "filter"),
          edge("home", "books", "filter", "hold"),
          edge("home", "recent", "filter"),
          edge("sort", "back", "desk"),
          edge("sort", "back", "desk", "hold"),
          edge("home", "help", "desk"),
        ],
      },
      "catalog",
    );
    expect(page.flows.in).toMatchObject([{ screen: "home" }]);
    expect(page.flows.in[0]!.triggers).toHaveLength(2);
    expect(new Set(page.flows.in[0]!.triggers).size).toBe(2);
    expect(page.flows.out).toMatchObject([{ screen: "desk" }]);
    expect(page.flows.out[0]!.triggers).toHaveLength(1);
  });

  it("names the triggers as <screen>.<node> (C22.8)", async () => {
    const page = await forScreen(
      {
        ...family,
        screens: [...family.screens!, { name: "home" }],
        edges: [
          edge("home", "recent", "filter"),
          edge("home", "books", "catalog"),
          edge("sort", "back", "desk"),
        ],
      },
      "catalog",
    );
    expect(page.flows).toEqual({
      in: [{ screen: "home", triggers: ["home.books", "home.recent"] }],
      out: [{ screen: "desk", triggers: ["sort.back"] }],
    });
  });

  it("includes incoming missing edges but excludes a connected pair and a handoff", async () => {
    const page = await forScreen(
      {
        screens: ["home", "catalog", "detail", "desk"].map((name) => ({ name })),
        edges: [edge("catalog", "book", "detail")],
        useCases: [
          {
            id: "borrow",
            steps: [
              on("start", "home"),
              on("choose", "catalog"),
              on("open", "detail"),
              on("back", "catalog"),
              analysisStep("scan", { actor: "librarian", target: { screen: "desk" } }),
            ],
          },
        ],
      },
      "catalog",
    );
    expect(page.missing_edges).toHaveLength(2);
    expect(page.missing_edges).toEqual(
      expect.arrayContaining([
        { from: "home", to: "catalog", use_cases: ["borrow"] },
        { from: "detail", to: "catalog", use_cases: ["borrow"] },
      ]),
    );
  });
});

describe("scope owners and missing edges (C11, C12)", () => {
  const spec: SnapshotSpec = {
    personas: [{ id: "reader" }, { id: "guest" }],
    screens: [
      { name: "catalog" },
      { name: "filter", variant_of: "catalog", variant_kind: "overlay", nodes: new Set(["open"]) },
      { name: "detail", flow_role: "terminal" },
      { name: "home" },
      { name: "desk" },
    ],
    edges: [
      edge("filter", "open", "home"),
      edge("home", "books", "detail"),
      edge("home", "search", "catalog"),
      edge("catalog", "help", "desk"),
      edge("home", "recent", "catalog"),
    ],
    useCases: [
      {
        id: "borrow",
        steps: [on("choose", "filter", "open"), on("inspect", "detail")],
        variants: [junior([])],
      },
      {
        id: "reserve",
        variants: [
          junior([
            { op: "append", step: on("choose", "filter", "missing") },
            { op: "append", step: on("inspect", "detail") },
          ]),
        ],
      },
      { id: "return", steps: [on("scan", "desk"), on("read", "detail")] },
    ],
  };
  const missingNode: Finding = {
    id: "mapping.missing_screen|use_case:reserve#junior/choose|filter.missing",
    check: "mapping.missing_screen",
    severity: "inconsistency",
    refs: ["use_case:reserve#junior/choose", "filter.missing"],
    related: [],
    message: 'step "choose" of "reserve" points to "filter.missing", which does not exist',
  };
  const missingEdge: Finding = {
    id: "flow.missing_edge|screen:filter|screen:detail",
    check: "flow.missing_edge",
    severity: "gap",
    refs: ["screen:filter", "screen:detail"],
    related: ["use_case:borrow/inspect", "use_case:reserve#junior/inspect"],
    message: 'no flow from "filter" to "detail", needed by 2 use case(s)',
  };

  it("matches the owner of variant steps in refs and related, excluding other cases", async () => {
    expect((await forCase(spec, "reserve")).findings).toEqual([missingNode, missingEdge]);
    expect((await forCase(spec, "borrow")).findings).toEqual([missingEdge]);
  });

  it("matches a node and a screen through the family and keeps bare case ids on the missing pair", async () => {
    const page = await forScreen(spec, "catalog");
    expect(page.findings).toEqual([missingNode, missingEdge]);
    expect(page.missing_edges).toHaveLength(1);
    const pair = page.missing_edges[0]!;
    expect(pair).toMatchObject({ from: "filter", to: "detail" });
    expect([...pair.use_cases].sort()).toEqual(["borrow", "reserve"]);
  });

  it.each(["use_case:borrow", "screen:catalog"])(
    "is repeatable for %s with shuffled inputs",
    async (scope) => {
      const snapshot = analysisSnapshot(spec);
      const original = structuredClone(snapshot);
      const shuffled: Snapshot = {
        ...original,
        useCases: [...original.useCases].reverse(),
        personas: [...original.personas].reverse(),
        screens: [...original.screens].reverse(),
        edges: [...original.edges].reverse(),
      };
      const first = await context(snapshot, scope);
      expect(snapshot).toEqual(original);
      expect(await context(snapshot, scope)).toEqual(first);
      expect(await context(shuffled, scope)).toEqual(first);
    },
  );
});
