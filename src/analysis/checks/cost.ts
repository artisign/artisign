import { FREQUENT_STEP_LIMIT } from "../constants.js";
import { useCaseRef } from "../refs.js";
import type { Check, CheckResult, Model } from "../types.js";

const longPathCheck = "cost.frequent_long_path";
const unknownCheck = "cost.unknown_frequency";

function checkLongPaths({ cases }: Model): CheckResult {
  const findings: CheckResult["findings"] = [];
  for (const { useCase, variant, userSteps } of cases) {
    const { id, frequency } = useCase;
    if (variant !== undefined || userSteps <= FREQUENT_STEP_LIMIT) continue;
    if (frequency !== "daily" && frequency !== "weekly") continue;
    findings.push({
      check: longPathCheck,
      severity: "hint",
      refs: [useCaseRef(id)],
      related: [],
      message: `"${id}" runs ${frequency} and takes ${userSteps} user steps (limit ${FREQUENT_STEP_LIMIT}, proxy)`,
    });
  }
  return { findings, not_checkable: [] };
}

function checkUnknownFrequency({ snapshot }: Model): CheckResult {
  const findings: CheckResult["findings"] = [];
  // A project that does not use the field gets no noise.
  if (snapshot.useCases.some((useCase) => useCase.frequency !== undefined)) {
    for (const { id, frequency } of snapshot.useCases) {
      if (frequency !== undefined) continue;
      findings.push({
        check: unknownCheck,
        severity: "hint",
        refs: [useCaseRef(id)],
        related: [],
        message: `"${id}" has no frequency`,
      });
    }
  }
  return { findings, not_checkable: [] };
}

export const checks: Check[] = [
  { id: longPathCheck, level: "plan", absence: false, run: checkLongPaths },
  { id: unknownCheck, level: "plan", absence: false, run: checkUnknownFrequency },
];
