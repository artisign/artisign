import { describe, expect, it } from "vitest";
import {
  analysisSnapshot,
  analysisStep,
  findingsOf,
  notCheckableOf,
  type CaseSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot, FREQUENT_STEP_LIMIT } from "./index.js";

const LONG_PATH = "cost.frequent_long_path";
const UNKNOWN = "cost.unknown_frequency";
const analyze = (useCases: CaseSpec[]) => analyzeSnapshot(analysisSnapshot({ useCases }));
const borrowSteps = (count: number) => [
  ...Array.from({ length: count }, (_, i) => analysisStep(`scan-${i}`, { actor: "reader" })),
  analysisStep("save-loans", { actor: "system" }),
];

describe(LONG_PATH, () => {
  const run = (frequency: string, count: number) =>
    findingsOf(analyze([{ id: "borrow", frequency, steps: borrowSteps(count) }]), LONG_PATH);

  it.each([
    ["daily", 9],
    ["daily", FREQUENT_STEP_LIMIT + 1],
    ["weekly", FREQUENT_STEP_LIMIT + 1],
  ] as const)("reports a %s case with %i user steps", (frequency, count) => {
    expect(run(frequency, count)).toEqual([
      {
        id: "cost.frequent_long_path|use_case:borrow",
        check: LONG_PATH,
        severity: "hint",
        refs: ["use_case:borrow"],
        related: [],
        message: `"borrow" runs ${frequency} and takes ${count} user steps (limit ${FREQUENT_STEP_LIMIT}, proxy)`,
      },
    ]);
  });

  it.each(["daily", "weekly"])("is quiet at the limit for a %s case", (frequency) => {
    expect(run(frequency, FREQUENT_STEP_LIMIT)).toEqual([]);
  });

  // Literals, so that a changed limit does not move the rows with it.
  it.each([
    [7, []],
    [8, ["cost.frequent_long_path|use_case:borrow"]],
  ])("draws the limit between 7 and 8 user steps: %i gives %j", (count, ids) => {
    expect(run("daily", count).map((finding) => finding.id)).toEqual(ids);
  });

  it("looks at the base case only, not at a longer variant (C16.7)", () => {
    const variant = {
      id: "junior",
      title: "Junior",
      when: { membership: ["child"] },
      steps: [{ op: "append", step: analysisStep("ask-guardian", { actor: "reader" }) }],
    };
    const result = analyze([
      { id: "borrow", frequency: "daily", steps: borrowSteps(7), variants: [variant] },
    ]);
    expect(findingsOf(result, LONG_PATH)).toEqual([]);
  });

  it.each(["monthly", "seasonal", "once"])("is quiet even at 20 user steps for %s", (frequency) => {
    expect(run(frequency, 20)).toEqual([]);
  });
});

describe(UNKNOWN, () => {
  it("reports only the unweighted case when another case has a frequency", () => {
    const result = analyze([
      { id: "borrow", steps: borrowSteps(9) },
      { id: "register", frequency: "once" },
    ]);
    expect(findingsOf(result, UNKNOWN)).toEqual([
      {
        id: "cost.unknown_frequency|use_case:borrow",
        check: UNKNOWN,
        severity: "hint",
        refs: ["use_case:borrow"],
        related: [],
        message: '"borrow" has no frequency',
      },
    ]);
    expect(findingsOf(result, LONG_PATH)).toEqual([]);
  });

  it("leaves a project without frequencies unchanged even for long paths", () => {
    const result = analyze([{ id: "borrow", steps: borrowSteps(9) }, { id: "renew" }]);
    for (const check of [LONG_PATH, UNKNOWN]) {
      expect(findingsOf(result, check)).toEqual([]);
      expect(notCheckableOf(result, check)).toEqual([]);
    }
    expect(result.metrics.use_cases).toStrictEqual([
      { id: "borrow", user_steps: 9, steps: 10, branches: 0, entry_depth: null, basis: "proxy" },
      { id: "renew", user_steps: 0, steps: 0, branches: 0, entry_depth: null, basis: "proxy" },
    ]);
  });
});

describe("weighted_cost", () => {
  it.each([
    ["daily", 365],
    ["weekly", 52],
    ["monthly", 12],
    ["seasonal", 4],
    ["once", 1],
  ] as const)("estimates annual user steps for a %s case", (frequency, factor) => {
    const { metrics } = analyze([
      { id: "borrow", frequency, steps: borrowSteps(2) },
      { id: "renew", steps: [analysisStep("confirm", { actor: "reader" })] },
    ]);
    expect(metrics.use_cases).toMatchObject([
      {
        id: "borrow",
        user_steps: 2,
        basis: "proxy",
        weighted_cost: { value: 2 * factor, basis: "estimate" },
      },
      { id: "renew", user_steps: 1, basis: "proxy" },
    ]);
    expect(metrics.use_cases[1]).not.toHaveProperty("weighted_cost");
  });
});
