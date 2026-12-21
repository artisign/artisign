// CHR-1412 — the pure rules of the Open view (design `workspace-view`, tag note chr-1410): what the lists show, and which state each backend reason leads to.
import { describe, it, expect } from "vitest";
import {
  relativeTime,
  branchStatus,
  repoMeta,
  groupFolders,
  ownerOfProject,
  cloneFolderName,
  branchFolder,
  shortenHome,
  sortBranches,
  cloneProblem,
  branchProblem,
  openBranchProblem,
  commitProblem,
  pushProblem,
  folderUnreadable,
} from "./workspace-data.js";

const NOW = Date.parse("2026-12-17T12:00:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();

describe("use case browse-workspace — what the lists show", () => {
  it("formats last_fetched_at relative to now, null as never fetched", () => {
    expect(relativeTime(null, NOW)).toBe("never fetched");
    expect(relativeTime(ago(10_000), NOW)).toBe("just now");
    expect(relativeTime(ago(2 * 60_000), NOW)).toBe("2 min ago");
    expect(relativeTime(ago(3 * 3_600_000), NOW)).toBe("3 h ago");
    expect(relativeTime(ago(26 * 3_600_000), NOW)).toBe("yesterday");
    expect(relativeTime(ago(5 * 86_400_000), NOW)).toBe("5 days ago");
  });

  it("describes a repository row: default branch, open worktrees, fetched", () => {
    const repo = { repo: "library-app", default_branch: "main", worktrees: [{}, {}, {}], last_fetched_at: ago(2 * 60_000) };
    expect(repoMeta(repo, NOW)).toBe("main · 3 open · fetched 2 min ago");
    expect(repoMeta({ ...repo, default_branch: null, last_fetched_at: null, worktrees: [] }, NOW)).toBe("0 open · never fetched");
  });

  it("derives the branch status text from ahead, behind and the change count", () => {
    expect(branchStatus({ ahead: 2, behind: 0 }, 12)).toEqual({ changes: "12 changes", sync: "2 to push" });
    expect(branchStatus({ ahead: 0, behind: 3 }, 0)).toEqual({ changes: null, sync: "3 to pull" });
    expect(branchStatus({ ahead: 0, behind: 0 }, 0)).toEqual({ changes: null, sync: "Up to date" });
    expect(branchStatus({ ahead: 0, behind: 0 }, 1)).toEqual({ changes: "1 change", sync: "Up to date" });
    expect(branchStatus({ ahead: null, behind: null }, 0)).toEqual({ changes: null, sync: null });
  });

  it("sorts the default branch first, then by name", () => {
    const list = [{ branch: "feature/b" }, { branch: "main" }, { branch: "design/a" }];
    expect(sortBranches(list, "main").map((b) => b.branch)).toEqual(["main", "design/a", "feature/b"]);
  });

  it("lists folders: known projects outside the workspace root, grouped by parent folder, newest first", () => {
    const state = {
      open: [{ root: "/home/me/Sites/portfolio/web", name: "web" }, { root: "/srv/ws/library-app/main/design", name: "design" }],
      recent: ["/home/me/notes-app/design", "/home/me/Sites/portfolio/api"],
    };
    const folders = groupFolders(state, "/srv/ws", "/home/me");
    expect(folders).toEqual([
      { name: "portfolio", path: "/home/me/Sites/portfolio", meta: "~/Sites/portfolio · 2 projects", projects: [{ name: "web", root: "/home/me/Sites/portfolio/web" }, { name: "api", root: "/home/me/Sites/portfolio/api" }] },
      { name: "notes-app", path: "/home/me/notes-app", meta: "~/notes-app · 1 project", projects: [{ name: "design", root: "/home/me/notes-app/design" }] },
    ]);
  });

  it("shortens the home folder to ~", () => {
    expect(shortenHome("/home/me/Sites", "/home/me")).toBe("~/Sites");
    expect(shortenHome("/srv/x", "/home/me")).toBe("/srv/x");
    expect(shortenHome("/home/me", "/home/me")).toBe("~");
  });
});

describe("use case open-project-in-branch — which branch a project belongs to", () => {
  const repos = [{ repo: "library-app", worktrees: [{ branch: "feature/login", path: "/srv/ws/library-app/feature%2Flogin" }, { branch: "main", path: "/srv/ws/library-app/main" }] }];
  it("matches the project root against the worktree paths", () => {
    expect(ownerOfProject("/srv/ws/library-app/feature%2Flogin/design", repos)).toEqual({ repo: "library-app", branch: "feature/login", dir: "design" });
    expect(ownerOfProject("/srv/ws/library-app/main", repos)).toEqual({ repo: "library-app", branch: "main", dir: "." });
  });
  it("answers null for a project outside the workspace, and does not match a sibling prefix", () => {
    expect(ownerOfProject("/home/me/notes", repos)).toBeNull();
    expect(ownerOfProject("/srv/ws/library-app/main-2/design", repos)).toBeNull();
  });
});

describe("use case clone-repository and create-branch — names", () => {
  it("proposes the folder name from the last URL segment without .git", () => {
    expect(cloneFolderName("git@github.com:acme/cafe-finder.git")).toBe("cafe-finder");
    expect(cloneFolderName("https://github.com/acme/cafe-finder")).toBe("cafe-finder");
    expect(cloneFolderName("https://github.com/acme/cafe-finder/")).toBe("cafe-finder");
    expect(cloneFolderName("")).toBe("");
  });
  it("shows the branch folder with / encoded as %2F", () => {
    expect(branchFolder("design/search-filters")).toBe("design%2Fsearch-filters");
    expect(branchFolder("50%")).toBe("50%25");
  });
});

describe("reasons lead to states (tag note chr-1410)", () => {
  it("clone", () => {
    expect(cloneProblem({ code: "validation_failed", reason: "url_scheme" })).toMatchObject({ state: "invalid-url", field: "url" });
    expect(cloneProblem({ code: "validation_failed", reason: "url_local" })).toMatchObject({ state: "invalid-url" });
    expect(cloneProblem({ code: "validation_failed", reason: "url_credentials" })).toMatchObject({ state: "invalid-url" });
    expect(cloneProblem({ code: "validation_failed", reason: "invalid_name" })).toMatchObject({ state: "invalid-name", field: "name" });
    expect(cloneProblem({ code: "conflict", reason: "repo_exists" })).toMatchObject({ state: "exists" });
    for (const reason of ["git_failed", "timeout", "empty_repository"]) expect(cloneProblem({ code: "git_error", reason, message: "fatal: x\nmore" })).toMatchObject({ state: "failed", detail: "fatal: x" });
    expect(cloneProblem({ code: "invalid_state", reason: "workspace_root_invalid" })).toMatchObject({ state: "root-invalid" });
  });
  it("create branch", () => {
    expect(branchProblem({ code: "validation_failed", reason: "invalid_branch" })).toMatchObject({ state: "invalid", field: "branch" });
    expect(branchProblem({ code: "conflict", reason: "branch_exists" })).toMatchObject({ state: "exists", field: "branch" });
    expect(branchProblem({ code: "not_found", reason: "base_not_found" }, { base: "main" })).toMatchObject({ field: "base", message: "main is no longer on origin. Pick another branch to start from." });
    expect(branchProblem({ code: "conflict", reason: "folder_exists" }, { branch: "design/x", repo: "library-app" })).toMatchObject({ field: "branch", message: "A folder named design%2Fx is already in library-app." });
  });
  it("open branch", () => {
    expect(openBranchProblem({ code: "not_found", reason: "branch_not_found" })).toMatchObject({ reload: true });
    expect(openBranchProblem({ code: "conflict", reason: "folder_exists" })).toMatchObject({ reload: false });
  });
  it("commit", () => {
    expect(commitProblem({ code: "invalid_state", reason: "operation_in_progress" }).message).toMatch(/merge or rebase/);
    expect(commitProblem({ code: "not_found", reason: "worktree_not_found" })).toMatchObject({ message: "This branch is no longer open in the workspace.", reload: true });
    expect(commitProblem({ code: "git_error", reason: "git_failed", message: "hook failed\nx" }).message).toBe("hook failed");
  });
  it("push", () => {
    expect(pushProblem({ code: "validation_failed", reason: "protected_branch" })).toMatchObject({ state: "protected" });
    expect(pushProblem({ code: "invalid_state", reason: "github_changes" })).toMatchObject({ state: "github" });
    expect(pushProblem({ code: "conflict", reason: "non_fast_forward" })).toMatchObject({ state: "non-ff" });
    expect(pushProblem({ code: "invalid_state", reason: "default_branch_unknown" }).message).toMatch(/can't tell which branch is the default/);
    expect(pushProblem({ code: "io_error", reason: "push_log_unwritable" }).message).toMatch(/push log/);
    expect(pushProblem({ code: "not_found", reason: "branch_not_found" })).toMatchObject({ reload: true });
    expect(pushProblem({ code: "git_error", reason: "git_failed", message: "rejected\nx" }).message).toBe("rejected");
  });
});

describe("Windows paths (the daemon sends path.resolve'd paths with backslashes)", () => {
  const repos = [{ repo: "app", worktrees: [{ branch: "feature/x", path: "C:\\ws\\app\\feature%2Fx" }, { branch: "main", path: "C:\\ws\\app\\main" }] }];

  it("finds the owner of a project root, case-insensitively on a drive path, and answers dir with /", () => {
    expect(ownerOfProject("C:\\ws\\app\\feature%2Fx\\design", repos)).toEqual({ repo: "app", branch: "feature/x", dir: "design" });
    expect(ownerOfProject("c:\\WS\\app\\main\\web\\ui", repos)).toEqual({ repo: "app", branch: "main", dir: "web/ui" });
    expect(ownerOfProject("C:\\ws\\app\\main", repos)).toEqual({ repo: "app", branch: "main", dir: "." });
    expect(ownerOfProject("C:\\ws\\app\\main-2\\design", repos)).toBeNull();
    expect(ownerOfProject("C:\\other\\design", repos)).toBeNull();
  });

  it("groups folders by parent folder and keeps worktree projects out of Folders", () => {
    const state = {
      open: [{ root: "C:\\ws\\app\\feature%2Fx\\design", name: "design" }, { root: "C:\\Users\\me\\Sites\\portfolio\\web", name: "web" }],
      recent: ["C:\\Users\\me\\Sites\\portfolio\\api", "D:\\notes\\design"],
    };
    expect(groupFolders(state, "C:\\ws", "C:\\Users\\me")).toEqual([
      { name: "portfolio", path: "C:\\Users\\me\\Sites\\portfolio", meta: "~\\Sites\\portfolio · 2 projects", projects: [{ name: "web", root: "C:\\Users\\me\\Sites\\portfolio\\web" }, { name: "api", root: "C:\\Users\\me\\Sites\\portfolio\\api" }] },
      { name: "notes", path: "D:\\notes", meta: "D:\\notes · 1 project", projects: [{ name: "design", root: "D:\\notes\\design" }] },
    ]);
  });

  it("shortens a home folder with backslashes", () => {
    expect(shortenHome("C:\\Users\\me\\Sites", "C:\\Users\\me")).toBe("~\\Sites");
    expect(shortenHome("C:\\Users\\me", "C:\\Users\\me")).toBe("~");
    expect(shortenHome("C:\\Users\\meg\\x", "C:\\Users\\me")).toBe("C:\\Users\\meg\\x");
  });
});

describe("folderUnreadable (CHR-1453)", () => {
  const warnings = [{ kind: "external_unreadable", repo: "/home/me/code/broken", message: "bad object" }];
  it("marks the folder whose project lies in the unreadable checkout", () => {
    expect(folderUnreadable(warnings, { path: "/home/me/code/broken", projects: [{ root: "/home/me/code/broken/design" }] })).toBe(true);
  });
  it("does not mark a folder that merely contains the checkout somewhere below it", () => {
    expect(folderUnreadable(warnings, { path: "/home/me/code", projects: [{ root: "/home/me/code/other/design" }] })).toBe(false);
  });
});
