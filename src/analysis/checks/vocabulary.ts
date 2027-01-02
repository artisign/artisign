import { groupBy } from "../model.js";
import { stateRef } from "../refs.js";
import { normalizedNames } from "../tokens.js";
import type { Check, CheckResult, Model } from "../types.js";

const check = "vocabulary.near_duplicate";
const suffixes = new Set(["data", "list", "item", "entry", "record", "info", "detail"]);

function run({ crud, requirements }: Model): CheckResult {
  const groups: string[][] = [];
  function compare(names: Iterable<string>, ref: (name: string) => string): void {
    const matches = groupBy(normalizedNames(names, suffixes), ([, words]) => {
      while (words.length > 1 && suffixes.has(words.at(-1)!)) words.pop();
      return words.join(" ");
    });
    for (const group of matches.values()) {
      if (group.length > 1) groups.push(group.map(([name]) => ref(name)));
    }
  }
  compare(crud.keys(), (id) => `data_object:${id}`);
  for (const [prefix, needs] of groupBy(requirements, (r) => r.object ?? r.subject)) {
    compare(
      needs.map((r) => r.property),
      (property) => stateRef(prefix, property),
    );
  }
  const findings: CheckResult["findings"] = [];
  for (const group of groups) {
    const [first, ...others] = group.sort();
    for (const other of others) {
      findings.push({
        check,
        severity: "hint",
        refs: [first!, other],
        related: [],
        message: `"${first}" and "${other}" look like the same name`,
      });
    }
  }
  return { findings, not_checkable: [] };
}

export const checks: Check[] = [{ id: check, level: "plan", absence: false, run }];
