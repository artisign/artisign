// The branch of the open project (CHR-1526, ADR-017 §4 and §6): the one place that reads about it, for the Changed tab, its
// footer and the branch menu alike. Whose branch it is and what the branch list says comes from `list_repos {recent}`, what it
// changed from `get_branch_diff {compare: "default"}`. Never more than one call in flight, none while the tab is hidden, and
// every answer belongs to the project it was asked for. No periodic calls: the open project's file events, the own commit,
// push and fetch, a reconnect and the tab coming back ask again.

import { callTool } from "./workspace-api.js";
import { inside } from "./workspace-data.js";
import { isDefaultBranch, screenPathNames } from "./opened-branch-model.js";

const ALL = 5000;
const DEBOUNCE = 400;

const firstLine = (message) => String(message ?? "").split("\n")[0];
const slashed = (path) => path.replace(/\\/g, "/");

/** The folder of the project inside the worktree, `.` for the worktree itself. */
const dirIn = (root, worktree) => slashed(root).slice(slashed(worktree).replace(/\/+$/, "").length + 1) || ".";

/** The branch a workspace folder is named after (`/` is `%2F`, `%` is `%25`). */
const branchOfFolder = (folder) => folder.replace(/%2F/g, "/").replace(/%25/g, "%");

/**
 * The branch whose worktree holds the project: from the rows, or, when its repository cannot be read, from the warning.
 * @returns {{ repo: string, branch: string, dir: string, worktree: string } | null}
 */
function findOwner(root, data) {
  const rows = (data.recent ?? []).filter((r) => r.worktree && inside(root, r.worktree));
  const row = rows.sort((a, b) => b.worktree.length - a.worktree.length)[0];
  if (row) return { repo: row.repo, branch: row.branch, dir: dirIn(root, row.worktree), worktree: row.worktree };
  for (const w of data.warnings ?? []) {
    if (w.kind !== "repo_unreadable" || !w.repo) continue;
    const base = `${data.workspace_root}/${w.repo}`;
    if (!inside(root, base)) continue;
    const folder = slashed(root).slice(slashed(base).length + 1).split("/")[0];
    if (!folder) continue;
    const worktree = `${base}/${folder}`;
    return { repo: w.repo, branch: branchOfFolder(folder), dir: dirIn(root, worktree), worktree };
  }
  return null;
}

const NO_COMPARE = { status: "loading", data: null, error: null, uncommitted: new Set() };

/**
 * @typedef {{
 *   root: string | null,
 *   owner: { repo: string, branch: string, dir: string, worktree: string } | null,
 *   repo: any, row: any, rows: any[], warnings: any[], workspaceRoot: string,
 *   unreadable: string | null, failed: string | null,
 *   compare: { status: "loading" | "ready" | "error", data: any, error: any, uncommitted: Set<string> },
 * }} OpenedState
 */

/**
 * @param {{ onState: (state: OpenedState) => void, visible?: () => boolean }} options
 */
export function createOpenedBranch({ onState, visible = () => document.visibilityState !== "hidden" }) {
  const empty = (root) => ({ root, owner: null, repo: null, row: null, rows: [], warnings: [], workspaceRoot: "", unreadable: null, failed: null, fetchError: null, compare: NO_COMPARE });
  /** @type {OpenedState} */ let state = empty(null);
  /** Counts the projects: an answer for an earlier one is dropped. */
  let generation = 0;
  const wanted = { rows: false, compare: false };
  /** A fetch takes up to two minutes: it runs beside the queue, so that nothing else waits for it. */
  let fetching = false;
  /** The project had a branch and has none now (a detached HEAD, for one): file changes keep looking for it. */
  let lost = false;
  /** @type {(() => void)[]} waiting for the next read of the branch list */ let waiters = [];
  let running = false;
  /** @type {ReturnType<typeof setTimeout> | null} */ let debounce = null;

  const emit = (patch) => {
    state = { ...state, ...patch };
    onState(state);
  };

  /** No branch is checked out where the project is: nothing names one any more. */
  function drop() {
    lost ||= !!state.owner;
    emit(empty(state.root));
  }

  async function readRows() {
    const gen = generation;
    const resolve = waiters;
    waiters = [];
    const done = () => resolve.forEach((fn) => fn());
    const input = state.owner ? { repo: state.owner.repo, recent: ALL } : { recent: ALL };
    const res = await callTool("list_repos", input);
    if (gen !== generation) return done();
    if (!res.ok) {
      if (res.error.reason === "repo_not_found" || res.error.reason === "workspace_root_invalid") drop();
      else emit({ failed: firstLine(res.error.message) });
      return done();
    }
    const data = res.data;
    const current = state.owner;
    const entry = current ? data.repos?.find((r) => r.repo === current.repo) : null;
    const warned = current ? data.warnings?.find((w) => (w.kind === "repo_unreadable" || w.kind === "external_unreadable") && w.repo === current.repo) : null;
    // The repository could not be read this time, a timeout for example: what was known stays, and the reason is said.
    if (current && !entry && warned) {
      emit({ unreadable: firstLine(warned.message), failed: null });
      return done();
    }
    const owner = findOwner(state.root, data);
    if (!owner) {
      drop();
      return done();
    }
    const moved = !current || current.repo !== owner.repo || current.branch !== owner.branch;
    const rows = (data.recent ?? []).filter((r) => r.repo === owner.repo);
    const reason = data.warnings?.find((w) => (w.kind === "repo_unreadable" || w.kind === "external_unreadable") && w.repo === owner.repo);
    lost = false;
    if (moved) wanted.compare = true;
    // Readable again: a comparison that failed, or that is from before, is asked for again.
    // Not after `worktree_not_found`: that failure is what asked for this read, and asking again would not end.
    else if (!reason && ((state.compare.status === "error" && state.compare.error?.reason !== "worktree_not_found") || state.unreadable || state.failed)) wanted.compare = true;
    const row = rows.find((r) => r.branch === owner.branch) ?? null;
    // The list knows something the comparison on display does not: compare again (a compare asks for rows only when its own answer changed, so this ends).
    const known = state.compare.data;
    if (!moved && row && known && row.uncommitted !== null && (row.uncommitted !== known.uncommitted_files || row.ahead !== known.ahead)) wanted.compare = true;
    emit({
      owner,
      repo: data.repos?.find((r) => r.repo === owner.repo) ?? null,
      row,
      rows,
      warnings: (data.warnings ?? []).filter((w) => w.repo === owner.repo),
      workspaceRoot: data.workspace_root,
      unreadable: reason ? firstLine(reason.message) : null,
      failed: null,
      ...(moved ? { compare: NO_COMPARE, fetchError: null } : {}),
    });
    done();
  }

  /** The order of the screens needs to know which are not committed; the comparison does not say, the file list does. */
  async function uncommittedNames(owner, data) {
    const screens = data.items.filter((i) => i.project === owner.dir && (i.kind === "screen" || i.kind === "mockup") && i.status !== "deleted");
    if (data.uncommitted_files === 0 || screens.length < 2) return new Set();
    const res = await callTool("get_branch_diff", { repo: owner.repo, branch: owner.branch });
    return res.ok ? screenPathNames(res.data.uncommitted, owner.dir) : state.compare.uncommitted;
  }

  async function readCompare() {
    const gen = generation;
    const owner = state.owner;
    // The default branch is what the others are compared with: there is nothing to ask for it.
    if (!owner || isDefaultBranch(state)) return;
    const same = () => gen === generation && state.owner?.repo === owner.repo && state.owner?.branch === owner.branch;
    const res = await callTool("get_branch_diff", { repo: owner.repo, branch: owner.branch, compare: "default" });
    if (!same()) return;
    if (!res.ok) {
      // Another branch, or none (a detached HEAD), may be checked out there now, by `git switch` in a checkout of the person: the branch list says which.
      if (res.error.reason === "worktree_not_found" || res.error.reason === "repo_not_found") wanted.rows = true;
      emit({ compare: { status: "error", data: null, error: res.error, uncommitted: new Set() } });
      return;
    }
    const uncommitted = await uncommittedNames(owner, res.data);
    if (!same()) return;
    const before = state.compare.data;
    // The commits moved, by an agent or in a terminal: the branch list knows whether origin has them.
    if (before && (before.head !== res.data.head || before.ahead !== res.data.ahead || before.behind !== res.data.behind)) wanted.rows = true;
    // It can be read again: the branch list, which said otherwise, is read too.
    if (state.unreadable || state.failed) wanted.rows = true;
    emit({ compare: { status: "ready", data: res.data, error: null, uncommitted } });
  }

  async function pump() {
    if (running) return;
    running = true;
    try {
      while (state.root && visible() && (wanted.rows || wanted.compare)) {
        if (wanted.rows) {
          wanted.rows = false;
          await readRows();
        } else {
          wanted.compare = false;
          await readCompare();
        }
      }
    } finally {
      running = false;
    }
  }

  function ask({ rows = false, compare = false } = {}) {
    if (!state.root) return;
    wanted.rows ||= rows;
    wanted.compare ||= compare;
    void pump();
  }

  /** Reads the branch list again; resolves when that answer is in. */
  function refreshRows() {
    if (!state.root) return Promise.resolve();
    return new Promise((resolve) => {
      waiters.push(() => resolve(undefined));
      ask({ rows: true });
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (visible()) ask({ rows: true, compare: !!state.owner });
  });

  return {
    state: () => state,
    /** Another project is open in the tab (or none). */
    setProject(root) {
      if (root === state.root) return ask({ rows: true });
      generation++;
      if (debounce !== null) clearTimeout(debounce);
      wanted.rows = wanted.compare = false;
      fetching = false;
      lost = false;
      waiters.forEach((fn) => fn());
      waiters = [];
      emit(empty(root));
      return root ? refreshRows() : Promise.resolve();
    },
    /** A file of the open project changed: compare again, once for a burst of events. The default branch is compared with nothing: its row says what is new. */
    changed() {
      if (!state.owner && !lost) return;
      if (debounce !== null) clearTimeout(debounce);
      debounce = setTimeout(() => ask(!state.owner || isDefaultBranch(state) ? { rows: true } : { compare: true }), DEBOUNCE);
    },
    /** After a commit, push or fetch, an agent's write or a reconnect. */
    reload: () => ask({ rows: true, compare: !!state.owner }),
    refreshRows,
    /** Try again of the Changed tab; with `fetch` origin is asked first. */
    async retry({ fetch = false } = {}) {
      const owner = state.owner;
      if (!owner) return refreshRows();
      if (fetching) return;
      emit({ compare: NO_COMPARE, fetchError: null });
      if (fetch) {
        const gen = generation;
        fetching = true;
        const res = await callTool("list_repos", { repo: owner.repo, recent: ALL, fetch: true });
        if (gen !== generation) return;
        fetching = false;
        const failure = res.ok ? res.data.warnings?.find((w) => w.kind === "fetch_failed") : res.error;
        // A warning of a fetch names no repository: it is the one asked for.
        if (failure) emit({ fetchError: firstLine(failure.message) });
      }
      wanted.compare = true;
      return refreshRows();
    },
  };
}
