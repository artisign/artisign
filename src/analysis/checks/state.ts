import { stateRef, useCaseRef } from "../refs.js";
import { propertyKey } from "../tokens.js";
import type { Check, CheckResult, Model } from "../types.js";

const check = "state.producer";

function run({ requirements, producers }: Model): CheckResult {
  const result: CheckResult = { findings: [], not_checkable: [] };
  const missing = new Map<
    string,
    { subject: string; property: string; resolved: boolean; cases: Set<string> }
  >();
  for (const { subject, object, property, caseId } of requirements) {
    const key = propertyKey(property);
    if (producers.has(`${object ?? "*"}.${key}`)) continue;
    const name = object ?? subject;
    const group = object === undefined ? `subject:${name}.${key}` : `object:${name}.${key}`;
    const need = missing.get(group) ?? {
      subject: name,
      property,
      resolved: object !== undefined,
      cases: new Set<string>(),
    };
    if (property < need.property) need.property = property;
    need.cases.add(useCaseRef(caseId));
    missing.set(group, need);
  }
  for (const { subject, property, resolved, cases } of missing.values()) {
    const ref = stateRef(subject, property);
    if (resolved) {
      result.findings.push({
        check,
        severity: "hint",
        refs: [ref],
        related: [...cases],
        message: `state "${subject}.${property}" is required but no step or output produces it`,
      });
    } else {
      result.not_checkable.push({
        check,
        ref,
        data_needed: `an entity with "object" for "${subject}"`,
      });
    }
  }
  return result;
}

export const checks: Check[] = [{ id: check, level: "plan", absence: true, run }];
