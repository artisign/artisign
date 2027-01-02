import { describe, expect, it } from "vitest";
import {
  analysisStep,
  findingsOf,
  notCheckableOf,
  readerJourney as anyJourney,
  type CaseSpec,
  type SnapshotSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot, type Snapshot } from "./index.js";

const CHECK = "journey.state_missing_on_path";
// A `handoff` start is checked like any visit; a `self` start is given what it requires (C38.6, less-noise.test.ts).
const readerJourney = (
  useCases: CaseSpec[],
  visits: Parameters<typeof anyJourney>[1] = useCases.map(({ id }, index) => ({
    id,
    stage: id,
    ...(index === 0 ? { start: "handoff" } : {}),
    ...(index === useCases.length - 1 ? { end: true } : {}),
  })),
  extra?: SnapshotSpec,
) => anyJourney(useCases, visits, extra);
const gaps = (snapshot: Snapshot) => {
  const result = analyzeSnapshot(snapshot);
  expect(notCheckableOf(result, CHECK)).toEqual([]);
  return findingsOf(result, CHECK);
};
const data = (id: string, object: string, change: Record<string, unknown> = {}) =>
  analysisStep(id, { data: [{ object, ...change }] });
const create = (object: string) => data(`save-${object}`, object, { after: { code: "a" } });

describe(`${CHECK}: required objects`, () => {
  const before = { status: "new" };
  const after = { status: "returned" };
  const read = data("look", "loan");
  const save = create("loan");
  const missingLoan = {
    check: CHECK,
    id: "journey.state_missing_on_path|journey:reader/borrow|data_object:loan",
    severity: "hint",
    refs: ["journey:reader/borrow", "data_object:loan"],
    related: ["persona:reader", "use_case:borrow"],
    message: '"borrow" needs "data_object:loan", which no earlier visit provides',
    on_journey: true,
  };

  it.each([
    ["read", {}],
    ["read with empty records", { before: {}, after: {} }],
    ["read of unchanged fields", { before, after: before }],
    ["update", { before, after }],
    ["delete with before alone", { before }],
    ["delete with empty after", { before, after: {} }],
  ])("starts empty and requires a loan for this operation before creation: %s", (_what, change) => {
    const snapshot = readerJourney([
      { id: "borrow", steps: [data("check", "loan", change), save] },
    ]);
    expect(gaps(snapshot)).toEqual([missingLoan]);
  });

  it.each([{ after }, { before: {}, after }])("allows creation before a read with %j", (change) => {
    expect(
      gaps(readerJourney([{ id: "borrow", steps: [data("store", "loan", change), read] }])),
    ).toEqual([]);
  });

  it("uses project-wide creators, including cases outside the journey", () => {
    const snapshot = readerJourney(
      [
        { id: "renew", reads: ["loan", "catalog"] },
        { id: "borrow", creates: ["loan"] },
      ],
      [{ id: "extend", stage: "renew", start: "handoff", end: true }],
    );
    expect(gaps(snapshot).map((f) => f.refs)).toEqual([
      ["journey:reader/extend", "data_object:loan"],
    ]);
  });

  it("leaves objects with no creator to lifecycle, including outputs that update inputs", () => {
    expect(
      gaps(
        readerJourney([
          { id: "renew", reads: ["loan"], creates: ["loan"] },
          { id: "return", steps: [data("remove", "loan", { before })] },
        ]),
      ),
    ).toEqual([]);
  });

  it("does not require a case input that a later step of the same path creates (C38.8)", () => {
    const snapshot = readerJourney([{ id: "borrow", reads: ["loan"], steps: [save] }]);
    expect(gaps(snapshot)).toEqual([]);
  });

  it("keeps the gap when the unknown step comes after the read", () => {
    const snapshot = readerJourney([
      { id: "borrow", steps: [read, analysisStep("prepare-loan"), save] },
    ]);
    expect(gaps(snapshot)).toEqual([missingLoan]);
  });

  it("needs data for an unknown step before a read in the same visit", () => {
    const snapshot = readerJourney([
      { id: "borrow", steps: [analysisStep("prepare-loan"), read, save] },
    ]);
    const result = analyzeSnapshot(snapshot);
    expect(notCheckableOf(result, CHECK)).toEqual([
      {
        check: CHECK,
        ref: "use_case:borrow/prepare-loan",
        data_needed: 'data (before/after) for "loan"',
      },
    ]);
    expect(findingsOf(result, CHECK)).toEqual([]);
  });
});

describe(`${CHECK}: state keys`, () => {
  const world = {
    entities: [
      { id: "copy-emma", object: "copy" },
      { id: "copy-dune", object: "copy" },
    ],
  };
  const reserved = { subject: "copy-emma", property: "reserved", value: true };
  const onShelf = { subject: "system", property: "available", value: true };
  const variant = { id: "child", title: "Child", when: { age: ["child"] }, state: [reserved] };

  it.each([
    ["case state", { state: [reserved] }],
    ["trigger state", { trigger: { text: "Ready", state: [reserved] } }],
    [
      "both sources and two instances",
      {
        state: [reserved],
        trigger: { text: "Ready", state: [{ ...reserved, subject: "copy-dune" }] },
      },
    ],
  ])("uses the object in the ref once for %s", (_where, extra) => {
    const snapshot = readerJourney([{ id: "collect", ...extra }], undefined, world);
    expect(gaps(snapshot)).toEqual([
      {
        check: CHECK,
        id: "journey.state_missing_on_path|journey:reader/collect|state:copy.reserved",
        severity: "hint",
        refs: ["journey:reader/collect", "state:copy.reserved"],
        related: ["persona:reader", "use_case:collect"],
        message: '"collect" needs "state:copy.reserved", which no earlier visit provides',
        on_journey: true,
      },
    ]);
  });

  it("selects only the visit's variant and names its base case in related", () => {
    const snapshot = readerJourney(
      [{ id: "collect", variants: [variant] }],
      [
        { id: "adult", stage: "collect", start: "handoff" },
        { id: "child", stage: "collect", variant: "child", end: true },
      ],
      world,
    );
    expect(gaps(snapshot)).toMatchObject([
      {
        refs: ["journey:reader/child", "state:copy.reserved"],
        related: ["persona:reader", "use_case:collect"],
      },
    ]);
  });

  it("uses the variant's output in place of the base output", () => {
    const snapshot = readerJourney(
      [
        {
          id: "reserve",
          outputs: [{ object: "copy", example: { reserved: true } }],
          variants: [
            {
              id: "queue",
              title: "Queue",
              when: { demand: ["high"] },
              outputs: [{ object: "copy", example: { queued: true } }],
            },
          ],
        },
        { id: "collect", state: [reserved, { ...reserved, property: "queued" }] },
      ],
      [
        { id: "join", stage: "reserve", start: "handoff", variant: "queue" },
        { id: "check", stage: "collect", end: true },
      ],
      world,
    );
    expect(gaps(snapshot).map((f) => f.refs)).toEqual([
      ["journey:reader/check", "state:copy.reserved"],
    ]);
  });

  it.each([
    ["step after", { steps: [data("hold", "copy", { after: { is_reserved: false } })] }],
    ["output example", { outputs: [{ object: "copy", example: { is_reserved: false } }] }],
  ])("matches normalised properties in a %s without evaluating values", (_where, extra) => {
    const snapshot = readerJourney(
      [
        { id: "reserve", ...extra },
        { id: "collect", state: [{ ...reserved, property: "isReserved" }] },
      ],
      undefined,
      world,
    );
    expect(gaps(snapshot)).toEqual([]);
  });

  it("does not satisfy an entity key with the same property on another object", () => {
    const snapshot = readerJourney(
      [
        { id: "reserve", steps: [data("hold", "room", { after: { reserved: true } })] },
        { id: "collect", state: [reserved] },
      ],
      undefined,
      world,
    );
    expect(gaps(snapshot).map((f) => f.refs)).toEqual([
      ["journey:reader/collect", "state:copy.reserved"],
    ]);
  });

  it("cannot check a wildcard key with no producer anywhere", () => {
    // A subject that could name a data object; `system` cannot and is not listed (C38.11).
    const atHall = { subject: "hall", property: "available", value: true };
    const result = analyzeSnapshot(
      readerJourney([{ id: "collect", state: [atHall] }], undefined, {
        entities: [{ id: "hall" }],
      }),
    );
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual([
      {
        check: CHECK,
        ref: "journey:reader/collect",
        data_needed: 'an entity with "object" for "hall"',
      },
    ]);
  });

  it("uses any object's producer for a wildcard and keeps the authored subject in a gap", () => {
    const snapshot = readerJourney(
      [
        { id: "collect", state: [onShelf] },
        { id: "return", steps: [data("put-back", "copy", { after: { available: true } })] },
      ],
      [
        { id: "early", stage: "collect", start: "handoff" },
        { id: "back", stage: "return" },
        { id: "later", stage: "collect", end: true },
      ],
    );
    expect(gaps(snapshot).map((f) => f.refs)).toEqual([
      ["journey:reader/early", "state:system.available"],
    ]);
  });
});

describe(`${CHECK}: branch stages`, () => {
  const when = [{ subject: "copy-emma", property: "reserved", value: true }];
  const branch = { id: "pickup", title: "Pick up", when, steps: [create("slip")] };
  const desk = { id: "desk", use_case: "borrow", branch: "pickup" };
  const online = { id: "online", use_case: "borrow" };
  const world: SnapshotSpec = {
    entities: [
      { id: "copy-emma", object: "copy" },
      { id: "first-loan", object: "loan" },
    ],
    stages: [desk, online],
  };
  const borrow: CaseSpec = {
    id: "borrow",
    steps: [create("card"), create("receipt"), create("stamp")],
    outputs: [{ object: "loan", example: { active: true } }],
    branches: [branch],
  };

  it("requires when only on the chosen branch, even without a from step", () => {
    const snapshot = readerJourney(
      [borrow],
      [
        { id: "web", stage: "online", start: "handoff", end: true },
        { id: "desk", stage: "desk", start: "handoff", end: true },
      ],
      world,
    );
    expect(gaps(snapshot).map((f) => f.refs)).toEqual([
      ["journey:reader/desk", "state:copy.reserved"],
    ]);
  });

  it("requires only reads on the selected path, including the branch steps", () => {
    const snapshot = readerJourney(
      [
        { id: "issue", creates: ["ticket", "pass"] },
        {
          id: "borrow",
          steps: [data("check-pass", "pass")],
          branches: [{ ...branch, steps: [data("check-ticket", "ticket")] }],
        },
      ],
      [{ id: "take", stage: "desk", start: "handoff", end: true }],
      world,
    );
    expect(gaps(snapshot).map((f) => f.refs)).toEqual([
      ["journey:reader/take", "data_object:ticket"],
      ["journey:reader/take", "state:copy.reserved"],
    ]);
  });

  const run = (path: "main" | "exit" | "rejoin", from = "save-card") => {
    const rejoin = path === "rejoin" ? { rejoin: "save-stamp" } : {};
    const snapshot = readerJourney(
      [
        { id: "hold", steps: [data("hold", "copy", { after: { reserved: false } })] },
        { ...borrow, branches: [{ ...branch, from, ...rejoin }] },
        {
          id: "review",
          reads: ["card", "receipt", "stamp", "slip", "loan"],
          state: [{ subject: "first-loan", property: "active", value: true }],
        },
      ],
      [
        { id: "reserve", stage: "hold", start: "handoff" },
        { id: "take", stage: path === "main" ? "online" : "desk" },
        { id: "check", stage: "review", end: true },
      ],
      {
        ...world,
        stages: [
          desk,
          online,
          { id: "hold", use_case: "hold" },
          { id: "review", use_case: "review" },
        ],
      },
    );
    return gaps(snapshot).map((f) => f.refs);
  };

  it("keeps the prefix and branch steps on early exit, without the remaining steps or outputs", () => {
    expect(run("exit")).toEqual([
      ["journey:reader/check", "data_object:loan"],
      ["journey:reader/check", "data_object:receipt"],
      ["journey:reader/check", "data_object:stamp"],
      ["journey:reader/check", "state:loan.active"],
    ]);
  });

  it.each([
    ["save-receipt", ["data_object:loan", "data_object:stamp", "state:loan.active"]],
    ["save-stamp", []],
  ] as const)(
    "counts outputs only if the exit at %s includes the last main step",
    (from, missing) => {
      expect(run("exit", from)).toEqual(missing.map((item) => ["journey:reader/check", item]));
    },
  );

  it("counts the suffix and both output object and output state after rejoining", () => {
    expect(run("rejoin")).toEqual([["journey:reader/check", "data_object:receipt"]]);
  });

  it("does not include branch steps on the main path", () => {
    expect(run("main")).toEqual([["journey:reader/check", "data_object:slip"]]);
  });
});
