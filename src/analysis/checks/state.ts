import { actorIds, groupBy } from "../model.js";
import { stateRef, useCaseRef } from "../refs.js";
import { normalizedNames } from "../tokens.js";
import type { Check, CheckResult, Model } from "../types.js";

const check = "state.producer";

function run({ snapshot, requirements, producers }: Model): CheckResult {
  const actors = actorIds(snapshot);
  const result: CheckResult = { findings: [], not_checkable: [] };
  const missing = new Map<
    string,
    { subject: string; property: string; resolved: boolean; cases: Set<string> }
  >();
  const present = requirements.filter((r) => !r.absent);
  for (const [prefix, needs] of groupBy(present, (r) => r.object ?? "*")) {
    const produced = [...(producers.get(prefix) ?? [])];
    const names = normalizedNames([...produced, ...needs.map((r) => r.property)]);
    const key = (property: string): string => names.get(property)!.join(" ");
    const available = new Set(produced.map(key));
    for (const { subject, object, property, caseId } of needs) {
      const name = object ?? subject;
      const normalized = key(property);
      if (available.has(normalized)) continue;
      const group = `${object === undefined ? "subject" : "object"}:${name}.${normalized}`;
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
    } else if (!actors.has(subject)) {
      // Neither a persona nor the system can name a data object, so there is nothing to advise.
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
