// The pure rules of the workspace's calls (CHR-1412): paths, names, the branch picker's status and which state each backend reason leads to (the rows' rules are workspace-list.js). No DOM, no fetch.

/** @param {number} n @param {string} one @param {string} many */
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export const isExternal = (repo) => repo.kind === "external";

/** What a repository is called: an external one is its folder name (its `repo` is the absolute path), a workspace one its `repo`. */
export const repoName = (repo) => repo.name ?? repo.repo;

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
/**
 * What a folder without git is shown with (CHR-1566): a single project lends it its own folder, unless that is called `design`;
 * otherwise it is the parent. A parent without a name, a drive root, shows its path.
 * @param {string[]} roots the roots of the folder's projects, which share their parent
 */
export function folderLabel(roots) {
  const path = roots.length === 1 && baseOf(roots[0]) !== "design" ? roots[0] : parentOf(roots[0]);
  return { name: baseOf(path) || path, path };
}

export const inside = (path, dir) => {
  const p = fold(slashed(path));
  const d = fold(slashed(dir));
  return p === d || p.startsWith(d.endsWith("/") ? d : `${d}/`);
};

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

// `branch_checked_out`, `branch_not_found`, `folder_exists` and `workspace_root_invalid` have more than one cause each, and
// the preview never parses a message: a neutral title, the daemon's message unchanged, one next step (tag note chr-1535).
// Backticks in a next step are set in the code font.
const CHECKED_OUT = {
  title: "git is still using this branch or its folder",
  next: "If a rebase or bisect is running on this branch, finish or abort it. If git still lists a folder that is gone and you no longer need it, run `git worktree remove` with its path in the repository. Then try again.",
};
const NOT_FOUND = { title: "artisign can't find this branch", next: "If origin could not be read, check the connection and git's access to it, then try again." };
const FOLDER_TITLE = "The folder for this branch is already taken";
const rootProblem = (name) => ({
  title: `artisign can't use the workspace folder for ${name}`,
  next: "Nothing was created. Set `workspaceRoot` in config.json, or the `ARTISIGN_WORKSPACE` environment variable, to a folder outside this repository where artisign can write. Then restart artisign.",
});

/**
 * A new branch that `open_branch` refused. `detail` is the daemon's message, `next` the step the preview adds.
 * @param {ToolFailure} err
 * @param {{ branch?: string, base?: string, repo?: string, external?: boolean, remoteOnly?: boolean }} [ctx] `repo` is the repository's name; `base` the one that was sent
 * @returns {{ state: string, field?: "branch" | "base", message?: string, title?: string, detail?: string, next?: string, reload?: boolean }}
 */
export function branchProblem(err, ctx = {}) {
  const detail = String(err.message ?? "");
  switch (err.reason) {
    case "invalid_branch":
      return { state: "invalid", field: "branch", message: "Not a valid branch name. Leave out spaces and ~ ^ : ? * [ \\, and don\u2019t start with a dash." };
    case "branch_exists":
      return { state: "exists", field: "branch", message: `${ctx.branch} already exists${ctx.remoteOnly ? " on origin" : ""}. Open it instead, or pick another name.` };
    case "base_not_found":
      if (!ctx.base) return { state: "no-default", field: "base" };
      return { state: "base", field: "base", message: `${ctx.base} no longer exists. Pick another branch to start from.` };
    case "folder_exists":
      return { state: "folder", field: "branch", title: FOLDER_TITLE, detail, next: "Pick another branch name, or move that folder and try again." };
    case "branch_checked_out":
      return { state: "checked-out", ...CHECKED_OUT, detail };
    case "branch_not_found":
      return { state: "not-found", ...NOT_FOUND, detail };
    case "workspace_root_invalid":
      if (ctx.external) return { state: "root-inside", ...rootProblem(ctx.repo), detail };
      break;
    case "repo_not_found":
      return { state: "gone", reload: true, message: "This repository is no longer in the workspace." };
    case "git_failed":
      return { state: "git", title: "git could not create the branch", detail: firstLine(detail) };
  }
  return { state: "failed", message: firstLine(err.message) || "Could not create the branch." };
}

/**
 * A click on (or Open of) an existing branch that `open_branch` refused.
 * @param {ToolFailure} err
 * @param {{ repo?: string, external?: boolean }} [ctx] `repo` is the repository's name
 * @returns {{ title: string, message?: string, detail?: string, next?: string, reload: boolean, retry: boolean }}
 */
export function openBranchProblem(err, ctx = {}) {
  const detail = String(err.message ?? "");
  const title = "This branch could not be opened";
  switch (err.reason) {
    case "branch_not_found":
      return { ...NOT_FOUND, detail, reload: true, retry: true };
    case "folder_exists":
      return { title: FOLDER_TITLE, detail, next: "Move or rename that folder, then try again.", reload: false, retry: true };
    case "branch_checked_out":
      return { ...CHECKED_OUT, detail, reload: false, retry: true };
    case "workspace_root_invalid":
      if (ctx.external) return { ...rootProblem(ctx.repo), detail, reload: false, retry: false };
      break;
    case "repo_not_found":
      return { title, message: "This repository is no longer in the workspace.", reload: true, retry: false };
  }
  return { title, message: firstLine(err.message) || "Could not open the branch.", reload: false, retry: true };
}

/**
 * The folder a project gets inside a branch, or null when the entry is not inside it: empty, the branch folder itself,
 * absolute, or with a `..`. At the top level artisign would commit every uncommitted file of the human.
 * @param {string} value
 */
export function folderInBranch(value) {
  const text = value.trim();
  if (/^([/\\]|[A-Za-z]:)/.test(text)) return null;
  const parts = text.split(/[/\\]+/).filter((p) => p !== "" && p !== ".");
  return parts.length === 0 || parts.includes("..") ? null : parts.join("/");
}

export const samePath = (a, b) => fold(slashed(a)) === fold(slashed(b));

/** Whether Create branch sends `base`: always for the branch the dialog was opened from, else only for one that is not the default. */
export const sendsBase = (base, openedFrom, defaultBranch) => !!base && (base === openedFrom || base !== defaultBranch);

/**
 * The hint of Start from: where the new branch starts. Only a fetched start is called the latest of origin.
 * @param {{ base: string, openedFrom: string | null, detail: any, repoName: string }} model `detail`: the repository as `list_repos {repo}` returns it
 */
export function startHint({ base, openedFrom, detail, repoName: name }) {
  if (!base) return detail.default_branch ? "" : `artisign doesn\u2019t know the default branch of ${name}, so pick the one to start from.`;
  const local = detail.branches?.find((b) => b.branch === base)?.local;
  if (sendsBase(base, openedFrom, detail.default_branch) && local) return `The branch starts from your local ${base}, including commits that are not on origin.`;
  return detail.url ? `artisign fetches origin first, so the branch starts from the latest ${base}.` : `The branch starts from your local ${base}.`;
}

/** What New branch says about the human's checkout of an external repository. `repo` is its path. */
export function checkoutNote(detail) {
  const checkout = detail.worktrees?.find((w) => samePath(w.path, detail.repo));
  if (!checkout) return { title: "Your checkout stays as it is", body: "Your files there are not touched." };
  const n = checkout.changes ?? 0;
  const body = n === 0 ? "Your files there are not touched." : n === 1 ? "The file you have not committed there stays as it is. It is not part of the new branch." : `The ${n} files you have not committed there stay as they are. They are not part of the new branch.`;
  return { title: `Your checkout stays on ${checkout.branch}`, body };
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
  return (warnings ?? []).some((w) => w.kind === "external_unreadable" && w.repo && folder.projects.some((p) => inside(p.root, w.repo)));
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
