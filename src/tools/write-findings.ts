/**
 * The findings a `set_use_cases` call introduced or resolved (ADR-019 §9). Nothing here may fail the write: every
 * failure of the analysis is reported back as a text instead.
 */
import { analyzeAfterWrite, analyzeBeforeWrite, cachedAnalysis, type Baseline } from "../analysis/cache.js";
import {
  diffFindings,
  WRITE_FINDINGS_LIMIT,
  compareText,
  type Finding,
  type SnapshotChanges,
} from "../analysis/index.js";
import type { Store } from "../store/index.js";

/** Not part of the findings on write: the same response already carries `mapping_stale` (C3). */
const LEFT_OUT_CHECK = "mapping.missing_screen";
/** Neither are screens only used off any journey: the finding of the use case above them says the same. */
const QUIET_CHECKS: ReadonlySet<string> = new Set([LEFT_OUT_CHECK, "journey.off_journey.screen"]);

export type WriteReview = { before?: Baseline; failure?: string };

export type WriteFindings = {
  findings?: Record<string, unknown>;
  /** Acknowledged ids that do not occur after the write. */
  unknown: string[];
  failure?: string;
};

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Call before the first file of a write that changes the plan is written. */
export async function startFindings(store: Store): Promise<WriteReview> {
  try {
    return { before: await analyzeBeforeWrite(store) };
  } catch (err) {
    return { failure: reason(err) };
  }
}

function present({ id, check, severity, refs, message, on_journey }: Finding): Record<string, unknown> {
  return { id, check, severity, refs, message, ...(on_journey ? { on_journey } : {}) };
}

/** A node in `mapping.missing_screen`: a write parses no screen, so its own result cannot say whether the node is there. */
const needsNodes = (id: string): boolean => id.startsWith(`${LEFT_OUT_CHECK}|`) && !id.split("|").at(-1)!.startsWith("screen:");

/**
 * The ids that certainly do not occur (C31). `computed` is the result of this write, if it has one; what it cannot answer
 * is looked up in a complete cached result, and without one an id is not reported: `analyze` lists it as stale.
 */
async function unknownIds(store: Store, computed: Finding[] | undefined, ids: string[]): Promise<string[]> {
  const known = new Set(computed?.map((finding) => finding.id));
  const missing = ids.filter((id) => !known.has(id));
  const answered = (id: string): boolean => computed !== undefined && !needsNodes(id);
  if (missing.every(answered)) return missing;
  // A failed lookup costs the warning, never the findings of the write.
  const cached = await cachedAnalysis(store).catch(() => undefined);
  if (!cached) return missing.filter(answered);
  const complete = new Set(cached.result.findings.map((finding) => finding.id));
  return missing.filter((id) => !complete.has(id));
}

/** Call after the last file is written. `changesPlan` false (only acknowledgements): no analysis, no `findings`, only `unknown`. */
export async function finishFindings(
  store: Store,
  { before, failure }: WriteReview,
  changes: SnapshotChanges,
  written: string[],
  changesPlan: boolean,
  acknowledgedIds: string[],
): Promise<WriteFindings> {
  if (!changesPlan) return { unknown: await unknownIds(store, undefined, acknowledgedIds) };
  if (!before) return { unknown: [], failure };
  try {
    const after = await analyzeAfterWrite(store, before, changes, written);
    const unknown = await unknownIds(store, after.findings, acknowledgedIds);

    const accepted = new Set((await store.readAcknowledgementsLenient()).acknowledgements.map((entry) => entry.id));
    const counted = (finding: Finding): boolean => !QUIET_CHECKS.has(finding.check);
    const diff = diffFindings(before.analysis.result.findings, after.findings);
    const introduced = diff.introduced.filter((finding) => counted(finding) && !accepted.has(finding.id));
    const resolved = diff.resolved.filter(counted).map((finding) => finding.id).sort(compareText);
    return {
      unknown,
      findings: {
        introduced: introduced.slice(0, WRITE_FINDINGS_LIMIT).map(present),
        ...(introduced.length > WRITE_FINDINGS_LIMIT ? { introduced_count: introduced.length } : {}),
        resolved: resolved.slice(0, WRITE_FINDINGS_LIMIT),
        ...(resolved.length > WRITE_FINDINGS_LIMIT ? { resolved_count: resolved.length } : {}),
        open: after.findings.filter((finding) => counted(finding) && !accepted.has(finding.id)).length,
      },
    };
  } catch (err) {
    return { unknown: [], failure: reason(err) };
  }
}
