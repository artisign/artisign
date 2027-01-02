import { describe, expect, it } from "vitest";
import {
  analysisEdge,
  analysisStep,
  findingsOf,
  notCheckableOf,
  readerJourney,
  screenStep,
  type CaseSpec,
  type SnapshotSpec,
} from "../tools/test-fixtures.js";
import type { Visit } from "../usecases/journey-schema.js";
import { analyzeSnapshot } from "./index.js";

const CHECK = "journey.transition_without_flow";
const browse = { id: "browse", steps: [screenStep("catalog")] };
const borrow = { id: "borrow", steps: [screenStep("desk")] };
const start: Visit = { id: "select", stage: "browse", start: "self" };
const end: Visit = { id: "take", stage: "borrow", end: true };
const library: SnapshotSpec = {
  personas: [{ id: "reader" }, { id: "clerk" }],
  screens: [
    { name: "catalog" },
    { name: "catalog-empty", variant_of: "catalog", variant_kind: "state" },
    { name: "desk" },
    { name: "desk-form", variant_of: "desk", variant_kind: "step" },
    { name: "hall" },
    { name: "queue" },
  ],
  edges: [analysisEdge("desk", "catalog")],
};

const run = (
  visits = [start, end],
  cases: CaseSpec[] = [browse, borrow],
  extra: SnapshotSpec = {},
) => analyzeSnapshot(readerJourney(cases, visits, { ...library, ...extra }));

const gap = {
  check: CHECK,
  id: "journey.transition_without_flow|journey:reader/select|journey:reader/take",
  severity: "gap",
  refs: ["journey:reader/select", "journey:reader/take"],
  related: [
    "persona:reader",
    "screen:catalog",
    "screen:desk",
    "use_case:borrow",
    "use_case:browse",
  ],
  message: 'no way from "catalog" to "desk" between visits "select" and "take"',
  on_journey: true,
};

describe(CHECK, () => {
  const transitions: [string, Visit[]][] = [
    ["implicit sequence", [start, end]],
    ["implicit sequence with empty next", [{ ...start, next: [] }, end]],
    ["sequence", [{ ...start, next: [{ to: "take", kind: "sequence" }] }, end]],
    [
      "alternative",
      [
        {
          ...start,
          next: [
            { to: "take", kind: "alternative" },
            { to: "stay", kind: "alternative" },
          ],
        },
        { id: "stay", stage: "browse", end: true },
        end,
      ],
    ],
    [
      "merge",
      [
        { ...start, next: [{ to: "take", kind: "merge" }] },
        { id: "queue", stage: "borrow", start: "self" },
        end,
      ],
    ],
    [
      "loop",
      [
        { id: "take", stage: "borrow", start: "self" },
        { id: "select", stage: "browse", end: true, next: [{ to: "take", kind: "loop" }] },
      ],
    ],
  ];

  it.each(transitions)("reports a broken %s even with a path in reverse", (_kind, visits) => {
    const result = run(visits);
    expect(findingsOf(result, CHECK)).toEqual([gap]);
    expect(notCheckableOf(result, CHECK)).toEqual([]);
  });

  it("exempts wait even when no path connects the screens", () => {
    const result = run([{ ...start, next: [{ to: "take", kind: "wait" }] }, end]);
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual([]);
  });

  it.each([
    ["wait", []],
    [
      "sequence",
      [
        {
          check: CHECK,
          ref: "journey:reader/select",
          data_needed: 'target on the steps of "browse"',
        },
        {
          check: CHECK,
          ref: "journey:reader/take",
          data_needed: 'target on the steps of "borrow"',
        },
      ],
    ],
  ] as const)("checks both unmapped visits only when needed for a %s", (kind, expected) => {
    const result = run(
      [{ ...start, next: [{ to: "take", kind }] }, end],
      [
        { id: "browse", steps: [analysisStep("choose")] },
        { id: "borrow", steps: [analysisStep("take")] },
      ],
    );
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual(expected);
  });

  it.each([
    // Unreadable flows leave no edges at all; an unreadable sidecar may have made a variant a main screen.
    ["flows.json", []],
    ["screens/catalog-empty.meta.json", library.edges!],
  ])("is not checkable while %s cannot be read (C34)", (file, edges) => {
    const snapshot = readerJourney([browse, borrow], [start, end], { ...library, edges });
    const result = analyzeSnapshot({ ...snapshot, invalid: [file] });
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual([
      { check: CHECK, ref: "project", data_needed: `readable files: ${file}` },
    ]);
    expect(result.skipped.map(({ level }) => level)).not.toContain("journeys");
  });

  it("does not infer a broken transition without edges", () => {
    expect(findingsOf(run(undefined, undefined, { edges: [] }), CHECK)).toEqual([]);
  });

  it.each([
    ["a direct edge", [analysisEdge("catalog", "desk")]],
    ["edges between variants", [analysisEdge("catalog-empty", "desk-form")]],
    [
      "a longer path through a cycle",
      [
        analysisEdge("catalog-empty", "hall"),
        analysisEdge("hall", "queue"),
        analysisEdge("queue", "hall"),
        analysisEdge("queue", "desk-form"),
      ],
    ],
  ] as const)("accepts %s", (_how, edges) => {
    const result = run(undefined, undefined, { edges: [...edges] });
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual([]);
  });

  it("needs no edge inside a family", () => {
    const result = run(undefined, [browse, { id: "borrow", steps: [screenStep("catalog-empty")] }]);
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual([]);
  });

  it.each([
    ["select", "browse", [{ id: "browse", steps: [analysisStep("choose")] }, borrow]],
    ["take", "borrow", [browse, { id: "borrow", steps: [analysisStep("take")] }]],
  ] as const)("needs a target for the unmapped visit %s", (visit, id, cases) => {
    const result = run(undefined, [...cases]);
    expect(findingsOf(result, CHECK)).toEqual([]);
    expect(notCheckableOf(result, CHECK)).toEqual([
      {
        check: CHECK,
        ref: `journey:reader/${visit}`,
        data_needed: `target on the steps of "${id}"`,
      },
    ]);
  });

  it("uses the last and first mappings for the journey persona, including inherited viewers", () => {
    const result = run(undefined, [
      {
        id: "browse",
        steps: [
          screenStep("queue", "clerk"),
          screenStep("hall"),
          screenStep("catalog", "system"),
          screenStep("desk", "clerk"),
          analysisStep("close"),
        ],
      },
      {
        id: "borrow",
        steps: [screenStep("catalog", "clerk"), screenStep("desk"), screenStep("hall")],
      },
    ]);
    expect(findingsOf(result, CHECK)).toEqual([gap]);
  });

  it("falls back to the first operator when the journey persona is absent", () => {
    const result = run(undefined, [
      { id: "browse", steps: [screenStep("catalog", "clerk"), screenStep("desk", "host")] },
      { id: "borrow", steps: [screenStep("desk", "clerk"), screenStep("catalog", "host")] },
    ]);
    expect(findingsOf(result, CHECK)).toEqual([gap]);
  });

  it("uses the base case's screen when the visit's variant was deleted", () => {
    const result = run([start, { ...end, variant: "counter" }]);
    expect(findingsOf(result, CHECK)).toEqual([gap]);
    expect(notCheckableOf(result, CHECK)).toEqual([]);
  });

  it("walks the chosen branch and the visit's variant", () => {
    const branch = {
      id: "short",
      title: "Short list",
      when: [{ subject: "system", property: "small", value: true }],
      steps: [screenStep("catalog")],
    };
    const variant = {
      id: "counter",
      title: "Counter",
      when: { location: ["library"] },
      steps: [{ op: "replace", step_id: "open-hall", step: screenStep("desk") }],
    };
    const result = run(
      [start, { ...end, variant: "counter" }],
      [
        { id: "browse", steps: [screenStep("hall")], branches: [branch] },
        { id: "borrow", steps: [screenStep("hall")], variants: [variant] },
      ],
      {
        stages: [
          { id: "browse", use_case: "browse", branch: "short" },
          { id: "borrow", use_case: "borrow" },
        ],
      },
    );
    expect(findingsOf(result, CHECK)).toEqual([gap]);
  });
});

describe("on_journey across checks", () => {
  it("marks a variant used only off the journey when the journey touches its root", () => {
    const result = run(undefined, [
      browse,
      borrow,
      { id: "edit", steps: [screenStep("catalog-empty"), screenStep("hall")] },
    ]);
    expect(findingsOf(result, "flow.missing_edge")).toEqual([
      {
        check: "flow.missing_edge",
        id: "flow.missing_edge|screen:catalog-empty|screen:hall",
        severity: "gap",
        refs: ["screen:catalog-empty", "screen:hall"],
        related: ["use_case:edit/open-hall"],
        message: 'no flow from "catalog-empty" to "hall", needed by 1 use case(s)',
        on_journey: true,
      },
    ]);
  });

  it("sorts by severity first, then a related case's object hint before one off the journey", () => {
    const result = run(undefined, [
      { ...browse, creates: ["visitor-pass"] },
      borrow,
      { id: "audit", creates: ["audit-note"] },
    ]);
    const checks = ["coverage.persona", "lifecycle.data_object.never_read"];
    const found = result.findings.filter((f) => checks.includes(f.check));
    expect(found.map((f) => [f.id, f.on_journey])).toEqual([
      ["coverage.persona|persona:clerk", undefined],
      ["lifecycle.data_object.never_read|data_object:visitor-pass", true],
      ["lifecycle.data_object.never_read|data_object:audit-note", undefined],
    ]);
    expect(found[1]!.related).toEqual(["use_case:browse"]);
    expect(found[2]).not.toHaveProperty("on_journey");
  });

  it("marks the root of a visited screen family even with no case ref on the finding", () => {
    const result = run(
      [start, end],
      [
        { id: "browse", steps: [screenStep("catalog-empty")] },
        borrow,
        { id: "audit", steps: [screenStep("archive")] },
      ],
      {
        screens: [...library.screens!, { name: "archive" }],
        edges: [analysisEdge("desk", "catalog"), analysisEdge("desk", "archive")],
      },
    );
    const found = findingsOf(result, "flow.dead_end");
    expect(found.map((f) => [f.id, f.on_journey])).toEqual([
      ["flow.dead_end|screen:catalog", true],
      ["flow.dead_end|screen:archive", undefined],
    ]);
  });
});
