import type { Store, DesignDecision, MockupMeta, ScreenMeta, VariantKind } from "../store/index.js";
import { ToolError, commitFields } from "./types.js";
import { readMockupMetaOrDefault } from "./mockups.js";
import { assertValidTagName } from "./name-validation.js";

export type SetMetaTarget =
  | { kind: "screen"; screen: string }
  | { kind: "mockup"; mockup: string }
  | { kind: "design_system" }
  | { kind: "component"; name: string }
  | { kind: "pattern"; name: string }
  | { kind: "tag"; tag: string };

export type SetMetaDecisionInput = {
  id: string;
  date?: string;
  title: string;
  body: string;
  status?: "active" | "superseded";
};

export type SetMetaInput = {
  target: SetMetaTarget;
  notes?: string;
  tags?: string[];
  title?: string;
  description?: string;
  idea?: string;
  decisions?: SetMetaDecisionInput[];
  usage?: string;
  /** Screen target only. `null` clears the parent (and with it `variant_kind`). */
  variant_of?: string | null;
  variant_kind?: string;
  /** Screen target only. `null` clears the role (ADR-019 C5). */
  flow_role?: string | null;
};

const VARIANT_KINDS: readonly string[] = ["state", "overlay", "step"];
const FLOW_ROLES: readonly unknown[] = ["start", "terminal", null];

/**
 * Resolves the variant fields a screen ends up with (ADR-006), or throws
 * before anything is written. Merge semantics like notes/tags: an omitted
 * field keeps its stored value; `variant_of: null` clears both.
 */
async function resolveVariantMeta(store: Store, screen: string, current: ScreenMeta, input: SetMetaInput): Promise<Pick<ScreenMeta, "variant_of" | "variant_kind">> {
  if (input.variant_kind !== undefined && !VARIANT_KINDS.includes(input.variant_kind)) {
    throw new ToolError("validation_failed", `variant_kind must be one of state, overlay, step, got "${input.variant_kind}"`);
  }
  const parent = input.variant_of === undefined ? current.variant_of : (input.variant_of ?? undefined);
  const kind = input.variant_of === null ? undefined : ((input.variant_kind as VariantKind | undefined) ?? current.variant_kind);

  if (parent === undefined) {
    if (input.variant_kind !== undefined) {
      throw new ToolError("validation_failed", "variant_kind requires variant_of: this screen has no parent");
    }
    return {};
  }
  if (kind === undefined) {
    throw new ToolError("validation_failed", "variant_of requires variant_kind (state, overlay or step)");
  }
  // Any variant write re-validates the parent, including a kind-only change
  // on a screen whose stored parent has since been deleted.
  if (input.variant_of !== undefined || input.variant_kind !== undefined) {
    if (parent === screen) {
      throw new ToolError("validation_failed", `screen "${screen}" cannot be a variant of itself`);
    }
    const names = await store.listScreens();
    if (!names.includes(parent)) {
      throw new ToolError("not_found", `parent screen "${parent}" was not found`);
    }
    // Walk up from the new parent: reaching this screen means it is a
    // descendant of itself once re-parented. `seen` guards a hand-edited loop.
    const parents = new Map<string, string | undefined>();
    await Promise.all(names.map(async (name) => parents.set(name, (await store.readScreenMeta(name)).variant_of)));
    const seen = new Set<string>();
    for (let up: string | undefined = parent; up !== undefined && !seen.has(up); up = parents.get(up)) {
      if (up === screen) {
        throw new ToolError("validation_failed", `variant_of "${parent}" would create a cycle: it is already a descendant of "${screen}"`);
      }
      seen.add(up);
    }
  }
  return { variant_of: parent, variant_kind: kind };
}

/** Names of the fields this call set, in a fixed order — set_meta answers with these, never the (possibly long) values. */
function updatedFields(input: SetMetaInput, names: Array<keyof SetMetaInput>): string[] {
  return names.filter((name) => input[name] !== undefined);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Short, human-readable target description for the commit message, mirroring set_flow's `${input.node}` pattern. */
function describeTarget(target: SetMetaTarget): string {
  switch (target.kind) {
    case "screen":
      return `screen:${target.screen}`;
    case "mockup":
      return `mockup:${target.mockup}`;
    case "design_system":
      return "design_system";
    case "component":
      return `component:${target.name}`;
    case "pattern":
      return `pattern:${target.name}`;
    case "tag":
      return `tag:${target.tag}`;
  }
}

/**
 * M5 set_meta — the single write tool for the design-system-meta feature:
 * screen notes/tags, design-system idea/decisions, and component/pattern
 * usage guidance. One tool covers all four target kinds rather than four
 * separate tools, since they share identical merge/validate/commit shape.
 */
export async function setMeta(store: Store, input: SetMetaInput): Promise<Record<string, unknown>> {
  const target = input.target;

  if (target.kind !== "screen" && (input.variant_of !== undefined || input.variant_kind !== undefined)) {
    throw new ToolError("validation_failed", "variant_of/variant_kind only apply to screen targets");
  }

  if (input.flow_role !== undefined) {
    if (target.kind !== "screen") {
      throw new ToolError("validation_failed", "flow_role only applies to screen targets");
    }
    if (!FLOW_ROLES.includes(input.flow_role)) {
      throw new ToolError("validation_failed", `flow_role must be one of start, terminal or null, got ${JSON.stringify(input.flow_role)}`);
    }
  }

  if (target.kind === "screen") {
    if (input.idea !== undefined || input.decisions !== undefined || input.usage !== undefined || input.title !== undefined || input.description !== undefined) {
      throw new ToolError("validation_failed", "idea/decisions/usage/title/description only apply to design_system/component/pattern/mockup targets, not screen");
    }
    if (input.notes === undefined && input.tags === undefined && input.variant_of === undefined && input.variant_kind === undefined && input.flow_role === undefined) {
      throw new ToolError("validation_failed", "at least one of notes/tags/variant_of/variant_kind/flow_role is required for target kind \"screen\"");
    }
    if (!(await store.listScreens()).includes(target.screen)) {
      throw new ToolError("not_found", `screen "${target.screen}" was not found`);
    }
    // A tag is a filename now (tags/<tag>.meta.json, CHR-596), so a screen
    // tag has to clear the same bar as a tag target. Unvalidated, a tag like
    // "../../x" would be written happily and then make every later
    // get_screen on this screen fail at the store's path guard.
    for (const tag of input.tags ?? []) assertValidTagName(tag);

    const current = await store.readScreenMeta(target.screen);
    const variant = await resolveVariantMeta(store, target.screen, current, input);
    const role = input.flow_role === undefined ? current.flow_role : ((input.flow_role as ScreenMeta["flow_role"] | null) ?? undefined);
    const meta: ScreenMeta = { notes: input.notes ?? current.notes, tags: input.tags ?? current.tags, ...variant, ...(role ? { flow_role: role } : {}) };
    await store.writeScreenMeta(target.screen, meta);
    const commitResult = await store.commit(`set_meta: ${describeTarget(target)}`);
    const updated = updatedFields(input, ["notes", "tags", "variant_of", "variant_kind", "flow_role"]);
    // `variant_of: null` clears the kind with it, so it reports both.
    if (input.variant_of === null && !updated.includes("variant_kind")) updated.push("variant_kind");
    return { target, updated, ...commitFields(commitResult) };
  }

  if (target.kind === "mockup") {
    if (input.notes !== undefined || input.idea !== undefined || input.decisions !== undefined || input.usage !== undefined) {
      throw new ToolError("validation_failed", "notes/idea/decisions/usage only apply to screen/design_system/component/pattern targets, not mockup");
    }
    if (input.tags === undefined && input.title === undefined && input.description === undefined) {
      throw new ToolError("validation_failed", "at least one of tags/title/description is required for target kind \"mockup\"");
    }
    if (!(await store.listMockups()).includes(target.mockup)) {
      throw new ToolError("not_found", `mockup "${target.mockup}" was not found`);
    }

    const current = await readMockupMetaOrDefault(store, target.mockup);
    const meta: MockupMeta = {
      ...current,
      tags: input.tags ?? current.tags,
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
    };
    await store.writeMockupMeta(target.mockup, meta);
    const commitResult = await store.commit(`set_meta: ${describeTarget(target)}`);
    return { target, updated: updatedFields(input, ["tags", "title", "description"]), ...commitFields(commitResult) };
  }

  if (target.kind === "design_system") {
    if (input.notes !== undefined || input.tags !== undefined || input.usage !== undefined || input.title !== undefined || input.description !== undefined) {
      throw new ToolError("validation_failed", "notes/tags/usage/title/description only apply to screen/component/pattern/mockup targets, not design_system");
    }
    if (input.idea === undefined && input.decisions === undefined) {
      throw new ToolError("validation_failed", "at least one of idea/decisions is required for target kind \"design_system\"");
    }

    const current = await store.readDesignSystemMeta();
    const decisions: DesignDecision[] =
      input.decisions?.map((d) => ({
        id: d.id,
        date: d.date ?? todayIso(),
        title: d.title,
        body: d.body,
        status: d.status ?? "active",
      })) ?? current.decisions;
    const meta = {
      idea: input.idea ?? current.idea,
      decisions,
      component_usage: current.component_usage,
      pattern_usage: current.pattern_usage,
    };
    await store.writeDesignSystemMeta(meta);
    const commitResult = await store.commit(`set_meta: ${describeTarget(target)}`);
    // Decisions are a full replace: the ids (no text) make an accidental wipe visible.
    return {
      target,
      updated: updatedFields(input, ["idea", "decisions"]),
      ...(input.decisions !== undefined ? { decision_ids: meta.decisions.map((d) => d.id) } : {}),
      ...commitFields(commitResult),
    };
  }

  if (target.kind === "component" || target.kind === "pattern") {
    if (input.notes !== undefined || input.tags !== undefined || input.idea !== undefined || input.decisions !== undefined || input.title !== undefined || input.description !== undefined) {
      throw new ToolError("validation_failed", "notes/tags/idea/decisions/title/description only apply to screen/design_system/mockup targets, not component/pattern");
    }
    if (input.usage === undefined) {
      throw new ToolError("validation_failed", `usage is required for target kind "${target.kind}"`);
    }

    const names = target.kind === "component" ? await store.listComponents() : await store.listPatterns();
    if (!names.includes(target.name)) {
      throw new ToolError("not_found", `${target.kind} "${target.name}" was not found`);
    }

    const current = await store.readDesignSystemMeta();
    if (target.kind === "component") {
      current.component_usage[target.name] = input.usage;
    } else {
      current.pattern_usage[target.name] = input.usage;
    }
    await store.writeDesignSystemMeta(current);
    const commitResult = await store.commit(`set_meta: ${describeTarget(target)}`);
    return { target, updated: ["usage"], ...commitFields(commitResult) };
  }

  // target.kind === "tag" — notes only. Deliberately no not_found check: a
  // tag is not an on-disk entity of its own, it exists only because screens
  // (or mockups) carry it, so writing its spec before any screen is tagged
  // yet is a legitimate order, not an error.
  if (
    input.tags !== undefined ||
    input.title !== undefined ||
    input.description !== undefined ||
    input.idea !== undefined ||
    input.decisions !== undefined ||
    input.usage !== undefined
  ) {
    throw new ToolError("validation_failed", "tags/title/description/idea/decisions/usage only apply to screen/mockup/design_system/component/pattern targets, not tag");
  }
  if (input.notes === undefined) {
    throw new ToolError("validation_failed", 'notes is required for target kind "tag"');
  }
  assertValidTagName(target.tag);
  await store.writeTagMeta(target.tag, { notes: input.notes });
  const commitResult = await store.commit(`set_meta: ${describeTarget(target)}`);
  return { target, updated: ["notes"], ...commitFields(commitResult) };
}
