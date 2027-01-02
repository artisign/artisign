import type { CommitResult } from "../store/index.js";
import type { Workspace } from "../workspace/types.js";
import type { AgentPresence } from "../daemon/presence.js";

export type View = "summary" | "tree" | "full";
export type ResponseMode = "summary" | "diff" | "full";

export type WarningKind =
  | "drift"
  | "ambiguous_ref"
  | "unknown_ref"
  | "orphan_flow"
  | "lock_contention"
  | "suspicious_attr"
  | "dangling_flow"
  // A flow written by write_html / patch_html / set_flow names a screen or node that does not exist (yet). Advisory: the edge is kept.
  | "unknown_flow_target"
  | "load_failed"
  // A definition write touched a node with no explicit `id` in source
  // (ADR-004 §3). Deliberately its own kind, not folded into
  // `suspicious_attr`: the signal exists to be acted on programmatically
  // (add an explicit id), and reusing a free-text kind would cost `kind`
  // its discriminating power. Warns, never blocks — most definition nodes
  // are never individually addressed again, so blocking every write on
  // every un-ided node would punish the common case to guard the rare one.
  | "missing_id"
  // An ad-hoc, visually styled element this write just touched already
  // matches (byte-for-byte after normalization) a style on ≥1 other screen,
  // or a component's default-variant root (CHR-635). Its own kind, not
  // folded into `drift`: `drift` is about a *value* matching a known
  // *token*, this is about a whole *style block* matching another *element*
  // — different data, different remedy (`$<component>` vs. a promote call
  // vs. a token ref). Advisory only, never blocks a write.
  | "repeated_pattern"
  // promote_mockup restructured or dropped mockup markup so it fits a
  // screen's single-root rule; the screen no longer mirrors the mockup file.
  | "mockup_normalized"
  // set_use_cases recorded a validation result against a fingerprint that is not the current one (ADR-019 §11).
  | "spec_changed"
  // delete_entity removed a screen another screen names in `data-backdrop`
  // (ADR-008). The dependent keeps its attribute as written — nothing is
  // repaired — so, like `dangling_flow`, it is reported once per dependent.
  | "dangling_backdrop"
  // An overlay variant with no `data-backdrop` repeats most of its parent's
  // content (CHR-938): it should name the parent as backdrop and keep only
  // the sheet. Advisory only, never blocks a write.
  | "backdrop_candidate"
  // Use cases: advisory only, never blocks a write.
  // A reference to a persona / data object / dimension / dimension value that
  // does not exist (yet), an example field the data object does not declare,
  // a variant op whose step the flow does not have, a step mapped to a screen
  // or node that no longer exists (mappings are never rewritten), a delete
  // that leaves references behind, and a case file that failed to load.
  | "unknown_persona"
  | "unknown_data_object"
  | "unknown_data_field"
  // An example value (input/output example, step data before/after) that does not fit its data-object field's type or enum values.
  | "invalid_example_value"
  | "unknown_dimension"
  | "unknown_trait_value"
  | "variant_step_missing"
  | "mapping_stale"
  // An element mapping onto a generated node id (n<counter>): a position, not an identity — it can silently point at another element after a rewrite.
  | "mapping_unstable"
  | "mapping_removed"
  // A rewritten case dropped stored ids from its steps, branches or variants list (the list is replaced as a whole).
  | "items_removed"
  | "duplicate_step_id"
  | "duplicate_branch_id"
  | "branch_empty"
  | "branch_from_missing"
  | "branch_rejoin_missing"
  | "dangling_reference"
  | "invalid_file"
  // A persona and a main entity share an id; references to it resolve to the persona.
  | "ambiguous_id"
  // A variant's `actors` map would turn the inherited trigger actor into `system`; a trigger actor is a persona, so it is not applied.
  | "variant_actor_invalid"
  // A variant unsets a state entry the base case does not have.
  | "variant_state_missing"
  // World consistency (ADR-011, spec §6): never blocking.
  | "unknown_participant"
  | "unknown_relationship_type"
  | "unknown_constellation"
  | "self_relationship"
  | "duplicate_relationship"
  | "trait_conflict"
  | "entity_unrelated"
  | "entity_as_actor"
  | "outside_constellation"
  | "state_value_mismatch"
  // generate_personas stopped at its work budget: the result is a prefix of the full expansion.
  | "partial_result"
  // Workspace tools (ADR-015): a fetch that failed (the last known state is returned) and a worktree with changes that a push does not carry.
  | "fetch_failed"
  | "uncommitted_changes"
  | "external_unreadable"
  // list_repos {recent} (ADR-017): a repository or worktree that cannot be read; the rest is still listed.
  | "repo_unreadable"
  | "worktree_unreadable"
  // set_use_cases (ADR-019): an acknowledged id that no finding has at the moment, and a write whose findings could not be computed.
  | "unknown_finding"
  | "analysis_failed";

export type Warning = {
  kind: WarningKind;
  target?: string;
  message: string;
  suggestion?: string;
};

export type ToolErrorCode = "not_found" | "validation_failed" | "conflict" | "invalid_state" | "io_error" | "git_error" | "has_variants";

/** The Board's shared filter/pinned-screens state (CHR-624/ADR-005) — daemon memory only, per project. */
export type BoardState = { filter: string | null; pinned: string[]; expanded: string[] };

/** `filter: undefined` = unchanged, `null` = clear. `pins` / `expanded`: `undefined` = unchanged. */
export type BoardStatePatch = {
  filter?: string | null;
  pins?: { op: "add" | "remove" | "set"; screens: string[] } | { op: "clear" };
  expanded?: { op: "add" | "remove" | "set"; screens: string[] } | { op: "clear" };
};

/**
 * The tools layer's own view onto the daemon's per-project board state
 * (CHR-624/ADR-005) — the interface `set_board_state` (the only handler
 * that touches it) is written against. The concrete object is composed
 * fresh per request in `src/http/server.ts`, from the resolved project's
 * `ProjectHandle.boardState` + `sseHub`: `setBoardState`/`pruneScreen`
 * apply the patch and, only if it actually changed something, broadcast a
 * `board_state` SSE event — the one place a mutation and its broadcast
 * happen together. Absent for the stdio transport, which has no daemon
 * state to hold this in at all.
 */
export type ViewState = {
  getBoardState(): BoardState;
  setBoardState(patch: BoardStatePatch): BoardState;
  pruneScreen(name: string): void;
};

/**
 * Extra, optional context threaded into a tool handler alongside `(store,
 * input)` — used by tools that need daemon-level capabilities no single
 * project's `Store` can provide. `init_project` registers the newly
 * scaffolded project with the daemon's `ProjectRegistry` so it shows up
 * without a restart; `delete_entity` (screens) and `set_board_state` use
 * `viewState` to keep the Board's pinned-screen set in sync. Present for
 * MCP/HTTP requests served by the daemon; absent for the stdio server,
 * which has no registry and no board state — those tools degrade
 * accordingly (init_project: scaffold-only, no auto-open; delete_entity:
 * no pin to prune since nothing holds one; set_board_state: reports
 * `invalid_state` rather than silently pretending to hold state it can't).
 * `source` names which door a request came through — `"agent"` for `/mcp`,
 * `"human"` for `POST /api/tools/<name>` — and is set by the route that
 * builds the context. `set_board_state` reads it to tag its broadcast, and the
 * use-case writes (`set_use_cases`, `generate_personas`, `delete_entity` on a
 * use-case kind) read it to decide how to commit; the activity sink (CHR-630)
 * stays a separate parameter.
 */
export type ToolHandlerContext = {
  openProject?: (dir: string) => Promise<unknown>;
  listProjects?: () => Promise<{ name: string; root: string; open: boolean }[]>;
  /** The Folders set (roots of open projects and of every known project that still exists); the workspace uses it to detect external repositories (ADR-016 §2, ADR-018 §4). */
  listFolderRoots?: () => Promise<string[]>;
  /** Read-only snapshot of the daemon-level agent presence, with `active` (ADR-016 §6); `list_repos` carries it. Recording is not reachable from a handler. */
  listAgents?: () => AgentPresence[];
  viewState?: ViewState;
  source?: "agent" | "human";
  /** The connected MCP client's name — the default agent identity on comments (CHR-1254). */
  clientName?: string;
  /** The daemon's workspace service (ADR-015); resolved once at daemon start. Absent for the stdio server, where the tools resolve the root per call. */
  workspace?: Workspace;
};

/** Thrown by a single-resource tool (get_*) when the target doesn't exist or input is invalid. */
export class ToolError extends Error {
  readonly code: ToolErrorCode;
  /** Optional snake_case detail under a `code` (ADR-015 §11), serialised as `reason` by MCP and `/api/tools`. */
  readonly reason?: string;

  constructor(code: ToolErrorCode, message: string, reason?: string) {
    super(message);
    this.code = code;
    if (reason !== undefined) this.reason = reason;
  }
}

export type FlowEventName = "tap" | "hover" | "longpress" | "swipe-left" | "swipe-right";

/** The tool-layer (agent-facing) Flow shape — mirrors a line in flows.json, per Tool-Palette-Schemas. */
export type PublicFlow = {
  from: string; // node_ref
  event: FlowEventName;
  to: string; // screen name, or node_ref when to_kind="node"
  to_kind: "screen" | "node";
};

export type CommentStatus = "open" | "resolved";
export type CommentAuthor = "human" | "agent";

/** A comment names a screen, one variant of a mockup (CHR-1262, ADR-012), or a use-case item (ADR-013). */
export type PublicCommentTarget = { screen: string } | { mockup: string; variant: string } | { item: string };

export type PublicComment = PublicCommentTarget & {
  id: string;
  parent_id: string | null;
  node: string | null;
  author: CommentAuthor;
  /** The agent's name on agent-authored comments (CHR-1249). */
  agent?: string;
  body: string;
  status: CommentStatus;
  /** On a root only: its anchor node no longer exists (CHR-1249). */
  detached?: boolean;
  reply_count: number;
  created_at: string;
};

export type Predicate =
  | { kind: "style_ref"; ref_path: string }
  | { kind: "component_ref"; component_name: string }
  | { kind: "variant"; variant: string }
  | { kind: "has_comments" }
  | { kind: "text_match"; pattern: string }
  | { kind: "has_flow" };

// A nested member can be `null` to delete it.
export type TokenValue = string | number | { [key: string]: TokenValue | null };

/**
 * `patch_html`'s `set_attr` operation refuses to touch a ref-bearing or
 * identity attribute — shared by `writes.ts` (screens) and
 * `definition-patch.ts` (component/pattern definitions, ADR-004 §2), same
 * policy either way.
 */
export const RESERVED_SET_ATTR_NAMES = new Set(["class", "style", "id", "data-node-id", "data-variant", "data-flow-target", "data-flow-trigger"]);

export function reservedSetAttrMessage(name: string, onFill = false): string {
  if (name === "data-flow-target" || name === "data-flow-trigger") {
    if (onFill) return `"${name}" on a slot fill cannot be set with set_attr or set_flow — replace the fill (patch_html replace) or use write_html`;
    return `"${name}" is ref-bearing — use set_flow instead`;
  }
  if (name === "id" || name === "data-node-id") {
    return `"${name}" is a stable node id — it cannot be changed`;
  }
  return `"${name}" is ref-bearing — use update_refs instead${onFill ? " (it takes a fill element with an authored id as <screen>.<id>)" : ""}`;
}

/** Every write response spreads this — `commit_skipped_reason` is present only when `sha` is `null`. */
export function commitFields(result: CommitResult): { commit: string | null; commit_skipped_reason?: CommitResult["skipped_reason"] } {
  if (result.skipped_reason === undefined) return { commit: result.sha };
  return { commit: result.sha, commit_skipped_reason: result.skipped_reason };
}
