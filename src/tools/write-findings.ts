/**
 * The findings a `set_use_cases` call introduced or resolved (ADR-019 §9). Nothing here may fail the write: every
 * failure of the analysis is reported back as a text instead.
 */
import { analyzeAfterWrite, analyzeBeforeWrite, analyzeReviewed, type Baseline } from "../analysis/cache.js";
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

/** Call before the first file is written. */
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

async function unknownIds(store: Store, current: Finding[], ids: string[]): Promise<string[]> {
  const known = new Set(current.map((finding) => finding.id));
  const unknown = ids.filter((id) => !known.has(id));
  // A result from the write path lacks screen data for this one check, so ask a complete one.
  if (!unknown.some((id) => id.startsWith(`${LEFT_OUT_CHECK}|`))) return unknown;
  const complete = new Set((await analyzeReviewed(store)).result.findings.map((finding) => finding.id));
  return unknown.filter((id) => !complete.has(id));
}

/** Call after the last file is written. `changesPlan` false (only acknowledgements): no `findings`, only `unknown`. */
export async function finishFindings(
  store: Store,
  { before, failure }: WriteReview,
  changes: SnapshotChanges,
  written: string[],
  changesPlan: boolean,
  acknowledgedIds: string[],
): Promise<WriteFindings> {
  if (!before) return { unknown: [], failure };
  try {
    const after = changesPlan ? await analyzeAfterWrite(store, before, changes, written) : before.analysis.result;
    const unknown = await unknownIds(store, after.findings, acknowledgedIds);
    if (!changesPlan) return { unknown };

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
