import { caseDimensionCoverage, type Covering } from "../../usecases/generate.js";
import { personasOf } from "../../usecases/query.js";
import { DIMENSION_SCOPES, ownValue, type Dimension } from "../../usecases/schema.js";
import { groupBy } from "../model.js";
import type { Check, CheckResult, Model } from "../types.js";

const personaCheck = "coverage.persona";
const dimensionCheck = "coverage.dimension";

function checkPersonas({ snapshot }: Model): CheckResult {
  const used = new Set<string>();
  for (const base of snapshot.useCases) {
    for (const id of personasOf(base)) used.add(id);
  }
  const findings: CheckResult["findings"] = [];
  for (const { id, generated } of snapshot.personas) {
    // A generated persona is a suggestion; `part=coverage` still lists it.
    if (used.has(id) || generated) continue;
    findings.push({
      check: personaCheck,
      severity: "gap",
      refs: [`persona:${id}`],
      related: [],
      message: `persona "${id}" appears in no use case`,
    });
  }
  return { findings, not_checkable: [] };
}

type DimensionCoverage = {
  dimension: Dimension;
  scope: (typeof DIMENSION_SCOPES)[number];
  named: boolean;
  explicit: Map<string, Set<string>>;
  anyValue: string[];
};

export function* dimensionCoverage({ snapshot, cases }: Model): Generator<DimensionCoverage> {
  const effective = groupBy(cases, ({ useCase }) => useCase.id);
  for (const scope of DIMENSION_SCOPES) {
    const dimensions = snapshot.dimensions.filter((d) => (d.scope ?? "personas") === scope);
    if (!dimensions.length) continue;
    const pool = snapshot[scope];
    const byId = new Map(pool.map((entry) => [entry.id, entry]));
    let named = false;
    const participantsByCase = snapshot.useCases.map((base) => {
      const ids = new Set(effective.get(base.id)!.flatMap(({ useCase }) => useCase[scope]));
      if (ids.size) named = true;
      const participants: Covering[] = [];
      for (const id of ids) {
        const entry = byId.get(id);
        if (entry) participants.push(entry);
      }
      return { base, participants };
    });
    for (const dimension of dimensions) {
      const explicit = new Map<string, Set<string>>();
      const anyValue: string[] = [];
      for (const { base, participants } of participantsByCase) {
        const coverage = caseDimensionCoverage(base, dimension.id, participants);
        for (const value of coverage.explicit) {
          const ids = explicit.get(value) ?? new Set<string>();
          ids.add(base.id);
          explicit.set(value, ids);
        }
        if (coverage.anyValue) anyValue.push(base.id);
      }
      yield { dimension, scope, named, explicit, anyValue };
    }
  }
}

function checkDimensions(model: Model): CheckResult {
  const result: CheckResult = { findings: [], not_checkable: [] };
  for (const { dimension, scope, named, explicit, anyValue } of dimensionCoverage(model)) {
    const { id, values } = dimension;
    if (!named) {
      result.not_checkable.push({
        check: dimensionCheck,
        ref: `dimension:${id}`,
        data_needed: `${scope} on use cases`,
      });
      continue;
    }
    for (const { id: value } of values) {
      if (explicit.has(value)) continue;
      const related = model.snapshot[scope]
        .filter((entry) => ownValue(entry.traits, id) === value)
        .map((entry) => `${scope === "personas" ? "persona" : "constellation"}:${entry.id}`);
      const message = anyValue.length
        ? `dimension "${id}" value "${value}" is covered only by participants without that trait`
        : related.length
          ? `no use case runs with "${value}" of dimension "${id}"`
          : `no persona or constellation carries "${value}" of dimension "${id}"`;
      result.findings.push({
        check: dimensionCheck,
        severity: !anyValue.length && related.length ? "gap" : "hint",
        refs: [`dimension:${id}/${value}`],
        related,
        message,
      });
    }
  }
  return result;
}

export const checks: Check[] = [
  { id: personaCheck, level: "plan", absence: true, run: checkPersonas },
  { id: dimensionCheck, level: "plan", absence: true, run: checkDimensions },
];
