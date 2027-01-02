import { createHash } from "node:crypto";
import type { Store, FlowRecord } from "../store/index.js";
import { FsStore } from "../store/index.js";
import { initProject, ProjectExistsError } from "../init/init-project.js";
import { CONFIG_FILENAME } from "../init/artisign-config.js";
import {
  loadRegistry,
  parseScreen,
  parseComponentDefinition,
  serializeScreen,
  serializeDetachedSubtree,
  rewriteLiteralStyleValueInDefinition,
  type Node as InternalNode,
  type NodeSubtree,
  type ScreenDocument,
} from "../model/index.js";
import { guardMappings } from "../usecases/index.js";
import { loadScreen } from "./context.js";
import { loadAllDocuments } from "./definitions.js";
import { parseNodeRef, formatNodeRef, requireScreenNodeRef } from "./node-ref.js";
import { repeatedPatternWarningsForWrite } from "./writes.js";
import { syncScreenFlows, belongsToScreen, fillFlowWarnings, withFlowsLock } from "./flows.js";
import { danglingBackdropWarnings } from "./backdrop.js";
import { readVariantLinks } from "./variants.js";
import { nodeToSubtree, convertToComponentInstance, subtreesStructurallyEqual } from "./node-convert.js";
import { deleteMockupEntity } from "./mockups.js";
import { acceptsForce, deleteUseCaseEntity, isUseCaseEntityKind, type UseCaseEntityKind } from "./usecases.js";
import { slotStylingWarnings } from "./definition-checks.js";
import { checkNewTokenMembers, checkNewComponentName } from "./name-collision.js";
import { assertValidEntityName, assertValidVariantName } from "./name-validation.js";
import { ToolError, commitFields, type Warning, type ToolHandlerContext } from "./types.js";

function contentHash(html: string): string {
  return createHash("sha256").update(html).digest("hex");
}

function hasStyleValue(styles: Record<string, string>, value: string, property: string): boolean {
  return styles[property] === value;
}

function subtreeHasInlineStyleValue(subtree: NodeSubtree, value: string, property: string): boolean {
  if (hasStyleValue(subtree.inlineStyles, value, property)) return true;
  return subtree.children.some((child) => subtreeHasInlineStyleValue(child, value, property));
}

/**
 * True if `value` appears as an inline style value anywhere in `doc` —
 * document nodes *and* component-instance slot-override content, which
 * lives outside `doc.nodes` (in each such node's `slotOverrides`) and is
 * therefore invisible to a plain `Object.values(doc.nodes)` scan. Slot
 * content is never assigned a node id of its own (`buildSubtree` in
 * model/parser.ts doesn't touch the id allocator), so a match found only
 * there can inform *whether* a file needs rewriting but can never be named
 * in `rewritten_nodes` — a structural gap in the canonical model, not
 * something this scan can paper over.
 */
function docHasInlineStyleValue(doc: ScreenDocument, value: string, property: string): boolean {
  for (const node of Object.values(doc.nodes)) {
    if (hasStyleValue(node.inlineStyles, value, property)) return true;
    if (node.slotOverrides && Object.values(node.slotOverrides).some((s) => subtreeHasInlineStyleValue(s, value, property))) {
      return true;
    }
  }
  return false;
}

/**
 * Promotes every literal `property` declaration matching `value` inside a slot
 * subtree to a `$path` ref, in place — the same treatment a screen's own
 * `doc.nodes` get, extended to slot-override content.
 * Returns whether anything changed. No node id exists for slot content
 * (see docHasInlineStyleValue's doc comment), so a match here still can't
 * be named in `rewritten_nodes` — only the enclosing screen is marked
 * affected.
 */
function promoteInlineStyleInSubtree(subtree: NodeSubtree, value: string, path: string, property: string): boolean {
  let changed = false;
  if (subtree.inlineStyles[property] === value) {
    delete subtree.inlineStyles[property];
    subtree.refs.tokens[property] = path;
    changed = true;
  }
  for (const child of subtree.children) {
    if (promoteInlineStyleInSubtree(child, value, path, property)) changed = true;
  }
  return changed;
}

function deriveScreenName(seedUrl: string, existing: string[]): string {
  const base = new URL(seedUrl).pathname.split("/").filter(Boolean).pop()?.replace(/\.\w+$/, "") || "imported";
  let name = base;
  let n = 1;
  while (existing.includes(name)) {
    name = `${base}-${n}`;
    n += 1;
  }
  return name;
}

// ---------------------------------------------------------------------------
// L1 init_project
// ---------------------------------------------------------------------------

export type InitProjectSeed =
  | { kind: "empty" }
  | { kind: "html"; html_aug: string; screen: string };

export type InitProjectInput = {
  dir: string;
  name?: string;
  seed: InitProjectSeed;
  git?: boolean;
};

export async function initProjectTool(input: InitProjectInput, ctx?: ToolHandlerContext): Promise<Record<string, unknown>> {
  // Before the first write: a scaffold left behind by a rejected seed would refuse the corrected call.
  if (input.seed.kind !== "empty") assertValidEntityName("screen", input.seed.screen);

  const { gitignoreCreated } = await initProject(input.dir).catch((err: unknown) => {
    if (err instanceof ProjectExistsError) throw new ToolError("conflict", err.message);
    throw err;
  });
  const store = new FsStore(input.dir);
  const filesCreated = [
    CONFIG_FILENAME,
    "design-system/tokens.json",
    "flows.json",
    "comments.jsonl",
    ...(gitignoreCreated ? [".gitignore"] : []),
  ];

  if (input.name) {
    const config = await store.readArtisignConfig();
    config.name = input.name;
    await store.writeArtisignConfig(config);
  }
  if (input.git === false) {
    const config = await store.readArtisignConfig();
    config.settings.autoCommit = false;
    await store.writeArtisignConfig(config);
  }

  const screens: string[] = [];
  if (input.seed.kind !== "empty") {
    const html_aug = input.seed.html_aug;
    const screenName = input.seed.screen;
    const registry = await loadRegistry(store);
    const { doc } = parseScreen(html_aug, screenName, registry);
    await store.writeScreen(screenName, serializeScreen(doc));
    await syncScreenFlows(store, doc);
    filesCreated.push(`screens/${screenName}.html`);
    screens.push(screenName);
  }

  const commitResult = await store.commit("init_project");

  // Registers the freshly scaffolded project with the daemon's
  // ProjectRegistry so it's servable — over MCP and the preview —
  // without a daemon restart. Absent for the stdio server (no registry);
  // scaffolding-only is the correct, unchanged behavior there.
  await ctx?.openProject?.(store.projectDir);

  const { name } = await store.readArtisignConfig();
  // The name is only a usable handle while it is unique among known projects (two `design`
  // folders share one); otherwise hand back the root, which always disambiguates.
  const known = (await ctx?.listProjects?.()) ?? [];
  const project = known.filter((p) => p.name === name).length > 1 ? store.projectDir : name;

  return { root: store.projectDir, project, files_created: filesCreated, screens, ...commitFields(commitResult) };
}

export async function listProjects(ctx?: ToolHandlerContext): Promise<{ projects: { name: string; root: string; open: boolean }[] }> {
  if (!ctx?.listProjects) {
    throw new ToolError("invalid_state", "list_projects is only available on the daemon (it needs the project registry)");
  }
  return { projects: await ctx.listProjects() };
}

// ---------------------------------------------------------------------------
// L2 import_html
// ---------------------------------------------------------------------------

export type ImportSource = { kind: "html"; html_aug: string; screen?: string };

export type ImportHtmlInput = {
  source: ImportSource;
  dedupe?: boolean;
};

export async function importHtml(store: Store, input: ImportHtmlInput): Promise<Record<string, unknown>> {
  const dedupe = input.dedupe ?? true;
  const html_aug = input.source.html_aug;

  const existingNames = await store.listScreens();
  const screenName =
    input.source.screen ?? deriveScreenName(`https://x/${Date.now()}`, existingNames);

  assertValidEntityName("screen", screenName);
  const registry = await loadRegistry(store);
  const { doc, errors } = parseScreen(html_aug, screenName, registry);
  if (errors.length > 0) {
    return { commit: null, imported: [], skipped_duplicate_count: 0, warnings: [], errors };
  }
  // Hash the canonical (parsed + re-serialized) form, not the raw
  // agent-submitted markup — every on-disk screen is already canonical
  // (written via serializeScreen), so a raw-vs-canonical comparison rarely
  // matches even for semantically identical content (whitespace, attribute
  // order, unresolved $refs vs. resolved ones).
  const canonical = serializeScreen(doc);

  if (dedupe) {
    const incomingHash = contentHash(canonical);
    for (const name of existingNames) {
      const existingHtml = await store.readScreen(name);
      if (contentHash(existingHtml) === incomingHash) {
        return { commit: null, imported: [], skipped_duplicate_count: 1, warnings: [] };
      }
    }
  }

  await store.writeScreen(screenName, canonical);
  await syncScreenFlows(store, doc);
  const commitResult = await store.commit(`import_html: ${screenName}`);

  const { warnings, omittedCount } = await repeatedPatternWarningsForWrite(store, registry, doc, screenName);
  return {
    ...commitFields(commitResult),
    imported: [{ screen: screenName, path: `screens/${screenName}.html` }],
    skipped_duplicate_count: 0,
    warnings,
    ...(omittedCount > 0 ? { repeated_pattern_omitted_count: omittedCount } : {}),
  };
}

// ---------------------------------------------------------------------------
// L3 promote_to_system
// ---------------------------------------------------------------------------

export type PromoteToSystemInput = {
  node: string;
  kind: "token" | "component" | "pattern";
  name: string;
  variants?: string[];
  property?: string;
};

async function promoteToken(
  store: Store,
  doc: ScreenDocument,
  node: InternalNode,
  name: string,
  property?: string,
): Promise<Record<string, unknown>> {
  const props = Object.keys(node.inlineStyles).sort();
  const ref = formatNodeRef(doc.id, node.id);
  let prop: string | undefined;
  if (property !== undefined) {
    prop = props.find((p) => p.toLowerCase() === property.trim().toLowerCase());
    if (!prop) {
      throw new ToolError(
        "not_found",
        `node "${ref}" has no inline "${property}" value to promote${props.length ? ` (inline properties: ${props.join(", ")})` : ""}`,
      );
    }
  } else if (props.length > 1) {
    throw new ToolError(
      "validation_failed",
      `node "${ref}" has several inline properties (${props.join(", ")}); pass "property" to choose the one that becomes the token`,
    );
  } else {
    prop = props[0];
  }
  if (!prop) {
    throw new ToolError("invalid_state", `node "${ref}" has no inline style value to promote`);
  }
  const value = node.inlineStyles[prop]!;

  const dot = name.replace(/^\$/, "").indexOf(".");
  if (dot === -1) throw new ToolError("validation_failed", `token name must be a dot-path, got "${name}"`);
  const bucket = name.replace(/^\$/, "").slice(0, dot);
  const member = name.replace(/^\$/, "").slice(dot + 1);
  const path = `${bucket}.${member}`;

  // The token is written *first*. Every scan below must resolve $-class
  // refs (class="$color.brand") against the registry that already includes
  // this path — resolveClassRef (model/parser.ts) treats a not-yet-existing
  // path as unresolved, and an unresolved $-class token is dropped from the
  // element's class list while parsing (only the data-component branch
  // keeps an unresolved ref around). A pre-write scan would silently delete
  // any *other* class="$<this-path>" ref sitting in a screen that also
  // happens to get re-serialized here. loadAllDocuments no longer throws, so
  // writing the token first carries none of the "write already committed,
  // then failed to process whole other files" risk that motivated the
  // earlier scan-before-write ordering — there is no delete/dangling
  // concern here at all (this path only ever adds a token, never removes
  // one), so a single post-write scan is strictly sufficient.
  const tokens = await store.readTokens();
  const collisionWarnings = await checkNewTokenMembers(store, [member]);
  tokens[bucket] ??= {};
  tokens[bucket]![member] = value;
  await store.writeTokens(tokens);

  const registry = await loadRegistry(store);
  const { docs: sources, warnings: loadWarnings } = await loadAllDocuments(store, registry);
  const warnings: Warning[] = [...loadWarnings, ...collisionWarnings];

  const rewrittenNodes: string[] = [];
  const affectedScreens = new Set<string>();
  const componentCandidates = new Set<string>();
  const patternCandidates = new Set<string>();

  for (const source of sources) {
    if (source.kind === "screen") {
      // Screens are always canonical (written via serializeScreen) — the
      // parse->serialize round trip that's unsafe for hand-curated
      // definitions is the proven-correct path here.
      let changed = false;
      for (const n of Object.values(source.doc.nodes)) {
        if (n.inlineStyles[prop] === value) {
          delete n.inlineStyles[prop];
          n.refs.tokens[prop] = path;
          rewrittenNodes.push(formatNodeRef(source.address, n.id));
          changed = true;
        }
        if (n.slotOverrides) {
          for (const subtree of Object.values(n.slotOverrides)) {
            if (promoteInlineStyleInSubtree(subtree, value, path, prop)) changed = true;
          }
        }
      }
      if (changed) {
        await store.writeScreen(source.name, serializeScreen(source.doc));
        affectedScreens.add(source.name);
      }
      continue;
    }

    // Slot-override content (a component instance's own children) lives
    // outside doc.nodes and must be scanned too, or a match sitting only
    // there is never even detected as a reason to touch the file — see docHasInlineStyleValue's doc comment
    // for why it still can't appear in rewritten_nodes.
    if (!docHasInlineStyleValue(source.doc, value, prop)) continue;
    if (source.kind === "component") componentCandidates.add(source.name);
    else patternCandidates.add(source.name);
  }

  const affectedComponents = new Set<string>();
  const affectedPatterns = new Set<string>();

  // This third definition-write path deliberately does NOT
  // run the slot-styling check. It only swaps a literal style value for an
  // equivalent token ref on an element that already carried that styling —
  // it can never turn an unstyled slot into a styled one, so it cannot
  // create the condition the warning exists for. (`update_refs` writes no
  // definition file at all.)

  for (const componentName of componentCandidates) {
    const html = await store.readComponent(componentName);
    const { html: rewritten, changed } = rewriteLiteralStyleValueInDefinition(html, value, path, prop);
    if (!changed) {
      // The model-level scan above found a candidate, but the
      // source-preserving rewrite found nothing to touch — should be
      // unreachable now that both use the same decoded-value comparison,
      // but reported rather than silently leaving the value inline if it
      // ever happens.
      warnings.push({
        kind: "unknown_ref",
        target: `design-system/components/${componentName}.html`,
        message: `expected to rewrite "${value}" to "$${path}" in design-system/components/${componentName}.html but found no matching style declaration — value left inline`,
      });
      continue;
    }
    await store.writeComponent(componentName, rewritten);
    affectedComponents.add(componentName);
    // Report is written only for files actually rewritten — node refs come from the canonical scan above,
    // which is only used for addressing here, not for deciding what changed.
    for (const source of sources) {
      if (source.kind !== "component" || source.name !== componentName) continue;
      for (const n of Object.values(source.doc.nodes)) {
        if (n.inlineStyles[prop] === value) rewrittenNodes.push(formatNodeRef(source.address, n.id));
      }
    }
  }
  for (const patternName of patternCandidates) {
    const html = await store.readPattern(patternName);
    const { html: rewritten, changed } = rewriteLiteralStyleValueInDefinition(html, value, path, prop);
    if (!changed) {
      warnings.push({
        kind: "unknown_ref",
        target: `design-system/patterns/${patternName}.html`,
        message: `expected to rewrite "${value}" to "$${path}" in design-system/patterns/${patternName}.html but found no matching style declaration — value left inline`,
      });
      continue;
    }
    await store.writePattern(patternName, rewritten);
    affectedPatterns.add(patternName);
    for (const source of sources) {
      if (source.kind !== "pattern" || source.name !== patternName) continue;
      for (const n of Object.values(source.doc.nodes)) {
        if (n.inlineStyles[prop] === value) rewrittenNodes.push(formatNodeRef(source.address, n.id));
      }
    }
  }

  const commitResult = await store.commit(`promote_to_system: token ${path}`);

  return {
    ...commitFields(commitResult),
    entity: { kind: "token", name: `$${path}`, path: "design-system/tokens.json" },
    rewritten_nodes: rewrittenNodes,
    rewritten_count: rewrittenNodes.length,
    affected_screens: [...affectedScreens],
    affected_components: [...affectedComponents],
    affected_patterns: [...affectedPatterns],
    warnings,
  };
}

async function promoteComponentOrPattern(
  store: Store,
  doc: ScreenDocument,
  node: InternalNode,
  kind: "component" | "pattern",
  name: string,
  variantNames: string[] | undefined,
): Promise<Record<string, unknown>> {
  // Captured before any mutation — used both to write the definition file
  // and (for components) to find other occurrences project-wide below.
  // Deep-cloned because nodeToSubtree returns references into the live
  // node's attributes/refs/inlineStyles objects, and convertToComponentInstance
  // mutates node.refs in place (adds .component) — without the clone,
  // originalSubtree would silently pick up that mutation too and never
  // match any other (still-unconverted) occurrence.
  const originalSubtree = structuredClone(nodeToSubtree(doc, node.id));
  // Slot placeholders are NOT tagged into this markup — a promoted node's
  // top-level children (which may well be bare text, e.g. <button>Click
  // me</button>) can't all carry a data-slot attribute, and the render
  // side (collectTemplateSlots in render.ts) already treats a template
  // root's un-slotted direct children as implicit positional slots, the
  // same way collectSlotOverrides/convertToComponentInstance already do
  // for an instance's own un-slotted children.
  const defaultHtml = serializeDetachedSubtree(originalSubtree);
  // Checked before the file is assembled: the names below are interpolated
  // into `<template data-variant="…">` unescaped, so this is the only point at
  // which a quote or a reserved character can still be refused rather than
  // written (CHR-556).
  for (const variantName of variantNames ?? []) assertValidVariantName(variantName);
  const extraVariants = (variantNames ?? [])
    .filter((v) => v !== "default")
    .map((v) => `<template data-variant="${v}">${defaultHtml}</template>`)
    .join("\n");
  const fileContent = extraVariants ? `${defaultHtml}\n${extraVariants}` : defaultHtml;

  // The same duplicate-variant validation writeDefinition performs, applied to
  // the file this path is about to write. Checked on the parsed
  // result rather than on the input list, because the list is not the whole
  // story: variant names are interpolated into the markup unescaped, so a name
  // carrying a quote can manufacture a duplicate the raw list never shows.
  const seenVariantNames = new Set<string>();
  for (const variant of parseComponentDefinition(name, fileContent).variants) {
    if (seenVariantNames.has(variant.name)) {
      throw new ToolError("validation_failed", `duplicate variant name "${variant.name}"`);
    }
    seenVariantNames.add(variant.name);
  }

  const path =
    kind === "component" ? `design-system/components/${name}.html` : `design-system/patterns/${name}.html`;

  // Promoted instances are class-form `$name`, so a bare token member of the same name would leave them unbound at birth.
  const definitionWarnings: Warning[] =
    kind === "component" && !(await store.listComponents()).includes(name)
      ? await checkNewComponentName(store, name, { breaksNewInstances: true })
      : [];

  if (kind === "component") {
    await store.writeComponent(name, fileContent);
  } else {
    await store.writePattern(name, fileContent);
  }

  const rewrittenNodes: string[] = [];
  const affectedScreens = new Set<string>();

  // Components get a live ref binding on every structurally identical
  // occurrence project-wide (Tool-Palette-Schemas: "rewrites every
  // occurrence in screens/ to a ref"). Patterns have no ref/instance
  // mechanism in the canonical model at all (Schema-Spec only defines
  // component_instance) — that's a structural limitation of the model, not
  // a scope cut, so the source node is the only thing a pattern promotion
  // ever touches; see the tool's description in registry.ts.
  if (kind === "component") {
    convertToComponentInstance(doc, node, name);
    rewrittenNodes.push(formatNodeRef(doc.id, node.id));
    affectedScreens.add(doc.id);

    const registry = await loadRegistry(store);

    // Promotion reaches the same on-disk state write_html does, through a
    // different door — so it runs the same definition-level check.
    // Every variant written above is a copy of defaultHtml, so one parse
    // answers for all of them. Patterns are exempt for the reason
    // writeDefinition names: a pattern is never expanded into an instance,
    // so its slot styling survives.
    const { doc: variantDoc } = parseScreen(defaultHtml, name, registry);
    // Duplicates are rejected above, so no slot is reported twice
    // under one target.
    for (const variantName of ["default", ...(variantNames ?? []).filter((v) => v !== "default")]) {
      definitionWarnings.push(...slotStylingWarnings(variantDoc, `${name}#${variantName}`));
    }

    const screenNames = await store.listScreens();
    const touchedDocs = new Map<string, ScreenDocument>([[doc.id, doc]]);

    for (const screenName of screenNames) {
      let screenDoc = touchedDocs.get(screenName);
      if (!screenDoc) {
        const html = await store.readScreen(screenName);
        screenDoc = parseScreen(html, screenName, registry).doc;
      }

      // Snapshot matches before mutating — converting one match deletes its
      // descendant node entries, which could otherwise remove another
      // match's entry out from under this loop if one happened to be
      // nested inside another.
      const matches = Object.values(screenDoc.nodes).filter(
        (n) => n.kind !== "component_instance" && subtreesStructurallyEqual(nodeToSubtree(screenDoc!, n.id), originalSubtree),
      );

      let changed = false;
      for (const match of matches) {
        if (!screenDoc.nodes[match.id]) continue; // already removed by an earlier match's conversion this pass
        convertToComponentInstance(screenDoc, match, name);
        rewrittenNodes.push(formatNodeRef(screenName, match.id));
        affectedScreens.add(screenName);
        changed = true;
      }
      if (changed) touchedDocs.set(screenName, screenDoc);
    }

    for (const [screenName, touchedDoc] of touchedDocs) {
      await store.writeScreen(screenName, serializeScreen(touchedDoc));
      await syncScreenFlows(store, touchedDoc);
      const converted = new Set(rewrittenNodes.filter((r) => r.startsWith(`${screenName}.`)).map((r) => r.slice(screenName.length + 1)));
      definitionWarnings.push(...fillFlowWarnings(touchedDoc, converted));
    }
  }

  const commitResult = await store.commit(`promote_to_system: ${kind} ${name}`);

  return {
    ...commitFields(commitResult),
    entity: { kind, name, path },
    rewritten_nodes: rewrittenNodes,
    rewritten_count: rewrittenNodes.length,
    affected_screens: [...affectedScreens],
    warnings: definitionWarnings,
  };
}

export async function promoteToSystem(store: Store, input: PromoteToSystemInput): Promise<Record<string, unknown>> {
  const { screen, nodeId } = requireScreenNodeRef(parseNodeRef(input.node), "promote_to_system");
  const { doc } = await loadScreen(store, screen);
  const node = doc.nodes[nodeId];
  if (!node) throw new ToolError("not_found", `node "${input.node}" was not found`);

  if (input.kind === "token") {
    return promoteToken(store, doc, node, input.name, input.property);
  }
  assertValidEntityName(input.kind, input.name);
  return promoteComponentOrPattern(store, doc, node, input.kind, input.name, input.variants);
}

// ---------------------------------------------------------------------------
// L4 delete_entity
// ---------------------------------------------------------------------------

export type DeleteEntityInput = { kind: "screen" | "component" | "pattern" | "mockup" | UseCaseEntityKind; name: string; variant?: string; cascade?: boolean; force?: boolean };

/** Drops a deleted component's/pattern's `set_meta` usage text so a later same-name entity doesn't inherit it. Writes nothing when there is none. */
async function dropUsageMeta(store: Store, kind: "component" | "pattern", name: string): Promise<void> {
  const meta = await store.readDesignSystemMeta();
  const usage = kind === "component" ? meta.component_usage : meta.pattern_usage;
  if (!Object.hasOwn(usage, name)) return;
  delete usage[name];
  await store.writeDesignSystemMeta(meta);
}

async function deleteComponent(store: Store, name: string): Promise<Record<string, unknown>> {
  const path = `design-system/components/${name}.html`;
  if (!(await store.listComponents()).includes(name)) {
    throw new ToolError("not_found", `component "${name}" was not found`);
  }

  const registry = await loadRegistry(store);
  // Screens, other components, and patterns can all hold a component_ref —
  // the component being deleted itself is excluded up front (not parsed at
  // all) so its own file, even if broken, is never a reason the deletion
  // can't proceed.
  const { docs: sources, warnings } = await loadAllDocuments(store, registry, { excludeComponents: [name] });
  // find_nodes/set_tokens/promote_to_system can afford to skip a broken
  // source with a warning — a destructive delete can't. "I can't rule out a
  // reference living in this file" is not a reason to proceed: fail closed, naming the unreadable file(s).
  const loadFailures = warnings.filter((w) => w.kind === "load_failed");
  if (loadFailures.length > 0) {
    throw new ToolError(
      "conflict",
      `cannot safely delete component "${name}" — reference check is incomplete because the following source(s) failed to load: ${loadFailures.map((w) => w.target).join(", ")}`,
    );
  }

  const referencingNodes: string[] = [];
  for (const source of sources) {
    for (const node of Object.values(source.doc.nodes)) {
      if (node.refs.component === name) referencingNodes.push(formatNodeRef(source.address, node.id));
    }
  }
  if (referencingNodes.length > 0) {
    throw new ToolError(
      "conflict",
      `component "${name}" is still referenced by: ${referencingNodes.join(", ")} — clear these refs first (update_refs with component_ref: null)`,
    );
  }

  // Meta first: if its write throws, the file is still there and a retry works.
  await dropUsageMeta(store, "component", name);
  await store.deleteComponent(name);
  const commitResult = await store.commit(`delete_entity: component:${name}`);
  return { kind: "component", name, path, ...commitFields(commitResult), warnings: [] };
}

async function deletePattern(store: Store, name: string): Promise<Record<string, unknown>> {
  const path = `design-system/patterns/${name}.html`;
  if (!(await store.listPatterns()).includes(name)) {
    throw new ToolError("not_found", `pattern "${name}" was not found`);
  }
  // No reference check needed: NodeRefs (src/model/types.ts) has no
  // `pattern` field, so nothing in the canonical model can ever hold a
  // pattern ref — a pattern's inclusion into a screen or another pattern is
  // opaque, unmarked HTML, not a tracked reference.
  // Meta first: if its write throws, the file is still there and a retry works.
  await dropUsageMeta(store, "pattern", name);
  await store.deletePattern(name);
  const commitResult = await store.commit(`delete_entity: pattern:${name}`);
  return { kind: "pattern", name, path, ...commitFields(commitResult), warnings: [] };
}

/** `name` plus every screen below it at any depth, root first. `seen` keeps a hand-edited cycle in a sidecar from looping. */
function variantSubtree(name: string, links: Map<string, { of: string }>): string[] {
  const seen = new Set([name]);
  const order = [name];
  for (let i = 0; i < order.length; i++) {
    for (const [child, link] of links) {
      if (link.of === order[i] && !seen.has(child)) {
        seen.add(child);
        order.push(child);
      }
    }
  }
  return order;
}

async function deleteScreenEntity(store: Store, name: string, cascade: boolean, ctx?: ToolHandlerContext): Promise<Record<string, unknown>> {
  const path = `screens/${name}.html`;
  if (!(await store.listScreens()).includes(name)) {
    throw new ToolError("not_found", `screen "${name}" was not found`);
  }

  const subtree = variantSubtree(name, await readVariantLinks(store));
  const descendants = subtree.slice(1);
  if (descendants.length > 0 && !cascade) {
    const examples = descendants.slice(0, 5).join(", ");
    const more = descendants.length > 5 ? `, +${descendants.length - 5} more` : "";
    throw new ToolError(
      "has_variants",
      `screen "${name}" has ${descendants.length} variant screen(s) in its subtree (${examples}${more}) — delete them first or pass cascade: true to delete the whole subtree`,
    );
  }

  const inSubtree = (r: FlowRecord) => subtree.some((s) => belongsToScreen(r, s));
  const targetsSubtree = (r: { to: string }) => subtree.some((s) => r.to === s || r.to.startsWith(`${s}.`));

  const mappingGuard = await guardMappings(store, subtree);
  const deleted: string[] = [];
  let outgoing: FlowRecord[] = [];
  let incoming: FlowRecord[] = [];
  let failure: unknown;
  // One queued section for files and flows.json: a parallel write of one of
  // these screens syncs afterwards and sees what is on disk then.
  await withFlowsLock(store, async () => {
    // Read and evaluate before deleting: a flows.json that is unreadable or no
    // list of flows must fail the call while the screens still exist.
    const allFlows = await store.readFlows();
    outgoing = allFlows.filter(inSubtree);
    incoming = allFlows.filter((r) => !inSubtree(r) && targetsSubtree(r));
    const remaining = allFlows.filter((r) => !inSubtree(r));
    // Screens first, flows.json last: if a delete fails midway, flows.json
    // still lists the flows of the screens that survived, and what was
    // actually deleted is still pruned and committed before the error goes on.
    try {
      for (const screen of subtree) {
        await store.deleteScreen(screen);
        deleted.push(screen);
      }
    } catch (err) {
      failure = err;
    }
    if (deleted.length === 0) return;
    try {
      await store.writeFlows(
        deleted.length === subtree.length ? remaining : allFlows.filter((r) => !deleted.some((s) => belongsToScreen(r, s))),
      );
    } catch (err) {
      failure ??= err;
    }
  });
  let commitResult: Awaited<ReturnType<Store["commit"]>> | undefined;
  if (deleted.length > 0) {
    try {
      commitResult = await store.commit(
        descendants.length > 0 ? `delete_entity: screen:${name} (+${descendants.length} variants)` : `delete_entity: screen:${name}`,
      );
    } catch (err) {
      failure ??= err;
    }
    // CHR-624: a deleted screen leaves no stale pin on the Board — a no-op
    // when ctx/viewState is absent (stdio has no board state to prune).
    for (const screen of deleted) ctx?.viewState?.pruneScreen(screen);
  }
  if (failure !== undefined) throw failure;

  const warnings: Warning[] = incoming.map((r) => ({
    kind: "dangling_flow",
    target: r.from,
    message: `flow from "${r.from}" still targets deleted screen "${r.to.split(".")[0]}"`,
  }));
  warnings.push(...(await danglingBackdropWarnings(store, deleted)));
  const mappings = await mappingGuard?.broken();
  warnings.push(...(mappings?.warnings ?? []));

  return {
    kind: "screen",
    name,
    path,
    ...commitFields(commitResult!),
    warnings,
    removed_flow_count: outgoing.length,
    ...(mappings && mappings.omitted > 0 ? { mapping_stale_omitted_count: mappings.omitted } : {}),
    ...(descendants.length > 0 ? { deleted_screens: subtree } : {}),
  };
}

export async function deleteEntity(store: Store, input: DeleteEntityInput, ctx?: ToolHandlerContext): Promise<Record<string, unknown>> {
  if (input.variant !== undefined && input.kind !== "mockup") {
    throw new ToolError("validation_failed", "variant only applies to kind \"mockup\"");
  }
  if (input.cascade === true && input.kind !== "screen") {
    throw new ToolError("validation_failed", "cascade only applies to kind \"screen\"");
  }
  if (input.force === true && !acceptsForce(input.kind)) {
    throw new ToolError("validation_failed", "force only applies to kinds persona, dimension, data_object, entity, constellation, relationship_type, use_case, stage");
  }
  if (isUseCaseEntityKind(input.kind)) {
    return deleteUseCaseEntity(store, input.kind, input.name, input.force === true, ctx);
  }
  if (input.kind === "component") return deleteComponent(store, input.name);
  if (input.kind === "pattern") return deletePattern(store, input.name);
  if (input.kind === "mockup") return deleteMockupEntity(store, input.name, input.variant);
  return deleteScreenEntity(store, input.name, input.cascade === true, ctx);
}
