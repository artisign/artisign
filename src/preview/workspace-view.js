// The workspace (CHR-1521, design `workspace-view`, tag note chr-1514): one click from any view to every project. Two columns:
// Projects (Recently changed, repositories, folders, agents) and the content — the branches that changed last, one repository's
// branches, or one folder's projects. Data comes from `list_repos {recent}` (ADR-017 §4) and the daemon's presence; the rules
// of what a row says are workspace-list.js, the rows are workspace-rows.js. One click opens a branch: a branch without a
// worktree gets its folder first (`open_branch`), without a question.

import { h, icon } from "./usecases-dom.js";
import { handleListArrowKeys } from "./menu-keys.js";
import { callTool } from "./workspace-api.js";
import { createWorkspaceDialogs, notice, problemNotice, problemParts } from "./workspace-dialogs.js";
import { createProjectDialog } from "./workspace-project-dialog.js";
import { baseOf, fetchRefused, folderInBranch, folderLabel, folderUnreadable, isExternal, openBranchProblem, parentOf, repoName, samePath, shortenHome } from "./workspace-data.js";
import { createWorkspaceAgents, inBranch, inFolder } from "./workspace-agents.js";
import { createChangesPanel } from "./workspace-changes.js";
import { displayName, groupOf, partitionRepo, projectNotes, sharedPrefix, timeAgo, timeLabel, RECENT_MS, UNKNOWN_CHANGES } from "./workspace-list.js";
import { createCodeField } from "./clipboard.js";
import { rowEl, rowSignature, skeletonRow, trayEl, reconcile } from "./workspace-rows.js";
import { createWorkspaceSidebar } from "./workspace-sidebar.js";
import { createRowMenu } from "./workspace-menu.js";
import { createRefreshLoop } from "./workspace-refresh.js";

/** How many branches "Recently changed" asks for; a repository and a search ask for all of them. */
const RECENT_COUNT = 200;
const ALL_COUNT = 5000;
/** A wait shorter than this shows neither "Opening…" nor skeleton rows. */
const SLOW_MS = 300;

/**
 * @param {{
 *   rootEl: HTMLElement,
 *   home?: () => string,
 *   openProject: (dir: string) => Promise<{ ok: true, apply?: () => Promise<unknown> } | { ok: false, message: string }>,
 *   initProject: (dir: string, name: string, options?: { git?: boolean }) => Promise<{ ok: true, apply?: () => Promise<unknown> } | { ok: false, status?: number, message: string }>,
 *   onAddFolder: () => void,
 *   onOpened: () => void,
 *   onWorktreeChanged?: () => void,
 *   onShownChange?: (shown: boolean) => void,
 *   canLeave?: () => boolean,
 *   onLeft?: () => void,
 *   now?: () => number,
 * }} options `canLeave`: whether there is a project to go back to (Esc)
 */
export function createWorkspaceView({ rootEl, home = () => "", openProject, initProject, onAddFolder, onOpened, onWorktreeChanged = () => {}, onReviewLeft = () => {}, onShownChange = () => {}, canLeave = () => true, onLeft = () => {}, now = () => Date.now() }) {
  const $ = (id) => /** @type {HTMLElement} */ (rootEl.querySelector(`#${id}`));
  const titleEl = $("ws-main-title");
  const subEl = $("ws-main-sub");
  const chipEl = $("ws-checkout-chip");
  const findEl = $("ws-find");
  const searchInput = /** @type {HTMLInputElement} */ ($("ws-search"));
  const searchClear = $("ws-search-clear");
  const refreshBtn = /** @type {HTMLButtonElement} */ ($("ws-refresh"));
  const statusEl = $("ws-status");
  const noticesEl = $("ws-notices");
  const contentEl = $("ws-content");
  const footNoteEl = $("ws-foot-note");
  const blankEl = $("ws-blank");
  const rootPathEl = $("ws-root-path");
  const changesCol = $("ws-col-changes");
  const diffCol = $("ws-col-diff");
  const reposCol = $("ws-col-repos");
  const mainCol = $("ws-main");

  /** The last answer of each kind; reopening shows it at once while the next one is read. */
  let meta = /** @type {{ root: string, repos: any[], folders: { project: string, changed_at: string | null }[], warnings: any[] } | null} */ (null);
  let recentRows = /** @type {any[] | null} */ (null);
  const repoCache = /** @type {Map<string, { rows: any[], warnings: any[] }>} */ (new Map());
  let searchRows = /** @type {any[] | null} */ (null);
  let query = "";
  /** @type {{ type: "recent" } | { type: "repo", repo: string } | { type: "folder", path: string }} */ let selected = { type: "recent" };
  /** @type {string | null} */ let rootError = null;
  /** @type {string | null} */ let loadError = null;
  /** @type {Set<string>} */ const fetching = new Set();
  /** @type {Map<string, string>} repository → message of its last failed fetch */ const fetchFailures = new Map();
  /** @type {{ repo: string, title: string, detail: string, message: string } | null} */ let fetchRefusal = null;
  const olderOpen = new Set();
  /** @type {{ key: string, kind: "projects" | "create" | "failed" | "hint", [extra: string]: any } | null} */ let tray = null;
  /** @type {Set<string>} */ const openingKeys = new Set();
  /** @type {Set<string>} */ const openingShown = new Set();
  /** @type {string | symbol} */ let latestOpen = "";
  /** Opens run one after the other, so that the last click is the one that stays. */
  let opening = Promise.resolve();
  /** @type {string | null} */ let searchError = null;
  /** Counts the searches: an answer of an earlier one is dropped. */
  let searchRun = 0;
  let searching = false;
  /** Something was written, fetched or opened since the search was read: it is read once more. */
  let searchStale = false;
  let countsStale = false;
  /** Opens that failed after something else was clicked or the view was left: named above the list, until dismissed. */
  /** @type {Map<string, { title: string, message?: string, detail?: string, next?: string }>} */ const openFailures = new Map();
  /** The selection the list shows: while it stays, a render keeps the scroll position. */
  let renderedView = "";
  /** The row whose menu was open when its "…" was pressed: the light dismiss has closed it before the click. */
  let menuPressed = "";
  let slow = false;
  /** @type {ReturnType<typeof setTimeout> | null} */ let slowTimer = null;
  let shown = false;
  let inChanges = false;
  /** @type {{ repo: string, branch: string } | null} */ let changesFor = null;
  let focusWanted = false;
  /** The code review was opened from the project view: Back goes there, not to the branches. */
  let reviewForProject = false;
  /** @type {{ repo: string, branch: string } | null} a branch another view asked to see */ let revealWanted = null;
  let lastWrite = 0;

  const narrow = window.matchMedia?.("(max-width: 1100px)");
  const agents = createWorkspaceAgents();
  /** @type {ReturnType<typeof setTimeout> | null} */ let agentTimer = null;
  const sidebar = createWorkspaceSidebar({
    listEl: $("ws-repo-list"),
    agentListEl: $("ws-agent-list"),
    agentCountEl: $("ws-agents-count"),
    agentEmptyEl: $("ws-agents-empty"),
    onClone: () => {
      supersede();
      dialogs.clone.open();
    },
    onAddFolder: () => onAddFolder(),
  });
  const menu = createRowMenu($("ws-row-menu"), { onClose: () => renderThenAsk() });

  const changes = createChangesPanel({
    colEl: changesCol,
    diffEl: diffCol,
    onBack: () => backFromReview(),
    onCommit: () => changesFor && void withBranch(changesFor.repo, changesFor.branch, openCommitDialog),
    onPush: () => changesFor && void withBranch(changesFor.repo, changesFor.branch, openPushDialog),
  });

  const dialogs = createWorkspaceDialogs({
    workspaceRoot: () => meta?.root ?? null,
    repos: () => meta?.repos ?? [],
    readRepo: (id) => readOne(id),
    onOpenBranch: (repo, branch) => void openFromMenu(repo, branch),
    onCloned: (data, watched) => {
      if (watched) select({ type: "repo", repo: data.repo });
      void refresh();
    },
    onBranchCreated: (data, repo, watched) => {
      if (data.warnings?.some((w) => w.kind === "fetch_failed")) fetchFailures.set(repo, data.warnings.find((w) => w.kind === "fetch_failed").message);
      searchStale = true;
      // The dialog was closed before the answer: the branch exists, but nothing moves.
      if (!watched) return void refresh().then(render);
      // A new branch opens at once; without a project its row offers to create one.
      if (!shown) show();
      select({ type: "repo", repo });
      const key = branchKey(repo, data.branch);
      latestOpen = key;
      revealWanted = { repo, branch: data.branch };
      void refresh().then(() => {
        // Something else was opened or looked at in the meantime: the tab stays with that.
        if (latestOpen === key && shown) decide(key, data.projects ?? [], data.path, { repo, branch: data.branch });
      });
    },
    onCommitted: () => {
      void afterWrite();
      onWorktreeChanged();
    },
    onPushed: () => {
      void afterWrite();
      onWorktreeChanged();
    },
    onReload: () => void refresh(),
    onRootInvalid: (text) => {
      rootError = text;
      meta = null;
      recentRows = null;
      render();
    },
  });

  const projectDialog = createProjectDialog({
    repos: () => meta?.repos ?? [],
    home,
    workspaceRoot: () => meta?.root ?? null,
    readBranches: async (id) => {
      const res = await readOne(id, { recent: ALL_COUNT });
      return res.ok ? { ...res, rows: res.data.recent ?? [] } : res;
    },
    createProject: (dir, name, options) => initProject(dir, name, options),
    onCreated: (result, watched) => {
      searchStale = true;
      // The dialog was closed before the answer: the project exists, but nothing moves.
      if (!watched) return void refresh().then(render);
      void queueOpen("new-project", async () => result, (failure) => dialogs.problem.open("The project could not be shown", failure.message));
    },
    onOpenExisting: (dir) => void openAt(dir, `dir:${dir}`),
    report: (title, message) => dialogs.problem.open(title, message),
  });

  // ---- reading ---------------------------------------------------------------

  // Never more than one `list_repos` in flight (ADR-017 §6): every read goes through this queue.
  let chain = Promise.resolve();
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const serial = (fn) => {
    const next = chain.then(fn);
    chain = next.then(
      () => {},
      () => {},
    );
    return next;
  };

  const visible = () => shown && document.visibilityState !== "hidden";
  /**
   * The only way to `list_repos`. A read of the view is checked when its turn comes: closed or hidden by then, it is not
   * sent (`skipped`). A read a dialog needs (`always`) also goes out while the workspace is hidden.
   * @param {Record<string, unknown>} input
   * @returns {Promise<any>}
   */
  const list = (input, { always = false } = {}) => serial(async () => (always || visible() ? callTool("list_repos", input) : { ok: false, skipped: true, error: {} }));

  /**
   * One repository for a dialog. A scan that fails can answer without it and say why in `warnings`: that is a failure too.
   * @returns {Promise<{ ok: true, detail: any, data: any } | { ok: false, message: string }>}
   */
  async function readOne(id, input = {}) {
    const res = await list({ repo: id, ...input }, { always: true });
    if (!res.ok) return { ok: false, message: res.error.message };
    const detail = res.data.repos?.[0];
    if (detail) return { ok: true, detail, data: res.data };
    const why = res.data.warnings?.find((w) => w.kind === "repo_unreadable" || w.kind === "external_unreadable");
    return { ok: false, message: why?.message ?? "artisign can\u2019t read it." };
  }

  function failed(error) {
    if (error.reason === "workspace_root_invalid") {
      rootError = error.message;
      meta = null;
      recentRows = null;
    } else loadError = error.message;
  }

  function takeMeta(data) {
    meta = { root: data.workspace_root ?? "", repos: data.repos ?? [], folders: data.folders ?? meta?.folders ?? [], warnings: data.warnings ?? [] };
    agents.set(data.agents);
    rootError = null;
    loadError = null;
  }

  async function readRecent() {
    const res = await list({ recent: RECENT_COUNT });
    if (res.ok) {
      takeMeta(res.data);
      recentRows = res.data.recent ?? [];
      freshenRepoCache();
      if (searchRows) searchRows = freshen(searchRows, recentRows);
    } else if (!res.skipped) failed(res.error);
  }

  /** Rows read earlier take over whole what a newer answer says about them; their order stays, and names already known stay until new ones arrive. */
  function freshen(rows, newer) {
    const byKey = new Map(newer.map((r) => [branchKey(r.repo, r.branch), r]));
    return rows.map((row) => {
      const next = byKey.get(branchKey(row.repo, row.branch));
      if (!next) return row;
      return next.changed_pending && row.changed ? { ...next, changed: row.changed, changed_pending: undefined } : next;
    });
  }

  function freshenRepoCache() {
    for (const entry of repoCache.values()) entry.rows = freshen(entry.rows, recentRows);
  }

  async function readRepo(name, { fetch = false } = {}) {
    const input = { repo: name, recent: ALL_COUNT };
    // A fetch takes up to two minutes: it runs beside the queue, so that nothing else waits for it.
    const res = !fetch ? await list(input) : visible() ? await callTool("list_repos", { ...input, fetch: true }) : { ok: false, skipped: true };
    if (res.skipped) return;
    if (!res.ok) {
      if (res.error.reason === "repo_not_found") {
        repoCache.delete(name);
        if (selected.type === "repo" && selected.repo === name) selected = { type: "recent" };
        await readRecent();
        return;
      }
      const refused = fetch ? fetchRefused(res.error) : null;
      if (refused) fetchRefusal = { repo: name, ...refused };
      // An error of a repository that is no longer shown says nothing about what is.
      else if (inChanges || (selected.type === "repo" && selected.repo === name)) failed(res.error);
      return;
    }
    repoCache.set(name, { rows: res.data.recent ?? [], warnings: res.data.warnings ?? [] });
    if (searchRows) searchRows = freshen(searchRows, res.data.recent ?? []);
    const failure = res.data.warnings?.find((w) => w.kind === "fetch_failed");
    if (failure) fetchFailures.set(name, failure.message);
    else if (fetch) fetchFailures.delete(name);
    if (fetch) fetchRefusal = null;
    const entry = res.data.repos?.[0];
    const at = meta?.repos.findIndex((r) => r.repo === name) ?? -1;
    if (entry && at >= 0) meta.repos[at] = entry;
    agents.set(res.data.agents);
    loadError = null;
  }

  async function readSearch() {
    const run = searchRun;
    searching = true;
    searchStale = false;
    const res = await list({ recent: ALL_COUNT });
    if (run !== searchRun || res.skipped) {
      if (run === searchRun) {
        searching = false;
        searchStale = true;
      }
      return;
    }
    searching = false;
    if (!res.ok) {
      if (res.error.reason === "workspace_root_invalid") failed(res.error);
      else searchError = res.error.message;
      searchStale = true;
      return;
    }
    searchError = null;
    if (searchRows === null) searchRows = res.data.recent ?? [];
    else {
      // A later answer brings every row up to date; only their order stays.
      const answer = res.data.recent ?? [];
      const known = new Set(searchRows.map((r) => branchKey(r.repo, r.branch)));
      const there = new Set(answer.map((r) => branchKey(r.repo, r.branch)));
      const kept = freshen(searchRows.filter((r) => there.has(branchKey(r.repo, r.branch))), answer);
      searchRows = [...kept, ...answer.filter((r) => !known.has(branchKey(r.repo, r.branch)))];
    }
  }

  // A row is only waited for while it is on display: under an open menu nothing renders, in the code review the list is hidden.
  const pendingShown = () => !inChanges && !menu.isOpen() && contentEl.querySelector(".ws-changes-note.is-pending") !== null;

  /** One round of the refresh loop: what the view is showing now, and the sidebar. */
  async function readAll() {
    if (selected.type === "repo") {
      const name = selected.repo;
      const res = await list({ recent: 1 });
      if (res.skipped) return { pending: false };
      if (res.ok) takeMeta(res.data);
      else failed(res.error);
      if (res.ok && meta.repos.some((r) => r.repo === name)) await readRepo(name);
      else if (res.ok && selected.type === "repo" && selected.repo === name) selected = { type: "recent" };
    } else await readRecent();
    // The hits follow the rows read above. The search itself is only read again after a change of its own making, or while
    // names are pending (ADR-017 §6).
    if (query && selected.type === "recent" && !searching && (searchRows === null || searchStale || searchRows.some((r) => r.changed_pending))) await readSearch();
    render();
    return { pending: pendingShown() };
  }

  const loop = createRefreshLoop({ run: readAll, visible, now });

  /** A round outside the loop's turn (after a write, Try again): pending names it brought are asked for by the loop. */
  async function refresh() {
    const { pending } = await readAll();
    if (pending) loop.trigger();
  }

  async function afterWrite() {
    const review = changesFor;
    // A write that ends while the tab is hidden reads nothing: the counts of the code review follow when it is back.
    countsStale = document.visibilityState === "hidden";
    searchStale = true;
    await refresh();
    if (!inChanges || !changesFor) return;
    await readRepo(changesFor.repo);
    if (changesFor !== review) return; // another review was opened in the meantime
    const row = rowsOfRepo(changesFor.repo).find((r) => r.branch === changesFor.branch);
    if (row) changes.setCounts({ changes: row.uncommitted ?? 0, ahead: row.ahead ?? 0, gone: !!row.gone });
    void changes.reload();
  }

  // ---- what is shown ---------------------------------------------------------

  const branchKey = (repo, branch) => `b:${repo}\u0000${branch}`;
  const repoOf = (id) => meta?.repos.find((r) => r.repo === id);
  const rowsOfRepo = (id) => repoCache.get(id)?.rows ?? recentRows?.filter((r) => r.repo === id) ?? [];
  /** Computed once per repository and render: per row it would read every row again. */
  const prefixes = new Map();
  const prefixOf = (id) => {
    if (!prefixes.has(id)) prefixes.set(id, sharedPrefix(rowsOfRepo(id).map((r) => r.branch), repoOf(id)?.default_branch));
    return prefixes.get(id);
  };
  /** What could not be read of a listed repository: itself, one of its branches or a branch folder. */
  function warningFor(repo) {
    const kinds = [isExternal(repo) ? "external_unreadable" : "repo_unreadable", "worktree_unreadable"];
    // While a repository is shown, its own read names the branches the overview did not return.
    const own = selected.type === "repo" && selected.repo === repo.repo ? (repoCache.get(repo.repo)?.warnings ?? []) : [];
    const all = [...(meta?.warnings ?? []), ...own].filter((w) => kinds.includes(w.kind) && w.repo === repo.repo);
    return [...new Map(all.map((w) => [w.message, w])).values()];
  }

  /** Repositories the answer leaves out because it cannot read them: only its warnings name them. */
  function missingRepos() {
    const known = new Set((meta?.repos ?? []).map((r) => r.repo));
    const missing = new Map();
    for (const w of meta?.warnings ?? []) {
      if ((w.kind !== "repo_unreadable" && w.kind !== "external_unreadable") || !w.repo || known.has(w.repo) || missing.has(w.repo)) continue;
      if (folders().some((f) => folderUnreadable([w], f))) continue; // its folder row says so
      missing.set(w.repo, { repo: w.repo, name: baseOf(w.repo), external: w.kind === "external_unreadable", message: w.message });
    }
    return [...missing.values()];
  }

  /** The folders without git, grouped by the folder they lie in, last changed first. */
  function folders() {
    const groups = new Map();
    for (const f of meta?.folders ?? []) {
      const path = parentOf(f.project);
      // `path` identifies the group; `name` and `shownPath` are what it is shown with.
      if (!groups.has(path)) groups.set(path, { name: "", path, shownPath: "", changed_at: null, projects: [] });
      const group = groups.get(path);
      group.projects.push({ name: baseOf(f.project), root: f.project, changed_at: f.changed_at });
      if (f.changed_at && (!group.changed_at || f.changed_at > group.changed_at)) group.changed_at = f.changed_at;
    }
    for (const g of groups.values()) {
      const label = folderLabel(g.projects.map((p) => p.root));
      g.name = label.name;
      g.shownPath = label.path;
      g.unreadable = folderUnreadable(meta?.warnings ?? [], g);
      g.projects.sort((a, b) => (b.changed_at ?? "").localeCompare(a.changed_at ?? ""));
    }
    return [...groups.values()].sort((a, b) => (b.changed_at ?? "").localeCompare(a.changed_at ?? ""));
  }

  const agentList = () => agents.entries(now());

  function branchModel(row, layout, list) {
    const repo = repoOf(row.repo);
    const key = branchKey(row.repo, row.branch);
    return {
      key,
      type: "branch",
      layout,
      data: row,
      repo,
      name: displayName(row.branch, prefixOf(row.repo)),
      fullName: row.branch,
      query,
      now: now(),
      agents: list.filter((a) => inBranch(a, row.repo, row.branch)),
      opening: openingShown.has(key),
      projectsOpen: tray?.key === key && tray.kind === "projects",
    };
  }

  function folderModel(folder, list) {
    return { key: `f:${folder.path}`, type: "folder", layout: "recent", data: { ...folder, branch: folder.name, projects: undefined, folder }, name: folder.name, fullName: folder.name, query, now: now(), agents: list.filter((a) => inFolder(a, folder)) };
  }

  const rowHandlers = {
    onOpen: (m) => activate(m),
    onMenu: (m, trigger) => openMenu(m, trigger),
    onMenuDown: (m) => (menuPressed = menu.isOpen() && menu.key() === m.key ? m.key : ""),
    onProjects: (m) => toggleProjects(m),
  };

  const rowItem = (model) => ({ key: model.key, sig: rowSignature(model), build: () => rowEl(model, rowHandlers) });

  /** Rows with the open tray right below its row. */
  function withTray(models) {
    const items = [];
    for (const model of models) {
      items.push(rowItem(model));
      // The notes of the projects arrive later: they are filled into the tray, which keeps its buttons and the focus on them.
      if (tray?.key === model.key) items.push({ key: `tray:${model.key}`, sig: JSON.stringify([tray.kind, tray.projects, tray.path, tray.title, tray.message, tray.detail]), build: () => trayFor(model), update: fillNotes });
    }
    return items;
  }

  const listEl = (label) => h("ul", { class: "ws-rows", "aria-label": label });

  /** A heading with its rows. */
  const section = (key, heading, models, extra = {}) => ({
    key,
    sig: heading,
    build: () => h("section", { class: "ws-section", ...extra }, h("h3", { class: "ws-section-title" }, heading), listEl(heading)),
    update: (node) => reconcile(/** @type {HTMLElement} */ (node.querySelector("ul")), withTray(models)),
  });

  const skeletons = (layout) => ({ key: "skeletons", sig: layout, build: () => h("ul", { class: "ws-rows" }, [0, 1, 2].map(() => skeletonRow(layout))) });

  const noteBlock = (key, title, text, action) => ({
    key,
    sig: `${title}|${text}`,
    build: () => h("div", { class: "ws-note" }, h("h3", null, title), text ? h("p", null, text) : null, action ?? null),
  });

  function searchItems(list) {
    const q = query.toLowerCase();
    const repoScope = selected.type === "repo" ? selected.repo : null;
    const source = repoScope ? rowsOfRepo(repoScope) : searchRows;
    if (source === null && searchError) {
      const again = h("button", { type: "button", class: "dialog-btn", onClick: () => void retrySearch() }, "Try again");
      return { items: [noteBlock("search-failed", "Could not search all repositories", searchError, again)], status: "" };
    }
    if (source === null) return { items: slow ? [skeletons("recent")] : [], status: "Searching all repositories…" };
    const hits = source.filter((r) => r.branch.toLowerCase().includes(q)).map((r) => branchModel(r, repoScope ? "single" : "recent", list));
    const folderHits = repoScope ? [] : folders().filter((f) => f.name.toLowerCase().includes(q)).map((f) => folderModel(f, list));
    const models = [...hits, ...folderHits].sort((a, b) => (b.data.changed_at ?? "").localeCompare(a.data.changed_at ?? ""));
    if (models.length === 0) {
      const clear = h("button", { type: "button", class: "dialog-btn", onClick: () => clearSearch({ focus: true }) }, "Clear search");
      return { items: [noteBlock("none", repoScope ? `No branch matches “${query}”` : `No branch or folder matches “${query}”`, "If it was pushed from another computer, open its repository and fetch from origin first.", clear)], status: "No matches" };
    }
    const branches = `${hits.length} ${hits.length === 1 ? "branch" : "branches"}`;
    const status = repoScope
      ? `${hits.length} of ${source.length} ${source.length === 1 ? "branch" : "branches"}, newest first`
      : `${[hits.length ? `${branches} in all repositories` : null, folderHits.length ? `${folderHits.length} ${folderHits.length === 1 ? "folder" : "folders"}` : null].filter(Boolean).join(" and ")}, newest first`;
    return { items: [section("hits", status, models, { "data-results": "true" })], status };
  }

  function recentItems(list) {
    if (recentRows === null) return slow ? [skeletons("recent")] : [];
    const time = now();
    const all = [
      ...recentRows.filter((r) => r.changed_at !== null).map((r) => ({ at: r.changed_at, model: () => branchModel(r, "recent", list) })),
      ...folders().filter((f) => f.changed_at !== null).map((f) => ({ at: f.changed_at, model: () => folderModel(f, list) })),
    ].sort((a, b) => b.at.localeCompare(a.at));
    const fresh = all.filter((e) => time - Date.parse(e.at) <= RECENT_MS);
    if (fresh.length === 0) {
      // With a repository that cannot be read, artisign cannot say that nothing changed.
      const known = missingRepos().length === 0;
      if (all.length === 0) return !known ? [] : [noteBlock("nothing", "Nothing changed yet", "Branches and folders show up here as soon as something changes in them.")];
      return [...(known ? [noteBlock("nothing", "Nothing changed in the last 14 days", "These branches and folders changed last. Work from another computer shows up after you fetch its repository.")] : []), section("before", "Before that", all.slice(0, 10).map((e) => e.model()))];
    }
    const groups = new Map();
    for (const entry of fresh) {
      const label = groupOf(entry.at, time) ?? "Last week";
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(entry.model());
    }
    return [...groups].map(([label, models]) => section(`g:${label}`, label, models));
  }

  function repoItems(list) {
    const repo = repoOf(selected.repo);
    if (!repo) return slow ? [skeletons("single")] : [];
    const complete = repoCache.has(repo.repo);
    const rows = rowsOfRepo(repo.repo);
    const items = [];
    if (isExternal(repo)) {
      const checkedOut = rows.filter((r) => r.worktree);
      const rest = rows.filter((r) => !r.worktree);
      if (checkedOut.length) items.push(section("out", "Checked out", checkedOut.map((r) => branchModel(r, "single", list))));
      if (rest.length) items.push(section("not-out", "Not checked out", rest.map((r) => branchModel(r, "single", list))));
    } else {
      const present = new Set(list.filter((a) => a.repo === repo.repo && a.branch).map((a) => a.branch));
      const { upper, older } = partitionRepo(rows, { now: now(), present });
      if (upper.length) items.push(section("recent", "Changed in the last 14 days", upper.map((r) => branchModel(r, "single", list))));
      if (older.length) {
        const open = olderOpen.has(repo.repo);
        const label = `Older, ${older.length} ${older.length === 1 ? "branch" : "branches"}`;
        items.push({
          key: "older",
          sig: `${label}|${open}`,
          build: () =>
            h(
              "section",
              { class: "ws-section ws-older" },
              h("h3", { class: "ws-section-title" }, h("button", { type: "button", class: "ws-older-toggle", dataset: { focus: "older" }, "aria-expanded": String(open), onClick: () => toggleOlder(repo.repo) }, icon(open ? "expand_more" : "chevron_right"), label)),
              listEl(label),
            ),
          update: (node) => reconcile(/** @type {HTMLElement} */ (node.querySelector("ul")), open ? withTray(older.map((r) => branchModel(r, "older", list))) : []),
        });
      }
    }
    if (!complete && slow) items.push(skeletons("single"));
    return items;
  }

  function folderItems() {
    const folder = folders().find((f) => f.path === selected.path);
    if (!folder) return [];
    const models = folder.projects.map((p) => ({ key: `p:${p.root}`, type: "project", layout: "single", data: { branch: p.name, changed_at: p.changed_at, project: p.root, folder }, name: p.name, fullName: p.name, query, now: now() }));
    return [section("projects", "Projects in this folder", models)];
  }

  function headerFor(repo, folder) {
    const title = repo ? repoName(repo) : folder ? folder.name : "Recently changed";
    if (titleEl.textContent !== title) titleEl.textContent = title;
    let sub = "";
    if (repo) {
      const count = repo.branch_count ?? rowsOfRepo(repo.repo).length;
      const fetched = repo.last_fetched_at ? `fetched ${timeAgo(repo.last_fetched_at, now())}` : "never fetched";
      sub = `${count} ${count === 1 ? "branch" : "branches"}${isExternal(repo) ? ` in ${shortenHome(repo.repo, home())}` : ""}`;
      sub += fetchFailures.has(repo.repo) && repo.last_fetched_at ? ` as of ${timeLabel(repo.last_fetched_at, now()).replace(/^Y/, "y")}` : `, ${fetched}`;
      if (fetching.has(repo.repo)) sub = "Fetching from origin…";
    } else if (folder) sub = `Folder without git at ${shortenHome(folder.shownPath, home())}`;
    subEl.textContent = sub;
    subEl.hidden = !sub;
    // Cut at the end in a narrow window; the tooltip has all of it.
    if (sub) subEl.dataset.tooltip = sub;
    chipEl.hidden = !repo || !isExternal(repo);
    findEl.hidden = !!folder;
    const total = repo ? (repo.branch_count ?? rowsOfRepo(repo.repo).length) : 0;
    const find = repo ? `Find one of ${total} ${total === 1 ? "branch" : "branches"}` : "Find a branch";
    searchInput.placeholder = narrow?.matches ? "Find" : find;
    searchInput.setAttribute("aria-label", find);
    searchClear.hidden = query === "";
    refreshBtn.hidden = !repo;
    if (repo) {
      refreshBtn.setAttribute("aria-label", `Fetch ${repoName(repo)} from origin`);
      refreshBtn.setAttribute("aria-busy", String(fetching.has(repo.repo)));
      refreshBtn.disabled = fetching.has(repo.repo);
    }
  }

  function noticesFor(repo) {
    const items = [];
    const retry = () => h("button", { type: "button", class: "dialog-btn", dataset: { focus: "retry" }, onClick: () => void refresh() }, "Try again");
    const unreadable = (key, title, message) => ({ key: `un:${key}`, sig: `${title}|${message}`, build: () => notice("warning", title, "Everything else is up to date. Repair or remove the folder, then try again.", [h("code", { class: "ws-notice-code" }, message.split("\n")[0]), retry()]) });
    if (!repo) for (const r of missingRepos()) items.push(unreadable(r.repo, `${r.name} can't be read, its branches are missing below`, r.message));
    for (const r of repo ? [repo] : (meta?.repos ?? [])) {
      // The repository is listed: only a part of it could not be read, a branch for example.
      for (const [i, w] of warningFor(r).entries()) items.push(unreadable(`${r.repo}:${i}`, `Part of ${repoName(r)} can't be read`, w.message));
    }
    for (const [key, failure] of openFailures) {
      const dismiss = () => {
        openFailures.delete(key);
        render();
      };
      items.push({
        key: `open:${key}`,
        sig: `${failure.title}|${failure.message}|${failure.detail}`,
        build: () => {
          const box = failure.detail ? problemNotice(failure) : notice("error", failure.title, failure.message);
          box.querySelector(".ws-notice-body").append(h("div", { class: "ws-notice-actions" }, h("button", { type: "button", class: "dialog-btn", onClick: dismiss }, "Dismiss")));
          return box;
        },
      });
    }
    if (loadError) items.push({ key: "load", sig: loadError, build: () => notice("error", "Could not read the workspace", loadError, [h("button", { type: "button", class: "dialog-btn", onClick: () => void refresh() }, "Try again")]) });
    if (repo && fetchRefusal?.repo === repo.repo) {
      const { title, message, detail } = fetchRefusal;
      items.push({ key: "refused", sig: title, build: () => notice("warning", title, message, [h("code", { class: "ws-notice-code" }, detail)]) });
    } else if (repo && fetchFailures.has(repo.repo)) {
      const text = fetchFailures.get(repo.repo).split("\n")[0];
      items.push({
        key: "fetch",
        sig: text,
        build: () => notice("warning", "Couldn't fetch from origin", "The branches below are as of the last successful fetch. Access to origin comes from the git setup on the computer artisign runs on.", [h("code", { class: "ws-notice-code" }, text), h("button", { type: "button", class: "dialog-btn", onClick: () => void fetchRepo(repo.repo) }, "Try again")]),
      });
    }
    reconcile(noticesEl, items);
  }

  const blankCircle = (name, variant) => h("span", { class: `ws-blank-circle${variant ? ` ws-blank-circle--${variant}` : ""}` }, icon(name, "ws-blank-icon"));
  const addFolderButton = () => h("button", { type: "button", class: "dialog-btn", onClick: () => onAddFolder() }, "Add folder…");

  function blankCard() {
    if (rootError) {
      return {
        key: "root",
        sig: rootError,
        build: () => {
          const box = notice("error", "workspace_root_invalid", rootError);
          box.querySelector(".ws-notice-body").append(h("span", { class: "ws-blank-how" }, "Set ", h("code", null, "workspaceRoot"), " in config.json, or the ", h("code", null, "ARTISIGN_WORKSPACE"), " environment variable, to another absolute path. Then restart artisign."));
          return h(
            "div",
            { class: "ws-blank-card ws-blank-card--wide" },
            blankCircle("folder_off", "error"),
            h("h2", null, "The workspace folder can't be used"),
            h("p", null, "Repositories and branches stay unavailable until it points somewhere else. Folders on this computer still open as before."),
            box,
            h("div", { class: "ws-blank-actions" }, addFolderButton()),
          );
        },
      };
    }
    if (!meta || meta.repos.length > 0 || meta.folders.length > 0 || recentRows?.length || missingRepos().length > 0) return null;
    return {
      key: "empty",
      sig: meta.root,
      build: () =>
        h(
          "div",
          { class: "ws-blank-card" },
          blankCircle("account_tree"),
          h("h2", null, "Nothing to open yet"),
          h("p", null, "Add a folder on this computer, or clone a repository to work on its branches. Every branch you open gets its own folder, so agents in different branches never touch each other's files."),
          h("div", { class: "ws-blank-actions" }, addFolderButton(), h("button", { type: "button", class: "dialog-btn dialog-btn--confirm", dataset: { focus: "clone" }, onClick: () => dialogs.clone.open() }, "Clone repository…")),
          h("div", { class: "ws-blank-ask" }, h("span", { class: "ws-blank-ask-label" }, "Or ask your AI tool"), createCodeField("Clone git@github.com:acme/library-app.git", { label: "Copy the example prompt" })),
          h("p", { class: "ws-blank-foot" }, "Repositories are cloned into ", h("span", { class: "ws-mono" }, shortenHome(meta.root, home()))),
        ),
    };
  }

  /** Under the branches of an external repository: what opening one does to the human's checkout (`ext-foot`). */
  function externalNote(repo) {
    const checkout = rowsOfRepo(repo.repo).find((r) => r.worktree && samePath(r.worktree, repo.repo));
    const stays = checkout ? `This checkout stays on ${checkout.branch}` : "This checkout stays as it is";
    return `${stays}, and your files here are not touched. Every other branch opens in its own folder in the workspace. While that folder exists, git won\u2019t check out the same branch here.`;
  }

  // ---- rendering -------------------------------------------------------------

  function render() {
    if (!shown) return;
    // Nothing moves under an open menu: it is anchored to a row. Closing it renders.
    if (menu.isOpen()) return;
    const active = document.activeElement instanceof HTMLElement && rootEl.contains(document.activeElement) ? document.activeElement : null;
    const key = active?.closest("[data-key]")?.getAttribute("data-key");
    const control = active?.dataset.focus;
    // A control inside a tray has no row key: it is found again by its place in the tray.
    const trayControls = () => /** @type {HTMLElement[]} */ ([...contentEl.querySelectorAll(".ws-tray input, .ws-tray button")]);
    const inTray = active ? trayControls().indexOf(active) : -1;
    const trayKey = tray?.key;
    const view = JSON.stringify([selected, query, inChanges]);
    const scrolled = view === renderedView ? [...rootEl.querySelectorAll(".ws-scroll")].map((el) => ({ el, top: el.scrollTop })) : [];
    renderedView = view;
    prefixes.clear();

    rootPathEl.textContent = meta ? shortenHome(meta.root, home()) : "";
    if (meta) rootPathEl.dataset.tooltip = `Workspace folder: ${meta.root}`;
    const blank = blankCard();
    rootEl.dataset.mode = blank ? "blank" : inChanges ? "changes" : "browse";
    blankEl.hidden = !blank;
    reconcile(blankEl, blank ? [blank] : []);
    reposCol.hidden = !!blank;
    mainCol.hidden = !!blank || inChanges;
    changesCol.hidden = !!blank || !inChanges;
    diffCol.hidden = changesCol.hidden;

    const list = agentList();
    sidebar.renderList({
      repos: meta?.repos ?? [],
      folders: folders(),
      selected,
      agents: list,
      now: now(),
      home: home(),
      loading: meta === null,
      fetching,
      failed: new Set(fetchFailures.keys()),
      partly: new Set((meta?.repos ?? []).filter((r) => warningFor(r).length > 0).map((r) => r.repo)),
      missing: missingRepos(),
      onRecent: () => select({ type: "recent" }),
      onRepo: (id) => select({ type: "repo", repo: id }),
      onFolder: (path) => select({ type: "folder", path }),
    });
    renderAgentSection(list);

    const repo = selected.type === "repo" ? (repoOf(selected.repo) ?? null) : null;
    const folder = selected.type === "folder" ? (folders().find((f) => f.path === selected.path) ?? null) : null;
    headerFor(repo, folder);
    noticesFor(repo);

    let items;
    let status = "";
    if (query && selected.type !== "folder") ({ items, status } = searchItems(list));
    else {
      items = selected.type === "repo" ? repoItems(list) : selected.type === "folder" ? folderItems() : recentItems(list);
      const reading = selected.type === "repo" ? !repoCache.has(selected.repo) : selected.type === "recent" && recentRows === null;
      if (reading && !loadError) status = selected.type === "repo" ? `Reading ${repo ? repoName(repo) : selected.repo}…` : "Reading the workspace…";
    }
    if (statusEl.textContent !== status) statusEl.textContent = status;
    statusEl.classList.toggle("ws-status--quiet", !!query);
    reconcile(contentEl, items);
    const note = selected.type === "folder" ? "Without git, artisign knows when something changed here but not what. There is nothing to commit or push." : repo && isExternal(repo) ? externalNote(repo) : "";
    footNoteEl.textContent = note;
    footNoteEl.hidden = !note;

    // A node that moved or was rebuilt has lost the focus: give it back before anything else takes it on purpose.
    if (active && document.activeElement !== active) {
      if (active.isConnected && !active.closest("[hidden]")) active.focus({ preventScroll: true });
      else if (key && control) focusRow(key, control, { preventScroll: true });
      else if (inTray >= 0 && tray && tray.key === trayKey) restoreTrayFocus(trayControls()[inTray]);
    }
    for (const { el, top } of scrolled) if (el.scrollTop !== top) el.scrollTop = top;
    reveal();
    if (focusWanted && (recentRows !== null || meta !== null || rootError)) focusFirst();
  }

  const rowByKey = (key) => /** @type {HTMLElement | undefined} */ ([...contentEl.querySelectorAll(".ws-row")].find((r) => /** @type {HTMLElement} */ (r).dataset.key === key));
  const focusRow = (key, control, options) => /** @type {HTMLElement | null | undefined} */ (rowByKey(key)?.querySelector(`[data-focus="${control}"]`))?.focus(options);

  function restoreTrayFocus(el) {
    el?.focus({ preventScroll: true });
    if (el instanceof HTMLInputElement && tray.selection) el.setSelectionRange(...tray.selection);
  }

  function focusFirst() {
    focusWanted = false;
    if (rootEl.contains(document.activeElement)) return;
    const target = /** @type {HTMLElement | null} */ (rootEl.dataset.mode === "blank" ? (blankEl.querySelector("[data-focus='clone']") ?? blankEl.querySelector("button")) : (contentEl.querySelector(".ws-name") ?? rootEl.querySelector('.ws-repo-row[tabindex="0"]')));
    target?.focus();
  }

  /** Shows and focuses the branch another view (the branch menu, the Agents section, a new branch) asked for. */
  function reveal() {
    if (!revealWanted) return;
    const { repo, branch } = revealWanted;
    if (!repoCache.has(repo)) return;
    const row = repoCache.get(repo).rows.find((r) => r.branch === branch);
    if (!row) return; // not in the rows read so far; looking somewhere else drops the wish
    const key = branchKey(repo, branch);
    if (!rowByKey(key) && !olderOpen.has(repo)) {
      olderOpen.add(repo);
      render();
      return;
    }
    revealWanted = null;
    rowByKey(key)?.scrollIntoView?.({ block: "nearest" });
    if (tray?.key === key) focusTray();
    else focusRow(key, "name");
  }

  // ---- acting ----------------------------------------------------------------

  function select(next) {
    leaveChanges();
    menu.close();
    selected = next;
    tray = null;
    revealWanted = null;
    latestOpen = "";
    query = "";
    searchInput.value = "";
    forgetSearch();
    loadError = null;
    startSlow();
    render();
    if (next.type === "repo")
      void readRepo(next.repo).then(() => {
        render();
        if (pendingShown()) loop.trigger();
      });
    else loop.trigger();
  }

  function forgetSearch() {
    searchRun++;
    searchRows = null;
    searchError = null;
    searching = false;
  }

  /** Renders, and asks at once when this brought a row with pending names on display (ADR-017 §6). */
  function renderAndAsk() {
    const had = pendingShown();
    render();
    if (!had && pendingShown()) loop.trigger();
  }

  /** The list comes back on display (the menu or the code review closed): names still pending there are asked for again. */
  function renderThenAsk() {
    render();
    if (pendingShown()) loop.trigger();
  }

  function startSlow() {
    slow = false;
    if (slowTimer !== null) clearTimeout(slowTimer);
    slowTimer = setTimeout(() => {
      slowTimer = null;
      slow = true;
      render();
    }, SLOW_MS);
  }

  function toggleOlder(repo) {
    if (!olderOpen.delete(repo)) olderOpen.add(repo);
    renderAndAsk();
    /** @type {HTMLElement | null} */ (contentEl.querySelector(".ws-older-toggle"))?.focus();
  }

  function setTray(next) {
    tray = next;
    render();
  }

  /** Something else was chosen or dismissed: an open still under way no longer applies. */
  function supersede() {
    const token = Symbol();
    latestOpen = token;
    return token;
  }

  function toggleProjects(model) {
    supersede();
    if (tray?.key === model.key) return closeTray();
    openProjectsTray(model.key, model.data.projects, model.data);
  }

  /** The tray of a branch with several projects; one call says what changed in which of them. */
  function openProjectsTray(key, projects, { repo, branch }) {
    const next = { key, kind: "projects", projects, notes: undefined };
    setTray(next);
    focusTray();
    void callTool("get_branch_diff", { repo, branch, compare: "default" }).then((res) => {
      if (tray !== next) return; // closed or replaced in the meantime
      next.notes = res.ok ? projectNotes(res.data, projects) : null;
      render();
    });
  }

  const focusTray = () => /** @type {HTMLElement | null} */ (contentEl.querySelector(".ws-tray button, .ws-tray input"))?.focus();

  function closeTray() {
    const key = tray?.key;
    setTray(null);
    if (key) focusRow(key, "name");
  }

  function fillNotes(node) {
    if (tray?.kind !== "projects") return;
    const reading = node.querySelector(".ws-tray-reading");
    reading.hidden = tray.notes !== undefined;
    const last = [...(tray.notes?.values() ?? [])].some((n) => n.last);
    [...node.querySelectorAll(".ws-tray-project")].forEach((button, i) => {
      const note = tray.notes?.get(tray.projects[i].dir);
      button.querySelector(".ws-tray-note").textContent = note?.text ?? (tray.notes === null ? UNKNOWN_CHANGES : "");
      button.querySelector(".ws-tray-last").textContent = note?.last ? "Changed last" : "";
      button.classList.toggle("is-first", last ? !!note?.last : i === 0);
    });
  }

  function trayFor(model) {
    if (tray.kind === "projects") {
      const items = tray.projects.map((p) =>
        h("li", null, h("button", { type: "button", class: "ws-tray-project", onClick: () => void openAt(p.project, model.key) }, h("span", { class: "ws-tray-dir" }, p.dir === "." ? model.fullName : p.dir), h("span", { class: "ws-tray-note" }), h("span", { class: "ws-tray-last" }))),
      );
      return trayEl(h("strong", null, "Projects in this branch"), h("span", { class: "ws-tray-reading", role: "status" }, "Reading changed screens…"), h("ul", { class: "ws-tray-list" }, items));
    }
    if (tray.kind === "create") return createTray(model, tray.path);
    const again = tray.retry ? h("button", { type: "button", class: "dialog-btn", onClick: () => (tray.again ? tray.again() : activate(model)) }, "Try again") : null;
    return h(
      "li",
      { class: "ws-tray" },
      h("div", { class: "ws-tray-card ws-tray-card--error", role: "alert" }, h("strong", null, icon("error"), tray.title), tray.message ? h("span", null, tray.message) : null, problemParts(tray), again),
    );
  }

  function createTray(model, path) {
    // What was typed lives in `state`: a row that moves to another group builds its tray again.
    const state = tray;
    const input = h("input", { type: "text", class: "text-field-input ws-mono", value: state.dir ?? "design", id: "ws-create-dir", autocomplete: "off", spellcheck: "false" });
    const remember = () => {
      state.dir = input.value;
      state.selection = [input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length];
    };
    for (const type of ["input", "select", "keyup", "pointerup"]) input.addEventListener(type, remember);
    const go = h("button", { type: "submit", class: "dialog-btn dialog-btn--confirm" }, "Create project");
    const hint = h("p", { class: "text-field-hint" });
    const error = h("p", { class: "ws-tray-error", role: "alert", hidden: true });
    const describe = () => {
      const dir = folderInBranch(input.value);
      hint.textContent = dir ? `Creates ${dir}/ at the top of ${model.data.branch}.` : "";
    };
    input.addEventListener("input", () => {
      describe();
      // The refusal was for what stood there before.
      if (!state.invalid) return;
      state.invalid = false;
      state.error = undefined;
      error.hidden = true;
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    });
    describe();
    const failedWith = (message) => {
      state.error = message;
      state.busy = false;
      // The tray may have been rebuilt while the answer was on its way: write into the one on display.
      const node = contentEl.querySelector(".ws-create");
      if (!node || tray !== state) return reportFailure(model.key, { title: `The project in ${model.fullName} could not be created`, message });
      const shownError = /** @type {HTMLElement} */ (node.querySelector(".ws-tray-error"));
      shownError.textContent = message;
      shownError.hidden = false;
      /** @type {HTMLButtonElement} */ (node.querySelector("button[type=submit]")).disabled = false;
    };
    if (state.error) {
      error.textContent = state.error;
      error.hidden = false;
    }
    if (state.invalid) input.setAttribute("aria-invalid", "true");
    if (state.busy) go.disabled = true;
    const form = h("form", { class: "ws-create" }, h("div", { class: "text-field" }, h("label", { class: "text-field-label", for: "ws-create-dir" }, "Folder in the branch"), input, hint), go, error);
    form.addEventListener("submit", async (evt) => {
      evt.preventDefault();
      const dir = folderInBranch(input.value);
      // Checked before any call: at the top level artisign would commit every uncommitted file.
      if (!dir) {
        state.invalid = true;
        state.error = "Enter a folder inside the branch, such as design.";
        hint.textContent = "";
        error.textContent = state.error;
        error.hidden = false;
        input.setAttribute("aria-invalid", "true");
        input.focus();
        return;
      }
      go.disabled = true;
      state.busy = true;
      state.error = undefined;
      await queueOpen(
        model.key,
        () => initProject(`${path}/${dir}`, ""),
        (res, late) => (late ? reportFailure(model.key, { title: `The project in ${model.fullName} could not be created`, message: res.message }) : failedWith(res.message)),
      );
      // Created, but something else was clicked in the meantime: the form has nothing left to do.
      if (tray === state && !state.error) setTray(null);
    });
    return trayEl(h("strong", null, "No artisign project in this branch yet"), h("span", null, "Create one here. It lives in the branch's own folder and is committed with it."), form);
  }

  /** What a branch's `projects[]` decides: open, choose or create. */
  function decide(key, projects, path, data) {
    if (projects.length === 1) return openAt(projects[0].project, key);
    if (projects.length > 1) return openProjectsTray(key, projects, data);
    // The form of this row is already open: it keeps what was typed and the answer it waits for.
    if (tray?.kind !== "create" || tray.key !== key) setTray({ key, kind: "create", path });
    focusTray();
  }

  /** One open at a time, in the order of the clicks; a later click supersedes one that has not started or finished yet. */
  function queueOpen(key, open, onFailed) {
    latestOpen = key;
    opening = opening
      .then(async () => {
        if (latestOpen !== key) return;
        let res;
        try {
          res = await open();
        } catch (err) {
          console.error(err);
          res = { ok: false, message: "Could not reach artisign. Try again." };
        }
        if (!res.ok) return void onFailed(res, latestOpen !== key);
        if (latestOpen !== key) return;
        // Only now does the tab move: a later click or Esc leaves it where it is.
        try {
          await res.apply?.();
        } catch (err) {
          console.error(err);
          return void onFailed({ ok: false, message: "The project could not be shown. Try again." }, latestOpen !== key);
        }
        if (latestOpen === key) onOpened();
      })
      .catch((err) => console.error(err));
    return opening;
  }

  /** A failure that has no tray of its own to show in: a notice above the list, or a dialog where no list is. */
  function reportFailure(key, failure) {
    openFailures.set(key, failure);
    render();
  }

  const openAt = (dir, key) =>
    queueOpen(
      key,
      () => openProject(dir),
      (res, late) => {
        if (late) reportFailure(key, { title: `${baseOf(dir)} could not be opened`, message: res.message });
        else if (shown && rowByKey(key)) setTray({ key, kind: "failed", title: "The project could not be opened", message: res.message, retry: false });
        else dialogs.problem.open("The project could not be opened", res.message);
      },
    );

  function activate(model) {
    latestOpen = model.key;
    if (openFailures.delete(model.key)) render();
    if (model.type === "project") return void openAt(model.data.project, model.key);
    if (model.type === "folder") {
      const { folder } = model.data;
      return folder.projects.length === 1 ? void openAt(folder.projects[0].root, model.key) : select({ type: "folder", path: folder.path });
    }
    const { data } = model;
    if (tray && tray.key !== model.key) setTray(null);
    // A worktree whose changes are unknown and that shows no project was not read: nothing is created in it.
    if (data.worktree && data.changed === null && !data.projects?.length) {
      const again = () => {
        tray = null;
        void refresh().then(render);
      };
      return setTray({ key: model.key, kind: "failed", title: "This branch can't be read", message: "artisign can't read its folder. Check it with git, then try again.", retry: true, again });
    }
    if (data.worktree) return decide(model.key, data.projects ?? [], data.worktree, data);
    void openBranch(model);
  }

  async function openBranch(model) {
    const { key, data } = model;
    if (openingKeys.has(key)) return;
    openingKeys.add(key);
    if (tray?.key === key) tray = null;
    setTimeout(() => {
      if (!openingKeys.has(key)) return;
      openingShown.add(key);
      render();
    }, SLOW_MS);
    const res = await callTool("open_branch", { repo: data.repo, branch: data.branch });
    openingKeys.delete(key);
    openingShown.delete(key);
    if (!res.ok) {
      const { reload, ...problem } = openBranchProblem(res.error, { repo: model.repo ? repoName(model.repo) : data.repo, external: !!model.repo && isExternal(model.repo) });
      const above = () => reportFailure(key, { ...problem, title: `${data.branch}: ${problem.title}` });
      // A later click or another view keeps its own tray: the failure is named above the list instead.
      if (latestOpen !== key || !shown) above();
      else setTray({ key, kind: "failed", ...problem });
      if (reload) {
        await refresh();
        // The row is gone with the reload, and its tray with it.
        if (latestOpen === key && shown && !rowByKey(key)) above();
      }
      return;
    }
    const failure = res.data.warnings?.find((w) => w.kind === "fetch_failed");
    if (failure) fetchFailures.set(data.repo, failure.message);
    searchStale = true;
    // The answer says enough to open: the list is read afterwards, and only if the workspace stays.
    // Another row was clicked in the meantime: that one opens; this one only got its worktree.
    if (latestOpen === key && shown) await decide(key, res.data.projects ?? [], res.data.path, data);
    if (shown) await refresh();
  }

  async function fetchRepo(name) {
    if (fetching.has(name)) return;
    fetching.add(name);
    render();
    await readRepo(name, { fetch: true });
    fetching.delete(name);
    searchStale = true;
    render();
    loop.trigger();
  }

  // ---- the row menu ------------------------------------------------------------

  function openMenu(model, source) {
    const pressed = menuPressed;
    menuPressed = "";
    if (pressed === model.key) return menu.close(); // the same "…" again closes its menu
    const trigger = () => /** @type {HTMLElement | null} */ (rowByKey(model.key)?.querySelector('[data-focus="more"]') ?? null);
    const open = { id: "open", icon: "open_in_new", label: "Open", hint: "Enter", run: () => activate(model) };
    let items;
    if (model.type !== "branch") {
      const folder = model.data.folder;
      items = [open, { id: "new-project", icon: "add", label: "New project…", run: () => projectDialog.open({ folder: folder.path }) }];
    } else {
      const { data, repo } = model;
      const closed = !data.worktree;
      const uncommitted = data.uncommitted ?? 0;
      const ahead = data.ahead ?? 0;
      const c = data.changed;
      const differs = uncommitted > 0 || ahead > 0 || (!data.default && !!c && (c.screen_count > 0 || !!(c.components || c.patterns || c.tokens || c.mockups || c.use_cases || c.other_files)));
      const why = "Not opened yet";
      const push = data.gone
        ? { id: "push", icon: "upload", label: "Push to origin again…", disabled: closed, hint: closed ? why : undefined }
        : { id: "push", icon: "upload", label: ahead > 0 ? `Push ${ahead} ${ahead === 1 ? "commit" : "commits"}…` : "Push…", disabled: closed || ahead === 0 || !!data.default, hint: closed ? why : data.default ? "Never pushed from here" : ahead === 0 ? "Nothing to push" : undefined };
      items = [
        open,
        { id: "review", icon: "difference", label: "Review code", disabled: closed || !differs, hint: closed ? why : differs ? (uncommitted > 0 ? `${uncommitted} ${uncommitted === 1 ? "file" : "files"}` : undefined) : "Nothing to review", run: () => openReview(data) },
        "separator",
        { id: "commit", icon: "check", label: uncommitted > 0 ? `Commit ${uncommitted} ${uncommitted === 1 ? "file" : "files"}…` : "Commit…", disabled: closed || uncommitted === 0, hint: closed ? why : uncommitted === 0 ? "Nothing to commit" : undefined, run: () => void withBranch(data.repo, data.branch, openCommitDialog) },
        { ...push, run: () => void withBranch(data.repo, data.branch, (detail, wt) => openPushDialog(detail, wt, !!data.gone)) },
        { id: "branch", icon: "add", label: "New branch from here…", run: () => void openNewBranch(data.repo, data.branch) },
        selected.type === "repo" ? null : "separator",
        selected.type === "repo" ? null : { id: "all", icon: "folder", label: `All branches of ${repo ? repoName(repo) : data.repo}`, hint: repo?.branch_count ? String(repo.branch_count) : undefined, run: () => select({ type: "repo", repo: data.repo }) },
      ].filter(Boolean);
    }
    menu.open({ key: model.key, label: `Actions for ${model.fullName}`, items, source, trigger });
  }

  // ---- commit, push, new branch, review ----------------------------------------

  /** Reads the repository as the dialogs need it (its worktrees), then runs `fn` with the branch's worktree. */
  async function withBranch(repo, branch, fn) {
    const asked = supersede();
    const res = await readOne(repo);
    if (latestOpen !== asked) return;
    if (res.ok === false) return void dialogs.problem.open("Could not read the repository", res.message);
    const { detail } = res;
    const worktree = detail.worktrees.find((w) => w.branch === branch);
    if (worktree) return void fn(detail, worktree);
    dialogs.problem.open(`${branch} is no longer open`, "Its folder is not in the workspace anymore, so there is nothing to commit or push.");
    void refresh().then(render);
  }

  /** An external repository's branch is in the human's checkout or in a folder of its own in the workspace: `path` is that folder. */
  const externalInfo = (detail, wt) => (isExternal(detail) ? { name: repoName(detail), path: shortenHome(wt.path, home()), checkout: samePath(wt.path, detail.repo) } : null);

  function openCommitDialog(detail, wt) {
    const ext = externalInfo(detail, wt);
    dialogs.commit.open({
      repo: detail.repo,
      branch: wt.branch,
      changes: wt.changes ?? 0,
      ahead: wt.ahead ?? 0,
      onPush: () => void withBranch(detail.repo, wt.branch, openPushDialog),
      external: ext ? { ...ext, projectDirs: (wt.projects ?? []).map((p) => p.dir) } : undefined,
    });
  }

  function openPushDialog(detail, wt, gone = rowsOfRepo(detail.repo).some((r) => r.branch === wt.branch && r.gone)) {
    const ext = externalInfo(detail, wt);
    dialogs.push.open({ repo: detail.repo, name: ext?.name, path: ext?.path, url: detail.url, branch: wt.branch, ahead: wt.ahead ?? 0, changes: wt.changes ?? 0, gone, onCommit: () => void withBranch(detail.repo, wt.branch, openCommitDialog), onNewBranch: () => void openNewBranch(detail.repo, wt.branch) });
  }

  /** The repositories and the workspace folder, for a dialog that opens before any answer told them. Answers the read's error. */
  async function ensureMeta() {
    if (meta) return null;
    const res = await list({ recent: 1 }, { always: true });
    if (!res.ok) return res.error;
    if (!meta) takeMeta(res.data);
    return null;
  }

  async function openNewBranch(repo, base) {
    const asked = supersede();
    // Without it the dialog only lacks the other repositories and the folder hint, so a failure does not stop it.
    await ensureMeta();
    const res = await readOne(repo);
    if (latestOpen !== asked) return;
    if (res.ok === false) return void dialogs.problem.open("Could not start a new branch", res.message);
    const { detail } = res;
    dialogs.branch.open({ repo: detail.repo, detail, base });
  }

  /** New branch… and New project… of the header: preselected from what is selected. */
  async function newBranch() {
    if (selected.type === "repo") return void openNewBranch(selected.repo);
    const asked = supersede();
    if (!meta) {
      const error = await ensureMeta();
      if (latestOpen !== asked) return;
      if (error) return void dialogs.problem.open("Could not start a new branch", error.message);
    }
    dialogs.branch.open();
  }

  async function newProject() {
    const asked = supersede();
    if (!meta) {
      // Without an answer "In a folder" still works, so the dialog opens either way.
      await ensureMeta();
      if (latestOpen !== asked) return;
    }
    projectDialog.open(selected.type === "repo" ? { repo: selected.repo } : selected.type === "folder" ? { folder: selected.path } : {});
  }

  function openReview(data) {
    supersede();
    inChanges = true;
    changesFor = { repo: data.repo, branch: data.branch };
    const repo = repoOf(data.repo);
    changes.open({ repo: data.repo, repoLabel: repo ? repoName(repo) : data.repo, branch: data.branch, changes: data.uncommitted ?? 0, ahead: data.ahead ?? 0, gone: !!data.gone, defaultBranch: repo?.default_branch, toProject: !!data.toProject });
    render();
    /** @type {HTMLElement | null} */ (changesCol.querySelector('[role="option"][tabindex="0"], #ws-changes-back'))?.focus();
  }

  function leaveChanges({ focus = false } = {}) {
    if (!inChanges) return;
    inChanges = false;
    reviewForProject = false;
    changes.close();
    renderThenAsk();
    if (focus && changesFor) focusRow(branchKey(changesFor.repo, changesFor.branch), "more");
  }

  function backFromReview() {
    if (!reviewForProject) return leaveChanges({ focus: true });
    hide();
    onReviewLeft();
  }

  /** Review code from the opened branch: the same code review, and Back returns to the project. */
  async function reviewBranch(repo, branch, { uncommitted, ahead }) {
    show();
    select({ type: "repo", repo });
    openReview({ repo, branch, uncommitted, ahead, toProject: true });
    focusWanted = false;
    reviewForProject = true;
    // The list behind it names the repository and whether the branch is still on origin.
    await readRepo(repo);
    if (!shown || changesFor?.repo !== repo || changesFor.branch !== branch) return;
    const row = rowsOfRepo(repo).find((r) => r.branch === branch);
    if (row && inChanges) changes.setCounts({ changes: row.uncommitted ?? 0, ahead: row.ahead ?? 0, gone: !!row.gone, repoLabel: repoOf(repo) ? repoName(repoOf(repo)) : repo, defaultBranch: repoOf(repo)?.default_branch });
  }

  /** Find a branch of the branch menu: the repository's branches with the caret in the search field. */
  function findBranch(repo) {
    show();
    select({ type: "repo", repo });
    focusWanted = false;
    searchInput.focus();
  }

  /** A branch chosen in the branch menu that shows no project yet: opened as a click on its row does. */
  async function openFromMenu(repo, branch) {
    show();
    goTo(repo, branch);
    const asked = supersede();
    await readRepo(repo);
    if (latestOpen !== asked || !shown) return;
    render();
    const row = rowsOfRepo(repo).find((r) => r.branch === branch);
    if (row) activate(branchModel(row, "single", agentList()));
  }

  // ---- agents ------------------------------------------------------------------

  const folderNameOf = (project) => folders().find((f) => f.projects.some((p) => p.root === project))?.name ?? folderLabel([project]).name;

  function agentTarget(agent) {
    if (agent.repo !== null) return repoOf(agent.repo) ? () => goTo(agent.repo, agent.branch) : null;
    const folder = folders().find((f) => inFolder(agent, f));
    return folder ? () => select({ type: "folder", path: folder.path }) : null;
  }

  function goTo(repo, branch) {
    select({ type: "repo", repo });
    if (branch) revealWanted = { repo, branch };
    render();
  }

  function renderAgentSection(list = agentList()) {
    const names = {
      repoName: (id) => {
        const r = repoOf(id);
        return r ? repoName(r) : baseOf(id);
      },
      folderName: folderNameOf,
    };
    sidebar.renderAgents({ agents: list, now: now(), names, target: agentTarget, known: (meta?.repos ?? []).map((r) => r.repo).join(",") });
  }

  /** The picture changes by itself while nothing arrives: an agent turns idle, one drops out, "just now" ages. */
  function scheduleAgentTick() {
    if (agentTimer !== null) clearTimeout(agentTimer);
    agentTimer = null;
    if (!shown) return;
    const next = agents.nextChange(now());
    if (next === null) return;
    const anyActive = agentList().some((a) => a.active);
    agentTimer = setTimeout(
      () => {
        render();
        scheduleAgentTick();
      },
      Math.max(1000, Math.min(next, anyActive ? 10_000 : 30_000)),
    );
  }

  // ---- search ------------------------------------------------------------------

  function onSearch() {
    const was = query;
    query = searchInput.value.trim();
    if (!was && query && selected.type === "recent") {
      forgetSearch();
      startSlow();
      // A failed search is repeated with the next round of the loop.
      void readSearch().then(renderAndAsk);
    }
    renderAndAsk();
  }

  async function retrySearch() {
    searchError = null;
    render();
    await readSearch();
    renderAndAsk();
  }

  function clearSearch({ focus = false } = {}) {
    searchInput.value = "";
    query = "";
    forgetSearch();
    render();
    if (focus) searchInput.focus();
  }

  // ---- wiring --------------------------------------------------------------------

  narrow?.addEventListener?.("change", () => render());

  searchInput.addEventListener("input", onSearch);
  searchClear.addEventListener("click", () => clearSearch({ focus: true }));
  $("ws-new-project").addEventListener("click", newProject);
  $("ws-new-branch").addEventListener("click", newBranch);
  refreshBtn.addEventListener("click", () => selected.type === "repo" && void fetchRepo(selected.repo));
  $("ws-repo-list").addEventListener("keydown", (evt) => {
    const box = /** @type {Element} */ (evt.target).closest('[role="listbox"]');
    if (box) handleListArrowKeys(evt, /** @type {HTMLElement[]} */ ([...box.querySelectorAll('[role="option"]')]), { wrap: false });
  });
  $("ws-agent-list").addEventListener("keydown", (evt) => {
    handleListArrowKeys(evt, /** @type {HTMLElement[]} */ ([...$("ws-agent-list").querySelectorAll(".ws-agent-row:not(:disabled)")]), { wrap: false });
  });
  contentEl.addEventListener("keydown", (evt) => {
    const target = /** @type {HTMLElement} */ (evt.target);
    if (target.closest(".ws-tray")) return;
    const control = target.dataset.focus;
    if (!control) return;
    handleListArrowKeys(evt, /** @type {HTMLElement[]} */ ([...contentEl.querySelectorAll(`[data-focus="${control === "older" ? "name" : control}"]`)]), { wrap: false });
  });

  // Esc, in this order: the open menu (handled there), the code review, a filled search, an open tray, the view. The top bar
  // belongs to the workspace while it is shown: its "Back" says Esc.
  document.addEventListener("keydown", (evt) => {
    if (!shown || evt.key !== "Escape" || evt.defaultPrevented || document.querySelector("dialog[open]")) return;
    const target = /** @type {Element} */ (evt.target);
    const inside = target === document.body || rootEl.contains(target) || !!target.closest?.("#topbar");
    if (!inside || target.closest?.("[role=menu]")) return;
    supersede();
    if (inChanges) backFromReview();
    else if (query) clearSearch({ focus: rootEl.contains(target) });
    else if (tray) closeTray();
    else if (canLeave()) {
      hide();
      onLeft();
    } else return;
    evt.preventDefault();
  });
  rootEl.addEventListener("keydown", (evt) => {
    changes.handleKey(evt);
  });
  document.addEventListener("visibilitychange", () => {
    if (!shown) return;
    if (document.visibilityState === "hidden") return loop.pause();
    loop.trigger();
    if (inChanges && countsStale) void afterWrite();
  });

  function show() {
    if (shown) return;
    shown = true;
    rootEl.hidden = false;
    focusWanted = true;
    startSlow();
    onShownChange(true);
    render();
    loop.start();
    scheduleAgentTick();
  }

  function hide() {
    if (!shown) return;
    shown = false;
    rootEl.hidden = true;
    loop.stop();
    menu.close();
    leaveChanges();
    inChanges = false;
    reviewForProject = false;
    changes.close();
    tray = null;
    latestOpen = "";
    revealWanted = null;
    query = "";
    searchInput.value = "";
    forgetSearch();
    if (agentTimer !== null) clearTimeout(agentTimer);
    agentTimer = null;
    onShownChange(false);
  }

  /** The repository, and if known the branch, a folder on this computer belongs to. */
  function branchHolding(dir) {
    const inside = (root) => !!root && (dir === root || dir.startsWith(`${root}/`));
    const row = (recentRows ?? []).find((r) => r.projects?.some((p) => p.project === dir) || inside(r.worktree));
    if (row) return { repo: row.repo, branch: row.branch };
    const repo = (meta?.repos ?? []).find((r) => inside(isExternal(r) ? r.repo : `${meta.root}/${r.repo}`));
    return repo ? { repo: repo.repo, branch: null } : null;
  }

  return {
    show,
    hide,
    isShown: () => shown,
    isMenuOpen: () => menu.isOpen(),
    refresh,
    /** A folder that was just added: read again, then show it. */
    async showFolder(dir) {
      if (!shown) return;
      // Without a usable workspace folder no list shows the folder: its project opens directly.
      if (rootError) return openAt(dir, `dir:${dir}`);
      const asked = supersede();
      await refresh();
      if (latestOpen !== asked || !shown) return;
      const path = parentOf(dir);
      if (folders().some((f) => f.path === path)) return select({ type: "folder", path });
      const found = branchHolding(dir);
      if (!found) return openAt(dir, `dir:${dir}`);
      select({ type: "repo", repo: found.repo });
      if (found.branch) revealWanted = found;
      render();
    },
    /** The folders follow the projects the preview knows. */
    renderFolders: () => loop.trigger(),
    focusSearch() {
      if (!shown || findEl.hidden) return false;
      searchInput.focus();
      return true;
    },
    /** New branch… for a repository from the branch menu. */
    openNewBranchFor: (repo) => openNewBranch(repo),
    /** The daemon's latest presence snapshot (the `agents` event of /events). A new write means something changed. */
    setAgents(list) {
      agents.set(list);
      const write = Math.max(0, ...(list ?? []).filter((p) => p.kind === "write").map((p) => p.last_at));
      const isNew = write > lastWrite;
      lastWrite = Math.max(lastWrite, write);
      if (!shown) return;
      render();
      scheduleAgentTick();
      if (isNew) loop.poke();
    },
    /** The event stream (re)connected: the snapshots in between are lost, so the workspace reads again. A hidden view reads it when it is shown. */
    resync() {
      return shown ? refresh() : Promise.resolve();
    },
    openCommit: (repo, branch) => withBranch(repo, branch, openCommitDialog),
    openPush: (repo, branch, gone) => withBranch(repo, branch, (detail, wt) => openPushDialog(detail, wt, gone)),
    reviewBranch,
    openFromMenu,
    findBranch,
  };
}
