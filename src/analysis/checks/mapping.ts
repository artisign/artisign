import { allSteps } from "../model.js";
import { useCaseRef } from "../refs.js";
import type { Check, CheckResult, Model } from "../types.js";

const missingScreen = "mapping.missing_screen";
const unused = "screen.unused";

function checkMappings({ snapshot, cases }: Model): CheckResult {
  const screens = new Map(snapshot.screens.map((s) => [s.name, s]));
  const findings: CheckResult["findings"] = [];
  const baseTargets = new Map<string, string>();
  for (const { useCase, variant } of cases) {
    if (variant === undefined) baseTargets.clear();
    for (const { id, target } of allSteps(useCase)) {
      if (!target) continue;
      const { screen, node } = target;
      const info = screens.get(screen);
      if (info && (node === undefined || !info.nodes || info.nodes.has(node))) continue;
      const ref = info ? `${screen}.${node}` : `screen:${screen}`;
      if (baseTargets.get(id) === ref) continue;
      if (variant === undefined) baseTargets.set(id, ref);
      findings.push({
        check: missingScreen,
        severity: "inconsistency",
        refs: [`${useCaseRef(useCase.id, variant)}/${id}`, ref],
        related: [],
        message: `step "${id}" of "${useCase.id}" points to "${info ? ref : screen}", which does not exist`,
      });
    }
  }
  return { findings, not_checkable: [] };
}

function checkUnused({ families }: Model): CheckResult {
  const findings: CheckResult["findings"] = [];
  for (const [root, { members, useCases }] of families) {
    if (useCases.size) continue;
    findings.push({
      check: unused,
      severity: "hint",
      refs: [`screen:${root}`],
      related: members.map((s) => `screen:${s.name}`),
      message: `no use case touches screen "${root}" or its variants`,
    });
  }
  return { findings, not_checkable: [] };
}

export const checks: Check[] = [
  { id: missingScreen, level: "screens", absence: false, run: checkMappings },
  { id: unused, level: "screens", absence: true, run: checkUnused },
];
