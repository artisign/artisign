import { describe, expect, it } from "vitest";
import {
  analysisSnapshot,
  analysisStep,
  findingsOf,
  notCheckableOf,
  type CaseSpec,
  type SnapshotSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot } from "./engine.js";
import { compareFindings, findingId } from "./refs.js";
import type { Edge, Level, Snapshot } from "./types.js";

const PLAN_ABSENCE_CHECKS = [
  "coverage.dimension",
  "coverage.persona",
  "lifecycle.data_object.never_created",
  "lifecycle.data_object.never_deleted",
  "lifecycle.data_object.never_read",
  "state.producer",
];
const analyze = (spec: SnapshotSpec) => analyzeSnapshot(analysisSnapshot(spec));
const edge: Edge = { from_screen: "catalog", from_node: "next", event: "tap", to_screen: "detail" };
const screens = [{ name: "catalog" }, { name: "detail" }];
const journey: SnapshotSpec = {
  personas: [{ id: "reader" }],
  stages: [{ id: "borrow", use_case: "a" }],
  journeys: [{ id: "reader", visits: [{ id: "one", stage: "borrow", start: "self", end: true }] }],
};

const skippedAll = (["plan", "screens", "flows", "journeys"] as Level[]).map((level) => ({
  level,
  reason: "no_use_cases",
}));

describe("analyzeSnapshot: missing data", () => {
  it("returns an empty result for an empty project", () => {
    expect(analyze({})).toEqual({
      findings: [],
      not_checkable: [],
      skipped: skippedAll,
      metrics: { use_cases: [], families: [], journeys: [] },
    });
  });

  it("runs no check at all without use cases", () => {
    const result = analyze({
      personas: [{ id: "reader" }],
      dimensions: [{ id: "age", values: [{ id: "child", label: "Child" }] }],
      dataObjects: [
        { id: "loan", name: "Loan" },
        { id: "loans", name: "Loans" },
      ],
      screens,
      edges: [edge],
    });
    expect(result.findings).toEqual([]);
    expect(result.not_checkable).toEqual([]);
    expect(result.skipped).toEqual(skippedAll);
  });

  it("skips screens, flows and journeys when there are none, but not the plan", () => {
    expect(analyze({ useCases: [{ id: "a" }] }).skipped).toEqual([
      { level: "screens", reason: "no_screens" },
      { level: "flows", reason: "no_screens" },
      { level: "journeys", reason: "no_journeys" },
    ]);
  });

  it("skips flows without edges", () => {
    expect(analyze({ useCases: [{ id: "a" }], screens }).skipped).toEqual([
      { level: "flows", reason: "no_flows" },
      { level: "journeys", reason: "no_journeys" },
    ]);
  });

  it("skips only journeys with screens and edges", () => {
    expect(analyze({ useCases: [{ id: "a" }], screens, edges: [edge] }).skipped).toEqual([
      { level: "journeys", reason: "no_journeys" },
    ]);
  });
});

describe("analyzeSnapshot: invalid files", () => {
  const invalid = ["usecases/a.json", "usecases/b.json", "usecases/c.json", "usecases/d.json"];
  const build = (paths: string[]): SnapshotSpec => ({
    invalid: paths,
    personas: [{ id: "reader" }],
    useCases: [
      { id: "a", reads: ["loan"], state: [{ subject: "system", property: "online", value: true }] },
    ],
    dataObjects: [
      { id: "loan", name: "Loan" },
      { id: "loans", name: "Loans" },
    ],
  });

  it("turns every absence check into one not_checkable for the project", () => {
    const result = analyze(build(invalid));
    for (const check of PLAN_ABSENCE_CHECKS) {
      expect(findingsOf(result, check)).toEqual([]);
      const open = notCheckableOf(result, check);
      expect(open.map((n) => n.ref)).toEqual(["project"]);
      expect(open[0]!.data_needed).toMatch(/^readable files: /);
      for (const path of invalid.slice(0, 3)) expect(open[0]!.data_needed).toContain(path);
      expect(open[0]!.data_needed).not.toContain(invalid[3]);
    }
  });

  it("still runs checks that do not conclude from absence", () => {
    expect(findingsOf(analyze(build(invalid)), "vocabulary.near_duplicate")).toHaveLength(1);
  });

  it("skips every level when no valid use case is left", () => {
    const result = analyze({ invalid, personas: [{ id: "reader" }] });
    expect(result.findings).toEqual([]);
    expect(result.not_checkable).toEqual([]);
    expect(result.skipped).toEqual(skippedAll);
  });

  it("sorts not_checkable by check and ref", () => {
    const { not_checkable } = analyze(build(invalid));
    const keys = not_checkable.map((n) => `${n.check} ${n.ref}`);
    expect(keys).toEqual([...keys].sort());
  });
});

describe("analyzeSnapshot: ids, order and determinism", () => {
  const rich: SnapshotSpec = {
    personas: [
      { id: "reader" },
      { id: "clerk" },
      { id: "idle", generated: true },
      { id: "absent", traits: { age: "child" } },
    ],
    dimensions: [
      {
        id: "age",
        values: [
          { id: "child", label: "Child" },
          { id: "adult", label: "Adult" },
        ],
      },
    ],
    useCases: [
      {
        id: "borrow",
        personas: ["reader"],
        reads: ["loan"],
        group: "lending",
        steps: [analysisStep("save-loan", { target: { screen: "catalog" } })],
      },
      {
        id: "audit",
        personas: ["clerk"],
        creates: ["audit-note"],
        state: [{ subject: "system", property: "online", value: true }],
      },
      { id: "renew", personas: ["reader"], reads: ["loan", "reservation", "loans"] },
    ],
    screens,
    edges: [edge, { from_screen: "detail", from_node: "back", event: "tap", to_screen: "catalog" }],
  };
  const shuffled = (snapshot: Snapshot): Snapshot => {
    const turn = <T>(items: T[]): T[] => [...items.slice(1), ...items.slice(0, 1)].reverse();
    return {
      ...snapshot,
      useCases: turn(snapshot.useCases),
      personas: turn(snapshot.personas),
      screens: turn(snapshot.screens),
      edges: turn(snapshot.edges),
    };
  };

  it("gives the same result on two runs", () => {
    const snapshot = analysisSnapshot(rich);
    expect(analyzeSnapshot(snapshot)).toEqual(analyzeSnapshot(snapshot));
  });

  it("does not depend on the order of cases, personas, screens and edges", () => {
    expect(analyzeSnapshot(shuffled(analysisSnapshot(rich)))).toEqual(
      analyzeSnapshot(analysisSnapshot(rich)),
    );
  });

  it("returns sorted findings with unique ids built from check and refs", () => {
    const { findings } = analyze(rich);
    expect(findings.length).toBeGreaterThan(4);
    expect(findings).toEqual([...findings].sort(compareFindings));
    expect(new Set(findings.map((f) => f.id)).size).toBe(findings.length);
    for (const f of findings) {
      expect(f.id).toBe(findingId(f.check, f.refs));
      expect(f.related).toEqual([...new Set(f.related)].sort());
    }
  });

  it("puts a gap before a hint regardless of the check name", () => {
    const look = analysisStep("look", { data: [{ object: "street-map" }] });
    const useCases = [...rich.useCases!, { id: "x", steps: [look] }, { id: "y", steps: [look] }];
    const checks = analyze({ ...rich, useCases }).findings.map((f) => `${f.severity} ${f.check}`);
    const gap = checks.indexOf("gap lifecycle.data_object.never_created");
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(checks.indexOf("hint coverage.dimension"));
  });
});

describe("analyzeSnapshot: on_journey", () => {
  const useCases: CaseSpec[] = [
    { id: "a", creates: ["zebra-note"] },
    { id: "b", creates: ["apple-note"] },
  ];
  const run = (spec: SnapshotSpec) =>
    findingsOf(analyze({ ...spec, useCases }), "lifecycle.data_object.never_read");

  it("marks findings related to a use case on a journey and sorts them first", () => {
    const found = run(journey);
    expect(found.map((f) => [f.refs[0], f.on_journey])).toEqual([
      ["data_object:zebra-note", true],
      ["data_object:apple-note", undefined],
    ]);
    expect(found[1]).not.toHaveProperty("on_journey");
  });

  it("marks nothing without journeys", () => {
    for (const f of run({})) expect(f).not.toHaveProperty("on_journey");
  });
});

describe("analyzeSnapshot: independence from the order of use cases", () => {
  const both = (spec: SnapshotSpec) => {
    const snapshot = analysisSnapshot(spec);
    const reversed = { ...snapshot, useCases: [...snapshot.useCases].reverse() };
    return [analyzeSnapshot(snapshot), analyzeSnapshot(reversed)] as const;
  };

  it("sorts related when several cases share a finding", () => {
    const spec = {
      useCases: [
        { id: "a", reads: ["loan"] },
        { id: "b", reads: ["loan"] },
      ],
    };
    for (const result of both(spec)) {
      const [found] = findingsOf(result, "lifecycle.data_object.never_created");
      expect(found!.related).toEqual(["use_case:a", "use_case:b"]);
    }
  });

  it("keeps the id of a state finding when a property has two spellings", () => {
    const need = (property: string) => ({ subject: "copy-dune", property, value: true });
    const [first, second] = both({
      entities: [{ id: "copy-dune", object: "copy" }],
      useCases: [
        { id: "a", state: [need("is_reserved")] },
        { id: "b", state: [need("isReserved")] },
      ],
    }).map((result) => findingsOf(result, "state.producer").map((f) => f.id));
    expect(first).toHaveLength(1);
    expect(second).toEqual(first);
  });
});
