// Use cases: the tool layer over `usecases/` — one
// implementation for MCP and /api/tools. Reads never create anything; writes
// validate the whole call before touching a file; reference problems are
// warnings, only a malformed shape blocks.

import type { ZodError } from "zod";
import type { PoolEntryIssue, Store, UseCaseFileIssue } from "../store/index.js";
import { compareText, type SnapshotChanges } from "../analysis/index.js";
import { acknowledgementSchema, type Acknowledgement } from "../usecases/journey-schema.js";
import { finishFindings, startFindings } from "./write-findings.js";
import {
  ScreenLookup,
  SORT_KEYS,
  ambiguousIds,
  buildGeneratedConstellation,
  buildGeneratedPersona,
  buildPools,
  compareUseCases,
  describeIssues,
  expandCombinations,
  pairSpace,
  facetCounts,
  InvalidFileError,
  isValidId,
  ownValue,
  matchesFilter,
  objectIdsOf,
  actorMapPersonas,
  constellationMembers,
  constellationsOf,
  personasOf,
  stateSubjectsOf,
  resolveParticipant,
  personaSchema,
  constellationSchema,
  dataObjectSchema,
  dimensionSchema,
  entitySchema,
  relationshipTypeSchema,
  resolveUseCase,
  suggestVariantGaps,
  summarize,
  useCaseSchema,
  validateDataObject,
  validateConstellation,
  validateEntity,
  validatePersona,
  validateRelationshipType,
  validateUseCase,
  applyPatch,
  brokenReferences,
  checkJourney,
  checkStage,
  parseJourneys,
  parseStages,
  type CallEntry,
  type Journey,
  type Stage,
  type DataObject,
  type World,
  type WorldLookup,
  type Constellation,
  type StepOp,
  type UseCaseStep,
  type Dimension,
  type Persona,
  type SortKey,
  type Strategy,
  type UseCase,
  type UseCaseFilter,
  type ValidationPools,
} from "../usecases/index.js";
import { itemsRemovedWarnings } from "../usecases/items-removed.js";
import { mappingRemovedWarnings } from "../usecases/mapping-removed.js";
import { isGeneratedId } from "../model/node-id.js";
import type { CommitResult } from "../store/index.js";
import { createSerializer } from "./serialize.js";
import { prepareValidations } from "./validations.js";
import { ToolError, commitFields, type ToolHandlerContext, type Warning } from "./types.js";

const WARNING_CAP = 50;
const ERROR_LIMIT = 10;
/** Most personas a generate_personas dry run lists; would_create keeps the full count. */
const DRY_RUN_PERSONA_CAP = 50;

/**
 * De-duplicated and capped: a bulk write over thousands of cases must not answer with thousands of lines.
 * The same warning is one of the same kind, target and message. An "unknown_*" warning names the missing id in its
 * message and reads the same wherever it is used, so it counts once per message and owner (the first location is kept).
 * The owner is the target up to its first "/": steps of one case or variant collapse, while different variants
 * (`use_case:x#v1` / `#v2`) and pool entries (`persona:a` / `persona:b`) stay separate, as the preview marks
 * orphaned conditions per variant. The other kinds describe a place and keep one line per target.
 */
export type ReportedWarnings = { warnings: Warning[]; warning_count?: number };

function reportWarnings(warnings: Warning[]): ReportedWarnings {
  const seen = new Set<string>();
  const unique = warnings.filter((w) => {
    const key = w.kind.startsWith("unknown_") ? `${w.kind}|${w.message}|${(w.target ?? "").split("/")[0]}` : `${w.kind}|${w.target ?? ""}|${w.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.length > WARNING_CAP ? { warnings: unique.slice(0, WARNING_CAP), warning_count: unique.length } : { warnings: unique };
}

const EMPTY_WORLD: World = { entities: [], relationship_types: [], constellations: [] };

/**
 * The read path of the pools: invalid entries are skipped and returned in `issues` (the writers read strictly, so a bad entry is never dropped by a write).
 * `validating`: the world and the data-model flag are read only for the paths that validate a case; a listing must not depend on `world.json`.
 */
async function loadPools(store: Store, validating: boolean): Promise<{ pools: ValidationPools; dimensions: Dimension[]; personas: Persona[]; objects: DataObject[]; issues: PoolEntryIssue[] }> {
  const [{ pool, invalid: poolIssues }, { objects, invalid: objectIssues }, world, dataModel] = await Promise.all([
    store.readPersonaPoolLenient(),
    store.readDataObjectsLenient(),
    validating ? store.readWorldLenient() : undefined,
    validating ? store.dataModelExists() : undefined,
  ]);
  return {
    pools: buildPools(pool.dimensions, pool.personas, objects, world?.world ?? EMPTY_WORLD, dataModel ?? false),
    dimensions: pool.dimensions,
    personas: pool.personas,
    objects,
    issues: [...poolIssues, ...objectIssues, ...(world?.invalid ?? [])],
  };
}

const POOL_ENTRY_KINDS: Record<PoolEntryIssue["list"], string> = { acknowledgements: "acknowledgement", dimensions: "dimension", personas: "persona", entities: "entity", relationship_types: "relationship_type", constellations: "constellation", objects: "data_object", stages: "stage" };

/** One `invalid_file` warning per skipped pool entry: `target` is `<kind>:<id>` (`<kind>:#<index>` for an entry without an id), the message names the file and where the entry sits. */
export function poolEntryWarnings(issues: PoolEntryIssue[]): Warning[] {
  return issues.map((issue): Warning => {
    const kind = POOL_ENTRY_KINDS[issue.list];
    return {
      kind: "invalid_file",
      target: `${kind}:${issue.id ?? `#${issue.index}`}`,
      message: `${issue.file} ${issue.list}[${issue.index}]${issue.id !== undefined ? ` (${issue.id})` : ""} is not loaded: ${issue.error}`,
    };
  });
}

/**
 * One write at a time per store: set_use_cases, generate_personas and the
 * use-case delete kinds all read, change and rewrite the same pool files, so
 * two parallel calls would lose one of the updates (see `createSerializer`).
 */
const serialized = createSerializer();

/** A use-case file that no longer validates is a state problem, not an I/O failure — and the one case where usecases/ may be repaired by hand. */
function invalidFileAsToolError(err: unknown): never {
  if (!(err instanceof InvalidFileError)) throw err;
  const journeyId = /^usecases\/journeys\/(.+)\.json$/.exec(err.file)?.[1];
  if (journeyId !== undefined && isValidId(journeyId)) {
    throw new ToolError("invalid_state", `${err.message} — repair the file by hand (the one case where usecases/ may be edited directly) or remove the journey with delete_entity {kind: "journey", name: "${journeyId}"} and write it again with set_use_cases`);
  }
  const caseId = /^usecases\/cases\/(.+)\.json$/.exec(err.file)?.[1];
  const remedy =
    caseId !== undefined && isValidId(caseId)
      ? `repair the file by hand (the one case where usecases/ may be edited directly) or remove the use case with delete_entity {kind: "use_case", name: "${caseId}"} and write it again with set_use_cases (the full case)`
      : "repair or remove the file by hand (the one case where usecases/ may be edited directly)";
  throw new ToolError("invalid_state", `${err.message} — ${remedy}`);
}

/** Several invalid stored cases in one call: one error naming the first ERROR_LIMIT files and counting the rest, with the remedy of the single-file message once. */
function invalidCasesAsToolError(errors: InvalidFileError[]): never {
  if (errors.length === 1) return invalidFileAsToolError(errors[0]);
  const more = errors.length > ERROR_LIMIT ? ` (+${errors.length - ERROR_LIMIT} more)` : "";
  const named = errors.slice(0, ERROR_LIMIT).map((err) => err.message).join(" | ") + more;
  throw new ToolError(
    "invalid_state",
    `${errors.length} stored use cases are invalid, nothing written — ${named} — repair each file by hand (the one case where usecases/ may be edited directly) or remove the use case with delete_entity {kind: "use_case", name: "<id>"} and write it again with set_use_cases (the full case)`,
  );
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    return invalidFileAsToolError(err);
  }
}

/**
 * The commit of a use-case write. An agent's write follows the usual rules
 * (`autoCommit`, the whole project). A write that came through the preview
 * (`ctx.source === "human"`, set by the server route, never by the client)
 * commits only the files this very call wrote or deleted and says so in the
 * message, so a `(preview)` commit holds exactly what that call changed.
 */
function commitUseCaseWrite(store: Store, ctx: ToolHandlerContext | undefined, tool: string, summary: string, files: string[]): Promise<CommitResult> {
  if (ctx?.source === "human") return store.commitPaths(`${tool} (preview): ${summary}`, files);
  return store.commit(`${tool}: ${summary}`);
}

const POOL_FILE = "usecases/personas.json";
const WORLD_FILE = "usecases/world.json";
const OBJECTS_FILE = "usecases/data-objects.json";
const STAGES_FILE = "usecases/stages.json";
const ACKNOWLEDGEMENTS_FILE = "usecases/acknowledgements.json";
const caseFile = (id: string): string => `usecases/cases/${id}.json`;
const journeyFile = (id: string): string => `usecases/journeys/${id}.json`;
const validationFile = (id: string): string => `usecases/validations/${id}.json`;

function isEnoent(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === "ENOENT";
}

async function loadUseCase(store: Store, id: string): Promise<UseCase> {
  if (!isValidId(id)) throw new ToolError("not_found", `use case "${id}" was not found`);
  try {
    return await store.readUseCase(id);
  } catch (err) {
    if (isEnoent(err)) throw new ToolError("not_found", `use case "${id}" was not found`);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// list_use_cases
// ---------------------------------------------------------------------------

export type ListUseCasesInput = UseCaseFilter & {
  sort?: SortKey;
  cursor?: string;
  limit?: number;
  include?: ("personas" | "dimensions" | "data_objects" | "journeys")[];
};

function invalidCaseWarnings(invalid: UseCaseFileIssue[]): Warning[] {
  return invalid.map((file): Warning => ({ kind: "invalid_file", target: `use_case:${file.id}`, message: `usecases/cases/${file.id}.json is not loaded: ${file.error}` }));
}

type StageRead = Awaited<ReturnType<Store["readStagesLenient"]>>;

function stageFileWarnings({ invalid, unreadable }: StageRead): Warning[] {
  return [
    ...(unreadable !== undefined ? [{ kind: "invalid_file", target: "stages", message: `${STAGES_FILE} is not loaded: ${unreadable}` } satisfies Warning] : []),
    ...poolEntryWarnings(invalid),
  ];
}

const journeyFileWarnings = (invalid: UseCaseFileIssue[]): Warning[] =>
  invalid.map((file): Warning => ({ kind: "invalid_file", target: `journey:${file.id}`, message: `${journeyFile(file.id)} is not loaded: ${file.error}` }));

/** Stages and journeys as reads see them: what does not load is left out and reported. */
async function loadJourneys(store: Store) {
  const [stages, journeys] = await Promise.all([store.readStagesLenient(), store.readJourneys()]);
  return {
    stages: stages.stages,
    journeys: journeys.journeys,
    read: { stages, journeys },
    warnings: { stages: stageFileWarnings(stages), journeys: journeyFileWarnings(journeys.invalid) },
  };
}

/** `dangling_reference` warnings for the stored stages and journeys. What cannot be read is unknown, not missing. */
function storedReferenceWarnings(data: Awaited<ReturnType<typeof loadJourneys>>, cases: { useCases: UseCase[]; invalid: UseCaseFileIssue[] }, personas: Persona[], issues: PoolEntryIssue[]): Warning[] {
  const { stages, journeys } = data.read;
  const unknownStages = new Set(stages.invalid.flatMap((i) => (i.id !== undefined ? [i.id] : [])));
  const stageMap = new Map(data.stages.map((s) => [s.id, s]));
  const useCases = new Map<string, UseCase | null>(cases.useCases.map((u) => [u.id, u]));
  for (const file of cases.invalid) useCases.set(file.id, null);
  const journeyMap = new Map<string, Journey | null>(data.journeys.map((j) => [j.id, j]));
  for (const file of journeys.invalid) journeyMap.set(file.id, null);
  const refs = {
    useCases,
    personas: new Set([...personas.map((p) => p.id), ...issues.flatMap((i) => (i.list === "personas" && i.id !== undefined ? [i.id] : []))]),
    stages: { get: (id: string) => stageMap.get(id) ?? (stages.unreadable !== undefined || unknownStages.has(id) ? null : undefined) },
    journeys: journeyMap,
  };
  return brokenReferences(data.stages, data.journeys, refs).map((w): Warning => ({ kind: "dangling_reference", ...w }));
}

/** The messages of the "unknown …" warnings, each with the id they quote and the pool lists that id would have lived in. */
const UNKNOWN_REFERENCES: { pattern: RegExp; lists: PoolEntryIssue["list"][] }[] = [
  { pattern: /^persona "([^"]+)" does not exist$/, lists: ["personas"] },
  { pattern: /^data object "([^"]+)" does not exist$/, lists: ["objects"] },
  { pattern: /^constellation "([^"]+)" does not exist$/, lists: ["constellations"] },
  { pattern: /^"([^"]+)" in relationship ".*" is neither a persona nor an entity$/, lists: ["personas", "entities"] },
  { pattern: /^state subject "([^"]+)" is neither a persona, an entity nor "system"$/, lists: ["personas", "entities"] },
  { pattern: /^relationship ".*" names undeclared type "([^"]+)"$/, lists: ["relationship_types"] },
  { pattern: /^entity ".*" is an instance of unknown data object "([^"]+)"$/, lists: ["objects"] },
  { pattern: /^field of relationship type ".*" names unknown data object "([^"]+)"$/, lists: ["objects"] },
  { pattern: /^trait "([^"]+)" is not a defined dimension$/, lists: ["dimensions"] },
  { pattern: /^"when" names unknown dimension "([^"]+)"$/, lists: ["dimensions"] },
  { pattern: /^same_traits names "([^"]+)", which is not a defined dimension$/, lists: ["dimensions"] },
];

/** A reference to an id whose entry was skipped is not "missing": say the entry is unreadable, so nobody re-creates it blindly. Exact id and list, never a substring of the message. */
function markSkipped(warnings: Warning[], issues: PoolEntryIssue[]): Warning[] {
  if (!issues.some((issue) => issue.id !== undefined)) return warnings;
  return warnings.map((warning) => {
    if (!warning.kind.startsWith("unknown_")) return warning;
    for (const { pattern, lists } of UNKNOWN_REFERENCES) {
      const id = pattern.exec(warning.message)?.[1];
      if (id === undefined) continue;
      const hit = issues.find((issue) => issue.id === id && lists.includes(issue.list));
      return hit ? { ...warning, message: `${warning.message} (its entry in ${hit.file} is invalid and not loaded)` } : warning;
    }
    return warning;
  });
}

/** A pool read twice in one call (the entity filter and the pools) reports each entry once. */
function uniqueIssues(issues: PoolEntryIssue[]): PoolEntryIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.file}|${issue.list}|${issue.index}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function listUseCasesInner(store: Store, input: ListUseCasesInput): Promise<Record<string, unknown>> {
  const limit = input.limit ?? 50;
  let offset = 0;
  if (input.cursor !== undefined) {
    offset = /^\d+$/.test(input.cursor) ? Number.parseInt(input.cursor, 10) : -1;
    if (offset < 0) throw new ToolError("validation_failed", `invalid cursor "${input.cursor}"`);
  }
  const sort = input.sort ?? "group";
  if (!SORT_KEYS.includes(sort)) throw new ToolError("validation_failed", `sort must be one of ${SORT_KEYS.join(", ")}`);

  const { useCases, invalid } = await store.readUseCases();
  const poolIssues: PoolEntryIssue[] = [];
  // The world is read only for the `entity` filter, so a project without one pays nothing.
  let world: WorldLookup | undefined;
  if ((input.entity ?? "").trim() !== "") {
    const [{ world: stored, invalid: worldIssues }, { pool, invalid: personaIssues }] = await Promise.all([store.readWorldLenient(), store.readPersonaPoolLenient()]);
    poolIssues.push(...worldIssues, ...personaIssues);
    world = { constellations: stored.constellations, isEntity: (id) => resolveParticipant(id, pool.personas, stored.entities) === "entity" };
  }
  const matches = useCases.filter((useCase) => matchesFilter(useCase, input, world));
  matches.sort(compareUseCases(sort));

  const response: Record<string, unknown> = {
    total: matches.length,
    use_cases: matches.slice(offset, offset + limit).map(summarize),
  };
  if (offset + limit < matches.length) response.next_cursor = String(offset + limit);

  let personaList: Persona[] = [];
  const wantsPools = (input.include ?? []).length > 0;
  if (input.cursor === undefined || wantsPools) {
    const { dimensions, personas, objects, issues } = await loadPools(store, false);
    personaList = personas;
    poolIssues.push(...issues);
    if (input.cursor === undefined) {
      response.counts = { use_cases: useCases.length, personas: personas.length, dimensions: dimensions.length, data_objects: objects.length };
      const { facets, truncated } = facetCounts(matches, new Set(personas.map((p) => p.id)));
      response.facets = facets;
      if (truncated.length > 0) response.facets_truncated = truncated;
    }
    if (input.include?.includes("personas")) response.personas = personas;
    if (input.include?.includes("dimensions")) response.dimensions = dimensions;
    if (input.include?.includes("data_objects")) response.data_objects = objects;
  }
  const journeyWarnings: Warning[] = [];
  const wantsJourneys = input.include?.includes("journeys") ?? false;
  if (input.cursor === undefined || wantsJourneys) {
    const data = await loadJourneys(store);
    const { stages, journeys, warnings } = data;
    journeyWarnings.push(...warnings.stages.slice(0, 10), ...warnings.journeys.slice(0, 10));
    if (wantsJourneys) journeyWarnings.push(...storedReferenceWarnings(data, { useCases, invalid }, personaList, poolIssues).slice(0, 10));
    if (input.cursor === undefined) {
      const counts = response.counts as Record<string, number>;
      if (stages.length > 0) counts.stages = stages.length;
      if (journeys.length > 0) counts.journeys = journeys.length;
    }
    if (wantsJourneys) Object.assign(response, { stages, journeys });
  }

  // Capped and counted per kind, so skipped pool entries never hide an unreadable case file (and the reverse): 10 of each, the real totals beside them.
  const entries = poolEntryWarnings(uniqueIssues(poolIssues));
  const files = invalidCaseWarnings(invalid);
  if (entries.length + files.length + journeyWarnings.length > 0) response.warnings = [...entries.slice(0, 10), ...files.slice(0, 10), ...journeyWarnings];
  if (files.length > 10) {
    response.invalid_file_count = files.length;
    response.invalid_file_omitted_count = files.length - 10;
  }
  if (entries.length > 10) {
    response.invalid_pool_entry_count = entries.length;
    response.invalid_pool_entry_omitted_count = entries.length - 10;
  }
  return response;
}

// ---------------------------------------------------------------------------
// get_use_case
// ---------------------------------------------------------------------------

export type GetUseCaseInput = { id: string; variant?: string };

type Mapping = { step: string; scope: "screen" | "element"; node?: { id: string; tag: string; text: string }; stale?: true; unstable?: true; variants?: string[]; branch?: string };
type MappedScreen = { screen: string; exists: boolean; title?: string; mappings: Mapping[] };

async function getUseCaseInner(store: Store, input: GetUseCaseInput): Promise<Record<string, unknown>> {
  const useCase = await loadUseCase(store, input.id);
  const variant = input.variant === undefined ? undefined : useCase.variants?.find((v) => v.id === input.variant);
  if (input.variant !== undefined && !variant) {
    throw new ToolError("not_found", `use case "${input.id}" has no variant "${input.variant}"`);
  }

  const resolved = resolveUseCase(useCase, variant);
  const effective = resolved.use_case;
  const { pools, dimensions, personas, objects, issues } = await loadPools(store, true);
  const world = pools.world; // read once with the pools

  // The world the bundle names (ADR-011): with a variant the effective case's constellations, otherwise the case's and every variant's.
  const constellationIds = variant ? new Set(effective.constellations) : constellationsOf(useCase);
  const bundleConstellations = world.constellations.filter((c) => constellationIds.has(c.id));
  const memberIds = new Set(bundleConstellations.flatMap((c) => [...constellationMembers(c)]));
  // With a variant, what it removed still names subjects: they stay resolvable in the same response.
  const removedSubjects = [...resolved.removed_state.map((e) => e.subject), ...resolved.removed_branches.flatMap((b) => b.when.map((c) => c.subject))];
  const subjectIds = new Set([...stateSubjectsOf(variant ? effective : useCase), ...removedSubjects]);
  const entityIds = new Set([...memberIds, ...subjectIds].filter((id) => resolveParticipant(id, personas, world.entities) === "entity"));
  const bundleEntities = world.entities.filter((e) => entityIds.has(e.id));
  const bundleRelationshipTypes = world.relationship_types.filter((t) => bundleConstellations.some((c) => c.relationships.some((r) => r.type === t.id)));

  // What a coding agent needs to implement this view of the case: with a variant selected only what that
  // variant touches, otherwise everything the case and its variants name (so the whole picture is one call).
  const personaIds = personasOf(variant ? effective : useCase);
  const objectIds = objectIdsOf(variant ? effective : useCase);
  // The selected variant's map names personas the effective flow may no longer show (a key nothing uses any more).
  if (variant) for (const id of actorMapPersonas(variant)) personaIds.add(id);
  personaIds.delete("system");
  for (const id of [...memberIds, ...subjectIds]) if (resolveParticipant(id, personas, world.entities) === "persona") personaIds.add(id);
  for (const entity of bundleEntities) if (entity.object !== undefined) objectIds.add(entity.object);
  for (const type of bundleRelationshipTypes) if (type.field !== undefined) objectIds.add(type.field.object);
  // Objects reached through `ref` fields travel along, also from the world's objects.
  for (const id of objectIds) {
    for (const field of pools.objects.get(id)?.fields ?? []) if (field.type === "ref" && field.ref !== undefined) objectIds.add(field.ref);
  }
  const bundlePersonas = personas.filter((p) => personaIds.has(p.id));
  const dimensionIds = new Set<string>(bundlePersonas.flatMap((p) => Object.keys(p.traits)));
  for (const type of bundleRelationshipTypes) type.same_traits?.forEach((id) => dimensionIds.add(id));
  for (const item of [...bundleEntities, ...bundleConstellations]) Object.keys(item.traits).forEach((id) => dimensionIds.add(id));
  for (const v of variant ? [variant] : (useCase.variants ?? [])) Object.keys(v.when).forEach((id) => dimensionIds.add(id));

  const lookup = new ScreenLookup(store);
  const screens = new Map<string, MappedScreen>();
  // The effective flow, plus (without a selected variant) the steps only variants map, tagged with the variants using them.
  type Source = { step: UseCaseStep; variants?: string[]; branch?: string };
  const sources: Source[] = [...effective.steps.map((step): Source => ({ step })), ...(effective.branches ?? []).flatMap((branch) => branch.steps.map((step): Source => ({ step, branch: branch.id })))];
  if (!variant) {
    const byKey = new Map<string, Source>();
    for (const v of useCase.variants ?? []) {
      // The branch each step is in at this point of the variant's ops: the base branches first, then what the ops write.
      const branchOfStep = new Map<string, string>((useCase.branches ?? []).flatMap((br) => br.steps.map((st): [string, string] => [st.id, br.id])));
      // The steps an op writes: a step op (into the branch of the step it names, or `append`'s branch), or the steps of a branch it adds or replaces.
      const introduced = (op: StepOp): Source[] => {
        if (op.op === "add_branch" || op.op === "replace_branch") {
          op.branch.steps.forEach((st) => branchOfStep.set(st.id, op.branch.id));
          return op.branch.steps.map((step) => ({ step, branch: op.branch.id }));
        }
        if (op.op === "remove" || op.op === "remove_branch") return [];
        const branch = op.op === "append" ? op.branch : branchOfStep.get(op.step_id);
        if (branch !== undefined) branchOfStep.set(op.step.id, branch);
        return [{ step: op.step, ...(branch !== undefined ? { branch } : {}) }];
      };
      for (const op of v.steps ?? []) {
        for (const { step, branch } of introduced(op)) {
          if (!step.target) continue;
          const key = `${step.id}|${step.target.screen}|${step.target.node ?? ""}|${branch ?? ""}`;
          const known = byKey.get(key);
          if (known) known.variants!.push(v.id);
          else {
            const source: Source = { step, variants: [v.id], ...(branch !== undefined ? { branch } : {}) };
            byKey.set(key, source);
            sources.push(source);
          }
        }
      }
    }
  }
  for (const { step, variants, branch } of sources) {
    if (!step.target) continue;
    const { screen, node } = step.target;
    let entry = screens.get(screen);
    if (!entry) {
      const exists = await lookup.hasScreen(screen);
      const title = exists ? await lookup.title(screen) : undefined;
      entry = { screen, exists, ...(title !== undefined ? { title } : {}), mappings: [] };
      screens.set(screen, entry);
    }
    const tail = { ...(variants ? { variants } : {}), ...(branch !== undefined ? { branch } : {}) };
    if (node === undefined) {
      entry.mappings.push({ step: step.id, scope: "screen", ...(entry.exists ? {} : { stale: true as const }), ...tail });
      continue;
    }
    const mapped = entry.exists ? await lookup.node(screen, node) : undefined;
    entry.mappings.push({
      step: step.id,
      scope: "element",
      node: mapped ?? { id: node, tag: "", text: "" },
      ...(mapped ? {} : { stale: true as const }),
      ...(isGeneratedId(node) ? { unstable: true as const } : {}),
      ...tail,
    });
  }

  const journeyData = await loadJourneys(store);
  const caseStages = new Set(journeyData.stages.filter((s) => s.use_case === useCase.id).map((s) => s.id));
  const visits = journeyData.journeys.flatMap((j) => j.visits.filter((v) => caseStages.has(v.stage)).map((v) => ({ persona: j.id, visit: v.id, stage: v.stage })));

  // The case's own warnings come first; the skipped pool entries are appended after the world checks below.
  let warnings = await validateUseCase(useCase, pools, lookup);
  warnings.push(...ambiguousIds(bundlePersonas, world.entities));
  // The world the bundle shows is checked on read too: a member's change after the constellation was written shows up here.
  for (const entity of bundleEntities) warnings.push(...validateEntity(entity, pools));
  for (const type of bundleRelationshipTypes) warnings.push(...validateRelationshipType(type, pools));
  for (const constellation of bundleConstellations) warnings.push(...validateConstellation(constellation, pools));
  // The case's own warnings first, the skipped pool entries after them: the cap of 50 never displaces what is wrong with the case (warning_count stays the true total).
  warnings = [...markSkipped(warnings, issues), ...poolEntryWarnings(issues), ...journeyData.warnings.stages, ...journeyData.warnings.journeys];
  const response: Record<string, unknown> = {
    use_case: effective,
    ...(variant ? { variant: { id: variant.id, title: variant.title, ...(variant.description !== undefined ? { description: variant.description } : {}), when: variant.when } } : {}),
    ...(!variant && (useCase.variants?.length ?? 0) > 0
      ? { variants: useCase.variants!.map((v) => ({ id: v.id, title: v.title, ...(v.description !== undefined ? { description: v.description } : {}), when: v.when })) }
      : {}),
    ...(resolved.removed_steps.length > 0 ? { removed_steps: resolved.removed_steps } : {}),
    ...(resolved.removed_branches.length > 0 ? { removed_branches: resolved.removed_branches } : {}),
    ...(resolved.removed_state.length > 0 ? { removed_state: resolved.removed_state } : {}),
    personas: bundlePersonas,
    dimensions: dimensions.filter((d) => dimensionIds.has(d.id)),
    data_objects: objects.filter((o) => objectIds.has(o.id)),
    ...(bundleEntities.length > 0 ? { entities: bundleEntities } : {}),
    ...(bundleConstellations.length > 0 ? { constellations: bundleConstellations } : {}),
    ...(bundleRelationshipTypes.length > 0 ? { relationship_types: bundleRelationshipTypes } : {}),
    screens: [...screens.values()],
    ...(visits.length > 0 ? { journeys: visits } : {}),
    ...reportWarnings(warnings),
  };
  return response;
}

// ---------------------------------------------------------------------------
// set_use_cases
// ---------------------------------------------------------------------------

const ENTITY_LIMIT = 5000;
export const SET_KEYS = ["dimensions", "personas", "entities", "relationship_types", "constellations", "data_objects", "use_cases", "stages", "journeys", "acknowledgements", "validations"] as const;

export type SetUseCasesInput = {
  dimensions?: Record<string, unknown>[];
  personas?: Record<string, unknown>[];
  data_objects?: Record<string, unknown>[];
  use_cases?: Record<string, unknown>[];
  entities?: Record<string, unknown>[];
  relationship_types?: Record<string, unknown>[];
  constellations?: Record<string, unknown>[];
  stages?: Record<string, unknown>[];
  journeys?: Record<string, unknown>[];
  acknowledgements?: Record<string, unknown>[];
  validations?: Record<string, unknown>[];
};

type Parsed<T> = { id: string; value: T; created: boolean };

function parseEntities<T>(
  label: string,
  items: Record<string, unknown>[] | undefined,
  existing: Map<string, T>,
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: ZodError } },
  errors: string[],
): Parsed<T>[] {
  const result: Parsed<T>[] = [];
  const seen = new Set<string>();
  (items ?? []).forEach((item, index) => {
    const id = typeof item.id === "string" ? item.id : undefined;
    const at = `${label}[${index}]${id ? ` (${id})` : ""}`;
    if (id === undefined) {
      errors.push(`${at}: id is required`);
      return;
    }
    if (seen.has(id)) {
      errors.push(`${at}: id appears twice in this call`);
      return;
    }
    seen.add(id);
    const before = existing.get(id);
    const parsed = schema.safeParse(applyPatch(before as Record<string, unknown> | undefined, item));
    if (!parsed.success) errors.push(describeIssues(parsed.error, `${at}.`));
    else result.push({ id, value: parsed.data, created: before === undefined });
  });
  return result;
}

function upsert<T extends { id: string }>(current: T[], changes: Parsed<T>[]): T[] {
  const byId = new Map(changes.map((c) => [c.id, c.value]));
  const next = current.map((item) => byId.get(item.id) ?? item);
  const known = new Set(current.map((item) => item.id));
  for (const change of changes) if (!known.has(change.id)) next.push(change.value);
  return next;
}

const WRITE_BATCH = 32;

/** Singular and plural commit-message labels per write kind. */
const KIND_LABELS = {
  dimensions: ["dimension", "dimensions"],
  personas: ["persona", "personas"],
  entities: ["entity", "entities"],
  relationship_types: ["relationship type", "relationship types"],
  constellations: ["constellation", "constellations"],
  data_objects: ["data object", "data objects"],
  use_cases: ["use case", "use cases"],
  stages: ["stage", "stages"],
  journeys: ["journey", "journeys"],
  acknowledgements: ["acknowledgement", "acknowledgements"],
  validations: ["validation", "validations"],
} as const;

/** What a caller gives; `by` and `at` are artisign's, so given they are a shape error. */
const acknowledgementInputSchema = acknowledgementSchema.omit({ by: true, at: true });

/**
 * The stored versions of the cases a call names, read in batches like the writes. A missing case is a create.
 * An invalid stored case is never overwritten: every one the call names is collected and reported together as
 * invalid_state (hand repair, or delete_entity then set_use_cases), and nothing of the call is written.
 */
async function readExistingCases(store: Store, items: Record<string, unknown>[] | undefined): Promise<Map<string, UseCase>> {
  const ids = [...new Set((items ?? []).flatMap((item) => (typeof item.id === "string" && isValidId(item.id) ? [item.id] : [])))];
  const existing = new Map<string, UseCase>();
  const invalid: InvalidFileError[] = [];
  for (let i = 0; i < ids.length; i += WRITE_BATCH) {
    const batch = ids.slice(i, i + WRITE_BATCH);
    const results = await Promise.all(
      batch.map(async (id) => {
        try {
          return await store.readUseCase(id);
        } catch (err) {
          if (isEnoent(err)) return undefined;
          if (err instanceof InvalidFileError) return err;
          throw err;
        }
      }),
    );
    results.forEach((result, index) => {
      if (result instanceof InvalidFileError) invalid.push(result);
      else if (result !== undefined) existing.set(batch[index]!, result);
    });
  }
  if (invalid.length > 0) invalidCasesAsToolError(invalid);
  return existing;
}

/** The stored journeys a call names, read strictly: an invalid file is never overwritten. */
async function readExistingJourneys(store: Store, items: Record<string, unknown>[] | undefined): Promise<Map<string, Journey>> {
  const existing = new Map<string, Journey>();
  for (const item of items ?? []) {
    if (typeof item.id !== "string" || !isValidId(item.id)) continue;
    try {
      existing.set(item.id, await store.readJourney(item.id));
    } catch (err) {
      if (!isEnoent(err)) throw err;
    }
  }
  return existing;
}

/**
 * Parses the stages and journeys of a call and checks their references against the state after it.
 * `undefined` when the call has neither, so such a call reads no journey file.
 */
async function prepareJourneys(store: Store, input: SetUseCasesInput, personaIds: Set<string>, useCases: Parsed<UseCase>[]) {
  if (!input.stages?.length && !input.journeys?.length) return undefined;
  const [storedStages, existing, others, cases] = await Promise.all([store.readStages(), readExistingJourneys(store, input.journeys), store.readJourneys(), store.readUseCases()]);

  const stages = parseStages(input.stages, new Map(storedStages.map((s) => [s.id, s])));
  const journeys = parseJourneys(input.journeys, existing);

  const caseMap = new Map<string, UseCase | null>(cases.useCases.map((u) => [u.id, u]));
  for (const file of cases.invalid) caseMap.set(file.id, null);
  for (const item of input.use_cases ?? []) {
    // Rejected in this call: unknown, whatever is stored. The accepted ones are set below.
    if (typeof item.id === "string") caseMap.set(item.id, null);
  }
  for (const { id, value } of useCases) caseMap.set(id, value);

  const after = <T extends { id: string }>(stored: T[], changes: CallEntry<T>[], unreadable: UseCaseFileIssue[] = []): Map<string, T | null> => {
    const map = new Map<string, T | null>(stored.map((item) => [item.id, item]));
    for (const file of unreadable) map.set(file.id, null);
    for (const entry of changes) {
      if (entry.id !== undefined) map.set(entry.id, entry.value ?? null);
    }
    return map;
  };
  const refs = { useCases: caseMap, personas: personaIds, stages: after<Stage>(storedStages, stages), journeys: after<Journey>(others.journeys, journeys, others.invalid) };
  for (const entry of stages) checkStage(entry, refs);
  for (const entry of journeys) checkJourney(entry, refs);
  // A meeting into an unreadable journey is not checked; the response says which file that is.
  const met = new Set(journeys.flatMap((entry) => entry.value?.visits.flatMap((v) => (v.meets ?? []).map((m) => m.journey)) ?? []));
  const unchecked = journeyFileWarnings(others.invalid.filter((file) => met.has(file.id)));
  return { storedStages, stages, journeys, unchecked, problems: [...stages, ...journeys].flatMap((entry) => entry.problems) };
}

/** The entries of a call that passed, in the shape the other lists have. */
function accepted<T>(entries: CallEntry<T>[]): Parsed<T>[] {
  return entries.flatMap(({ id, value, created }) => (id !== undefined && value !== undefined ? [{ id, value, created }] : []));
}

/** Everything a set_use_cases call does before its first write: parse, check, and compute the state and warnings after it. */
async function prepareUseCases(store: Store, input: SetUseCasesInput, ctx?: ToolHandlerContext) {
  for (const key of SET_KEYS) {
    const items = input[key];
    if (items !== undefined && items.length > ENTITY_LIMIT) throw new ToolError("validation_failed", `${key}: at most ${ENTITY_LIMIT} per call, got ${items.length}`);
  }
  if (SET_KEYS.every((key) => !input[key]?.length)) {
    throw new ToolError("validation_failed", `at least one of ${SET_KEYS.join(", ")} is required`);
  }

  const [pool, world, objects] = await Promise.all([store.readPersonaPool(), store.readWorld(), store.readDataObjects()]);
  const existingCases = await readExistingCases(store, input.use_cases);

  const errors: string[] = [];
  const dimensions = parseEntities("dimensions", input.dimensions, new Map(pool.dimensions.map((d) => [d.id, d])), dimensionSchema, errors);
  const personas = parseEntities("personas", input.personas, new Map(pool.personas.map((p) => [p.id, p])), personaSchema, errors);
  const entities = parseEntities("entities", input.entities, new Map(world.entities.map((e) => [e.id, e])), entitySchema, errors);
  const relationshipTypes = parseEntities("relationship_types", input.relationship_types, new Map(world.relationship_types.map((t) => [t.id, t])), relationshipTypeSchema, errors);
  const constellations = parseEntities("constellations", input.constellations, new Map(world.constellations.map((c) => [c.id, c])), constellationSchema, errors);
  const dataObjects = parseEntities("data_objects", input.data_objects, new Map(objects.map((o) => [o.id, o])), dataObjectSchema, errors);
  const useCases = parseEntities("use_cases", input.use_cases, existingCases, useCaseSchema, errors);
  // A variant op must not put a second step with an existing id into the effective flow.
  for (const { id, value } of useCases) {
    for (const variant of value.variants ?? []) {
      for (const issue of resolveUseCase(value, variant).issues) {
        if (issue.kind === "duplicate_step_id" || issue.kind === "duplicate_branch_id") errors.push(`use_cases (${id}).variants.${variant.id}.steps.${issue.op}: ${issue.message}`);
      }
    }
  }
  // Read strictly, and only when the call accepts findings: an invalid file is never overwritten.
  const storedAcknowledgements = input.acknowledgements?.length ? await store.readAcknowledgements() : [];
  const acknowledged = new Set(storedAcknowledgements.map((a) => a.id));
  const attribution = { by: ctx?.source === "human" ? "human" : (ctx?.clientName ?? "agent"), at: new Date().toISOString() };
  const acknowledgements: Parsed<Acknowledgement>[] = parseEntities("acknowledgements", input.acknowledgements, new Map(), acknowledgementInputSchema, errors).map(
    ({ id, value }) => ({ id, value: { ...value, ...attribution }, created: !acknowledged.has(id) }),
  );
  const personaIds = new Set([...pool.personas.map((p) => p.id), ...personas.map((p) => p.id)]);
  const journeyCall = await prepareJourneys(store, input, personaIds, useCases);
  errors.push(...(journeyCall?.problems ?? []));
  // Before anything is written: the step refs must exist after this call, and no stored result file may be unreadable.
  const validationCall = await prepareValidations(store, input.validations, new Map(useCases.map((u) => [u.id, u.value])), ctx);
  errors.push(...validationCall.problems);
  if (errors.length > 0) {
    const more = errors.length > ERROR_LIMIT ? ` (+${errors.length - ERROR_LIMIT} more)` : "";
    throw new ToolError("validation_failed", `nothing written — ${errors.slice(0, ERROR_LIMIT).join("; ")}${more}`);
  }

  const nextDimensions = upsert(pool.dimensions, dimensions);
  const nextPersonas = upsert(pool.personas, personas);
  const nextWorld: World = {
    entities: upsert(world.entities, entities),
    relationship_types: upsert(world.relationship_types, relationshipTypes),
    constellations: upsert(world.constellations, constellations),
  };
  const nextObjects = upsert(objects, dataObjects);
  const pools = buildPools(nextDimensions, nextPersonas, nextObjects, nextWorld, dataObjects.length > 0 || (await store.dataModelExists()));

  const warnings: Warning[] = [];
  for (const persona of personas) warnings.push(...validatePersona(persona.value, pools));
  // A persona and an entity with one id are both written; the warning names the ids this call touched.
  warnings.push(...ambiguousIds(nextPersonas, nextWorld.entities, new Set([...personas, ...entities].map((c) => c.id))));
  for (const object of dataObjects) warnings.push(...validateDataObject(object.value, pools));
  for (const entity of entities) warnings.push(...validateEntity(entity.value, pools));
  for (const type of relationshipTypes) warnings.push(...validateRelationshipType(type.value, pools));
  for (const constellation of constellations) warnings.push(...validateConstellation(constellation.value, pools));
  // A call that changes a member or a relationship type re-checks the constellations that use it (the pool after the call).
  const touchedParticipants = new Set([...personas, ...entities].map((c) => c.id));
  const touchedTypes = new Set(relationshipTypes.map((t) => t.id));
  const inCall = new Set(constellations.map((c) => c.id));
  for (const constellation of nextWorld.constellations) {
    if (inCall.has(constellation.id)) continue;
    const touched = [...constellationMembers(constellation)].some((id) => touchedParticipants.has(id)) || constellation.relationships.some((r) => touchedTypes.has(r.type));
    if (touched) warnings.push(...validateConstellation(constellation, pools));
  }
  warnings.push(...(journeyCall?.unchecked ?? []));
  const lookup = new ScreenLookup(store);
  for (const useCase of useCases) warnings.push(...(await validateUseCase(useCase.value, pools, lookup)));
  for (const useCase of useCases) {
    const stored = existingCases.get(useCase.id);
    warnings.push(...mappingRemovedWarnings(stored, useCase.value), ...itemsRemovedWarnings(stored, useCase.value));
  }

  const stages = accepted(journeyCall?.stages ?? []);
  const journeys = accepted(journeyCall?.journeys ?? []);
  const values = <V>(entries: { value: V }[]): V[] => entries.map((entry) => entry.value);
  /** What the call changes in the plan, for the analysis. */
  const changes: SnapshotChanges = {
    dimensions: values(dimensions),
    personas: values(personas),
    entities: values(entities),
    constellations: values(constellations),
    dataObjects: values(dataObjects),
    useCases: values(useCases),
    stages: values(stages),
    journeys: values(journeys),
  };
  return {
    dimensions, personas, entities, relationshipTypes, constellations, dataObjects, useCases, stages, journeys,
    acknowledgements, storedAcknowledgements, validationCall, changes,
    storedStages: journeyCall?.storedStages ?? [],
    nextDimensions, nextPersonas, nextWorld, nextObjects, warnings,
  };
}

async function setUseCasesInner(store: Store, input: SetUseCasesInput, ctx: ToolHandlerContext | undefined): Promise<Record<string, unknown>> {
  const {
    dimensions, personas, entities, relationshipTypes, constellations, dataObjects, useCases, stages, journeys,
    acknowledgements, storedAcknowledgements, validationCall, changes,
    storedStages, nextDimensions, nextPersonas, nextWorld, nextObjects, warnings,
  } = await prepareUseCases(store, input, ctx);
  // A call that only accepts findings changes none, so it returns no `findings`.
  const changesPlan = SET_KEYS.some((key) => key !== "acknowledgements" && key !== "validations" && input[key]?.length);
  // Accepted findings and validation results change no finding: a call with nothing else needs no analysis (C31).
  const review = changesPlan ? await startFindings(store) : {};

  const files: string[] = [];
  if (dimensions.length > 0 || personas.length > 0) {
    await store.writePersonaPool({ dimensions: nextDimensions, personas: nextPersonas });
    files.push(POOL_FILE);
  }
  if (entities.length > 0 || relationshipTypes.length > 0 || constellations.length > 0) {
    await store.writeWorld(nextWorld);
    files.push(WORLD_FILE);
  }
  if (dataObjects.length > 0) {
    await store.writeDataObjects(nextObjects);
    files.push(OBJECTS_FILE);
  }
  for (let i = 0; i < useCases.length; i += WRITE_BATCH) {
    const batch = useCases.slice(i, i + WRITE_BATCH);
    await Promise.all(batch.map((useCase) => store.writeUseCase(useCase.value)));
    files.push(...batch.map((useCase) => caseFile(useCase.id)));
  }

  if (stages.length > 0) {
    await store.writeStages(upsert(storedStages, stages));
    files.push(STAGES_FILE);
  }
  for (let i = 0; i < journeys.length; i += WRITE_BATCH) {
    const batch = journeys.slice(i, i + WRITE_BATCH);
    await Promise.all(batch.map((journey) => store.writeJourney(journey.value)));
    files.push(...batch.map((journey) => journeyFile(journey.id)));
  }

  if (acknowledgements.length > 0) {
    const byId = new Map(storedAcknowledgements.map((a) => [a.id, a]));
    for (const { id, value } of acknowledgements) byId.set(id, value);
    await store.writeAcknowledgements([...byId.values()].sort((a, b) => compareText(a.id, b.id)));
    files.push(ACKNOWLEDGEMENTS_FILE);
  }
  const validations = validationCall.entries;
  for (const { caseId, results } of validationCall.files) {
    await store.writeValidations(caseId, results);
    files.push(validationFile(caseId));
  }
  warnings.push(...validationCall.warnings);

  const { findings, unknown, failure } = await finishFindings(store, review, changes, files, changesPlan, acknowledgements.map((a) => a.id));
  warnings.push(
    ...unknown.map((id): Warning => ({ kind: "unknown_finding", target: id, message: `"${id}" does not occur at the moment; the acknowledgement is stored` })),
  );
  if (failure !== undefined) warnings.push({ kind: "analysis_failed", message: `the write succeeded, but its findings could not be computed: ${failure}` });

  const counts: Record<string, unknown> = {};
  const summary: string[] = [];
  for (const [kind, changes] of [["dimensions", dimensions], ["personas", personas], ["entities", entities], ["relationship_types", relationshipTypes], ["constellations", constellations], ["data_objects", dataObjects], ["use_cases", useCases], ["stages", stages], ["journeys", journeys], ["acknowledgements", acknowledgements], ["validations", validations]] as const) {
    if (changes.length === 0) continue;
    const created = changes.filter((c) => c.created).map((c) => c.id);
    const updated = changes.filter((c) => !c.created).map((c) => c.id);
    counts[kind] = {
      created: created.length,
      updated: updated.length,
    };
    summary.push(`${changes.length} ${changes.length === 1 ? KIND_LABELS[kind][0] : KIND_LABELS[kind][1]}`);
  }
  const commitResult = await commitUseCaseWrite(store, ctx, "set_use_cases", summary.join(", "), files);
  return { ...counts, ...commitFields(commitResult), ...(findings ? { findings } : {}), ...reportWarnings(warnings) };
}

// ---------------------------------------------------------------------------
// generate_personas
// ---------------------------------------------------------------------------

export type GeneratePersonasInput = { strategy?: Strategy; dimensions?: string[]; limit?: number; dry_run?: boolean; target?: "personas" | "constellations" };

const MAX_COMBINATION_SPACE = 1_000_000;

async function generatePersonasInner(store: Store, input: GeneratePersonasInput, ctx: ToolHandlerContext | undefined): Promise<Record<string, unknown>> {
  const strategy = input.strategy ?? "pairwise";
  const limit = input.limit ?? 100;
  const target = input.target ?? "personas";
  const pool = await store.readPersonaPool();
  const world = await store.readWorld();

  // A dimension is expanded for exactly one target; unset means personas.
  const scopeOf = (d: { scope?: string }): string => d.scope ?? "personas";
  let dimensions = pool.dimensions.filter((d) => scopeOf(d) === target);
  if (input.dimensions !== undefined) {
    const unknown = input.dimensions.filter((id) => !pool.dimensions.some((d) => d.id === id));
    if (unknown.length > 0) throw new ToolError("not_found", `unknown dimension(s): ${unknown.join(", ")}`);
    const wrong = pool.dimensions.filter((d) => input.dimensions!.includes(d.id) && scopeOf(d) !== target);
    if (wrong.length > 0) {
      throw new ToolError("validation_failed", `dimension(s) with the wrong scope for target "${target}": ${wrong.map((d) => `${d.id} (scope "${scopeOf(d)}")`).join(", ")}`);
    }
    dimensions = dimensions.filter((d) => input.dimensions!.includes(d.id));
  }
  if (dimensions.length === 0) {
    throw new ToolError("validation_failed", `no ${target}-scoped dimensions to expand — define them first with set_use_cases { dimensions: [...] }`);
  }
  const space = dimensions.reduce((size, d) => size * d.values.length, 1);
  if (strategy === "all" && space > MAX_COMBINATION_SPACE) {
    throw new ToolError("validation_failed", `strategy "all" would span ${space} combinations — use "pairwise" or narrow dimensions`);
  }
  const pairs = pairSpace(dimensions);
  if (strategy === "pairwise" && pairs > MAX_COMBINATION_SPACE) {
    throw new ToolError("validation_failed", `strategy "pairwise" would have to cover ${pairs} value pairs — narrow dimensions`);
  }

  const forConstellations = target === "constellations";
  const existing = forConstellations ? world.constellations : pool.personas;
  const generated = expandCombinations(dimensions, strategy, existing, limit);
  // Personas share their id space with entities; constellations only collide with constellations.
  const taken = new Set(forConstellations ? world.constellations.map((c) => c.id) : [...pool.personas.map((p) => p.id), ...world.entities.map((e) => e.id)]);
  const created = generated.combinations.map((combination, index) =>
    forConstellations
      ? buildGeneratedConstellation(combination, dimensions, taken, existing.length + index)
      : buildGeneratedPersona(combination, dimensions, taken, existing.length + index),
  );

  const base = {
    strategy,
    ...(forConstellations ? { target } : {}),
    total: generated.total,
    skipped_covered: generated.skipped_covered,
    ...(generated.truncated ? { truncated: true } : {}),
    ...(generated.partial
      ? {
          partial: true,
          warnings: [{ kind: "partial_result", message: "generation stopped at its work budget before the whole space was walked, so this is a prefix of the full result — narrow dimensions and call again" } satisfies Warning],
        }
      : {}),
  };
  if (input.dry_run === true) {
    return {
      dry_run: true,
      ...base,
      would_create: created.length,
      [target]: created.slice(0, DRY_RUN_PERSONA_CAP).map((p) => ({ id: p.id, name: p.name, traits: p.traits })),
      ...(created.length > DRY_RUN_PERSONA_CAP ? { [`${target}_truncated`]: true } : {}),
    };
  }
  if (created.length === 0) return { ...base, created: 0 };

  if (forConstellations) {
    await store.writeWorld({ ...world, constellations: [...world.constellations, ...(created as Constellation[])] });
  } else {
    await store.writePersonaPool({ dimensions: pool.dimensions, personas: [...pool.personas, ...(created as Persona[])] });
  }
  const commitResult = await commitUseCaseWrite(store, ctx, "generate_personas", `${created.length} ${strategy}${forConstellations ? " constellations" : ""}`, [forConstellations ? WORLD_FILE : POOL_FILE]);
  return { ...base, created: created.length, ...(created.length <= WARNING_CAP ? { ids: created.map((p) => p.id) } : {}), ...commitFields(commitResult) };
}

// ---------------------------------------------------------------------------
// suggest_use_case_variants
// ---------------------------------------------------------------------------

export type SuggestVariantsInput = { id: string; limit?: number };

async function suggestVariantsInner(store: Store, input: SuggestVariantsInput): Promise<Record<string, unknown>> {
  const useCase = await loadUseCase(store, input.id);
  const [{ pool, invalid: personaIssues }, { world, invalid: worldIssues }] = await Promise.all([store.readPersonaPoolLenient(), store.readWorldLenient()]);
  const { coverage, suggestions, unpooled } = suggestVariantGaps(useCase, pool.dimensions, pool.personas, world.constellations);
  const skipped = poolEntryWarnings([...personaIssues, ...worldIssues]);
  const limit = input.limit ?? 20;
  return {
    coverage,
    suggestions: suggestions.slice(0, limit),
    ...(suggestions.length > limit ? { suggestion_count: suggestions.length } : {}),
    ...(unpooled.length > 0 ? { unpooled } : {}),
    ...(coverage.length === 0 && (pool.dimensions.length === 0 || pool.personas.length === 0) ? { hint: "define dimensions and personas first (set_use_cases), traits drive the suggestions" } : {}),
    ...(skipped.length > 0 ? reportWarnings(skipped) : {}),
  };
}

// ---------------------------------------------------------------------------
// delete_entity — use-case kinds
// ---------------------------------------------------------------------------

export const USE_CASE_ENTITY_KINDS = ["persona", "data_object", "use_case", "dimension", "entity", "constellation", "relationship_type", "stage", "journey", "acknowledgement", "validation"] as const;
export type UseCaseEntityKind = (typeof USE_CASE_ENTITY_KINDS)[number];

export function isUseCaseEntityKind(kind: string): kind is UseCaseEntityKind {
  return (USE_CASE_ENTITY_KINDS as readonly string[]).includes(kind);
}

const EXAMPLE_IDS = 5;

function dangling(kind: string, name: string, referrers: string[], by: string, show: number = EXAMPLE_IDS): Warning[] {
  if (referrers.length === 0) return [];
  const shown = referrers.slice(0, show).join(", ");
  const more = referrers.length > show ? `, +${referrers.length - show} more` : "";
  return [{ kind: "dangling_reference", target: `${kind}:${name}`, message: `${kind.replace("_", " ")} "${name}" is still referenced by ${referrers.length} ${by}: ${shown}${more}` }];
}

/** A constellation names a participant when it is an end of one of its relationships. */
function namesParticipant(constellation: World["constellations"][number], id: string): boolean {
  return constellation.relationships.some((r) => r.from === id || r.to === id);
}

/** The kinds whose delete is refused while referenced (a journey is referenced by nothing that blocks it). */
export const FORCE_ENTITY_KINDS = ["persona", "dimension", "data_object", "entity", "constellation", "relationship_type", "use_case", "stage"] as const;

export function acceptsForce(kind: string): boolean {
  return (FORCE_ENTITY_KINDS as readonly string[]).includes(kind);
}

/** The files behind `invalid_file` warnings, each once: the message starts with the path. */
function unreadableFiles(warnings: Warning[]): string {
  return [...new Set(warnings.map((w) => w.message.split(" ")[0]!))].slice(0, EXAMPLE_IDS).join(", ");
}

/** One warning per journey with a meeting into the deleted journey `name`. */
function meetingWarnings(journeys: Journey[], name: string): Warning[] {
  return journeys.flatMap((journey): Warning[] => {
    if (journey.id === name) return [];
    for (const visit of journey.visits) {
      const meeting = visit.meets?.find((m) => m.journey === name);
      if (meeting) return [{ kind: "dangling_reference", target: `journey:${journey.id}`, message: `visit "${visit.id}" meets "${name}/${meeting.visit}", which no longer exists` }];
    }
    return [];
  });
}

async function deleteUseCaseEntityInner(store: Store, kind: UseCaseEntityKind, name: string, force: boolean, ctx: ToolHandlerContext | undefined): Promise<Record<string, unknown>> {
  const notFound = (): ToolError => new ToolError("not_found", `${kind.replace("_", " ")} "${name}" was not found`);
  let path: string;
  let warnings: Warning[] = [];
  let invalidCases: { id: string; error: string }[] = [];
  /** Stage or journey files the reference scan could not load: refuses the delete unless forced, then reported. */
  let unreadable: Warning[] = [];

  // Called after the scan and before the write: refuses a referenced entry or an incomplete check unless forced.
  // `scansCases` is true when this delete's scan reads the case files (relationship_type never does).
  const gate = (scansCases: boolean, scanned: Warning[]): void => {
    if (force) return;
    const referenced = scanned.filter((w) => w.kind === "dangling_reference");
    if (referenced.length > 0) {
      throw new ToolError("conflict", `${referenced.map((w) => w.message).join("; ")} — remove these references first (set_use_cases), or pass force: true to delete anyway`);
    }
    if (unreadable.length > 0) {
      throw new ToolError("conflict", `cannot safely delete ${kind.replace("_", " ")} "${name}" — reference check is incomplete because the following file(s) failed to load: ${unreadableFiles(unreadable)} — repair them, or pass force: true to delete anyway`);
    }
    if (scansCases && invalidCases.length > 0) {
      const files = invalidCases.slice(0, EXAMPLE_IDS).map((f) => `usecases/cases/${f.id}.json`).join(", ");
      const more = invalidCases.length > EXAMPLE_IDS ? `, +${invalidCases.length - EXAMPLE_IDS} more` : "";
      throw new ToolError(
        "conflict",
        `cannot safely delete ${kind.replace("_", " ")} "${name}" — reference check is incomplete because the following case file(s) failed to load: ${files}${more} — repair them, or pass force: true to delete anyway`,
      );
    }
  };
  let casesScanned = false;
  /** Further files this delete removes. */
  const alsoRemoved: string[] = [];

  if (kind === "validation") {
    path = validationFile(name);
    if (!isValidId(name) || !(await store.deleteValidations(name))) throw notFound();
  } else if (kind === "use_case") {
    path = caseFile(name);
    if (!isValidId(name) || !(await store.listUseCaseIds()).includes(name)) throw notFound();
    const [stageRead, { journeys, invalid }] = await Promise.all([store.readStagesLenient(), store.readJourneys()]);
    const naming = new Set(stageRead.stages.filter((s) => s.use_case === name).map((s) => s.id));
    const visiting = journeys.filter((j) => j.visits.some((v) => naming.has(v.stage))).map((j) => j.id);
    warnings = [...dangling("use_case", name, [...naming], "stage(s)", Infinity), ...dangling("use_case", name, visiting, "journey(s) through these stages", Infinity)];
    const stageWarnings = stageFileWarnings(stageRead);
    // A journey only reaches a case through a stage that names it, or that cannot be read.
    unreadable = [...stageWarnings, ...(naming.size > 0 || stageWarnings.length > 0 ? journeyFileWarnings(invalid) : [])];
    gate(false, warnings);
    await store.deleteUseCase(name);
    if (await store.deleteValidations(name)) alsoRemoved.push(validationFile(name));
  } else if (kind === "stage") {
    path = STAGES_FILE;
    const stages = await store.readStages();
    if (!stages.some((s) => s.id === name)) throw notFound();
    const { journeys, invalid } = await store.readJourneys();
    warnings = dangling("stage", name, journeys.filter((j) => j.visits.some((v) => v.stage === name)).map((j) => j.id), "journey(s)", Infinity);
    unreadable = journeyFileWarnings(invalid);
    gate(false, warnings);
    await store.writeStages(stages.filter((s) => s.id !== name));
  } else if (kind === "acknowledgement") {
    path = ACKNOWLEDGEMENTS_FILE;
    const acknowledgements = await store.readAcknowledgements();
    if (!acknowledgements.some((a) => a.id === name)) throw notFound();
    await store.writeAcknowledgements(acknowledgements.filter((a) => a.id !== name));
  } else if (kind === "journey") {
    path = journeyFile(name);
    const { journeys, invalid } = await store.readJourneys();
    // An unreadable journey can be removed too: that is one way to repair it.
    if (!isValidId(name) || !(journeys.some((j) => j.id === name) || invalid.some((f) => f.id === name))) throw notFound();
    warnings = meetingWarnings(journeys, name);
    unreadable = journeyFileWarnings(invalid.filter((f) => f.id !== name));
    await store.deleteJourney(name);
  } else if (kind === "entity" || kind === "constellation" || kind === "relationship_type") {
    path = WORLD_FILE;
    const world = await store.readWorld();
    if (kind === "entity") {
      if (!world.entities.some((e) => e.id === name)) throw notFound();
      const [pool, { useCases, invalid }] = await Promise.all([store.readPersonaPool(), store.readUseCases()]);
      invalidCases = invalid;
      const entitiesAfter = world.entities.filter((e) => e.id !== name);
      // A persona with the same id still resolves the reference: nothing dangles then.
      const stillResolves = resolveParticipant(name, pool.personas, entitiesAfter) !== undefined;
      if (!stillResolves) {
        warnings = [
          ...dangling("entity", name, world.constellations.filter((c) => namesParticipant(c, name)).map((c) => c.id), "constellation(s)"),
          ...dangling("entity", name, useCases.filter((u) => stateSubjectsOf(u).has(name)).map((u) => u.id), "use case(s) as a state, condition or trigger subject"),
        ];
        casesScanned = true;
      }
      gate(casesScanned, warnings);
      await store.writeWorld({ ...world, entities: entitiesAfter });
    } else if (kind === "constellation") {
      if (!world.constellations.some((c) => c.id === name)) throw notFound();
      const { useCases, invalid } = await store.readUseCases();
      invalidCases = invalid;
      casesScanned = true;
      const referrers = useCases.flatMap((u) => [
        ...(u.constellations.includes(name) ? [u.id] : []),
        ...(u.variants ?? []).filter((v) => v.constellations?.includes(name)).map((v) => `${u.id}#${v.id}`),
      ]);
      warnings = dangling("constellation", name, referrers, "use case(s) or variant(s)");
      gate(casesScanned, warnings);
      await store.writeWorld({ ...world, constellations: world.constellations.filter((c) => c.id !== name) });
    } else {
      if (!world.relationship_types.some((t) => t.id === name)) throw notFound();
      warnings = dangling("relationship_type", name, world.constellations.filter((c) => c.relationships.some((r) => r.type === name)).map((c) => c.id), "constellation(s)");
      gate(false, warnings);
      await store.writeWorld({ ...world, relationship_types: world.relationship_types.filter((t) => t.id !== name) });
    }
  } else if (kind === "persona" || kind === "dimension") {
    path = POOL_FILE;
    const pool = await store.readPersonaPool();
    const list: { id: string }[] = kind === "persona" ? pool.personas : pool.dimensions;
    if (!list.some((item) => item.id === name)) throw notFound();
    const { useCases, invalid } = await store.readUseCases();
    invalidCases = invalid;
    casesScanned = true;
    const world = await store.readWorld();
    if (kind === "persona") {
      const personasAfter = pool.personas.filter((p) => p.id !== name);
      const { journeys, invalid: journeyIssues } = await store.readJourneys();
      const hasJourney = journeys.some((j) => j.id === name) || journeyIssues.some((f) => f.id === name);
      // An entity with the same id still resolves the constellation references: nothing dangles there then.
      const stillResolves = resolveParticipant(name, personasAfter, world.entities) !== undefined;
      warnings = [
        ...dangling("persona", name, hasJourney ? [name] : [], "journey(s)"),
        ...dangling("persona", name, useCases.filter((u) => personasOf(u).has(name)).map((u) => u.id), "use case(s)"),
        ...(stillResolves ? [] : dangling("persona", name, useCases.filter((u) => stateSubjectsOf(u).has(name)).map((u) => u.id), "use case(s) as a state, condition or trigger subject")),
        ...(stillResolves ? [] : dangling("persona", name, world.constellations.filter((c) => namesParticipant(c, name)).map((c) => c.id), "constellation(s)")),
      ];
      gate(casesScanned, warnings);
      await store.writePersonaPool({ dimensions: pool.dimensions, personas: personasAfter });
    } else {
      warnings = [
        ...dangling("dimension", name, pool.personas.filter((p) => ownValue(p.traits, name) !== undefined).map((p) => p.id), "persona(s)"),
        ...dangling("dimension", name, useCases.filter((u) => u.variants?.some((v) => ownValue(v.when, name) !== undefined)).map((u) => u.id), "use case(s) via variant conditions"),
        ...dangling("dimension", name, world.entities.filter((e) => ownValue(e.traits, name) !== undefined).map((e) => e.id), "entity(ies)"),
        ...dangling("dimension", name, world.constellations.filter((c) => ownValue(c.traits, name) !== undefined).map((c) => c.id), "constellation(s)"),
        ...dangling("dimension", name, world.relationship_types.filter((t) => t.same_traits?.includes(name)).map((t) => t.id), "relationship type(s) via same_traits"),
      ];
      gate(casesScanned, warnings);
      await store.writePersonaPool({ dimensions: pool.dimensions.filter((d) => d.id !== name), personas: pool.personas });
    }
  } else {
    path = OBJECTS_FILE;
    const objects = await store.readDataObjects();
    if (!objects.some((o) => o.id === name)) throw notFound();
    const { useCases, invalid } = await store.readUseCases();
    invalidCases = invalid;
    casesScanned = true;
    const world = await store.readWorld();
    warnings = [
      ...dangling("data_object", name, useCases.filter((u) => objectIdsOf(u).has(name)).map((u) => u.id), "use case(s)"),
      ...dangling("data_object", name, objects.filter((o) => o.id !== name && o.fields.some((f) => f.ref === name)).map((o) => o.id), "data object(s) via a ref field"),
      ...dangling("data_object", name, world.entities.filter((e) => e.object === name).map((e) => e.id), "entity(ies)"),
      ...dangling("data_object", name, world.relationship_types.filter((t) => t.field?.object === name).map((t) => t.id), "relationship type(s) via field"),
    ];
    gate(casesScanned, warnings);
    await store.writeDataObjects(objects.filter((o) => o.id !== name));
  }

  // Only reached with force (or nothing wrong): an incomplete check is reported like list_use_cases does.
  let invalidCount: number | undefined;
  if (casesScanned && invalidCases.length > 0) {
    warnings = [
      ...warnings,
      ...invalidCases.slice(0, 10).map((file): Warning => ({ kind: "invalid_file", target: `use_case:${file.id}`, message: `usecases/cases/${file.id}.json is not loaded: ${file.error}` })),
    ];
    if (invalidCases.length > 10) invalidCount = invalidCases.length;
  }
  warnings = [...warnings, ...unreadable];
  const invalidOmitted = invalidCount !== undefined ? invalidCount - 10 : undefined;
  const commitResult = await commitUseCaseWrite(store, ctx, "delete_entity", `${kind}:${name}`, [path, ...alsoRemoved]);
  return { kind, name, path, ...commitFields(commitResult), ...reportWarnings(warnings), ...(invalidCount !== undefined ? { invalid_file_count: invalidCount, invalid_file_omitted_count: invalidOmitted } : {}) };
}

// Public entry points: invalid files become invalid_state; every writer runs one at a time per store.

export const listUseCases = (store: Store, input: ListUseCasesInput): Promise<Record<string, unknown>> => guarded(() => listUseCasesInner(store, input));
export const getUseCase = (store: Store, input: GetUseCaseInput): Promise<Record<string, unknown>> => guarded(() => getUseCaseInner(store, input));
export const suggestVariants = (store: Store, input: SuggestVariantsInput): Promise<Record<string, unknown>> => guarded(() => suggestVariantsInner(store, input));
export const setUseCases = (store: Store, input: SetUseCasesInput, ctx?: ToolHandlerContext): Promise<Record<string, unknown>> =>
  guarded(() => serialized(store, () => setUseCasesInner(store, input, ctx)));
/**
 * A set_use_cases call that stops before writing: `use` gets the entries the call would upsert and its warnings, and runs in
 * the writers' queue, so no write lands between the two.
 */
export const previewUseCases = <T>(
  store: Store,
  input: SetUseCasesInput,
  use: (changes: SnapshotChanges, warnings: ReportedWarnings) => Promise<T>,
): Promise<T> =>
  guarded(() =>
    serialized(store, async () => {
      const { changes, warnings } = await prepareUseCases(store, input);
      return use(changes, reportWarnings(warnings));
    }),
  );
export const generatePersonas = (store: Store, input: GeneratePersonasInput, ctx?: ToolHandlerContext): Promise<Record<string, unknown>> =>
  guarded(() => serialized(store, () => generatePersonasInner(store, input, ctx)));
export const deleteUseCaseEntity = (store: Store, kind: UseCaseEntityKind, name: string, force: boolean, ctx?: ToolHandlerContext): Promise<Record<string, unknown>> =>
  guarded(() => serialized(store, () => deleteUseCaseEntityInner(store, kind, name, force, ctx)));
