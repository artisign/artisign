import { describe, expect, it } from "vitest";
import { analysisSnapshot, answerCase } from "../tools/test-fixtures.js";
import { buildModel, operationOf } from "./model.js";
import type { CasePath } from "./types.js";

// §2 specifies buildModel and CasePath but no callable interface for plan.ts.
// Assert the pure inputs here and the emitted segments through analyze validation_plan.
describe("effective paths used by validation plans", () => {
  function paths() {
    const entry = answerCase();
    entry.branches!.push({
      id: "cancelled",
      title: "Cancelled",
      when: [{ subject: "system", property: "cancelled", value: true }],
      steps: [{ id: "notify", actor: "system", action: "Notifies the reader" }],
    });
    const snapshot = analysisSnapshot({ useCases: [entry] });
    const before = structuredClone(snapshot);
    const { cases } = buildModel(snapshot);
    expect(snapshot).toEqual(before);
    return cases;
  }

  const order = (path: CasePath) => path.steps.map(({ step }) => [step.id, step.actor]);
  const open = ["open", "reader"];
  const send = ["send", "system"];
  const visit = ["open", "visitor"];

  it.each([
    { variant: undefined, branch: undefined, steps: [open, ["accept", "reader"], send] },
    { variant: undefined, branch: "busy", steps: [open, ["decline", "reader"], send] },
    { variant: undefined, branch: "full", steps: [open, ["wait", "reader"]] },
    { variant: undefined, branch: "cancelled", steps: [["notify", "system"]] },
    { variant: "guest", branch: undefined, steps: [visit, ["ask", "visitor"], send] },
    { variant: "guest", branch: "busy", steps: [visit, ["decline", "visitor"], send] },
  ])("orders $variant / $branch including unmapped steps", ({ variant, branch, steps }) => {
    const entry = paths().find((c) => c.variant === variant)!;
    const path = branch ? entry.branches.find((p) => p.branch?.id === branch)! : entry.main;
    expect(order(path)).toEqual(steps);
  });

  it("keeps effective state and branch conditions separate and does not evaluate them", () => {
    const guest = paths().find((c) => c.variant === "guest")!;
    expect(guest.useCase.state).toEqual([{ subject: "system", property: "online", value: true }]);
    expect(guest.branches.find((p) => p.branch?.id === "busy")?.branch?.when).toEqual([
      { subject: "visitor", property: "busy", value: true },
    ]);
  });
});

describe("step data in the plan (C7)", () => {
  const before = { seats: 1 };
  const after = { seats: 2 };
  it.each([
    ["create", { after }],
    ["create", { before: {}, after }],
    ["update", { before, after }],
    ["delete", { before }],
    ["delete", { before, after: {} }],
    ["read", {}],
    ["read", { before: {}, after: {} }],
    ["read", { before, after: { ...before } }],
  ] as const)("recognises %s and preserves %j", (operation, change) => {
    const data = [{ object: "session", ...change }];
    const steps = [{ id: "check", actor: "system", action: "Checks availability", data }];
    const snapshot = analysisSnapshot({ useCases: [{ id: "browse", steps }] });
    const [entry] = buildModel(snapshot).cases;
    const actual = entry!.main.steps[0]!.step.data!;
    expect(actual).toEqual(data);
    expect(operationOf(actual[0]!)).toBe(operation);
  });
});
