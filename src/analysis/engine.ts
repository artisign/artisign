import { checks as cost } from "./checks/cost.js";
import { checks as coverage } from "./checks/coverage.js";
import { checks as flow } from "./checks/flow.js";
import { checks as journeyState } from "./checks/journey-state.js";
import { checks as journey } from "./checks/journey.js";
import { checks as lifecycle } from "./checks/lifecycle.js";
import { checks as mapping } from "./checks/mapping.js";
import { checks as state } from "./checks/state.js";
import { checks as vocabulary } from "./checks/vocabulary.js";
import { INVALID_PATHS_LIMIT } from "./constants.js";
import { metrics } from "./metrics.js";
import { buildModel } from "./model.js";
import { compareFindings, compareText, findingId, ownerOf, useCaseRef } from "./refs.js";
import type {
  AnalysisResult,
  Finding,
  Level,
  Model,
  NotCheckable,
  Skipped,
  Snapshot,
} from "./types.js";

const checks = [
  ...coverage,
  ...lifecycle,
  ...state,
  ...vocabulary,
  ...mapping,
  ...flow,
  ...journey,
  ...journeyState,
  ...cost,
];
/** Every check the engine runs, for validating a `checks` filter. */
export const CHECK_IDS: readonly string[] = checks.map((check) => check.id);
const CHECK_LEVELS: ReadonlyMap<string, Level> = new Map(
  checks.map((check) => [check.id, check.level]),
);
const levels: Level[] = ["plan", "screens", "flows", "journeys"];

/** Edges come from flows.json; variants and start screens, which the flow checks need too, from the sidecars (C34.1). */
function flowsUnread({ invalid }: Snapshot): boolean {
  return invalid.some((file) => file === "flows.json" || (file.startsWith("screens/") && file.endsWith(".meta.json")));
}

function skippedLevels({ snapshot, edges }: Model): Skipped[] {
  const skipped: Skipped[] = [];
  if (!snapshot.screens.length) {
    skipped.push(
      { level: "screens", reason: "no_screens" },
      { level: "flows", reason: "no_screens" },
    );
  } else if (!edges.length && !flowsUnread(snapshot)) {
    skipped.push({ level: "flows", reason: "no_flows" });
  }
  if (!snapshot.journeys.length) skipped.push({ level: "journeys", reason: "no_journeys" });
  return skipped;
}

function journeyOwners({ journeyCases, families }: Model): Set<string> {
  const owners = new Set<string>();
  for (const id of journeyCases) owners.add(useCaseRef(id));
  for (const family of families.values()) {
    if ([...family.useCases].some((id) => journeyCases.has(id))) {
      for (const member of family.members) owners.add(`screen:${member.name}`);
    }
  }
  return owners;
}

export function analyzeSnapshot(snapshot: Snapshot): AnalysisResult {
  return analyzeModel(buildModel(snapshot));
}

export function analyzeModel(model: Model): AnalysisResult {
  const { snapshot } = model;
  if (!snapshot.useCases.length) {
    return {
      findings: [],
      not_checkable: [],
      skipped: levels.map((level) => ({ level, reason: "no_use_cases" })),
      metrics: { use_cases: [], families: [], journeys: [] },
    };
  }
  const skipped = skippedLevels(model);
  const owners = journeyOwners(model);
  const onJourney = (ref: string): boolean =>
    ref.startsWith("journey:") || ref.startsWith("stage:") || owners.has(ownerOf(ref));
  const findings = new Map<string, Finding>();
  const not_checkable: NotCheckable[] = [];
  for (const check of checks) {
    if (skipped.some(({ level }) => level === check.level)) continue;
    // Without these files a flow check would conclude from data that is merely unread.
    const needsFlows = check.level === "flows" || check.id === "journey.transition_without_flow";
    const needsAll = check.absence || (needsFlows && flowsUnread(snapshot));
    if (needsAll && snapshot.invalid.length) {
      const paths = snapshot.invalid.slice(0, INVALID_PATHS_LIMIT).join(", ");
      not_checkable.push({
        check: check.id,
        ref: "project",
        data_needed: `readable files: ${paths}`,
      });
      continue;
    }
    const result = check.run(model);
    for (const item of result.not_checkable) not_checkable.push(item);
    for (const finding of result.findings) {
      const id = findingId(finding.check, finding.refs);
      const related = [...new Set(finding.related)].sort();
      const entry: Finding = { ...finding, id, related };
      if (snapshot.journeys.length && (entry.refs.some(onJourney) || related.some(onJourney)))
        entry.on_journey = true;
      findings.set(id, entry);
    }
  }
  not_checkable.sort(
    (a, b) =>
      compareText(a.check, b.check) ||
      compareText(a.ref, b.ref) ||
      compareText(a.data_needed, b.data_needed),
  );
  return {
    findings: [...findings.values()].sort(compareFindings),
    not_checkable,
    skipped,
    metrics: metrics(model),
  };
}

/**
 * The acknowledged ids whose finding is gone for good: it does not occur, and its check ran on every level and reported
 * nothing as `not_checkable`. An id of a check that does not exist is always gone (C35). Sorted.
 */
export function staleIds(result: AnalysisResult, ids: Iterable<string>): string[] {
  const current = new Set(result.findings.map((finding) => finding.id));
  const skipped = new Set(result.skipped.map(({ level }) => level));
  const unchecked = new Set(result.not_checkable.map(({ check }) => check));
  return [...ids]
    .filter((id) => {
      if (current.has(id)) return false;
      const check = id.split("|", 1)[0]!;
      const level = CHECK_LEVELS.get(check);
      return level === undefined || (!skipped.has(level) && !unchecked.has(check));
    })
    .sort(compareText);
}

export function diffFindings(
  before: Finding[],
  after: Finding[],
): { introduced: Finding[]; resolved: Finding[] } {
  const previous = new Set(before.map((finding) => finding.id));
  const current = new Set(after.map((finding) => finding.id));
  return {
    introduced: after.filter((finding) => !previous.has(finding.id)),
    resolved: before.filter((finding) => !current.has(finding.id)),
  };
}
