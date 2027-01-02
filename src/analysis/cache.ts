/** The last analysis per store, in memory and rebuildable from the project files (ADR-019 §12). */
import type { Store } from "../store/index.js";
import type { Acknowledgement } from "../usecases/journey-schema.js";
import { analyzeModel } from "./engine.js";
import { loadAcknowledgements, loadSnapshot, readSources, sha256, type Sources } from "./load.js";
import { buildModel } from "./model.js";
import type { AnalysisResult, Model, Snapshot } from "./types.js";

export type Analysis = { revision: string; snapshot: Snapshot; result: AnalysisResult };
export type TaggedAnalysis = Analysis & { model: Model; etag: string; acknowledgements: Acknowledgement[]; invalid: string[] };

/** `complete: false` marks a result computed without all screen data (C4): a write may compare against it, a read may not return it. */
type Entry = { analysis: Analysis; model: Model; complete: boolean };

const entries = new WeakMap<Store, Entry>();
const running = new WeakMap<Store, { revision: string; entry: Promise<Entry> }>();

async function compute(store: Store, sources: Sources): Promise<Entry> {
  const snapshot = await loadSnapshot(store, sources);
  const model = buildModel(snapshot);
  const analysis = { revision: sources.revision, snapshot, result: analyzeModel(model) };
  const entry = { analysis, model, complete: true };
  entries.set(store, entry);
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

/** The preview shares the engine's model. Only findings and journeys depend on review files. */
export async function analyzeStoreTagged(store: Store, includeReviews = true): Promise<TaggedAnalysis> {
  const sources = await readSources(store);
  const { analysis, model } = await current(store, sources);
  const review = includeReviews ? await loadAcknowledgements(store, sources) : undefined;
  const tag = includeReviews ? sha256(`${sources.revision} ${sources.reviewHash}`) : sources.revision;
  return {
    ...analysis,
    model,
    etag: `"${tag}"`,
    acknowledgements: review?.entries ?? [],
    invalid: [...analysis.snapshot.invalid, ...(review?.invalid ?? [])].sort(),
  };
}
