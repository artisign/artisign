// The Open view (CHR-1412, design `workspace-view`): one place to open anything — repositories with their branches, and plain folders. Three columns: Open (repositories + folders) | Branches | Detail. Data comes from the workspace tools (workspace-api.js, `list_repos` first of all) and from the projects the preview already knows; what the lists show and which reason leads to which state is workspace-data.js. The view never opens a branch by selecting it: opening creates a folder, so it is the explicit "Open branch" action.

import { h, icon, fill } from "./usecases-dom.js";
import { handleListArrowKeys, setRovingTabindex } from "./menu-keys.js";
import { callTool } from "./workspace-api.js";
import { createWorkspaceDialogs, notice } from "./workspace-dialogs.js";
import { baseOf, branchStatus, closedBranchStatus, fetchRefused, folderUnreadable, groupFolders, isExternal, openBranchProblem, parentOf, relativeTime, repoMeta, repoName, shortenHome, sortBranches } from "./workspace-data.js";
import { createWorkspaceAgents, inBranch, inFolder, inRepo, countText } from "./workspace-agents.js";
import { agentRow, agentStack, agentTray, stackSignature } from "./workspace-agents-dom.js";
import { createChangesPanel } from "./workspace-changes.js";

const timeOf = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/**
 * @param {{
 *   rootEl: HTMLElement,
 *   getProjects: () => { open: { root: string, name: string }[], recent: string[] },
 *   home?: () => string,
 *   openProject: (dir: string) => Promise<{ ok: true } | { ok: false, message: string }>,
 *   initProject: (dir: string, name: string) => Promise<{ ok: true } | { ok: false, message: string }>,
 *   onAddFolder: () => void,
 *   onNewProject: (dir: string) => void,
 *   onOpened: () => void,
 *   onWorktreeChanged?: () => void,
 *   now?: () => number,
 * }} options
 */
export function createWorkspaceView({ rootEl, getProjects, home = () => "", openProject, initProject, onAddFolder, onNewProject, onOpened, onWorktreeChanged = () => {}, now = () => Date.now() }) {
  const $ = (id) => /** @type {HTMLElement} */ (rootEl.querySelector(`#${id}`));
  const repoListEl = $("ws-repo-list");
  const branchesCol = $("ws-col-branches");
  const branchListEl = $("ws-branch-list");
  const detailEl = $("ws-col-detail");
  const fetchStatusEl = $("ws-fetch-status");
  const fetchNoticeEl = $("ws-fetch-notice");
  const refreshBtn = $("ws-refresh");
  const rootPathEl = $("ws-root-path");
  const changesCol = $("ws-col-changes");
  const diffCol = $("ws-col-diff");
  const checkoutChip = $("ws-checkout-chip");
  const newBranchBtn = $("ws-new-branch");
  const legendEl = $("ws-branches-foot");
  const hintEl = $("ws-branches-hint");
  const agentListEl = $("ws-agent-list");
  const agentCountEl = $("ws-agents-count");
  const agentEmptyEl = $("ws-agents-empty");

  /** @type {any[]} */ let repos = [];
  /** @type {string | null} */ let workspaceRoot = null;
  /** @type {string | null} */ let rootError = null;
  /** @type {any | null} */ let detail = null; // list_repos {repo}: the selected repository with its branches
  /** @type {{ type: "repo", repo: string } | { type: "folder", path: string } | null} */ let selected = null;
  /** @type {string | null} */ let branch = null;
  /** @type {"loading" | "ready" | "error"} */ let status = "loading";
  let fetching = false;
  /** @type {string | null} */ let fetchFailure = null;
  /** @type {string | null} */ let message = null; // an error line in the detail column
  let loadSeq = 0;
  /** @type {{ kind: string, repo?: string, message?: string }[]} the warnings of the last overview (an unreadable checkout) */
  let warnings = [];
  /** @type {{ title: string, detail: string, message: string } | null} a fetch refused before it started (`origin_unsupported`) */
  let fetchRefusal = null;
  let inChanges = false;
  const agents = createWorkspaceAgents();
  /** @type {ReturnType<typeof setTimeout> | null} */ let agentTimer = null;

  const changes = createChangesPanel({
    colEl: changesCol,
    diffEl: diffCol,
    onBack: () => leaveChanges({ focus: true }),
    onCommit: () => {
      const wt = currentWorktree();
      if (wt) openCommit(wt);
    },
    onPush: () => {
      const wt = currentWorktree();
      if (wt) openPush(wt);
    },
  });

  const dialogs = createWorkspaceDialogs({
    workspaceRoot: () => workspaceRoot,
    onCloned: (data) => void selectAfter(data.repo, data.worktree?.branch ?? null),
    onBranchCreated: (data, repo) => {
      fetchFailure = data.warnings?.find((w) => w.kind === "fetch_failed")?.message ?? null;
      selected = { type: "repo", repo };
      branch = data.branch;
      // A branch made from the Screens view lands in the Open view: it has no project yet, so that is where the next step is.
      if (shown) void refresh();
      else show();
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
      repos = [];
      detail = null;
      selected = null;
      status = "ready";
      render();
    },
  });

  /** Overview, then the selected repository's branches. */
  async function refresh() {
    const seq = ++loadSeq;
    const res = await callTool("list_repos", {});
    if (seq !== loadSeq) return;
    rootError = null;
    if (!res.ok) {
      if (res.error.reason === "workspace_root_invalid") {
        rootError = res.error.message;
        repos = [];
        warnings = [];
        status = "ready";
      } else {
        status = "error";
        message = res.error.message;
      }
      detail = null;
      render();
      return;
    }
    repos = res.data.repos ?? [];
    workspaceRoot = res.data.workspace_root;
    warnings = res.data.warnings ?? [];
    agents.set(res.data.agents);
    status = "ready";
    message = null;
    if (selected?.type === "repo" && !repos.some((r) => r.repo === selected.repo)) selected = null;
    if (selected === null && repos.length > 0) selected = { type: "repo", repo: repos[0].repo };
    if (selected?.type === "repo") await loadRepo(selected.repo);
    else {
      detail = null;
      render();
    }
  }

  /** @param {string} name @param {{ fetch?: boolean }} [opts] */
  async function loadRepo(name, { fetch = false } = {}) {
    const seq = ++loadSeq;
    if (fetch) {
      fetching = true;
      render();
    }
    const res = await callTool("list_repos", fetch ? { repo: name, fetch: true } : { repo: name });
    if (seq !== loadSeq) return;
    fetching = false;
    if (!res.ok) {
      if (res.error.reason === "repo_not_found") {
        selected = null;
        await refresh();
        return;
      }
      const refused = fetch ? fetchRefused(res.error) : null;
      if (refused) {
        fetchRefusal = refused;
        render();
        return;
      }
      message = res.error.message;
      render();
      return;
    }
    detail = res.data.repos[0];
    agents.set(res.data.agents);
    const failure = res.data.warnings.find((w) => w.kind === "fetch_failed");
    if (fetch || failure) fetchFailure = failure?.message ?? null;
    if (fetch) fetchRefusal = null;
    const summary = repos.findIndex((r) => r.repo === name);
    if (summary !== -1) repos[summary] = { ...repos[summary], last_fetched_at: detail.last_fetched_at, worktrees: detail.worktrees };
    const names = (detail.branches ?? []).map((b) => b.branch);
    if (branch === null || !names.includes(branch)) {
      // A checkout outside the workspace starts on the branch that is checked out there; a workspace repository on its default branch.
      const own = isExternal(detail) ? detail.worktrees[0]?.branch : null;
      branch = own && names.includes(own) ? own : detail.default_branch && names.includes(detail.default_branch) ? detail.default_branch : (names[0] ?? null);
    }
    render();
  }

  const reloadRepo = () => (selected?.type === "repo" ? loadRepo(selected.repo) : Promise.resolve());

  /** After a commit or a push: the repository's numbers, and the file list when changes mode is open. */
  async function afterWrite() {
    await reloadRepo();
    if (!inChanges) return;
    const wt = currentWorktree();
    if (wt) changes.setCounts({ changes: wt.changes ?? 0, ahead: wt.ahead ?? 0 });
    void changes.reload();
  }

  const currentWorktree = () => detail?.worktrees.find((w) => w.branch === branch);

  function leaveChanges({ focus = false } = {}) {
    if (!inChanges) return;
    inChanges = false;
    changes.close();
    render();
    if (focus) /** @type {HTMLElement | null} */ (detailEl.querySelector("#ws-btn-review"))?.focus();
  }

  function openChanges() {
    const wt = currentWorktree();
    if (!detail || !wt) return;
    inChanges = true;
    changes.open({ repo: detail.repo, repoLabel: repoName(detail), branch: wt.branch, changes: wt.changes ?? 0, ahead: wt.ahead ?? 0 });
    render();
    /** @type {HTMLElement | null} */ (changesCol.querySelector('[role="option"][tabindex="0"], #ws-changes-back'))?.focus();
  }

  async function selectAfter(repo, toBranch) {
    selected = { type: "repo", repo };
    branch = toBranch;
    await refresh();
  }

  function selectRepo(name) {
    leaveChanges();
    selected = { type: "repo", repo: name };
    branch = null;
    fetchFailure = null;
    fetchRefusal = null;
    message = null;
    detail = null;
    render();
    void loadRepo(name);
  }

  function selectFolder(path) {
    leaveChanges();
    selected = { type: "folder", path };
    message = null;
    render();
  }

  // ---- rendering -------------------------------------------------------------

  function folders() {
    return groupFolders(getProjects(), workspaceRoot, home(), repos);
  }

  /** The slot an agent stack goes into; `syncStacks` fills it from the presence list. */
  const agentSlot = (scope, ref, where, extra = {}) => h("span", { class: "ws-agent-slot", dataset: { scope, ref, where, ...extra } });

  /** A row of the left list. `slot` is the agent stack of the row; `warn` marks a checkout that could not be read. */
  function repoRow(id, name, meta, isSelected, iconName, onPick, { slot = null, warn = false } = {}) {
    return h(
      "button",
      { type: "button", class: "ws-repo-row", role: "option", id, "aria-selected": String(isSelected), onClick: onPick },
      icon(isSelected && iconName === "folder" ? "folder_open" : iconName, "ws-repo-icon"),
      h("span", { class: "ws-repo-text" }, h("span", { class: "ws-repo-name" }, name), h("span", { class: "ws-repo-meta" }, meta)),
      slot,
      warn ? h("span", { class: "icon ws-repo-warn", role: "img", "aria-label": "Can't read this checkout" }, "warning") : icon("chevron_right", "ws-repo-chevron"),
    );
  }

  const rowId = (r) => (isExternal(r) ? `ws-repo-ext-${r.repo.replace(/[^A-Za-z0-9_-]/g, "_")}` : `ws-repo-${r.repo}`);

  function renderRepoList() {
    const list = folders();
    const groups = [];
    if (repos.length > 0) {
      groups.push(
        h(
          "ul",
          { class: "ws-group", role: "group", "aria-labelledby": "ws-group-repos" },
          h("li", { class: "ws-group-label", id: "ws-group-repos", role: "presentation" }, "Repositories"),
          ...repos.map((r) => {
            const picked = selected?.type === "repo" && selected.repo === r.repo;
            const row = repoRow(rowId(r), repoName(r), repoMeta(r, now(), home()), picked, isExternal(r) ? "source" : "folder", () => selectRepo(r.repo), { slot: agentSlot("repo", r.repo, repoName(r)) });
            if (isExternal(r)) row.dataset.external = "true";
            return h("li", { role: "none" }, row);
          }),
        ),
      );
    }
    if (list.length > 0) {
      groups.push(
        h(
          "ul",
          { class: "ws-group", role: "group", "aria-labelledby": "ws-group-folders" },
          h("li", { class: "ws-group-label", id: "ws-group-folders", role: "presentation" }, "Folders"),
          ...list.map((f) => {
            const unreadable = folderUnreadable(warnings, f);
            return h("li", { role: "none" }, repoRow(`ws-folder-${f.name}`, f.name, unreadable ? "can't read this checkout" : f.meta, selected?.type === "folder" && selected.path === f.path, "folder", () => selectFolder(f.path), { slot: agentSlot("folder", f.path, f.name), warn: unreadable }));
          }),
        ),
      );
    }
    fill(repoListEl, groups);
    const rows = [...repoListEl.querySelectorAll(".ws-repo-row")];
    setRovingTabindex(rows, rows.find((r) => r.getAttribute("aria-selected") === "true") ?? rows[0]);
  }

  function branchRow(entry, wt, isSelected) {
    const open = wt !== undefined;
    const ext = isExternal(detail);
    const st = open ? branchStatus(wt, wt.changes ?? 0) : { changes: null, sync: null };
    const isDefault = entry.branch === detail.default_branch;
    const closedText = ext && entry.local ? closedBranchStatus(entry) : null;
    return h(
      "button",
      { type: "button", class: `ws-branch-row${open ? "" : " is-remote"}${isDefault ? " is-trunk" : ""}`, role: "option", "aria-selected": String(isSelected), dataset: { branch: entry.branch }, onClick: () => {
        branch = entry.branch;
        message = null;
        render();
      } },
      h("span", { class: "ws-rail-node", "aria-hidden": "true" }),
      h("span", { class: "ws-branch-name" }, entry.branch),
      isDefault && !ext ? h("span", { class: "ws-badge" }, "default") : null,
      h("span", { class: "ws-branch-status" }, agentSlot("branch", detail.repo, entry.branch, { branch: entry.branch }), st.changes ? h("span", { class: "ws-changes" }, h("span", { class: "ws-dot", "aria-hidden": "true" }), st.changes) : null, open ? st.sync : closedText ? closedText : entry.remote ? [icon("cloud", "ws-cloud"), "origin"] : "Not open"),
    );
  }

  function renderBranches() {
    const ext = isExternal(detail);
    const all = sortBranches(detail.branches ?? [], detail.default_branch);
    const wtOf = (name) => detail.worktrees.find((w) => w.branch === name);
    const open = all.filter((b) => b.worktree !== null);
    const closed = all.filter((b) => b.worktree === null);
    const group = (id, label, items) =>
      items.length === 0 ? null : h("ul", { class: "ws-group", role: "group", "aria-labelledby": id }, h("li", { class: "ws-group-label", id, role: "presentation" }, label), ...items.map((b) => h("li", { role: "none" }, branchRow(b, wtOf(b.branch), b.branch === branch))));
    const openLabel = ext ? (detail.worktrees.length === 1 ? `Checked out in ${shortenHome(detail.worktrees[0].path, home())}` : "Checked out") : "Open in the workspace";
    fill(branchListEl, group("ws-group-open", openLabel, open), group("ws-group-remote", ext ? "Not checked out" : "Not open", closed));
    const rows = [...branchListEl.querySelectorAll(".ws-branch-row")];
    setRovingTabindex(rows, rows.find((r) => r.getAttribute("aria-selected") === "true") ?? rows[0]);
    $("ws-branches-title").textContent = repoName(detail);
    $("ws-repo-url").textContent = detail.url ?? "";
    checkoutChip.hidden = !ext;
    newBranchBtn.hidden = ext;
    legendEl.hidden = ext;
    hintEl.hidden = !ext;
    fetchStatusEl.textContent = detail.last_fetched_at ? `Fetched from origin at ${timeOf(detail.last_fetched_at)}, ${relativeTime(detail.last_fetched_at)}` : "Never fetched from origin";
    if (fetching) fetchStatusEl.textContent = "Fetching from origin…";
    refreshBtn.disabled = fetching;
    refreshBtn.setAttribute("aria-busy", String(fetching));
    refreshBtn.setAttribute("aria-label", `Fetch ${repoName(detail)} from origin`);
    fill(
      fetchNoticeEl,
      fetchRefusal
        ? notice("warning", fetchRefusal.title, fetchRefusal.message, [h("code", { class: "ws-notice-code" }, fetchRefusal.detail)])
        : fetchFailure
          ? notice("warning", "Could not reach origin", detail.last_fetched_at ? `The list shows the last successful fetch at ${timeOf(detail.last_fetched_at)}.` : "Nothing has been fetched yet.", [h("code", { class: "ws-notice-code" }, fetchFailure.split("\n")[0]), h("button", { type: "button", class: "dialog-btn", onClick: () => void loadRepo(detail.repo, { fetch: true }) }, "Try again")])
          : null,
    );
  }

  function projectRow(dirLabel, path, onOpen) {
    return h("li", { class: "ws-project-row" }, icon("deployed_code", "ws-project-icon"), h("span", { class: "ws-project-text" }, h("span", { class: "ws-project-dir" }, dirLabel), h("span", { class: "ws-project-path ws-mono" }, path)), h("button", { type: "button", class: "dialog-btn dialog-btn--confirm", "aria-label": `Open project ${dirLabel}`, onClick: onOpen }, "Open project"));
  }

  async function openProjectAt(dir) {
    const res = await openProject(dir);
    if (res.ok) onOpened();
    else {
      message = res.message;
      render();
    }
  }

  function createProjectForm(wt) {
    const input = h("input", { type: "text", class: "text-field-input ws-mono", value: "design", id: "ws-create-dir", autocomplete: "off", spellcheck: "false" });
    const go = h("button", { type: "button", class: "dialog-btn dialog-btn--confirm" }, "Create project");
    go.addEventListener("click", async () => {
      go.disabled = true;
      const res = await initProject(wt.path, input.value.trim());
      if (res.ok) {
        onOpened();
        return;
      }
      message = res.message;
      go.disabled = false;
      render();
    });
    input.addEventListener("input", () => {
      go.disabled = input.value.trim() === "";
    });
    return h("div", { class: "ws-create" }, h("strong", null, "No artisign project in this branch yet"), h("span", { class: "ws-muted" }, `Create one in a folder of ${wt.branch}. It is committed with the branch like any other file.`), h("div", { class: "text-field" }, h("label", { class: "text-field-label", for: "ws-create-dir" }, "Folder in the branch"), input, h("p", { class: "text-field-hint" }, `Creates ${wt.path}/${input.value}`)), go);
  }

  /** The words of the facts row: "2 commits", "None". */
  const commitsText = (n) => (n > 0 ? `${n} ${n === 1 ? "commit" : "commits"}` : "None");
  const fact = (label, value, warn) => h("div", { class: "ws-fact" }, h("dt", null, label), h("dd", { class: warn ? "is-warn" : null }, warn ? h("span", { class: "ws-dot", "aria-hidden": "true" }) : null, value));

  function renderBranchDetail() {
    const entry = (detail.branches ?? []).find((b) => b.branch === branch);
    if (!entry) return fill(detailEl);
    const wt = detail.worktrees.find((w) => w.branch === branch);
    if (!wt) return renderClosedBranch(entry);
    const ext = isExternal(detail);
    const changeCount = wt.changes ?? 0;
    const ahead = wt.ahead ?? 0;
    // Nothing to review: no Review changes, Commit or Push, only a quiet note (design `workspace-view-no-changes`).
    const quiet = changeCount === 0 && ahead === 0;
    const actions = quiet
      ? h("div", { class: "ws-callout ws-callout--ok" }, h("strong", null, icon("check_circle", "ws-callout-icon"), "Nothing to review"), h("span", null, `${branch} has no uncommitted changes and no commits that origin doesn't have. Changes show up here as soon as an agent writes in this branch.`))
      : [
          h("div", { class: "ws-actions" }, h("button", { type: "button", class: "dialog-btn ws-btn-icon", id: "ws-btn-review", onClick: () => openChanges() }, icon("difference"), "Review changes"), h("button", { type: "button", class: "dialog-btn", id: "ws-btn-commit", disabled: changeCount === 0, onClick: () => openCommit(wt) }, "Commit changes…"), h("button", { type: "button", class: "dialog-btn", id: "ws-btn-push", disabled: ahead === 0, onClick: () => openPush(wt) }, ahead > 0 ? `Push ${ahead} ${ahead === 1 ? "commit" : "commits"}…` : "Push…")),
          ext ? h("p", { class: "ws-hint" }, "artisign commits only the files inside its project folders here. Your other changes in this checkout stay as they are.") : null,
        ];
    fill(
      detailEl,
      h("header", { class: "ws-detail-head" }, h("span", { class: "ws-state" }, icon(ext ? "source" : "folder_open"), ext ? "Checked out in your own folder" : `Open in the workspace${branch === detail.default_branch ? " \u00b7 default branch" : ""}`), h("h2", { class: "ws-detail-name", id: "ws-detail-name" }, branch), h("span", { class: "ws-detail-path ws-mono" }, wt.path)),
      h("dl", { class: "ws-facts" }, fact("To push", commitsText(ahead)), fact("To pull from origin", commitsText(wt.behind ?? 0)), fact("Uncommitted changes", changeCount > 0 ? `${changeCount} ${changeCount === 1 ? "file" : "files"}` : "None", changeCount > 0)),
      actions,
      h("div", { class: "ws-tray-slot", id: "ws-tray-slot" }),
      h(
        "section",
        { class: "ws-projects", "aria-labelledby": "ws-projects-title" },
        h("h3", { id: "ws-projects-title" }, ext ? "Artisign projects in this checkout" : "Artisign projects in this branch"),
        wt.projects?.length ? h("ul", { class: "ws-project-list" }, wt.projects.map((p) => projectRow(p.dir === "." ? wt.branch : p.dir, p.project, () => void openProjectAt(p.project)))) : createProjectForm(wt),
        wt.projects?.length && !ext ? h("p", { class: "ws-hint" }, `A project opened here reads and writes only the files of ${branch}. Agents working in other branches keep their own folders.`) : null,
      ),
      message ? notice("error", message) : null,
    );
  }

  function renderClosedBranch(entry) {
    if (isExternal(detail)) return renderExternalClosedBranch(entry);
    const open = h("button", { type: "button", class: "dialog-btn dialog-btn--confirm", id: "ws-open-branch", autofocus: true }, "Open branch");
    open.addEventListener("click", async () => {
      open.disabled = true;
      const res = await callTool("open_branch", { repo: detail.repo, branch });
      if (res.ok) {
        fetchFailure = res.data.warnings?.find((w) => w.kind === "fetch_failed")?.message ?? fetchFailure;
        await loadRepo(detail.repo);
        return;
      }
      const problem = openBranchProblem(res.error);
      message = problem.message;
      if (problem.reload) await loadRepo(detail.repo);
      else render();
    });
    fill(
      detailEl,
      h("header", { class: "ws-detail-head" }, h("span", { class: "ws-state" }, icon(entry.remote ? "cloud" : "folder"), entry.remote && !entry.local ? "Only on origin" : "Not open"), h("h2", { class: "ws-detail-name", id: "ws-detail-name" }, branch), entry.remote ? h("span", { class: "ws-detail-path ws-mono" }, `origin/${branch}`) : null),
      h("div", { class: "ws-callout" }, h("strong", null, "Not open in the workspace yet"), h("span", null, `Opening gives this branch its own folder${entry.remote ? `, with a local branch that tracks origin/${branch}` : ""}. Branches that are already open, and the agents working in them, stay as they are.`), open),
      message ? notice("error", message) : null,
    );
  }

  /** A branch of a checkout outside the workspace that is not the checked-out one: no Open branch, artisign follows the checkout (design `workspace-view-external-branch`). */
  function renderExternalClosedBranch(entry) {
    const where = detail.worktrees.length === 1 ? shortenHome(detail.worktrees[0].path, home()) : "your checkout";
    const hasCounts = entry.local && entry.ahead !== null && entry.behind !== null;
    fill(
      detailEl,
      h("header", { class: "ws-detail-head" }, h("span", { class: "ws-state" }, icon(entry.local ? "source" : "cloud"), entry.local ? "Not checked out" : "Only on origin, not checked out"), h("h2", { class: "ws-detail-name", id: "ws-detail-name" }, branch), entry.remote ? h("span", { class: "ws-detail-path ws-mono" }, `origin/${branch}`) : null),
      hasCounts ? h("dl", { class: "ws-facts ws-facts--two" }, fact("To push", commitsText(entry.ahead)), fact("To pull from origin", commitsText(entry.behind))) : null,
      h("div", { class: "ws-callout" }, h("strong", null, "This branch has no folder of its own"), h("span", null, `artisign works in the branch that is checked out in ${where} and doesn't open other branches of your own checkouts. Run `, h("code", { class: "ws-mono" }, `git switch ${branch}`), " there, then fetch."), null),
      message ? notice("error", message) : null,
    );
  }

  function renderFolderDetail() {
    const folder = folders().find((f) => f.path === selected.path);
    if (!folder) return fill(detailEl);
    fill(
      detailEl,
      h("header", { class: "ws-detail-head" }, h("span", { class: "ws-state" }, icon("folder"), "Folder on this computer"), h("h2", { class: "ws-detail-name", id: "ws-detail-name" }, folder.name), h("span", { class: "ws-detail-path ws-mono" }, folder.path)),
      h(
        "section",
        { class: "ws-projects", "aria-labelledby": "ws-projects-title" },
        h("h3", { id: "ws-projects-title" }, folder.projects.length === 1 ? "Artisign project in this folder" : "Artisign projects in this folder"),
        h("ul", { class: "ws-project-list" }, folder.projects.map((p) => projectRow(p.name, p.root, () => void openProjectAt(p.root)))),
        h("div", { class: "ws-actions" }, h("button", { type: "button", class: "dialog-btn", id: "ws-new-project", onClick: () => onNewProject(folder.path) }, "New project…")),
      ),
      message ? notice("error", message) : null,
    );
  }

  /** A message in the middle of the detail column: loading, empty, root invalid, a failed load. */
  function renderMessage(title, text, actions = []) {
    fill(detailEl, h("div", { class: "ws-empty" }, h("h2", null, title), h("p", null, text), actions.length ? h("div", { class: "ws-actions" }, actions) : null));
  }

  function render() {
    renderBody();
    renderAgents();
  }

  function renderBody() {
    rootPathEl.textContent = workspaceRoot ? shortenHome(workspaceRoot, home()) : "";
    rootEl.dataset.state = status;
    renderRepoList();
    const showBranches = selected?.type === "repo" && detail !== null && status === "ready";
    const reviewing = showBranches && inChanges;
    branchesCol.hidden = !showBranches || reviewing;
    changesCol.hidden = !reviewing;
    diffCol.hidden = !reviewing;
    detailEl.hidden = reviewing;
    rootEl.dataset.cols = showBranches ? "3" : "2";
    rootEl.dataset.mode = reviewing ? "changes" : "browse";
    if (reviewing) return;
    if (status === "loading") return renderMessage("Loading…", "Reading the workspace.");
    if (status === "error") return renderMessage("Could not read the workspace", message ?? "", [h("button", { type: "button", class: "dialog-btn", onClick: () => void refresh() }, "Try again")]);
    if (showBranches) {
      renderBranches();
      return renderBranchDetail();
    }
    if (selected?.type === "folder") return renderFolderDetail();
    if (selected?.type === "repo") return renderMessage("Loading…", `Reading ${selected.repo}.`);
    if (rootError) return renderMessage("The workspace folder is not usable", rootError);
    if (folders().length === 0) return renderMessage("No repositories yet", "Clone a repository to give each of its branches its own folder, or add a folder that holds an artisign project.", [h("button", { type: "button", class: "dialog-btn dialog-btn--confirm", onClick: () => dialogs.clone.open() }, "Clone repository…"), h("button", { type: "button", class: "dialog-btn", onClick: () => onAddFolder() }, "Add folder…")]);
    renderMessage("Pick a repository or a folder", "Select one in the list to see its branches or projects.");
  }

  // ---- agents ----------------------------------------------------------------------------

  const folderNameOf = (project) => folders().find((f) => f.projects.some((p) => p.root === project))?.name ?? baseOf(parentOf(project));
  const names = () => ({
    repoName: (id) => {
      const r = repos.find((x) => x.repo === id);
      return r ? repoName(r) : baseOf(id);
    },
    folderName: folderNameOf,
  });

  /** Where an agent row leads: its repository (and branch) or its folder; null when the view lists neither. */
  function agentTarget(agent) {
    if (agent.repo !== null) {
      const known = repos.some((r) => r.repo === agent.repo);
      return known ? () => goTo(agent.repo, agent.branch) : null;
    }
    const folder = agent.project ? folders().find((f) => inFolder(agent, f)) : undefined;
    return folder ? () => selectFolder(folder.path) : null;
  }

  /** Selects a repository with a branch (the agents row). The branch stays when the repository has it, else the repository picks its own. */
  function goTo(repo, toBranch) {
    leaveChanges();
    const same = selected?.type === "repo" && selected.repo === repo && detail?.repo === repo;
    selected = { type: "repo", repo };
    message = null;
    if (same) {
      if (toBranch && (detail.branches ?? []).some((b) => b.branch === toBranch)) branch = toBranch;
      render();
      return;
    }
    branch = toBranch;
    fetchFailure = null;
    fetchRefusal = null;
    detail = null;
    render();
    void loadRepo(repo);
  }

  /** @param {HTMLElement} el @param {string} sig */
  function setSignature(el, sig) {
    if (el.dataset.sig === sig) return false;
    el.dataset.sig = sig;
    return true;
  }

  function syncStacks() {
    const list = agents.entries(now());
    const groups = folders();
    for (const slot of rootEl.querySelectorAll(".ws-agent-slot")) {
      const { scope, ref, where, branch: slotBranch } = /** @type {HTMLElement} */ (slot).dataset;
      const folder = scope === "folder" ? groups.find((f) => f.path === ref) : undefined;
      const here = list.filter((a) => (scope === "repo" ? inRepo(a, ref) : scope === "folder" ? folder !== undefined && inFolder(a, folder) : inBranch(a, ref, slotBranch)));
      if (!setSignature(/** @type {HTMLElement} */ (slot), stackSignature(here, where))) continue;
      fill(/** @type {HTMLElement} */ (slot), agentStack(here, where));
    }
  }

  function syncTray() {
    const slot = detailEl.querySelector("#ws-tray-slot");
    if (!slot || !detail || branch === null) return;
    const here = agents.entries(now()).filter((a) => inBranch(a, detail.repo, branch));
    const tray = agentTray(here, now());
    const sig = tray ? tray.textContent + here.map((a) => `${a.key}:${a.variant}`).join(",") : "";
    if (!setSignature(/** @type {HTMLElement} */ (slot), sig)) return;
    fill(/** @type {HTMLElement} */ (slot), tray);
  }

  function syncAgentSection() {
    const list = agents.entries(now());
    const label = names();
    const sig = list.map((a) => `${a.key}:${a.variant}:${a.active}:${a.repo}:${a.branch}:${a.project}:${a.tool}:${Math.floor((now() - a.last_at) / 60_000)}`).join("|") + `|${repos.map((r) => r.repo).join(",")}`;
    agentCountEl.textContent = countText(list);
    agentEmptyEl.hidden = list.length > 0;
    if (!setSignature(agentListEl, sig)) return;
    const focused = document.activeElement instanceof HTMLElement && agentListEl.contains(document.activeElement) ? document.activeElement.closest("[data-agent]")?.getAttribute("data-agent") : null;
    fill(agentListEl, list.map((a) => agentRow(a, list, { now: now(), names: label, onPick: agentTarget(a) })));
    if (focused) /** @type {HTMLElement | undefined} */ ([...agentListEl.querySelectorAll("[data-agent]")].find((el) => el.getAttribute("data-agent") === focused))?.focus();
  }

  /** The stacks on the rows, the Agents section and the tray of the selected branch. Cheap to call: what did not change is not rebuilt. */
  function renderAgents() {
    syncStacks();
    syncAgentSection();
    syncTray();
    scheduleAgentTick();
  }

  /** The picture changes by itself while nothing arrives: an agent turns idle, one drops out, "just now" ages. */
  function scheduleAgentTick() {
    if (agentTimer !== null) clearTimeout(agentTimer);
    agentTimer = null;
    if (!shown) return;
    const next = agents.nextChange(now());
    if (next === null) return;
    const anyActive = agents.entries(now()).some((a) => a.active);
    agentTimer = setTimeout(renderAgents, Math.max(1000, Math.min(next, anyActive ? 10_000 : 30_000)));
  }

  /** What the commit and push dialogs need to know about a checkout outside the workspace. */
  const externalInfo = () => (isExternal(detail) ? { name: repoName(detail), path: shortenHome(detail.repo, home()) } : null);

  function openCommit(wt) {
    const ext = externalInfo();
    dialogs.commit.open({
      repo: detail.repo,
      branch: wt.branch,
      changes: wt.changes ?? 0,
      ahead: wt.ahead ?? 0,
      onPush: () => openPush(detail.worktrees.find((w) => w.branch === wt.branch) ?? wt),
      external: ext ? { ...ext, projectDirs: (wt.projects ?? []).map((p) => p.dir) } : undefined,
    });
  }

  function openPush(wt) {
    const ext = externalInfo();
    dialogs.push.open({ repo: detail.repo, name: ext?.name, path: ext?.path, url: detail.url, branch: wt.branch, ahead: wt.ahead ?? 0, changes: wt.changes ?? 0, onCommit: () => openCommit(wt), onNewBranch: () => openNewBranch() });
  }

  function openNewBranch() {
    if (!detail || isExternal(detail)) return;
    dialogs.branch.open({ repo: detail.repo, branches: (detail.branches ?? []).map((b) => b.branch), defaultBranch: detail.default_branch });
  }

  $("ws-clone").addEventListener("click", () => dialogs.clone.open());
  $("ws-add-folder").addEventListener("click", () => onAddFolder());
  newBranchBtn.addEventListener("click", openNewBranch);
  refreshBtn.addEventListener("click", () => detail && void loadRepo(detail.repo, { fetch: true }));
  for (const list of [repoListEl, branchListEl, agentListEl]) {
    list.addEventListener("keydown", (evt) => {
      handleListArrowKeys(evt, [...list.querySelectorAll('[role="option"], .ws-agent-row:not(:disabled)')], { wrap: false });
    });
  }
  rootEl.addEventListener("keydown", (evt) => {
    if (changes.handleKey(evt)) return;
    if (evt.key === "Escape" && !evt.defaultPrevented && !document.querySelector("dialog[open]")) {
      evt.preventDefault();
      // Changes mode is one step in: Esc goes back to the branches first, then closes the view.
      if (inChanges) leaveChanges({ focus: true });
      else hide();
    }
  });

  let shown = false;
  function show() {
    shown = true;
    rootEl.hidden = false;
    status = repos.length === 0 && detail === null ? "loading" : status;
    render();
    void refresh().then(() => {
      if (!shown) return;
      const row = /** @type {HTMLElement | null} */ (rootEl.querySelector('.ws-repo-row[tabindex="0"]'));
      row?.focus();
    });
  }
  function hide() {
    shown = false;
    rootEl.hidden = true;
    inChanges = false;
    changes.close();
    if (agentTimer !== null) clearTimeout(agentTimer);
    agentTimer = null;
  }

  return {
    show,
    hide,
    isShown: () => shown,
    refresh,
    /** The folders list follows the projects the preview knows. */
    renderFolders: () => shown && render(),
    /** Selects a branch of a repository (from the branch menu: Show in workspace). */
    showBranch(repo, toBranch) {
      inChanges = false;
      changes.close();
      selected = { type: "repo", repo };
      branch = toBranch;
      show();
    },
    /** New branch… for a repository that may not be the selected one (the branch menu). */
    async openNewBranchFor(repo) {
      if (detail?.repo !== repo) {
        selected = { type: "repo", repo };
        await loadRepo(repo);
      }
      openNewBranch();
    },
    /** The daemon's latest presence snapshot (the `agents` event of /events): what the rows, the Agents section and the tray show. */
    setAgents(list) {
      agents.set(list);
      if (shown) renderAgents();
    },
    /** The event stream (re)connected: the snapshots in between are lost, so the Open view reads the presence again with the next `list_repos`. A hidden view reads it when it is shown. */
    resync() {
      return shown ? refresh() : Promise.resolve();
    },
    openCommit: (repo, toBranch) => withBranch(repo, toBranch, openCommit),
    openPush: (repo, toBranch) => withBranch(repo, toBranch, openPush),
  };

  /** Loads the repository when it is not the selected one, then runs `fn` with the branch's worktree. */
  async function withBranch(repo, toBranch, fn) {
    if (detail?.repo !== repo) {
      selected = { type: "repo", repo };
      await loadRepo(repo);
    }
    const wt = detail?.worktrees.find((w) => w.branch === toBranch);
    if (wt) fn(wt);
  }
}
