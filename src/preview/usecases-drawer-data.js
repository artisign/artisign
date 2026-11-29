// Use Cases tab — what the step drawer says about one step (CHR-1303, design chr-1301: usecases-storyboard-drawer). Pure data, no DOM:
// the position in the flow, Previous / Next, the state when the step runs, and the data the step changes. A branch condition is never
// evaluated (ADR-011): the state is a reading of what the flow sets, not a simulation of one run.

import { flowSequence, numberBranches } from "./usecases-world-data.js";
import { changedKeys } from "./usecases-data.js";

/** The steps of a case in flow order (main steps and branch steps, `flowSequence`). */
export function flowOrder(useCase) {
  return flowSequence(useCase.steps ?? [], useCase.branches ?? []);
}

/**
 * "Step 2 of 3" for a main step (M counts the main flow), "Branch 2A, step 1 of 2" for a branch step.
 * @param {ReturnType<typeof flowOrder>[number]} item
 */
export function positionText(item, useCase) {
  if (item.branch) return `Branch ${item.branch.label}, step ${item.number.slice(item.number.lastIndexOf(".") + 1)} of ${(item.branch.branch.steps ?? []).length}`;
  return `Step ${item.number} of ${(useCase.steps ?? []).length}`;
}

/** The ids before and after a step in flow order (`null` at the ends). */
export function neighbours(order, stepId) {
  const at = order.findIndex((item) => item.step.id === stepId);
  if (at < 0) return { prev: null, next: null };
  return { prev: order[at - 1]?.step.id ?? null, next: order[at + 1]?.step.id ?? null };
}

/**
 * The state when a step runs: the case's starting `state`, then the `data[].after` of every earlier step on the step's path, in flow order.
 * The path of a main step is the main steps before it; of a branch step the main flow up to and including the fork step (none when the
 * branch leads the case) plus the earlier steps of its lane. A later step overwrites an earlier value of the same field.
 * @returns {{ start: { subject: string, property: string, value: any }[], objects: { object: string, fields: { key: string, value: any, number: string }[] }[], path: string }}
 */
export function stateAtStep(useCase, stepId) {
  const steps = useCase.steps ?? [];
  const numbered = numberBranches(useCase);
  const earlier = [];
  let path = "";
  const mainAt = steps.findIndex((s) => s.id === stepId);
  if (mainAt >= 0) {
    steps.slice(0, mainAt).forEach((step, i) => earlier.push({ step, number: String(i + 1) }));
  } else {
    const entry = numbered.find((e) => (e.branch.steps ?? []).some((s) => s.id === stepId));
    if (entry) {
      const lane = entry.branch.steps ?? [];
      const upTo = entry.forkIndex === null ? -1 : entry.forkIndex;
      steps.slice(0, upTo + 1).forEach((step, i) => earlier.push({ step, number: String(i + 1) }));
      lane.slice(0, lane.findIndex((s) => s.id === stepId)).forEach((step, i) => earlier.push({ step, number: `${entry.label}.${i + 1}` }));
      path = upTo >= 0 ? `Main flow up to step ${upTo + 1}, then branch ${entry.label}.` : `Branch ${entry.label}, which leads the case.`;
    }
  }
  /** @type {Map<string, Map<string, { key: string, value: any, number: string }>>} */
  const byObject = new Map();
  for (const { step, number } of earlier) {
    for (const entry of step.data ?? []) {
      const fields = byObject.get(entry.object) ?? new Map();
      for (const [key, value] of Object.entries(entry.after ?? {})) fields.set(key, { key, value, number });
      if (fields.size > 0) byObject.set(entry.object, fields);
    }
  }
  return { start: useCase.state ?? [], objects: [...byObject].map(([object, fields]) => ({ object, fields: [...fields.values()] })), path };
}

/** What a step changes: per data entry the fields whose value differs, each `before` (undefined when the field is new) → `after`. */
export function dataChanges(step) {
  return (step.data ?? [])
    .map((entry) => ({ object: entry.object, fields: [...changedKeys(entry.before, entry.after)].map((key) => ({ key, had: Boolean(entry.before) && Object.hasOwn(entry.before, key), before: entry.before?.[key], after: entry.after?.[key] })) }))
    .filter((entry) => entry.fields.length > 0);
}
