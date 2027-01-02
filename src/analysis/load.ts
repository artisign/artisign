/**
 * The only file of the analysis that touches the Store. It keeps, per store and in memory, what is expensive to derive from a file
 * (sidecar, HTML hash, node ids, edges), each entry valid while the signature of its file is unchanged (ADR-019 C8).
 */
import { createHash } from "node:crypto";
import { collectFills, loadRegistry, type DesignSystemRegistry } from "../model/index.js";
import { parseScreen } from "../model/parser.js";
import type { FlowRecord, PoolEntryIssue, ScreenMeta, Store } from "../store/index.js";
import { variantFields, variantLinks } from "../tools/variants.js";
import type { Acknowledgement } from "../usecases/journey-schema.js";
import { InvalidFileError } from "../usecases/schema.js";
import { SCREEN_READ_CONCURRENCY } from "./constants.js";
import { compareText } from "./refs.js";
import { writtenSteps } from "./snapshot.js";
import type { Edge, ScreenInfo, Snapshot } from "./types.js";

type CachedScreen = {
  /** No `value`: the file is there and cannot be read. */
  meta?: { signature: string; value?: ScreenMeta };
  hash?: { signature: string; value: string };
  /** No `value`: the markup cannot be parsed. */
  nodes?: { signature: string; registryKey: string; value?: ReadonlySet<string> };
};

type State = {
  screens: Map<string, CachedScreen>;
  acknowledgements?: { signature: string; value: Acknowledgements };
  /** No `value`: flows.json cannot be read. */
  edges?: { signature: string; value?: Edge[] };
  registry?: { input: string; value: DesignSystemRegistry; key: string; invalidTokens: boolean };
  /** Serialises parsing, which is synchronous, so the event loop gets a turn after every screen. */
  parsing: Promise<unknown>;
};

/** What `usecases/acknowledgements.json` holds, and what of it could not be read. */
export type Acknowledgements = { entries: Map<string, Acknowledgement>; invalid: PoolEntryIssue[]; unreadable?: string };

export type Sources = {
  signatures: Map<string, string>;
  registry: DesignSystemRegistry;
  registryKey: string;
  invalidTokens: boolean;
  /** The token file could not be read just now, so the registry is not the one of its content. */
  unreadTokens: boolean;
  /** Changes whenever a file findings depend on changes. */
  revision: string;
  /** Acknowledgements and validation results: they do not change findings, but what HTTP returns for them. */
  reviewHash: string;
};

const states = new WeakMap<Store, State>();
const passing = new WeakSet<Snapshot>();

/** Whether reading failed while the snapshot was loaded: nothing derived from it may be kept (C34.2). */
export function hasReadError(snapshot: Snapshot): boolean {
  return passing.has(snapshot);
}

/** An error of the file system, as opposed to content that cannot be parsed: the next read may succeed. */
function isReadError(err: unknown): boolean {
  const { code } = err as NodeJS.ErrnoException;
  return typeof code === "string" && /^E[A-Z]+$/.test(code);
}

function stateOf(store: Store): State {
  let state = states.get(store);
  if (!state) {
    state = { screens: new Map(), parsing: Promise.resolve() };
    states.set(store, state);
  }
  return state;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const ACKNOWLEDGEMENTS_FILE = "usecases/acknowledgements.json";
const isReviewFile = (path: string): boolean => path === ACKNOWLEDGEMENTS_FILE || path.startsWith("usecases/validations/");

const TOKENS_FILE = "design-system/tokens.json";

/** File signatures and the registry key. Reads content only when the token file or the component names changed. */
export async function readSources(store: Store): Promise<Sources> {
  const state = stateOf(store);
  const [signatures, components] = await Promise.all([store.sourceSignatures(), store.listComponents()]);
  const input = JSON.stringify([signatures.get(TOKENS_FILE) ?? "", components]);
  let registered = state.registry;
  let unreadTokens = false;
  if (registered?.input !== input) {
    let value: DesignSystemRegistry;
    let invalidTokens = false;
    try {
      value = await loadRegistry(store, components);
    } catch (err) {
      unreadTokens = signatures.has(TOKENS_FILE) && isReadError(err);
      // A missing file is a project without tokens; only one that is there is worth a warning (C25.2).
      invalidTokens = signatures.has(TOKENS_FILE);
      value = { componentNames: new Set(components), tokenPaths: new Set(), tokenFlatNames: new Set() };
    }
    const key = sha256(JSON.stringify([[...value.componentNames].sort(), [...value.tokenFlatNames].sort()]));
    registered = { input, value, key, invalidTokens };
    if (!unreadTokens) state.registry = registered;
  }
  const { value: registry, key: registryKey, invalidTokens } = registered;
  const analysed: string[] = [];
  // Readability changes warnings even when the registry still has no token names.
  if (invalidTokens) analysed.push(TOKENS_FILE);
  const reviews: string[] = [];
  for (const [path, signature] of signatures) {
    // The registry key stands for the token file: a changed token value changes no finding.
    if (path === TOKENS_FILE) continue;
    (isReviewFile(path) ? reviews : analysed).push(`${path} ${signature}`);
  }
  return {
    signatures,
    registry,
    registryKey,
    invalidTokens,
    unreadTokens,
    revision: sha256([...analysed.sort(), `registry ${registryKey}`].join("\n")),
    reviewHash: sha256(reviews.sort().join("\n")),
  };
}

/** Runs `task` on every item, at most `SCREEN_READ_CONCURRENCY` at a time. */
async function forEachLimited<T>(items: T[], task: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < items.length; i = next++) await task(items[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(SCREEN_READ_CONCURRENCY, items.length) }, worker));
}

/** Ids of all nodes and addressable slot fills; undefined when the screen does not parse. */
function parseNodeIds(html: string, name: string, registry: DesignSystemRegistry): Set<string> | undefined {
  try {
    const { doc } = parseScreen(html, name, registry);
    const ids = new Set(Object.keys(doc.nodes));
    for (const { sub } of collectFills(doc)) if (sub.id !== undefined) ids.add(sub.id);
    return ids;
  } catch {
    return undefined;
  }
}

async function ignoreMissing<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/** Which screens steps map, and which of them by node. */
function mappedScreens(useCases: Snapshot["useCases"]): { mapped: Set<string>; byNode: Set<string> } {
  const mapped = new Set<string>();
  const byNode = new Set<string>();
  for (const useCase of useCases) {
    for (const { target } of writtenSteps(useCase)) {
      if (!target) continue;
      mapped.add(target.screen);
      if (target.node !== undefined) byNode.add(target.screen);
    }
  }
  return { mapped, byNode };
}

/** Adds the sidecars and screens it cannot read to `invalid`, and to `unread` those the next call has to read again. */
async function loadScreens(store: Store, sources: Sources, useCases: Snapshot["useCases"], parseNodes: boolean, invalid: Set<string>, unread: Set<string>): Promise<ScreenInfo[]> {
  const state = stateOf(store);
  const { signatures, registry, registryKey } = sources;
  const names = [...signatures.keys()]
    .filter((path) => path.startsWith("screens/") && path.endsWith(".html"))
    .map((path) => path.slice("screens/".length, -".html".length))
    .sort(compareText);
  const known = new Set(names);
  for (const name of state.screens.keys()) if (!known.has(name)) state.screens.delete(name);
  const { mapped, byNode } = mappedScreens(useCases);
  const metas = new Map<string, ScreenMeta>();
  const infos = new Map<string, Pick<ScreenInfo, "html_hash" | "nodes">>();

  await forEachLimited(names, async (name) => {
    let cached = state.screens.get(name);
    if (!cached) {
      cached = {};
      state.screens.set(name, cached);
    }
    const metaSignature = signatures.get(`screens/${name}.meta.json`);
    if (metaSignature === undefined) {
      cached.meta = undefined;
    } else {
      if (cached.meta?.signature !== metaSignature) {
        try {
          cached.meta = { signature: metaSignature, value: await store.readScreenMeta(name, { strict: true }) };
        } catch (err) {
          if (isReadError(err)) unread.add(`screens/${name}.meta.json`);
          cached.meta = isReadError(err) ? undefined : { signature: metaSignature };
        }
      }
      if (cached.meta?.value) metas.set(name, cached.meta.value);
      else invalid.add(`screens/${name}.meta.json`);
    }
    if (!mapped.has(name)) return;
    const signature = signatures.get(`screens/${name}.html`)!;
    const hasNodes = (): boolean => cached.nodes?.signature === signature && cached.nodes.registryKey === registryKey;
    const needsNodes = parseNodes && byNode.has(name) && !hasNodes();
    if (needsNodes || cached.hash?.signature !== signature) {
      const html = await ignoreMissing(store.readScreen(name));
      if (html === undefined) return;
      cached.hash = { signature, value: sha256(html) };
      if (needsNodes) {
        const parsed = state.parsing.then(async () => {
          const value = parseNodeIds(html, name, registry);
          await new Promise((resolve) => setImmediate(resolve));
          return value;
        });
        state.parsing = parsed.catch(() => undefined);
        cached.nodes = { signature, registryKey, value: await parsed };
      }
    }
    const nodes = byNode.has(name) && hasNodes() ? cached.nodes!.value : undefined;
    if (byNode.has(name) && hasNodes() && !nodes) invalid.add(`screens/${name}.html`);
    infos.set(name, { html_hash: cached.hash.value, ...(nodes ? { nodes } : {}) });
  });

  const noMeta: ScreenMeta = { notes: "", tags: [] };
  const ordered = names.map((name) => metas.get(name) ?? noMeta);
  const links = variantLinks(names, ordered);
  return names.map((name, i) => {
    const { flow_role } = ordered[i]!;
    return { name, ...variantFields(links.get(name)), ...(flow_role ? { flow_role } : {}), ...infos.get(name) };
  });
}

function toEdge({ from, event, to, to_kind }: FlowRecord): Edge {
  const dot = from.indexOf(".");
  return {
    from_screen: dot < 0 ? from : from.slice(0, dot),
    from_node: dot < 0 ? "" : from.slice(dot + 1),
    event,
    to_screen: to_kind === "node" ? to.split(".", 1)[0]! : to,
  };
}

async function loadEdges(store: Store, signature: string | undefined, invalid: Set<string>, unread: Set<string>): Promise<Edge[]> {
  if (signature === undefined) return [];
  const state = stateOf(store);
  if (state.edges?.signature !== signature) {
    try {
      state.edges = { signature, value: (await store.readFlows()).map(toEdge) };
    } catch (err) {
      if (isReadError(err)) unread.add("flows.json");
      state.edges = isReadError(err) ? undefined : { signature };
    }
  }
  if (!state.edges?.value) invalid.add("flows.json");
  return state.edges?.value ?? [];
}

/** A pool file there is nothing to salvage from is listed as invalid, like a single bad entry. */
async function lenient<T>(file: string, read: Promise<T>, empty: T, invalid: Set<string>): Promise<T> {
  try {
    return await read;
  } catch (err) {
    if (!(err instanceof InvalidFileError)) throw err;
    invalid.add(file);
    return empty;
  }
}

/** Whether the snapshot has everything a read needs about the screens steps map; without it a result is partial (C4). */
export function isComplete({ screens, useCases, invalid }: Snapshot): boolean {
  const { mapped, byNode } = mappedScreens(useCases);
  return screens.every(({ name, html_hash, nodes }) => (!mapped.has(name) || html_hash !== undefined) && (!byNode.has(name) || nodes !== undefined || invalid.includes(`screens/${name}.html`)));
}

export async function loadAcknowledgements(store: Store, sources: Sources): Promise<Acknowledgements> {
  const state = stateOf(store);
  const signature = sources.signatures.get(ACKNOWLEDGEMENTS_FILE) ?? "";
  if (state.acknowledgements?.signature !== signature) {
    const { acknowledgements, invalid, unreadable } = await store.readAcknowledgementsLenient();
    const value = { entries: new Map(byId(acknowledgements).map((entry) => [entry.id, entry])), invalid, ...(unreadable === undefined ? {} : { unreadable }) };
    state.acknowledgements = { signature, value };
  }
  return state.acknowledgements.value;
}

/** Every file to warn about. `snapshot.invalid` holds only plan files, which stop the absence checks; the token file is not one (C25.1). */
export function unreadableFiles({ invalid }: Snapshot, { invalidTokens }: Sources): string[] {
  return invalidTokens ? [TOKENS_FILE, ...invalid].sort(compareText) : invalid;
}

/** `parseNodes: false` is the write path, which never parses a screen (C8): node sets not already known are left out. */
const byId = <T extends { id: string }>(entries: T[]): T[] => [...entries].sort((a, b) => compareText(a.id, b.id));

export async function loadSnapshot(store: Store, sources?: Sources, { parseNodes = true }: { parseNodes?: boolean } = {}): Promise<Snapshot> {
  const current = sources ?? (await readSources(store));
  const invalid = new Set<string>();
  const unread = new Set<string>(current.unreadTokens ? [TOKENS_FILE] : []);
  const [cases, personas, world, objects, stages, journeys, edges] = await Promise.all([
    store.readUseCases(),
    lenient("usecases/personas.json", store.readPersonaPoolLenient(), { pool: { dimensions: [], personas: [] }, invalid: [] }, invalid),
    lenient("usecases/world.json", store.readWorldLenient(), { world: { entities: [], relationship_types: [], constellations: [] }, invalid: [] }, invalid),
    lenient("usecases/data-objects.json", store.readDataObjectsLenient(), { objects: [], invalid: [] }, invalid),
    store.readStagesLenient(),
    store.readJourneys(),
    loadEdges(store, current.signatures.get("flows.json"), invalid, unread),
  ]);
  for (const { id } of cases.invalid) invalid.add(`usecases/cases/${id}.json`);
  for (const { id } of journeys.invalid) invalid.add(`usecases/journeys/${id}.json`);
  for (const { file } of [...personas.invalid, ...world.invalid, ...objects.invalid, ...stages.invalid]) invalid.add(file);
  if (stages.unreadable !== undefined) invalid.add("usecases/stages.json");
  const screens = await loadScreens(store, current, cases.useCases, parseNodes, invalid, unread);
  // By id, as after a write (applyChanges): one revision means one order (C44.3).
  const snapshot: Snapshot = {
    useCases: byId(cases.useCases),
    dimensions: byId(personas.pool.dimensions),
    personas: byId(personas.pool.personas),
    entities: byId(world.world.entities),
    constellations: byId(world.world.constellations),
    dataObjects: byId(objects.objects),
    stages: byId(stages.stages),
    journeys: byId(journeys.journeys),
    screens,
    edges,
    invalid: [...invalid].sort(compareText),
  };
  if (unread.size) passing.add(snapshot);
  return snapshot;
}
