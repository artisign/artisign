/** The `analyze` tool: validate the input against the mode, filter, page and cap (ADR-019 §10, C13). The findings come from `analysis/`. */
import { analyzeReviewed } from "../analysis/cache.js";
import {
  ANALYZE_MAX_LIMIT,
  buildModel,
  CHECK_IDS,
  FAMILY_CASES_LIMIT,
  FINDINGS_DEFAULT_LIMIT,
  INVALID_FILE_WARNINGS_LIMIT,
  METRICS_LIMIT,
  NOT_CHECKABLE_GROUPS_LIMIT,
  NOT_CHECKABLE_REFS_LIMIT,
  ownerOf,
  RELATED_LIMIT,
  STALE_ACKNOWLEDGEMENTS_LIMIT,
  staleIds,
  compareText,
  type Finding,
  type Metrics,
  type NotCheckable,
  type Snapshot,
} from "../analysis/index.js";
import type { Store } from "../store/index.js";
import { ToolError, type Warning } from "./types.js";
import { poolEntryWarnings } from "./usecases.js";
import type { Acknowledgements } from "../analysis/load.js";
import { validationPlan } from "./validation-plan.js";

type Mode = "findings" | "context" | "impact" | "validation_plan";
type Field = "scope" | "checks" | "include" | "proposal" | "rename" | "cursor" | "limit";

export type AnalyzeInput = {
  mode?: Mode;
  scope?: string;
  checks?: string[];
  include?: ("acknowledged" | "metrics")[];
  proposal?: Record<string, unknown>;
  rename?: { ref: string; to: string };
  cursor?: string;
  limit?: number;
};

const MODE_FIELDS: Record<Mode, readonly Field[]> = {
  findings: ["scope", "checks", "include", "cursor", "limit"],
  context: ["scope"],
  impact: ["proposal", "rename"],
  validation_plan: ["scope", "cursor", "limit"],
};
const FIELDS: readonly Field[] = ["scope", "checks", "include", "proposal", "rename", "cursor", "limit"];
const invalid = (message: string): ToolError => new ToolError("validation_failed", message);

function offsetOf(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!/^\d+$/.test(cursor)) throw invalid(`invalid cursor "${cursor}"`);
  return Number.parseInt(cursor, 10);
}

function checkFilter(prefixes: string[] | undefined): (check: string) => boolean {
  if (prefixes === undefined) return () => true;
  const matches = (check: string, prefix: string): boolean => check === prefix || check.startsWith(`${prefix}.`);
  for (const prefix of prefixes) {
    if (!CHECK_IDS.some((check) => matches(check, prefix))) throw invalid(`checks: "${prefix}" matches no check`);
  }
  return (check) => prefixes.some((prefix) => matches(check, prefix));
}

/** Match refs by owner, comparing screens by family (C11, C19). */
function scopeFilter(scope: string | undefined, snapshot: Snapshot): (ref: string) => boolean {
  if (scope === undefined) return () => true;
  const match = /^(use_case|screen|persona|data_object|journey|stage):([^#/]+)$/.exec(scope);
  if (!match) throw invalid(`scope "${scope}" does not fit mode "findings": use use_case:, screen:, persona:, data_object:, journey: or stage:`);
  const [, kind, id] = match as unknown as [string, string, string];
  const has = (items: { id: string }[]): boolean => items.some((item) => item.id === id);
  const exists =
    kind === "use_case"
      ? has(snapshot.useCases)
      : kind === "screen"
        ? snapshot.screens.some((screen) => screen.name === id)
        : kind === "persona"
          ? has(snapshot.personas)
          : // A data object may be used without being declared.
            kind === "data_object"
            ? has(snapshot.dataObjects) || buildModel(snapshot).crud.has(id)
            : has(kind === "journey" ? snapshot.journeys : snapshot.stages);
  if (!exists) throw new ToolError("not_found", `scope "${scope}" was not found`);
  if (kind !== "screen") return (ref) => ownerOf(ref) === scope;
  const model = buildModel(snapshot);
  const family = model.familyOf.get(id);
  return (ref) => {
    const owner = ownerOf(ref);
    return owner.startsWith("screen:") && model.familyOf.get(owner.slice("screen:".length)) === family;
  };
}

/** `value` under `name`, cut to `limit`; a cut list carries its full length as `<singular>_count`. */
function capped<T>(name: string, singular: string, value: T[], limit: number): Record<string, unknown> {
  return { [name]: value.slice(0, limit), ...(value.length > limit ? { [`${singular}_count`]: value.length } : {}) };
}

function presentFinding({ related, ...rest }: Finding, { entries }: Acknowledgements): Record<string, unknown> {
  const accepted = entries.get(rest.id);
  return {
    ...rest,
    ...capped("related", "related", related, RELATED_LIMIT),
    ...(accepted ? { acknowledged: { reason: accepted.reason, by: accepted.by, at: accepted.at } } : {}),
  };
}

function acknowledgementWarnings({ invalid, unreadable }: Acknowledgements): Warning[] {
  const file = "usecases/acknowledgements.json";
  return [...(unreadable === undefined ? [] : [{ kind: "invalid_file", target: file, message: `${file} is not loaded: ${unreadable}` } satisfies Warning]), ...poolEntryWarnings(invalid)];
}

function groupNotCheckable(items: NotCheckable[]): { check: string; data_needed: string; refs: string[]; count: number }[] {
  const groups = new Map<string, { check: string; data_needed: string; refs: string[]; count: number }>();
  for (const { check, ref, data_needed } of items) {
    const key = JSON.stringify([check, data_needed]);
    let group = groups.get(key);
    if (!group) {
      group = { check, data_needed, refs: [], count: 0 };
      groups.set(key, group);
    }
    group.count++;
    if (group.refs.length < NOT_CHECKABLE_REFS_LIMIT) group.refs.push(ref);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || compareText(a.check, b.check) || compareText(a.data_needed, b.data_needed));
}

function presentMetrics({ use_cases, families, journeys }: Metrics): Record<string, unknown> {
  const cases = [...use_cases].sort(
    (a, b) => (b.weighted_cost?.value ?? 0) - (a.weighted_cost?.value ?? 0) || b.user_steps - a.user_steps || compareText(a.id, b.id),
  );
  const byUse = [...families].sort((a, b) => b.use_cases.length - a.use_cases.length || compareText(a.screen, b.screen));
  const cut = capped("families", "family", byUse, METRICS_LIMIT);
  cut.families = (cut.families as Metrics["families"]).map(({ use_cases: ids, ...family }) => ({
    ...family,
    ...capped("use_cases", "use_case", ids, FAMILY_CASES_LIMIT),
  }));
  return { ...capped("use_cases", "use_case", cases, METRICS_LIMIT), ...cut, ...capped("journeys", "journey", journeys, METRICS_LIMIT) };
}

function invalidFileWarnings(files: string[]): Warning[] {
  return files.map((file) => ({ kind: "invalid_file", target: file, message: `${file} is not loaded` }));
}

async function findings(store: Store, input: AnalyzeInput): Promise<Record<string, unknown>> {
  const offset = offsetOf(input.cursor);
  const limit = Math.min(input.limit ?? FINDINGS_DEFAULT_LIMIT, ANALYZE_MAX_LIMIT);
  const wanted = checkFilter(input.checks);
  const { snapshot, result, unreadable, acknowledgements } = await analyzeReviewed(store);
  const inScope = scopeFilter(input.scope, snapshot);
  const matching = result.findings.filter(({ check, refs, related }) => wanted(check) && (refs.some(inScope) || related.some(inScope)));
  const open = matching.filter((finding) => !acknowledgements.entries.has(finding.id));
  const selected = input.include?.includes("acknowledged") ? matching : open;
  const end = offset + limit;
  const page = {
    total: selected.length,
    findings: selected.slice(offset, end).map((finding) => presentFinding(finding, acknowledgements)),
    ...(end < selected.length ? { next_cursor: String(end) } : {}),
  };
  // Summaries come on the first page only (C13).
  if (input.cursor !== undefined) return page;

  const counts: Record<string, number> = {};
  for (const { check } of open) counts[check] = (counts[check] ?? 0) + 1;
  const groups = groupNotCheckable(result.not_checkable.filter(({ check, ref }) => ref === "project" || (wanted(check) && inScope(ref))));
  const warnings = [...invalidFileWarnings(unreadable), ...acknowledgementWarnings(acknowledgements)];
  const stale = staleIds(result, acknowledgements.entries.keys()).filter((id) => wanted(id.split("|", 1)[0]!));
  return {
    ...page,
    counts,
    ...capped("not_checkable", "not_checkable", groups, NOT_CHECKABLE_GROUPS_LIMIT),
    skipped: result.skipped,
    acknowledged_count: matching.length - open.length,
    ...capped("stale_acknowledgements", "stale_acknowledgement", stale, STALE_ACKNOWLEDGEMENTS_LIMIT),
    ...(input.include?.includes("metrics") ? { metrics: presentMetrics(result.metrics) } : {}),
    ...(warnings.length ? capped("warnings", "warning", warnings, INVALID_FILE_WARNINGS_LIMIT) : {}),
  };
}

export async function analyze(store: Store, input: AnalyzeInput): Promise<Record<string, unknown>> {
  const mode = input.mode ?? "findings";
  const unfit = FIELDS.find((field) => input[field] !== undefined && !MODE_FIELDS[mode].includes(field));
  if (unfit) throw invalid(`${unfit} does not apply to mode "${mode}"`);
  if (mode === "validation_plan") return validationPlan(store, input.scope, offsetOf(input.cursor), input.limit);
  if (mode !== "findings") throw invalid(`mode "${mode}" is not available yet`);
  return findings(store, input);
}
