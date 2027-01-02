import { describe, expect, it } from "vitest";
import {
  analysisSnapshot,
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
const add = {
  id: "add",
  steps: [
    analysisStep("save-opening-days", {
      data: [{ object: "opening-day", after: { day: "Monday" } }],
    }),
  ],
};
const plan = { id: "plan", reads: ["opening-day"] };
const unknown = { id: "save", steps: [analysisStep("save-opening-days")] };
const gaps = (snapshot: Snapshot) => {
  const result = analyzeSnapshot(snapshot);
  expect(notCheckableOf(result, CHECK)).toEqual([]);
  return findingsOf(result, CHECK);
};

describe(`${CHECK}: paths within a journey`, () => {
  const onboarding = (
    kind: "sequence" | "alternative" | "wait",
    later: CaseSpec,
    now: CaseSpec = add,
  ) =>
    readerJourney(
      [{ id: "welcome" }, now, later, plan],
      [
        {
          id: "choose",
          stage: "welcome",
          start: "handoff",
          next: [
            { to: "now", kind: "alternative", label: "Add opening days" },
            { to: "later", kind: "alternative", label: "Later" },
          ],
        },
        { id: "now", stage: now.id, next: [{ to: "next", kind: "sequence" }] },
        { id: "later", stage: later.id, next: [{ to: "next", kind }] },
        { id: "next", stage: "plan", end: true },
      ],
    );

  const missingDay = {
    check: CHECK,
    id: "journey.state_missing_on_path|journey:reader/next|data_object:opening-day",
    severity: "hint",
    refs: ["journey:reader/next", "data_object:opening-day"],
    related: ["persona:reader", "use_case:plan"],
    on_journey: true,
  };

  it.each(["sequence", "alternative", "wait"] as const)(
    "reports the missing opening day when Later leads to the next visit by %s",
    (kind) => {
      expect(gaps(onboarding(kind, { id: "skip" }))).toEqual([
        {
          ...missingDay,
          message:
            '"next" needs "data_object:opening-day", which is not there when coming from "later"',
        },
      ]);
    },
  );

  it("accepts a creation along both alternatives", () => {
    expect(gaps(onboarding("sequence", { id: "defaults", creates: ["opening-day"] }))).toEqual([]);
  });

  it("starts empty even when an incoming sequence provides the required object", () => {
    const snapshot = readerJourney(
      [add, plan],
      [
        { id: "now", stage: "add", start: "handoff" },
        { id: "next", stage: "plan", start: "handoff", end: true },
      ],
    );
    expect(gaps(snapshot)).toEqual([
      {
        ...missingDay,
        message: '"next" needs "data_object:opening-day", which no earlier visit provides',
      },
    ]);
  });

  it.each([
    ["skip", "add", "add", "now"],
    ["add", "skip", "add", "postpone"],
    ["add", "add", "skip", "defer"],
    ["add", "skip", "skip", "postpone"],
  ])(
    "intersects %s, %s and %s and names the first predecessor lacking the day (%s)",
    (now, postpone, defer, first) => {
      const snapshot = readerJourney(
        [add, plan, { id: "skip" }],
        [
          { id: "now", stage: now, start: "handoff", next: [{ to: "next", kind: "sequence" }] },
          {
            id: "postpone",
            stage: postpone,
            start: "handoff",
            next: [{ to: "next", kind: "alternative" }],
          },
          { id: "defer", stage: defer, start: "handoff", next: [{ to: "next", kind: "wait" }] },
          { id: "next", stage: "plan", end: true },
        ],
      );
      expect(gaps(snapshot)).toEqual([
        {
          ...missingDay,
          message: `"next" needs "data_object:opening-day", which is not there when coming from "${first}"`,
        },
      ]);
    },
  );

  it("unions each merge with the ordinary incoming path and passes everything on", () => {
    const snapshot = readerJourney(
      [
        { id: "begin" },
        add,
        { id: "roster", creates: ["member"] },
        { id: "book", creates: ["copy"] },
        { id: "review", reads: ["copy", "member", "opening-day"] },
      ],
      [
        {
          id: "start",
          stage: "begin",
          start: "handoff",
          next: [
            { to: "days", kind: "sequence" },
            { to: "people", kind: "sequence" },
            { to: "books", kind: "sequence" },
          ],
        },
        { id: "days", stage: "add", next: [{ to: "join", kind: "sequence" }] },
        { id: "people", stage: "roster", next: [{ to: "join", kind: "merge" }] },
        { id: "books", stage: "book", next: [{ to: "join", kind: "merge" }] },
        { id: "join", stage: "begin" },
        { id: "check", stage: "review", end: true },
      ],
    );
    expect(gaps(snapshot)).toEqual([]);
  });

  it("does not feed a later creation back through a loop", () => {
    const snapshot = readerJourney(
      [{ id: "welcome" }, plan, add, unknown],
      [
        { id: "start", stage: "welcome", start: "handoff" },
        { id: "next", stage: "plan" },
        { id: "save", stage: "add" },
        { id: "edit", stage: "save", end: true, next: [{ to: "next", kind: "loop" }] },
      ],
    );
    expect(gaps(snapshot)).toMatchObject([
      {
        refs: ["journey:reader/next", "data_object:opening-day"],
        message: expect.stringContaining('when coming from "start"'),
      },
    ]);
  });

  it.each([
    ["on the first alternative", () => onboarding("alternative", add, unknown)],
    ["on the second alternative", () => onboarding("alternative", unknown)],
    ["before an intermediate visit", () => readerJourney([unknown, { id: "pause" }, plan, add])],
  ] as const)("needs data for an unknown step %s", (_where, build) => {
    const result = analyzeSnapshot(build());
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual([
      {
        check: CHECK,
        ref: "use_case:save/save-opening-days",
        data_needed: 'data (before/after) for "opening-day"',
      },
    ]);
  });

  it("does not let an unknown step on a disconnected strand hide a gap", () => {
    const snapshot = readerJourney(
      [unknown, plan, add],
      [
        { id: "save", stage: "save", start: "handoff", end: true },
        { id: "next", stage: "plan", start: "handoff", end: true },
      ],
    );
    expect(gaps(snapshot).map((f) => f.refs)).toEqual([
      ["journey:reader/next", "data_object:opening-day"],
    ]);
  });
});

describe(`${CHECK}: meetings`, () => {
  const analyze = (spec: SnapshotSpec) => analyzeSnapshot(analysisSnapshot(spec));

  it("unions invitations, requests and answers with the receiving persona's own path", () => {
    const senders = [
      { id: "host", kind: "invitation", object: "invite" },
      { id: "clerk", kind: "request", object: "request" },
      { id: "volunteer", kind: "answer", object: "reply" },
    ];
    const useCases = [
      ...senders.map(({ id, object }) => ({
        id,
        outputs: [{ object, example: { sent: true } }],
      })),
      add,
      {
        id: "review",
        reads: ["invite", "request", "reply", "opening-day"],
        state: [{ subject: "first-reply", property: "sent", value: true }],
      },
    ];
    const result = analyze({
      useCases,
      entities: [{ id: "first-reply", object: "reply" }],
      stages: useCases.map(({ id }) => ({ id, use_case: id })),
      personas: ["reader", ...senders.map(({ id }) => id)].map((id) => ({ id })),
      journeys: [
        {
          id: "reader",
          visits: [
            { id: "prepare", stage: "add", start: "handoff" },
            { id: "check", stage: "review", end: true },
          ],
        },
        ...senders.map(({ id, kind }) => ({
          id,
          visits: [
            {
              id: "send",
              stage: id,
              start: "handoff",
              end: true,
              meets: [{ journey: "reader", visit: "check", kind }],
            },
          ],
        })),
      ],
    });
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual([]);
  });

  it("carries nothing across a joint meeting", () => {
    const result = analyze({
      useCases: [add, plan, { id: "begin" }],
      stages: ["add", "plan", "begin"].map((id) => ({ id, use_case: id })),
      personas: [{ id: "host" }, { id: "reader" }],
      journeys: [
        {
          id: "host",
          visits: [
            {
              id: "save",
              stage: "add",
              start: "handoff",
              end: true,
              meets: [{ journey: "reader", visit: "check", kind: "joint" }],
            },
          ],
        },
        {
          id: "reader",
          visits: [
            { id: "open", stage: "begin", start: "handoff" },
            { id: "check", stage: "plan", end: true },
          ],
        },
      ],
    });
    expect(findingsOf(result, CHECK)).toMatchObject([
      {
        refs: ["journey:reader/check", "data_object:opening-day"],
        message: expect.stringContaining('when coming from "open"'),
      },
    ]);
  });

  it("rejects the later meeting by journey id and excludes its contribution to state", () => {
    const meeting = "journey.unmatched_meeting_point";
    const pairs = [
      { from: "host", to: "reader" },
      { from: "reader", to: "host" },
    ];
    const spec: SnapshotSpec = {
      personas: pairs.map(({ from }) => ({ id: from })),
      useCases: [
        { id: "open" },
        { id: "host", reads: ["reply"], creates: ["invite"] },
        { id: "reader", reads: ["invite"], creates: ["reply"] },
      ],
      stages: ["open", "host", "reader"].map((id) => ({ id, use_case: id })),
      journeys: pairs.map(({ from, to }) => ({
        id: from,
        visits: [
          { id: "begin", stage: "open", start: "self" },
          { id: "receive", stage: from },
          {
            id: "send",
            stage: "open",
            end: true,
            meets: [{ journey: to, visit: "receive", kind: "request" }],
          },
        ],
      })),
    };
    const result = analyze(spec);
    expect(findingsOf(result, meeting)).toEqual([
      {
        check: meeting,
        id: "journey.unmatched_meeting_point|journey:reader/send|journey:host/receive",
        severity: "inconsistency",
        refs: ["journey:reader/send", "journey:host/receive"],
        related: [],
        on_journey: true,
        message: '"send" meets "host/receive", which comes earlier',
      },
    ]);
    expect(notCheckableOf(result, CHECK)).toEqual([]);
    expect(findingsOf(result, CHECK)).toEqual([
      {
        check: CHECK,
        id: "journey.state_missing_on_path|journey:host/receive|data_object:reply",
        severity: "hint",
        refs: ["journey:host/receive", "data_object:reply"],
        related: ["persona:host", "use_case:host"],
        on_journey: true,
        message: '"receive" needs "data_object:reply", which is not there when coming from "begin"',
      },
    ]);
    expect(analyze({ ...spec, journeys: [...spec.journeys!].reverse() })).toEqual(result);
  });
});
