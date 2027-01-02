/** `analyze {mode: "validation_plan"}`: resolve the scope, page by step and add what is stored about each step (ADR-019 §11). */
import { analyzeStore } from "../analysis/cache.js";
import {
  ANALYZE_MAX_LIMIT,
  INVALID_FILE_WARNINGS_LIMIT,
  VALIDATION_PLAN_DEFAULT_LIMIT,
} from "../analysis/constants.js";
import { planOf, type PlanScope, type PlanStep } from "../analysis/plan.js";
import { stepState } from "../analysis/validation-status.js";
import type { Store } from "../store/index.js";
import { ScreenLookup } from "../usecases/screens.js";
import type { ValidationResult } from "../usecases/journey-schema.js";
import { ToolError, type Warning } from "./types.js";

const USE_CASE_SCOPE = /^use_case:([^#/]+)(?:#([^#/]+))?(?:\/branch:([^#/]+))?$/;
const JOURNEY_SCOPE = /^journey:([^#/]+)$/;

function parseScope(scope: string | undefined): PlanScope {
  const journey = scope === undefined ? null : JOURNEY_SCOPE.exec(scope);
  if (journey) return { journey: journey[1]! };
  const useCase = scope === undefined ? null : USE_CASE_SCOPE.exec(scope);
  if (useCase) return { useCase: useCase[1]!, variant: useCase[2], branch: useCase[3] };
  const given = scope === undefined ? "scope is required" : `scope "${scope}" does not fit`;
  throw new ToolError(
    "validation_failed",
    `${given} for mode "validation_plan": use use_case:<id>[#<variant>][/branch:<id>] or journey:<persona-id>`,
  );
}

/** The warning for each unreadable plan file, the same in every answer that has one. */
export function invalidFileWarnings(files: string[]): Warning[] {
  return files.map((file) => ({
    kind: "invalid_file",
    target: file,
    message: `${file} is not loaded`,
  }));
}

/** The error text when the file of a use case or journey is there but cannot be read (ADR-019 C32). */
export async function unreadableOwnFile(
  store: Store,
  unreadable: string[],
  kind: "cases" | "journeys",
  id: string,
): Promise<string | undefined> {
  const file = `usecases/${kind}/${id}.json`;
  if (!unreadable.includes(file)) return undefined;
  const { invalid } = await (kind === "cases" ? store.readUseCases() : store.readJourneys());
  const reason = invalid.find((issue) => issue.id === id)?.error;
  return reason === undefined ? `${file} is not loaded` : `${file} is not loaded: ${reason}`;
}

async function presentStep(
  step: PlanStep,
  result: ValidationResult | undefined,
  lookup: ScreenLookup,
): Promise<Record<string, unknown>> {
  const { id, actor, action, via, note, target, data, spec } = step;
  const node =
    target?.node === undefined
      ? undefined
      : ((await lookup.node(target.screen, target.node)) ?? { id: target.node, tag: "", text: "" });
  const { stale, last } = stepState(step, result);
  return {
    id,
    actor,
    action,
    ...(via === undefined ? {} : { via }),
    ...(note === undefined ? {} : { note }),
    ...(target ? { screen: target.screen } : {}),
    ...(node ? { node } : {}),
    ...(data ? { data } : {}),
    spec,
    ...(last ? { last: { result: last.result, ...(stale ? { stale } : {}), at: last.at } } : {}),
  };
}

export async function validationPlan(
  store: Store,
  scope: string | undefined,
  offset: number,
  limit: number | undefined,
): Promise<Record<string, unknown>> {
  const parsed = parseScope(scope);
  const [{ snapshot, unreadable }, { results, invalid }] = await Promise.all([
    analyzeStore(store),
    store.readAllValidations(),
  ]);
  const plan = planOf(snapshot, parsed);
  if (!plan) {
    const broken =
      "journey" in parsed
        ? await unreadableOwnFile(store, unreadable, "journeys", parsed.journey)
        : await unreadableOwnFile(store, unreadable, "cases", parsed.useCase);
    if (broken) throw new ToolError("invalid_state", broken);
    throw new ToolError("not_found", `scope "${scope}" was not found`);
  }

  const recorded = new Map(results.map((result) => [result.id, result]));
  const lookup = new ScreenLookup(store);
  const end = offset + Math.min(limit ?? VALIDATION_PLAN_DEFAULT_LIMIT, ANALYZE_MAX_LIMIT);
  const segments: Record<string, unknown>[] = [];
  let start = 0;
  for (const { steps, preconditions, expect, ...head } of plan.segments) {
    const from = Math.max(offset - start, 0);
    const paged = steps.slice(from, Math.max(end - start, 0));
    start += steps.length;
    if (!paged.length) continue;
    const presented = [];
    for (const step of paged)
      presented.push(await presentStep(step, recorded.get(step.id), lookup));
    // A segment continued from the page before has had its context there.
    segments.push({
      ...head,
      ...(from === 0 ? { preconditions } : {}),
      steps: presented,
      ...(from === 0 ? { expect } : {}),
    });
  }
  const warnings: Warning[] = [
    ...invalidFileWarnings(unreadable),
    ...invalid.map(({ id, error }): Warning => ({
      kind: "invalid_file",
      target: `use_case:${id}`,
      message: error,
    })),
  ];
  return {
    total_steps: start,
    segments,
    gaps: plan.gaps,
    ...(end < start ? { next_cursor: String(end) } : {}),
    ...(warnings.length ? { warnings: warnings.slice(0, INVALID_FILE_WARNINGS_LIMIT) } : {}),
    ...(warnings.length > INVALID_FILE_WARNINGS_LIMIT ? { warning_count: warnings.length } : {}),
  };
}
