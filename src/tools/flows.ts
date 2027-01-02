import type { Store, FlowRecord } from "../store/index.js";
import {
  collectFillFlows,
  collectFills,
  collectInstanceFlows,
  forEachFill,
  loadRegistry,
  parseComponentDefinition,
  parseScreen,
  type ComponentDefinitionSummary,
  type Flow as InternalFlow,
  type NodeSubtree,
  type RenderContext,
  type ScreenDocument,
} from "../model/index.js";
import { loadScreen } from "./context.js";
import { createSerializer } from "./serialize.js";
import { findFillById } from "./patch.js";
import { formatNodeRef } from "./node-ref.js";
import { ToolError, type FlowEventName, type PublicFlow, type Warning } from "./types.js";

const FLOW_EVENTS = new Set<FlowEventName>(["tap", "hover", "longpress", "swipe-left", "swipe-right"]);

/** Every read-modify-write of flows.json runs in this queue, one per project (CHR-1620). */
export const withFlowsLock = createSerializer();

/**
 * Converts a raw `flows.json` record to the public `Flow` shape. Unlike a
 * bare cast, this actually holds up: `to_kind` defaults to `"screen"` (the
 * field is optional on `FlowRecord` for backward compatibility with
 * pre-M2 records) and an unrecognized `event` value falls back to `"tap"`
 * rather than smuggling an invalid literal past the type system.
 */
export function toPublicFlowRecord(record: FlowRecord): PublicFlow {
  return {
    from: record.from,
    event: FLOW_EVENTS.has(record.event as FlowEventName) ? (record.event as FlowEventName) : "tap",
    to: record.to,
    to_kind: record.to_kind ?? "screen",
  };
}

/**
 * The screen's HTML (`data-flow-target`/`data-flow-trigger` augmentations,
 * per Schema-Spec) is the single source of truth for flow edges.
 * `flows.json` is a derived-but-persisted mirror: every write that can
 * change flows (`write_html`, `patch_html`, `set_flow`) re-parses the
 * screen afterward and calls `syncScreenFlows` to keep `flows.json` in
 * sync, which is what `get_project`/`get_screen`/`find_nodes` read back
 * without needing to re-parse every screen themselves.
 *
 * Earlier revisions had `set_flow` write `flows.json` directly without
 * touching the screen's HTML (closer to Tool-Palette-Schemas W5's literal
 * "without touching any screen file"). That let any *later* write to the
 * same screen silently wipe the edge — `syncScreenFlows` would resync
 * `flows.json` from HTML that never had the attribute, dropping it. Routing
 * `set_flow` through the HTML too (see writes.ts) closes that gap.
 */
export function toPublicFlow(screenId: string, flow: InternalFlow): PublicFlow {
  return {
    from: formatNodeRef(screenId, flow.triggerNodeId),
    event: flow.triggerEvent,
    to: flow.targetId,
    to_kind: flow.targetKind,
  };
}

function toFlowRecord(publicFlow: PublicFlow): FlowRecord {
  return { from: publicFlow.from, event: publicFlow.event, to: publicFlow.to, to_kind: publicFlow.to_kind };
}

export function belongsToScreen(record: FlowRecord, screenId: string): boolean {
  return record.from === screenId || record.from.startsWith(`${screenId}.`);
}

export async function readAllFlows(store: Store): Promise<FlowRecord[]> {
  return store.readFlows();
}

export async function readScreenFlows(store: Store, screenId: string): Promise<FlowRecord[]> {
  const all = await store.readFlows();
  return all.filter((record) => belongsToScreen(record, screenId));
}

/**
 * Every trigger id's position in document order: depth-first preorder from the
 * root, with a node's slot-fill ids numbered right after the node itself. Ids
 * not reachable from the root are absent.
 */
function documentOrderIndex(doc: ScreenDocument): Map<string, number> {
  const fillsByOwner = new Map<string, NodeSubtree[]>();
  for (const { sub, owner } of collectFills(doc)) {
    const fills = fillsByOwner.get(owner.id) ?? [];
    fills.push(sub);
    fillsByOwner.set(owner.id, fills);
  }
  const index = new Map<string, number>();
  const visit = (id: string): void => {
    const node = doc.nodes[id];
    if (!node) return;
    index.set(id, index.size);
    for (const fill of fillsByOwner.get(id) ?? []) if (fill.id !== undefined) index.set(fill.id, index.size);
    for (const childId of node.childIds) visit(childId);
  };
  visit(doc.rootNodeId);
  return index;
}

type ExpansionContext = Pick<RenderContext, "registry" | "componentDefs">;

/** The registry and every component definition, what expanding a screen's instances needs. */
async function loadExpansionContext(store: Store): Promise<ExpansionContext> {
  const registry = await loadRegistry(store);
  const componentDefs = new Map<string, ComponentDefinitionSummary>();
  for (const name of await store.listComponents()) componentDefs.set(name, parseComponentDefinition(name, await store.readComponent(name)));
  return { registry, componentDefs };
}

function hasInstances(doc: ScreenDocument): boolean {
  return Object.values(doc.nodes).some((node) => node.kind === "component_instance");
}

/**
 * The flows.json records of `doc`, in document order (what write_html produces
 * for the same HTML, so the file does not churn with patch history). Flows
 * whose trigger node is no longer in the tree are dropped: edits that delete
 * nodes (patch_html, promote to component) must not leave orphan edges behind.
 * Edges on slot-fill content are derived from the fills' own `data-flow-*`
 * attributes (CHR-778); `doc.flows` is not touched. Edges a component
 * definition carries (CHR-1348) are expanded per instance, keyed by the id the
 * render gives the expanded node (`<instance-id>--<node-id>`), right after the
 * instance's own edge.
 */
function freshScreenRecords(doc: ScreenDocument, expansion: ExpansionContext | null): FlowRecord[] {
  const order = documentOrderIndex(doc);
  const ranked: { rank: number; flow: InternalFlow }[] = [];
  for (const flow of [...doc.flows.filter((f) => doc.nodes[f.triggerNodeId]), ...collectFillFlows(doc).flows]) {
    const at = order.get(flow.triggerNodeId);
    if (at !== undefined) ranked.push({ rank: at * 2, flow });
  }
  if (expansion) {
    for (const { owner, flow } of collectInstanceFlows(doc, expansion)) {
      const at = order.get(owner);
      if (at !== undefined) ranked.push({ rank: at * 2 + 1, flow });
    }
  }
  return ranked.sort((a, b) => a.rank - b.rank).map(({ flow }) => toFlowRecord(toPublicFlow(doc.id, flow)));
}

/**
 * The screen as it is on disk now: a parallel write may have replaced the
 * caller's `doc` while it waited in the queue. Null when the screen is gone.
 */
async function currentScreenDoc(store: Store, doc: ScreenDocument): Promise<ScreenDocument | null> {
  try {
    const current = await loadScreen(store, doc.id);
    // A partial doc would drop records of everything it lost.
    return current.errors.some((e) => e.code === "malformed_html") ? doc : current.doc;
  } catch (err) {
    if (err instanceof ToolError && err.code === "not_found") return null;
    throw err;
  }
}

/** Replaces every flows.json entry for `doc.id` with the flows of that screen (see `freshScreenRecords`). */
export function syncScreenFlows(store: Store, doc: ScreenDocument): Promise<void> {
  return withFlowsLock(store, async () => {
    const current = await currentScreenDoc(store, doc);
    const expansion = current && hasInstances(current) ? await loadExpansionContext(store) : null;
    const all = await store.readFlows();
    const others = all.filter((record) => !belongsToScreen(record, doc.id));
    await store.writeFlows([...others, ...(current ? freshScreenRecords(current, expansion) : [])]);
  });
}

/**
 * Re-derives the flows.json entries of every screen whose expanded edges
 * changed — what a component definition write calls (CHR-1348), since a
 * definition's flows live in the definition and reach each screen through its
 * instances. A screen that cannot be read or has malformed markup keeps its records; one whose
 * records are unchanged stays where it is in the file.
 */
export function syncAllScreenFlows(store: Store): Promise<void> {
  return withFlowsLock(store, () => resyncAllScreens(store));
}

async function resyncAllScreens(store: Store): Promise<void> {
  const all = await store.readFlows();
  const expansion = await loadExpansionContext(store);
  let next = all;
  for (const screen of await store.listScreens()) {
    let parsed: ReturnType<typeof parseScreen>;
    try {
      parsed = parseScreen(await store.readScreen(screen), screen, expansion.registry);
    } catch {
      continue;
    }
    // A partial doc (e.g. a second top-level element) would drop records of everything it lost.
    if (parsed.errors.some((e) => e.code === "malformed_html")) continue;
    const doc = parsed.doc;
    const fresh = freshScreenRecords(doc, hasInstances(doc) ? expansion : null);
    const current = next.filter((record) => belongsToScreen(record, screen));
    if (JSON.stringify(current) === JSON.stringify(fresh)) continue;
    next = [...next.filter((record) => !belongsToScreen(record, screen)), ...fresh];
  }
  if (next !== all) await store.writeFlows(next);
}

/**
 * A slot fill with `data-flow-target` but no authored id cannot be addressed,
 * so it produces no edge (CHR-778). One `missing_id` warning per owning
 * instance, never blocking. `touched` (raw node and fill ids a patch changed)
 * narrows it to instances at or below a touched node, or owning a touched
 * fill; without it every instance in the screen is reported.
 */
export function fillFlowWarnings(doc: ScreenDocument, touched?: ReadonlySet<string>): Warning[] {
  let owners = collectFillFlows(doc).missingIdOwners;
  if (touched) {
    const touchedFillOwners = new Set<string>();
    forEachFill(doc, (sub, ownerId) => {
      if (sub.id !== undefined && touched.has(sub.id)) touchedFillOwners.add(ownerId);
    });
    const underTouched = (id: string | null): boolean => {
      for (let cur = id; cur; cur = doc.nodes[cur]?.parentId ?? null) if (touched.has(cur)) return true;
      return false;
    };
    owners = owners.filter((ownerId) => touchedFillOwners.has(ownerId) || underTouched(ownerId));
  }
  return owners.map((ownerId) => {
    const target = formatNodeRef(doc.id, ownerId);
    return {
      kind: "missing_id",
      target,
      message: `a slot fill inside "${target}" has data-flow-target but no id — the flow edge needs an id on the fill element`,
      suggestion: "add an id to the fill element that carries data-flow-target",
    };
  });
}

/**
 * A flow whose target screen, or `<screen>.<node>`, does not exist (CHR-1177).
 * Advisory only: the edge is still written, so a target created by a later
 * write simply stops warning. `doc` is the screen just written; a target in
 * that same screen is resolved against it. `onlyTriggers` (raw node and fill
 * ids a patch or `set_flow` changed) narrows it to the edges that call touched.
 */
export async function unknownFlowTargetWarnings(
  store: Store,
  doc: ScreenDocument,
  onlyTriggers?: ReadonlySet<string>,
): Promise<Warning[]> {
  const flows = [...doc.flows.filter((flow) => doc.nodes[flow.triggerNodeId]), ...collectFillFlows(doc).flows].filter(
    (flow) => !onlyTriggers || onlyTriggers.has(flow.triggerNodeId),
  );
  return unknownTargetWarnings(store, flows, doc.id, doc);
}

/**
 * The same advisory for the flows a component definition variant carries
 * (CHR-1348): `address` is the variant's `component:<name>#<variant>`, the
 * prefix of the `from` ref, and the targets resolve against the project's
 * screens only. `onlyTriggers` narrows it to the nodes a call touched.
 */
export function definitionFlowWarnings(
  store: Store,
  address: string,
  variantDoc: ScreenDocument,
  onlyTriggers?: ReadonlySet<string>,
): Promise<Warning[]> {
  const flows = variantDoc.flows.filter((flow) => variantDoc.nodes[flow.triggerNodeId] && (!onlyTriggers || onlyTriggers.has(flow.triggerNodeId)));
  return unknownTargetWarnings(store, flows, address, null);
}

async function unknownTargetWarnings(store: Store, flows: InternalFlow[], address: string, selfDoc: ScreenDocument | null): Promise<Warning[]> {
  if (flows.length === 0) return [];
  const screens = new Set(await store.listScreens());
  const loaded = new Map<string, ScreenDocument | null>();
  if (selfDoc) {
    screens.add(selfDoc.id);
    loaded.set(selfDoc.id, selfDoc);
  }
  const warnings: Warning[] = [];
  for (const flow of flows) {
    const dot = flow.targetId.indexOf(".");
    const targetScreen = flow.targetKind === "node" && dot !== -1 ? flow.targetId.slice(0, dot) : flow.targetId;
    const targetNode = flow.targetKind === "node" && dot !== -1 ? flow.targetId.slice(dot + 1) : null;
    let missing: string | null = null;
    if (!screens.has(targetScreen)) {
      missing = `screen "${targetScreen}" does not exist`;
    } else if (targetNode !== null) {
      if (!loaded.has(targetScreen)) {
        try {
          loaded.set(targetScreen, (await loadScreen(store, targetScreen)).doc);
        } catch {
          loaded.set(targetScreen, null);
        }
      }
      const target = loaded.get(targetScreen);
      if (target && !target.nodes[targetNode] && !findFillById(target, targetNode)) {
        missing = `node "${targetNode}" does not exist in screen "${targetScreen}"`;
      }
    }
    if (missing === null) continue;
    const from = formatNodeRef(address, flow.triggerNodeId);
    warnings.push({
      kind: "unknown_flow_target",
      target: from,
      message: `flow from "${from}" targets "${flow.targetId}", but ${missing}`,
      suggestion: "the edge is kept; create the target (a later write stops this warning) or point the flow elsewhere",
    });
  }
  return warnings;
}

/**
 * A `data-flow-target` in markup that never becomes an edge — a pattern is
 * never expanded into a screen, and a mockup sits outside the ref model — is
 * not stored, so say so instead of dropping it silently (CHR-1348).
 */
export function ignoredFlowWarnings(html: string | undefined, target: string, kind: "pattern" | "mockup"): Warning[] {
  if (!html || !/data-flow-target\s*=/.test(html)) return [];
  return [
    {
      kind: "suspicious_attr",
      target,
      message: `data-flow-target on a ${kind} node is not stored as a flow — ${kind === "pattern" ? "a pattern is never expanded into a screen" : "a mockup is raw HTML outside the ref model"}`,
      suggestion:
        kind === "pattern"
          ? "put the flow on the screen node that uses the pattern's markup, or build a component and set the flow on its node"
          : "promote the variant to a screen (promote_mockup), then set the flow there",
    },
  ];
}
