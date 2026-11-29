// The step drawer's data (CHR-1303): the position in the flow, Previous / Next across a branch, the state when a step runs and the
// data change of a step. A branch condition is never evaluated (ADR-011): a branch step's state is the main flow up to its fork plus the
// earlier steps of its lane.
import { describe, it, expect } from "vitest";
import { flowOrder, positionText, neighbours, stateAtStep, dataChanges } from "./usecases-drawer-data.js";

const useCase = {
  id: "renew",
  state: [{ subject: "policy", property: "status", value: "active" }],
  steps: [
    { id: "s1", actor: "dana", action: "Opens the policy", data: [{ object: "policy", before: { status: "active" }, after: { status: "active", premium: 100 } }] },
    { id: "s2", actor: "system", action: "Recalculates", data: [{ object: "policy", before: { premium: 100 }, after: { premium: 120 } }] },
    { id: "s3", actor: "dana", action: "Confirms" },
    { id: "s4", actor: "dana", action: "Pays", data: [{ object: "payment", after: { paid: true } }] },
  ],
  branches: [
    {
      id: "rise",
      title: "Premium rises",
      from: "s2",
      steps: [
        { id: "r1", actor: "system", action: "Warns", data: [{ object: "notice", after: { sent: true } }] },
        { id: "r2", actor: "dana", action: "Accepts", data: [{ object: "policy", before: { premium: 120 }, after: { premium: 150 } }] },
      ],
      rejoin: "s4",
    },
  ],
};

describe("flow order, position and neighbours", () => {
  const order = flowOrder(useCase);

  it("walks the main steps and the branch steps in the order of flowSequence", () => {
    expect(order.map((x) => x.step.id)).toEqual(["s1", "s2", "r1", "r2", "s3", "s4"]);
  });

  it("says Step N of M for a main step (M counts the main flow) and names the branch for a branch step", () => {
    expect(positionText(order[1], useCase)).toBe("Step 2 of 4");
    expect(positionText(order[2], useCase)).toBe("Branch 2A, step 1 of 2");
    expect(positionText(order[3], useCase)).toBe("Branch 2A, step 2 of 2");
  });

  it("Previous and Next cross the branch: the fork step leads into its lane and the lane's end into the next main step", () => {
    expect(neighbours(order, "s1")).toEqual({ prev: null, next: "s2" });
    expect(neighbours(order, "s2")).toEqual({ prev: "s1", next: "r1" });
    expect(neighbours(order, "r2")).toEqual({ prev: "r1", next: "s3" });
    expect(neighbours(order, "s4")).toEqual({ prev: "s3", next: null });
  });

  it("an unknown step has no neighbours", () => {
    expect(neighbours(order, "nope")).toEqual({ prev: null, next: null });
  });
});

describe("state when this step runs", () => {
  it("a main step: the starting state plus the data after of every earlier main step, each field with the step that set it", () => {
    const state = stateAtStep(useCase, "s3");
    expect(state.start).toEqual(useCase.state);
    expect(state.objects).toEqual([{ object: "policy", fields: [{ key: "status", value: "active", number: "1" }, { key: "premium", value: 120, number: "2" }] }]);
    expect(state.path).toBe("");
  });

  it("a later step overwrites an earlier value of the same field", () => {
    const fields = stateAtStep(useCase, "s3").objects[0].fields;
    expect(fields.find((f) => f.key === "premium")).toMatchObject({ value: 120, number: "2" });
  });

  it("the first step has only the starting state", () => {
    expect(stateAtStep(useCase, "s1")).toMatchObject({ start: useCase.state, objects: [] });
  });

  it("a branch step: the main flow up to the fork plus the earlier steps of its lane, not the main steps after the fork", () => {
    const first = stateAtStep(useCase, "r1");
    expect(first.objects.map((o) => o.object)).toEqual(["policy"]);
    expect(first.objects[0].fields.find((f) => f.key === "premium")).toMatchObject({ value: 120, number: "2" });
    expect(first.path).toBe("Main flow up to step 2, then branch 2A.");
    const second = stateAtStep(useCase, "r2");
    expect(second.objects.map((o) => o.object)).toEqual(["policy", "notice"]);
    expect(second.objects[1].fields).toEqual([{ key: "sent", value: true, number: "2A.1" }]);
  });

  it("the main flow after the rejoin does not see the branch's values", () => {
    expect(stateAtStep(useCase, "s4").objects.map((o) => o.object)).toEqual(["policy"]);
    expect(stateAtStep(useCase, "s4").objects[0].fields.find((f) => f.key === "premium")?.value).toBe(120);
  });

  it("a branch that leads the case starts from the starting state alone", () => {
    const leading = { ...useCase, branches: [{ id: "lead", title: "Other start", steps: [{ id: "l1", actor: "dana", action: "Starts" }, { id: "l2", actor: "dana", action: "Goes on" }] }] };
    expect(stateAtStep(leading, "l2")).toMatchObject({ start: useCase.state, objects: [], path: "Branch A, which leads the case." });
  });

  it("a case without state and without data has nothing to show", () => {
    expect(stateAtStep({ steps: [{ id: "a", actor: "x", action: "y" }, { id: "b", actor: "x", action: "z" }] }, "b")).toEqual({ start: [], objects: [], path: "" });
  });
});

describe("data change", () => {
  it("lists the fields whose value differs, before to after; a new field has no before", () => {
    expect(dataChanges(useCase.steps[0])).toEqual([{ object: "policy", fields: [{ key: "premium", had: false, before: undefined, after: 100 }] }]);
    expect(dataChanges(useCase.steps[1])).toEqual([{ object: "policy", fields: [{ key: "premium", had: true, before: 100, after: 120 }] }]);
  });

  it("is empty for a step without data, and for an entry that changes nothing", () => {
    expect(dataChanges(useCase.steps[2])).toEqual([]);
    expect(dataChanges({ data: [{ object: "policy", before: { a: 1 }, after: { a: 1 } }] })).toEqual([]);
  });
});
