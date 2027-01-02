import { stepsOfOp } from "../usecases/query.js";
import type { UseCase, UseCaseStep } from "../usecases/schema.js";
import { compareText, stateRef } from "./refs.js";
import { normalizedNames } from "./tokens.js";
import type { Snapshot, SnapshotChanges } from "./types.js";

function upsert<T extends { id: string }>(entries: T[], changes?: T[]): T[] {
  if (!changes?.length) return entries;
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const entry of changes) byId.set(entry.id, entry);
  return [...byId.values()].sort((a, b) => compareText(a.id, b.id));
}

export function applyChanges(snapshot: Snapshot, changes: SnapshotChanges): Snapshot {
  return {
    ...snapshot,
    dimensions: upsert(snapshot.dimensions, changes.dimensions),
    personas: upsert(snapshot.personas, changes.personas),
    entities: upsert(snapshot.entities, changes.entities),
    constellations: upsert(snapshot.constellations, changes.constellations),
    dataObjects: upsert(snapshot.dataObjects, changes.dataObjects),
    useCases: upsert(snapshot.useCases, changes.useCases),
    stages: upsert(snapshot.stages, changes.stages),
    journeys: upsert(snapshot.journeys, changes.journeys),
  };
}

/** Every step as authored: main flow, branches and the steps of variant ops. */
export function writtenSteps(base: UseCase): UseCaseStep[] {
  const steps = [...base.steps, ...(base.branches ?? []).flatMap((branch) => branch.steps)];
  for (const variant of base.variants ?? []) {
    for (const op of variant.steps ?? []) steps.push(...stepsOfOp(op));
  }
  return steps;
}

function renameScreen(snapshot: Snapshot, from: string, to: string): void {
  for (const screen of snapshot.screens) {
    if (screen.name === from) screen.name = to;
    if (screen.variant_of === from) screen.variant_of = to;
  }
  snapshot.screens.sort((a, b) => compareText(a.name, b.name));
  for (const edge of snapshot.edges) {
    if (edge.from_screen === from) edge.from_screen = to;
    if (edge.to_screen === from) edge.to_screen = to;
  }
  for (const base of snapshot.useCases) {
    for (const step of writtenSteps(base)) {
      if (step.target?.screen === from) step.target.screen = to;
    }
  }
}

function renameObject(snapshot: Snapshot, from: string, to: string): void {
  for (const object of snapshot.dataObjects) {
    if (object.id === from) object.id = to;
    for (const field of object.fields) if (field.ref === from) field.ref = to;
  }
  for (const entity of snapshot.entities) if (entity.object === from) entity.object = to;
  const rename = (entry: { object: string }): void => {
    if (entry.object === from) entry.object = to;
  };
  for (const base of snapshot.useCases) {
    for (const item of [base, ...(base.variants ?? [])]) {
      item.inputs?.forEach(rename);
      item.outputs?.forEach(rename);
    }
    for (const step of writtenSteps(base)) step.data?.forEach(rename);
  }
}

export function stateObjects({ entities, personas }: Snapshot): Map<string, string> {
  const objects = new Map<string, string>();
  for (const entity of entities) {
    if (entity.object !== undefined) objects.set(entity.id, entity.object);
  }
  // As in resolveParticipant, a persona wins when the pools share an id.
  for (const persona of personas) objects.delete(persona.id);
  return objects;
}

/**
 * Every place a state is written: requirements with the object or subject they belong to, and the property keys of step data
 * and examples, which `keys` may replace.
 */
function walkState(
  snapshot: Snapshot,
  need: (entry: { subject: string; property: string }, prefix: string) => void,
  keys: (object: string, example: Record<string, unknown>) => Record<string, unknown>,
): void {
  const objects = stateObjects(snapshot);
  const visit = (entry: { subject: string; property: string }): void =>
    need(entry, objects.get(entry.subject) ?? entry.subject);
  for (const base of snapshot.useCases) {
    for (const item of [base, ...(base.variants ?? [])]) {
      item.state?.forEach(visit);
      if (typeof item.trigger === "object") item.trigger.state?.forEach(visit);
      for (const entry of [...(item.inputs ?? []), ...(item.outputs ?? [])]) {
        entry.example = keys(entry.object, entry.example);
      }
    }
    for (const step of writtenSteps(base)) {
      for (const data of step.data ?? []) {
        if (data.before) data.before = keys(data.object, data.before);
        if (data.after) data.after = keys(data.object, data.after);
      }
    }
    for (const branch of base.branches ?? []) branch.when.forEach(visit);
    for (const variant of base.variants ?? []) {
      for (const op of variant.steps ?? []) {
        if (op.op === "add_branch" || op.op === "replace_branch") op.branch.when.forEach(visit);
      }
    }
  }
}

/**
 * The spellings of the property a `state:` ref names, per object or subject (C18.7): compared like the checks do, and a ref
 * is never split at a dot. Empty when nothing requires or produces it.
 */
export function stateSpellings(snapshot: Snapshot, ref: string): Map<string, Set<string>> {
  const properties = new Map<string, Set<string>>();
  const add = (prefix: string, property: string): void => {
    const known = properties.get(prefix);
    if (known) known.add(property);
    else properties.set(prefix, new Set([property]));
  };
  walkState(
    snapshot,
    ({ property }, prefix) => add(prefix, property),
    (object, example) => {
      for (const property of Object.keys(example)) add(object, property);
      return example;
    },
  );
  const matches = new Map<string, Set<string>>();
  for (const [prefix, known] of properties) {
    const start = stateRef(prefix, "");
    if (!ref.startsWith(start)) continue;
    const source = ref.slice(start.length);
    const names = normalizedNames([...known, source]);
    const key = (property: string): string => names.get(property)!.join(" ");
    const spellings = [...known].filter((property) => key(property) === key(source));
    if (spellings.length) matches.set(prefix, new Set(spellings));
  }
  return matches;
}

function renameState(snapshot: Snapshot, ref: string, to: string): void {
  const matches = stateSpellings(snapshot, ref);
  const named = (prefix: string, property: string): boolean => !!matches.get(prefix)?.has(property);
  walkState(
    snapshot,
    (entry, prefix) => {
      if (named(prefix, entry.property)) entry.property = to;
    },
    (object, example) =>
      Object.fromEntries(Object.entries(example).map(([key, value]) => [named(object, key) ? to : key, value])),
  );
}

export function applyRename(
  snapshot: Snapshot,
  { ref, to }: { ref: string; to: string },
): Snapshot {
  const next = structuredClone(snapshot);
  const from = ref.slice(ref.indexOf(":") + 1);
  if (ref.startsWith("screen:")) renameScreen(next, from, to);
  else if (ref.startsWith("data_object:")) renameObject(next, from, to);
  else if (ref.startsWith("state:")) renameState(next, ref, to);
  return next;
}
