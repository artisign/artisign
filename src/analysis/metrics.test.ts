import { describe, expect, it } from "vitest";
import { analysisSnapshot, analysisStep, type SnapshotSpec } from "../tools/test-fixtures.js";
import { analyzeSnapshot } from "./engine.js";

const metrics = (spec: SnapshotSpec) => analyzeSnapshot(analysisSnapshot(spec)).metrics;
const by = (actor: string, id: string, extra: Record<string, unknown> = {}) =>
  analysisStep(id, { actor, ...extra });

describe("use case metrics", () => {
  const branch = (id: string) => ({
    id,
    title: id,
    when: [{ subject: "system", property: "late", value: true }],
    steps: [by("reader", `${id}-step`)],
  });

  it("counts main path steps, operator steps and branches, sorted by id", () => {
    const result = metrics({
      personas: [
        { id: "reader" },
        { id: "desk", kind: "organization" },
        { id: "robot", kind: "agent" },
        { id: "feed", kind: "service" },
      ],
      useCases: [
        { id: "b" },
        {
          id: "a",
          steps: [
            by("reader", "one"),
            by("desk", "two"),
            by("stranger", "three"),
            by("robot", "four"),
            by("feed", "five"),
            by("system", "six"),
          ],
          branches: [branch("late"), branch("lost")],
        },
      ],
    });
    expect(result.use_cases.map((m) => [m.id, m.user_steps, m.steps, m.branches, m.basis])).toEqual(
      [
        ["a", 3, 6, 2, "proxy"],
        ["b", 0, 0, 0, "proxy"],
      ],
    );
  });
});

describe("screen family metrics", () => {
  const on = (screen: string) => by("system", `open-${screen}`, { target: { screen } });

  it("groups screens under the root of variant_of, with the variant count and the cases that touch them", () => {
    const { families } = metrics({
      screens: [
        { name: "detail" },
        { name: "catalog" },
        { name: "catalog-empty", variant_of: "catalog", variant_kind: "state" },
        { name: "catalog-filter", variant_of: "catalog-empty", variant_kind: "overlay" },
      ],
      useCases: [
        { id: "b", steps: [on("catalog-filter"), on("detail")] },
        { id: "a", steps: [on("catalog")] },
      ],
    });
    expect(families.map((f) => [f.screen, f.variants, f.use_cases])).toEqual([
      ["catalog", 2, ["a", "b"]],
      ["detail", 0, ["b"]],
    ]);
  });

  it("lists families no use case touches", () => {
    const { families } = metrics({
      screens: [{ name: "detail" }, { name: "catalog" }],
      useCases: [{ id: "a", steps: [on("detail")] }],
    });
    expect(families.map((f) => [f.screen, f.use_cases])).toEqual([
      ["catalog", []],
      ["detail", ["a"]],
    ]);
  });

  it("takes the smallest name as root of a variant cycle", () => {
    const { families } = metrics({
      screens: [
        { name: "pear", variant_of: "apple" },
        { name: "apple", variant_of: "pear" },
      ],
      useCases: [{ id: "a", steps: [on("pear")] }],
    });
    expect(families.map((f) => [f.screen, f.variants])).toEqual([["apple", 1]]);
  });
});
