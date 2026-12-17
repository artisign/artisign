// The Open view (CHR-1412, design `workspace-view`): one place to open anything — repositories with their branches, and plain folders. Three columns: Open (repositories + folders) | Branches | Detail. Data comes from the workspace tools (workspace-api.js, `list_repos` first of all) and from the projects the preview already knows; what the lists show and which reason leads to which state is workspace-data.js. The view never opens a branch by selecting it: opening creates a folder, so it is the explicit "Open branch" action.

import { h, icon, fill } from "./usecases-dom.js";
import { handleListArrowKeys, setRovingTabindex } from "./menu-keys.js";
import { callTool } from "./workspace-api.js";
import { createWorkspaceDialogs, notice } from "./workspace-dialogs.js";
import { branchStatus, groupFolders, openBranchProblem, relativeTime, repoMeta, shortenHome, sortBranches } from "./workspace-data.js";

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
 * }} options
 */
export function createWorkspaceView({ rootEl, getProjects, home = () => "", openProject, initProject, onAddFolder, onNewProject, onOpened, onWorktreeChanged = () => {} }) {
  const $ = (id) => /** @type {HTMLElement} */ (rootEl.querySelector(`#${id}`));
  const repoListEl = $("ws-repo-list");
  const branchesCol = $("ws-col-branches");
  const branchListEl = $("ws-branch-list");
  const detailEl = $("ws-col-detail");
  const fetchStatusEl = $("ws-fetch-status");
  const fetchNoticeEl = $("ws-fetch-notice");
  const refreshBtn = $("ws-refresh");
  const rootPathEl = $("ws-root-path");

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
      void reloadRepo();
      onWorktreeChanged();
    },
    onPushed: () => {
      void reloadRepo();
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
      message = res.error.message;
      render();
      return;
    }
    detail = res.data.repos[0];
    const failure = res.data.warnings.find((w) => w.kind === "fetch_failed");
    if (fetch || failure) fetchFailure = failure?.message ?? null;
    const summary = repos.findIndex((r) => r.repo === name);
    if (summary !== -1) repos[summary] = { ...repos[summary], last_fetched_at: detail.last_fetched_at, worktrees: detail.worktrees };
    const names = (detail.branches ?? []).map((b) => b.branch);
    if (branch === null || !names.includes(branch)) branch = detail.default_branch && names.includes(detail.default_branch) ? detail.default_branch : (names[0] ?? null);
    render();
  }

  const reloadRepo = () => (selected?.type === "repo" ? loadRepo(selected.repo) : Promise.resolve());

  async function selectAfter(repo, toBranch) {
    selected = { type: "repo", repo };
    branch = toBranch;
    await refresh();
  }

  function selectRepo(name) {
    selected = { type: "repo", repo: name };
    branch = null;
    fetchFailure = null;
    message = null;
    detail = null;
    render();
    void loadRepo(name);
  }

  function selectFolder(path) {
    selected = { type: "folder", path };
    message = null;
    render();
  }

  // ---- rendering -------------------------------------------------------------

  function folders() {
    return groupFolders(getProjects(), workspaceRoot, home());
  }

  /** A row of the left list. */
  function repoRow(id, name, meta, isSelected, iconName, onPick) {
    return h(
      "button",
      { type: "button", class: "ws-repo-row", role: "option", id, "aria-selected": String(isSelected), onClick: onPick },
      icon(isSelected && iconName === "folder" ? "folder_open" : iconName, "ws-repo-icon"),
      h("span", { class: "ws-repo-text" }, h("span", { class: "ws-repo-name" }, name), h("span", { class: "ws-repo-meta" }, meta)),
      icon("chevron_right", "ws-repo-chevron"),
    );
  }

  function renderRepoList() {
    const list = folders();
    const groups = [];
    if (repos.length > 0) {
      groups.push(
        h("ul", { class: "ws-group", role: "group", "aria-labelledby": "ws-group-repos" }, h("li", { class: "ws-group-label", id: "ws-group-repos", role: "presentation" }, "Repositories"), ...repos.map((r) => h("li", { role: "none" }, repoRow(`ws-repo-${r.repo}`, r.repo, repoMeta(r), selected?.type === "repo" && selected.repo === r.repo, "folder", () => selectRepo(r.repo))))),
      );
    }
    if (list.length > 0) {
      groups.push(
        h("ul", { class: "ws-group", role: "group", "aria-labelledby": "ws-group-folders" }, h("li", { class: "ws-group-label", id: "ws-group-folders", role: "presentation" }, "Folders"), ...list.map((f) => h("li", { role: "none" }, repoRow(`ws-folder-${f.name}`, f.name, f.meta, selected?.type === "folder" && selected.path === f.path, "folder", () => selectFolder(f.path))))),
      );
    }
    fill(repoListEl, groups);
    const rows = [...repoListEl.querySelectorAll(".ws-repo-row")];
    setRovingTabindex(rows, rows.find((r) => r.getAttribute("aria-selected") === "true") ?? rows[0]);
  }

  function branchRow(entry, wt, isSelected) {
    const open = wt !== undefined;
    const st = open ? branchStatus(wt, wt.changes ?? 0) : { changes: null, sync: null };
    const isDefault = entry.branch === detail.default_branch;
    return h(
      "button",
      { type: "button", class: `ws-branch-row${open ? "" : " is-remote"}${isDefault ? " is-trunk" : ""}`, role: "option", "aria-selected": String(isSelected), dataset: { branch: entry.branch }, onClick: () => {
        branch = entry.branch;
        message = null;
        render();
      } },
      h("span", { class: "ws-rail-node", "aria-hidden": "true" }),
      h("span", { class: "ws-branch-name" }, entry.branch),
      isDefault ? h("span", { class: "ws-badge" }, "default") : null,
      h("span", { class: "ws-branch-status" }, st.changes ? h("span", { class: "ws-changes" }, h("span", { class: "ws-dot", "aria-hidden": "true" }), st.changes) : null, open ? st.sync : entry.remote ? [icon("cloud", "ws-cloud"), "origin"] : "Not open"),
    );
  }

  function renderBranches() {
    const all = sortBranches(detail.branches ?? [], detail.default_branch);
    const wtOf = (name) => detail.worktrees.find((w) => w.branch === name);
    const open = all.filter((b) => b.worktree !== null);
    const closed = all.filter((b) => b.worktree === null);
    const group = (id, label, items) =>
      items.length === 0 ? null : h("ul", { class: "ws-group", role: "group", "aria-labelledby": id }, h("li", { class: "ws-group-label", id, role: "presentation" }, label), ...items.map((b) => h("li", { role: "none" }, branchRow(b, wtOf(b.branch), b.branch === branch))));
    fill(branchListEl, group("ws-group-open", "Open in the workspace", open), group("ws-group-remote", "Not open", closed));
    const rows = [...branchListEl.querySelectorAll(".ws-branch-row")];
    setRovingTabindex(rows, rows.find((r) => r.getAttribute("aria-selected") === "true") ?? rows[0]);
    $("ws-branches-title").textContent = detail.repo;
    $("ws-repo-url").textContent = detail.url ?? "";
    fetchStatusEl.textContent = detail.last_fetched_at ? `Fetched from origin at ${timeOf(detail.last_fetched_at)}, ${relativeTime(detail.last_fetched_at)}` : "Never fetched from origin";
    if (fetching) fetchStatusEl.textContent = "Fetching from origin…";
    refreshBtn.disabled = fetching;
    refreshBtn.setAttribute("aria-busy", String(fetching));
    refreshBtn.setAttribute("aria-label", `Fetch ${detail.repo} from origin`);
    fill(
      fetchNoticeEl,
      fetchFailure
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

  function renderBranchDetail() {
    const entry = (detail.branches ?? []).find((b) => b.branch === branch);
    if (!entry) return fill(detailEl);
    const wt = detail.worktrees.find((w) => w.branch === branch);
    if (!wt) return renderClosedBranch(entry);
    const changes = wt.changes ?? 0;
    const ahead = wt.ahead ?? 0;
    const fact = (label, value, warn) => h("div", { class: "ws-fact" }, h("dt", null, label), h("dd", { class: warn ? "is-warn" : null }, warn ? h("span", { class: "ws-dot", "aria-hidden": "true" }) : null, value));
    const commitBtn = h("button", { type: "button", class: "dialog-btn", id: "ws-btn-commit", disabled: changes === 0, onClick: () => openCommit(wt) }, "Commit changes…");
    const pushBtn = h("button", { type: "button", class: "dialog-btn", id: "ws-btn-push", disabled: ahead === 0, onClick: () => openPush(wt) }, ahead > 0 ? `Push ${ahead} ${ahead === 1 ? "commit" : "commits"}…` : "Push…");
    fill(
      detailEl,
      h("header", { class: "ws-detail-head" }, h("span", { class: "ws-state" }, icon("folder_open"), "Open in the workspace"), h("h2", { class: "ws-detail-name", id: "ws-detail-name" }, branch), h("span", { class: "ws-detail-path ws-mono" }, wt.path)),
      h("dl", { class: "ws-facts" }, fact("To push", ahead > 0 ? `${ahead} ${ahead === 1 ? "commit" : "commits"}` : "None"), fact("To pull from origin", (wt.behind ?? 0) > 0 ? `${wt.behind} ${wt.behind === 1 ? "commit" : "commits"}` : "None"), fact("Uncommitted changes", changes > 0 ? `${changes} ${changes === 1 ? "file" : "files"}` : "None", changes > 0)),
      h("div", { class: "ws-actions" }, commitBtn, pushBtn),
      h(
        "section",
        { class: "ws-projects", "aria-labelledby": "ws-projects-title" },
        h("h3", { id: "ws-projects-title" }, "Artisign projects in this branch"),
        wt.projects?.length ? h("ul", { class: "ws-project-list" }, wt.projects.map((p) => projectRow(p.dir === "." ? wt.branch : p.dir, p.project, () => void openProjectAt(p.project)))) : createProjectForm(wt),
        wt.projects?.length ? h("p", { class: "ws-hint" }, `A project opened here reads and writes only the files of ${branch}. Agents working in other branches keep their own folders.`) : null,
      ),
      message ? notice("error", message) : null,
    );
  }

  function renderClosedBranch(entry) {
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
    rootPathEl.textContent = workspaceRoot ? shortenHome(workspaceRoot, home()) : "";
    rootEl.dataset.state = status;
    renderRepoList();
    const showBranches = selected?.type === "repo" && detail !== null && status === "ready";
    branchesCol.hidden = !showBranches;
    rootEl.dataset.cols = showBranches ? "3" : "2";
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

  function openCommit(wt) {
    dialogs.commit.open({ repo: detail.repo, branch: wt.branch, changes: wt.changes ?? 0, onPush: () => openPush(detail.worktrees.find((w) => w.branch === wt.branch) ?? wt) });
  }

  function openPush(wt) {
    dialogs.push.open({ repo: detail.repo, url: detail.url, branch: wt.branch, ahead: wt.ahead ?? 0, changes: wt.changes ?? 0, onCommit: () => openCommit(wt), onNewBranch: () => openNewBranch() });
  }

  function openNewBranch() {
    if (!detail) return;
    dialogs.branch.open({ repo: detail.repo, branches: (detail.branches ?? []).map((b) => b.branch), defaultBranch: detail.default_branch });
  }

  $("ws-clone").addEventListener("click", () => dialogs.clone.open());
  $("ws-add-folder").addEventListener("click", () => onAddFolder());
  $("ws-new-branch").addEventListener("click", openNewBranch);
  refreshBtn.addEventListener("click", () => detail && void loadRepo(detail.repo, { fetch: true }));
  for (const list of [repoListEl, branchListEl]) {
    list.addEventListener("keydown", (evt) => {
      handleListArrowKeys(evt, [...list.querySelectorAll('[role="option"]')], { wrap: false });
    });
  }
  rootEl.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape" && !evt.defaultPrevented && !document.querySelector("dialog[open]")) {
      evt.preventDefault();
      hide();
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
