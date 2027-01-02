import { NEVER_CREATED_GAP_MIN_READERS } from "../constants.js";
import { allSteps } from "../model.js";
import { useCaseRef } from "../refs.js";
import type { Check, CheckResult, CrudRow, Finding, Model } from "../types.js";

const neverCreated = "lifecycle.data_object.never_created";
const neverRead = "lifecycle.data_object.never_read";
const neverDeleted = "lifecycle.data_object.never_deleted";

function report(
  result: CheckResult,
  object: string,
  row: CrudRow,
  finding: Pick<Finding, "check" | "severity" | "related" | "message">,
): void {
  if (row.unknown.size) {
    for (const ref of row.unknown) {
      result.not_checkable.push({
        check: finding.check,
        ref,
        data_needed: `data (before/after) for "${object}"`,
      });
    }
  } else {
    result.findings.push({ ...finding, refs: [`data_object:${object}`] });
  }
}

/** Objects that a step creates, reads, changes or removes. */
function usedBySteps({ cases }: Model): Set<string> {
  const used = new Set<string>();
  for (const { useCase } of cases) {
    for (const step of allSteps(useCase)) for (const { object } of step.data ?? []) used.add(object);
  }
  return used;
}

function checkCreated(model: Model): CheckResult {
  const { snapshot, crud } = model;
  const result: CheckResult = { findings: [], not_checkable: [] };
  const instances = new Set(snapshot.entities.map((entity) => entity.object));
  const inSteps = usedBySteps(model);
  for (const [object, row] of crud) {
    if (row.create.size || instances.has(object)) continue;
    // What one case only takes as input is typed there once: nobody else could have created it.
    if (row.read.size === 1 && !row.update.size && !row.delete.size && !inSteps.has(object)) continue;
    const readers = new Set([...row.read, ...row.update, ...row.delete]);
    if (!readers.size) continue;
    report(result, object, row, {
      check: neverCreated,
      severity: readers.size >= NEVER_CREATED_GAP_MIN_READERS ? "gap" : "hint",
      related: [...readers].map((id) => useCaseRef(id)),
      message: `data object "${object}" is read by ${readers.size} use case(s) but never created`,
    });
  }
  return result;
}

function checkRead({ snapshot, crud }: Model): CheckResult {
  const result: CheckResult = { findings: [], not_checkable: [] };
  const referenced = new Set<string>();
  for (const { id, fields } of snapshot.dataObjects) {
    for (const { type, ref } of fields) {
      if ((type === "ref" || type === "list") && ref && ref !== id) referenced.add(ref);
    }
  }
  for (const [object, row] of crud) {
    if (!row.create.size || referenced.has(object)) continue;
    if (row.read.size || row.update.size || row.delete.size) continue;
    report(result, object, row, {
      check: neverRead,
      severity: "hint",
      related: [...row.create].map((id) => useCaseRef(id)),
      message: `data object "${object}" is created but never read`,
    });
  }
  return result;
}

function checkDeleted({ snapshot, crud }: Model): CheckResult {
  const result: CheckResult = { findings: [], not_checkable: [] };
  const groups = new Map(snapshot.useCases.map((base) => [base.id, base.group]));
  const deleted = new Map<string, Set<string>>();
  for (const [object, row] of crud) {
    if (!row.delete.size) continue;
    for (const id of row.create) {
      const group = groups.get(id);
      if (group === undefined) continue;
      const objects = deleted.get(group) ?? new Set<string>();
      objects.add(object);
      deleted.set(group, objects);
    }
  }
  for (const [object, row] of crud) {
    if (row.delete.size || !row.create.size) continue;
    const siblings = new Set<string>();
    for (const id of row.create) {
      const group = groups.get(id);
      if (group === undefined) continue;
      for (const sibling of deleted.get(group) ?? []) siblings.add(sibling);
    }
    if (!siblings.size) continue;
    const sorted = [...siblings].sort();
    report(result, object, row, {
      check: neverDeleted,
      severity: "hint",
      related: sorted.map((id) => `data_object:${id}`),
      message: `data object "${object}" is never deleted, unlike "${sorted[0]}" in the same group`,
    });
  }
  return result;
}

export const checks: Check[] = [
  { id: neverCreated, level: "plan", absence: true, run: checkCreated },
  { id: neverRead, level: "plan", absence: true, run: checkRead },
  { id: neverDeleted, level: "plan", absence: true, run: checkDeleted },
];
