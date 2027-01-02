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
import { buildModel, dependencyIndex } from "./model.js";
import type { Edge, ScreenInfo } from "./types.js";

// ADR-019 C38, narrowed by C39: fewer findings nobody acts on. Every rule has a counter-row: a real gap is still reported.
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
    ["the one case also reads it in a step", [{ ...typed, steps: [look] }], "hint"],
    [
      "the one case also changes it in a step",
      [
        {
          ...typed,
          steps: [dataStep("edit", "card-number", { before: { n: 1 }, after: { n: 2 } })],
        },
      ],
      "hint",
    ],
    [
      "the one case also removes it in a step",
      [{ ...typed, steps: [dataStep("drop", "card-number", { before: { n: 1 } })] }],
      "hint",
    ],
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

  const asked = (op: string | undefined, value: unknown) => ({
    id: "collect",
    trigger: { text: "Asked", state: [{ ...need(value), ...(op ? { op } : {}) }] },
  });

  it.each([undefined, "eq"])("asks for nothing when op %s wants it absent", (op) => {
    const found = result(asked(op, 0));
    expect(findingsOf(found, PRODUCER)).toEqual([]);
    expect(findingsOf(found, ON_PATH)).toEqual([]);
  });

  it.each([
    ["gt", 0],
    ["gte", 0],
    ["lt", 0],
    ["ne", null],
    ["ne", false],
    ["ne", ""],
    ["in", [false]],
  ])("still requires what %s %j asks for", (op, value) => {
    const found = result(asked(op, value));
    expect(findingsOf(found, PRODUCER).map((f) => f.refs)).toEqual([["state:copy.reserved"]]);
    expect(pathRefs(found)).toEqual([["journey:reader/collect-1", "state:copy.reserved"]]);
  });

  it("keeps the absent state visible to the vocabulary check", () => {
    const found = analyze(
      [{ id: "collect", state: [need(false, "hold"), need(true, "hold-list")] }],
      copy,
    );
    expect(findingsOf(found, "vocabulary.near_duplicate").map((f) => f.refs)).toEqual([
      ["state:copy.hold", "state:copy.hold-list"],
    ]);
  });

  it("keeps the absent state visible to the dependencies of context", () => {
    const release = { id: "release", outputs: [{ object: "copy", example: { reserved: false } }] };
    const model = buildModel(
      analysisSnapshot({ ...copy, useCases: [{ id: "collect", state: [need(false)] }, release] }),
    );
    expect([...dependencyIndex(model)("collect").upstream.keys()]).toEqual(["release"]);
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

describe("C38.6: the state a self start requires is given", () => {
  const collect = { id: "collect", steps: [dataStep("look", "loan")], state: [need(true)] };
  const again = { ...collect, id: "return" };
  const loanAt = (visit: string) => [visit, "data_object:loan"];

  it("reports the data object there, not the state, and has the state from there on", () => {
    const result = onPath([collect, again, loanCreator], visits("self", "collect", "return"), copy);
    expect(pathRefs(result)).toEqual([loanAt("journey:reader/collect-0")]);
    expect(notCheckableOf(result, ON_PATH)).toEqual([]);
  });

  it("applies to a self start later in the list too", () => {
    const list: Visits = [
      { id: "enter", stage: "enter", start: "self", end: true },
      { id: "collect", stage: "collect", start: "self", end: true },
    ];
    const result = onPath([{ id: "enter" }, collect, loanCreator], list, copy);
    expect(pathRefs(result)).toEqual([loanAt("journey:reader/collect")]);
  });

  it("still leaves a state nobody produces to state.producer", () => {
    const result = onPath([collect, loanCreator], visits("self", "collect"), copy);
    expect(findingsOf(result, PRODUCER).map((f) => f.refs)).toEqual([["state:copy.reserved"]]);
  });

  it("still reports what a handoff start requires and nobody brings", () => {
    const result = onPath([collect, loanCreator], visits("handoff", "collect"), copy);
    expect(pathRefs(result).sort()).toEqual([
      loanAt("journey:reader/collect-0"),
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
      loanAt("journey:reader/collect-0"),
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

  const across = (kind: string, sender: CaseSpec) =>
    analyze([{ id: "enter" }, sender, using("return"), loanCreator], {
      ...copy,
      personas: [{ id: "reader" }, { id: "volunteer" }],
      stages: ["enter", "collect", "return"].map((id) => ({ id, use_case: id })),
      journeys: [
        {
          id: "reader",
          visits: [
            { id: "enter", stage: "enter", start: "self" },
            {
              id: "ask",
              stage: "collect",
              end: true,
              meets: [{ journey: "volunteer", visit: "answer", kind }],
            },
          ],
        },
        {
          id: "volunteer",
          visits: [
            { id: "open", stage: "enter", start: "self" },
            { id: "answer", stage: "return", end: true },
          ],
        },
      ],
    });

  it.each(["invitation", "request", "answer"])(
    "does not hand what is missing to another journey through a %s",
    (kind) => {
      expect(pathRefs(across(kind, using("collect"))).sort()).toEqual([
        ...both("journey:reader/ask"),
        ...both("journey:volunteer/answer"),
      ]);
    },
  );

  it("still hands over what the sender really produces", () => {
    const sender = {
      id: "collect",
      steps: [
        dataStep("save", "loan", { after: { status: "new" } }),
        dataStep("hold", "copy", { after: { reserved: true } }),
      ],
    };
    expect(pathRefs(across("request", sender))).toEqual([]);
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
  const creators: [string, CaseSpec][] = [
    ["a case gives it out", loanCreator],
    ["a step writes it without a before", { id: "lend", steps: [save] }],
    [
      "a step says it did not exist",
      {
        id: "lend",
        steps: [dataStep("make", "loan", { before: { exists: false }, after: { exists: true } })],
      },
    ],
  ];

  it.each(creators)("is an update when %s elsewhere", (_how, creator) => {
    const result = analyze([{ id: "borrow", steps: [set({ status: null })] }, creator]);
    expect(findingsOf(result, NEVER_READ, "data_object:loan")).toEqual([]);
    const path = onPath(
      [{ id: "borrow", steps: [set({ status: null })] }, creator],
      visits("handoff", "borrow"),
    );
    expect(pathRefs(path)).toEqual([["journey:reader/borrow-0", "data_object:loan"]]);
  });

  it("creates with a before that says it did not exist, not with one that says it did", () => {
    const made = (exists: boolean) =>
      analyze([
        {
          id: "borrow",
          steps: [dataStep("make", "loan", { before: { exists }, after: { status: "open" } })],
        },
        reader,
      ]);
    expect(findingsOf(made(false), NEVER_CREATED)).toEqual([]);
    expect(findingsOf(made(true), NEVER_CREATED, "data_object:loan")).toHaveLength(1);
  });

  it.each([
    ["reads", {}],
    ["updates", { before: { status: "a" }, after: { status: "b" } }],
    ["deletes", { before: { status: "a" } }],
  ])("still requires the input when a step %s it before one creates it", (_how, change) => {
    const result = onPath(
      [{ id: "borrow", reads: ["loan"], steps: [dataStep("first", "loan", change), save] }],
      visits("handoff", "borrow"),
    );
    expect(pathRefs(result)).toEqual([["journey:reader/borrow-0", "data_object:loan"]]);
  });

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
  const screens: ScreenInfo[] = [
    ...["catalog", "detail", "x", "y"].map((name) => ({ name })),
    { name: "x-empty", variant_of: "x", variant_kind: "state" },
  ];
  /** There is a way from catalog to detail, but not the flow itself. */
  const around = edges("catalog>x", "x>detail");
  const spec = { personas, screens, edges: around };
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

  const untargeted = [from, by("reader", "choose"), to];
  const through = (...pairs: string[]) =>
    analyze([{ id: "borrow", steps: untargeted }], { ...spec, edges: edges(...pairs) });

  it("names the first of several steps without a target, once for the pair", () => {
    const result = run(from, by("reader", "choose"), by("reader", "confirm"), to);
    expect(findingsOf(result, MISSING)).toEqual([]);
    expect(notCheckableOf(result, MISSING).map((n) => n.ref)).toEqual(["use_case:borrow/choose"]);
  });

  it("counts a route over a state variant", () => {
    const result = through("catalog>x-empty", "x>detail");
    expect(findingsOf(result, MISSING)).toEqual([]);
    expect(notCheckableOf(result, MISSING)).toHaveLength(1);
  });

  it.each([
    ["no flow leads on from the first", ["x>y"]],
    ["the only route runs the other way", ["detail>x", "x>catalog"]],
    ["the route stops halfway", ["catalog>x", "detail>y"]],
  ])("keeps the finding when %s", (_why, pairs) => {
    const result = through(...pairs);
    expect(findingsOf(result, MISSING)).toMatchObject(pair);
    expect(notCheckableOf(result, MISSING)).toEqual([]);
  });

  it("keeps the finding of a path that maps every step", () => {
    const result = analyze(
      [
        { id: "borrow", steps: untargeted },
        { id: "renew", steps: [from, to] },
      ],
      spec,
    );
    expect(findingsOf(result, MISSING)).toMatchObject([
      { ...pair[0], related: ["use_case:renew/c"] },
    ]);
    expect(notCheckableOf(result, MISSING).map((n) => n.ref)).toEqual(["use_case:borrow/choose"]);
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

describe("C43: the same values on both sides are a read", () => {
  const same = (value: Record<string, unknown>) =>
    dataStep("check", "loan", { before: value, after: { ...value } });
  const renew = { id: "renew", steps: [dataStep("look", "loan")] };
  const first = dataStep("set", "loan", { before: { status: null }, after: { status: "open" } });

  it.each([[{ exists: false }], [{ status: null }]])(
    "neither creates the object nor stops a first value from creating it, with %j",
    (value) => {
      const alone = analyze([{ id: "borrow", steps: [same(value)] }, renew]);
      expect(findingsOf(alone, NEVER_CREATED, "data_object:loan")).toHaveLength(1);
      const beside = analyze([
        { id: "borrow", steps: [same(value)] },
        { id: "lend", steps: [first] },
        renew,
      ]);
      expect(findingsOf(beside, NEVER_CREATED)).toEqual([]);
    },
  );

  it("creates when the two sides differ", () => {
    const made = dataStep("make", "loan", {
      before: { exists: false },
      after: { exists: true },
    });
    const result = analyze([{ id: "borrow", steps: [made] }, renew]);
    expect(findingsOf(result, NEVER_CREATED)).toEqual([]);
  });
});

describe("C43: an object that a world entity names is clearly created", () => {
  const useCases = [
    { id: "collect", steps: [dataStep("look", "copy")] },
    {
      id: "borrow",
      steps: [dataStep("set", "copy", { before: { holder: null }, after: { holder: "sam" } })],
    },
  ];
  const run = (extra: SnapshotSpec) =>
    pathRefs(onPath(useCases, visits("handoff", "collect", "borrow"), extra));

  it("takes the first value as an update, so the earlier visit misses nothing", () => {
    expect(run(copy)).toEqual([]);
  });

  it("creates with the first value when the entity names another object", () => {
    expect(run({ entities: [{ id: "desk-one", object: "desk" }] })).toEqual([
      ["journey:reader/collect-0", "data_object:copy"],
    ]);
  });
});

describe("C43: an assumed state belongs to its subject", () => {
  const online = (id: string, subject: string): CaseSpec => ({
    id,
    state: [{ subject, property: "online", value: true }],
  });
  const producer = { id: "open", outputs: [{ object: "desk", example: { online: true } }] };
  const run = (first: string) =>
    pathRefs(
      onPath(
        [online("enter", first), online("collect", "hall"), producer],
        visits("self", "enter", "collect"),
        { entities: [{ id: "hall" }] },
      ),
    );

  it("does not let the state of one subject cover that of another", () => {
    expect(run("reader")).toEqual([["journey:reader/collect-1", "state:hall.online"]]);
  });

  it("does not ask the same subject again", () => {
    expect(run("hall")).toEqual([]);
  });
});

describe("C38.7, C43.3: a join of a path that produces a state and one that assumes it", () => {
  const needs = (id: string): CaseSpec => ({
    id,
    state: [{ subject: "reader", property: "online", value: true }],
  });
  const useCases: CaseSpec[] = [
    { id: "enter" },
    { id: "login", steps: [dataStep("sign", "session", { after: { online: true } })] },
    needs("browse"),
    needs("collect"),
    { id: "skip" },
  ];
  const run = (ways: string[], browse: { start?: "self" } = {}) => {
    const list: Visits = [
      {
        id: "enter",
        stage: "enter",
        start: "handoff",
        next: ways.map((to) => ({ to, kind: "alternative" as const })),
      },
      ...ways.map((id) => ({
        id,
        stage: id,
        ...(id === "browse" ? browse : {}),
        next: [{ to: "collect", kind: "sequence" as const }],
      })),
      { id: "collect", stage: "collect", end: true },
    ];
    return pathRefs(onPath(useCases, list)).sort();
  };
  const at = (visit: string) => [`journey:reader/${visit}`, "state:reader.online"];

  it("reports it once, where it is assumed", () => {
    expect(run(["login", "browse"])).toEqual([at("browse")]);
  });

  it("reports nothing when that visit is a self start", () => {
    expect(run(["login", "browse"], { start: "self" })).toEqual([]);
  });

  it("still reports the join that a third path reaches without either", () => {
    expect(run(["login", "browse", "skip"])).toEqual([at("browse"), at("collect")]);
  });
});

describe("C45.1: what the constellation of a case contains exists", () => {
  const world = (held: Record<string, unknown>) => ({
    entities: [
      { id: "first-loan", object: "loan" },
      { id: "front-desk", object: "desk" },
    ],
    constellations: [
      { id: "borrower", relationships: [held] },
      { id: "visitor", relationships: [{ from: "reader", type: "visits", to: "front-desk" }] },
    ],
  });
  const holds = { from: "reader", type: "holds", to: "first-loan" };
  const collect = { id: "collect", reads: ["loan"], constellations: ["borrower"] };
  const missing = (visit: string) => [`journey:reader/${visit}`, "data_object:loan"];
  const run = (useCases: CaseSpec[], list: Visits, held: Record<string, unknown> = holds) =>
    pathRefs(onPath([...useCases, loanCreator], list, world(held)));

  it.each(["self", "handoff"] as const)("has the object at a first visit, start %s", (start) => {
    expect(run([collect], visits(start, "collect"))).toEqual([]);
  });

  it("finds the entity at either end of a relationship", () => {
    const heldBy = { from: "first-loan", type: "held-by", to: "reader" };
    expect(run([collect], visits("handoff", "collect"), heldBy)).toEqual([]);
  });

  it("has it from then on, at a visit without the constellation", () => {
    const enter = { id: "enter", constellations: ["borrower"] };
    const renew = { id: "return", reads: ["loan"] };
    expect(run([enter, renew], visits("handoff", "enter", "return"))).toEqual([]);
  });

  it.each([
    ["is in another constellation", ["visitor"]],
    ["has no constellation", []],
  ])("gives nothing to a case that %s", (_which, constellations) => {
    const other = { ...collect, constellations };
    expect(run([other], visits("handoff", "collect"))).toEqual([missing("collect-0")]);
  });

  it("needs the object in one of several constellations only", () => {
    const either = { ...collect, constellations: ["visitor", "borrower"] };
    expect(run([either], visits("handoff", "collect"))).toEqual([]);
  });

  it("gives the object only: a required property still needs its producer", () => {
    const renewed = {
      ...collect,
      state: [{ subject: "first-loan", property: "renewed", value: true }],
    };
    const result = onPath([renewed, loanCreator], visits("handoff", "collect"), world(holds));
    expect(pathRefs(result)).toEqual([["journey:reader/collect-0", "state:loan.renewed"]]);
    expect(findingsOf(result, PRODUCER).map((f) => f.refs)).toEqual([["state:loan.renewed"]]);
  });

  it.each([
    ["borrower", "visitor", [missing("collect")]],
    ["visitor", "borrower", []],
  ])("counts a variant with its own constellations: base %s, variant %s", (base, own, expected) => {
    const useCase = {
      ...collect,
      constellations: [base],
      variants: [{ id: "kid", title: "Kid", when: { a: ["b"] }, constellations: [own] }],
    };
    const list: Visits = [
      { id: "collect", stage: "collect", variant: "kid", start: "handoff", end: true },
    ];
    expect(run([useCase], list)).toEqual(expected);
  });
});
