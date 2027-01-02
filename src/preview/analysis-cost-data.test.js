import { describe, expect, it } from "vitest";
import { analyzeModel } from "../analysis/engine.ts";
import { buildModel } from "../analysis/model.ts";
import { cost } from "../http/analysis-parts.ts";
import { analysisEdge, analysisSnapshot, analysisStep, numberedIds } from "../tools/test-fixtures.ts";
import { costRows, factorText, journeyRows, sortCostRows } from "./analysis-cost-data.js";
import { findingsData } from "./analysis.test-helper.js";

/** @param {string} id @param {number} count @param {string} [frequency] @param {string} [screen] */
function reading(id, count, frequency, screen) {
  const steps = numberedIds("select", count).map((step, i) => analysisStep(step, {
    actor: "reader", ...(i === 0 && screen ? { target: { screen } } : {}),
  }));
  return { id, frequency, steps: [...steps, analysisStep("save")] };
}

/** @param {import("../tools/test-fixtures.ts").CaseSpec[]} useCases */
function costFixture(useCases, extra = {}) {
  const snapshot = analysisSnapshot({
    useCases, personas: [{ id: "reader", name: "Sam" }],
    screens: [{ name: "home", flow_role: "start" }, { name: "list" }, { name: "desk" }],
    edges: [analysisEdge("home", "list")],
    ...extra,
  });
  const titles = Object.fromEntries([
    ...snapshot.useCases.map((c) => [`use_case:${c.id}`, c.title]),
    ...snapshot.personas.map((p) => [`persona:${p.id}`, p.name]),
    ...snapshot.stages.map((s) => [`stage:${s.id}`, s.title]),
  ]);
  const model = buildModel(snapshot);
  const result = analyzeModel(model);
  const part = /** @type {{ metrics: import("../analysis/types.ts").Metrics }} */ (cost({
    snapshot, model, result, revision: "r1", etag: '"r1"', acknowledgements: [], invalid: [],
  }));
  return {
    data: { ...part, titles, groups: {} },
    findings: findingsData(result.findings, { titles, groups: {}, not_checkable: result.not_checkable }),
  };
}

/** @param {import("../tools/test-fixtures.ts").CaseSpec[]} useCases */
const costs = (useCases, extra = {}) => costFixture(useCases, extra).data;

describe("costRows", () => {
  const data = costs([
    reading("ask", 10),
    { ...reading("borrow", 2, "monthly", "home"), title: "Take a book home" },
    reading("join", 6, "seasonal", "desk"),
    reading("renew", 2, "monthly", "list"),
    reading("return", 1, "weekly"),
    reading("save", 0, "daily"),
    reading("visit", 1),
  ]);

  it("orders by annual steps, user steps and id, with even a zero estimate ahead of missing frequencies", () => {
    const metrics = { ...data.metrics, use_cases: [...data.metrics.use_cases].reverse() };
    const { rows, hasFrequency } = costRows({ ...data, metrics });
    expect(hasFrequency).toBe(true);
    expect(rows.map((r) => r.id)).toEqual(["return", "join", "borrow", "renew", "save", "ask", "visit"]);
    expect(rows.map((r) => r.weighted_cost?.value ?? r.weighted_cost ?? null)).toEqual([
      52, 24, 24, 24, 0, null, null,
    ]);
    expect(rows.map((r) => r.frequency ?? null)).toEqual([
      "weekly", "seasonal", "monthly", "monthly", "daily", null, null,
    ]);
  });

  it("uses the supplied titles, user steps and entry depths, distinguishing the start from unknown", () => {
    const { rows } = costRows(data);
    expect(rows.find((r) => r.id === "borrow")).toMatchObject({
      title: "Take a book home", user_steps: 2, entry_depth: 0,
    });
    expect(rows.find((r) => r.id === "renew").entry_depth).toBe(1);
    expect(rows.find((r) => r.id === "join").entry_depth).toBeNull();
  });

  it.each([
    ["No start screen is marked", { name: "home" }],
    ["Cannot be reached", { name: "home", flow_role: "start" }],
  ])('uses "%s" only for the case with a mapped screen', (reason, home) => {
    // Both depths are null, but only one case touches a screen.
    const { data, findings } = costFixture([reading("ask", 1), reading("join", 1, "weekly", "desk")], {
      screens: [{ name: "desk" }, home, { name: "list" }],
      // Another unchecked rule must not be mistaken for a missing start.
      dimensions: [{ id: "size", scope: "constellations", values: [{ id: "large", label: "Large" }] }],
    });
    const { rows } = costRows(data, findings);
    expect(rows).toMatchObject([
      { id: "join", entry_depth: null, entry_depth_reason: reason },
      { id: "ask", entry_depth: null, entry_depth_reason: "No screen in this case" },
    ]);
  });

  it("scales every bar against the largest estimate and leaves a missing one null", () => {
    const { rows } = costRows(data);
    expect(rows.map((r) => r.bar)).toEqual([1, 24 / 52, 24 / 52, 24 / 52, 0, null, null]);
  });

  it.each([
    ["daily", 7, false],
    ["daily", 8, true],
    ["weekly", 7, false],
    ["weekly", 8, true],
    ["monthly", 8, false],
    ["seasonal", 8, false],
    ["once", 8, false],
    [undefined, 8, false],
  ])("over for %s with %i user steps is %s", (frequency, count, expected) => {
    const { rows } = costRows(costs([reading("borrow", count, frequency)]));
    expect(rows[0].over).toBe(expected);
  });

  it("uses the project's supplied frequent step limit", () => {
    const input = costs([reading("borrow", 3, "daily"), reading("return", 4, "weekly")]);
    const { rows } = costRows({ ...input, limits: { frequent_steps: 3 } });
    expect(rows.map((r) => [r.id, r.over])).toEqual([["borrow", false], ["return", true]]);
  });

  it("sorts by user steps then id without frequencies anywhere in the project", () => {
    const { rows, hasFrequency } = costRows(costs([reading("ask", 1), reading("read", 4), reading("join", 4)]));
    expect(hasFrequency).toBe(false);
    expect(rows.map((r) => [r.id, r.bar])).toEqual([["join", null], ["read", null], ["ask", null]]);
  });

  it("has no rows or frequencies on an empty plan", () => {
    expect(costRows(costs([]))).toMatchObject({ rows: [], hasFrequency: false });
  });
});

// The contract names this export but does not specify the direction argument's values.
it("exports sortCostRows for column sorting", () => {
  expect(sortCostRows).toBeTypeOf("function");
});

describe("journeyRows", () => {
  it("keeps both loops, the visit order of stages and a null first value on a second journey", () => {
    const data = costs([reading("join", 2), reading("read", 3)], {
      personas: [{ id: "reader", name: "Sam" }, { id: "guest", name: "Guest reader" }],
      stages: [
        { id: "sign-up", use_case: "join" },
        { id: "meeting", use_case: "read", first_value: true },
      ],
      journeys: [
        { id: "reader", visits: [
          { id: "enter", stage: "sign-up", start: "self" },
          { id: "attend", stage: "meeting", end: true, next: [
            { kind: "loop", to: "enter" }, { kind: "loop", to: "attend" },
          ] },
        ] },
        { id: "guest", visits: [{ id: "enter", stage: "sign-up", start: "self", end: true }] },
      ],
    });
    const rows = journeyRows(data);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === "reader")).toMatchObject({
      title: "Sam", steps_to_first_value: 5, stages: ["sign-up", "meeting"],
      loops: [
        { from: "attend", to: "attend", user_steps: 3 },
        { from: "attend", to: "enter", user_steps: 5 },
      ],
    });
    expect(rows.find((r) => r.id === "guest")).toMatchObject({
      title: "Guest reader", steps_to_first_value: null, stages: ["sign-up"], loops: [],
    });
  });

  it("returns no rows without journeys", () => {
    expect(journeyRows(costs([reading("join", 1)]))).toEqual([]);
  });
});

it.each([
  { daily: 365, weekly: 52, monthly: 12, seasonal: 4, once: 1 },
  { daily: 300, weekly: 48 },
])("factorText includes just the supplied yearly factors for %j", (factors) => {
  const text = factorText(factors);
  expect(text).toMatch(/year/i);
  for (const [frequency, value] of Object.entries(factors)) {
    expect(text).toMatch(new RegExp(`\\b${frequency}\\b\\D*\\b${value}\\b`, "i"));
  }
  expect(text.match(/\d+/g)?.sort()).toEqual(Object.values(factors).map(String).sort());
});
