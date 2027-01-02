/** The last analysis per store, in memory and rebuildable from the project files (ADR-019 §12). */
import type { Store } from "../store/index.js";
import { readVersion } from "../version.js";
import { analyzeSnapshot } from "./engine.js";
import { hasReadError, loadSnapshot, readSources, sha256, unreadableFiles, type Sources } from "./load.js";
import type { AnalysisResult, Snapshot } from "./types.js";

export type Analysis = { revision: string; snapshot: Snapshot; result: AnalysisResult; unreadable: string[] };

/** `complete: false` marks a result computed without all screen data (C4): a write may compare against it, a read may not return it. */
type Entry = { analysis: Analysis; complete: boolean };

const entries = new WeakMap<Store, Entry>();
const running = new WeakMap<Store, { revision: string; analysis: Promise<Analysis> }>();

async function compute(store: Store, sources: Sources): Promise<Analysis> {
  const snapshot = await loadSnapshot(store, sources);
  const analysis = { revision: sources.revision, snapshot, result: analyzeSnapshot(snapshot), unreadable: unreadableFiles(snapshot, sources) };
  if (!hasReadError(snapshot)) entries.set(store, { analysis, complete: true });
  return analysis;
}

/** Concurrent callers that see one revision share one computation. */
function current(store: Store, sources: Sources): Analysis | Promise<Analysis> {
  const cached = entries.get(store);
  if (cached?.complete && cached.analysis.revision === sources.revision) return cached.analysis;
  const pending = running.get(store);
  if (pending?.revision === sources.revision) return pending.analysis;
  const analysis = compute(store, sources).finally(() => {
    if (running.get(store)?.analysis === analysis) running.delete(store);
  });
  running.set(store, { revision: sources.revision, analysis });
  return analysis;
}

export async function analyzeStore(store: Store): Promise<Analysis> {
  return current(store, await readSources(store));
}

/**
 * `analyzeStore` plus an entity tag that also changes with acknowledgements, validation results and the artisign version.
 * No tag for a result that rests on a read error: nobody may keep it (C37).
 */
export async function analyzeStoreTagged(store: Store): Promise<Analysis & { etag?: string }> {
  const sources = await readSources(store);
  const analysis = await current(store, sources);
  if (hasReadError(analysis.snapshot)) return analysis;
  return { ...analysis, etag: `"${sha256(`${sources.revision} ${sources.reviewHash} ${readVersion()}`)}"` };
}
