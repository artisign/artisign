// The pure rules of the Open view (CHR-1412, design `workspace-view`, tag note chr-1410): what the lists show and which state each backend reason leads to. No DOM, no fetch.

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/**
 * @param {string | null} iso `last_fetched_at`
 * @param {number} [now]
 */
export function relativeTime(iso, now = Date.now()) {
  if (iso === null || iso === undefined) return "never fetched";
  const diff = Math.max(0, now - Date.parse(iso));
  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} h ago`;
  if (diff < 2 * DAY) return "yesterday";
  return `${Math.floor(diff / DAY)} days ago`;
}

/** @param {number} n @param {string} one @param {string} many */
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export const isExternal = (repo) => repo.kind === "external";

/** What a repository is called: an external one is its folder name (its `repo` is the absolute path), a workspace one its `repo`. */
export const repoName = (repo) => repo.name ?? repo.repo;

/** The meta line of a repository row: `main · 3 open · fetched 2 min ago`; for a checkout outside the workspace `design/menu-page · ~/code/cafe-website`. */
export function repoMeta(repo, now = Date.now(), home = "") {
  if (isExternal(repo)) return [repo.worktrees[0]?.branch, shortenHome(repo.repo, home)].filter(Boolean).join(" · ");
  const parts = [];
  if (repo.default_branch) parts.push(repo.default_branch);
  parts.push(`${repo.worktrees.length} open`);
  const when = relativeTime(repo.last_fetched_at ?? null, now);
  parts.push(when === "never fetched" ? when : `fetched ${when}`);
  return parts.join(" · ");
}

/**
 * Status text of a branch: the change count (orange) and the sync state.
 * @param {{ ahead: number | null, behind: number | null }} entry
 * @param {number} changes
 */
export function branchStatus(entry, changes) {
  let sync = null;
  if (entry.ahead !== null && entry.behind !== null) {
    if (entry.ahead > 0) sync = `${entry.ahead} to push`;
    else if (entry.behind > 0) sync = `${entry.behind} to pull`;
    else sync = "Up to date";
  }
  return { changes: changes > 0 ? count(changes, "change", "changes") : null, sync };
}

/** The status of a local branch that is not checked out: "2 ahead · 1 behind", "Up to date", "Local only". */
export function closedBranchStatus(entry) {
  const ahead = entry.ahead ?? 0;
  if (entry.behind === null || entry.behind === undefined) return ahead > 0 ? `${ahead} ahead` : "Local only";
  if (ahead === 0 && entry.behind === 0) return "Up to date";
  return [ahead > 0 ? `${ahead} ahead` : null, entry.behind > 0 ? `${entry.behind} behind` : null].filter(Boolean).join(" · ");
}

/** The default branch first, then by name. */
export function sortBranches(list, defaultBranch) {
  return [...list].sort((a, b) => (a.branch === defaultBranch ? -1 : b.branch === defaultBranch ? 1 : a.branch.localeCompare(b.branch)));
}

/** Paths come from the daemon as path.resolve gave them: "/" on POSIX, "\\" on Windows. Compared with "/" and, on a drive path (a Windows file system), without regard to case. */
const slashed = (path) => path.replace(/\\/g, "/").replace(/(.)\/+$/, "$1");
const isDrivePath = (path) => /^[A-Za-z]:/.test(path);
const lastSep = (path) => Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
const fold = (path) => (isDrivePath(path) ? path.toLowerCase() : path);

export function shortenHome(path, home) {
  if (!home) return path;
  const p = fold(slashed(path));
  const h = fold(slashed(home));
  if (p === h) return "~";
  return p.startsWith(`${h}/`) ? `~${path.slice(home.replace(/[\\/]+$/, "").length)}` : path;
}

export const parentOf = (path) => {
  const at = lastSep(path);
  if (at < 0) return path;
  const parent = path.slice(0, at);
  if (parent === "") return path.slice(0, 1);
  return /^[A-Za-z]:$/.test(parent) ? path.slice(0, at + 1) : parent;
};
export const baseOf = (path) => path.slice(lastSep(path) + 1);
export const inside = (path, dir) => {
  const p = fold(slashed(path));
  const d = fold(slashed(dir));
  return p === d || p.startsWith(d.endsWith("/") ? d : `${d}/`);
};

/**
 * Folders: the projects the preview knows (open, then recent) whose root lies outside the workspace root and in no worktree of a listed repository (a checkout outside the workspace is listed under Repositories instead), grouped by their parent folder, newest first.
 * @param {{ open: { root: string, name: string }[], recent: string[] }} state
 * @param {string | null} workspaceRoot
 * @param {string} [home]
 * @param {{ repo: string, worktrees: { path: string, branch: string }[] }[]} [repos] the repositories of `list_repos`
 */
export function groupFolders(state, workspaceRoot, home = "", repos = []) {
  const seen = new Set();
  const projects = [];
  for (const p of state.open ?? []) projects.push({ root: p.root, name: p.name || baseOf(p.root) });
  for (const root of state.recent ?? []) projects.push({ root, name: baseOf(root) });
  const groups = new Map();
  for (const p of projects) {
    if (seen.has(p.root) || (workspaceRoot && inside(p.root, workspaceRoot)) || ownerOfProject(p.root, repos)) continue;
    seen.add(p.root);
    const path = parentOf(p.root);
    if (!groups.has(path)) groups.set(path, { name: baseOf(path) || path, path, projects: [] });
    groups.get(path).projects.push({ name: p.name, root: p.root });
  }
  return [...groups.values()].map((g) => ({ ...g, meta: `${shortenHome(g.path, home)} · ${count(g.projects.length, "project", "projects")}` }));
}

/**
 * Which repository and branch a project belongs to: its root lies in a worktree of `list_repos`.
 * @returns {{ repo: string, branch: string, dir: string } | null}
 */
export function ownerOfProject(root, repos) {
  for (const repo of repos) {
    for (const wt of repo.worktrees) {
      if (!inside(root, wt.path)) continue;
      const base = slashed(wt.path);
      const dir = slashed(root).length === base.length ? "." : slashed(root).slice(base.length + 1);
      return { repo: repo.repo, branch: wt.branch, dir };
    }
  }
  return null;
}

/** The folder name proposed for a clone: the last URL segment without `.git`. */
export function cloneFolderName(url) {
  const trimmed = url.trim().replace(/\/+$/, "");
  const last = trimmed.split(/[/:]/).pop() ?? "";
  return last.replace(/\.git$/, "");
}

/** The folder a branch gets inside its repository: `/` is `%2F`. */
export function branchFolder(branch) {
  return branch.replace(/%/g, "%25").replace(/\//g, "%2F");
}

const firstLine = (message) => String(message ?? "").split("\n")[0];

/** @typedef {{ code?: string, reason?: string, message?: string }} ToolFailure */

/** @param {ToolFailure} err */
export function cloneProblem(err) {
  switch (err.reason) {
    case "url_scheme":
      return { state: "invalid-url", field: "url", message: "Invalid URL. Use an https:// or ssh address, like git@github.com:acme/cafe-finder.git" };
    case "url_local":
      return { state: "invalid-url", field: "url", message: "A local path cannot be cloned here. Use an https:// or ssh address, like git@github.com:acme/cafe-finder.git" };
    case "url_credentials":
      return { state: "invalid-url", field: "url", message: "Leave the user name and password out of the URL. Git uses the credentials set up on this computer." };
    case "invalid_name":
      return { state: "invalid-name", field: "name", message: "Use letters, digits, dot, dash or underscore, starting with a letter or digit." };
    case "repo_exists":
      return { state: "exists", field: "name", message: "A repository with this folder name is already in the workspace. Pick another folder name, or select it in the list." };
    case "workspace_root_invalid":
      return { state: "root-invalid", message: err.message ?? "The workspace folder is not usable." };
    case "empty_repository":
      return { state: "failed", detail: firstLine(err.message), message: "This repository has no commits yet, so there is no branch to open." };
    default:
      return { state: "failed", detail: firstLine(err.message), message: "Could not clone the repository." };
  }
}

/** @param {ToolFailure} err @param {{ branch?: string, base?: string, repo?: string }} [ctx] */
export function branchProblem(err, ctx = {}) {
  switch (err.reason) {
    case "invalid_branch":
      return { state: "invalid", field: "branch", message: "This is not a valid branch name. Avoid spaces, \"..\", \"~\", \"^\", \":\" and a trailing \"/\"." };
    case "branch_exists":
      return { state: "exists", field: "branch", message: `A branch named ${ctx.branch ?? "this"} already exists.` };
    case "base_not_found":
      return { state: "base", field: "base", message: `${ctx.base ?? "The base branch"} is no longer on origin. Pick another branch to start from.` };
    case "folder_exists":
      return { state: "folder", field: "branch", message: `A folder named ${branchFolder(ctx.branch ?? "")} is already in ${ctx.repo ?? "this repository"}.` };
    case "repo_not_found":
      return { state: "gone", reload: true, message: "This repository is no longer in the workspace." };
    default:
      return { state: "failed", message: firstLine(err.message) || "Could not create the branch." };
  }
}

/** @param {ToolFailure} err */
export function openBranchProblem(err) {
  switch (err.reason) {
    case "branch_not_found":
      return { reload: true, message: "This branch is no longer on origin. The list was reloaded." };
    case "folder_exists":
      return { reload: false, message: "A folder that is not this branch is in the way. Move or delete it, then open the branch again." };
    case "repo_not_found":
      return { reload: true, message: "This repository is no longer in the workspace." };
    default:
      return { reload: false, message: firstLine(err.message) || "Could not open the branch." };
  }
}

/** @param {ToolFailure} err */
export function commitProblem(err) {
  switch (err.reason) {
    case "operation_in_progress":
      return { reload: false, message: "A merge or rebase is unfinished in this folder. Finish or abort it with git, then commit." };
    case "worktree_not_found":
      return { reload: true, message: "This branch is no longer open in the workspace." };
    default:
      return { reload: false, message: firstLine(err.message) || "Could not commit." };
  }
}

const ORIGIN_RULE = "artisign pushes only to an origin with an ssh:// or https:// address, or the git@host:path form, and checks it before it connects. Push this branch from a terminal yourself, or point origin at your git host.";

/** A fetch that was refused before it started (`origin_unsupported`, an external repository): the same words as the push dialog. */
export function fetchRefused(err) {
  return err.reason === "origin_unsupported" ? { title: "artisign can't fetch from this origin", detail: firstLine(err.message), message: ORIGIN_RULE.replace("pushes only to", "talks only to").replace("Push this branch from a terminal yourself, or point", "Fetch with git in a terminal yourself, or point") } : null;
}

/**
 * Which folder rows could not be read as a repository: `external_unreadable` warnings of `list_repos` carry the repository id or the folder root.
 * @param {{ kind: string, repo?: string }[]} warnings
 * @param {{ path: string, projects: { root: string }[] }} folder
 */
export function folderUnreadable(warnings, folder) {
  return (warnings ?? []).some((w) => w.kind === "external_unreadable" && w.repo && (inside(w.repo, folder.path) || folder.projects.some((p) => inside(p.root, w.repo))));
}

/** @param {ToolFailure} err */
export function pushProblem(err) {
  switch (err.reason) {
    case "protected_branch":
      return { state: "protected", reload: false, message: "The default branch, main and master are never pushed from here. Create a new branch from these commits and push that." };
    case "github_changes":
      return { state: "github", reload: false, message: "A commit changes files under .github/. artisign never pushes workflow changes. Remove them from the branch, then push again." };
    case "non_fast_forward":
      return { state: "non-ff", reload: false, message: "origin has commits this branch does not have, so a push would overwrite them. Update the branch with git (pull or rebase), then push again." };
    case "origin_unsupported":
      return { state: "origin", reload: false, title: "Nothing was pushed: artisign can't push to this origin", detail: firstLine(err.message), message: ORIGIN_RULE };
    case "default_branch_unknown":
      return { state: "error", reload: false, message: "artisign can't tell which branch is the default on origin, so nothing was pushed. Fetch again and retry." };
    case "push_log_unwritable":
      return { state: "error", reload: false, message: "artisign couldn't write its push log, so nothing was pushed." };
    case "branch_not_found":
      return { state: "error", reload: true, message: "This branch no longer exists here." };
    default:
      return { state: "error", reload: false, message: firstLine(err.message) || "Could not push." };
  }
}
