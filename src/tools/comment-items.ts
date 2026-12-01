import type { Store } from "../store/index.js";
import { InvalidFileError, isValidId, type UseCase } from "../usecases/schema.js";
import { ToolError } from "./types.js";

/**
 * Use-case items as comment targets (ADR-013). An item ref is the warning-target
 * grammar of Use-Cases-Spec §6; an anchor is the item itself or, under a case, a
 * step, a branch or the outcome card:
 *
 *   item   := use_case:<id> | persona:<id> | dimension:<id> | constellation:<id>
 *           | entity:<id> | relationship_type:<id> | data_object:<id>
 *   anchor := item | use_case:<id>/<step-id> | use_case:<id>/branch:<id> | use_case:<id>/field:outcome
 */
export const ITEM_KINDS = ["use_case", "persona", "dimension", "constellation", "entity", "relationship_type", "data_object"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

/** What `list_comments` calls `kind`: the item kinds plus the three card types inside a case. */
export const ANCHOR_TYPES = [...ITEM_KINDS, "outcome", "step", "branch"] as const;
export type AnchorType = (typeof ANCHOR_TYPES)[number];

export type ParsedAnchor = { item: string; kind: ItemKind; id: string; type: AnchorType; sub?: string };

export const ITEM_GRAMMAR =
  "use-case anchors are full refs: use_case:<id>, use_case:<id>/<step-id>, use_case:<id>/branch:<branch-id>, use_case:<id>/field:outcome, or persona:<id>, dimension:<id>, constellation:<id>, entity:<id>, relationship_type:<id>, data_object:<id>";

const ITEM_PREFIX_RE = new RegExp(`^(${ITEM_KINDS.join("|")}):`);

/** Whether a string is addressed in the use-case grammar (valid or not) — never a screen, mockup, component or pattern ref. */
export function looksLikeItemRef(ref: string): boolean {
  return ITEM_PREFIX_RE.test(ref);
}

/** `kind:<id>` with a valid kebab-case id, no `/`. */
export function parseItemRef(ref: string): { item: string; kind: ItemKind; id: string } | undefined {
  const colon = ref.indexOf(":");
  if (colon === -1) return undefined;
  const kind = ref.slice(0, colon);
  const id = ref.slice(colon + 1);
  if (!(ITEM_KINDS as readonly string[]).includes(kind) || !isValidId(id)) return undefined;
  return { item: ref, kind: kind as ItemKind, id };
}

export function parseAnchorRef(ref: string): ParsedAnchor | undefined {
  const slash = ref.indexOf("/");
  if (slash === -1) {
    const item = parseItemRef(ref);
    return item ? { ...item, type: item.kind } : undefined;
  }
  const item = parseItemRef(ref.slice(0, slash));
  if (!item || item.kind !== "use_case") return undefined;
  const rest = ref.slice(slash + 1);
  if (rest === "field:outcome") return { ...item, type: "outcome" };
  if (rest.startsWith("branch:")) {
    const sub = rest.slice("branch:".length);
    return isValidId(sub) ? { ...item, type: "branch", sub } : undefined;
  }
  return isValidId(rest) ? { ...item, type: "step", sub: rest } : undefined;
}

/** The anchor type of a stored `node_id` (never null on an item thread). */
export function anchorTypeOf(nodeId: string | null): AnchorType | undefined {
  return nodeId === null ? undefined : parseAnchorRef(nodeId)?.type;
}

/** Whether a stored line's `item` / `node_id` pair is valid (reader rule of ADR-013 decision 6). */
export function isValidItemLine(item: unknown, nodeId: unknown): boolean {
  if (typeof item !== "string" || typeof nodeId !== "string" || parseItemRef(item) === undefined) return false;
  return parseAnchorRef(nodeId) !== undefined && (nodeId === item || nodeId.startsWith(`${item}/`));
}

export type AnchorState = { state: "attached" | "detached" } | { state: "unreadable"; error: string };

type Loaded<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Checks anchors against `usecases/`, reading each file at most once per
 * instance — so one request (list, create, reanchor) reads only the files the
 * threads it touches name. An entry skipped as invalid counts as absent; a file
 * that exists but cannot be read is `unreadable`, which never detaches.
 */
export class ItemReader {
  private readonly cache = new Map<string, Promise<Loaded<unknown>>>();

  constructor(private readonly store: Store) {}

  private load<T>(key: string, read: () => Promise<T>): Promise<Loaded<T>> {
    let cached = this.cache.get(key) as Promise<Loaded<T>> | undefined;
    if (!cached) {
      cached = read().then(
        (value): Loaded<T> => ({ ok: true, value }),
        (err: unknown): Loaded<T> => {
          if (err instanceof InvalidFileError) return { ok: false, error: err.message };
          throw err;
        },
      );
      this.cache.set(key, cached);
    }
    return cached;
  }

  private loadCase(id: string): Promise<Loaded<UseCase | undefined>> {
    return this.load(`case:${id}`, async () => {
      try {
        return await this.store.readUseCase(id);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw err;
      }
    });
  }

  private poolIds(kind: Exclude<ItemKind, "use_case">): Promise<Loaded<Set<string>>> {
    const file = kind === "persona" || kind === "dimension" ? "personas" : kind === "data_object" ? "data-objects" : "world";
    return this.load(`${file}:${kind}`, async () => {
      if (file === "personas") {
        const { pool } = await this.store.readPersonaPoolLenient();
        return new Set((kind === "persona" ? pool.personas : pool.dimensions).map((e) => e.id));
      }
      if (file === "data-objects") return new Set((await this.store.readDataObjectsLenient()).objects.map((o) => o.id));
      const { world } = await this.store.readWorldLenient();
      const list = kind === "entity" ? world.entities : kind === "constellation" ? world.constellations : world.relationship_types;
      return new Set(list.map((e) => e.id));
    });
  }

  async check(anchor: ParsedAnchor): Promise<AnchorState> {
    if (anchor.kind !== "use_case") {
      const ids = await this.poolIds(anchor.kind);
      if (!ids.ok) return { state: "unreadable", error: ids.error };
      return { state: ids.value.has(anchor.id) ? "attached" : "detached" };
    }
    const loaded = await this.loadCase(anchor.id);
    if (!loaded.ok) return { state: "unreadable", error: loaded.error };
    const useCase = loaded.value;
    if (useCase === undefined) return { state: "detached" };
    if (anchor.type === "step") return { state: stepIds(useCase).has(anchor.sub!) ? "attached" : "detached" };
    if (anchor.type === "branch") return { state: branchIds(useCase).has(anchor.sub!) ? "attached" : "detached" };
    return { state: "attached" };
  }
}

/** Every step id of the case file: main flow, branches, and steps a variant op writes. One namespace. */
function stepIds(useCase: UseCase): Set<string> {
  const ids = new Set<string>();
  for (const step of useCase.steps) ids.add(step.id);
  for (const branch of useCase.branches ?? []) for (const step of branch.steps) ids.add(step.id);
  for (const variant of useCase.variants ?? []) {
    for (const op of variant.steps ?? []) {
      switch (op.op) {
        case "replace":
        case "insert_after":
        case "append":
          ids.add(op.step.id);
          break;
        case "add_branch":
        case "replace_branch":
          for (const step of op.branch.steps) ids.add(step.id);
          break;
        case "remove":
        case "remove_branch":
          break;
      }
    }
  }
  return ids;
}

/** Every branch id of the case file: the base, and a variant's add_branch / replace_branch. */
function branchIds(useCase: UseCase): Set<string> {
  const ids = new Set<string>((useCase.branches ?? []).map((b) => b.id));
  for (const variant of useCase.variants ?? []) {
    for (const op of variant.steps ?? []) if (op.op === "add_branch" || op.op === "replace_branch") ids.add(op.branch.id);
  }
  return ids;
}

function notFoundMessage(anchor: ParsedAnchor): string {
  const label = anchor.kind.replace("_", " ");
  if (anchor.type === "step") return `step "${anchor.sub}" was not found in use case "${anchor.id}"`;
  if (anchor.type === "branch") return `branch "${anchor.sub}" was not found in use case "${anchor.id}"`;
  return `${label} "${anchor.id}" was not found`;
}

/**
 * The one resolver for use-case anchors (ADR-013), used by `create_comment`,
 * `reply_comment` `reanchor` and `POST /api/comments`. `item` is the thread's
 * target; without it (a re-anchor) it is derived from the full anchor ref.
 * A node equal to the item, or under it, is required; `node` left out means
 * the item itself. Refusals: `validation_failed` (grammar), `not_found` (the
 * anchor does not resolve), `invalid_state` (the file exists but cannot be read).
 */
export async function resolveItemAnchor(store: Store, input: { item?: string; node?: string | null }, reader: ItemReader = new ItemReader(store)): Promise<{ item: string; node_id: string }> {
  let item = input.item;
  if (item !== undefined && parseItemRef(item) === undefined) {
    throw new ToolError("validation_failed", `"${item}" is not a use-case item ref — item is one of use_case:<id>, persona:<id>, dimension:<id>, constellation:<id>, entity:<id>, relationship_type:<id>, data_object:<id>`);
  }
  const node = input.node ?? item;
  if (node === undefined) throw new ToolError("validation_failed", `a use-case anchor is needed — ${ITEM_GRAMMAR}`);
  const anchor = parseAnchorRef(node);
  if (!anchor) throw new ToolError("validation_failed", `"${node}" is not a use-case anchor — ${ITEM_GRAMMAR}`);
  if (item === undefined) item = anchor.item;
  else if (node !== item && !node.startsWith(`${item}/`)) {
    throw new ToolError("validation_failed", `node "${node}" is neither the item "${item}" nor under it`);
  }
  const result = await reader.check(anchor);
  if (result.state === "unreadable") throw new ToolError("invalid_state", result.error);
  if (result.state === "detached") throw new ToolError("not_found", notFoundMessage(anchor));
  return { item, node_id: node };
}
