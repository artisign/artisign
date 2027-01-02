/** How stored validation results compare with the plan as it is now (ADR-019 §11). */
import type { ValidationResult } from "../usecases/journey-schema.js";

export type StepSpec = { id: string; spec: string };
export type StalePart = "step" | "screen";
export type ValidationState = "open" | "pass" | "fail" | "blocked" | "stale" | "partial";
export type StepState = {
  status: Exclude<ValidationState, "partial">;
  stale?: StalePart[];
  last?: Pick<ValidationResult, "result" | "at" | "by" | "note" | "capture" | "app_version">;
};
export type ValidationSummary = {
  status: ValidationState;
  counts: { passed: number; total: number };
};

/** Which parts of a fingerprint (`<step>` or `<step>-<screen>`) changed since it was recorded. */
export function staleParts(recorded: string, current: string): StalePart[] {
  const [step, screen] = recorded.split("-");
  const [currentStep, currentScreen] = current.split("-");
  return [
    ...(step === currentStep ? [] : ["step" as const]),
    ...(screen === currentScreen ? [] : ["screen" as const]),
  ];
}

export function stepState({ spec }: StepSpec, result: ValidationResult | undefined): StepState {
  if (!result) return { status: "open" };
  const stale = staleParts(result.spec, spec);
  const { result: outcome, at, by, note, capture, app_version } = result;
  const last = {
    result: outcome,
    at,
    by,
    ...(note === undefined ? {} : { note }),
    ...(capture === undefined ? {} : { capture }),
    ...(app_version === undefined ? {} : { app_version }),
  };
  return stale.length ? { status: "stale", stale, last } : { status: outcome, last };
}

/** The state of each step and of the whole: the first that applies of fail, blocked, stale, pass, partial, open. */
export function statusOf(
  steps: StepSpec[],
  results: ReadonlyMap<string, ValidationResult>,
): ValidationSummary & { steps: Record<string, StepState> } {
  const states = Object.fromEntries(
    steps.map((step) => [step.id, stepState(step, results.get(step.id))]),
  );
  const all = Object.values(states).map((state) => state.status);
  const passed = all.filter((status) => status === "pass").length;
  const worst = (["fail", "blocked", "stale"] as const).find((status) => all.includes(status));
  const status = worst ?? (!passed ? "open" : passed === all.length ? "pass" : "partial");
  return { status, counts: { passed, total: all.length }, steps: states };
}
