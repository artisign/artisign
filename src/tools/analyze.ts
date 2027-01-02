/** The `analyze` tool: validate the input against the mode, filter, page and cap (ADR-019 §10, C13). The findings come from `analysis/`. */
import { analyzeReviewed } from "../analysis/cache.js";
import {
  ANALYZE_MAX_LIMIT,
  buildModel,
  CHECK_IDS,
  CONTEXT_DATA_OBJECTS_LIMIT,
  CONTEXT_ENTRY_LIMIT,
  CONTEXT_FINDINGS_LIMIT,
  CONTEXT_FLOWS_LIMIT,
  CONTEXT_MISSING_EDGES_LIMIT,
  CONTEXT_RELATED_LIMIT,
  CONTEXT_SCREENS_LIMIT,
  CONTEXT_USE_CASES_LIMIT,
  CONTEXT_VARIANTS_LIMIT,
  contextOf,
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
  applyChanges,
  applyRename,
  IMPACT_AFFECTED_LIMIT,
  IMPACT_DEPENDENCIES_LIMIT,
  impactOf,
  stateSpellings,
  WRITE_FINDINGS_LIMIT,
  type Analysis,
  type ImpactChange,
  type Finding,
  type Metrics,
  type NotCheckable,
  type Snapshot,
} from "../analysis/index.js";
import type { Store } from "../store/index.js";
import { isValidId } from "../usecases/schema.js";
import { assertValidEntityName } from "./name-validation.js";
import { ToolError, type Warning } from "./types.js";
import { poolEntryWarnings, previewUseCases, SET_KEYS, type SetUseCasesInput, type ReportedWarnings } from "./usecases.js";
import type { Acknowledgements } from "../analysis/load.js";
import { invalidFileWarnings, validationPlan } from "./validation-plan.js";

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
  impact: ["proposal", "rename", "cursor"],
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
  if (!prefixes?.length) return () => true;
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

/** One page of an `affected` list from `offset` on; the count is there whenever the page does not hold all entries (C46.1). */
function pageOf(name: string, singular: string, value: string[], offset: number): Record<string, unknown> {
  const page = value.slice(offset, offset + IMPACT_AFFECTED_LIMIT);
  return { [name]: page, ...(page.length < value.length ? { [`${singular}_count`]: value.length } : {}) };
}

function presentFinding({ related, ...rest }: Finding, { entries }: Acknowledgements, relatedLimit = RELATED_LIMIT): Record<string, unknown> {
  const accepted = entries.get(rest.id);
  return {
    ...rest,
    ...capped("related", "related", related, relatedLimit),
    ...(accepted ? { acknowledged: { reason: accepted.reason, by: accepted.by, at: accepted.at } } : {}),
  };
}

function acknowledgementWarnings({ invalid, unreadable }: Acknowledgements): Warning[] {
  const file = "usecases/acknowledgements.json";
  return [...(unreadable === undefined ? [] : [{ kind: "invalid_file", target: file, message: `${file} is not loaded: ${unreadable}` } satisfies Warning]), ...poolEntryWarnings(invalid)];
}

/** The warnings about files that are not loaded, the same in every mode that reads the plan (ADR-019 C36). */
function planWarnings(unreadable: string[], acknowledgements: Acknowledgements): Warning[] {
  return [...invalidFileWarnings(unreadable), ...acknowledgementWarnings(acknowledgements)];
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
  const warnings = planWarnings(unreadable, acknowledgements);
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

/** What set_use_cases gets from its input schema: the proposal is advertised as an open object, so the shape is checked here. */
function parseProposal(proposal: Record<string, unknown>): SetUseCasesInput {
  for (const key of ["acknowledgements", "validations"]) {
    if (proposal[key] !== undefined) throw invalid(`proposal.${key} does not apply to mode "impact"`);
  }
  for (const key of SET_KEYS) {
    const items = proposal[key];
    if (items !== undefined && !(Array.isArray(items) && items.every((item) => typeof item === "object" && item !== null && !Array.isArray(item)))) {
      throw invalid(`proposal.${key}: expected an array of objects`);
    }
  }
  return proposal as SetUseCasesInput;
}

/** Refuses a rename whose source does not exist or whose new name is taken or not a bare name. */
function checkRename({ ref, to }: { ref: string; to: string }, snapshot: Snapshot): void {
  const [, kind, name] = /^(data_object|screen|state):(.+)$/.exec(ref) ?? [];
  if (kind === undefined || name === undefined) throw invalid(`rename.ref "${ref}" must be data_object:, state: or screen:`);
  const missing = (): ToolError => new ToolError("not_found", `"${ref}" was not found`);
  const taken = (): ToolError => invalid(`rename.to "${to}" already exists`);
  const malformed = (): ToolError => invalid(`rename.to "${to}" is not a ${kind === "state" ? "property" : kind === "screen" ? "screen" : "data object"} name`);
  if (kind === "state") {
    const sources = stateSpellings(snapshot, ref);
    if (!sources.size) throw missing();
    if (!to.trim() || /^(data_object|screen|state):/.test(to)) throw malformed();
    for (const [prefix, spellings] of sources) {
      // A new spelling of the same property is allowed, the authored name or another property is taken.
      const targets = stateSpellings(snapshot, `state:${prefix}.${to}`).get(prefix) ?? new Set<string>();
      if (ref === `state:${prefix}.${to}` || [...targets].some((property) => !spellings.has(property))) throw taken();
    }
    return;
  }
  const objects = kind === "data_object" ? buildModel(snapshot).crud : undefined;
  const exists = (id: string): boolean => (objects ? objects.has(id) : snapshot.screens.some((screen) => screen.name === id));
  if (!exists(name)) throw missing();
  if (objects) {
    if (!isValidId(to)) throw malformed();
  } else {
    if (!to) throw malformed();
    assertValidEntityName("screen", to);
  }
  if (exists(to)) throw taken();
}

/** Plan files first, then those of the proposal; the count is the full one, though the proposal's list arrives cut (C40.2). */
function impactWarnings(files: Warning[], { warnings, warning_count = warnings.length }: ReportedWarnings): Record<string, unknown> {
  const total = files.length + warning_count;
  return {
    warnings: [...files, ...warnings].slice(0, INVALID_FILE_WARNINGS_LIMIT),
    ...(total > INVALID_FILE_WARNINGS_LIMIT ? { warning_count: total } : {}),
  };
}

function compareImpact(
  { snapshot, result, unreadable, acknowledgements }: Analysis & { acknowledgements: Acknowledgements },
  after: Snapshot,
  change: ImpactChange,
  proposed: ReportedWarnings,
  cursor: string | undefined,
): Record<string, unknown> {
  const offset = offsetOf(cursor);
  const { affected, findings, upstream, downstream } = impactOf(snapshot, after, change, {
    previous: result.findings,
    acknowledged: new Set(acknowledgements.entries.keys()),
  });
  const page = {
    affected: {
      ...pageOf("use_cases", "use_case", affected.use_cases, offset),
      ...pageOf("screens", "screen", affected.screens, offset),
      ...pageOf("data_objects", "data_object", affected.data_objects, offset),
      ...pageOf("journeys", "journey", affected.journeys, offset),
    },
    ...(Object.values(affected).some((list) => list.length > offset + IMPACT_AFFECTED_LIMIT) ? { next_cursor: String(offset + IMPACT_AFFECTED_LIMIT) } : {}),
  };
  const warned = impactWarnings(planWarnings(unreadable, acknowledgements), proposed);
  // Findings and dependencies come with the first answer only (C46.3).
  if (cursor !== undefined) return { ...page, ...warned };
  return {
    ...page,
    findings: {
      ...capped("introduced", "introduced", findings.introduced.map(({ related: _related, ...finding }) => finding), WRITE_FINDINGS_LIMIT),
      ...capped("resolved", "resolved", findings.resolved, WRITE_FINDINGS_LIMIT),
      open: findings.open,
    },
    ...capped("upstream", "upstream", upstream, IMPACT_DEPENDENCIES_LIMIT),
    ...capped("downstream", "downstream", downstream, IMPACT_DEPENDENCIES_LIMIT),
    ...warned,
  };
}

/** A dry run (ADR-019 §10): nothing is written or committed. */
async function impact(store: Store, { proposal, rename, cursor }: AnalyzeInput): Promise<Record<string, unknown>> {
  if ((proposal === undefined) === (rename === undefined)) throw invalid('mode "impact" takes exactly one of proposal and rename');
  offsetOf(cursor);
  if (rename) {
    const analysis = await analyzeReviewed(store);
    checkRename(rename, analysis.snapshot);
    return compareImpact(analysis, applyRename(analysis.snapshot, rename), { rename }, { warnings: [] }, cursor);
  }
  const input = parseProposal(proposal!);
  return previewUseCases(store, input, async (changes, warnings) => {
    const analysis = await analyzeReviewed(store);
    return compareImpact(analysis, applyChanges(analysis.snapshot, changes), { proposal: input }, warnings, cursor);
  });
}

/** Cuts the list `name` and every array inside its entries (C13). */
function cutList(name: string, entries: unknown, limit: number): Record<string, unknown> {
  const rows = (entries as object[]).map((row) =>
    Object.fromEntries(
      Object.entries(row).flatMap(([key, value]) =>
        Array.isArray(value) ? Object.entries(capped(key, key.replace(/s$/, ""), value, CONTEXT_ENTRY_LIMIT)) : [[key, value]],
      ),
    ),
  );
  return capped(name, name.replace(/s$/, ""), rows, limit);
}

/** Every list of `source` named in `limits`, cut; the other entries as they are. */
function cutLists(source: Record<string, unknown>, limits: Record<string, number>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(source).flatMap(([name, value]) => (name in limits ? Object.entries(cutList(name, value, limits[name]!)) : [[name, value]])),
  );
}

async function context(store: Store, { scope }: AnalyzeInput): Promise<Record<string, unknown>> {
  if (scope === undefined) throw invalid(`mode "context" needs a scope`);
  if (!/^(use_case|screen):[^#/]+$/.test(scope)) throw invalid(`scope "${scope}" does not fit mode "context": use use_case: or screen:`);
  const { snapshot, result, unreadable, acknowledgements } = await analyzeReviewed(store);
  const inScope = scopeFilter(scope, snapshot);
  const open = result.findings.filter(({ id, refs, related }) => !acknowledgements.entries.has(id) && (refs.some(inScope) || related.some(inScope)));
  const { findings, related, flows, ...rest } = contextOf(snapshot, { ...result, findings: open }, scope);
  const warnings = planWarnings(unreadable, acknowledgements);
  const lists = ["shares_screens", "shares_objects", "upstream", "downstream"];
  return {
    ...cutLists(rest, {
      screens: CONTEXT_SCREENS_LIMIT,
      data_objects: CONTEXT_DATA_OBJECTS_LIMIT,
      use_cases: CONTEXT_USE_CASES_LIMIT,
      variants: CONTEXT_VARIANTS_LIMIT,
      missing_edges: CONTEXT_MISSING_EDGES_LIMIT,
    }),
    ...(related ? { related: cutLists(related as Record<string, unknown>, Object.fromEntries(lists.map((name) => [name, CONTEXT_RELATED_LIMIT]))) } : {}),
    ...(flows ? { flows: cutLists(flows as Record<string, unknown>, { in: CONTEXT_FLOWS_LIMIT, out: CONTEXT_FLOWS_LIMIT }) } : {}),
    ...capped("findings", "finding", (findings as Finding[]).map((finding) => presentFinding(finding, { entries: new Map(), invalid: [] }, CONTEXT_ENTRY_LIMIT)), CONTEXT_FINDINGS_LIMIT),
    ...(warnings.length ? capped("warnings", "warning", warnings, INVALID_FILE_WARNINGS_LIMIT) : {}),
  };
}

export async function analyze(store: Store, input: AnalyzeInput): Promise<Record<string, unknown>> {
  const mode = input.mode ?? "findings";
  const unfit = FIELDS.find((field) => input[field] !== undefined && !MODE_FIELDS[mode].includes(field));
  if (unfit) throw invalid(`${unfit} does not apply to mode "${mode}"`);
  if (mode === "context") return context(store, input);
  if (mode === "impact") return impact(store, input);
  if (mode === "validation_plan") return validationPlan(store, input.scope, offsetOf(input.cursor), input.limit);
  return findings(store, input);
}
