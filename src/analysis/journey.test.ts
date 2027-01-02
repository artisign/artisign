import { describe, expect, it } from "vitest";
import {
  analysisEdge,
  analysisSnapshot,
  analysisStep,
  findingsOf,
  notCheckableOf,
  readerJourney,
  screenStep,
  type SnapshotSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot } from "./index.js";

const OFF_CASE = "journey.off_journey.use_case";
const OFF_SCREEN = "journey.off_journey.screen";
const STAGE = "journey.stage_without_use_case";
const NO_END = "journey.no_path_to_end";
const UNREACHABLE = "journey.unreachable_visit";
const MEETING = "journey.unmatched_meeting_point";
const analyze = (spec: SnapshotSpec) => analyzeSnapshot(analysisSnapshot(spec));

describe("off-journey cases and families", () => {
  const library: SnapshotSpec = {
    personas: [{ id: "reader" }],
    useCases: [
      { id: "browse", steps: [screenStep("catalog")] },
      { id: "edit", steps: [screenStep("desk"), screenStep("catalog-empty")] },
      { id: "file", steps: [screenStep("desk-form"), screenStep("terms")] },
      { id: "consent", cross_cutting: true, steps: [screenStep("terms")] },
    ],
    screens: [
      { name: "catalog" },
      { name: "catalog-empty", variant_of: "catalog" },
      { name: "desk" },
      { name: "desk-form", variant_of: "desk" },
      { name: "terms" },
      { name: "unused" },
    ],
    stages: [
      { id: "search", use_case: "browse" },
      { id: "draft", use_case: "file" },
    ],
    journeys: [
      { id: "reader", visits: [{ id: "look", stage: "search", start: "self", end: true }] },
    ],
  };

  it("counts visited stages only and exempts cross-cutting cases", () => {
    expect(findingsOf(analyze(library), OFF_CASE)).toEqual(
      ["edit", "file"].map((id) => ({
        check: OFF_CASE,
        id: `${OFF_CASE}|use_case:${id}`,
        severity: "hint",
        refs: [`use_case:${id}`],
        related: [],
        message: `"${id}" is on no journey and not marked cross-cutting`,
      })),
    );
  });

  it("reports only families touched exclusively by off-journey cases, once per root", () => {
    expect(findingsOf(analyze(library), OFF_SCREEN)).toEqual([
      {
        check: OFF_SCREEN,
        id: "journey.off_journey.screen|screen:desk",
        severity: "hint",
        refs: ["screen:desk"],
        related: ["use_case:edit", "use_case:file"],
        message: '"desk" is only used off any journey',
      },
    ]);
  });

  it("allows a visited cross-cutting case and a family touched only through a variant", () => {
    const result = analyzeSnapshot(
      readerJourney(
        [{ id: "consent", cross_cutting: true, steps: [screenStep("terms-short")] }],
        undefined,
        { screens: [{ name: "terms" }, { name: "terms-short", variant_of: "terms" }] },
      ),
    );
    expect(findingsOf(result, OFF_CASE)).toEqual([]);
    expect(findingsOf(result, OFF_SCREEN)).toEqual([]);
  });

  it("skips journeys, including absence checks, when no journey loaded", () => {
    const result = analyze({
      ...library,
      journeys: [],
      invalid: ["usecases/journeys/reader.json"],
    });
    expect(result.skipped).toContainEqual({ level: "journeys", reason: "no_journeys" });
    expect(result.findings.filter((f) => f.check.startsWith("journey."))).toEqual([]);
    expect(result.not_checkable.filter((n) => n.check.startsWith("journey."))).toEqual([]);
    expect(result.metrics.journeys).toEqual([]);
  });

  it("skips even a loaded journey when there are no valid cases", () => {
    const result = analyze({ ...library, useCases: [], invalid: ["usecases/browse.json"] });
    expect(result.skipped).toContainEqual({ level: "journeys", reason: "no_use_cases" });
    expect(findingsOf(result, STAGE)).toEqual([]);
    expect(result.not_checkable.filter((n) => n.check.startsWith("journey."))).toEqual([]);
  });

  it.each([OFF_CASE, OFF_SCREEN, "journey.state_missing_on_path"])(
    "reports one project-level data need for %s with an invalid journey file",
    (check) => {
      const result = analyze({ ...library, invalid: ["usecases/journeys/clerk.json"] });
      expect(findingsOf(result, check)).toEqual([]);
      expect(notCheckableOf(result, check)).toEqual([
        {
          check,
          ref: "project",
          data_needed: "readable files: usecases/journeys/clerk.json",
        },
      ]);
    },
  );
});

const circles: SnapshotSpec = {
  personas: [{ id: "host" }, { id: "helper" }, { id: "volunteer" }, { id: "late-volunteer" }],
  screens: [{ name: "calendar" }, { name: "inbox" }, { name: "roster" }],
  edges: [analysisEdge("calendar", "inbox"), analysisEdge("inbox", "roster")],
  useCases: [
    { id: "ask", steps: [screenStep("calendar", "host")] },
    { id: "check", steps: [screenStep("inbox", "host")] },
    { id: "view", steps: [screenStep("roster", "host")] },
    {
      id: "respond",
      steps: [analysisStep("agree", { actor: "volunteer" })],
      branches: [
        {
          id: "no-time",
          title: "No time",
          when: [{ subject: "late-volunteer", property: "busy", value: true }],
          steps: [analysisStep("decline", { actor: "late-volunteer" })],
        },
      ],
    },
  ],
  stages: [
    { id: "recruit", use_case: "ask" },
    { id: "read-answer", use_case: "check" },
    { id: "covered", use_case: "view", first_value: true },
    { id: "accept", use_case: "respond" },
    { id: "decline", use_case: "respond", branch: "no-time" },
    { id: "answer-late", title: "Say yes later after all" },
    { id: "unused" },
  ],
  journeys: [
    {
      id: "host",
      visits: [
        {
          id: "ask",
          stage: "recruit",
          start: "self",
          meets: [
            { journey: "helper", visit: "join", kind: "invitation" },
            { journey: "volunteer", visit: "yes", kind: "request" },
            { journey: "late-volunteer", visit: "no", kind: "request" },
          ],
          next: [
            { to: "first", kind: "wait" },
            { to: "late", kind: "wait" },
          ],
        },
        {
          id: "first",
          stage: "read-answer",
          next: [
            { to: "ask", kind: "loop" },
            { to: "done", kind: "sequence" },
          ],
        },
        { id: "late", stage: "read-answer", next: [{ to: "done", kind: "merge" }] },
        { id: "done", stage: "covered", end: true },
      ],
    },
    { id: "helper", visits: [{ id: "join", stage: "accept", start: "handoff", end: true }] },
    {
      id: "volunteer",
      visits: [
        {
          id: "yes",
          stage: "accept",
          start: "handoff",
          end: true,
          meets: [{ journey: "host", visit: "first", kind: "answer" }],
        },
      ],
    },
    {
      id: "late-volunteer",
      visits: [
        { id: "no", stage: "decline", start: "handoff" },
        {
          id: "late-yes",
          stage: "answer-late",
          end: true,
          meets: [{ journey: "host", visit: "late", kind: "answer" }],
        },
      ],
    },
  ],
};

describe("reading circles", () => {
  it("leaves a gap for accepting later after saying no", () => {
    expect(findingsOf(analyze(circles), STAGE)).toEqual([
      {
        check: STAGE,
        id: "journey.stage_without_use_case|stage:answer-late",
        severity: "gap",
        refs: ["stage:answer-late"],
        related: ["journey:late-volunteer/late-yes", "persona:late-volunteer"],
        message: 'stage "answer-late" has no use case',
        on_journey: true,
      },
    ]);
  });

  it("accepts directed handoffs and replies, with a way from each start to an end", () => {
    const result = analyze(circles);
    for (const check of [MEETING, UNREACHABLE, NO_END, OFF_CASE]) {
      expect(findingsOf(result, check)).toEqual([]);
    }
  });

  it("repeats exactly and is independent of pool order, keeping visit order intact", () => {
    const snapshot = analysisSnapshot(circles);
    const expected = analyzeSnapshot(snapshot);
    expect(analyzeSnapshot(snapshot)).toEqual(expected);
    const shuffled = analysisSnapshot(circles);
    shuffled.journeys.reverse();
    shuffled.stages.reverse();
    shuffled.personas.reverse();
    shuffled.useCases.reverse();
    shuffled.screens.reverse();
    shuffled.edges.reverse();
    expect(analyzeSnapshot(shuffled)).toEqual(expected);
  });
});

describe(STAGE, () => {
  const shared: SnapshotSpec = {
    personas: [{ id: "reader" }, { id: "clerk" }],
    useCases: [{ id: "renew" }],
    journeys: ["reader", "clerk"].map((id) => ({
      id,
      visits: [{ id: "open", stage: "extend", start: "self", end: true }],
    })),
  };
  const expected = {
    check: STAGE,
    id: "journey.stage_without_use_case|stage:extend",
    severity: "gap",
    refs: ["stage:extend"],
    related: ["journey:clerk/open", "journey:reader/open", "persona:clerk", "persona:reader"],
    on_journey: true,
  };

  it.each(["usecases/journeys/helper.json", "usecases/cases/return.json"])(
    "reports a deleted case once with all visits and personas even when %s is invalid",
    (file) => {
      const result = analyze({
        ...shared,
        stages: [{ id: "extend", use_case: "extend-loan" }],
        invalid: [file],
      });
      expect(notCheckableOf(result, STAGE)).toEqual([]);
      expect(findingsOf(result, STAGE)).toEqual([
        {
          ...expected,
          message: 'stage "extend" names "extend-loan", which does not exist',
        },
      ]);
    },
  );

  it("reports a deleted branch even when its case still exists", () => {
    const stages = [{ id: "extend", use_case: "renew", branch: "by-phone" }];
    expect(findingsOf(analyze({ ...shared, stages }), STAGE)).toEqual([
      {
        ...expected,
        message: 'stage "extend" names branch "by-phone" of "renew", which does not exist',
      },
    ]);
  });

  const quickReply = {
    id: "reader",
    visits: [{ id: "reply", stage: "decline", start: "self", variant: "quick", end: true }],
  };
  const replies: SnapshotSpec = {
    personas: [{ id: "reader" }, { id: "host" }],
    useCases: [
      {
        id: "respond",
        steps: [analysisStep("agree")],
        branches: [
          {
            id: "no-time",
            title: "No time",
            when: [{ subject: "reader", property: "busy", value: true }],
            steps: [analysisStep("decline")],
          },
        ],
        variants: [
          {
            id: "quick",
            title: "Quick reply",
            when: { mode: ["quick"] },
            steps: [{ op: "remove_branch", branch_id: "no-time" }],
          },
        ],
      },
    ],
    journeys: [
      { id: "host", visits: [{ id: "reply", stage: "decline", start: "self", end: true }] },
      quickReply,
    ],
  };

  it("reports only visits whose effective case removes the stage's branch", () => {
    const result = analyze({
      ...replies,
      stages: [{ id: "decline", use_case: "respond", branch: "no-time" }],
    });
    expect(notCheckableOf(result, STAGE)).toEqual([]);
    const findings = findingsOf(result, STAGE);
    expect(findings).toMatchObject([
      {
        check: STAGE,
        id: "journey.stage_without_use_case|stage:decline",
        severity: "gap",
        refs: ["stage:decline"],
        message:
          'stage "decline" names branch "no-time" of "respond", which does not exist in variant "quick"',
        on_journey: true,
      },
    ]);
    // C23.1 specifies the affected visits but does not say whether their personas stay.
    expect(findings[0]!.related.filter((ref) => ref !== "persona:reader")).toEqual([
      "journey:reader/reply",
    ]);
  });

  it.each([
    {
      visits: "base and quick",
      journeys: replies.journeys,
      related: ["journey:host/reply", "journey:reader/reply", "persona:host", "persona:reader"],
    },
    {
      visits: "quick only",
      journeys: [quickReply],
      related: ["journey:reader/reply", "persona:reader"],
    },
  ])(
    "keeps the deleted-branch message when the base lacks the branch ($visits)",
    ({ journeys, related }) => {
      const result = analyze({
        ...replies,
        journeys,
        stages: [{ id: "decline", use_case: "respond", branch: "away" }],
      });
      expect(notCheckableOf(result, STAGE)).toEqual([]);
      expect(findingsOf(result, STAGE)).toEqual([
        {
          check: STAGE,
          id: "journey.stage_without_use_case|stage:decline",
          severity: "gap",
          refs: ["stage:decline"],
          related,
          message: 'stage "decline" names branch "away" of "respond", which does not exist',
          on_journey: true,
        },
      ]);
    },
  );

  it.each([
    ["usecases/stages.json", []],
    ["usecases/cases/extend-loan.json", [{ id: "extend", use_case: "extend-loan" }]],
  ] as const)("needs %s before reporting a missing stage or case", (file, stages) => {
    const result = analyze({ ...shared, stages: [...stages], invalid: [file] });
    expect(findingsOf(result, STAGE)).toEqual([]);
    expect(notCheckableOf(result, STAGE).map((entry) => entry.data_needed)).toContain(file);
  });

  it("reports a deleted stage once with all visits and personas", () => {
    expect(findingsOf(analyze({ ...shared, stages: [] }), STAGE)).toEqual([
      { ...expected, message: 'stage "extend" does not exist' },
    ]);
  });

  it("ignores an unvisited gap and accepts a visited stage naming a case", () => {
    const stages = [{ id: "extend", use_case: "renew" }, { id: "draft" }];
    expect(findingsOf(analyze({ ...shared, stages }), STAGE)).toEqual([]);
  });
});

describe("visit reachability", () => {
  it.each(["omitted", "empty"])(
    "follows the list from open through read to close with next %s",
    (kind) => {
      const extra = kind === "empty" ? { next: [] } : {};
      const snapshot = readerJourney(
        [{ id: "browse" }],
        [
          { id: "open", stage: "browse", start: "self", ...extra },
          { id: "read", stage: "browse" },
          { id: "close", stage: "browse", end: true },
        ],
      );
      const result = analyzeSnapshot(snapshot);
      expect(findingsOf(result, UNREACHABLE)).toEqual([]);
      expect(findingsOf(result, NO_END)).toEqual([]);
    },
  );

  it("keeps an end with an empty next list from reaching the following visit", () => {
    const snapshot = readerJourney(
      [{ id: "browse" }],
      [
        { id: "open", stage: "browse", start: "self", end: true, next: [] },
        { id: "close", stage: "browse", end: true },
      ],
    );
    expect(findingsOf(analyzeSnapshot(snapshot), UNREACHABLE)).toEqual([
      {
        check: UNREACHABLE,
        id: "journey.unreachable_visit|journey:reader/close",
        severity: "gap",
        refs: ["journey:reader/close"],
        related: [],
        message: '"close" cannot be reached from a start',
        on_journey: true,
      },
    ]);
  });

  it("can reach an earlier visit and an end through a loop alone", () => {
    const result = analyzeSnapshot(
      readerJourney(
        [{ id: "browse" }],
        [
          { id: "close", stage: "browse", end: true },
          { id: "open", stage: "browse", start: "self", next: [{ to: "close", kind: "loop" }] },
        ],
      ),
    );
    expect(findingsOf(result, UNREACHABLE)).toEqual([]);
    expect(findingsOf(result, NO_END)).toEqual([]);
  });

  const disconnected = () =>
    analyzeSnapshot(
      readerJourney(
        [{ id: "browse" }],
        [
          {
            id: "open",
            stage: "browse",
            start: "self",
            next: [
              { to: "retry", kind: "alternative" },
              { to: "leave", kind: "alternative" },
            ],
          },
          { id: "retry", stage: "browse", next: [{ to: "retry", kind: "loop" }] },
          { id: "leave", stage: "browse", end: true },
          { id: "lost", stage: "browse", end: true },
        ],
      ),
    );
  it("reports a reachable loop with no exit, even with an end on another strand", () => {
    expect(findingsOf(disconnected(), NO_END)).toEqual([
      {
        check: NO_END,
        id: "journey.no_path_to_end|journey:reader/retry",
        severity: "gap",
        refs: ["journey:reader/retry"],
        related: [],
        message: 'no way from "retry" to an end',
        on_journey: true,
      },
    ]);
  });

  it("reports an unreachable end after a visit that already ends the journey", () => {
    expect(findingsOf(disconnected(), UNREACHABLE)).toEqual([
      {
        check: UNREACHABLE,
        id: "journey.unreachable_visit|journey:reader/lost",
        severity: "gap",
        refs: ["journey:reader/lost"],
        related: [],
        message: '"lost" cannot be reached from a start',
        on_journey: true,
      },
    ]);
  });

  it("follows implicit sequences from each start and explicit successors of an end", () => {
    const result = analyzeSnapshot(
      readerJourney(
        [{ id: "browse" }],
        [
          { id: "open", stage: "browse", start: "self" },
          { id: "close", stage: "browse", end: true },
          {
            id: "link",
            stage: "browse",
            start: "self",
            end: true,
            next: [{ to: "more", kind: "sequence" }],
          },
          { id: "more", stage: "browse", end: true },
        ],
      ),
    );
    expect(findingsOf(result, UNREACHABLE)).toEqual([]);
    expect(findingsOf(result, NO_END)).toEqual([]);
  });
});

describe(MEETING, () => {
  const single = { id: "open", stage: "browse", start: "self", end: true };
  const meetings = (journeys: SnapshotSpec["journeys"], invalid: string[] = []) =>
    analyze({
      journeys,
      invalid,
      personas: [{ id: "reader" }, { id: "host" }],
      useCases: [{ id: "browse" }],
      stages: [{ id: "browse", use_case: "browse" }],
    });
  const run = (journeys: SnapshotSpec["journeys"]) => findingsOf(meetings(journeys), MEETING);

  const invite = [{ journey: "host", visit: "invite", kind: "invitation" }];
  const handoff = { ...single, start: "handoff" };
  const missingInvite = {
    check: MEETING,
    id: "journey.unmatched_meeting_point|journey:reader/open|journey:host/invite",
    severity: "inconsistency",
    refs: ["journey:reader/open", "journey:host/invite"],
    related: [],
    message: '"open" meets "host/invite", which does not exist',
    on_journey: true,
  };
  const missingHandoff = {
    check: MEETING,
    id: "journey.unmatched_meeting_point|journey:reader/open",
    severity: "inconsistency",
    refs: ["journey:reader/open"],
    related: [],
    message: 'nobody hands over to "open"',
    on_journey: true,
  };

  it.each([
    ["meeting", { ...single, meets: invite }],
    ["handoff", handoff],
    ["meeting and handoff", { ...handoff, meets: invite }],
  ] as const)("needs the unreadable host journey to check a %s", (_what, visit) => {
    const file = "usecases/journeys/host.json";
    const result = meetings([{ id: "reader", visits: [visit] }], [file]);
    expect(findingsOf(result, MEETING)).toEqual([]);
    expect(notCheckableOf(result, MEETING).map((entry) => entry.data_needed)).toContain(file);
  });

  const clerkFile = "usecases/journeys/clerk.json";
  it.each([
    ["usecases/cases/renew.json", [missingHandoff, missingInvite], []],
    [clerkFile, [missingInvite], [clerkFile]],
  ] as const)(
    "reports only the links that can be checked with invalid %s",
    (file, expected, needed) => {
      const result = meetings([{ id: "reader", visits: [{ ...handoff, meets: invite }] }], [file]);
      expect(findingsOf(result, MEETING)).toEqual(expected);
      expect(notCheckableOf(result, MEETING).map((entry) => entry.data_needed)).toEqual(needed);
    },
  );

  it.each([
    ["journey", "invitation", []],
    ["visit", "joint", [{ id: "host", visits: [single] }]],
  ] as const)("names a missing %s in source-to-target order", (_what, kind, other) => {
    const meets = [{ journey: "host", visit: "invite", kind }];
    expect(run([{ id: "reader", visits: [{ ...single, meets }] }, ...other])).toEqual([
      missingInvite,
    ]);
  });

  it.each(["absent", "joint"])("reports a handoff when the meeting is %s", (kind) => {
    const meets = kind === "joint" ? [{ journey: "reader", visit: "open", kind }] : [];
    expect(
      run([
        { id: "host", visits: [{ ...single, meets }] },
        { id: "reader", visits: [{ ...single, start: "handoff" }] },
      ]),
    ).toEqual([missingHandoff]);
  });
});
