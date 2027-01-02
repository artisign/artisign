import type { UseCase } from "../usecases/schema.js";

export const FREQUENT_STEP_LIMIT = 7;
export const FREQUENCY_FACTORS = {
  daily: 365,
  weekly: 52,
  monthly: 12,
  seasonal: 4,
  once: 1,
} as const satisfies Record<NonNullable<UseCase["frequency"]>, number>;

export const INVALID_PATHS_LIMIT = 3;
export const NEVER_CREATED_GAP_MIN_READERS = 2;
export const PLURAL_S_MIN_LENGTH = 4;

// Stored acknowledgements and validation results
export const ACKNOWLEDGEMENT_REASON_MAX = 500;
export const VALIDATION_NOTE_MAX = 2_000;
export const VALIDATION_CAPTURE_MAX = 200;
export const VALIDATION_APP_VERSION_MAX = 200;
export const SPEC_PART_LENGTH = 12;

// Findings on write and in analyze responses
/**
 * Checks that neither a write nor impact reports as introduced, resolved or open (C3, C38.2): a missing screen needs the
 * screens loaded, which `mapping_stale` covers, and a screen only used off any journey repeats the finding of its use case.
 */
export const QUIET_CHECKS: ReadonlySet<string> = new Set(["mapping.missing_screen", "journey.off_journey.screen"]);
export const WRITE_FINDINGS_LIMIT = 10;
export const FINDINGS_DEFAULT_LIMIT = 25;
export const VALIDATION_PLAN_DEFAULT_LIMIT = 30;
export const ANALYZE_MAX_LIMIT = 100;
export const RELATED_LIMIT = 5;
export const NOT_CHECKABLE_GROUPS_LIMIT = 10;
export const NOT_CHECKABLE_REFS_LIMIT = 5;
export const FAMILY_CASES_LIMIT = 3;
export const STALE_ACKNOWLEDGEMENTS_LIMIT = 20;
export const METRICS_LIMIT = 20;
export const INVALID_FILE_WARNINGS_LIMIT = 10;

export const CONTEXT_RELATED_LIMIT = 5;
export const CONTEXT_SCREENS_LIMIT = 10;
export const CONTEXT_DATA_OBJECTS_LIMIT = 5;
export const CONTEXT_USE_CASES_LIMIT = 5;
export const CONTEXT_FLOWS_LIMIT = 5;
export const CONTEXT_VARIANTS_LIMIT = 5;
export const CONTEXT_MISSING_EDGES_LIMIT = 5;
export const CONTEXT_FINDINGS_LIMIT = 5;
/** Every list inside an entry of a `context` response, also the `related` of a finding (C44.1). */
export const CONTEXT_ENTRY_LIMIT = 2;

export const IMPACT_AFFECTED_LIMIT = 50;
export const IMPACT_DEPENDENCIES_LIMIT = 20;

export const SCREEN_READ_CONCURRENCY = 64;
export const PREVIEW_REFETCH_DEBOUNCE_MS = 300;

// Estimates for measuring responses, independent of the item limits above.
export const TOKEN_BUDGETS = {
  finding: 100,
  findingsPage: 2_700,
  context: 2_500,
  impact: 3_000,
  validationStep: 150,
  validationPage: 5_000,
  writeFindings: 1_100,
} as const;

export const PERFORMANCE_TARGETS_MS = {
  analyzeSnapshot: 200,
  unchanged: 50,
  oneFileChanged: 400,
  cold: 3_000,
  writeOverhead: 400,
} as const;
export const CI_PERFORMANCE_FACTOR = 5;
