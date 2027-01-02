import { describe, expect, it } from "vitest";
import {
  analysisSnapshot,
  analysisStep,
  findingsOf,
  notCheckableOf,
  readerJourney,
  type CaseSpec,
  type SnapshotSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot } from "./engine.js";
import type { Edge, ScreenInfo } from "./types.js";

// ADR-019 C38: fewer findings nobody acts on. Every rule has a counter-row: a real gap is still reported.
const analyze = (useCases: CaseSpec[], spec: SnapshotSpec = {}) =>
  analyzeSnapshot(analysisSnapshot({ ...spec, useCases }));

const OFF_CASE = "journey.off_journey.use_case";
const ON_PATH = "journey.state_missing_on_path";
const NEVER_READ = "lifecycle.data_object.never_read";
const NEVER_CREATED = "lifecycle.data_object.never_created";
const PRODUCER = "state.producer";
const MISSING = "flow.missing_edge";

const dataStep = (id: string, object: string, change: Record<string, unknown> = {}) =>
  analysisStep(id, { data: [{ object, ...change }] });

type Visits = NonNullable<Parameters<typeof readerJourney>[1]>;
/** Visits in list order; the first one starts as given, the last one ends. */
const visits = (first: "self" | "handoff", ...stages: string[]): Visits =>
  stages.map((stage, i) => ({
    id: `${stage}-${i}`,
    stage,
    ...(i === 0 ? { start: first } : {}),
    ...(i === stages.length - 1 ? { end: true } : {}),
  }));
const onPath = (useCases: CaseSpec[], list: Visits, extra: SnapshotSpec = {}) =>
  analyzeSnapshot(readerJourney(useCases, list, extra));
const pathRefs = (result: ReturnType<typeof analyzeSnapshot>) =>
  findingsOf(result, ON_PATH).map((f) => f.refs);

const copy = { entities: [{ id: "copy-dune", object: "copy" }] };
const need = (value: unknown, property = "reserved") => ({
  subject: "copy-dune",
  property,
  value,
});
const loanCreator = { id: "lend", creates: ["loan"] };

describe("C38.1: severities", () => {
  it("only hints at a use case off the journey, a state missing on a path and data nobody reads", () => {
    const result = onPath(
      [
        { id: "enter" },
        { id: "collect", steps: [dataStep("look", "loan")], creates: ["receipt"] },
        loanCreator,
      ],
      visits("self", "enter", "collect"),
    );
    for (const check of [OFF_CASE, ON_PATH, NEVER_READ]) {
      const found = findingsOf(result, check);
      expect(found.length, check).toBeGreaterThan(0);
      expect(new Set(found.map((f) => f.severity)), check).toEqual(new Set(["hint"]));
    }
  });
});

describe("C38.3: generated personas", () => {
  it("reports the authored persona without a use case and not the generated one", () => {
    const result = analyze([{ id: "browse" }], {
      personas: [{ id: "night-reader" }, { id: "sample-reader", generated: true }],
    });
    expect(findingsOf(result, "coverage.persona").map((f) => [f.refs[0], f.severity])).toEqual([
      ["persona:night-reader", "gap"],
    ]);
  });
});

describe("C38.4: an object that one case only takes as input", () => {
  const found = (useCases: CaseSpec[]) =>
    findingsOf(analyze(useCases), NEVER_CREATED, "data_object:card-number");
  const typed = { id: "register", reads: ["card-number"] };
  const look = dataStep("look", "card-number");

  it.each([
    ["one case", [typed]],
    [
      "one case and its variant",
      [{ ...typed, variants: [{ id: "kid", title: "Kid", when: { age: ["child"] } }] }],
    ],
    ["one case beside unrelated ones", [typed, { id: "browse" }]],
  ])("is no finding for %s", (_how, useCases) => {
    expect(found(useCases)).toEqual([]);
  });

  it.each([
    ["two cases take it as input", [typed, { ...typed, id: "renew" }], "gap"],
    ["another case reads it in a step", [typed, { id: "renew", steps: [look] }], "gap"],
    [
      "another case removes it",
      [typed, { id: "leave", steps: [dataStep("drop", "card-number", { before: { n: 1 } })] }],
      "gap",
    ],
    ["the one case reads it in a step only", [{ id: "register", steps: [look] }], "hint"],
    ["the one case gives it out again", [{ ...typed, creates: ["card-number"] }], "hint"],
  ])("stays a finding when %s", (_how, useCases, severity) => {
    expect(found(useCases).map((f) => f.severity)).toEqual([severity]);
  });
});

describe("C38.5: a required absence needs no producer", () => {
  const absent = [false, 0, null, ""] as const;
  const present = [true, 1, "ready", "false", "0"] as const;
  const requiring = (value: unknown): CaseSpec => ({ id: "collect", state: [need(value)] });
  const result = (useCase: CaseSpec) =>
    onPath([{ id: "enter" }, useCase], visits("self", "enter", "collect"), copy);

  it.each(absent)("requires %j from nobody", (value) => {
    const found = result(requiring(value));
    expect(findingsOf(found, PRODUCER)).toEqual([]);
    expect(findingsOf(found, ON_PATH)).toEqual([]);
  });

  it.each(present)("still requires %j", (value) => {
    const found = result(requiring(value));
    expect(findingsOf(found, PRODUCER).map((f) => f.refs)).toEqual([["state:copy.reserved"]]);
    expect(pathRefs(found)).toEqual([["journey:reader/collect-1", "state:copy.reserved"]]);
  });

  const no = [need(false)];
  it.each([
    ["a trigger state", { trigger: { text: "Free", state: no } }],
    [
      "a branch when",
      { branches: [{ id: "free", title: "Free", when: no, steps: [analysisStep("wait")] }] },
    ],
    ["a variant state", { variants: [{ id: "kid", title: "Kid", when: { a: ["b"] }, state: no }] }],
  ])("applies to %s", (_where, extra) => {
    expect(findingsOf(analyze([{ id: "collect", ...extra }], copy), PRODUCER)).toEqual([]);
  });

  it("names only the cases that need something to be there", () => {
    const found = analyze(
      [
        { id: "borrow", state: [need(false)] },
        { id: "collect", state: [need(true)] },
      ],
      copy,
    );
    expect(findingsOf(found, PRODUCER)).toMatchObject([{ related: ["use_case:collect"] }]);
  });
});

describe("C38.6: what a self start requires is given", () => {
  const collect = { id: "collect", steps: [dataStep("look", "loan")], state: [need(true)] };
  const again = { ...collect, id: "return" };

  it("reports nothing at the start and has it from there on", () => {
    const result = onPath([collect, again, loanCreator], visits("self", "collect", "return"), copy);
    expect(findingsOf(result, ON_PATH)).toEqual([]);
    expect(notCheckableOf(result, ON_PATH)).toEqual([]);
  });

  it("applies to a self start later in the list too", () => {
    const list: Visits = [
      { id: "enter", stage: "enter", start: "self", end: true },
      { id: "collect", stage: "collect", start: "self", end: true },
    ];
    expect(pathRefs(onPath([{ id: "enter" }, collect, loanCreator], list, copy))).toEqual([]);
  });

  it("still reports what a handoff start requires and nobody brings", () => {
    const result = onPath([collect, loanCreator], visits("handoff", "collect"), copy);
    expect(pathRefs(result).sort()).toEqual([
      ["journey:reader/collect-0", "data_object:loan"],
      ["journey:reader/collect-0", "state:copy.reserved"],
    ]);
  });

  it("still reports what a visit after the start needs on top", () => {
    const more = { id: "return", steps: [dataStep("pay", "fee")], state: [need(true, "paid")] };
    const result = onPath(
      [collect, more, loanCreator, { id: "charge", creates: ["fee"] }],
      visits("self", "collect", "return"),
      copy,
    );
    expect(pathRefs(result).sort()).toEqual([
      ["journey:reader/return-1", "data_object:fee"],
      ["journey:reader/return-1", "state:copy.paid"],
    ]);
  });
});

describe("C38.7: one gap, one finding", () => {
  const using = (id: string): CaseSpec => ({
    id,
    steps: [dataStep("look", "loan")],
    state: [need(true)],
  });
  const useCases = [{ id: "enter" }, using("collect"), using("return"), loanCreator];
  const both = (visit: string) => [
    [visit, "data_object:loan"],
    [visit, "state:copy.reserved"],
  ];

  it("reports a missing item at the first visit that needs it", () => {
    const result = onPath(useCases, visits("self", "enter", "collect", "return"), copy);
    expect(pathRefs(result).sort()).toEqual(both("journey:reader/collect-1"));
  });

  it("reports it at the first visit of each of two separate paths", () => {
    const list: Visits = [
      {
        id: "enter",
        stage: "enter",
        start: "self",
        next: [
          { to: "desk", kind: "alternative" },
          { to: "online", kind: "alternative" },
        ],
      },
      { id: "desk", stage: "collect", next: [{ to: "desk-back", kind: "sequence" }] },
      { id: "desk-back", stage: "return", end: true },
      { id: "online", stage: "return", next: [{ to: "online-back", kind: "sequence" }] },
      { id: "online-back", stage: "collect", end: true },
    ];
    expect(pathRefs(onPath(useCases, list, copy)).sort()).toEqual([
      ...both("journey:reader/desk"),
      ...both("journey:reader/online"),
    ]);
  });

  it("reports it in each of two journeys", () => {
    const journey = (id: string) => ({
      id,
      visits: visits("self", "enter", "collect", "return"),
    });
    const result = analyze(useCases, {
      ...copy,
      personas: [{ id: "reader" }, { id: "volunteer" }],
      stages: ["enter", "collect", "return"].map((id) => ({ id, use_case: id })),
      journeys: [journey("reader"), journey("volunteer")],
    });
    expect(pathRefs(result).sort()).toEqual([
      ...both("journey:reader/collect-1"),
      ...both("journey:volunteer/collect-1"),
    ]);
  });

  it("still reports the visit after a join that one of the paths reaches without it", () => {
    const list: Visits = [
      {
        id: "enter",
        stage: "enter",
        start: "self",
        next: [
          { to: "desk", kind: "alternative" },
          { to: "skip", kind: "alternative" },
        ],
      },
      { id: "desk", stage: "collect", next: [{ to: "back", kind: "sequence" }] },
      { id: "skip", stage: "enter", next: [{ to: "back", kind: "sequence" }] },
      { id: "back", stage: "return", end: true },
    ];
    expect(pathRefs(onPath(useCases, list, copy)).sort()).toEqual([
      ...both("journey:reader/back"),
      ...both("journey:reader/desk"),
    ]);
  });
});

describe("C38.8: a step that sets a value for the first time creates the object", () => {
  const set = (before: Record<string, unknown>) =>
    dataStep("set", "loan", { before, after: { status: "open", owner: "sam" } });
  const reader = { id: "renew", steps: [dataStep("look", "loan")] };
  const run = (before: Record<string, unknown>) =>
    analyze([{ id: "borrow", steps: [set(before)] }, reader]);

  it.each([[{ status: null }], [{ status: null, owner: null }]])(
    "creates the object when before is %j",
    (before) => {
      expect(findingsOf(run(before), NEVER_CREATED)).toEqual([]);
      const unread = analyze([{ id: "borrow", steps: [set(before)] }]);
      expect(findingsOf(unread, NEVER_READ, "data_object:loan")).toHaveLength(1);
    },
  );

  it.each([[{ status: "open" }], [{ status: null, owner: "kim" }], [{ status: false }]])(
    "is still an update when before is %j",
    (before) => {
      expect(findingsOf(run(before), NEVER_CREATED, "data_object:loan")).toHaveLength(1);
    },
  );

  const save = dataStep("save", "loan", { after: { status: "new" } });

  it.each([
    ["sets it for the first time", set({ status: null })],
    ["creates it", save],
  ])("does not require an input at a visit whose path %s", (_how, step) => {
    const result = onPath(
      [{ id: "borrow", reads: ["loan"], steps: [step] }],
      visits("handoff", "borrow"),
    );
    expect(findingsOf(result, ON_PATH)).toEqual([]);
  });

  it("still requires the input when only a branch that is not taken creates it", () => {
    const branch = {
      id: "new",
      title: "New",
      when: [{ subject: "system", property: "new", value: true }],
      steps: [save],
    };
    const result = onPath(
      [{ id: "borrow", reads: ["loan"], branches: [branch] }, loanCreator],
      visits("handoff", "borrow"),
    );
    expect(pathRefs(result)).toEqual([["journey:reader/borrow-0", "data_object:loan"]]);
  });
});

const personas = [{ id: "reader" }, { id: "librarian" }];
const edges = (...pairs: string[]): Edge[] =>
  pairs.map((pair, i) => {
    const [from_screen, to_screen] = pair.split(">") as [string, string];
    return { from_screen, from_node: `node-${i}`, event: "tap", to_screen };
  });
const by = (actor: string, id: string, target?: string) =>
  analysisStep(id, { actor, ...(target ? { target: { screen: target } } : {}) });

describe("C38.9: a state variant counts as its screen inside a family too", () => {
  const variant = (name: string, parent: string, kind: ScreenInfo["variant_kind"]) => ({
    name,
    variant_of: parent,
    variant_kind: kind,
  });
  const screens: ScreenInfo[] = [
    { name: "catalog" },
    variant("catalog-empty", "catalog", "state"),
    variant("detail", "catalog", "overlay"),
    variant("detail-empty", "detail", "state"),
    variant("detail-error", "detail-empty", "state"),
    variant("detail-zoom", "detail", "overlay"),
  ];
  const run = (edge: string) =>
    findingsOf(
      analyze(
        [{ id: "borrow", steps: [by("reader", "a", "catalog"), by("reader", "b", "detail")] }],
        { personas, screens, edges: edges(edge) },
      ),
      MISSING,
    );

  it.each(["catalog>detail-empty", "catalog>detail-error"])("takes %s as the flow", (edge) => {
    expect(run(edge)).toEqual([]);
  });

  it.each(["catalog>detail-zoom", "catalog>catalog-empty"])("does not take %s", (edge) => {
    expect(run(edge)).toMatchObject([
      { severity: "hint", refs: ["screen:catalog", "screen:detail"] },
    ]);
  });
});

describe("C38.10: a step without a target between two mapped steps", () => {
  const screens = ["catalog", "detail", "x", "y"].map((name) => ({ name }));
  const spec = { personas, screens, edges: edges("x>y") };
  const run = (...steps: unknown[]) => analyze([{ id: "borrow", steps }], spec);
  const from = by("reader", "a", "catalog");
  const to = by("reader", "c", "detail");
  const pair = [{ refs: ["screen:catalog", "screen:detail"] }];

  it("cannot check the pair and names the step", () => {
    const result = run(from, by("reader", "choose"), to);
    expect(findingsOf(result, MISSING)).toEqual([]);
    expect(notCheckableOf(result, MISSING)).toEqual([
      { check: MISSING, ref: "use_case:borrow/choose", data_needed: "target on the step" },
    ]);
  });

  it.each([
    ["another person", [from, by("librarian", "choose"), by("reader", "c", "detail")]],
    ["the system", [from, by("system", "choose"), to]],
    ["the viewer, before the first mapped step", [by("reader", "choose"), from, to]],
    ["the viewer, after the last mapped step", [from, to, by("reader", "choose")]],
  ])("still reports the missing flow for a step without target by %s", (_who, steps) => {
    const result = run(...steps);
    expect(findingsOf(result, MISSING)).toMatchObject(pair);
    expect(notCheckableOf(result, MISSING)).toEqual([]);
  });
});

describe("C38.11: no advice nobody can follow", () => {
  const requiring = (subject: string): CaseSpec => ({
    id: "collect",
    state: [{ subject, property: "online", value: true }],
  });
  const run = (subject: string, more: CaseSpec[] = []) =>
    onPath([{ id: "enter" }, requiring(subject), ...more], visits("self", "enter", "collect"), {
      entities: [{ id: "hall" }],
    });

  it.each(["system", "reader"])("does not list %s as not checkable", (subject) => {
    const result = run(subject);
    expect(notCheckableOf(result, PRODUCER)).toEqual([]);
    expect(notCheckableOf(result, ON_PATH)).toEqual([]);
  });

  it.each(["hall", "boiler"])("still lists %s, which could name a data object", (subject) => {
    const result = run(subject);
    expect(notCheckableOf(result, PRODUCER).map((n) => n.ref)).toEqual([`state:${subject}.online`]);
    expect(notCheckableOf(result, ON_PATH).map((n) => n.ref)).toEqual(["journey:reader/collect-1"]);
  });

  it.each(["system", "reader"])(
    "still reports a state of %s that some case produces but the path lacks",
    (subject) => {
      const producer = { id: "open", outputs: [{ object: "desk", example: { online: true } }] };
      expect(pathRefs(run(subject, [producer]))).toEqual([
        ["journey:reader/collect-1", `state:${subject}.online`],
      ]);
    },
  );
});
