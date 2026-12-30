// CHR-1412 — the pure rules of the Open view (design `workspace-view`, tag note chr-1410): what the lists show, and which state each backend reason leads to.
import { describe, it, expect } from "vitest";
import {
  branchStatus,
  ownerOfProject,
  cloneFolderName,
  folderInBranch,
  folderLabel,
  samePath,
  sendsBase,
  startHint,
  checkoutNote,
  shortenHome,
  sortBranches,
  cloneProblem,
  branchProblem,
  openBranchProblem,
  commitProblem,
  pushProblem,
  folderUnreadable,
} from "./workspace-data.js";


describe("use case browse-workspace — what the lists show", () => {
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
});

describe("use case create-project-from-workspace: a folder inside the branch", () => {
  it.each([["design", "design"], ["./design", "design"], ["design/", "design"], [" site/design ", "site/design"], ["a\\b", "a/b"]])("takes %j as %j", (value, dir) => {
    expect(folderInBranch(value)).toBe(dir);
  });
  it.each(["", " ", ".", "./", "/", "/tmp/x", "C:\\x", "..", "../design", "design/../.."])("refuses %j", (value) => {
    expect(folderInBranch(value)).toBeNull();
  });
});

describe("use case create-branch-external-repository: base and checkout", () => {
  it("sends the base it was opened from, also when that is the default branch", () => {
    expect(sendsBase("main", "main", "main")).toBe(true);
    expect(sendsBase("feature/a", null, "main")).toBe(true);
    expect(sendsBase("main", null, "main")).toBe(false);
    expect(sendsBase("", null, "main")).toBe(false);
  });

  it("compares paths without a trailing slash", () => {
    expect(samePath("/a/b/", "/a/b")).toBe(true);
    expect(samePath("/a/b", "/a/c")).toBe(false);
  });

  it("says where the branch starts", () => {
    const detail = { repo: "library-app", default_branch: "main", branches: [] };
    expect(startHint({ base: "main", openedFrom: null, detail, repoName: "library-app" })).toContain("main");
    expect(startHint({ base: "", openedFrom: null, detail: { ...detail, default_branch: null }, repoName: "library-app" })).not.toBe("");
  });

  it.each([
    [0, "Your checkout stays on menu"],
    [1, "Your checkout stays on menu"],
    [3, "Your checkout stays on menu"],
  ])("names the checkout that stays, with %i uncommitted", (changes, title) => {
    const note = checkoutNote({ repo: "/home/me/cafe", worktrees: [{ path: "/home/me/cafe", branch: "menu", changes }] });
    expect(note.title).toBe(title);
    expect(note.body).not.toBe("");
  });

  it("without a checked-out branch names none", () => {
    expect(checkoutNote({ repo: "/home/me/cafe", worktrees: [] }).title).toBe("Your checkout stays as it is");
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
    expect(branchProblem({ code: "conflict", reason: "branch_exists" }, { branch: "a" })).toMatchObject({ state: "exists", field: "branch", message: "a already exists. Open it instead, or pick another name." });
    expect(branchProblem({ code: "conflict", reason: "branch_exists" }, { branch: "a", remoteOnly: true }).message).toContain("already exists on origin");
    expect(branchProblem({ code: "not_found", reason: "base_not_found" }, { base: "main" })).toMatchObject({ state: "base", field: "base", message: "main no longer exists. Pick another branch to start from." });
    expect(branchProblem({ code: "not_found", reason: "base_not_found" }, {})).toMatchObject({ state: "no-default", field: "base" });
  });
  it.each(["folder_exists", "branch_checked_out", "branch_not_found", "workspace_root_invalid"])("%s keeps the daemon's message and adds one next step, without prune", (reason) => {
    const message = "git says: something is at /home/me/ws/x";
    const create = branchProblem({ code: "conflict", reason, message }, { branch: "a", repo: "cafe", external: true });
    const open = openBranchProblem({ code: "conflict", reason, message }, { repo: "cafe", external: true });
    for (const problem of [create, open]) {
      expect(problem.title).toBeTruthy();
      expect(problem.detail).toBe(message);
      expect(problem.next).toBeTruthy();
      expect(`${problem.title} ${problem.next}`).not.toContain("prune");
    }
  });
  it("open branch", () => {
    expect(openBranchProblem({ code: "not_found", reason: "branch_not_found" })).toMatchObject({ reload: true });
    expect(openBranchProblem({ code: "conflict", reason: "folder_exists" })).toMatchObject({ reload: false, retry: true });
    expect(openBranchProblem({ code: "invalid_state", reason: "workspace_root_invalid" }, { external: true })).toMatchObject({ retry: false });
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

describe("CHR-1566: the name and path a folder is shown with", () => {
  it.each([
    [["/home/me/notes-app"], "notes-app", "/home/me/notes-app"],
    [["/home/me/portfolio/design"], "portfolio", "/home/me/portfolio"],
    [["/home/me/portfolio/site", "/home/me/portfolio/brand"], "portfolio", "/home/me/portfolio"],
    [["C:\\Users\\me\\notes-app"], "notes-app", "C:\\Users\\me\\notes-app"],
    [["C:\\Users\\me\\portfolio\\design"], "portfolio", "C:\\Users\\me\\portfolio"],
    [["D:\\design"], "D:\\", "D:\\"],
    [["D:\\site", "D:\\brand"], "D:\\", "D:\\"],
  ])("%j", (roots, name, path) => {
    expect(folderLabel(roots)).toEqual({ name, path });
  });
});
