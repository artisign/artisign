/** The last analysis per store, in memory and rebuildable from the project files (ADR-019 §12). */
import type { Store } from "../store/index.js";
import { readVersion } from "../version.js";
import { analyzeSnapshot } from "./engine.js";
import { hasReadError, isComplete, loadAcknowledgements, loadSnapshot, readSources, sha256, unreadableFiles, type Acknowledgements, type Sources } from "./load.js";
import { buildModel } from "./model.js";
import { applyChanges } from "./snapshot.js";
import type { AnalysisResult, Model, Snapshot, SnapshotChanges } from "./types.js";

export type Analysis = { revision: string; snapshot: Snapshot; result: AnalysisResult; unreadable: string[] };
export type Reviewed = Analysis & { model: Model; etag?: string; acknowledgements: Acknowledgements };

/** `complete: false` marks a result computed without all screen data (C4): a write may compare against it, a read may not return it. */
/** `model` is built on first use: only the preview reads it. */
type Entry = { analysis: Analysis; model?: Model; complete: boolean };

const entries = new WeakMap<Store, Entry>();
const running = new WeakMap<Store, { revision: string; entry: Promise<Entry> }>();

async function compute(store: Store, sources: Sources): Promise<Entry> {
  const snapshot = await loadSnapshot(store, sources);
  const analysis = { revision: sources.revision, snapshot, result: analyzeSnapshot(snapshot), unreadable: unreadableFiles(snapshot, sources) };
  const entry = { analysis, complete: true };
  if (!hasReadError(snapshot)) entries.set(store, entry);
  return entry;
}

/** Concurrent callers that see one revision share one computation. */
function current(store: Store, sources: Sources): Entry | Promise<Entry> {
  const cached = entries.get(store);
  if (cached?.complete && cached.analysis.revision === sources.revision) return cached;
  const pending = running.get(store);
  if (pending?.revision === sources.revision) return pending.entry;
  const entry = compute(store, sources).finally(() => {
    if (running.get(store)?.entry === entry) running.delete(store);
  });
  running.set(store, { revision: sources.revision, entry });
  return entry;
}

export async function analyzeStore(store: Store): Promise<Analysis> {
  return (await current(store, await readSources(store))).analysis;
}

/** The complete result for the project as it is now, if one is kept. Reads signatures only, no screen, and computes nothing. */
export async function cachedAnalysis(store: Store): Promise<Analysis | undefined> {
  const { revision } = await readSources(store);
  const cached = entries.get(store);
  return cached?.complete && cached.analysis.revision === revision ? cached.analysis : undefined;
}

/**
 * `analyzeStore` plus the engine's model, what is accepted, and an entity tag that changes with the artisign version. With
 * `includeReviews` the tag also changes with acknowledgements and validation results; the parts that show neither pass
 * `false`. No tag for a result that rests on a read error: nobody may keep it (C37).
 */
export async function analyzeReviewed(store: Store, includeReviews = true): Promise<Reviewed> {
  const sources = await readSources(store);
  const [entry, acknowledgements] = await Promise.all([
    current(store, sources),
    includeReviews ? loadAcknowledgements(store, sources) : { entries: new Map(), invalid: [] },
  ]);
  entry.model ??= buildModel(entry.analysis.snapshot);
  const analysis = { ...entry.analysis, model: entry.model, acknowledgements };
  if (hasReadError(analysis.snapshot)) return analysis;
  const reviews = includeReviews ? ` ${sources.reviewHash}` : "";
  return { ...analysis, etag: `"${sha256(`${sources.revision}${reviews} ${readVersion()}`)}"` };
}

/** The project as it is before a write. */
export type Baseline = { sources: Sources; analysis: Analysis };

/** The last result, or one computed without parsing screens: the cold start never happens inside a write. */
export async function analyzeBeforeWrite(store: Store): Promise<Baseline> {
  const sources = await readSources(store);
  const cached = entries.get(store);
  if (cached?.analysis.revision === sources.revision) return { sources, analysis: cached.analysis };
  const snapshot = await loadSnapshot(store, sources, { parseNodes: false });
  return { sources, analysis: { revision: sources.revision, snapshot, result: analyzeSnapshot(snapshot), unreadable: unreadableFiles(snapshot, sources) } };
}

/** Whether nothing but `written` differs, so the snapshot with the changes applied is the project as it is now. */
function onlyWritten(before: Sources, after: Sources, written: ReadonlySet<string>): boolean {
  if (before.registryKey !== after.registryKey) return false;
  const paths = new Set([...before.signatures.keys(), ...after.signatures.keys()]);
  return [...paths].every((path) => written.has(path) || path === "design-system/tokens.json" || before.signatures.get(path) === after.signatures.get(path));
}

/**
 * The result after a write, from the changes applied to the baseline, never a second read (ADR-019 §12). It is kept for
 * the next call, unless something else changed the project meanwhile.
 */
export async function analyzeAfterWrite(store: Store, before: Baseline, changes: SnapshotChanges, written: string[]): Promise<AnalysisResult> {
  const snapshot = applyChanges(before.analysis.snapshot, changes);
  const result = analyzeSnapshot(snapshot);
  const sources = await readSources(store);
  // A baseline with a read error is not the project, so nothing derived from it is kept (C34.2).
  if (!hasReadError(before.analysis.snapshot) && onlyWritten(before.sources, sources, new Set(written))) {
    const analysis = { revision: sources.revision, snapshot, result, unreadable: unreadableFiles(snapshot, sources) };
    entries.set(store, { analysis, complete: isComplete(snapshot) });
  }
  return result;
}
