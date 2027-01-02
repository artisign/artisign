/** What a proposal or a rename touches and breaks (ADR-019 §10, C20). Pure: both snapshots are given, nothing is read. */
import type { SetUseCasesInput } from "../tools/usecases.js";
import type { UseCase } from "../usecases/schema.js";
import { analyzeSnapshot, diffFindings } from "./engine.js";
import { buildModel, dependencyIndex } from "./model.js";
import { compareText } from "./refs.js";
import { stateSpellings, writtenSteps } from "./snapshot.js";
import type { Finding, Snapshot } from "./types.js";

export type ImpactChange = { proposal: SetUseCasesInput } | { rename: { ref: string; to: string } };

export type Impact = {
  /** Sorted ids and screen names, uncapped. A rename names them as they are called now. */
  affected: { use_cases: string[]; screens: string[]; data_objects: string[]; journeys: string[] };
  findings: { introduced: Finding[]; resolved: string[]; open: number };
  upstream: string[];
  downstream: string[];
};

type Touched = Record<keyof Impact["affected"], Set<string>>;

const byId = <T extends { id: string }>(entries: T[]): Map<string, T> =>
  new Map(entries.map((entry) => [entry.id, entry]));

/** Only the keys the proposal gives: what else the entry holds, the call does not touch. */
function given<T extends object>(entry: T, item: Record<string, unknown>): Partial<T> {
  return Object.fromEntries(Object.entries(entry).filter(([key]) => key in item)) as Partial<T>;
}

/** What the given keys of each proposed entry name, before and after the change. */
function touchedByProposal(before: Snapshot, after: Snapshot, proposal: SetUseCasesInput, touched: Touched): void {
  const { use_cases, data_objects, journeys } = touched;
  const ids = (items: Record<string, unknown>[] | undefined): string[] => (items ?? []).map((item) => item.id as string);
  const cases = new Set(ids(proposal.use_cases));
  for (const id of cases) use_cases.add(id);
  for (const id of ids(proposal.data_objects)) data_objects.add(id);
  for (const id of ids(proposal.journeys)) journeys.add(id);
  const stages = new Set(ids(proposal.stages));
  for (const snapshot of [before, after]) {
    const named = <T extends { id: string }>(items: Record<string, unknown>[] | undefined, entries: T[]): Partial<T>[] => {
      const known = byId(entries);
      return (items ?? []).flatMap((item) => {
        const entry = known.get(item.id as string);
        return entry ? [given(entry, item)] : [];
      });
    };
    for (const part of named(proposal.use_cases, snapshot.useCases)) {
      const useCase = { ...part, steps: part.steps ?? [] } as UseCase;
      for (const step of writtenSteps(useCase)) {
        if (step.target) touched.screens.add(step.target.screen);
        for (const { object } of step.data ?? []) data_objects.add(object);
      }
      for (const item of [useCase, ...(useCase.variants ?? [])]) {
        for (const { object } of [...(item.inputs ?? []), ...(item.outputs ?? [])]) data_objects.add(object);
      }
    }
    for (const { fields } of named(proposal.data_objects, snapshot.dataObjects)) {
      for (const { ref } of fields ?? []) if (ref !== undefined) data_objects.add(ref);
    }
    for (const { object } of named(proposal.entities, snapshot.entities)) {
      if (object !== undefined) data_objects.add(object);
    }
    // The snapshot holds no relationship types, so the proposal itself says which object it names.
    for (const { field } of (proposal.relationship_types ?? []) as { field?: { object?: string } }[]) {
      if (field?.object !== undefined) data_objects.add(field.object);
    }
    for (const { use_case } of named(proposal.stages, snapshot.stages)) {
      if (use_case !== undefined) use_cases.add(use_case);
    }
    for (const { visits } of named(proposal.journeys, snapshot.journeys)) {
      for (const meeting of (visits ?? []).flatMap((visit) => visit.meets ?? [])) journeys.add(meeting.journey);
    }
    // A changed stage changes the journeys that visit it, and so does a changed case through a stage that names it (C24).
    const visited = new Set(stages);
    for (const { id, use_case } of snapshot.stages) {
      if (use_case !== undefined && cases.has(use_case)) visited.add(id);
    }
    for (const journey of snapshot.journeys) {
      if (journey.visits.some((visit) => visited.has(visit.stage))) journeys.add(journey.id);
    }
  }
}

function touchedByRename(before: Snapshot, after: Snapshot, ref: string, touched: Touched): void {
  const changed = <T extends { id: string }>(old: T[], next: T[]): string[] => {
    const known = byId(next);
    return old.filter((entry) => JSON.stringify(entry) !== JSON.stringify(known.get(entry.id))).map((entry) => entry.id);
  };
  const name = ref.slice(ref.indexOf(":") + 1);
  for (const id of changed(before.useCases, after.useCases)) touched.use_cases.add(id);
  if (ref.startsWith("screen:")) {
    touched.screens.add(name);
    for (const screen of before.screens) if (screen.variant_of === name) touched.screens.add(screen.name);
    // A flow into the screen is written on the screen it starts on.
    for (const edge of before.edges) if (edge.to_screen === name) touched.screens.add(edge.from_screen);
  } else if (ref.startsWith("data_object:")) {
    touched.data_objects.add(name);
    const others = before.dataObjects.filter((object) => object.fields.some((field) => field.ref === name));
    for (const { id } of others) touched.data_objects.add(id);
    // A state on an entity of the object is a use of it, though the case itself keeps its text.
    for (const { object, caseId } of buildModel(before).requirements) if (object === name) touched.use_cases.add(caseId);
  } else {
    // Every object the plan uses, declared or not: the keys of the life-cycle index.
    const objects = buildModel(before).crud;
    for (const prefix of stateSpellings(before, ref).keys()) if (objects.has(prefix)) touched.data_objects.add(prefix);
  }
}

export function impactOf(
  before: Snapshot,
  after: Snapshot,
  change: ImpactChange,
  { previous, acknowledged }: { previous: Finding[]; acknowledged: ReadonlySet<string> },
): Impact {
  const touched: Touched = { use_cases: new Set(), screens: new Set(), data_objects: new Set(), journeys: new Set() };
  if ("rename" in change) touchedByRename(before, after, change.rename.ref, touched);
  else touchedByProposal(before, after, change.proposal, touched);

  // Both states: a removed output matters to who used it, an added one to who uses it now.
  const upstream = new Set<string>();
  const downstream = new Set<string>();
  for (const snapshot of [before, after]) {
    const dependencies = dependencyIndex(buildModel(snapshot));
    for (const id of touched.use_cases) {
      const found = dependencies(id);
      for (const peer of found.upstream.keys()) if (!touched.use_cases.has(peer)) upstream.add(peer);
      for (const peer of found.downstream.keys()) if (!touched.use_cases.has(peer)) downstream.add(peer);
    }
  }

  // C3: mapping.missing_screen needs screens to be loaded, a write reports mapping_stale instead.
  const compared = (findings: Finding[]): Finding[] => findings.filter((f) => f.check !== "mapping.missing_screen");
  const current = compared(analyzeSnapshot(after).findings);
  const { introduced, resolved } = diffFindings(compared(previous), current);
  const open = (findings: Finding[]): Finding[] => findings.filter((f) => !acknowledged.has(f.id));
  const sorted = (values: Iterable<string>): string[] => [...values].sort(compareText);
  return {
    affected: {
      use_cases: sorted(touched.use_cases),
      screens: sorted(touched.screens),
      data_objects: sorted(touched.data_objects),
      journeys: sorted(touched.journeys),
    },
    findings: { introduced: open(introduced), resolved: sorted(resolved.map((f) => f.id)), open: open(current).length },
    upstream: sorted(upstream),
    downstream: sorted(downstream),
  };
}
