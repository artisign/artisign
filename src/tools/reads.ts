import type { Store } from "../store/index.js";
import {
  loadRegistry,
  parseScreen,
  parseComponentDefinition,
  serializeScreen,
  serializeNodeSubtree,
  tokenRefPaths,
  explicitNodeIds,
  resolveSlotFillEntries,
  collectTemplateSlots,
  type Node as InternalNode,
  type NodeSubtree,
  type NodeRefs,
  type ScreenDocument,
  type TokenRef,
  type ComponentDefinitionSummary,
  type DesignSystemRegistry,
} from "../model/index.js";
import { loadScreen } from "./context.js";
import { readMockupMetaOrDefault } from "./mockups.js";
import { loadAllDocuments, loadDefinitionSource, type SourceDoc } from "./definitions.js";
import { computeReuseMetrics } from "./reuse.js";
import { backdropHint, rootBackdrop } from "./backdrop.js";
import { renderScreenDocument, describeViewport } from "./render-context.js";
import { parseNodeRef, formatNodeRef } from "./node-ref.js";
import { readAllFlows, readScreenFlows, toPublicFlowRecord } from "./flows.js";
import { anchorTypeOf, type AnchorType } from "./comment-items.js";
import { readCommentRecords, readCommentRecordsWithStats, groupThreads, threadStatus, toPublicComment, detachedRootIds, isMockupTarget, isItemTarget, isScreenTarget, type CommentRecord } from "./comments.js";
import { selectFields } from "./fields.js";
import { variantLinks, variantFields } from "./variants.js";
import { isValidTagName } from "./name-validation.js";
import { ToolError, type View, type Predicate, type PublicComment } from "./types.js";

function refCount(node: InternalNode): number {
  return Object.keys(node.refs.tokens).length + (node.refs.component ? 1 : 0);
}

/** Depth-first document-order traversal from the screen root, following `childIds` (already parse-order). */
function nodesInDocumentOrder(doc: ScreenDocument): InternalNode[] {
  const result: InternalNode[] = [];
  const visit = (id: string): void => {
    const node = doc.nodes[id];
    if (!node) return;
    result.push(node);
    for (const childId of node.childIds) visit(childId);
  };
  visit(doc.rootNodeId);
  return result;
}

/** Same shape as get_node's summary `refs` — reused so get_screen's full view (and get_node's `slots` entries, which carry a slot-fill `NodeSubtree`'s refs, not a live `Node`'s) never drift from it. */
function serializeNodeRefs(node: { refs: NodeRefs }): Record<string, unknown> {
  const refs: Record<string, unknown> = {};
  if (node.refs.component) refs.component_ref = node.refs.component;
  if (node.refs.variant) refs.variant = node.refs.variant;
  if (Object.keys(node.refs.tokens).length > 0) refs.token_refs = node.refs.tokens;
  return refs;
}

function tokenRefMatchesPath(ref: TokenRef, path: string): boolean {
  return tokenRefPaths(ref).includes(path);
}

function countTokenPaths(tokens: Record<string, Record<string, unknown>>): number {
  let count = 0;
  for (const members of Object.values(tokens)) count += Object.keys(members).length;
  return count;
}

function flattenTokenPaths(tokens: Record<string, Record<string, unknown>>): string[] {
  const paths: string[] = [];
  for (const [bucket, members] of Object.entries(tokens)) {
    for (const member of Object.keys(members)) paths.push(`${bucket}.${member}`);
  }
  return paths;
}

// ---------------------------------------------------------------------------
// R1 get_project
// ---------------------------------------------------------------------------

export type GetProjectInput = {
  view?: View;
  fields?: string[];
  tags?: string[];
};

/** OR-match, case-insensitive exact compare against a screen's tags — matches the preview frontend's tag filter. */
function matchesAnyTag(tags: string[], requested: string[]): boolean {
  const requestedLower = new Set(requested.map((t) => t.toLowerCase()));
  return tags.some((t) => requestedLower.has(t.toLowerCase()));
}

/**
 * Tag-level notes for `requested`, in request order, deduped case-insensitively
 * (`CHR-244`/`chr-244` yield one entry) — built from the requested tags
 * themselves, not from the screens that carry them, so a tag shared by ten
 * screens still yields exactly one entry. A tag with no sidecar file, or an
 * empty one, is omitted entirely rather than returned with `notes: ""` — the
 * caller asked "which of these tags have something to say", not a
 * fixed-shape row per tag.
 */
async function readTagNotes(store: Store, requested: string[]): Promise<{ tag: string; notes: string }[]> {
  const seenLower = new Set<string>();
  const deduped = requested.filter((tag) => {
    const key = tag.toLowerCase();
    if (seenLower.has(key)) return false;
    seenLower.add(key);
    return true;
  });
  // A tag reaches the filesystem as tags/<tag>.meta.json, and this list comes
  // either from a caller or from a screen sidecar written before tags were
  // validated — so a name that could never be a file is skipped here rather
  // than allowed to fail the whole read at the store's path guard. Reads stay
  // readable; the write path is where a bad tag is refused.
  const usable = deduped.filter(isValidTagName);
  const metas = await Promise.all(usable.map((tag) => store.readTagMeta(tag)));
  return usable.map((tag, i) => ({ tag, notes: metas[i]!.notes })).filter((t) => t.notes.length > 0);
}

const PROJECT_ALWAYS = [
  "name",
  "root",
  "screen_count",
  "token_count",
  "component_count",
  "mockup_count",
  "flow_count",
  "open_comment_count",
  "use_case_count",
  "head",
  "head_reason",
  "last_write_at",
];
const PROJECT_OPTIONAL = ["screens", "design_system", "flows", "mockups", "tag_notes", "reuse"];

export async function getProject(store: Store, input: GetProjectInput): Promise<Record<string, unknown>> {
  const view = input.view ?? "summary";

  const [config, screenNames, tokens, componentNames, mockupNames, flowRecords, commentRecords, head, lastWriteAt] = await Promise.all([
    store.readArtisignConfig(),
    store.listScreens(),
    store.readTokens(),
    store.listComponents(),
    store.listMockups(),
    store.readFlows(),
    readCommentRecords(store),
    store.headCommit(),
    store.lastWriteAt(),
  ]);

  const openThreads = groupThreads(commentRecords).filter((t) => threadStatus(t) === "open");
  const openCommentCount = openThreads.length;
  const openCommentCountByScreen = new Map<string, number>();
  const openCommentCountByMockup = new Map<string, number>();
  for (const thread of openThreads) {
    const root = thread.root;
    if (isItemTarget(root)) continue; // counted in open_comment_count only (ADR-013)
    if (isMockupTarget(root)) openCommentCountByMockup.set(root.mockup, (openCommentCountByMockup.get(root.mockup) ?? 0) + 1);
    else openCommentCountByScreen.set(root.screen, (openCommentCountByScreen.get(root.screen) ?? 0) + 1);
  }

  // Only a project that has use cases carries the count, so one without a usecases/ folder answers byte-identically.
  const useCaseCount = (await store.listUseCaseIds()).length;

  const summary: Record<string, unknown> = {
    name: config.name,
    root: store.projectDir,
    screen_count: screenNames.length,
    token_count: countTokenPaths(tokens),
    component_count: componentNames.length,
    mockup_count: mockupNames.length,
    flow_count: flowRecords.length,
    open_comment_count: openCommentCount,
    ...(useCaseCount > 0 ? { use_case_count: useCaseCount } : {}),
    head: head.sha,
    ...(head.head_reason !== undefined ? { head_reason: head.head_reason } : {}),
    ...(lastWriteAt !== undefined ? { last_write_at: lastWriteAt } : {}),
  };

  // Tag notes ride along with a tags query, at every tier — tree/full inherit
  // this from `summary` via their own `...summary` spread below, so this is
  // the only call site. Guarded by `input.tags` so a caller that never asked
  // about tags never pays for it, and the no-tags summary shape (pinned by
  // the ≤500 token cold-start budget test) stays byte-identical.
  if (input.tags && input.tags.length > 0) {
    const tagNotes = await readTagNotes(store, input.tags);
    if (tagNotes.length > 0) summary.tag_notes = tagNotes;
  }

  // reuse rides along the same way tag_notes does — computed (and its one
  // project-wide loadAllDocuments cost paid) only when actually requested,
  // available at every view tier since tree/full both spread `summary`
  // below. Never touches the ≤500-token cold-start budget when it isn't
  // requested: the field simply doesn't exist on `summary` in that case.
  if (input.fields?.includes("reuse")) {
    const registry = await loadRegistry(store);
    summary.reuse = await computeReuseMetrics(store, registry);
  }

  // Tags queries hit even at summary tier — a minimal { screen, tags } list
  // rather than the richer tiered screens array, to stay within the ≤500
  // token cold-start budget when the caller didn't ask for view: "tree".
  if (view === "summary") {
    if (input.tags && input.tags.length > 0) {
      const requestedTags = input.tags;
      const metas = await Promise.all(screenNames.map((name) => store.readScreenMeta(name)));
      const matches = screenNames
        .map((name, i) => ({ screen: name, tags: metas[i]!.tags }))
        .filter((s) => matchesAnyTag(s.tags, requestedTags));
      summary.screen_count = matches.length;
      summary.screens = matches;

      const mockupMetas = await Promise.all(mockupNames.map((name) => readMockupMetaOrDefault(store, name)));
      const mockupMatches = mockupNames
        .map((name, i) => ({ mockup: name, tags: mockupMetas[i]!.tags ?? [] }))
        .filter((m) => matchesAnyTag(m.tags, requestedTags));
      summary.mockup_count = mockupMatches.length;
      summary.mockups = mockupMatches;
    }
    return selectFields(summary, PROJECT_ALWAYS, PROJECT_OPTIONAL, input.fields);
  }

  const registry = await loadRegistry(store);
  const screenMetas = await Promise.all(screenNames.map((name) => store.readScreenMeta(name)));
  const links = variantLinks(screenNames, screenMetas);
  let screens = await Promise.all(
    screenNames.map(async (name, i) => {
      const html = await store.readScreen(name);
      const { doc } = parseScreen(html, name, registry);
      const meta = screenMetas[i]!;
      return {
        screen: name,
        path: `screens/${name}.html`,
        node_count: Object.keys(doc.nodes).length,
        open_comment_count: openCommentCountByScreen.get(name) ?? 0,
        tags: meta.tags,
        ...variantFields(links.get(name)),
        ...(meta.flow_role ? { flow_role: meta.flow_role } : {}),
        viewport: describeViewport(doc.nodes[doc.rootNodeId]!, tokens),
      };
    }),
  );
  let mockups = await Promise.all(
    mockupNames.map(async (name) => {
      const meta = await readMockupMetaOrDefault(store, name);
      // Only a mockup with open threads carries the count, so a project without mockup comments answers byte-identically (ADR-012).
      const open = openCommentCountByMockup.get(name) ?? 0;
      return { mockup: name, variant_count: meta.variants.length, tags: meta.tags ?? [], ...(open > 0 ? { open_comment_count: open } : {}) };
    }),
  );
  if (input.tags && input.tags.length > 0) {
    const requestedTags = input.tags;
    screens = screens.filter((s) => matchesAnyTag(s.tags, requestedTags));
    mockups = mockups.filter((m) => matchesAnyTag(m.tags, requestedTags));
    summary.screen_count = screens.length;
    summary.mockup_count = mockups.length;
  }
  const tree: Record<string, unknown> = { ...summary, screens, mockups };
  if (view === "tree") return selectFields(tree, PROJECT_ALWAYS, PROJECT_OPTIONAL, input.fields);

  const components = await Promise.all(
    componentNames.map(async (name) => {
      const html = await store.readComponent(name);
      const def = parseComponentDefinition(name, html);
      return { name, variants: def.variants.map((v) => v.name) };
    }),
  );
  const full: Record<string, unknown> = {
    ...tree,
    design_system: {
      tokens: flattenTokenPaths(tokens),
      components,
      patterns: await store.listPatterns(),
    },
    flows: flowRecords.map(toPublicFlowRecord),
  };
  return selectFields(full, PROJECT_ALWAYS, PROJECT_OPTIONAL, input.fields);
}

// ---------------------------------------------------------------------------
// R2 get_screen
// ---------------------------------------------------------------------------

export type GetScreenInput = {
  screen: string;
  view?: View;
  fields?: string[];
};

const SCREEN_ALWAYS = ["screen", "path", "node_count", "ref_count", "flow_count", "open_comment_count", "last_commit", "mtime", "tags", "backdrop", "flow_role"] as const;
// `tag_notes` is its own field, not folded into `notes` — that would break
// selectFields' one-name-one-key contract (fields:["notes","tag_notes"] would
// read oddly if "notes" alone silently carried both). Instead the "notes"
// request is expanded to also ask for "tag_notes" at the call boundary below
// — a wart, kept rather than hidden, per the acceptance criterion that
// fields:["notes"] alone still surfaces a tagged screen's spec.
const SCREEN_OPTIONAL = ["nodes", "html_aug", "refs", "flows", "comments", "notes", "tag_notes", "rendered_html", "variants", "reached_from"] as const;

/** Every key a get_screen response can carry — the `fields` enum of the tool schema. Always-kept keys are valid too (a no-op), so no response key is rejected. */
export const SCREEN_FIELDS = [...SCREEN_ALWAYS, ...SCREEN_OPTIONAL] as const;

export async function getScreen(store: Store, input: GetScreenInput): Promise<Record<string, unknown>> {
  const view = input.view ?? "summary";
  const { doc } = await loadScreen(store, input.screen);
  const nodes = nodesInDocumentOrder(doc);
  const backdrop = rootBackdrop(doc);
  const [screenFlows, commentRecords, lastCommit, meta, mtime] = await Promise.all([
    readScreenFlows(store, input.screen),
    readCommentRecords(store),
    store.headCommit(),
    store.readScreenMeta(input.screen),
    store.screenMtime(input.screen).catch((err: NodeJS.ErrnoException) => {
      // Deleted after loadScreen read it — same answer as the read path gives.
      if (err.code === "ENOENT") throw new ToolError("not_found", `screen "${input.screen}" was not found`);
      throw err;
    }),
  ]);
  const openCommentCount = groupThreads(commentRecords).filter(
    (t) => isScreenTarget(t.root) && t.root.screen === input.screen && threadStatus(t) === "open",
  ).length;

  const summary: Record<string, unknown> = {
    screen: input.screen,
    path: `screens/${input.screen}.html`,
    node_count: nodes.length,
    ref_count: nodes.reduce((sum, n) => sum + refCount(n), 0),
    flow_count: screenFlows.length,
    open_comment_count: openCommentCount,
    last_commit: lastCommit.sha,
    mtime,
    tags: meta.tags,
    ...(backdrop === undefined ? {} : { backdrop }),
    ...(meta.flow_role ? { flow_role: meta.flow_role } : {}),
  };
  if (view === "summary") return selectFields(summary, SCREEN_ALWAYS, SCREEN_FIELDS, input.fields);

  const tree: Record<string, unknown> = {
    ...summary,
    nodes: nodes.map((n) => ({ id: n.id, tag: n.tag, parent_id: n.parentId, ref_count: refCount(n) })),
  };
  if (view === "tree") return selectFields(tree, SCREEN_ALWAYS, SCREEN_FIELDS, input.fields);

  const full: Record<string, unknown> = {
    ...summary,
    nodes: nodes.map((n) => {
      const refs = serializeNodeRefs(n);
      return {
        id: n.id,
        tag: n.tag,
        parent_id: n.parentId,
        ref_count: refCount(n),
        ...(Object.keys(refs).length > 0 ? { refs } : {}),
      };
    }),
    html_aug: serializeScreen(doc),
    flows: screenFlows.map(toPublicFlowRecord),
    notes: meta.notes,
  };
  const tagNotes = await readTagNotes(store, meta.tags);
  if (tagNotes.length > 0) full.tag_notes = tagNotes;
  // Derived from the other screens' sidecars and the flow graph, both
  // omitted when empty like tag_notes so a plain screen's shape is unchanged.
  // Only computed when the response can carry them — it reads every sidecar
  // and flows.json.
  const wantVariants = !input.fields || input.fields.includes("variants");
  const wantReachedFrom = !input.fields || input.fields.includes("reached_from");
  if (wantVariants) {
    const allNames = await store.listScreens();
    const allMetas = await Promise.all(allNames.map((name) => store.readScreenMeta(name)));
    const variants = [...variantLinks(allNames, allMetas)]
      .filter(([, link]) => link.of === input.screen)
      .map(([name, link]) => ({ name, variant_kind: link.kind }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
    if (variants.length > 0) full.variants = variants;
  }
  if (wantReachedFrom) {
    // Flow sources only (ADR-006 decision 3): the parent is listed when it
    // has a flow edge into this screen, like any other source.
    const reachedFrom = new Set<string>();
    for (const flow of await readAllFlows(store)) {
      const source = flow.from.split(".")[0]!;
      const target = (flow.to_kind ?? "screen") === "node" ? flow.to.split(".")[0] : flow.to;
      if (target === input.screen && source !== input.screen) reachedFrom.add(source);
    }
    if (reachedFrom.size > 0) full.reached_from = [...reachedFrom].sort();
  }
  if (input.fields?.includes("comments")) {
    full.comments = commentsForScreen(commentRecords, input.screen, true, doc.nodes);
  }
  if (input.fields?.includes("rendered_html")) {
    // Only rendered on explicit request — a resolved DOM is far heavier
    // than the augmented source, so it must never ride along in a default
    // summary/tree/full response (PRD §9 token budgets).
    const { documentHtml } = await renderScreenDocument(store, input.screen, { fontMode: "url", backdrop: "omit" });
    full.rendered_html = documentHtml;
  }
  // "notes" implies "tag_notes" — a tag's spec is part of what "the screen's
  // notes" means to a caller, even though it lives in a different field (see
  // the SCREEN_OPTIONAL comment above for why it isn't the same field).
  const fields =
    input.fields?.includes("notes") && !input.fields.includes("tag_notes") ? [...input.fields, "tag_notes"] : input.fields;
  return selectFields(full, SCREEN_ALWAYS, SCREEN_FIELDS, fields);
}

function commentsForScreen(records: CommentRecord[], screen: string, includeReplies: boolean, nodes: Record<string, unknown>): PublicComment[] {
  const threads = groupThreads(records).filter((t) => isScreenTarget(t.root) && t.root.screen === screen);
  const out: PublicComment[] = [];
  for (const thread of threads) {
    const nodeId = thread.root.node_id?.slice(screen.length + 1);
    const detached = nodeId !== undefined && nodes[nodeId] === undefined;
    out.push(toPublicComment(thread.root, thread.replies.length, { status: thread.status, detached }));
    if (includeReplies) {
      for (const reply of thread.replies) out.push(toPublicComment(reply, 0));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// R3 get_node
// ---------------------------------------------------------------------------

export type GetNodeInput = {
  node: string;
  view?: View;
  fields?: string[];
};

const NODE_ALWAYS = ["node", "screen", "tag", "parent", "refs"];
const NODE_OPTIONAL = ["children", "html_aug", "flow", "comments", "slots"];

/**
 * Loads just the one component a `component_instance` node names — not the
 * whole design system (`buildRenderContext`'s job for a full render) — since
 * `slots` only ever needs the single definition its own instance resolves
 * against. A component that no longer exists (unresolved ref) yields an
 * empty map, matching `resolveSlotFillEntries`'s own "nothing to resolve"
 * fallback rather than throwing.
 */
async function loadOneComponentDef(store: Store, name: string | undefined): Promise<Map<string, ComponentDefinitionSummary>> {
  if (!name) return new Map();
  try {
    const html = await store.readComponent(name);
    return new Map([[name, parseComponentDefinition(name, html)]]);
  } catch {
    return new Map();
  }
}

export async function getNode(store: Store, input: GetNodeInput): Promise<Record<string, unknown>> {
  const view = input.view ?? "summary";
  const ref = parseNodeRef(input.node);
  if (ref.kind === "mockup") throw new ToolError("validation_failed", "get_node does not support mockup node refs");
  const nodeId = ref.nodeId;

  let doc: ScreenDocument;
  let address: string;
  let registry: DesignSystemRegistry;
  if (ref.kind === "screen") {
    ({ doc, registry } = await loadScreen(store, ref.screen));
    address = ref.screen;
  } else {
    registry = await loadRegistry(store);
    ({ doc } = await loadDefinitionSource(store, registry, ref));
    address = ref.address;
  }

  const node = doc.nodes[nodeId];
  if (!node) throw new ToolError("not_found", `node "${input.node}" was not found${ref.kind === "screen" ? backdropHint(doc) : ""}`);

  const refs = serializeNodeRefs(node);

  const summary: Record<string, unknown> = {
    node: input.node,
    screen: address,
    tag: node.tag,
    parent: node.parentId ? formatNodeRef(address, node.parentId) : null,
    refs,
  };
  if (view === "summary") return selectFields(summary, NODE_ALWAYS, NODE_OPTIONAL, input.fields);

  const tree: Record<string, unknown> = {
    ...summary,
    children: node.childIds.map((childId) => formatNodeRef(address, childId)),
  };
  if (view === "tree") return selectFields(tree, NODE_ALWAYS, NODE_OPTIONAL, input.fields);

  const full: Record<string, unknown> = {
    ...tree,
    html_aug: serializeNodeSubtree(doc, nodeId),
  };
  // A component instance's slot fills live in `slotOverrides`, never in
  // `childIds` (model invariant, CHR-584) — `children` above is correctly
  // empty for one, and this is the only place their content is addressable
  // at all, by slot name rather than by node ref (they carry none). The id
  // reported per fill is the id the fill actually gets in a render, not a
  // fresh one — reads and renders share the same rule (`resolveSlotFillEntries`).
  //
  // That id is the one this node renders with *where it is addressed*: on a
  // screen for a screen ref, and in the standalone definition render
  // (`renderDefinitionForBrowser`, what `get_screenshot` on a definition ref
  // produces) for a definition ref. A definition's instance rendered as part
  // of a screen is namespaced under the outer expansion instead
  // (`<outer>--<id>`), so a definition-ref id does not address a node on a
  // screen — the tool description says so rather than promising one id.
  // A list rather than a map keyed by slot name: a template may declare the
  // same `data-slot` name twice, and `resolveSlotSubstitutions` fills the
  // second one positionally, so a map would silently drop a fill the render
  // does emit. Document order is also the order the `--fill<n>` counter runs
  // in, which a map would not preserve either.
  if (Object.keys(node.slotOverrides ?? {}).length > 0) {
    const componentDefs = await loadOneComponentDef(store, node.refs.component);
    const entries = resolveSlotFillEntries(node, { registry, componentDefs }, nodeId);
    full.slots = entries.map(({ slot, id, subtree }) => ({
      slot,
      id: id ?? null,
      tag: subtree.tag ?? null,
      refs: serializeNodeRefs(subtree),
    }));
  }
  // Flows and comments only ever anchor to a screen node (flows.json,
  // comments.jsonl) — a component/pattern definition node structurally
  // cannot have either, so both stay omitted for a definition ref, same as
  // they'd be omitted for a screen node with none.
  if (ref.kind === "screen") {
    const flowRecords = await readScreenFlows(store, ref.screen);
    const flow = flowRecords.find((f) => f.from === input.node);
    if (flow) full.flow = toPublicFlowRecord(flow);
    if (input.fields?.includes("comments")) {
      const commentRecords = await readCommentRecords(store);
      const threads = groupThreads(commentRecords).filter((t) => isScreenTarget(t.root) && t.root.node_id === input.node);
      full.comments = threads.flatMap((t) => [
        toPublicComment(t.root, t.replies.length, { status: t.status, detached: false }),
        ...t.replies.map((r) => toPublicComment(r, 0)),
      ]);
    }
  }
  return selectFields(full, NODE_ALWAYS, NODE_OPTIONAL, input.fields);
}

// ---------------------------------------------------------------------------
// R4 get_design_system
// ---------------------------------------------------------------------------

export type GetDesignSystemInput = {
  view?: View;
  fields?: string[];
};

const DS_ALWAYS = ["token_count", "component_count", "pattern_count", "paths", "last_commit", "decision_count"];
const DS_OPTIONAL = ["tokens", "components", "patterns", "token_values", "component_definitions", "pattern_definitions", "idea", "decisions"];

/**
 * A token's stored value, compacted to one line for `tree.tokens`'
 * per-bucket string (CHR-636). Almost always a plain string (a CSS value) —
 * `String()` covers a bare number too. A composite token (nested object,
 * e.g. `{fontSize, lineHeight}`) is JSON-stringified compactly (no added
 * whitespace) rather than dropped or expanded across multiple entries: it
 * keeps every value honestly represented at this tier without inventing a
 * second grouping scheme just for composites, and — since `JSON.stringify`
 * with no `space` argument never inserts a space — it can't be mistaken for
 * a second `"member value"` pair when a reader splits a bucket's string on
 * whitespace.
 */
function formatTokenMemberValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export async function getDesignSystem(store: Store, input: GetDesignSystemInput): Promise<Record<string, unknown>> {
  const view = input.view ?? "summary";
  const [tokens, componentNames, patternNames, lastCommit, meta] = await Promise.all([
    store.readTokens(),
    store.listComponents(),
    store.listPatterns(),
    store.headCommit(),
    store.readDesignSystemMeta(),
  ]);

  const summary: Record<string, unknown> = {
    token_count: countTokenPaths(tokens),
    component_count: componentNames.length,
    pattern_count: patternNames.length,
    paths: {
      tokens: "design-system/tokens.json",
      components: "design-system/components/",
      patterns: "design-system/patterns/",
    },
    last_commit: lastCommit.sha,
    decision_count: meta.decisions.length,
  };
  if (view === "summary") return selectFields(summary, DS_ALWAYS, DS_OPTIONAL, input.fields);

  const registry = await loadRegistry(store);
  const componentDefs = await Promise.all(
    componentNames.map(async (name) => {
      const html = await store.readComponent(name);
      const def = parseComponentDefinition(name, html);
      // Slots (CHR-636, tree only): every substitutable placeholder on the
      // default-variant's own root — named `data-slot`s plus synthesized
      // positional ones, the same set `collectTemplateSlots` already
      // computes for slot-fill resolution. No new parsing logic; this is
      // the one extra parse per component tree/full already didn't need
      // before CHR-636.
      const defaultVariantHtml = def.variants.find((v) => v.name === def.defaultVariant)?.htmlAug;
      const slots = defaultVariantHtml
        ? collectTemplateSlots(parseScreen(defaultVariantHtml, name, registry).doc).map((s) => s.name)
        : [];
      return { name, def, slots };
    }),
  );

  const tree: Record<string, unknown> = {
    ...summary,
    idea: meta.idea,
    // No body at tree tier — decisions can be large; the full text is only
    // worth the tokens once the caller has drilled in.
    decisions: meta.decisions.map(({ id, date, title, status }) => ({ id, date, title, status })),
    // CHR-636: grouped by bucket, one compact "member value · member value"
    // string per bucket, instead of one {path,kind} object per token path —
    // "every token path with value" is satisfied by reconstruction
    // (`${bucket}.${member}` = value), a deliberate token-economy trade for
    // this tier's LLM reader, not a machine parser. The flat, unambiguously
    // parseable {path,value}[] form stays available unchanged at `full`
    // (`token_values`, below). Breaking change — see Tool-Palette.md.
    // An empty bucket (a fresh project has six) is left out — it would cost
    // tokens to say nothing.
    tokens: Object.entries(tokens)
      .filter(([, members]) => Object.keys(members).length > 0)
      .map(([bucket, members]) => ({
        bucket,
        values: Object.entries(members)
          .map(([member, value]) => `${member} ${formatTokenMemberValue(value)}`)
          .join(" · "),
      })),
    components: componentDefs.map(({ name, def, slots }) => ({
      name,
      file: `design-system/components/${name}.html`,
      variants: def.variants.map((v) => v.name),
      slots,
      ...(meta.component_usage[name] !== undefined ? { usage: meta.component_usage[name] } : {}),
    })),
    // No on-disk marker distinguishes layout vs. interaction patterns yet —
    // "layout" is the safe default until M5 defines pattern kinds properly.
    patterns: patternNames.map((name) => ({
      name,
      file: `design-system/patterns/${name}.html`,
      kind: "layout",
      ...(meta.pattern_usage[name] !== undefined ? { usage: meta.pattern_usage[name] } : {}),
    })),
  };
  if (view === "tree") return selectFields(tree, DS_ALWAYS, DS_OPTIONAL, input.fields);

  const full: Record<string, unknown> = {
    ...tree,
    decisions: meta.decisions,
    // `full` inherits `tree`'s grouped `tokens`/slotted `components`
    // (spread above) rather than re-declaring the old per-path/no-slots
    // shape — `token_values` right below is already the exact, parseable
    // per-path form for anything that needs to consume a token's value
    // precisely, and `full` is the one tier where an agent editing a
    // definition's markup most needs its slot names.
    token_values: Object.entries(tokens).flatMap(([bucket, members]) =>
      Object.entries(members).map(([member, value]) => ({ path: `${bucket}.${member}`, value })),
    ),
    component_definitions: componentDefs.map(({ name, def }) => ({
      name,
      file: `design-system/components/${name}.html`,
      variants: def.variants.map((v) => ({ name: v.name, html_aug: v.htmlAug })),
      html_aug: def.variants.find((v) => v.name === def.defaultVariant)?.htmlAug ?? "",
      ...(meta.component_usage[name] !== undefined ? { usage: meta.component_usage[name] } : {}),
    })),
    pattern_definitions: await Promise.all(
      patternNames.map(async (name) => ({
        name,
        file: `design-system/patterns/${name}.html`,
        html_aug: await store.readPattern(name),
        ...(meta.pattern_usage[name] !== undefined ? { usage: meta.pattern_usage[name] } : {}),
      })),
    ),
  };
  return selectFields(full, DS_ALWAYS, DS_OPTIONAL, input.fields);
}

// ---------------------------------------------------------------------------
// R5 find_nodes
// ---------------------------------------------------------------------------

export type FindNodesInput = {
  where: Predicate[];
  screens?: string[];
  view?: "summary" | "full";
  cursor?: string;
  limit?: number;
};

/** True if any descendant TEXT node of `node` (not `node` itself) contains `pattern`. */
function hasDescendantTextMatch(doc: ScreenDocument, node: InternalNode, pattern: string): boolean {
  for (const childId of node.childIds) {
    const child = doc.nodes[childId];
    if (!child) continue;
    if (child.kind === "text" && (child.text ?? "").includes(pattern)) return true;
    if (hasDescendantTextMatch(doc, child, pattern)) return true;
  }
  return false;
}

/** A fill subtree's own children, plus any further nested slot fills of its own — a fill can itself be a component instance (CHR-581). The full descendant set `find_nodes` walks when matching inside slot content. */
function fillDescendants(sub: NodeSubtree): NodeSubtree[] {
  return [...sub.children, ...Object.values(sub.slotOverrides ?? {})];
}

/** `hasDescendantTextMatch`'s counterpart for a slot-fill subtree — its content lives in `children`/`slotOverrides` on the `NodeSubtree` itself, never in `ScreenDocument.nodes` (CHR-584). */
function hasDescendantTextMatchInFill(sub: NodeSubtree, pattern: string): boolean {
  for (const child of fillDescendants(sub)) {
    if (child.kind === "text" && (child.text ?? "").includes(pattern)) return true;
    if (hasDescendantTextMatchInFill(child, pattern)) return true;
  }
  return false;
}

/** Every node inside a component instance's slot fills, at any depth (CHR-584) — `find_nodes` matches against each of these too, in addition to the instance node itself. */
function collectFillDescendants(node: InternalNode): NodeSubtree[] {
  const out: NodeSubtree[] = [];
  const visit = (sub: NodeSubtree): void => {
    out.push(sub);
    for (const child of fillDescendants(sub)) visit(child);
  };
  for (const sub of Object.values(node.slotOverrides ?? {})) visit(sub);
  return out;
}

/**
 * Everything `matchesPredicate` needs off a match candidate — a live `Node`
 * (`nodeSubject`) or a slot-fill `NodeSubtree` (`fillSubject`, CHR-584). One
 * predicate switch serves both rather than a second copy of it: `nodeRef`
 * carries the formatted node ref `has_comments`/`has_flow` key by, or
 * `undefined` for a fill, which is never addressable and so can never
 * match either — the same way a text node never matches them.
 */
type MatchSubject = {
  kind: InternalNode["kind"];
  refs: NodeRefs;
  nodeRef: string | undefined;
  /** What `has_flow` keys by: the node ref, or a fill's `<screen>.<authored-id>` (CHR-778). */
  flowRef?: string;
  hasTextMatch: (pattern: string) => boolean;
};

function nodeSubject(node: InternalNode, screen: string, doc: ScreenDocument): MatchSubject {
  return {
    kind: node.kind,
    refs: node.refs,
    nodeRef: formatNodeRef(screen, node.id),
    hasTextMatch: (pattern) => hasDescendantTextMatch(doc, node, pattern),
  };
}

function fillSubject(sub: NodeSubtree, flowRef?: string): MatchSubject {
  return { kind: sub.kind, refs: sub.refs, nodeRef: undefined, flowRef, hasTextMatch: (pattern) => hasDescendantTextMatchInFill(sub, pattern) };
}

function matchesPredicate(predicate: Predicate, subject: MatchSubject, commentsByNode: Map<string, boolean>, flowFroms: Set<string>): boolean {
  switch (predicate.kind) {
    case "style_ref": {
      const path = predicate.ref_path.startsWith("$") ? predicate.ref_path.slice(1) : predicate.ref_path;
      return Object.entries(subject.refs.tokens).some(([key, ref]) => key !== "class" && tokenRefMatchesPath(ref, path));
    }
    case "component_ref":
      return subject.refs.component === predicate.component_name;
    case "variant":
      return subject.refs.variant === predicate.variant;
    case "has_comments":
      return subject.nodeRef !== undefined && commentsByNode.get(subject.nodeRef) === true;
    case "text_match":
      // Matches the containing element, not the text node itself — a
      // find_nodes result should be an addressable, patchable node, and
      // text nodes AND'd with any other predicate (which never matches a
      // text node) would always return empty.
      return subject.kind !== "text" && subject.hasTextMatch(predicate.pattern);
    case "has_flow": {
      const flowRef = subject.flowRef ?? subject.nodeRef;
      // An instance also carries the edges its definition contributes (`<instance-ref>--<node-id>`, CHR-1348).
      return flowRef !== undefined && (flowFroms.has(flowRef) || (subject.kind === "component_instance" && flowFroms.has(`${flowRef}--`)));
    }
    default:
      return false;
  }
}

export async function findNodes(store: Store, input: FindNodesInput): Promise<Record<string, unknown>> {
  const view = input.view ?? "summary";
  const limit = input.limit ?? 100;
  const offset = input.cursor ? Number.parseInt(input.cursor, 10) : 0;

  const registry = await loadRegistry(store);
  const [commentRecords, flowRecords] = await Promise.all([readCommentRecords(store), readAllFlows(store)]);
  const commentedNodes = new Map<string, boolean>();
  // Current anchors only (CHR-1249): a re-anchored thread marks its new node, a deleted one none.
  for (const thread of groupThreads(commentRecords)) {
    if (!isScreenTarget(thread.root)) continue; // mockups (ADR-012) and use-case items (ADR-013) stay outside find_nodes
    if (thread.root.node_id) commentedNodes.set(thread.root.node_id, true);
  }
  // Each `from` also under its `--` prefixes: `<instance-ref>--` stands for "an edge expanded from this instance".
  const flowFroms = new Set<string>();
  for (const { from } of flowRecords) {
    flowFroms.add(from);
    for (let i = from.indexOf("--"); i !== -1; i = from.indexOf("--", i + 1)) flowFroms.add(`${from.slice(0, i)}--`);
  }

  // `screens` narrows which screens are searched — components and patterns
  // are project-wide design-system sources, not screen-scoped, so they're
  // always included regardless of this filter. Passed straight through to
  // loadAllDocuments so a scoped query only reads the named screens, not
  // the whole project, and an unknown screen name throws instead of
  // silently contributing zero matches.
  //
  // Exception: has_comments/has_flow are keyed by screen-based node refs
  // (comments.jsonl, flows.json) — a component/pattern node can never match
  // either, so a query made up entirely of those predicates skips loading
  // definitions at all.
  const onlyScreenScopedPredicates =
    input.where.length > 0 && input.where.every((p) => p.kind === "has_comments" || p.kind === "has_flow");
  const { docs: sources, warnings: loadWarnings } = await loadAllDocuments(store, registry, {
    screens: input.screens,
    definitions: !onlyScreenScopedPredicates,
  });

  // Lazy, address-keyed cache of a definition source's explicit-id set — read
  // and computed at most once per matched source (component variant or
  // pattern), not once per project source, since most sources in a project
  // never produce a match at all.
  const explicitIdsCache = new Map<string, Promise<Set<string>>>();
  function explicitIdsForSource(source: SourceDoc): Promise<Set<string>> {
    let cached = explicitIdsCache.get(source.address);
    if (!cached) {
      const html = source.kind === "component" ? store.readComponent(source.name) : store.readPattern(source.name);
      cached = html.then((h) => explicitNodeIds(h, source.variant));
      explicitIdsCache.set(source.address, cached);
    }
    return cached;
  }

  const matches: Record<string, unknown>[] = [];
  for (const source of sources) {
    for (const node of Object.values(source.doc.nodes)) {
      const subject = nodeSubject(node, source.address, source.doc);
      if (input.where.every((p) => matchesPredicate(p, subject, commentedNodes, flowFroms))) {
        matches.push({
          node: formatNodeRef(source.address, node.id),
          screen: source.kind === "screen" ? source.name : null,
          source: source.kind,
          ...(source.kind === "component" ? { component: source.name, variant: source.variant } : {}),
          ...(source.kind === "pattern" ? { pattern: source.name } : {}),
          // A component/pattern match's node ref IS addressable by
          // get_node/update_refs/patch_html (ADR-004 §1/§2) — but a
          // definition is never canonicalized, so its id is only durably
          // stable across a later write when the node carries an explicit
          // `id` in source. "derived" means allocator-generated: reliable
          // for this one call, no guarantee beyond it (NodeIdAllocator's
          // doc comment, model/node-id.ts) — including after a write that
          // itself touches this source. reply_comment stays screen-only
          // regardless (comments anchor to what the browser renders).
          ...(source.kind !== "screen"
            ? { id_stability: (await explicitIdsForSource(source)).has(node.id) ? "explicit" : "derived" }
            : {}),
          tag: node.tag,
          matched_predicates: input.where.map((p) => p.kind),
          ...(view === "full" ? { refs: node.refs, inline_styles: node.inlineStyles } : {}),
        });
      }

      // Slot-fill content (CHR-584): matched against the same predicates, but
      // never addressable by node ref (get_node/update_refs) — a fill has none of its own
      // (`slotOverrides` is deliberately kept out of `ScreenDocument.nodes`).
      // `addressable: false` marks that (it means "no node ref", not "unpatchable"), in the spirit of `id_stability`
      // above; `inside` points at the enclosing instance's own node ref
      // instead; patch_html/inspect_node additionally accept the fill's own
      // authored id (CHR-746), which is why it is reported.
      for (const fillNode of collectFillDescendants(node)) {
        const fill = fillSubject(fillNode, source.kind === "screen" && fillNode.id !== undefined ? formatNodeRef(source.address, fillNode.id) : undefined);
        if (input.where.every((p) => matchesPredicate(p, fill, commentedNodes, flowFroms))) {
          matches.push({
            node: null,
            inside: formatNodeRef(source.address, node.id),
            addressable: false,
            // The authored id, when a screen fill has one — patch_html and
            // inspect_node take "<screen>.<id>" for it (CHR-746). Not for
            // definitions: patchDefinitionHtml does not address fills.
            ...(fillNode.id === undefined || source.kind !== "screen" ? {} : { id: fillNode.id }),
            screen: source.kind === "screen" ? source.name : null,
            source: source.kind,
            ...(source.kind === "component" ? { component: source.name, variant: source.variant } : {}),
            ...(source.kind === "pattern" ? { pattern: source.name } : {}),
            tag: fillNode.tag,
            matched_predicates: input.where.map((p) => p.kind),
            ...(view === "full" ? { refs: fillNode.refs, inline_styles: fillNode.inlineStyles } : {}),
          });
        }
      }
    }
  }

  const page = matches.slice(offset, offset + limit);
  const response: Record<string, unknown> = { nodes: page };
  if (offset + limit < matches.length) response.next_cursor = String(offset + limit);
  if (loadWarnings.length > 0) response.warnings = loadWarnings;
  return response;
}

// ---------------------------------------------------------------------------
// R6 list_comments
// ---------------------------------------------------------------------------

export type ListCommentsInput = {
  screen?: string;
  mockup?: string;
  variant?: string;
  /** ADR-013: one case's threads — header, outcome, steps, branches. */
  use_case?: string;
  /** ADR-013: threads of one anchor type; alone every use-case thread of that type, with `use_case` narrowed to that case. */
  kind?: AnchorType;
  node?: string;
  status?: "open" | "resolved" | "detached" | "any";
  include_replies?: boolean;
  cursor?: string;
  limit?: number;
};

/**
 * Threads with their CURRENT anchor (CHR-1254): every root carries `screen`
 * (or, for a mockup thread, `mockup` and `variant`, ADR-012; for a use-case
 * thread, `item`, ADR-013) and `node` (the
 * same node ref get_node/find_nodes/patch_html use),
 * `detached: true` when that node no longer exists, and `agent` on agent
 * comments. `status: "detached"` lists the open threads that lost their node.
 */
export async function listComments(store: Store, input: ListCommentsInput): Promise<Record<string, unknown>> {
  if (input.screen !== undefined && input.mockup !== undefined) throw new ToolError("validation_failed", "pass either screen or mockup, not both");
  if (input.variant !== undefined && input.mockup === undefined) throw new ToolError("validation_failed", "variant needs mockup");
  if ((input.use_case !== undefined || input.kind !== undefined) && (input.screen !== undefined || input.mockup !== undefined)) {
    throw new ToolError("validation_failed", "use_case and kind select use-case threads — they cannot be combined with screen or mockup");
  }
  const status = input.status ?? "open";
  const includeReplies = input.include_replies ?? false;
  const limit = input.limit ?? 50;
  const offset = input.cursor ? Number.parseInt(input.cursor, 10) : 0;

  const { records, skippedMalformedLines } = await readCommentRecordsWithStats(store);
  let threads = groupThreads(records);
  if (input.node) {
    threads = threads.filter((t) => t.root.node_id === input.node);
  } else if (input.screen) {
    threads = threads.filter((t) => isScreenTarget(t.root) && t.root.screen === input.screen);
  } else if (input.mockup) {
    threads = threads.filter((t) => isMockupTarget(t.root) && t.root.mockup === input.mockup && (input.variant === undefined || t.root.variant === input.variant));
  } else if (input.use_case !== undefined || input.kind !== undefined) {
    const item = input.use_case !== undefined ? `use_case:${input.use_case}` : undefined;
    threads = threads.filter((t) => isItemTarget(t.root) && (item === undefined || t.root.item === item) && (input.kind === undefined || anchorTypeOf(t.root.node_id) === input.kind));
  }
  const detached = await detachedRootIds(store, threads);
  if (status === "detached") {
    threads = threads.filter((t) => threadStatus(t) === "open" && detached.has(t.root.id));
  } else if (status !== "any") {
    threads = threads.filter((t) => threadStatus(t) === status);
  }

  const flattened: PublicComment[] = [];
  for (const thread of threads) {
    flattened.push(toPublicComment(thread.root, thread.replies.length, { status: thread.status, detached: detached.has(thread.root.id) }));
    if (includeReplies) {
      for (const reply of thread.replies) flattened.push(toPublicComment(reply, 0));
    }
  }

  const page = flattened.slice(offset, offset + limit);
  const response: Record<string, unknown> = { comments: page };
  if (offset + limit < flattened.length) response.next_cursor = String(offset + limit);
  if (skippedMalformedLines > 0) response.skipped_malformed_lines = skippedMalformedLines;
  return response;
}
