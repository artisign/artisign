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
import { analyzeSnapshot, type Snapshot } from "./index.js";

const CHECK = "journey.state_missing_on_path";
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
  const onboarding = (kind: "sequence" | "alternative" | "wait", later: CaseSpec) =>
    readerJourney(
      [{ id: "welcome" }, add, later, plan],
      [
        {
          id: "choose",
          stage: "welcome",
          start: "self",
          next: [
            { to: "now", kind: "alternative", label: "Add opening days" },
            { to: "later", kind: "alternative", label: "Later" },
          ],
        },
        { id: "now", stage: "add", next: [{ to: "next", kind: "sequence" }] },
        { id: "later", stage: later.id, next: [{ to: "next", kind }] },
        { id: "next", stage: "plan", end: true },
      ],
    );

  it.each(["sequence", "alternative", "wait"] as const)(
    "reports the missing opening day when Later leads to the next visit by %s",
    (kind) => {
      expect(gaps(onboarding(kind, { id: "skip" }))).toEqual([
        {
          check: CHECK,
          id: "journey.state_missing_on_path|journey:reader/next|data_object:opening-day",
          severity: "gap",
          refs: ["journey:reader/next", "data_object:opening-day"],
          related: ["persona:reader", "use_case:plan"],
          message: expect.stringMatching(
            /^"next" needs "[^"]*opening-day", which is not there when coming from "later"$/,
          ),
          on_journey: true,
        },
      ]);
    },
  );

  it("accepts a creation along both alternatives", () => {
    expect(gaps(onboarding("sequence", { id: "defaults", creates: ["opening-day"] }))).toEqual([]);
  });

  it("names the first lacking predecessor in visit order, skipping a provider", () => {
    const snapshot = readerJourney(
      [add, plan, { id: "skip" }],
      [
        { id: "now", stage: "add", start: "self", next: [{ to: "next", kind: "sequence" }] },
        { id: "postpone", stage: "skip", start: "self", next: [{ to: "next", kind: "sequence" }] },
        { id: "defer", stage: "skip", start: "self" },
        { id: "next", stage: "plan", end: true },
      ],
    );
    expect(gaps(snapshot).map((f) => f.message)).toEqual([
      expect.stringContaining('which is not there when coming from "postpone"'),
    ]);
  });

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
          start: "self",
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
        { id: "start", stage: "welcome", start: "self" },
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
    ["on one alternative", () => onboarding("alternative", unknown)],
    ["before an intermediate visit", () => readerJourney([unknown, { id: "pause" }, plan, add])],
  ] as const)("needs data for an unknown step %s", (_where, build) => {
    const result = analyzeSnapshot(build());
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toMatchObject([
      {
        check: CHECK,
        data_needed: 'data (before/after) for "opening-day"',
      },
    ]);
  });

  it("does not let an unknown step on a disconnected strand hide a gap", () => {
    const snapshot = readerJourney(
      [unknown, plan, add],
      [
        { id: "save", stage: "save", start: "self", end: true },
        { id: "next", stage: "plan", start: "self", end: true },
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
            { id: "prepare", stage: "add", start: "self" },
            { id: "check", stage: "review", end: true },
          ],
        },
        ...senders.map(({ id, kind }) => ({
          id,
          visits: [
            {
              id: "send",
              stage: id,
              start: "self",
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
              start: "self",
              end: true,
              meets: [{ journey: "reader", visit: "check", kind: "joint" }],
            },
          ],
        },
        {
          id: "reader",
          visits: [
            { id: "open", stage: "begin", start: "self" },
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

  it("reports contradictory meetings and excludes their contributions to state", () => {
    const meeting = "journey.unmatched_meeting_point";
    const pairs = [
      { from: "host", to: "reader", item: "invite" },
      { from: "reader", to: "host", item: "reply" },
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
    const conflicts = findingsOf(result, meeting);
    expect(conflicts.length).toBeGreaterThan(0);
    expect(notCheckableOf(result, CHECK)).toEqual([]);
    expect(findingsOf(result, CHECK)).toHaveLength(conflicts.length);
    // The spec does not give either persona priority when breaking a cycle.
    for (const { from, to, item } of pairs) {
      const source = `journey:${from}/send`;
      const target = `journey:${to}/receive`;
      const rejected = findingsOf(result, meeting, source);
      if (rejected.length) {
        expect(rejected).toEqual([
          {
            check: meeting,
            id: `${meeting}|${source}|${target}`,
            severity: "inconsistency",
            refs: [source, target],
            related: [],
            on_journey: true,
            message: `"send" meets "${to}/receive", which comes earlier`,
          },
        ]);
      }
      expect(findingsOf(result, CHECK, target).map((f) => f.refs)).toEqual(
        rejected.length ? [[target, `data_object:${item}`]] : [],
      );
    }
    expect(analyze({ ...spec, journeys: [...spec.journeys!].reverse() })).toEqual(result);
  });
});
