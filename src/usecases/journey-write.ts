// Stages and journeys in a `set_use_cases` call (Journeys §5): merge by id, then shape and reference
// rules against the state after the call. Pure; only entries of the call are checked.

import type { ZodError, ZodType } from "zod";
import { journeySchema, stageSchema, type Journey, type Stage, type Transition, type Visit } from "./journey-schema.js";
import { isValidId, type UseCase } from "./schema.js";

/** Shallow merge: given keys replace, `null` removes a key. Nothing else of an existing entity is touched. */
export function applyPatch(base: Record<string, unknown> | undefined, patch: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(base ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return merged;
}

/**
 * One entry of the call, or a stored one being re-checked. `value` is set when its shape is valid; `problems` collects every
 * error, `references` those among them that name something which does not exist.
 */
export type CallEntry<T> = { id?: string; at: string; value?: T; created: boolean; problems: string[]; references: string[] };

/** A visit is named by its id in a path, by its index while the id itself is invalid. */
function issuePath(path: PropertyKey[], value: Record<string, unknown>): string {
  const parts = path.map(String);
  const index = path[1];
  if (path[0] === "visits" && typeof index === "number" && Array.isArray(value.visits)) {
    const id = (value.visits[index] as { id?: unknown } | null)?.id;
    if (typeof id === "string" && isValidId(id)) parts[1] = id;
  }
  return parts.length > 0 ? parts.join(".") : "(root)";
}

function parseCall<T>(label: string, items: Record<string, unknown>[] | undefined, existing: ReadonlyMap<string, T>, schema: ZodType<T>): CallEntry<T>[] {
  const seen = new Set<string>();
  return (items ?? []).map((item, index): CallEntry<T> => {
    const id = typeof item.id === "string" ? item.id : undefined;
    const at = `${label}[${index}]${id ? ` (${id})` : ""}`;
    if (id === undefined) return { at, created: false, problems: [`${at}: id is required`], references: [] };
    if (seen.has(id)) return { id, at, created: false, problems: [`${at}: id appears twice in this call`], references: [] };
    seen.add(id);
    const before = existing.get(id);
    const merged = applyPatch(before as Record<string, unknown> | undefined, item);
    const parsed = schema.safeParse(merged);
    if (parsed.success) return { id, at, value: parsed.data, created: before === undefined, problems: [], references: [] };
    const problems = (parsed.error as ZodError).issues.map((issue) => `${at}.${issuePath(issue.path, merged)}: ${issue.message}`);
    return { id, at, created: before === undefined, problems, references: [] };
  });
}

export const parseStages = (items: Record<string, unknown>[] | undefined, existing: ReadonlyMap<string, Stage>): CallEntry<Stage>[] =>
  parseCall("stages", items, existing, stageSchema);

export const parseJourneys = (items: Record<string, unknown>[] | undefined, existing: ReadonlyMap<string, Journey>): CallEntry<Journey>[] =>
  parseCall("journeys", items, existing, journeySchema);

/** The state after the call that references are checked against. */
export type JourneyRefs = {
  /** `null`: the case exists, but its content is unknown (unreadable file, or rejected in this call). */
  useCases: ReadonlyMap<string, UseCase | null>;
  personas: ReadonlySet<string>;
  /** `null`: the stage was rejected in this call or cannot be read, so nothing about it is checked. */
  stages: Pick<ReadonlyMap<string, Stage | null>, "get">;
  /** `null`: as above (an unreadable journey file is not a missing journey). */
  journeys: ReadonlyMap<string, Journey | null>;
};

/** A problem that names something which does not exist (any more). */
function missing<T>(entry: CallEntry<T>, text: string): void {
  entry.problems.push(`${entry.at}${text}`);
  entry.references.push(`${entry.at}${text}`);
}

export function checkStage(entry: CallEntry<Stage>, refs: JourneyRefs): void {
  const stage = entry.value;
  if (!stage) return;
  const { use_case: caseId, branch } = stage;
  if (caseId === undefined) {
    if (branch !== undefined) entry.problems.push(`${entry.at}.branch: branch needs use_case`);
    return;
  }
  const useCase = refs.useCases.get(caseId);
  if (useCase === undefined) missing(entry, `.use_case: use case "${caseId}" does not exist`);
  else if (useCase && branch !== undefined && !useCase.branches?.some((b) => b.id === branch)) {
    missing(entry, `.branch: use case "${caseId}" has no branch "${branch}"`);
  }
}

/** The transitions a visit has: `next` as stored (an empty list is none), otherwise the sequence to the following visit (none at an end). */
function transitionsOf(visits: Visit[], index: number): Transition[] {
  const visit = visits[index]!;
  if (visit.next?.length) return visit.next;
  const following = visits[index + 1];
  return following && !visit.end ? [{ to: following.id, kind: "sequence" }] : [];
}

export function checkJourney(entry: CallEntry<Journey>, refs: JourneyRefs): void {
  const journey = entry.value;
  if (!journey) return;
  const { visits } = journey;
  const problem = (text: string): void => void entry.problems.push(`${entry.at}${text}`);

  if (!refs.personas.has(journey.id)) missing(entry, `.id: persona "${journey.id}" does not exist`);
  if (!visits.some((v) => v.start !== undefined)) problem(".visits: no visit has start");
  if (!visits.some((v) => v.end === true)) problem(".visits: no visit has end");

  const indexOf = new Map<string, number>();
  visits.forEach((v, i) => {
    if (!indexOf.has(v.id)) indexOf.set(v.id, i);
  });
  // How many transitions other than loops lead to each visit: a merge needs a second one.
  const incoming = new Map<string, number>();
  visits.forEach((_, i) => {
    for (const t of transitionsOf(visits, i)) if (t.kind !== "loop") incoming.set(t.to, (incoming.get(t.to) ?? 0) + 1);
  });

  visits.forEach((visit, index) => {
    const at = `.visits.${visit.id}`;
    if (indexOf.get(visit.id) !== index) problem(`${at}: duplicate visit id`);

    const stage = refs.stages.get(visit.stage);
    if (stage === undefined) missing(entry, `${at}.stage: stage "${visit.stage}" does not exist`);
    else if (stage?.use_case !== undefined) {
      const useCase = refs.useCases.get(stage.use_case);
      if (useCase === undefined) missing(entry, `${at}.stage: stage "${visit.stage}" names use case "${stage.use_case}", which does not exist`);
      else if (useCase && visit.variant !== undefined && !useCase.variants?.some((v) => v.id === visit.variant)) {
        missing(entry, `${at}.variant: use case "${stage.use_case}" has no variant "${visit.variant}"`);
      }
    }

    if (index === visits.length - 1 && !visit.next?.length && !visit.end) problem(`${at}: the last visit needs end or next`);

    const targets = new Set<string>();
    (visit.next ?? []).forEach((t, n) => {
      const to = `${at}.next[${n}].to`;
      const target = indexOf.get(t.to);
      if (target === undefined) problem(`${to}: visit "${t.to}" does not exist in this journey`);
      else if (targets.has(t.to)) problem(`${to}: "${t.to}" is already a target`);
      else if (t.kind === "loop" && target > index) problem(`${to}: a loop goes to this or an earlier visit`);
      else if (t.kind !== "loop" && target <= index) problem(`${to}: "${t.kind}" goes to a later visit; use loop to go back`);
      else if (t.kind === "merge" && incoming.get(t.to) === 1) problem(`${to}: nothing else leads to "${t.to}", so there is nothing to merge`);
      targets.add(t.to);
    });

    (visit.meets ?? []).forEach((meeting, n) => {
      const meets = `${at}.meets[${n}]`;
      if (meeting.journey === journey.id) return problem(`${meets}.journey: a meeting needs another persona`);
      const other = refs.journeys.get(meeting.journey);
      if (other === null) return;
      if (!other?.visits.some((v) => v.id === meeting.visit)) missing(entry, `${meets}: visit "${meeting.journey}/${meeting.visit}" does not exist`);
    });
  });
}

/** Stored stages and journeys that name something which no longer exists: the first such problem of each, stages first, by id. */
export function brokenReferences(stages: Stage[], journeys: Journey[], refs: JourneyRefs): { target: string; message: string }[] {
  const check = <T extends { id: string }>(kind: "stage" | "journey", items: T[], run: (entry: CallEntry<T>) => void) =>
    [...items]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .flatMap((value) => {
        const entry: CallEntry<T> = { id: value.id, at: `${kind}s (${value.id})`, value, created: false, problems: [], references: [] };
        run(entry);
        const message = entry.references[0];
        return message === undefined ? [] : [{ target: `${kind}:${value.id}`, message }];
      });
  return [...check("stage", stages, (entry) => checkStage(entry, refs)), ...check("journey", journeys, (entry) => checkJourney(entry, refs))];
}
