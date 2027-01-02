import { describe, expect, it } from "vitest";
import {
  analysisStep,
  findingsOf,
  notCheckableOf,
  readerJourney,
  type CaseSpec,
  type SnapshotSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot, type Snapshot } from "./index.js";

const CHECK = "journey.state_missing_on_path";
// A `self` start is given the state it requires (C39.3), so the rows on state hand the first visit over.
const handedOver = (useCases: CaseSpec[], extra?: SnapshotSpec) =>
  readerJourney(
    useCases,
    useCases.map(({ id }, index) => ({
      id,
      stage: id,
      ...(index === 0 ? { start: "handoff" } : {}),
      ...(index === useCases.length - 1 ? { end: true } : {}),
    })),
    extra,
  );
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
      [{ id: "extend", stage: "renew", start: "self", end: true }],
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

  it("does not supply a loan to the next visit by updating it", () => {
    const snapshot = readerJourney(
      [
        { id: "renew", reads: ["loan"], outputs: [{ object: "loan", example: { renewed: true } }] },
        { id: "review", reads: ["loan"] },
        { id: "borrow", creates: ["loan"] },
      ],
      [
        { id: "renew", stage: "renew", start: "self" },
        { id: "check", stage: "review", end: true },
      ],
    );
    expect(gaps(snapshot)).toEqual([
      {
        check: CHECK,
        id: "journey.state_missing_on_path|journey:reader/check|data_object:loan",
        severity: "gap",
        refs: ["journey:reader/check", "data_object:loan"],
        related: ["persona:reader", "use_case:review"],
        message: '"check" needs "data_object:loan", which is not there when coming from "renew"',
        on_journey: true,
      },
      {
        check: CHECK,
        id: "journey.state_missing_on_path|journey:reader/renew|data_object:loan",
        severity: "gap",
        refs: ["journey:reader/renew", "data_object:loan"],
        related: ["persona:reader", "use_case:renew"],
        message: '"renew" needs "data_object:loan", which no earlier visit provides',
        on_journey: true,
      },
    ]);
  });

  it("does not require a case input that a step of the same path creates (C39.5)", () => {
    const snapshot = readerJourney([{ id: "borrow", reads: ["loan"], steps: [save] }]);
    expect(gaps(snapshot)).toEqual([]);
  });

  it("keeps the gap when the unknown step comes after the read", () => {
    const snapshot = readerJourney([
      { id: "borrow", steps: [read, analysisStep("prepare-loan"), save] },
    ]);
    expect(gaps(snapshot)).toEqual([missingLoan]);
  });

  it("keeps the input gap when an unknown step precedes a later read", () => {
    const snapshot = readerJourney([
      { id: "borrow", reads: ["loan"], steps: [analysisStep("prepare-loan"), read, save] },
    ]);
    expect(gaps(snapshot)).toEqual([missingLoan]);
  });

  it.each([undefined, "quick"])(
    "needs data at the base step before a read (variant %s)",
    (variant) => {
      const snapshot = readerJourney(
        [
          {
            id: "borrow",
            steps: [analysisStep("prepare-loan"), read, save],
            variants: [{ id: "quick", title: "Quick checkout", when: { mode: ["quick"] } }],
          },
        ],
        [{ id: "borrow", stage: "borrow", start: "self", end: true, variant }],
      );
      const result = analyzeSnapshot(snapshot);
      expect(notCheckableOf(result, CHECK)).toEqual([
        {
          check: CHECK,
          ref: "use_case:borrow/prepare-loan",
          data_needed: 'data (before/after) for "loan"',
        },
      ]);
      expect(findingsOf(result, CHECK)).toEqual([]);
    },
  );
});

describe(`${CHECK}: replaced steps without data`, () => {
  const run = (action: string, object: string, variant?: string) => {
    const step = analysisStep("confirm", { action });
    const snapshot = readerJourney(
      [
        {
          id: "borrow",
          steps: [analysisStep("confirm", { action: "Save loan" })],
          variants: [
            {
              id: "quick",
              title: "Quick checkout",
              when: { mode: ["quick"] },
              steps: [{ op: "replace", step_id: "confirm", step }],
            },
          ],
        },
        { id: "review", reads: [object] },
        { id: "issue", creates: ["loan", "receipt"] },
      ],
      [
        { id: "borrow", stage: "borrow", start: "self", variant },
        { id: "check", stage: "review", end: true },
      ],
    );
    return analyzeSnapshot(snapshot);
  };

  it.each([
    ["Save loan and receipt", "loan", "quick", "use_case:borrow#quick/confirm"],
    ["Save loan and receipt", "receipt", "quick", "use_case:borrow#quick/confirm"],
    ["Greet reader", "loan", "base", "use_case:borrow/confirm"],
  ] as const)(
    "with replacement '%s', needs data for %s on the %s path",
    (action, object, variant, ref) => {
      const result = run(action, object, variant === "base" ? undefined : variant);
      expect(findingsOf(result, CHECK)).toEqual([]);
      expect(notCheckableOf(result, CHECK)).toEqual([
        { check: CHECK, ref, data_needed: `data (before/after) for "${object}"` },
      ]);
    },
  );

  it("keeps the loan gap when the replacement only greets the reader", () => {
    const result = run("Greet reader", "loan", "quick");
    expect(notCheckableOf(result, CHECK)).toEqual([]);
    expect(findingsOf(result, CHECK)).toEqual([
      {
        check: CHECK,
        id: "journey.state_missing_on_path|journey:reader/check|data_object:loan",
        severity: "gap",
        refs: ["journey:reader/check", "data_object:loan"],
        related: ["persona:reader", "use_case:review"],
        message: '"check" needs "data_object:loan", which is not there when coming from "borrow"',
        on_journey: true,
      },
    ]);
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

  const collectAfter = (action: string) =>
    readerJourney(
      [
        { id: "prepare", steps: [analysisStep("check", { action })] },
        { id: "collect", state: [reserved] },
      ],
      undefined,
      {
        ...world,
        dataObjects: [
          { id: "copy", name: "Copy" },
          { id: "loan", name: "Loan" },
        ],
      },
    );

  it("needs the earlier copy step's data to check the reservation of copy-emma", () => {
    const result = analyzeSnapshot(collectAfter("Check the copy"));
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual([
      {
        check: CHECK,
        ref: "use_case:prepare/check",
        data_needed: 'data (before/after) for "copy"',
      },
    ]);
  });

  it("keeps the reservation gap when the earlier step only names a loan", () => {
    expect(gaps(collectAfter("Check the loan"))).toEqual([
      {
        check: CHECK,
        id: "journey.state_missing_on_path|journey:reader/collect|state:copy.reserved",
        severity: "gap",
        refs: ["journey:reader/collect", "state:copy.reserved"],
        related: ["persona:reader", "use_case:collect"],
        message:
          '"collect" needs "state:copy.reserved", which is not there when coming from "prepare"',
        on_journey: true,
      },
    ]);
  });

  const verification = (onPath: boolean) => {
    const subjects = ["clerk", "reader"];
    const state = subjects.map((subject) => ({ subject, property: "verified", value: true }));
    return readerJourney(
      [
        { id: "verify", outputs: [{ object: "card", example: { verified: true } }] },
        { id: "borrow", state },
      ],
      onPath ? undefined : [{ id: "borrow", stage: "borrow", start: "self", end: true }],
      { personas: subjects.map((id) => ({ id })) },
    );
  };

  it("keeps separate persona keys when only an off-path case produces verified", () => {
    expect(gaps(verification(false))).toEqual(
      ["state:clerk.verified", "state:reader.verified"].map((ref) => ({
        check: CHECK,
        id: `${CHECK}|journey:reader/borrow|${ref}`,
        severity: "gap",
        refs: ["journey:reader/borrow", ref],
        related: ["persona:reader", "use_case:borrow"],
        message: `"borrow" needs "${ref}", which no earlier visit provides`,
        on_journey: true,
      })),
    );
  });

  it("matches both personas to one earlier producer of verified", () => {
    expect(gaps(verification(true))).toEqual([]);
  });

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
    const snapshot = handedOver([{ id: "collect", ...extra }], world);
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
        { id: "adult", stage: "collect", start: "self" },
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
        { id: "join", stage: "reserve", start: "self", variant: "queue" },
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
    // A subject that could name a data object; `system` cannot and is not listed (C39.7).
    const atHall = { subject: "hall", property: "available", value: true };
    const result = analyzeSnapshot(
      handedOver([{ id: "collect", state: [atHall] }], { entities: [{ id: "hall" }] }),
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

describe(`${CHECK}: state at the branch point`, () => {
  const declined = { subject: "session-request", property: "declined", value: true };
  const noTime = {
    id: "no-time",
    title: "No time",
    from: "choose-answer",
    when: [declined],
    steps: [analysisStep("suggest-another-day")],
  };
  const choose = data("choose-answer", "request", {
    before: { declined: false },
    after: { declined: true },
  });
  const unknown = analysisStep("choose-answer", { action: "Answer the request" });
  const missingDeclined = {
    check: CHECK,
    id: "journey.state_missing_on_path|journey:reader/no|state:request.declined",
    severity: "gap",
    refs: ["journey:reader/no", "state:request.declined"],
    related: ["persona:reader", "use_case:answer"],
    message: '"no" needs "state:request.declined", which is not there when coming from "ask"',
    on_journey: true,
  };

  const reply = (steps: ReturnType<typeof analysisStep>[], extra: Record<string, unknown> = {}) =>
    readerJourney(
      [
        { id: "ask", outputs: [{ object: "request", example: { open: true } }] },
        { id: "answer", steps, branches: [noTime], ...extra },
      ],
      [
        { id: "ask", stage: "ask", start: "self" },
        { id: "no", stage: "decline", end: true },
      ],
      {
        entities: [{ id: "session-request", object: "request" }],
        stages: [
          { id: "ask", use_case: "ask" },
          { id: "decline", use_case: "answer", branch: "no-time" },
        ],
      },
    );

  it.each([
    ["before", "confirm"],
    ["at", "choose-answer"],
  ])("meets the entity's branch condition with a change %s the from step", (_when, from) => {
    const snapshot = reply([choose, analysisStep("confirm")], {
      branches: [{ ...noTime, from }],
    });
    expect(gaps(snapshot)).toEqual([]);
  });

  it("keeps the gap when the main step produces the state only after rejoining", () => {
    const snapshot = reply([analysisStep("review"), choose], {
      branches: [{ ...noTime, from: "review", rejoin: "choose-answer" }],
    });
    expect(gaps(snapshot)).toEqual([missingDeclined]);
  });

  it.each([
    ["another property", "request", { accepted: true }],
    ["another object", "invitation", { declined: true }],
  ] as const)("keeps the gap when the from step writes %s", (_what, object, after) => {
    expect(gaps(reply([data("choose-answer", object, { after })]))).toEqual([missingDeclined]);
  });

  it("needs the unknown main step's data to check the branch condition", () => {
    const result = analyzeSnapshot(reply([unknown]));
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual([
      {
        check: CHECK,
        ref: "use_case:answer/choose-answer",
        data_needed: 'data (before/after) for "request"',
      },
    ]);
  });

  it.each([
    ["the case's state", { state: [declined] }, { property: "open" }],
    [
      "the trigger's state",
      { trigger: { text: "A request", state: [declined] } },
      { property: "open" },
    ],
    ["the case's state beside the same condition", { state: [declined] }, { property: "declined" }],
  ])("meets only branch conditions by main steps, not %s (C28)", (_what, extra, condition) => {
    const when = [{ ...declined, ...condition }];
    const snapshot = reply([choose], { ...extra, branches: [{ ...noTime, when }] });
    expect(gaps(snapshot)).toEqual([missingDeclined]);
  });

  it("keeps the case state gap because the unknown main step runs after entry", () => {
    const open = { ...declined, property: "open" };
    const snapshot = reply([unknown], {
      state: [declined],
      branches: [{ ...noTime, when: [open] }],
    });
    expect(gaps(snapshot)).toEqual([missingDeclined]);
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
        { id: "web", stage: "online", start: "self", end: true },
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
        { id: "reserve", stage: "hold", start: "self" },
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
