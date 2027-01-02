import type { Store, TokensDocument } from "../store/index.js";
import {
  loadRegistry,
  parseScreen,
  parseComponentDefinition,
  serializeScreen,
  computeDriftWarnings,
  computeRepeatedPatternWarnings,
  isRepeatedPatternCandidate,
  resolveTokenRef,
  tokenRefPaths,
  type NodeSubtree,
  type ScreenDocument,
  type TokenRef,
} from "../model/index.js";
import { guardMappings } from "../usecases/index.js";
import { loadScreen } from "./context.js";
import { loadAllDocuments } from "./definitions.js";
import { buildStyleOccurrenceIndex } from "./style-index.js";
import { parseNodeRef, formatNodeRef, requireScreenNodeRef } from "./node-ref.js";
import { assertValidBackdrop, backdropCandidateWarning, backdropHint } from "./backdrop.js";
import { syncScreenFlows, syncAllScreenFlows, fillFlowWarnings, unknownFlowTargetWarnings, definitionFlowWarnings, ignoredFlowWarnings } from "./flows.js";
import { diffScreenDocuments } from "./diff.js";
import { findBySelector, findFillById, findFillsBySelector, patchFill, spliceFragment, removeNode } from "./patch.js";
import { convertToComponentInstance, revertComponentInstanceToElement } from "./node-convert.js";
import { isBlockingIssue, issueToWarning } from "./issue-filter.js";
import { slotStylingWarnings } from "./definition-checks.js";
import { checkNewTokenMembers, checkNewComponentName } from "./name-collision.js";
import { assertValidEntityName, assertValidVariantName } from "./name-validation.js";
import { patchDefinitionHtml, patchMockupHtml, setDefinitionFlow, updateRefsDefinition } from "./definition-patch.js";
import {
  ToolError,
  commitFields,
  RESERVED_SET_ATTR_NAMES,
  reservedSetAttrMessage,
  type ResponseMode,
  type Warning,
  type PublicFlow,
  type TokenValue,
} from "./types.js";

function shapeWriteResponse(
  base: Record<string, unknown>,
  doc: ScreenDocument | null,
  before: ScreenDocument | null,
  responseMode: ResponseMode,
): Record<string, unknown> {
  if (responseMode === "summary" || !doc) return base;
  const diff = diffScreenDocuments(before, doc);
  if (responseMode === "diff") return { ...base, diff };
  const nodes = Object.values(doc.nodes).map((n) => ({ id: n.id, tag: n.tag, parent_id: n.parentId }));
  return { ...base, diff, nodes };
}

// At most this many repeated_pattern warnings ride in one response (CHR-635
// review) — `computeRepeatedPatternWarnings` already returns them sorted by
// other-screen occurrence count descending, so the cap keeps the ones most
// worth an agent's attention; the rest are counted, not spelled out
// (`repeated_pattern_omitted_count`), the same way `preexisting_drift_count`
// already summarizes what a response doesn't enumerate.
const REPEATED_PATTERN_CAP = 8;

function mapRepeatedPatternWarnings(
  warnings: ReturnType<typeof computeRepeatedPatternWarnings>,
  screen: string,
  rootNodeId: string,
): Warning[] {
  return warnings.map((w) => ({
    kind: "repeated_pattern" as const,
    target: formatNodeRef(screen, w.nodeId ?? rootNodeId),
    message: w.message,
    suggestion: w.suggestion,
  }));
}

/**
 * The `repeated_pattern` warnings of a whole-screen write (write_html,
 * import_html), capped at REPEATED_PATTERN_CAP. A cheap pre-check first, before
 * paying for buildStyleOccurrenceIndex's project-wide loadAllDocuments scan
 * (CHR-635): most writes touch no visually-styled ad-hoc node at all (a
 * component instance, a pure layout wrapper, plain text) and pay nothing.
 */
export async function repeatedPatternWarningsForWrite(
  store: Store,
  registry: Awaited<ReturnType<typeof loadRegistry>>,
  doc: ScreenDocument,
  screen: string,
): Promise<{ warnings: Warning[]; omittedCount: number }> {
  if (!Object.values(doc.nodes).some((n) => isRepeatedPatternCandidate(n))) return { warnings: [], omittedCount: 0 };
  const styleIndex = await buildStyleOccurrenceIndex(store, registry);
  const all = mapRepeatedPatternWarnings(computeRepeatedPatternWarnings(doc, screen, styleIndex), screen, doc.rootNodeId);
  const warnings = all.slice(0, REPEATED_PATTERN_CAP);
  return { warnings, omittedCount: all.length - warnings.length };
}

// ---------------------------------------------------------------------------
// W1 write_html
// ---------------------------------------------------------------------------

export type WriteHtmlInput = {
  screen: string;
  mode: "create" | "replace";
  title?: string;
  html_aug: string;
  kind?: "screen" | "component" | "pattern";
  response_mode?: ResponseMode;
};

/**
 * Writes a `design-system/components/<name>.html` or `.../patterns/<name>.html`
 * definition file — a default variant plus optional sibling
 * `<template data-variant="x">` blocks. Unlike a screen write, definitions
 * are never canonicalized: the raw html_aug is written verbatim, since
 * re-serializing would inject generated ids and destroy the <template>
 * structure. Variants intentionally repeat ids (promote_to_system output
 * does the same), so cross-variant id uniqueness is not enforced here.
 */
async function writeDefinition(
  store: Store,
  input: WriteHtmlInput,
  kind: "component" | "pattern",
): Promise<Record<string, unknown>> {
  assertValidEntityName(kind, input.screen);
  const existingNames = kind === "component" ? await store.listComponents() : await store.listPatterns();
  const exists = existingNames.includes(input.screen);

  if (input.mode === "create") {
    if (exists) throw new ToolError("conflict", `${kind} "${input.screen}" already exists`);
  } else if (!exists) {
    throw new ToolError("not_found", `${kind} "${input.screen}" was not found`);
  }
  if (input.title) throw new ToolError("validation_failed", 'title applies only to kind "screen"');

  const path = `design-system/${kind}s/${input.screen}.html`;
  const definition = parseComponentDefinition(input.screen, input.html_aug);
  if (definition.variants.length === 0) {
    return {
      kind,
      screen: input.screen,
      path,
      commit: null,
      errors: [{ code: "validation_failed", message: "definition must contain a default-variant root element" }],
      warnings: [],
    };
  }
  const seenVariantNames = new Set<string>();
  for (const variant of definition.variants) {
    // The same rule promote_to_system applies to its caller's list, on the
    // other door: a `data-variant` parsed out of the markup can carry a
    // reserved character just as well, and the resulting `name#variant`
    // address would not parse back (CHR-556).
    try {
      assertValidVariantName(variant.name);
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      return { kind, screen: input.screen, path, commit: null, errors: [{ code: err.code, message: err.message }], warnings: [] };
    }
    if (seenVariantNames.has(variant.name)) {
      return {
        kind,
        screen: input.screen,
        path,
        commit: null,
        errors: [{ code: "validation_failed", message: `duplicate variant name "${variant.name}"` }],
        warnings: [],
      };
    }
    seenVariantNames.add(variant.name);
  }

  const registry = await loadRegistry(store);
  const warnings: Warning[] = [];
  const variantDocs: ScreenDocument[] = [];
  for (const variant of definition.variants) {
    const target = `${input.screen}#${variant.name}`;
    const { doc, errors } = parseScreen(variant.htmlAug, input.screen, registry);
    const blockingErrors = errors.filter(isBlockingIssue);
    if (blockingErrors.length > 0) {
      return { kind, screen: input.screen, path, commit: null, errors: blockingErrors, warnings: [] };
    }
    for (const e of errors.filter((e) => !isBlockingIssue(e))) warnings.push(issueToWarning(e, target));
    // Only components get their slots substituted — a pattern is never
    // expanded into an instance, so its slot styling survives.
    if (kind === "component") warnings.push(...slotStylingWarnings(doc, target));
    if (kind === "component") warnings.push(...(await definitionFlowWarnings(store, `component:${input.screen}#${variant.name}`, doc)));
    variantDocs.push(doc);
  }
  if (kind === "pattern") warnings.push(...ignoredFlowWarnings(input.html_aug, `pattern:${input.screen}`, "pattern"));

  // Self-reference: the renderer has no recursion guard for a component
  // instance that refers to its own definition.
  if (kind === "component") {
    for (const doc of variantDocs) {
      for (const node of Object.values(doc.nodes)) {
        if (node.refs.component === input.screen) {
          throw new ToolError("validation_failed", `component "${input.screen}" cannot reference itself`);
        }
      }
    }
  }

  // Patterns are not in the registry (NodeRefs has no pattern ref), so only a new component can collide with a token member.
  if (kind === "component" && !exists) warnings.push(...(await checkNewComponentName(store, input.screen, { incoming: variantDocs })));

  if (kind === "component") {
    await store.writeComponent(input.screen, input.html_aug);
    // The definition's flows reach every screen through its instances (CHR-1348).
    await syncAllScreenFlows(store);
  } else await store.writePattern(input.screen, input.html_aug);
  const commitResult = await store.commit(`write_html: ${kind}:${input.screen}`);

  return {
    kind,
    name: input.screen,
    path,
    ...commitFields(commitResult),
    variants: definition.variants.map((v) => v.name),
    warnings,
  };
}

export async function writeHtml(store: Store, input: WriteHtmlInput): Promise<Record<string, unknown>> {
  if (input.kind === "component" || input.kind === "pattern") {
    return writeDefinition(store, input, input.kind);
  }
  const responseMode = input.response_mode ?? "summary";
  const existingNames = await store.listScreens();
  const exists = existingNames.includes(input.screen);

  if (input.mode === "create") {
    assertValidEntityName("screen", input.screen);
    if (exists) throw new ToolError("conflict", `screen "${input.screen}" already exists`);
    if (!input.title) throw new ToolError("validation_failed", "title is required when mode is \"create\"");
  } else if (!exists) {
    throw new ToolError("not_found", `screen "${input.screen}" was not found`);
  }

  const before = exists ? (await loadScreen(store, input.screen)).doc : null;

  const registry = await loadRegistry(store);
  const { doc, errors } = parseScreen(input.html_aug, input.screen, registry);
  if (input.title) doc.title = input.title;

  const path = `screens/${input.screen}.html`;
  // unresolved_ref and suspicious_attr degrade to a warning rather than
  // blocking (see issue-filter.ts): a token or component can go missing for
  // reasons unrelated to this write, and blocking the *entire* screen on a
  // stale ref (or a likely-misspelled data-* attribute) elsewhere in it
  // would mean an agent can no longer round-trip an otherwise-untouched
  // file. Every other error kind (malformed HTML, duplicate ids, ...)
  // still blocks.
  const blockingErrors = errors.filter(isBlockingIssue);
  if (blockingErrors.length > 0) {
    return { screen: input.screen, path, commit: null, errors: blockingErrors, warnings: [] };
  }
  const refWarnings: Warning[] = errors
    .filter((e) => !isBlockingIssue(e))
    .map((e) => issueToWarning(e, formatNodeRef(input.screen, e.nodeId ?? doc.rootNodeId)));

  await assertValidBackdrop(store, input.screen, doc, { before });

  const mappingGuard = exists ? await guardMappings(store, [input.screen]) : undefined;
  await store.writeScreen(input.screen, serializeScreen(doc));
  await syncScreenFlows(store, doc);
  const commitResult = await store.commit(`write_html: ${input.screen}`);
  const mappings = await mappingGuard?.broken();

  const tokens = await store.readTokens();
  const driftWarnings: Warning[] = computeDriftWarnings(doc, tokens).map((w) => ({
    kind: "drift",
    target: formatNodeRef(input.screen, w.nodeId ?? doc.rootNodeId),
    message: w.message,
    suggestion: w.suggestion,
  }));

  const { warnings: repeatedPatternWarnings, omittedCount: repeatedPatternOmittedCount } = await repeatedPatternWarningsForWrite(
    store,
    registry,
    doc,
    input.screen,
  );

  const backdropWarning = await backdropCandidateWarning(store, registry, input.screen, doc);
  const warnings = [
    ...refWarnings,
    ...fillFlowWarnings(doc),
    ...(await unknownFlowTargetWarnings(store, doc)),
    ...driftWarnings,
    ...repeatedPatternWarnings,
    ...(backdropWarning ? [backdropWarning] : []),
    ...(mappings?.warnings ?? []),
  ];

  const base = {
    screen: input.screen,
    path,
    ...commitFields(commitResult),
    root_node_id: doc.rootNodeId,
    node_count: Object.keys(doc.nodes).length,
    warnings,
    ...(repeatedPatternOmittedCount > 0 ? { repeated_pattern_omitted_count: repeatedPatternOmittedCount } : {}),
    ...(mappings && mappings.omitted > 0 ? { mapping_stale_omitted_count: mappings.omitted } : {}),
  };
  return shapeWriteResponse(base, doc, before, responseMode);
}

// ---------------------------------------------------------------------------
// W2 patch_html
// ---------------------------------------------------------------------------

export type PatchTarget = { kind: "node"; node: string } | { kind: "selector"; screen: string; css_selector: string };
export type PatchOperation = "replace" | "insert_before" | "insert_after" | "delete" | "set_attr";

export type PatchHtmlInput = {
  target: PatchTarget;
  operation: PatchOperation;
  html_aug?: string;
  attr?: { name: string; value: string | null };
  response_mode?: ResponseMode;
};

export async function patchHtml(store: Store, input: PatchHtmlInput): Promise<Record<string, unknown>> {
  const responseMode = input.response_mode ?? "summary";
  const nodeRef = input.target.kind === "node" ? parseNodeRef(input.target.node) : null;
  if (nodeRef?.kind === "mockup") return patchMockupHtml(store, nodeRef, input);
  if (nodeRef && nodeRef.kind !== "screen") return patchDefinitionHtml(store, nodeRef, input);

  const targetNodeRef = nodeRef ? requireScreenNodeRef(nodeRef, "patch_html") : null;
  const screen = input.target.kind === "node" ? targetNodeRef!.screen : input.target.screen;

  const { doc: before } = await loadScreen(store, screen);
  const doc: ScreenDocument = structuredClone(before);
  const registry = await loadRegistry(store);

  // A target is a flat-map node, or — when the id/selector only exists inside a
  // component instance's slot fill — that fill's subtree (CHR-746).
  type PatchTargetItem = { kind: "node"; id: string } | { kind: "fill"; sub: NodeSubtree };
  const targets: PatchTargetItem[] = [];
  if (input.target.kind === "node") {
    const id = targetNodeRef!.nodeId;
    const fill = doc.nodes[id] ? undefined : findFillById(doc, id);
    if (!fill && !doc.nodes[id]) throw new ToolError("not_found", `node "${formatNodeRef(screen, id)}" was not found${backdropHint(doc)}`);
    targets.push(fill ? { kind: "fill", sub: fill.sub } : { kind: "node", id });
  } else {
    for (const n of findBySelector(doc, input.target.css_selector)) targets.push({ kind: "node", id: n.id });
    for (const f of findFillsBySelector(doc, input.target.css_selector)) targets.push({ kind: "fill", sub: f.sub });
    if (targets.length === 0) throw new ToolError("not_found", `no node matched selector "${input.target.css_selector}"`);
  }

  const affected = new Set<string>();
  const refWarnings: Warning[] = [];

  for (const target of targets) {
    if (target.kind === "fill") {
      const result = patchFill(
        doc,
        target.sub,
        { operation: input.operation, html_aug: input.html_aug, attr: input.attr },
        registry,
      );
      if (!result) continue;
      for (const fillId of result.affected) affected.add(formatNodeRef(screen, fillId));
      for (const w of result.refWarnings) refWarnings.push(issueToWarning(w.issue, formatNodeRef(screen, w.owner)));
      continue;
    }
    const id = target.id;
    // A selector can match both an ancestor and one of its own descendants;
    // deleting the ancestor already removed the descendant's entry.
    const node = doc.nodes[id];
    if (!node) continue;
    switch (input.operation) {
      case "delete": {
        if (!node.parentId) throw new ToolError("validation_failed", "cannot delete the screen's root node");
        removeNode(doc, id);
        affected.add(formatNodeRef(screen, id));
        break;
      }
      case "set_attr": {
        if (!input.attr) throw new ToolError("validation_failed", "attr is required for operation \"set_attr\"");
        if (RESERVED_SET_ATTR_NAMES.has(input.attr.name)) {
          throw new ToolError("validation_failed", reservedSetAttrMessage(input.attr.name));
        }
        if (input.attr.value === null) delete node.attributes[input.attr.name];
        else node.attributes[input.attr.name] = input.attr.value;
        affected.add(formatNodeRef(screen, id));
        break;
      }
      case "replace": {
        if (!input.html_aug) throw new ToolError("validation_failed", "html_aug is required for operation \"replace\"");
        if (!node.parentId) throw new ToolError("validation_failed", "cannot replace the screen's root node");
        const parent = doc.nodes[node.parentId]!;
        const index = parent.childIds.indexOf(id);
        removeNode(doc, id);
        const { ids: newIds, refWarnings: rw } = spliceFragment(doc, input.html_aug, parent.id, registry);
        parent.childIds.splice(index, 0, ...newIds);
        for (const newId of newIds) affected.add(formatNodeRef(screen, newId));
        for (const w of rw) refWarnings.push(issueToWarning(w, formatNodeRef(screen, w.nodeId ?? parent.id)));
        break;
      }
      case "insert_before":
      case "insert_after": {
        if (!input.html_aug) throw new ToolError("validation_failed", `html_aug is required for operation "${input.operation}"`);
        if (!node.parentId) throw new ToolError("validation_failed", "cannot insert as a sibling of the screen's root node");
        const parent = doc.nodes[node.parentId]!;
        const index = parent.childIds.indexOf(id);
        const { ids: newIds, refWarnings: rw } = spliceFragment(doc, input.html_aug, parent.id, registry);
        parent.childIds.splice(input.operation === "insert_before" ? index : index + 1, 0, ...newIds);
        for (const newId of newIds) affected.add(formatNodeRef(screen, newId));
        for (const w of rw) refWarnings.push(issueToWarning(w, formatNodeRef(screen, w.nodeId ?? parent.id)));
        break;
      }
    }
  }

  await assertValidBackdrop(store, screen, doc, { before, onlyNewMisplaced: true });

  const mappingGuard = input.operation === "set_attr" || input.operation.startsWith("insert") ? undefined : await guardMappings(store, [screen]);
  await store.writeScreen(screen, serializeScreen(doc));
  await syncScreenFlows(store, doc);
  const commitResult = await store.commit(`patch_html: ${screen}`);
  const mappings = await mappingGuard?.broken();

  const tokens = await store.readTokens();
  const allDriftWarnings: Warning[] = computeDriftWarnings(doc, tokens).map((w) => ({
    kind: "drift",
    target: formatNodeRef(screen, w.nodeId ?? doc.rootNodeId),
    message: w.message,
    suggestion: w.suggestion,
  }));
  // A patch only touches affected_nodes — cross-screen drift on nodes this
  // call never looked at would be noise, not feedback on this write. The
  // count keeps that pre-existing drift visible without spelling it out.
  const scopedDriftWarnings = allDriftWarnings.filter((w) => affected.has(w.target!));
  const preexistingDriftCount = allDriftWarnings.length - scopedDriftWarnings.length;

  // Cheap pre-check, scoped to only the raw ids this call actually touched
  // (formatNodeRef(screen, id) === `${screen}.${id}`, so stripping the
  // shared screen prefix recovers them from `affected` without a second
  // set) — the common `set_attr` on a layout-only node, a flow-target
  // change, a text edit, pays nothing for repeated_pattern at all.
  const affectedNodeIds = [...affected].map((ref) => ref.slice(screen.length + 1));
  const hasAffectedCandidate = affectedNodeIds.some((id) => {
    const node = doc.nodes[id];
    return node !== undefined && isRepeatedPatternCandidate(node);
  });
  let scopedRepeatedPatternWarnings: Warning[] = [];
  let preexistingRepeatedPatternCount = 0;
  let repeatedPatternOmittedCount = 0;
  if (hasAffectedCandidate) {
    const styleIndex = await buildStyleOccurrenceIndex(store, registry);
    // Two calls, not one filtered by target: a group warning names only its
    // FIRST member as `target`, so filtering the unscoped list by
    // `affected.has(target)` would silently drop a group this patch did
    // touch whenever that first member happens to sit outside `affected`
    // (see computeRepeatedPatternWarnings's own doc comment). Passing
    // `scopeNodeIds` in re-derives the right representative/count from the
    // affected subset itself instead.
    const allCount = computeRepeatedPatternWarnings(doc, screen, styleIndex).length;
    const scopedAll = mapRepeatedPatternWarnings(
      computeRepeatedPatternWarnings(doc, screen, styleIndex, { scopeNodeIds: new Set(affectedNodeIds) }),
      screen,
      doc.rootNodeId,
    );
    preexistingRepeatedPatternCount = allCount - scopedAll.length;
    scopedRepeatedPatternWarnings = scopedAll.slice(0, REPEATED_PATTERN_CAP);
    repeatedPatternOmittedCount = scopedAll.length - scopedRepeatedPatternWarnings.length;
  }

  const backdropWarning = await backdropCandidateWarning(store, registry, screen, doc);

  const base = {
    screen,
    path: `screens/${screen}.html`,
    ...commitFields(commitResult),
    affected_nodes: [...affected],
    warnings: [
      ...refWarnings,
      ...fillFlowWarnings(doc, new Set(affectedNodeIds)),
      ...(await unknownFlowTargetWarnings(store, doc, new Set(affectedNodeIds))),
      ...scopedDriftWarnings,
      ...scopedRepeatedPatternWarnings,
      ...(backdropWarning ? [backdropWarning] : []),
      ...(mappings?.warnings ?? []),
    ],
    preexisting_drift_count: preexistingDriftCount,
    // Only when the index was actually built: absent means "not measured",
    // `0` means "measured, nothing repeated". Reporting a flat `0` on the
    // skipped path would claim a clean screen the scan never looked at, and
    // would grow every ordinary patch response by a field (CHR-635 review).
    ...(hasAffectedCandidate ? { preexisting_repeated_pattern_count: preexistingRepeatedPatternCount } : {}),
    ...(repeatedPatternOmittedCount > 0 ? { repeated_pattern_omitted_count: repeatedPatternOmittedCount } : {}),
    ...(mappings && mappings.omitted > 0 ? { mapping_stale_omitted_count: mappings.omitted } : {}),
  };
  return shapeWriteResponse(base, doc, before, responseMode);
}

// ---------------------------------------------------------------------------
// W3 update_refs
// ---------------------------------------------------------------------------

export type UpdateRefsInput = {
  node: string;
  refs: {
    component_ref?: string | null;
    variant?: string | null;
    token_refs?: Record<string, string | null>;
  };
};

export async function updateRefs(store: Store, input: UpdateRefsInput): Promise<Record<string, unknown>> {
  const parsedRef = parseNodeRef(input.node);
  if (parsedRef.kind === "mockup") throw new ToolError("validation_failed", "update_refs does not support mockup node refs");
  if (parsedRef.kind !== "screen") return updateRefsDefinition(store, parsedRef, input);

  const { screen, nodeId } = parsedRef;
  const { doc } = await loadScreen(store, screen);
  const liveNode = doc.nodes[nodeId];
  // A slot-fill element addressed by its authored id (CHR-1141): same ref, style and variant handling as a live node.
  const fillLoc = liveNode ? undefined : findFillById(doc, nodeId);
  const fill = fillLoc?.sub;
  if (!liveNode && !fill) throw new ToolError("not_found", `node "${input.node}" was not found`);
  const node = (liveNode ?? fill)!;
  if (fill && input.refs.component_ref !== undefined && (input.refs.component_ref === null || fill.kind !== "component_instance")) {
    throw new ToolError(
      "validation_failed",
      `"${input.node}" is slot-fill content — component_ref can only rebind a fill that already is a component instance; replace the fill (patch_html replace) to change what it is`,
    );
  }

  const registry = await loadRegistry(store);
  const warnings: Warning[] = [];
  const applied: Record<string, unknown> = {};

  if (input.refs.component_ref !== undefined) {
    if (input.refs.component_ref === null) {
      if (node.kind === "component_instance") revertComponentInstanceToElement(doc, liveNode!);
      else delete node.refs.component;
    } else {
      if (!registry.componentNames.has(input.refs.component_ref)) {
        warnings.push({ kind: "unknown_ref", target: input.node, message: `component "${input.refs.component_ref}" is not in the design system` });
      }
      if (node.kind === "component_instance") {
        // Already an instance — just rebind which component it's an instance of.
        node.refs.component = input.refs.component_ref;
      } else {
        convertToComponentInstance(doc, liveNode!, input.refs.component_ref);
      }
    }
    applied.component_ref = input.refs.component_ref;
  }

  if (input.refs.variant !== undefined) {
    if (input.refs.variant === null) delete node.refs.variant;
    else node.refs.variant = input.refs.variant;
    applied.variant = input.refs.variant;
  }

  if (input.refs.token_refs) {
    const appliedTokens: Record<string, TokenRef | null> = {};
    const hasRemoval = Object.values(input.refs.token_refs).some((path) => path === null);
    const tokens = hasRemoval ? await store.readTokens() : null;
    for (const [prop, path] of Object.entries(input.refs.token_refs)) {
      if (path === null) {
        const currentRef = node.refs.tokens[prop];
        // The agent removed the *ref*, not the styling — write the ref's
        // last resolved value back as a literal so the property (and
        // whatever visual result it produced) survives the removal
        // instead of silently vanishing from the style attribute.
        if (currentRef !== undefined) node.inlineStyles[prop] = resolveTokenRef(currentRef, tokens!);
        delete node.refs.tokens[prop];
      } else {
        if (!registry.tokenPaths.has(path)) {
          warnings.push({ kind: "unknown_ref", target: input.node, message: `"$${path}" does not resolve in the design system` });
        }
        node.refs.tokens[prop] = path;
        // A pre-existing inline literal for this same property must go —
        // the serializer emits token refs before inlineStyles, so leaving
        // it in place means the literal wins on "last declaration wins"
        // and the adopted ref silently never renders.
        delete node.inlineStyles[prop];
      }
      appliedTokens[prop] = path;
    }
    applied.token_refs = appliedTokens;
  }

  await store.writeScreen(screen, serializeScreen(doc));
  // component_ref can fold a subtree (and its flow triggers) into slot fills.
  await syncScreenFlows(store, doc);
  const commitResult = await store.commit(`update_refs: ${input.node}`);

  warnings.push(...fillFlowWarnings(doc, new Set([fillLoc ? fillLoc.owner.id : nodeId])));
  return { node: input.node, ...commitFields(commitResult), applied_refs: applied, warnings };
}

// ---------------------------------------------------------------------------
// W4 set_tokens
// ---------------------------------------------------------------------------

export type SetTokensInput = {
  tokens: Record<string, TokenValue | null>;
  mode: "replace" | "patch";
  response_mode?: ResponseMode;
};

function flattenTokenPaths(doc: TokensDocument): Set<string> {
  const paths = new Set<string>();
  for (const [bucket, members] of Object.entries(doc)) {
    for (const member of Object.keys(members)) paths.add(`${bucket}.${member}`);
  }
  return paths;
}

const MALFORMED_TOKEN_PATH_HINT =
  'expected a dotted "<bucket>.<member>" key (e.g. "color.primary") or a nested { "<bucket>": { "<member>": value } } object';

/**
 * Accepts both dotted keys ("color.primary") and nested objects
 * ({ color: { primary: ... } }), matching the on-disk TokensDocument shape,
 * and flattens either (or a mix of both in the same call) to bucket.member
 * paths. A nested `null` deletes that member, same as a dotted null.
 */
function flattenTokenInput(tokens: Record<string, TokenValue | null>): [path: string, value: TokenValue | null][] {
  const result: [string, TokenValue | null][] = [];
  function walk(path: string, value: TokenValue | null): void {
    if (value !== null && typeof value === "object") {
      for (const [childKey, childValue] of Object.entries(value)) walk(`${path}.${childKey}`, childValue);
    } else {
      result.push([path, value]);
    }
  }
  for (const [key, value] of Object.entries(tokens)) walk(key, value);
  return result;
}

export async function setTokens(store: Store, input: SetTokensInput): Promise<Record<string, unknown>> {
  const tokens = await store.readTokens();
  const pathsBefore = flattenTokenPaths(tokens);
  const appliedPaths: string[] = [];

  if (input.mode === "replace") {
    // "replace" replaces the *bucket*, not the whole tokens.json: any bucket
    // touched by this call keeps only the paths given here, dropping
    // pre-existing members not mentioned — replacing the entire file from a
    // partial path->value map would be destructive in a way nothing in the
    // schema asks for.
    const touchedBuckets = new Set(Object.keys(input.tokens).map((path) => path.split(".")[0]!));
    for (const bucket of touchedBuckets) tokens[bucket] = {};
  }

  for (const [path, value] of flattenTokenInput(input.tokens)) {
    const dot = path.indexOf(".");
    if (dot === -1) throw new ToolError("validation_failed", `malformed token path "${path}" — ${MALFORMED_TOKEN_PATH_HINT}`);
    const bucket = path.slice(0, dot);
    const member = path.slice(dot + 1);
    tokens[bucket] ??= {};
    if (value === null) delete tokens[bucket]![member];
    else tokens[bucket]![member] = value;
    appliedPaths.push(path);
  }

  // Paths present before this call but gone afterward — covers both an
  // explicit null-delete and a "replace" mode bucket wipe dropping a
  // member nobody re-specified. Any node still holding one of these as a
  // ref is now dangling.
  const pathsAfter = flattenTokenPaths(tokens);
  const deletedPaths = [...pathsBefore].filter((p) => !pathsAfter.has(p));

  // Bare member names (what class="$name" resolves against); checkNewTokenMembers keeps only those new to the registry.
  const bareName = (path: string): string => path.slice(path.indexOf(".") + 1);
  const newBareNames = [...pathsAfter].map(bareName);
  const collisionWarnings = await checkNewTokenMembers(store, newBareNames);

  // Pre-write scan for the dangling-ref check: a class="$..." ref to a path
  // that's about to be deleted only resolves (and lands in refs.tokens at
  // all — resolveClassRef in model/parser.ts) against the registry that
  // still contains it. Scanning after the delete would make the reference
  // parse as unresolved and vanish from refs.tokens, hiding the very thing
  // this check exists to catch.
  // load_failed warnings are dropped from this pass — a blocking parse
  // issue or duplicate variant name doesn't depend on tokens.json, so the
  // post-write scan below reports the same ones; keeping only one set
  // avoids reporting the same broken source twice.
  // Only run at all when something is actually being deleted — this pass
  // exists purely for dangling-ref detection, and re-parsing the whole
  // project on every patch call (the dominant, non-deleting case) for a
  // check with nothing to check is exactly the O(project)-per-call waste
  // this ticket exists to remove.
  const sourcesBefore = deletedPaths.length > 0 ? (await loadAllDocuments(store, await loadRegistry(store))).docs : [];

  await store.writeTokens(tokens);
  const commitResult = await store.commit(`set_tokens: ${appliedPaths.join(", ")}`);

  // Post-write scan for propagation: the mirror image — a class="$..." ref
  // to a path *newly* applied by this call only resolves against the
  // registry that now includes it.
  const registryAfter = await loadRegistry(store);
  const { docs: sourcesAfter, warnings: loadWarningsAfter } = await loadAllDocuments(store, registryAfter);

  const affectedScreens = new Set<string>();
  const affectedComponents = new Set<string>();
  const affectedPatterns = new Set<string>();
  let propagatedNodeCount = 0;
  for (const source of sourcesAfter) {
    for (const node of Object.values(source.doc.nodes)) {
      const refPaths = new Set<string>();
      for (const ref of Object.values(node.refs.tokens)) {
        for (const path of tokenRefPaths(ref)) refPaths.add(path);
      }
      if (appliedPaths.some((p) => refPaths.has(p))) {
        propagatedNodeCount += 1;
        if (source.kind === "screen") affectedScreens.add(source.name);
        else if (source.kind === "component") affectedComponents.add(source.name);
        else affectedPatterns.add(source.name);
      }
    }
  }

  // Dangling-ref reporting is grouped by source kind, not just "screens",
  // since a deleted token can now be discovered dangling in a component or
  // pattern definition too.
  const danglingSourcesByPath = new Map<string, Set<string>>();
  for (const source of sourcesBefore) {
    for (const node of Object.values(source.doc.nodes)) {
      const refPaths = new Set<string>();
      for (const ref of Object.values(node.refs.tokens)) {
        for (const path of tokenRefPaths(ref)) refPaths.add(path);
      }
      for (const deletedPath of deletedPaths) {
        if (!refPaths.has(deletedPath)) continue;
        const sourceLabels = danglingSourcesByPath.get(deletedPath) ?? new Set<string>();
        sourceLabels.add(source.address);
        danglingSourcesByPath.set(deletedPath, sourceLabels);
      }
    }
  }

  const danglingWarnings: Warning[] = [...danglingSourcesByPath.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, addresses]) => ({
      kind: "unknown_ref",
      message: `"$${path}" was deleted but is still referenced in: ${[...addresses].sort().join(", ")}`,
    }));
  const warnings: Warning[] = [...loadWarningsAfter, ...danglingWarnings, ...collisionWarnings];

  return {
    ...commitFields(commitResult),
    path: "design-system/tokens.json",
    applied_tokens: appliedPaths,
    propagated_node_count: propagatedNodeCount,
    affected_screens: [...affectedScreens],
    affected_components: [...affectedComponents],
    affected_patterns: [...affectedPatterns],
    warnings,
  };
}

// ---------------------------------------------------------------------------
// W5 set_flow
// ---------------------------------------------------------------------------

export type SetFlowInput = {
  node: string;
  flow: PublicFlow | null;
};

export async function setFlow(store: Store, input: SetFlowInput): Promise<Record<string, unknown>> {
  const parsed = parseNodeRef(input.node);
  if (parsed.kind === "component") return setDefinitionFlow(store, parsed, input);
  if (parsed.kind === "pattern") {
    throw new ToolError("validation_failed", "set_flow does not support pattern node refs — a pattern is never expanded into a screen, so a flow on it could never be an edge");
  }
  const { screen, nodeId } = requireScreenNodeRef(parsed, "set_flow");
  const { doc } = await loadScreen(store, screen);
  if (!doc.nodes[nodeId]) {
    const hint = findFillById(doc, nodeId)
      ? " — it is slot-fill content; change its flow by replacing the fill (patch_html replace) or with write_html"
      : "";
    throw new ToolError("not_found", `node "${input.node}" was not found${hint}`);
  }
  // A text node has no tag to carry data-flow-*, so the edge would be dropped on serialize.
  const { kind, parentId } = doc.nodes[nodeId];
  if (kind === "text") {
    throw new ToolError(
      "validation_failed",
      `node "${input.node}" is a text node and cannot carry a flow — set it on its parent element "${formatNodeRef(screen, parentId!)}"`,
    );
  }

  // The edge is written into the trigger node's data-flow-target/-trigger
  // attributes, not flows.json alone — flows.json is a derived mirror kept
  // in sync by syncScreenFlows (same as write_html/patch_html), and HTML is
  // the single source of truth re-parsed on every read. A flows.json-only
  // write would otherwise get silently wiped by the next write_html/
  // patch_html to this screen, which resyncs flows.json from the HTML.
  doc.flows = doc.flows.filter((f) => f.triggerNodeId !== nodeId);
  if (input.flow) {
    doc.flows.push({
      triggerNodeId: nodeId,
      triggerEvent: input.flow.event,
      targetKind: input.flow.to_kind,
      targetId: input.flow.to,
    });
  }

  await store.writeScreen(screen, serializeScreen(doc));
  await syncScreenFlows(store, doc);
  const commitResult = await store.commit(`set_flow: ${input.node}`);

  return {
    node: input.node,
    ...commitFields(commitResult),
    path: "flows.json",
    applied_flow: input.flow,
    warnings: input.flow ? await unknownFlowTargetWarnings(store, doc, new Set([nodeId])) : [],
  };
}
