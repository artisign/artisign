import { describe, expect, it } from "vitest";
import { analysisSnapshot, analysisStep, type CaseSpec } from "../tools/test-fixtures.js";
import { CI_PERFORMANCE_FACTOR, PERFORMANCE_TARGETS_MS } from "./constants.js";
import { analyzeSnapshot } from "./engine.js";
import type { Snapshot } from "./types.js";

const pad = (prefix: string, n: number): string => `${prefix}-${String(n).padStart(4, "0")}`;
const range = <T>(length: number, make: (i: number) => T): T[] =>
  Array.from({ length }, (_, i) => make(i));

/** ADR-019 section 12: 1,000 use cases, 300 screens, 3,000 edges, 6 journeys. Index arithmetic only, so it never varies. */
function largeSnapshot(): Snapshot {
  const screen = (n: number): string => pad("screen", n % 300);
  const persona = (n: number): string => pad("persona", n % 20);
  const object = (n: number): string => pad("object", n % 200);
  const subject = (n: number): string => pad("thing", n % 50);

  const useCases = range(1_000, (i): CaseSpec => {
    const step = (s: number) =>
      analysisStep(`step-${s}`, {
        actor: s % 3 === 2 ? "system" : persona(i),
        action: `Handles ${object(i + s)}`,
        target: { screen: screen(i + s), node: "main" },
        ...(s % 2 === 0 ? { data: [{ object: object(i + s), after: { status: "done" } }] } : {}),
      });
    return {
      id: pad("case", i),
      group: pad("group", i % 30),
      frequency: "weekly",
      personas: [persona(i)],
      reads: [object(i + 1)],
      creates: [object(i + 2)],
      state: [{ subject: subject(i), property: `flag-${i % 40}`, value: true }],
      steps: range(8, step),
      branches: [
        {
          id: "late",
          title: "Late",
          from: "step-3",
          when: [{ subject: "system", property: "late", value: true }],
          steps: [analysisStep("retry", { actor: persona(i) })],
        },
      ],
      ...(i % 5 === 0
        ? {
            variants: [
              {
                id: "other",
                title: "Other",
                when: { age: ["child"] },
                steps: [{ op: "remove", step_id: "step-7" }],
              },
            ],
          }
        : {}),
    };
  });

  return analysisSnapshot({
    useCases,
    personas: range(20, (i) => ({
      id: persona(i),
      traits: { age: i % 2 === 0 ? "adult" : "child" },
    })),
    dimensions: [
      {
        id: "age",
        values: [
          { id: "child", label: "Child" },
          { id: "adult", label: "Adult" },
        ],
      },
    ],
    entities: range(50, (i) => ({ id: subject(i), object: object(i) })),
    screens: range(300, (i) => ({
      name: screen(i),
      nodes: new Set(["main"]),
      ...(i === 0 ? { flow_role: "start" as const } : {}),
    })),
    edges: range(3_000, (i) => ({
      from_screen: screen(i),
      from_node: pad("node", i),
      event: "tap",
      to_screen: screen(i + 1 + Math.floor(i / 300)),
    })),
    stages: range(60, (i) => ({ id: pad("stage", i), use_case: pad("case", i) })),
    journeys: range(6, (j) => ({
      id: persona(j),
      visits: range(20, (v) => ({
        id: pad("visit", v),
        stage: pad("stage", (j * 10 + v) % 60),
        ...(v === 0 ? { start: "self" } : {}),
        ...(v === 19 ? { end: true } : {}),
      })),
    })),
  });
}

describe("analyzeSnapshot performance", () => {
  it("stays within the CI budget on the large project", () => {
    const snapshot = largeSnapshot();
    const started = performance.now();
    const result = analyzeSnapshot(snapshot);
    const elapsed = performance.now() - started;

    expect(result.metrics.use_cases).toHaveLength(1_000);
    expect(elapsed).toBeLessThanOrEqual(
      PERFORMANCE_TARGETS_MS.analyzeSnapshot * CI_PERFORMANCE_FACTOR,
    );
  });
});
