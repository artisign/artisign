import type { Acknowledgement, Journey, Stage, ValidationResult } from "../usecases/journey-schema.js";
import type { ArtisignConfig } from "../init/artisign-config.js";
import type { DataObject, PersonaPool, UseCase, World } from "../usecases/schema.js";

export type TokensDocument = Record<string, Record<string, unknown>>;

export type FlowRecord = {
  from: string; // "screen.node-id"
  event: string;
  to: string;
  // Absent on older records means "screen", the original default shape.
  to_kind?: "screen" | "node";
};

export type VariantKind = "state" | "overlay" | "step";

/** `variant_of`/`variant_kind` (ADR-006) are both present or both absent; old sidecars carry neither. */
export type ScreenMeta = { notes: string; tags: string[]; variant_of?: string; variant_kind?: VariantKind; flow_role?: "start" | "terminal" };

/** A field object, not a bare string, so a later field (e.g. a title) is additive without a breaking shape change. */
export type TagMeta = { notes: string };

export type MockupVariantMeta = { id: string; title: string; description: string };

export type MockupMeta = { title?: string; description?: string; tags?: string[]; variants: MockupVariantMeta[] };

export type DesignDecision = {
  id: string;
  date: string;
  title: string;
  body: string;
  status: "active" | "superseded";
};

export type DesignSystemMeta = {
  idea: string;
  decisions: DesignDecision[];
  component_usage: Record<string, string>;
  pattern_usage: Record<string, string>;
};

export type ChangeCategory =
  | "screen"
  | "component"
  | "pattern"
  | "tokens"
  | "flows"
  | "comments"
  | "config"
  | "design_system_meta"
  | "mockup"
  | "asset"
  | "tag_meta"
  | "usecases"
  | "other";

export type ProjectChangeEvent = {
  type: "add" | "change" | "unlink";
  /** Path relative to the project root. */
  path: string;
  category: ChangeCategory;
};

/** Why `commit()` returned a `null` sha — never thrown, always reported. */
export type CommitSkippedReason =
  | "disabled"
  | "nested_repo"
  | "nothing_to_commit"
  | "operation_in_progress"
  | `git_error: ${string}`;

export type CommitResult = {
  sha: string | null;
  skipped_reason?: CommitSkippedReason;
};

/** Why `headCommit()` returned a `null` sha. */
export type HeadReason = "no_repo" | "no_commits" | "git_error";

export type HeadCommitResult = {
  sha: string | null;
  head_reason?: HeadReason;
};

/** A case file that failed to parse or validate — reported, never thrown, so one bad file cannot hide the rest. */
export type UseCaseFileIssue = { id: string; error: string };

/** One entry of a pool file (`personas.json`, `world.json`, `data-objects.json`) that failed to validate. `list` is the array it sits in, `index` its position there; `id` is absent when the entry has none. */
export type PoolEntryIssue = { file: string; list: PoolList; index: number; id?: string; error: string };
export type PoolList = "dimensions" | "personas" | "entities" | "relationship_types" | "constellations" | "objects" | "stages" | "acknowledgements";

/**
 * The single boundary for all filesystem access. Every part of the codebase
 * that needs to read or write project state goes through this interface —
 * no direct `fs` calls anywhere else (see CLAUDE.md / ADR-001).
 */
export interface Store {
  readonly projectDir: string;

  readArtisignConfig(): Promise<ArtisignConfig>;
  writeArtisignConfig(config: ArtisignConfig): Promise<void>;

  listScreens(): Promise<string[]>;
  readScreen(name: string): Promise<string>;
  writeScreen(name: string, html: string): Promise<void>;
  deleteScreen(name: string): Promise<void>;
  /** ISO 8601 modification time of the screen: the newer of its HTML file and its optional sidecar; propagates `ENOENT` for a missing screen. */
  screenMtime(name: string): Promise<string>;
  /**
   * ISO 8601 time of the newest write to any project source (config, screens,
   * design system, mockups, tags, flows, comments); never `.artisign/` or
   * `.git/`. `undefined` when none exists.
   */
  lastWriteAt(): Promise<string | undefined>;

  /** Missing sidecar file yields `{ notes: "", tags: [] }`, never an error. */
  readScreenMeta(name: string, options?: { strict?: boolean }): Promise<ScreenMeta>;
  writeScreenMeta(name: string, meta: ScreenMeta): Promise<void>;

  /**
   * Tag-level notes (`tags/<tag>.meta.json`, filename lowercased — see
   * `readTagMeta`) — a feature spec spanning several screens, set once
   * instead of duplicated into every tagged screen's own notes. Every tag
   * name here is whatever screens/mockups happen to carry; there is no
   * separate "list of tags" concept.
   */
  listTagMetas(): Promise<string[]>;
  /** Missing sidecar file yields `{ notes: "" }`, never an error. */
  readTagMeta(tag: string): Promise<TagMeta>;
  writeTagMeta(tag: string, meta: TagMeta): Promise<void>;

  listComponents(): Promise<string[]>;
  readComponent(name: string): Promise<string>;
  writeComponent(name: string, html: string): Promise<void>;
  deleteComponent(name: string): Promise<void>;

  listPatterns(): Promise<string[]>;
  readPattern(name: string): Promise<string>;
  writePattern(name: string, html: string): Promise<void>;
  deletePattern(name: string): Promise<void>;

  listMockups(): Promise<string[]>;

  /**
   * Unlike `readScreenMeta`, a missing `mockup.json` here propagates its
   * `ENOENT` rather than yielding empty defaults — deliberate: it lets
   * callers tell "this mockup doesn't exist" apart from "this mockup exists
   * but has no variants yet". Malformed JSON (unparsable, or the wrong
   * shape) still yields `{ variants: [] }` via a lenient sanitizer, same as
   * the screen sidecar. Do not "fix" this to match `readScreenMeta`.
   */
  readMockupMeta(name: string): Promise<MockupMeta>;
  writeMockupMeta(name: string, meta: MockupMeta): Promise<void>;

  /** Missing variant file propagates its `ENOENT`. */
  readMockupVariant(name: string, variantId: string): Promise<string>;
  writeMockupVariant(name: string, variantId: string, html: string): Promise<void>;
  /** No-op if the variant file doesn't exist. */
  deleteMockupVariant(name: string, variantId: string): Promise<void>;
  /** Removes the whole mockup directory, meta and all variants. */
  deleteMockup(name: string): Promise<void>;

  readTokens(): Promise<TokensDocument>;
  writeTokens(tokens: TokensDocument): Promise<void>;

  /** Missing sidecar file yields empty defaults, never an error. */
  readDesignSystemMeta(): Promise<DesignSystemMeta>;
  writeDesignSystemMeta(meta: DesignSystemMeta): Promise<void>;

  readFlows(): Promise<FlowRecord[]>;
  writeFlows(flows: FlowRecord[]): Promise<void>;

  readComments(): Promise<string[]>;
  appendComment(line: string): Promise<void>;

  /**
   * Reads a project asset (e.g. an image referenced from a screen or
   * component as `assets/hero.png`) by its path relative to `assets/`
   * (i.e. `"hero.png"`, not `"assets/hero.png"`). Rejects a path that
   * would escape the `assets/` directory. Propagates its `ENOENT` — a
   * missing asset is the caller's problem to render visibly, not this
   * method's to paper over.
   */
  readAsset(relPath: string): Promise<Buffer>;

  /**
   * Use cases live under `usecases/` and are optional:
   * nothing is created until the first write, and every read of a project
   * without the folder yields empty results. The two pool files are rewritten
   * whole (`personas.json`, `world.json`, `data-objects.json`); each case is its own file
   * (`cases/<id>.json`) so thousands stay cheap and diffs stay small. A pool
   * file that no longer validates throws (naming the file) rather than being
   * coerced — a hand edit must not be silently dropped by the next write.
   */
  /** Strict: throws `InvalidFileError` when any entry is invalid. What a write starts from, so a bad entry is never dropped by the next write. */
  readPersonaPool(): Promise<PersonaPool>;
  /** Read path: valid entries are kept, each invalid one is listed in `invalid`. A file that is not JSON or has the wrong top-level shape still throws `InvalidFileError`. */
  readPersonaPoolLenient(): Promise<{ pool: PersonaPool; invalid: PoolEntryIssue[] }>;
  writePersonaPool(pool: PersonaPool): Promise<void>;
  readWorld(): Promise<World>;
  readWorldLenient(): Promise<{ world: World; invalid: PoolEntryIssue[] }>;
  writeWorld(world: World): Promise<void>;
  readDataObjects(): Promise<DataObject[]>;
  readDataObjectsLenient(): Promise<{ objects: DataObject[]; invalid: PoolEntryIssue[] }>;
  /** Whether `usecases/data-objects.json` exists: data-model checks (`unknown_data_object`, `state_value_mismatch`, …) apply only then, even if it lists no object. */
  dataModelExists(): Promise<boolean>;
  writeDataObjects(objects: DataObject[]): Promise<void>;
  /** Sorted ids of the case files; `[]` without a `usecases/cases/` folder. */
  listUseCaseIds(): Promise<string[]>;
  /** Propagates `ENOENT` for a missing case; throws naming the file when it does not validate. */
  readUseCase(id: string): Promise<UseCase>;
  /** Every case, sorted by id; files that do not validate are listed in `invalid` instead. Unchanged files are not re-parsed. */
  readUseCases(): Promise<{ useCases: UseCase[]; invalid: UseCaseFileIssue[] }>;
  writeUseCase(useCase: UseCase): Promise<void>;
  /** No-op if the case does not exist. */
  deleteUseCase(id: string): Promise<void>;

  /** Stages and journeys (`usecases/stages.json`, `usecases/journeys/<persona-id>.json`); missing files read as empty. */
  /** Strict: throws `InvalidFileError` when the file or any entry is invalid. */
  readStages(): Promise<Stage[]>;
  /** Read path: valid entries are kept. `unreadable` is set instead of throwing when there is nothing to salvage. */
  readStagesLenient(): Promise<{ stages: Stage[]; invalid: PoolEntryIssue[]; unreadable?: string }>;
  writeStages(stages: Stage[]): Promise<void>;
  /** Propagates `ENOENT` for a missing journey; throws `InvalidFileError` when it does not validate. */
  readJourney(id: string): Promise<Journey>;
  /** Every journey, sorted by id; files that do not validate are listed in `invalid` instead. */
  readJourneys(): Promise<{ journeys: Journey[]; invalid: UseCaseFileIssue[] }>;
  writeJourney(journey: Journey): Promise<void>;
  /** No-op if the journey does not exist. */
  deleteJourney(id: string): Promise<void>;

  /** Validation results (`usecases/validations/<use-case-id>.json`). Strict: throws `InvalidFileError`; no file reads as empty. */
  readValidations(useCaseId: string): Promise<ValidationResult[]>;
  /** The results of every case; files that do not validate are listed in `invalid` instead. */
  readAllValidations(): Promise<{ results: ValidationResult[]; invalid: UseCaseFileIssue[] }>;
  writeValidations(useCaseId: string, results: ValidationResult[]): Promise<void>;
  /** Whether there was a file to delete. */
  deleteValidations(useCaseId: string): Promise<boolean>;

  /**
   * Project-relative path to `ino:mtimeMs:size` of every file plan analysis is computed from: `usecases/**` (JSON), `flows.json`,
   * `screens/*.html`, `screens/*.meta.json` and `design-system/tokens.json`. Reads no content; a missing file is left out.
   */
  sourceSignatures(): Promise<Map<string, string>>;

  /** Accepted findings (`usecases/acknowledgements.json`); a missing file reads as empty. */
  /** Strict: throws `InvalidFileError` when the file or any entry is invalid. */
  readAcknowledgements(): Promise<Acknowledgement[]>;
  /** Read path: valid entries are kept. `unreadable` is set instead of throwing when there is nothing to salvage. */
  readAcknowledgementsLenient(): Promise<{ acknowledgements: Acknowledgement[]; invalid: PoolEntryIssue[]; unreadable?: string }>;
  writeAcknowledgements(acknowledgements: Acknowledgement[]): Promise<void>;

  /** Derived cache under `.artisign/`. `undefined` when no cache exists yet. */
  readCacheIndex(): Promise<unknown | undefined>;
  writeCacheIndex(index: unknown): Promise<void>;

  /**
   * Watches the project folder for external changes, debounced, ignoring
   * `.artisign/`. Returns an unwatch function.
   */
  watch(onChange: (event: ProjectChangeEvent) => void): () => void;

  /**
   * Commits all current changes when `autoCommit` is enabled in `artisign.json`.
   * `sha` is `null` when auto-commit is disabled, there is nothing to
   * commit, the project dir is nested inside an outer repo, or the commit
   * failed, or a merge, cherry-pick, revert, rebase or `git am` is unfinished (`operation_in_progress`) — nothing is staged then — `skipped_reason` says which (failures never break the write).
   */
  commit(message: string): Promise<CommitResult>;

  /**
   * Same as `commit`, but records only `paths` (project-relative) — what one
   * call itself wrote or deleted — and leaves every other change uncommitted.
   * A deleted path that was never committed is dropped; with nothing left the
   * result is `nothing_to_commit`. A deletion that is already staged is
   * committed; during an unfinished merge, cherry-pick, revert, rebase or `git am`
   * nothing is staged or committed and the result is `operation_in_progress`. Used for writes that arrive from the preview.
   */
  commitPaths(message: string, paths: string[]): Promise<CommitResult>;

  /** Current HEAD commit sha, or `null` (with `head_reason`) when there is no repo, no commits yet, or a git error. */
  headCommit(): Promise<HeadCommitResult>;
}
