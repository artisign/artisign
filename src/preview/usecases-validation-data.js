// CHR-1621 — validation state and open findings in the Use Cases tab. Pure data, no DOM. The states are the server's
// (ADR-019 §11, §14); the preview only counts them, words them and filters by them.

export const VALIDATION_LABELS = { pass: "Passed", partial: "Partly passed", fail: "Failed", blocked: "Blocked", stale: "Outdated", open: "Not validated" };

/** The order of the filter menu. */
export const VALIDATION_ORDER = ["fail", "blocked", "stale", "partial", "pass", "open"];

/** The states of one step, in the order the flow sentence names them. */
const STEP_STATES = ["pass", "fail", "blocked", "stale", "open"];

const SEVERITY_WORDS = { inconsistency: ["inconsistency", "inconsistencies"], gap: ["gap", "gaps"], hint: ["hint", "hints"] };
/** Worst first. */
export const SEVERITY_ORDER = ["inconsistency", "gap", "hint"];

/** "1 gap", "2 inconsistencies". */
export const severityText = (severity, count) => `${count} ${SEVERITY_WORDS[severity][count === 1 ? 0 : 1]}`;

/** `useCases` is the summary of GET /api/validation (id -> { status }). */
export const projectValidates = (useCases) => Object.values(useCases ?? {}).some((entry) => entry.status !== "open");

export const caseValidates = (steps) => Object.values(steps ?? {}).some((step) => step.status !== "open");

export function stepCounts(steps) {
  const counts = Object.fromEntries(STEP_STATES.map((state) => [state, 0]));
  for (const { status } of Object.values(steps ?? {})) if (status in counts) counts[status]++;
  return counts;
}

/** `validated`: the case has a result anywhere, so a flow without one is counted as not validated. */
export function flowSentence(steps, validated = caseValidates(steps)) {
  if (!validated || Object.keys(steps).length === 0) return "";
  const counts = stepCounts(steps);
  return `In the app: ${STEP_STATES.filter((s) => counts[s] > 0).map((s) => `${counts[s]} ${VALIDATION_LABELS[s].toLowerCase()}`).join(", ")}`;
}

export function staleText(stale, screen) {
  const step = stale.includes("step");
  if (!stale.includes("screen") || !screen) return "The step was changed after this check.";
  return step ? `The step and the screen ${screen} were changed after this check.` : `The screen ${screen} was changed after this check.`;
}

const LAST_RESULT = { pass: "It had passed.", fail: "It had failed.", blocked: "It was blocked." };

export const lastResultText = (result) => LAST_RESULT[result] ?? "";

/** The step the drawer opens on when Analysis leads to a case; `steps` is in the order of the plan. */
export function firstStepToOpen(steps, named) {
  for (const status of ["fail", "blocked", "stale"]) {
    const found = Object.keys(steps).find((ref) => steps[ref].status === status);
    if (found !== undefined) return found;
  }
  return named !== undefined && Object.hasOwn(steps, named) ? named : null;
}

/** Open findings per use case: the case owns any ref of the finding (ADR-019 C11), one finding once per case. */
export function findingsByUseCase(findings) {
  const byCase = new Map();
  for (const finding of findings ?? []) {
    if (finding.acknowledged) continue;
    const owners = new Set();
    for (const ref of [...finding.refs, ...(finding.related ?? [])]) {
      const owner = /^use_case:([^/#]+)/.exec(ref)?.[1];
      if (owner !== undefined) owners.add(owner);
    }
    for (const id of owners) {
      const counts = byCase.get(id) ?? { inconsistency: 0, gap: 0, hint: 0 };
      counts[finding.severity]++;
      byCase.set(id, counts);
    }
  }
  return byCase;
}

/** The two list filters that work on the responses: several states mean "or", both filters together mean "and". */
export function matchesMarks({ states, hasFindings }, id, { validation, findings }) {
  if (states.length > 0 && !states.includes(validation?.[id]?.status ?? "open")) return false;
  return !hasFindings || Boolean(findings?.has(id));
}
