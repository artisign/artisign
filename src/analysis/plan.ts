/** The validation plan: what to check in the running app, and the fingerprint a result is recorded against (ADR-019 §11). */
import { createHash } from "node:crypto";
import type { Meeting, Transition } from "../usecases/journey-schema.js";
import type { EffectiveStep } from "../usecases/resolve.js";
import type { StateEntry, UseCaseStep } from "../usecases/schema.js";
import { SPEC_PART_LENGTH } from "./constants.js";
import { allSteps, buildModel } from "./model.js";
import { useCaseRef } from "./refs.js";
import type { CaseModel, CasePath, Model, Snapshot } from "./types.js";
import type { StepSpec } from "./validation-status.js";

export type PlanScope =
  { useCase: string; variant?: string; branch?: string } | { journey: string };

export type PlanStep = StepSpec & Omit<UseCaseStep, "id">;

export type PlanSegment = {
  visit?: string;
  stage?: string;
  next?: Transition[];
  meets?: Meeting[];
  use_case: string;
  variant?: string;
  branch?: string;
  title: string;
  preconditions: {
    state: StateEntry[];
    when?: StateEntry[];
    constellations: string[];
    inputs: { object: string; example: Record<string, unknown> }[];
  };
  steps: PlanStep[];
  expect: { outcome?: string; outputs?: { object: string; example: Record<string, unknown> }[] };
};

export type Plan = { segments: PlanSegment[]; gaps: string[] };

/** JSON with keys sorted by code unit at every level, absent keys dropped. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`);
  return `{${entries.join(",")}}`;
}

const specPart = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, SPEC_PART_LENGTH);

/** State entries as authored: a variant's `change` mark is not part of them. */
const plainState = (entries: (StateEntry & { change?: string })[]): StateEntry[] =>
  entries.map(({ subject, property, value }) => ({ subject, property, value }));

/** SHA-256 of each mapped screen's HTML, as the snapshot carries it. */
export function screenHashes({ screens }: Snapshot): Map<string, string> {
  return new Map(screens.flatMap(({ name, html_hash }) => (html_hash ? [[name, html_hash]] : [])));
}

/** The id and current fingerprint of each given step of an effective case; all of its steps by default. */
export function stepSpecs(
  { useCase, variant }: Pick<CaseModel, "useCase" | "variant">,
  hashes: ReadonlyMap<string, string>,
  steps: EffectiveStep[] = allSteps(useCase),
): (StepSpec & { step: EffectiveStep })[] {
  const state = useCase.state && plainState(useCase.state);
  return steps.map((step) => {
    const branch = useCase.branches?.find((b) => b.steps.includes(step));
    const { actor, action, target, via, data } = step;
    const own = specPart(
      canonicalJson({ actor, action, target, via, data, state, when: branch?.when }),
    );
    const screen = target && hashes.get(target.screen)?.slice(0, SPEC_PART_LENGTH);
    return {
      id: `${useCaseRef(useCase.id, variant)}/${step.id}`,
      spec: screen ? `${own}-${screen}` : own,
      step,
    };
  });
}

/** The steps that make up the validation status of a case, or of one of its branch paths. */
export function validationSpecs(
  item: CaseModel,
  hashes: ReadonlyMap<string, string>,
  branch?: string,
): StepSpec[] {
  const path = item.branches.find((p) => p.branch!.id === branch);
  return stepSpecs(
    item,
    hashes,
    path?.steps.map(({ step }) => step),
  );
}

function segment(item: CaseModel, path: CasePath, hashes: Map<string, string>): PlanSegment {
  const { useCase, variant } = item;
  const { branch } = path;
  const ends = branch && branch.rejoin === undefined;
  const { outcome, outputs } = ends ? { outcome: branch.outcome, outputs: undefined } : useCase;
  const steps = stepSpecs(
    item,
    hashes,
    path.steps.map(({ step }) => step),
  );
  return {
    use_case: useCase.id,
    ...(variant === undefined ? {} : { variant }),
    ...(branch ? { branch: branch.id } : {}),
    title: useCase.title,
    preconditions: {
      state: plainState(useCase.state ?? []),
      ...(branch ? { when: branch.when } : {}),
      constellations: useCase.constellations ?? [],
      inputs: useCase.inputs.map(({ object, example }) => ({ object, example })),
    },
    steps: steps.map(({ id, spec, step }) => {
      const { actor, action, target, via, note, data } = step;
      return { id, actor, action, via, note, target, data, spec };
    }),
    expect: {
      ...(outcome === undefined ? {} : { outcome }),
      ...(outputs === undefined
        ? {}
        : { outputs: outputs.map(({ object, example }) => ({ object, example })) }),
    },
  };
}

/** The main path, or the path of one branch. */
function pathOf(item: CaseModel, branch: string | undefined): CasePath | undefined {
  return branch === undefined ? item.main : item.branches.find((p) => p.branch!.id === branch);
}

/** The case and path a stage stands for; a variant that no longer exists runs the base case. */
function resolveStage(snapshot: Snapshot, model: Model, stageId: string, variant?: string) {
  const stage = snapshot.stages.find((s) => s.id === stageId);
  const cases = model.cases.filter((c) => c.useCase.id === stage?.use_case);
  const item =
    cases.find((c) => c.variant === variant) ?? cases.find((c) => c.variant === undefined);
  return { branch: stage?.branch, item, path: item && pathOf(item, stage?.branch) };
}

/**
 * The steps behind the validation state of every stage (base case) and visit (its variant) that has a case, keyed by
 * `stage:<id>` and `journey:<persona>/<visit>` (C11, C21.5).
 */
export function journeyValidationSpecs(snapshot: Snapshot, model: Model): Map<string, StepSpec[]> {
  const hashes = screenHashes(snapshot);
  const specs = new Map<string, StepSpec[]>();
  function add(ref: string, stageId: string, variant?: string): void {
    const { branch, item, path } = resolveStage(snapshot, model, stageId, variant);
    if (item && path) specs.set(ref, validationSpecs(item, hashes, branch));
  }
  for (const { id } of snapshot.stages) add(`stage:${id}`, id);
  for (const { id, visits } of snapshot.journeys) {
    for (const visit of visits) add(`journey:${id}/${visit.id}`, visit.stage, visit.variant);
  }
  return specs;
}

/** The whole plan of a scope, unpaged; `undefined` when the scope names nothing. */
export function planOf(snapshot: Snapshot, scope: PlanScope): Plan | undefined {
  const model = buildModel(snapshot);
  const hashes = screenHashes(snapshot);
  if (!("journey" in scope)) {
    const item = model.cases.find(
      (c) => c.useCase.id === scope.useCase && c.variant === scope.variant,
    );
    const path = item && pathOf(item, scope.branch);
    return item && path ? { segments: [segment(item, path, hashes)], gaps: [] } : undefined;
  }

  const journey = snapshot.journeys.find((j) => j.id === scope.journey);
  if (!journey) return undefined;
  const plan: Plan = { segments: [], gaps: [] };
  for (const visit of journey.visits) {
    const { item, path } = resolveStage(snapshot, model, visit.stage, visit.variant);
    if (!item || !path) {
      // What an unreadable file would say is unknown, so it is no gap (C32).
      const useCase = snapshot.stages.find((s) => s.id === visit.stage)?.use_case;
      if (
        snapshot.invalid.includes("usecases/stages.json") ||
        snapshot.invalid.includes(`usecases/cases/${useCase}.json`)
      )
        continue;
      const gap = `stage:${visit.stage}`;
      if (!plan.gaps.includes(gap)) plan.gaps.push(gap);
      continue;
    }
    plan.segments.push({
      visit: visit.id,
      stage: visit.stage,
      ...(visit.next ? { next: visit.next } : {}),
      ...(visit.meets ? { meets: visit.meets } : {}),
      ...segment(item, path, hashes),
    });
  }
  return plan;
}
