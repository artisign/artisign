import type { TokensDocument } from "../store/index.js";
import { flowFromAttributes } from "./fill-flows.js";
import { parseScreen } from "./parser.js";
import { isMixedTokenValue } from "./token-ref.js";
import { VOID_ELEMENTS, escapeAttr, escapeTextIn } from "./html-syntax.js";
import type { DesignSystemRegistry } from "./registry.js";
import type { ComponentDefinitionSummary } from "./component.js";
import type { Flow, ModifierFn, NodeSubtree, ScreenDocument, TokenRef, TokenRefAtom } from "./types.js";

/**
 * The `html` render adapter (Tool-Palette-Schemas `output_format: "html"`):
 * resolves augmented HTML into plain, render-ready HTML. No $-refs survive —
 * token refs become concrete CSS values, component instances are expanded
 * into their active variant's markup with slot overrides applied. Per PRD,
 * "the preview renders exactly the source HTML/CSS" — this is a textual
 * substitution step, not a second render engine; the browser still does all
 * actual rendering (including evaluating CSS Color 4 functions like
 * `color-mix()` used below for modifier functions).
 *
 * Node ids and `data-flow-target`/`data-flow-trigger` are preserved in the
 * output — the preview needs stable ids for flow-mode click-through and
 * (later) comment anchoring.
 */
export type RenderContext = {
  tokens: TokensDocument;
  registry: DesignSystemRegistry;
  componentDefs: Map<string, ComponentDefinitionSummary>;
  /** Set by callers that know — `false` flags `.icon` usage with the unresolved-icon-font diagnostic. `undefined`/omitted renders no diagnostic, matching every existing call site that doesn't set it. */
  iconFontAvailable?: boolean;
  /** Renders without `id` and `data-flow-*` — the inert backdrop layer (ADR-008) must not duplicate the overlay's ids or carry its own click routes. */
  anonymous?: boolean;
};

/** What `renderScreen` needs to compose a backdrop under the root; the layer HTML is rendered by the caller (this module has no store). */
export type BackdropRender = {
  /** The target's rendered root (itself anonymous). Absent: no layer, nothing to show. */
  layerHtml?: string;
  /** Marks the root `data-unresolved-backdrop` (missing target, or a cycle on disk). */
  unresolved?: boolean;
};

const BACKDROP_LAYER_STYLE = "position:absolute; inset:0; overflow:hidden; pointer-events:none; z-index:-1";

type AttrSource = {
  attributes: Record<string, string>;
  refs: { tokens: Record<string, TokenRef>; variant?: string };
  inlineStyles: Record<string, string>;
  kind: string;
};

function resolveTokenPath(path: string, tokens: TokensDocument, unresolved?: string[]): string {
  const dot = path.indexOf(".");
  if (dot === -1) {
    unresolved?.push(path);
    return `/* unresolved: $${path} */`;
  }
  const value = tokens[path.slice(0, dot)]?.[path.slice(dot + 1)];
  if (value === undefined || typeof value === "object") {
    unresolved?.push(path);
    return `/* unresolved: $${path} */`;
  }
  return String(value);
}

/** A missing/non-numeric fraction never reaches the CSS output as `NaN%` — `alpha($ref)` with no fraction degrades to `fallback` (opaque, i.e. a no-op) instead. */
function toPercent(value: string | undefined, fallback: number): number {
  const n = value === undefined ? NaN : Number(value);
  return Number.isFinite(n) ? n * 100 : fallback;
}

/**
 * alpha()/oklab()/mix() are re-expressed as standards-track CSS Color 4
 * functions (`color-mix()`, relative-color `oklab()`) rather than computed
 * here — the browser does the actual color math from a textual value,
 * keeping this step a substitution, not a color engine of our own.
 */
function resolveModifier(fn: ModifierFn, args: string[]): string {
  switch (fn) {
    case "alpha": {
      const [color, fraction] = args;
      return `color-mix(in srgb, ${color} ${toPercent(fraction, 100)}%, transparent)`;
    }
    case "oklab": {
      // Schema-Spec defines oklab(ref) as color-space conversion only — no
      // channel overrides — so the relative-color *identity* (component
      // values unchanged) is the deliberately correct reading, not a stub.
      const [color] = args;
      return `oklab(from ${color} l a b)`;
    }
    case "mix": {
      const [colorA, colorB, weight] = args;
      if (weight === undefined) return `color-mix(in srgb, ${colorA}, ${colorB})`;
      const pct = toPercent(weight, 50);
      return `color-mix(in srgb, ${colorA} ${pct}%, ${colorB} ${100 - pct}%)`;
    }
  }
}

function resolveTokenRefAtom(atom: TokenRefAtom, tokens: TokensDocument, unresolved?: string[]): string {
  if (typeof atom === "string") return resolveTokenPath(atom, tokens, unresolved);
  const args = atom.args.map((arg) => (typeof arg === "number" ? String(arg) : resolveTokenPath(arg, tokens, unresolved)));
  return resolveModifier(atom.fn, args);
}

/** `parts` alternates literal/atom/literal/... (see MixedTokenValue) — literal chunks pass through verbatim, atoms resolve individually so one unresolved ref never blocks its neighbors. */
export function resolveTokenRef(ref: TokenRef, tokens: TokensDocument, unresolved?: string[]): string {
  if (isMixedTokenValue(ref)) {
    return ref.parts
      .map((part, i) => (i % 2 === 0 ? (part as string) : resolveTokenRefAtom(part as TokenRefAtom, tokens, unresolved)))
      .join("");
  }
  return resolveTokenRefAtom(ref, tokens, unresolved);
}

function styleAttrValue(source: AttrSource, tokens: TokensDocument, unresolved: string[]): string | undefined {
  const isSvgDomain = source.kind === "svg" || source.kind === "svg_path";
  const decls: string[] = [];
  for (const [prop, ref] of Object.entries(source.refs.tokens)) {
    if (prop === "class") continue;
    if (isSvgDomain && (prop === "fill" || prop === "stroke")) continue;
    decls.push(`${prop}: ${resolveTokenRef(ref, tokens, unresolved)}`);
  }
  for (const [prop, value] of Object.entries(source.inlineStyles)) decls.push(`${prop}: ${value}`);
  return decls.length > 0 ? decls.join("; ") : undefined;
}

function classAttrValue(source: AttrSource): string | undefined {
  const parts: string[] = [];
  const classRef = source.refs.tokens.class;
  if (typeof classRef === "string") parts.push(classRef);
  const plain = source.attributes.class;
  if (plain) parts.push(...plain.split(/\s+/).filter(Boolean));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** Whether `cls` (the node's fully-resolved `class` attribute value) carries the `.icon` ligature class render-document.ts styles. */
function hasIconClass(cls: string | undefined): boolean {
  return cls !== undefined && cls.split(/\s+/).includes("icon");
}

/**
 * Attribute list for one node, excluding `id` (callers own id assignment —
 * a live node's own vs. a namespaced template-instance id). A token ref
 * that fails to resolve gets `data-unresolved-token="<path>[,<path>...]"`
 * on top of the `/* unresolved: $path *\/` CSS comment — the
 * comment alone isn't queryable, so the preview/baseline CSS (render-document.ts)
 * can't target the affected element without this attribute. `.icon` usage
 * gets the analogous `data-unresolved-icon-font` when the caller
 * knows the icon font itself never resolved — otherwise a missing font
 * silently degrades to literal ligature text (e.g. "search") with no
 * visual signal at all.
 */
function buildAttrs(source: AttrSource, ctx: RenderContext, flow: Flow | undefined): [string, string][] {
  const { tokens, iconFontAvailable } = ctx;
  const isSvgDomain = source.kind === "svg" || source.kind === "svg_path";
  const attrs: [string, string][] = [];
  const unresolved: string[] = [];

  const cls = classAttrValue(source);
  if (cls) attrs.push(["class", cls]);

  const style = styleAttrValue(source, tokens, unresolved);
  if (style) attrs.push(["style", style]);

  if (source.refs.variant) attrs.push(["data-variant", source.refs.variant]);

  if (flow && !ctx.anonymous) {
    attrs.push(["data-flow-target", flow.targetId]);
    if (flow.triggerEvent !== "tap") attrs.push(["data-flow-trigger", flow.triggerEvent]);
  }

  if (isSvgDomain) {
    if (source.refs.tokens.fill) attrs.push(["fill", resolveTokenRef(source.refs.tokens.fill, tokens, unresolved)]);
    if (source.refs.tokens.stroke) attrs.push(["stroke", resolveTokenRef(source.refs.tokens.stroke, tokens, unresolved)]);
  }

  // A `$name` left in the plain classes is a class ref the parser could not bind (ambiguous between a component and a token).
  // A component instance keeps a `$` token there on purpose (data-component wins over class="$x") — that is not unresolved.
  if (source.kind !== "component_instance") {
    for (const part of source.attributes.class?.split(/\s+/) ?? []) {
      if (part.startsWith("$")) unresolved.push(part.slice(1));
    }
  }
  if (unresolved.length > 0) attrs.push(["data-unresolved-token", unresolved.join(",")]);
  if (iconFontAvailable === false && hasIconClass(cls)) attrs.push(["data-unresolved-icon-font", "Material Symbols Rounded"]);

  for (const [key, value] of Object.entries(source.attributes)) {
    if (key === "class" || key === "data-slot") continue;
    if (ctx.anonymous && key.startsWith("data-flow-")) continue;
    attrs.push([key, value]);
  }

  return attrs;
}

/** `id` as an attribute pair, or nothing in an anonymous render. */
function idAttr(ctx: RenderContext, id: string | undefined): [string, string][] {
  return id === undefined || ctx.anonymous ? [] : [["id", id]];
}

function idAttrStr(ctx: RenderContext, id: string): string {
  return ctx.anonymous ? "" : ` id="${escapeAttr(id)}"`;
}

function attrsToString(attrs: [string, string][]): string {
  return attrs.map(([key, value]) => `${key}="${escapeAttr(value)}"`).join(" ");
}

/**
 * Where a piece of authored markup comes from — the screen itself, or the
 * template of a component currently being expanded. Two things follow from
 * it, and both matter for slot fills, which are rendered where they are
 * *substituted* rather than where they were *written*:
 *
 * - `path`: the component names being expanded at the authoring point. It is
 *   the cycle guard for an instance found in that markup. A screen's own
 *   `<div class="$card">` filling another `$card`'s slot is finite nesting,
 *   not recursion, so screen-authored content starts from an empty path;
 *   only content written inside a component's template can loop back into
 *   that component, and there the path already holds it.
 * - `idPrefix`: the namespace authored ids live in. Screen ids are the
 *   screen's own; ids inside a template are namespaced under the expansion
 *   root, exactly like the template's other nodes.
 */
type Origin = { path: ReadonlySet<string>; idPrefix?: string };
const SCREEN_ORIGIN: Origin = { path: new Set() };

/** Allocates ids for slot-fill instances that carry none of their own, namespaced under the expansion they fill. */
type FillIds = { base: string; count: number };

/** What `renderComponentInstance` reads off an instance — the same fields on a live node and on a slot-fill subtree. */
type InstanceSource = Pick<NodeSubtree, "kind" | "attributes" | "refs" | "inlineStyles" | "slotOverrides">;

/**
 * The id a slot-fill subtree's own tag carries — its authored id, namespaced
 * under `origin.idPrefix` when the fill was authored inside a template
 * expansion rather than on a screen. Shared with `resolveSlotFillEntries`
 * (the read side, CHR-584) so the two never assign a fill a different id.
 */
function fillAuthoredId(sub: NodeSubtree, origin: Origin): string | undefined {
  return sub.id === undefined ? undefined : origin.idPrefix === undefined ? sub.id : `${origin.idPrefix}--${sub.id}`;
}

/**
 * The id a `component_instance` slot fill gets: its authored id, or an
 * allocated `<base>--fill<n>` under this expansion's counter. A counter slot
 * is consumed even when the instance carries its own id — this and
 * `resolveSlotFillEntries` (read side, CHR-584) must agree on that quirk too,
 * or the numbering the two report drifts apart.
 */
function fillInstanceId(sub: NodeSubtree, origin: Origin, fillIds: FillIds): string {
  fillIds.count += 1;
  return fillAuthoredId(sub, origin) ?? `${fillIds.base}--fill${fillIds.count}`;
}

/**
 * Renders slot-fill content. A `component_instance` in it expands exactly like
 * one anywhere else (CHR-581) — before this branch existed, such an instance
 * fell through to the plain-element path below and its `$ref` leaked into
 * the output as a literal class. The fill's authored ids are emitted too,
 * namespaced by where the fill was written (`origin`).
 */
function renderSubtree(sub: NodeSubtree, ctx: RenderContext, origin: Origin, fillIds: FillIds, parent?: NodeSubtree): string {
  if (sub.kind === "text") return escapeTextIn(parent, sub.text ?? "");

  if (sub.kind === "component_instance") {
    // A fill instance navigates through its expanded root, so its raw data-flow-* (dropped by the attribute merge) is applied as a flow.
    const id = fillInstanceId(sub, origin, fillIds);
    return renderComponentInstance(sub, ctx, flowFromAttributes(id, sub.attributes).flow, origin, id);
  }

  const authoredId = fillAuthoredId(sub, origin);
  const tag = sub.tag ?? "div";
  const attrs: [string, string][] = [...idAttr(ctx, authoredId), ...buildAttrs(sub, ctx, undefined)];
  const attrStr = attrsToString(attrs);
  if (VOID_ELEMENTS.has(tag)) return `<${tag}${attrStr ? ` ${attrStr}` : ""}>`;
  const inner = sub.children.map((child) => renderSubtree(child, ctx, origin, fillIds, sub)).join("");
  return `<${tag}${attrStr ? ` ${attrStr}` : ""}>${inner}</${tag}>`;
}

function renderNode(
  nodeId: string,
  doc: ScreenDocument,
  ctx: RenderContext,
  flowsByTrigger: Map<string, Flow>,
  backdrop?: BackdropRender,
): string {
  const node = doc.nodes[nodeId];
  if (!node) return "";
  if (node.kind === "text") return escapeTextIn(doc.nodes[node.parentId ?? ""], node.text ?? "");
  if (node.kind === "component_instance") {
    return renderComponentInstance(node, ctx, flowsByTrigger.get(node.id), SCREEN_ORIGIN, node.id, backdrop);
  }

  const tag = node.tag ?? "div";
  const attrs: [string, string][] = [...idAttr(ctx, node.id), ...buildAttrs(node, ctx, flowsByTrigger.get(node.id))];
  if (backdrop) applyBackdropAttrs(attrs, backdrop);
  const attrStr = attrsToString(attrs);
  if (VOID_ELEMENTS.has(tag)) return `<${tag}${attrStr ? ` ${attrStr}` : ""}>`;
  const inner = backdropLayer(backdrop) + node.childIds.map((childId) => renderNode(childId, doc, ctx, flowsByTrigger)).join("");
  return `<${tag}${attrStr ? ` ${attrStr}` : ""}>${inner}</${tag}>`;
}

function backdropLayer(backdrop: BackdropRender | undefined): string {
  return backdrop?.layerHtml === undefined ? "" : `<div data-backdrop-layer inert style="${BACKDROP_LAYER_STYLE}">${backdrop.layerHtml}</div>`;
}

/**
 * The overlay root's attributes for a backdrop: `isolation: isolate` so the
 * layer's `z-index: -1` stays inside the root, `position: relative` unless the
 * root declares a position (the layer is absolutely positioned against it),
 * and the unresolved marker. The root's own background paints beneath the
 * layer — a scrim has to be a child.
 */
function applyBackdropAttrs(attrs: [string, string][], backdrop: BackdropRender): void {
  if (backdrop.unresolved) attrs.push(["data-unresolved-backdrop", ""]);
  if (backdrop.layerHtml === undefined) return;
  // Read off the rendered style, so tokens and an expanded component root count too; `static` is no position at all.
  const position = /(?:^|;)\s*position\s*:\s*([^;]+)/i.exec(attrs.find(([key]) => key === "style")?.[1] ?? "")?.[1]?.trim().toLowerCase();
  const declaresPosition = position !== undefined && position !== "static";
  const extra = `isolation: isolate${declaresPosition ? "" : "; position: relative"}`;
  const style = attrs.find(([key]) => key === "style");
  if (style) style[1] = `${style[1]}; ${extra}`;
  else attrs.push(["style", extra]);
}

/**
 * Whether this element carries a look of its own — styling, or a whole
 * component instance. On a template's slot element all of it is dropped the
 * moment an instance fills that slot: substitution replaces the element
 * wholesale (see `renderTemplateNode`), so the definition's own look never
 * reaches the render. `write_html` warns about it rather than the renderer
 * changing behaviour.
 *
 * The slot's *tag* is discarded by the same replacement (`<h3 data-slot>`
 * filled by a `<span>` renders as a `<span>`) and is deliberately not
 * covered: which tag an instance supplies is unknowable at definition time,
 * so every semantic slot tag would warn. The guide states that one instead.
 */
function carriesOwnLook(source: AttrSource & { refs: { component?: string } }): boolean {
  // A `class="$card"` slot parses as a component_instance, so the ref lands
  // in refs.component rather than in class/tokens — and losing a nested
  // component definition is the costliest discard of the lot.
  if (source.refs.component !== undefined) return true;
  if (classAttrValue(source) !== undefined) return true;
  if (Object.keys(source.inlineStyles).length > 0) return true;
  return Object.keys(source.refs.tokens).some((prop) => prop !== "class");
}

/** A template element carrying `data-slot`, found by a pre-order walk of the template tree, in document order. */
function collectExplicitTemplateSlots(nodeId: string, templateDoc: ScreenDocument, out: { nodeId: string; name: string }[]): void {
  const node = templateDoc.nodes[nodeId];
  if (!node || node.kind === "text") return;
  const name = node.attributes["data-slot"];
  if (name !== undefined) out.push({ nodeId, name });
  for (const childId of node.childIds) collectExplicitTemplateSlots(childId, templateDoc, out);
}

/**
 * Named slots carrying a look of their own, in document order — the input to
 * `write_html`'s slot-styling warning. Explicit `data-slot` elements only.
 *
 * Implicit positional slots (the root's own children) lose their styling in
 * exactly the same way, but they are excluded on purpose: the established
 * fix for a styled slot is to wrap it, and those wrappers usually sit
 * directly under the root. Warning there would flag the remedy itself on
 * nearly every component. The trade-off is real and named in the guide —
 * a root-level wrapper is only safe while instances name their slots.
 */
export function slotsWithDiscardedStyling(templateDoc: ScreenDocument): { nodeId: string; name: string }[] {
  const slots: { nodeId: string; name: string }[] = [];
  collectExplicitTemplateSlots(templateDoc.rootNodeId, templateDoc, slots);
  return slots.filter((slot) => {
    const node = templateDoc.nodes[slot.nodeId];
    return node !== undefined && carriesOwnLook(node);
  });
}

/**
 * Every substitutable placeholder in a component template: nodes carrying
 * an explicit `data-slot` (found at any depth — hand-authored components
 * can nest a named slot anywhere), plus the template ROOT's own direct
 * children that don't carry one, treated as implicit positional slots
 * "slot-0", "slot-1", … in document order — the same fallback
 * `collectSlotOverrides` (parser.ts) and `convertToComponentInstance`
 * (node-convert.ts) already apply on the *instance* side when a screen's
 * children carry no explicit `data-slot`. Without this, a promoted node's
 * own default content — which can never carry a literal `data-slot` on a
 * bare text child, since text nodes have no attributes — would have zero
 * substitutable slots, and every instance would render the template's own
 * original content verbatim regardless of what it actually authored.
 */
export function collectTemplateSlots(templateDoc: ScreenDocument): { nodeId: string; name: string }[] {
  const explicit: { nodeId: string; name: string }[] = [];
  collectExplicitTemplateSlots(templateDoc.rootNodeId, templateDoc, explicit);
  const explicitIds = new Set(explicit.map((s) => s.nodeId));

  const positional: { nodeId: string; name: string }[] = [];
  const root = templateDoc.nodes[templateDoc.rootNodeId];
  if (root) {
    root.childIds.forEach((childId, i) => {
      if (!explicitIds.has(childId)) positional.push({ nodeId: childId, name: `slot-${i}` });
    });
  }

  return [...explicit, ...positional];
}

/**
 * Matches an instance's `slotOverrides` onto the template's `data-slot`
 * placeholders. `slotOverrides` keys are positional ("slot-0", "slot-1", …)
 * whenever the screen's own markup didn't name its slots explicitly — which
 * is the normal case (Schema-Spec's parser only assigns a name when the
 * screen author wrote `data-slot="..."` themselves). Matching by literal
 * key equality alone would silently drop the screen's real content and
 * fall back to the template's placeholder defaults every time. Instead:
 * exact name matches win first, then whatever's left on both sides is
 * zipped together in document order.
 */
function resolveSlotSubstitutions(templateDoc: ScreenDocument, instance: Pick<NodeSubtree, "slotOverrides">): Map<string, NodeSubtree> {
  const templateSlots = collectTemplateSlots(templateDoc);
  const overrideEntries = Object.entries(instance.slotOverrides ?? {});

  const substitutions = new Map<string, NodeSubtree>();
  const usedSlotIds = new Set<string>();
  const usedOverrideKeys = new Set<string>();

  for (const slot of templateSlots) {
    const match = overrideEntries.find(([key]) => key === slot.name && !usedOverrideKeys.has(key));
    if (match) {
      substitutions.set(slot.nodeId, match[1]);
      usedSlotIds.add(slot.nodeId);
      usedOverrideKeys.add(match[0]);
    }
  }

  const remainingSlots = templateSlots.filter((s) => !usedSlotIds.has(s.nodeId));
  const remainingOverrides = overrideEntries.filter(([key]) => !usedOverrideKeys.has(key));
  for (let i = 0; i < Math.min(remainingSlots.length, remainingOverrides.length); i++) {
    substitutions.set(remainingSlots[i]!.nodeId, remainingOverrides[i]![1]);
  }

  return substitutions;
}

/**
 * Expands a `component_instance` node into its active variant's markup.
 * Descendant template elements get namespaced ids (`<rootId>--<templateNodeId>`)
 * so multiple instances of the same component on one screen never collide;
 * the expanded root itself gets `rootId` (comments/flows anchor there).
 *
 * `rootId` is the id the caller has already namespaced for this expansion —
 * the instance's own id at the top level, or `<outerRootId>--<node.id>` when
 * this instance is itself nested inside another component's template
 * (`renderTemplateNode` below). It is *not* always `instance.id`: for a
 * nested instance, `instance.id` is only the template-local id from the
 * component's own source file, which collides across sibling expansions of
 * the same component if used directly.
 *
 * `origin.path` is the set of component names being expanded where this
 * instance was authored — a component (directly or transitively)
 * instantiating itself would otherwise recurse until the stack overflows.
 * On re-entry, a marker element is rendered instead of recursing further.
 * See `Origin` for why a slot fill carries its author's path, not the
 * template's.
 */
/** Attribute values that accumulate across a merge instead of one replacing the other, and the separator each accumulates with. */
const MERGED_ATTRS = new Map([
  ["style", "; "],
  ["class", " "],
  ["data-unresolved-token", ","],
]);

/**
 * Merges the attributes authored on an instance element onto the component's
 * expanded root. Without this they are dropped: `renderTemplateNode` renders
 * the definition's own look and nothing the screen wrote around it — so
 * `<a class="$footer-link" href="/imprint">` renders as a link to nowhere.
 *
 * Precedence: the instance wins over the definition, being the more specific
 * of the two. `style`, `class` and `data-unresolved-token` accumulate rather
 * than replace, because the definition's look is the base an instance adjusts
 * rather than discards; the instance's style declarations come last, which is
 * what makes them win in the inline cascade.
 *
 * `data-variant` and the flow attributes are deliberately not merged, and the
 * caller passes no flow when building the instance's attributes: the variant
 * the instance names is already resolved into *which* template got expanded,
 * and the flow is already applied to the root by `renderTemplateNode`. Taking
 * either again would emit the attribute twice.
 *
 * The instance's *tag* is still discarded — the definition's root tag wins, as
 * it always has. Which tag a component renders as is the definition's call,
 * not the screen's.
 */
function mergeInstanceAttrs(templateAttrs: [string, string][], instanceAttrs: [string, string][]): [string, string][] {
  const merged: [string, string][] = templateAttrs.map(([key, value]): [string, string] => [key, value]);
  const indexOf = new Map<string, number>(merged.map(([key], i): [string, number] => [key, i]));

  for (const [key, value] of instanceAttrs) {
    if (key === "data-variant" || key === "data-flow-target" || key === "data-flow-trigger") continue;

    const existing = indexOf.get(key);
    if (existing === undefined) {
      indexOf.set(key, merged.length);
      merged.push([key, value]);
      continue;
    }

    const entry = merged[existing];
    if (entry === undefined) continue;

    const separator = MERGED_ATTRS.get(key);
    if (separator === undefined) {
      entry[1] = value;
      continue;
    }

    const parts = [...entry[1].split(separator), ...value.split(separator)].map((part) => part.trim()).filter(Boolean);
    entry[1] = [...new Set(parts)].join(separator);
  }

  return merged;
}

function renderComponentInstance(
  instance: InstanceSource,
  ctx: RenderContext,
  flow: Flow | undefined,
  origin: Origin,
  rootId: string,
  backdrop?: BackdropRender,
): string {
  const componentName = instance.refs.component ?? "";

  if (origin.path.has(componentName)) {
    return `<div${idAttrStr(ctx, rootId)} data-recursive-component="${escapeAttr(componentName)}"></div>`;
  }

  const def = ctx.componentDefs.get(componentName);
  if (!def) {
    return `<div${idAttrStr(ctx, rootId)} data-unresolved-component="${escapeAttr(componentName)}"></div>`;
  }

  const variantName = instance.refs.variant ?? def.defaultVariant;
  const variant = def.variants.find((v) => v.name === variantName) ?? def.variants[0];
  if (!variant) {
    return `<div${idAttrStr(ctx, rootId)} data-empty-component="${escapeAttr(def.name)}"></div>`;
  }

  const { doc: templateDoc, errors } = parseScreen(variant.htmlAug, "__component__", ctx.registry);
  // Only a structurally-broken template (unparseable markup, or not exactly
  // one root element) fails the whole component. Everything else the
  // parser reports (unresolved_ref, ambiguous_class_ref, duplicate ids, a
  // malformed style value, …) still yields a usable tree — the same way an
  // unresolved token ref degrades to a `/* unresolved: $path */` comment at
  // screen level rather than blocking the whole render.
  if (errors.some((e) => e.code === "malformed_html")) {
    return `<div${idAttrStr(ctx, rootId)} data-invalid-component="${escapeAttr(def.name)}"></div>`;
  }

  const substitutions = resolveSlotSubstitutions(templateDoc, instance);
  const nextPath = new Set(origin.path);
  nextPath.add(componentName);
  // No flow here: `renderTemplateNode` already applies it to the expanded
  // root, and `mergeInstanceAttrs` would otherwise emit it a second time.
  const instanceAttrs = buildAttrs(instance, ctx, undefined);
  // The slot fills were authored where the instance sits, not inside the
  // template they are substituted into — so they render under `origin`, the
  // instance's own authoring context, while the template renders under the
  // extended path. Id-less instances among them get ids under this root.
  const fillIds: FillIds = { base: rootId, count: 0 };
  return renderTemplateNode(templateDoc.rootNodeId, templateDoc, ctx, rootId, variantName, flow, substitutions, nextPath, instanceAttrs, origin, fillIds, backdrop);
}

function renderTemplateNode(
  nodeId: string,
  templateDoc: ScreenDocument,
  ctx: RenderContext,
  rootId: string,
  variantName: string,
  flow: Flow | undefined,
  substitutions: Map<string, NodeSubtree>,
  expansionPath: ReadonlySet<string>,
  instanceAttrs: [string, string][],
  fillOrigin: Origin,
  fillIds: FillIds,
  backdrop?: BackdropRender,
): string {
  const node = templateDoc.nodes[nodeId];
  if (!node) return "";

  // A slotted placeholder is *replaced* by the override's own content, not
  // wrapped inside the placeholder's tag — the override subtree already
  // carries its own tag/attributes (as authored in the screen), so
  // rendering it as this node's children would nest it inside the
  // template's marker element instead (e.g. <span><h3>...</h3></span>).
  // Checked before the text-node case below: a template's own top-level
  // text child can itself be an (implicit, positional) slot — text nodes
  // have no attributes to carry a data-slot marker, so this is the only
  // way a promoted <button>Click me</button>'s text is ever substitutable.
  const override = substitutions.get(nodeId);
  if (override !== undefined) return renderSubtree(override, ctx, fillOrigin, fillIds);

  if (node.kind === "text") return escapeTextIn(templateDoc.nodes[node.parentId ?? ""], node.text ?? "");

  const isRoot = nodeId === templateDoc.rootNodeId;
  const renderedId = isRoot ? rootId : `${rootId}--${node.id}`;

  // Components composing other components: render exactly like a top-level
  // instance, but namespaced under `renderedId` — the same namespacing this
  // node would get as a plain element (below) — so a nested instance root
  // never collides with a sibling expansion of the same component.
  // Its own slot fills were written in this template, so they carry this
  // expansion's path (the cycle guard) and live in its id namespace.
  // The definition's own flow on this node (CHR-1348): stored once in the
  // definition, rendered on every expansion. The root takes the screen
  // instance's flow first, as the instance's attributes always win there.
  const templateFlow = templateDoc.flows.find((f) => f.triggerNodeId === node.id);
  if (node.kind === "component_instance") {
    return renderComponentInstance(node, ctx, isRoot ? (flow ?? templateFlow) : templateFlow, { path: expansionPath, idPrefix: rootId }, renderedId);
  }

  const tag = node.tag ?? "div";

  const templateAttrs = buildAttrs(node, ctx, isRoot ? (flow ?? templateFlow) : templateFlow);
  const attrs: [string, string][] = [
    ...idAttr(ctx, renderedId),
    ...(isRoot ? mergeInstanceAttrs(templateAttrs, instanceAttrs) : templateAttrs),
  ];
  // buildAttrs already emitted data-variant if the template's own root
  // happens to declare one — only add the selected variant's name if it didn't.
  if (isRoot && !node.refs.variant) attrs.push(["data-variant", variantName]);
  // Only the expanded root of a screen's own instance gets a backdrop (the caller passes none for nested ones).
  if (isRoot && backdrop) applyBackdropAttrs(attrs, backdrop);
  const attrStr = attrsToString(attrs);
  if (VOID_ELEMENTS.has(tag)) return `<${tag}${attrStr ? ` ${attrStr}` : ""}>`;

  const inner = (isRoot ? backdropLayer(backdrop) : "") + node.childIds
    .map((childId) =>
      renderTemplateNode(childId, templateDoc, ctx, rootId, variantName, flow, substitutions, expansionPath, instanceAttrs, fillOrigin, fillIds),
    )
    .join("");

  return `<${tag}${attrStr ? ` ${attrStr}` : ""}>${inner}</${tag}>`;
}

export function renderScreen(doc: ScreenDocument, ctx: RenderContext, backdrop?: BackdropRender): string {
  const flowsByTrigger = new Map(doc.flows.map((flow) => [flow.triggerNodeId, flow]));
  return renderNode(doc.rootNodeId, doc, ctx, flowsByTrigger, backdrop);
}

/** A flow edge a component expansion contributes to a screen: `owner` is the screen's own instance node it hangs under, `flow.triggerNodeId` the rendered id of the expanded node (`<instance-id>--<node-id>`). */
export type InstanceFlow = { owner: string; flow: Flow };

/**
 * The flows an instance contributes to its screen (CHR-1348): the
 * `data-flow-*` authored on nodes inside the definition's variant the instance
 * expands to, keyed by the ids the render gives those nodes. Mirrors the
 * render's own walk: a node a slot override replaces contributes nothing (the
 * override's content is walked instead, with the render's fill ids), a nested
 * instance expands under its rendered id, a recursive one stops. An
 * instance's own flow wins on the expansion root, including when that root is
 * itself a nested instance, and is never re-emitted when the screen already
 * records it (`doc.flows` / the screen's fills).
 */
export function collectInstanceFlows(doc: ScreenDocument, ctx: Pick<RenderContext, "registry" | "componentDefs">): InstanceFlow[] {
  const out: InstanceFlow[] = [];

  /** `ownFlow` is the flow the caller applies to the expansion root; `recorded` says the screen already holds it. */
  const expand = (instance: InstanceSource, rootId: string, origin: Origin, ownFlow: Flow | undefined, recorded: boolean, owner: string): void => {
    const componentName = instance.refs.component ?? "";
    if (origin.path.has(componentName)) return;
    const def = ctx.componentDefs.get(componentName);
    if (!def) return;
    const variantName = instance.refs.variant ?? def.defaultVariant;
    const variant = def.variants.find((v) => v.name === variantName) ?? def.variants[0];
    if (!variant) return;
    const { doc: templateDoc, errors } = parseScreen(variant.htmlAug, "__component__", ctx.registry);
    if (errors.some((e) => e.code === "malformed_html")) return;

    const substitutions = resolveSlotSubstitutions(templateDoc, instance);
    const nextPath = new Set(origin.path);
    nextPath.add(componentName);
    const fillIds: FillIds = { base: rootId, count: 0 };

    const visit = (nodeId: string): void => {
      const override = substitutions.get(nodeId);
      if (override !== undefined) {
        walkFill(override, origin, fillIds, owner);
        return;
      }
      const node = templateDoc.nodes[nodeId];
      if (!node || node.kind === "text") return;
      const isRoot = nodeId === templateDoc.rootNodeId;
      const renderedId = isRoot ? rootId : `${rootId}--${node.id}`;
      const templateFlow = templateDoc.flows.find((f) => f.triggerNodeId === node.id);
      // The root takes the caller's flow first, a nested instance root as well as a plain element root.
      const flow = isRoot ? (ownFlow ?? templateFlow) : templateFlow;
      const flowRecorded = isRoot && ownFlow !== undefined && recorded;
      if (node.kind === "component_instance") {
        expand(node, renderedId, { path: nextPath, idPrefix: rootId }, flow, flowRecorded, owner);
        return;
      }
      if (flow && !flowRecorded) out.push({ owner, flow: { ...flow, triggerNodeId: renderedId } });
      for (const childId of node.childIds) visit(childId);
    };
    visit(templateDoc.rootNodeId);
  };

  /** Slot-fill content, walked like `renderSubtree` so the allocated fill ids agree. */
  const walkFill = (sub: NodeSubtree, origin: Origin, fillIds: FillIds, owner: string): void => {
    if (sub.kind === "text") return;
    if (sub.kind === "component_instance") {
      const id = fillInstanceId(sub, origin, fillIds);
      const { flow } = flowFromAttributes(id, sub.attributes);
      // Fills authored on the screen with an id are recorded by `collectFillFlows`; ones inside a definition never are.
      expand(sub, id, origin, flow, origin.idPrefix === undefined && sub.id !== undefined, owner);
      return;
    }
    const authoredId = fillAuthoredId(sub, origin);
    if (authoredId !== undefined && origin.idPrefix !== undefined) {
      const { flow } = flowFromAttributes(authoredId, sub.attributes);
      if (flow) out.push({ owner, flow });
    }
    for (const child of sub.children) walkFill(child, origin, fillIds, owner);
  };

  const flowByTrigger = new Map(doc.flows.map((f) => [f.triggerNodeId, f]));
  const walk = (nodeId: string): void => {
    const node = doc.nodes[nodeId];
    if (!node || node.kind === "text") return;
    if (node.kind === "component_instance") {
      const flow = flowByTrigger.get(node.id);
      expand(node, node.id, SCREEN_ORIGIN, flow, true, node.id);
    }
    for (const childId of node.childIds) walk(childId);
  };
  walk(doc.rootNodeId);
  return out;
}

export type SlotFillEntry = { slot: string; id: string | undefined; subtree: NodeSubtree };

/**
 * The slot fills of a component instance, with the id each carries in an
 * actual render — the read side of `fillAuthoredId`/`fillInstanceId` above,
 * resolved without producing any HTML. `get_node` reports this under its
 * `slots` field (CHR-584) so it never drifts from what `renderScreen`
 * actually emits.
 *
 * Walks the resolved template in document order and records a fill the
 * moment `renderTemplateNode` would substitute it — that walk order, not
 * `instance.slotOverrides`' own key order, is what the `--fill<n>` counter
 * follows. `rootId` is always the instance's own node id here: `get_node`
 * addresses a component instance directly out of `ScreenDocument.nodes`
 * (screen or definition source), which is exactly the un-namespaced,
 * `idPrefix: undefined` position `SCREEN_ORIGIN` renders it at (screens) or
 * `renderDefinitionForBrowser` previews it at (definitions) — never as a
 * fill nested inside some other instance, since fill content is never in
 * that map to begin with.
 *
 * Returns `[]` when the instance's component or variant doesn't resolve,
 * same "nothing to expand" case the render falls back to a marker element
 * for instead of throwing.
 */
export function resolveSlotFillEntries(
  instance: InstanceSource,
  ctx: Pick<RenderContext, "registry" | "componentDefs">,
  rootId: string,
): SlotFillEntry[] {
  const componentName = instance.refs.component ?? "";
  const def = ctx.componentDefs.get(componentName);
  if (!def) return [];
  const variantName = instance.refs.variant ?? def.defaultVariant;
  const variant = def.variants.find((v) => v.name === variantName) ?? def.variants[0];
  if (!variant) return [];

  const { doc: templateDoc, errors } = parseScreen(variant.htmlAug, "__component__", ctx.registry);
  if (errors.some((e) => e.code === "malformed_html")) return [];

  const substitutions = resolveSlotSubstitutions(templateDoc, instance);
  const nameByNodeId = new Map(collectTemplateSlots(templateDoc).map((s) => [s.nodeId, s.name]));
  const fillIds: FillIds = { base: rootId, count: 0 };
  const entries: SlotFillEntry[] = [];

  const visit = (nodeId: string): void => {
    const override = substitutions.get(nodeId);
    if (override !== undefined) {
      entries.push({ slot: nameByNodeId.get(nodeId) ?? nodeId, id: resolveFillId(override, fillIds), subtree: override });
      return;
    }
    const node = templateDoc.nodes[nodeId];
    // A template's own component_instance (not a fill) expands under its own
    // rootId/fillIds — none of that belongs to this instance's slots, so it
    // isn't walked into, same as `renderTemplateNode` renders it separately.
    if (!node || node.kind === "text" || node.kind === "component_instance") return;
    for (const childId of node.childIds) visit(childId);
  };
  visit(templateDoc.rootNodeId);

  return entries;
}

/**
 * `fillAuthoredId`/`fillInstanceId` computed for a screen-authored fill
 * (`SCREEN_ORIGIN` — see the doc comment on `resolveSlotFillEntries` for
 * why `idPrefix` is always `undefined` here), including for an id-less
 * instance nested inside a plain-element fill's own children — mirrors
 * `renderSubtree`'s recursion through `.children`, sharing the same counter.
 */
function resolveFillId(sub: NodeSubtree, fillIds: FillIds): string | undefined {
  if (sub.kind === "text") return undefined;
  if (sub.kind === "component_instance") return fillInstanceId(sub, SCREEN_ORIGIN, fillIds);
  for (const child of sub.children) resolveFillId(child, fillIds);
  return fillAuthoredId(sub, SCREEN_ORIGIN);
}
