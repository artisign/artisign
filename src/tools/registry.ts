import { z, type ZodRawShape } from "zod";
import type { Store } from "../store/index.js";
import type { ToolHandlerContext } from "./types.js";
import {
  getProject,
  getScreen,
  getNode,
  getDesignSystem,
  findNodes,
  listComments,
  SCREEN_FIELDS,
} from "./reads.js";
import { writeHtml, patchHtml, updateRefs, setTokens, setFlow } from "./writes.js";
import { initProjectTool, listProjects, importHtml, promoteToSystem, deleteEntity } from "./lifecycle.js";
import { replyComment, createAgentComment } from "./comments.js";
import { ANCHOR_TYPES } from "./comment-items.js";
import { getScreenshot } from "./screenshot.js";
import { inspectNode } from "./inspect-node.js";
import { BROWSER_KINDS } from "./browser.js";
import { setMeta } from "./meta.js";
import { getGuide } from "./guide.js";
import { writeMockup, getMockup, promoteMockup } from "./mockups.js";
import { setBoardState } from "./board-state.js";
import { listRepos, cloneRepo, openBranch, commitBranch, pushBranch, getBranchDiff } from "./workspace.js";
import { listUseCases, getUseCase, setUseCases, generatePersonas, suggestVariants } from "./usecases.js";
import { analyze } from "./analyze.js";
import { SORT_KEYS, USE_CASE_STATUSES } from "../usecases/index.js";
import {
  constellationSchema,
  dataObjectSchema,
  dimensionSchema,
  entitySchema,
  personaSchema,
  relationshipTypeSchema,
  useCaseSchema,
} from "../usecases/schema.js";
import { journeySchema, stageSchema, validationResultSchema } from "../usecases/journey-schema.js";
import { ACKNOWLEDGEMENT_REASON_MAX } from "../analysis/constants.js";

// Repeated on every node-ref input; INSTRUCTIONS (NODE REFS) has the full rule, but some clients drop instructions.
const NODE_REF = "<screen>.<node-id>, or component:<name>#<variant>.<node-id> / pattern:<name>.<node-id>";

const viewSchema = z.enum(["summary", "tree", "full"]);
const responseModeSchema = z.enum(["summary", "diff", "full"]);
const flowEventSchema = z.enum(["tap", "hover", "longpress", "swipe-left", "swipe-right"]);
const publicFlowSchema = z.object({
  from: z.string(),
  event: flowEventSchema,
  to: z.string(),
  to_kind: z.enum(["screen", "node"]),
});

const tokenValueSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([z.string(), z.number(), z.record(z.string(), tokenValueSchema.nullable())]),
);

const metaTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("screen"), screen: z.string() }),
  z.object({ kind: z.literal("mockup"), mockup: z.string() }),
  z.object({ kind: z.literal("design_system") }),
  z.object({ kind: z.literal("component"), name: z.string() }),
  z.object({ kind: z.literal("pattern"), name: z.string() }),
  z.object({ kind: z.literal("tag"), tag: z.string() }),
]);
const setMetaDecisionSchema = z.object({
  id: z.string(),
  date: z.string().optional(),
  title: z.string(),
  body: z.string(),
  status: z.enum(["active", "superseded"]).optional(),
});

const pinsPatchSchema = z.union([
  // Capped: every unknown name costs a warning in the response.
  z.object({ op: z.enum(["add", "remove", "set"]), screens: z.array(z.string()).max(500) }),
  z.object({ op: z.literal("clear") }),
]);

const predicateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("style_ref"), ref_path: z.string() }),
  z.object({ kind: z.literal("component_ref"), component_name: z.string() }),
  z.object({ kind: z.literal("variant"), variant: z.string() }),
  z.object({ kind: z.literal("has_comments") }),
  z.object({ kind: z.literal("text_match"), pattern: z.string() }),
  z.object({ kind: z.literal("has_flow") }),
]);

/** Removes the id rules (`maxLength`, `pattern`) from the named fields at any depth: advertised once on the entry's own id, the handler checks them all. */
function dropIdConstraints(schema: unknown, fields: readonly string[]): void {
  if (fields.length === 0 || typeof schema !== "object" || schema === null) return;
  for (const [key, value] of Object.entries(schema)) {
    if (fields.includes(key)) {
      delete (value as Record<string, unknown>).maxLength;
      delete (value as Record<string, unknown>).pattern;
    }
    dropIdConstraints(value, fields);
  }
}

/**
 * One pool of `set_use_cases`: the *advertised* item schema is derived from the strict entity schema (one source), while the
 * *runtime* parse stays the permissive list of open records. The handler's own validation therefore remains the only
 * authority and a wrong write fails as the tool's `validation_failed` (path + rule), never as a client-side schema error of
 * another shape. `.meta({ items })` replaces only the `items` of the generated JSON schema; the zod parse is untouched.
 *
 * The write is a merge-by-id upsert (given keys replace, `null` removes a key), so at the top level only `id` is required
 * and every other key is optional and nullable; the keys a NEW entity needs are listed in the item `description` (taken
 * from the create schema). `null` on a key the create schema requires would remove it and fail validation, so those keys
 * are not advertised as nullable. Nested shapes keep their full required keys (arrays are replaced whole).
 */
function advertisedPool(kind: string, entity: z.ZodType, references: readonly string[] = []) {
  const items: Record<string, unknown> = z.toJSONSchema(entity, { io: "input", unrepresentable: "any", target: "draft-7" });
  delete items.$schema;
  dropIdConstraints(items, references);
  const properties = items.properties as Record<string, Record<string, unknown>>;
  const createRequired = (items.required as string[] | undefined) ?? [];
  for (const [key, schema] of Object.entries(properties)) {
    if (!createRequired.includes(key)) properties[key] = { anyOf: [schema, { type: "null" }] };
  }
  items.required = ["id"];
  const needed = createRequired.filter((key) => key !== "id");
  items.description = `merge by id; a new ${kind} requires: ${["id", ...needed].join(", ")}`;
  return z.array(z.record(z.string(), z.unknown())).meta({ items }).optional();
}

/** Like `advertisedPool`, for the lists whose entries replace the stored one: the schema's own required keys, no `null`. */
function advertisedReplace(description: string, entity: z.ZodType) {
  const items: Record<string, unknown> = z.toJSONSchema(entity, { io: "input", unrepresentable: "any", target: "draft-7" });
  delete items.$schema;
  items.description = description;
  return z.array(z.record(z.string(), z.unknown())).meta({ items }).optional();
}

export type ToolDefinition = {
  name: string;
  description: string;
  inputShape: ZodRawShape;
  handler: (store: Store, input: Record<string, unknown>, ctx?: ToolHandlerContext) => Promise<unknown>;
  /**
   * False only for a tool that doesn't need an already-open project —
   * `init_project`, which builds its own `Store` from `input.dir` and never
   * touches the ambient one, and `get_guide`, which reads a file shipped
   * with the package and touches no `Store` at all. Lets `/mcp` and
   * `/api/tools/*` build/run with zero projects open: the caller passes
   * `store: undefined` in that case, and every other
   * tool reports a clean "no project open" error instead of crashing on it.
   */
  requiresProject?: boolean;
};

function tool(
  name: string,
  description: string,
  inputShape: ZodRawShape,
  handler: ToolDefinition["handler"],
  options?: { requiresProject?: boolean },
): ToolDefinition {
  return { name, description, inputShape, handler, requiresProject: options?.requiresProject };
}

export const TOOLS: ToolDefinition[] = [
  // Reads ---------------------------------------------------------------
  tool(
    "get_project",
    "Project root: screens, design-system pointer, counts — the cold-start read. view \"tree\" adds per-screen variant_of/variant_kind and viewport {width, height, declared}. fields: [\"reuse\"] adds design-system reuse coverage and the lowest-reuse screens. tags (any-of) filters screens and mockups and adds their tag_notes.",
    { view: viewSchema.optional(), fields: z.array(z.string()).optional(), tags: z.array(z.string()).optional() },
    (store, input) => getProject(store, input),
  ),
  tool(
    "get_screen",
    "One screen with comment/flow counts. fields narrows any view. view \"full\" adds variants and reached_from when non-empty (view \"full\", fields [\"variants\",\"reached_from\"] skips the markup); fields [\"rendered_html\"] at \"full\" returns the render as HTML.",
    {
      screen: z.string(),
      view: viewSchema.optional(),
      fields: z.array(z.enum(SCREEN_FIELDS)).optional(),
    },
    (store, input) => getScreen(store, input as never),
  ),
  tool(
    "get_node",
    "Subtree of one node (node refs: see the server instructions). Tiered, with fields selection. view \"full\" on a component instance adds slots: its fills in document order, each with slot name, tag, refs and rendered id.",
    { node: z.string().describe(NODE_REF), view: viewSchema.optional(), fields: z.array(z.string()).optional() },
    (store, input) => getNode(store, input as never),
  ),
  tool(
    "get_design_system",
    "Tokens, components (variants plus the default variant's slot names) and patterns. tree packs token values into one compact string per bucket; full adds per-path values and definition markup.",
    { view: viewSchema.optional(), fields: z.array(z.string()).optional() },
    (store, input) => getDesignSystem(store, input),
  ),
  tool(
    "find_nodes",
    "Where-query across screens and, always, component/pattern definitions (screens only narrows which screens). where: style_ref, component_ref, variant, has_comments, text_match, has_flow. Definition matches carry source and id_stability; a match inside a slot fill has node: null, addressable: false. Far cheaper than reading screens. id_stability \"derived\": the ref holds for this call only; \"explicit\" is stable across writes.",
    {
      where: z.array(predicateSchema),
      screens: z.array(z.string()).optional(),
      view: z.enum(["summary", "full"]).optional(),
      cursor: z.string().optional(),
      limit: z.number().int().positive().optional(),
    },
    (store, input) => findNodes(store, input as never),
  ),
  tool(
    "list_comments",
    "Comment threads on screens, mockup variants and use-case cards, filtered by screen, mockup (+ variant), use_case, kind (card type), node or status. A thread is anchored to a node, never to coordinates: each root carries screen, or mockup and variant, or item (a card), and node (a node ref; on a card its ref, e.g. use_case:<id>/<step-id>), author (human|agent) plus agent, and detached: true when its node no longer exists. status \"detached\" lists open threads that lost their node.",
    {
      screen: z.string().optional(),
      mockup: z.string().optional(),
      variant: z.string().optional(),
      use_case: z.string().optional(),
      kind: z.enum(ANCHOR_TYPES).optional(),
      node: z.string().optional(),
      status: z.enum(["open", "resolved", "detached", "any"]).optional(),
      include_replies: z.boolean().optional(),
      cursor: z.string().optional(),
      limit: z.number().int().positive().optional(),
    },
    (store, input) => listComments(store, input),
  ),
  tool(
    "list_projects",
    "Lists every project the daemon knows, each as {name, root, open}. Works with no project open. Pass a name as the project input of later calls.",
    {},
    (_store, _input, ctx) => listProjects(ctx),
    { requiresProject: false },
  ),
  tool(
    "get_guide",
    "Returns the design methodology guide: design-system-first workflow, refs, promote discipline, review loop, handoff.",
    {},
    () => getGuide(),
    { requiresProject: false },
  ),
  tool(
    "get_mockup",
    "Reads a mockup's variants (raw HTML, outside the ref model). summary omits html, full includes it; variant reads a single one.",
    { mockup: z.string(), view: z.enum(["summary", "full"]).optional(), variant: z.string().optional() },
    (store, input) => getMockup(store, input as never),
  ),

  tool(
    "list_use_cases",
    "Use case specs, filtered, sorted, paged (group is a path prefix, query is text; constellation, entity: world filters). Returns summaries, total and, on the first page, facet counts; include adds the pools, or stages and journeys. Empty without a usecases/ folder.",
    {
      group: z.string().optional(),
      persona: z.string().optional(),
      screen: z.string().optional(),
      node: z.string().optional(),
      tag: z.string().optional(),
      status: z.enum(USE_CASE_STATUSES).optional(),
      query: z.string().optional(),
      has_variants: z.boolean().optional(),
      constellation: z.string().optional(),
      entity: z.string().optional(),
      sort: z.enum(SORT_KEYS).optional(),
      cursor: z.string().optional(),
      limit: z.number().int().positive().max(100).optional(),
      include: z.array(z.enum(["personas", "dimensions", "data_objects", "journeys"])).optional(),
    },
    (store, input) => listUseCases(store, input as never),
  ),
  tool(
    "get_use_case",
    "One-call bundle to implement a use case spec: it, its personas, dimensions, data objects, journeys and mapped screens with nodes (scope element|screen, stale when gone), plus warnings. variant resolves that variant (steps marked change changed|added, removed_steps); without it the base case plus its variants.",
    { id: z.string(), variant: z.string().optional() },
    (store, input) => getUseCase(store, input as never),
  ),
  tool(
    "analyze",
    "Computed analysis of the use-case plan; read only. mode findings (default): gaps and contradictions, plus not_checkable where data is missing; context: what surrounds a use case or screen; impact: what a proposal or rename would change (nothing is written); validation_plan: steps to check in the running app, recorded via set_use_cases validations. Accept a finding via set_use_cases acknowledgements.",
    {
      mode: z.enum(["findings", "context", "impact", "validation_plan"]).optional(),
      scope: z.string().describe("A ref: use_case:<id>, screen:<name>, persona:<id>, data_object:<id>, journey:<persona-id> or stage:<id>; context takes use_case: or screen:, validation_plan use_case:<id>[#<variant>][/branch:<id>] or journey:").optional(),
      checks: z.array(z.string()).describe("findings: check id prefixes, e.g. lifecycle").optional(),
      include: z.array(z.enum(["acknowledged", "metrics"])).describe("findings").optional(),
      proposal: z.record(z.string(), z.unknown()).describe("impact: same shape as set_use_cases, without acknowledgements and validations").optional(),
      rename: z.object({ ref: z.string().describe("data_object:<id>, state:<object>.<property> or screen:<name>"), to: z.string().describe("new id, property or screen name") }).describe("impact: instead of proposal").optional(),
      cursor: z.string().describe("findings, validation_plan, impact (affected): next_cursor").optional(),
      limit: z.number().int().positive().max(100).describe("findings default 25; validation_plan counts steps, default 30").optional(),
    },
    (store, input) => analyze(store, input as never),
  ),

  // Writes ----------------------------------------------------------------
  tool(
    "write_html",
    "Create or fully replace a screen from augmented HTML (html_aug; grammar in the server instructions) with one root element. title: required to create a screen, rejected for a component/pattern. kind:\"component\"|\"pattern\" writes a design-system definition instead, named by screen: a default-variant root plus optional sibling <template data-variant=\"x\"> blocks, each the complete variant. In a definition, never style the data-slot element itself — an instance discards that style; style a wrapper.",
    {
      screen: z.string(),
      mode: z.enum(["create", "replace"]),
      title: z.string().optional(),
      html_aug: z.string(),
      kind: z.enum(["screen", "component", "pattern"]).optional(),
      response_mode: responseModeSchema.optional(),
    },
    (store, input) => writeHtml(store, input as never),
  ),
  tool(
    "patch_html",
    "Surgical patch by node ref or CSS selector (selector: screens only): replace, insert_before, insert_after, delete, set_attr. html_aug for replace/insert_* is a fragment in the write_html grammar — in a definition, never style the slot element itself. Example: { target: { kind: \"node\", node: \"home.btn1\" }, operation: \"set_attr\", attr: { name: \"data-variant\", value: \"hover\" } }.",
    {
      target: z.union([
        z.object({ kind: z.literal("node"), node: z.string().describe(NODE_REF) }),
        z.object({ kind: z.literal("selector"), screen: z.string(), css_selector: z.string() }),
      ]),
      operation: z.enum(["replace", "insert_before", "insert_after", "delete", "set_attr"]),
      html_aug: z.string().optional(),
      attr: z.object({ name: z.string(), value: z.string().nullable() }).optional(),
      response_mode: responseModeSchema.optional(),
    },
    (store, input) => patchHtml(store, input as never),
  ),
  tool(
    "update_refs",
    "Change a node's $token/$component/variant bindings without an HTML parse — the cheapest write. token_refs maps a CSS property to a token path (\"color.primary\"; null clears). Setting a property replaces its whole value with one plain ref; author mixed values with write_html/patch_html.",
    {
      node: z.string().describe(NODE_REF),
      refs: z.object({
        component_ref: z.string().nullable().optional(),
        variant: z.string().nullable().optional(),
        token_refs: z.record(z.string(), z.string().nullable()).optional(),
      }),
    },
    (store, input) => updateRefs(store, input as never),
  ),
  tool(
    "set_tokens",
    "Design-system token mutation. One call rewrites tokens.json; every bound screen, component, and pattern re-resolves. The propagation lever.",
    {
      tokens: z.record(z.string(), tokenValueSchema.nullable()),
      mode: z.enum(["replace", "patch"]),
      response_mode: responseModeSchema.optional(),
    },
    (store, input) => setTokens(store, input as never),
  ),
  tool(
    "set_flow",
    "Set or clear (flow null) the click flow of a node: a screen node, or a component definition node (component:<name>#<variant>.<id>), where it lands on the node with that explicit id in every variant and shows as an edge from each instance on every screen using the component. Not for patterns.",
    { node: z.string(), flow: publicFlowSchema.nullable() },
    (store, input) => setFlow(store, input as never),
  ),
  tool(
    "set_meta",
    "Set handoff metadata by target, fields combine: screen → notes, tags, variant_of + variant_kind, flow_role (null clears variant_of or flow_role); mockup → tags, title, description; design_system → idea, decisions; component/pattern → usage; tag → notes (cross-screen spec). tags and decisions replace the whole list: read first to append.",
    {
      target: metaTargetSchema,
      notes: z.string().optional(),
      tags: z.array(z.string()).optional(),
      title: z.string().optional(),
      description: z.string().optional(),
      idea: z.string().optional(),
      decisions: z.array(setMetaDecisionSchema).optional(),
      usage: z.string().optional(),
      variant_of: z.string().nullable().optional(),
      variant_kind: z.enum(["state", "overlay", "step"]).optional(),
      flow_role: z.enum(["start", "terminal"]).nullable().optional(),
    },
    (store, input) => setMeta(store, input as never),
  ),
  tool(
    "set_use_cases",
    "Bulk upsert by id of dimensions, personas, entities, relationship_types, constellations, data_objects, use_cases, stages, journeys, acknowledgements (accept a finding) and validations (a validation_plan step result); shapes: get_guide. Entries merge at top level (given keys replace, arrays whole; null removes a key); acknowledgements and validations replace. Validated before writing; unknown references warn, but block in stages, journeys and validations. Returns introduced/resolved findings.",
    {
      dimensions: advertisedPool("dimension", dimensionSchema),
      personas: advertisedPool("persona", personaSchema),
      entities: advertisedPool("entity", entitySchema),
      relationship_types: advertisedPool("relationship type", relationshipTypeSchema),
      constellations: advertisedPool("constellation", constellationSchema),
      data_objects: advertisedPool("data object", dataObjectSchema),
      use_cases: advertisedPool("use case", useCaseSchema),
      stages: advertisedPool("stage", stageSchema, ["use_case", "branch"]),
      journeys: advertisedPool("journey (id = persona id)", journeySchema, ["stage", "variant", "to", "journey", "visit"]),
      acknowledgements: advertisedReplace("id: the finding id; replaces the entry", z.strictObject({ id: z.string(), reason: z.string().max(ACKNOWLEDGEMENT_REASON_MAX) })),
      validations: advertisedReplace("id: the step ref; spec: as given by validation_plan; replaces the entry", validationResultSchema.omit({ by: true, at: true }).extend({ spec: z.string() })),
    },
    (store, input, ctx) => setUseCases(store, input as never, ctx),
  ),
  tool(
    "generate_personas",
    "Generic personas from the persona-scoped dimensions: pairwise (default, every value pair once) or all (cartesian); dimensions subset, limit, dry_run previews. target \"constellations\" generates constellation skeletons over the constellation-scoped dimensions instead. Skips combinations an existing persona (or constellation) covers; sets generated: true.",
    {
      strategy: z.enum(["all", "pairwise"]).optional(),
      dimensions: z.array(z.string()).optional(),
      limit: z.number().int().positive().max(5000).optional(),
      dry_run: z.boolean().optional(),
      target: z.enum(["personas", "constellations"]).optional(),
    },
    (store, input, ctx) => generatePersonas(store, input as never, ctx),
  ),
  tool(
    "suggest_use_case_variants",
    "Trait values of the persona pool (and, for a case with constellations, the constellation pool) that neither the use case spec's personas or constellations nor its variants' when cover yet, with variant skeletons to complete and write back via set_use_cases (variants replaced whole).",
    { id: z.string(), limit: z.number().int().positive().optional() },
    (store, input) => suggestVariants(store, input as never),
  ),
  tool(
    "write_mockup",
    "Create or revise one variant of a mockup: raw HTML written verbatim (fragment or full document, inline <style> allowed), no refs, no drift warnings. create requires html; replace needs an existing variant and may omit html to retitle/redescribe only. title defaults to the variant id.",
    {
      mockup: z.string(),
      variant: z.string(),
      mode: z.enum(["create", "replace"]),
      title: z.string().optional(),
      description: z.string().optional(),
      html: z.string().optional(),
    },
    (store, input) => writeMockup(store, input as never),
  ),
  tool(
    "set_board_state",
    "Reads or sets the Board's shared view state (filter, pins, expanded variant clusters), in-memory, shared by viewers. filter: case-insensitive substring of screen name or tag, null/blank clears. pins/expanded: {op: add|remove|set, screens} or {op: clear}; expanded: a main screen or any variant. Omitted fields stay; none = pure read. Returns the state and shown_count; fields [\"shown_screens\"] lists them.",
    {
      filter: z.string().nullable().optional(),
      pins: pinsPatchSchema.optional(),
      expanded: pinsPatchSchema.optional(),
      fields: z.array(z.string()).optional(),
    },
    (store, input, ctx) => setBoardState(store, input as never, ctx),
  ),

  // Visual review -----------------------------------------------------------
  tool(
    "get_screenshot",
    "PNG of a screen, a mockup variant (mockup + variant) or a node. node takes a full ref alone (<screen>.<id>, mockup:<name>#<variant>.<id>, component:/pattern: ref): the screen or mockup is derived, a contradicting screen/mockup/variant fails validation_failed, and the capture clips to that element (+8px). Mockup: width sets the viewport (default 390), full-page. scale 1-3 (default 1). browser re-renders in another installed engine.",
    {
      screen: z.string().optional(),
      node: z.string().describe(NODE_REF).optional(),
      scale: z.number().optional(),
      mockup: z.string().optional(),
      variant: z.string().optional(),
      width: z.number().optional(),
      browser: z.enum(BROWSER_KINDS).optional(),
    },
    (store, input) => getScreenshot(store, input as never),
  ),
  tool(
    "inspect_node",
    "Computed bounding box (x/y/width/height) and 12 computed styles (display, position, margin, padding, border, border_radius, font_size, line_height, font_weight, color, background_color, overflow) of one node, rendered headlessly. Prefer it to get_screenshot for geometry, alignment and color questions — text is far cheaper than vision; use get_screenshot for visual judgment. Same browser input.",
    { node: z.string().describe(NODE_REF), browser: z.enum(BROWSER_KINDS).optional() },
    (store, input) => inspectNode(store, input as never),
  ),

  // Lifecycle ---------------------------------------------------------------
  tool(
    "init_project",
    "Scaffold a project directory: empty or from HTML. Returns project, the value for the project input of later calls. Ask the user for dir; never pick one yourself.",
    {
      dir: z.string(),
      name: z.string().optional(),
      seed: z.union([
        z.object({ kind: z.literal("empty") }),
        z.object({ kind: z.literal("html"), html_aug: z.string(), screen: z.string() }),
      ]),
      git: z.boolean().optional(),
    },
    (_store, input, ctx) => initProjectTool(input as never, ctx),
    { requiresProject: false },
  ),
  tool(
    "import_html",
    "Incremental HTML ingest into an existing project, with content-hash dedup.",
    {
      source: z.union([
        z.object({ kind: z.literal("html"), html_aug: z.string(), screen: z.string().optional() }),
      ]),
      dedupe: z.boolean().optional(),
    },
    (store, input) => importHtml(store, input as never),
  ),
  tool(
    "promote_to_system",
    "Lift a node's inline value or a repeated element into a design-system token, component or pattern. token takes the value of one inline CSS property (`property`, required when the node has several) and rewrites every identical value of that same property project-wide, definitions included; component rewrites identical occurrences across screens only, never inside definitions; pattern only creates the file and leaves the source markup.",
    {
      node: z.string(),
      kind: z.enum(["token", "component", "pattern"]),
      name: z.string(),
      variants: z.array(z.string()).optional(),
      property: z.string().optional(),
    },
    (store, input) => promoteToSystem(store, input as never),
  ),
  tool(
    "promote_mockup",
    "Copy a mockup variant into a new design-system-bound screen (write_html create); returns that response plus mockup and variant. The variant is normalized to one root (styles moved in, extra top-level nodes wrapped in a div, script/meta/title/link/base dropped); changes are reported as a mockup_normalized warning.",
    { mockup: z.string(), variant: z.string(), screen: z.string(), title: z.string().optional() },
    (store, input) => promoteMockup(store, input as never),
  ),
  tool(
    "delete_entity",
    "Delete a screen, component, pattern, mockup (variant: one mockup variant only) or use-case entry by id (acknowledgement: finding id; validation: use-case id, clears results). Screens take flow edges and meta along; comments stay. Refused while referenced: components, pool entries, stages, use cases on a stage; force: true overrides, not for components. Screens with variant screens need cascade: true. Screens warn mapping_stale for use-case steps.",
    { kind: z.enum(["screen", "component", "pattern", "mockup", "persona", "data_object", "use_case", "dimension", "entity", "constellation", "relationship_type", "stage", "journey", "acknowledgement", "validation"]), name: z.string(), variant: z.string().optional(), cascade: z.boolean().optional(), force: z.boolean().optional() },
    // ctx threaded through the way init_project's is — deleteEntity uses
    // ctx.viewState.pruneScreen(name) to drop a deleted screen from the
    // Board's pinned set (CHR-624), a no-op when ctx/viewState is absent.
    (store, input, ctx) => deleteEntity(store, input as never, ctx),
  ),

  // Workspace (ADR-015) -----------------------------------------------------
  tool(
    "list_repos",
    "Lists the workspace's repositories and external ones (kind external: checkouts outside it holding an open or known project; repo is an absolute path) with last_fetched_at and open worktrees (changes = uncommitted files); repo adds all branches and worktree projects (pass a project path as project input), fetch: true fetches first. recent: N instead lists the N branches changed last with what they change. agents: who called artisign lately.",
    { repo: z.string().optional(), fetch: z.boolean().optional(), recent: z.number().int().min(1).max(5000).optional() },
    (_store, input, ctx) => listRepos(input, ctx),
    { requiresProject: false },
  ),
  tool(
    "clone_repo",
    "Clones an https or ssh repository into the workspace and opens its default branch in a worktree. Credentials come from the host's git setup; name overrides the folder name.",
    { url: z.string(), name: z.string().optional() },
    (_store, input, ctx) => cloneRepo(input, ctx),
    { requiresProject: false },
  ),
  tool(
    "open_branch",
    "Opens a branch (repo as in list_repos) in its own worktree and returns its path and projects; a branch already checked out is returned where it is. An external repository's new worktree lies in the workspace, its checkout stays as it is. create: true starts a new branch from base (default: the remote's default branch). Work only inside the returned path.",
    { repo: z.string(), branch: z.string(), create: z.boolean().optional(), base: z.string().optional() },
    (_store, input, ctx) => openBranch(input, ctx),
    { requiresProject: false },
  ),
  tool(
    "commit_branch",
    "Commits every change in a branch's worktree with the given message (in an external repository only the changes inside its Artisign project folders); nothing to commit is not an error.",
    { repo: z.string(), branch: z.string(), message: z.string() },
    (_store, input, ctx) => commitBranch(input, ctx),
    { requiresProject: false },
  ),
  tool(
    "push_branch",
    "Pushes one branch fast-forward to origin, refusing the default branch, main, master and commits touching .github/. Every attempt is logged.",
    { repo: z.string(), branch: z.string() },
    (_store, input, ctx) => pushBranch(input, ctx),
    { requiresProject: false },
  ),

  tool(
    "get_branch_diff",
    "Lists a branch's changed files in its worktree (repo as in list_repos): uncommitted (incl. untracked) and ahead (commits not on origin; null without an origin ref) with status, old_path and line counts; pushed: true adds pushed (on origin, not in the default branch). compare \"default\": instead the net changes against origin's default branch plus uncommitted work, as design items and other_files. path (a changed file) adds its unified diff (64 KiB cap; binary: patch null). Read-only.",
    { repo: z.string(), branch: z.string(), path: z.string().optional(), compare: z.enum(["origin", "default"]).optional(), pushed: z.boolean().optional() },
    (_store, input, ctx) => getBranchDiff(input, ctx),
    { requiresProject: false },
  ),

  // Comments ---------------------------------------------------------------
  tool(
    "reply_comment",
    "Answer a comment thread. Accepts any id from list_comments (root or reply); the answer lands on the thread root. resolve / reopen change its status; reanchor (a node ref of the thread's kind, or a bare id on its screen / variant; on a use-case card a full ref like use_case:<id>/<step-id>) moves it to another node (a detached thread to its replacement); a thread never changes kind. body may be left out when only resolving, reopening or re-anchoring. agent: your name, default the MCP client's.",
    { comment_id: z.string(), body: z.string().optional(), resolve: z.boolean().optional(), reopen: z.boolean().optional(), reanchor: z.string().optional(), agent: z.string().optional() },
    (store, input, ctx) => replyComment(store, input as never, ctx?.clientName),
  ),
  tool(
    "create_comment",
    "Start a comment thread for the human to see as a pin: on a screen (screen), a mockup variant (mockup + variant) or a use-case card (item, e.g. persona:<id>, use_case:<id>). node: a node ref or a bare id; on a card a full ref under item (use_case:<id>/<step-id>, /branch:<id>, /field:outcome). Leave it out for a whole-screen / variant / card thread. Anchor to an authored id: a generated one may change on rewrite and detach the thread. agent: your name, default the MCP client's.",
    { screen: z.string().optional(), mockup: z.string().optional(), variant: z.string().optional(), item: z.string().optional(), node: z.string().optional(), body: z.string(), agent: z.string().optional() },
    (store, input, ctx) => createAgentComment(store, input as never, ctx?.clientName),
  ),
];

export function findTool(name: string): ToolDefinition | undefined {
  return TOOLS.find((t) => t.name === name);
}
