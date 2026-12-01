// CHR-1349 — which panes of the Use Cases view a write changed, the way `nodes` names the changed elements of a screen write.
// `set_use_cases` replaces whole arrays (a step edit sends the case's full step list), so the input alone cannot say what changed:
// the wrapper in server.ts reads the stored entries named by the call before the handler runs and again after it, and this module
// compares the two. It only ever reads (never through a tool handler, never writing), and a failure here leaves the call, its
// response and its activity event (without pane refs) exactly as they would be.
//
// Ref scheme (what lands in `ActivityEvent.nodes`, one entry per changed pane, in the order the panes sit on the storyboard):
//   use_case:<case>[#<variant>].header | who | when | goal | world | inputs | outputs | outcome | step:<step-id> | branch:<branch-id>
//   persona:<id>
//   data_object:<id>
// `header` is the title line (title, group, tags, status, starting state) and also stands in for anything with no pane of its
// own (a removed step, a new case). `#<variant>` marks a change inside that variant of the case.

import type { Store } from "../store/index.js";
import type { DataObject, Persona, UseCase } from "../usecases/schema.js";

/** Most pane refs one event carries: a call that rewrites hundreds of cases names the first ones, not all of them. */
export const MAX_PANE_REFS = 100;

export type PaneSnapshot = {
  cases: Map<string, UseCase | undefined>;
  /** Personas by id; only the ids the call names, or the whole pool for a call that creates personas itself. */
  personas?: { all: boolean; byId: Map<string, Persona> };
  dataObjects?: { byId: Map<string, DataObject> };
};

function ids(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const id = (item as { id?: unknown } | null)?.id;
    return typeof id === "string" ? [id] : [];
  });
}

/** Stable text of a value (keys sorted), so two reads of one file compare equal whatever their key order. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (v !== null && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
}
const differs = (a: unknown, b: unknown): boolean => stable(a) !== stable(b);

/**
 * What the stored use case data of a write call looks like right now — null for a tool that changes none of it (and for a dry run).
 * Reads only the entries the call names, so a concurrent call on other entries does not show up in this one's panes. It is a best effort, not an isolation: two concurrent writes to the same entry can each be credited with the other's panes, and `generate_personas` names no persona up front, so it snapshots the whole persona pool and another agent's persona write during that call can be credited to it.
 */
export async function snapshotForPanes(store: Store, tool: string, input: Record<string, unknown>): Promise<PaneSnapshot | null> {
  if (tool === "generate_personas") {
    if (input.dry_run === true) return null;
    const { pool } = await store.readPersonaPoolLenient();
    return { cases: new Map(), personas: { all: true, byId: new Map(pool.personas.map((p) => [p.id, p])) } };
  }
  if (tool !== "set_use_cases") return null;
  const snapshot: PaneSnapshot = { cases: new Map() };
  for (const id of ids(input.use_cases)) {
    try {
      snapshot.cases.set(id, await store.readUseCase(id));
    } catch {
      snapshot.cases.set(id, undefined); // not there yet (or not valid): a new case as far as the panes go
    }
  }
  const personaIds = ids(input.personas);
  if (personaIds.length > 0) {
    const { pool } = await store.readPersonaPoolLenient();
    snapshot.personas = { all: false, byId: new Map(pool.personas.filter((p) => personaIds.includes(p.id)).map((p) => [p.id, p])) };
  }
  const objectIds = ids(input.data_objects);
  if (objectIds.length > 0) {
    const { objects } = await store.readDataObjectsLenient();
    snapshot.dataObjects = { byId: new Map(objects.filter((o) => objectIds.includes(o.id)).map((o) => [o.id, o])) };
  }
  return snapshot;
}

type Pane = string;

/** The panes a change of the fields of a case (or of one of its variants) touches. */
const PANE_OF_FIELD: Record<string, Pane> = {
  title: "header", group: "header", tags: "header", status: "header", state: "world", description: "header", when: "header",
  personas: "who", actors: "who",
  constellations: "world",
  trigger: "when", goal: "goal", outcome: "outcome", inputs: "inputs", outputs: "outputs",
};
/** Where the panes sit on the storyboard, top to bottom: the order the refs come in (the avatar goes to the first). */
const PANE_ORDER = ["header", "who", "when", "goal", "world", "inputs"];

type Step = { id: string };
type Branch = { id: string; steps?: Step[] } & Record<string, unknown>;
type Op = { op: string; step_id?: string; step?: Step; branch?: Branch; branch_id?: string };

function stepRefs(before: Step[] | undefined, after: Step[] | undefined): string[] {
  const old = new Map((before ?? []).map((s) => [s.id, s]));
  return (after ?? []).filter((s) => !old.has(s.id) || differs(old.get(s.id), s)).map((s) => `step:${s.id}`);
}

function branchRefs(before: Branch[] | undefined, after: Branch[] | undefined): string[] {
  const old = new Map((before ?? []).map((b) => [b.id, b]));
  const refs: string[] = [];
  for (const branch of after ?? []) {
    const was = old.get(branch.id);
    if (!was) {
      refs.push(`branch:${branch.id}`);
      continue;
    }
    const { steps: ownSteps, ...rest } = branch;
    const { steps: wasSteps, ...wasRest } = was;
    const gone = (wasSteps ?? []).some((s) => !(ownSteps ?? []).some((o) => o.id === s.id));
    if (differs(rest, wasRest) || gone) refs.push(`branch:${branch.id}`);
    refs.push(...stepRefs(wasSteps, ownSteps));
  }
  return refs;
}

/** The panes a variant's step operations touch: the steps they replace or insert, else the branch they change. */
function opRefs(before: Op[] | undefined, after: Op[] | undefined): string[] {
  const old = new Set((before ?? []).map((op) => stable(op)));
  const refs: string[] = [];
  for (const op of after ?? []) {
    if (old.has(stable(op))) continue;
    if (op.step) refs.push(`step:${op.step.id}`);
    else if (op.branch) refs.push(`branch:${op.branch.id}`);
    else if (op.branch_id) refs.push(`branch:${op.branch_id}`);
  }
  return refs;
}

/** Panes of the fields that changed between two objects with the same field names (a case or a variant), in storyboard order. */
function fieldPanes(before: Record<string, unknown>, after: Record<string, unknown>, skip: string[]): Set<Pane> {
  const panes = new Set<Pane>();
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const pane = PANE_OF_FIELD[key];
    if (!pane || skip.includes(key)) continue;
    if (differs(before[key], after[key])) panes.add(pane);
  }
  return panes;
}

function caseRefs(id: string, before: UseCase | undefined, after: UseCase | undefined): string[] {
  const base = `use_case:${id}`;
  if (!after) return [];
  if (!before) return [`${base}.header`];
  const panes = fieldPanes(before, after, [])
  const flow = [...stepRefs(before.steps, after.steps), ...branchRefs(before.branches as Branch[] | undefined, after.branches as Branch[] | undefined)];
  const refs: string[] = [];
  for (const pane of PANE_ORDER) if (panes.has(pane)) refs.push(`${base}.${pane}`);
  refs.push(...flow.map((r) => `${base}.${r}`));
  for (const pane of ["outcome", "outputs"]) if (panes.has(pane)) refs.push(`${base}.${pane}`);
  const oldVariants = new Map((before.variants ?? []).map((v) => [v.id, v]));
  for (const variant of after.variants ?? []) {
    const was = oldVariants.get(variant.id);
    const at = `${base}#${variant.id}`;
    if (!was) {
      refs.push(`${at}.header`);
      continue;
    }
    const vPanes = fieldPanes(was as Record<string, unknown>, variant as Record<string, unknown>, ["steps"]);
    for (const pane of [...PANE_ORDER, "outcome", "outputs"]) if (vPanes.has(pane)) refs.push(`${at}.${pane}`);
    refs.push(...opRefs(was.steps as Op[] | undefined, variant.steps as Op[] | undefined).map((r) => `${at}.${r}`));
  }
  if (refs.length === 0 && differs(before, after)) refs.push(`${base}.header`); // a removed or moved step: no pane of its own
  return refs;
}

/**
 * The panes the call changed, comparing `before` to the stored entries now — `[]` when nothing changed or nothing can be told.
 * @param store reads the entries after the call
 */
export async function changedPanes(store: Store, before: PaneSnapshot, tool: string, input: Record<string, unknown>): Promise<string[]> {
  const after = await snapshotForPanes(store, tool, input);
  if (!after) return [];
  const refs: string[] = [];
  for (const [id, was] of before.cases) refs.push(...caseRefs(id, was, after.cases.get(id)));
  if (before.personas && after.personas) {
    for (const [id, persona] of after.personas.byId) if (differs(before.personas.byId.get(id), persona)) refs.push(`persona:${id}`);
  }
  if (before.dataObjects && after.dataObjects) {
    for (const [id, object] of after.dataObjects.byId) if (differs(before.dataObjects.byId.get(id), object)) refs.push(`data_object:${id}`);
  }
  return [...new Set(refs)].slice(0, MAX_PANE_REFS);
}
