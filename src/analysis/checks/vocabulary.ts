import { stateRef } from "../refs.js";
import { tokens } from "../tokens.js";
import type { Check, CheckResult, Model } from "../types.js";

const check = "vocabulary.near_duplicate";
const suffixes = new Set(["data", "list", "item", "entry", "record", "info", "detail"]);

function run({ crud, requirements }: Model): CheckResult {
  const groups = new Map<string, Set<string>>();
  function add(scope: string, name: string, ref: string): void {
    const words = tokens(name);
    while (words.length > 1 && suffixes.has(words.at(-1)!)) words.pop();
    const key = `${scope}:${words.join(" ")}`;
    const group = groups.get(key) ?? new Set<string>();
    group.add(ref);
    groups.set(key, group);
  }
  for (const id of crud.keys()) add("data_object", id, `data_object:${id}`);
  for (const { subject, property, object } of requirements) {
    add(`state:${subject}`, property, stateRef(object ?? subject, property));
  }
  const findings: CheckResult["findings"] = [];
  for (const group of groups.values()) {
    if (group.size < 2) continue;
    const [first, ...others] = [...group].sort();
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
