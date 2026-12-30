import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createWorkspace, type Workspace } from "./index.js";
import { createRemote, fakeGit, git, LOCAL_REMOTES, newWorkspace, WINDOWS, pushToRemote, refusal, setupWorkspaceFixture, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

describe("use cases open-branch, create-branch, open-project-in-branch (ADR-015 §6, §7)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let bare: string;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app", { "README.md": "x\n" });
    await ws.cloneRepo({ url: remote.url });
    bare = join(fx.root, "library-app", ".bare");
  });
  afterEach(() => fx.cleanup());

  describe("open an existing branch", () => {
    it("opens a remote-only branch in its own worktree, tracking the remote one", async () => {
      await pushToRemote(remote, "feature/loan-reminders", { "loans.txt": "1" }, "loans");
      const res = await ws.openBranch({ repo: "library-app", branch: "feature/loan-reminders" });
      expect(res).toMatchObject({ repo: "library-app", branch: "feature/loan-reminders", created_branch: false, created_worktree: true, warnings: [] });
      expect(res.path).toBe(join(fx.root, "library-app", "feature%2Floan-reminders"));
      expect(git(res.path, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/feature/loan-reminders");
      expect(git(res.path, "show", "-s", "--format=%s")).toBe("loans");
    });

    it("fetches first, so a branch pushed a moment ago is found", async () => {
      await pushToRemote(remote, "fresh", { "f.txt": "1" }, "fresh");
      expect((await ws.openBranch({ repo: "library-app", branch: "fresh" })).created_worktree).toBe(true);
    });

    it("returns the existing worktree for an already open branch instead of creating a second one", async () => {
      const first = await ws.openBranch({ repo: "library-app", branch: "main" });
      expect(first).toMatchObject({ created_worktree: false, created_branch: false, path: join(fx.root, "library-app", "main") });
      await pushToRemote(remote, "other", { "o.txt": "1" }, "other");
      const a = await ws.openBranch({ repo: "library-app", branch: "other" });
      const b = await ws.openBranch({ repo: "library-app", branch: "other" });
      expect(b).toMatchObject({ created_worktree: false, path: a.path });
    });

    it("prunes and recreates a worktree whose folder is gone", async () => {
      await pushToRemote(remote, "other", { "o.txt": "1" }, "other");
      const a = await ws.openBranch({ repo: "library-app", branch: "other" });
      await rm(a.path, { recursive: true, force: true });
      const b = await ws.openBranch({ repo: "library-app", branch: "other" });
      expect(b).toMatchObject({ created_worktree: true, path: a.path });
      expect((await readdir(b.path)).sort()).toContain("o.txt");
    });

    it("reports a missing branch as not_found / branch_not_found", async () => {
      expect(await refusal(ws.openBranch({ repo: "library-app", branch: "nope" }))).toMatchObject({ code: "not_found", reason: "branch_not_found", message: 'branch "nope" exists neither locally nor on origin' });
    });

    it("says that origin could not be read for an unknown branch when the fetch fails", async () => {
      await rename(remote.bare, `${remote.bare}.moved`);
      const res = await refusal(ws.openBranch({ repo: "library-app", branch: "nope" }));
      expect(res).toMatchObject({ code: "not_found", reason: "branch_not_found" });
      expect(res.message).toMatch(/^branch "nope" is not known locally, and origin could not be read: fatal: /);
    });

    it.skipIf(WINDOWS)("redacts credentials git names in the failed fetch", async () => {
      const gitBinary = await fakeGit(fx, "leaky-fetch", '*" fetch "*', `echo "fatal: unable to access 'https://user:secret@example.com/r.git/'" >&2; exit 128`);
      const leaky = await newWorkspace({ allowLocalRemotes: true, gitBinary });
      const res = await refusal(leaky.openBranch({ repo: "library-app", branch: "nope" }));
      expect(res.message).toContain("origin could not be read: fatal: unable to access 'https://***@example.com/r.git/'");
      expect(res.message).not.toContain("secret");
    });

    it("reports an unknown repository as not_found / repo_not_found", async () => {
      expect(await refusal(ws.openBranch({ repo: "nope", branch: "main" }))).toMatchObject({ code: "not_found", reason: "repo_not_found" });
    });

    it("refuses a target folder that is not that branch's worktree, also on a case-insensitive match", async () => {
      await pushToRemote(remote, "taken", { "t.txt": "1" }, "taken");
      await mkdir(join(fx.root, "library-app", "TAKEN"));
      expect(await refusal(ws.openBranch({ repo: "library-app", branch: "taken" }))).toMatchObject({ code: "conflict", reason: "folder_exists", message: "the folder taken already exists in library-app and is not that branch's worktree" });
    });

    it.each(["-x", "--upload-pack=x", "HEAD", "a..b", "a b", "x.lock", "a~1", "", "@{-1}"])("refuses the branch name %j as invalid_branch", async (branch) => {
      expect(await refusal(ws.openBranch({ repo: "library-app", branch }))).toMatchObject({ code: "validation_failed", reason: "invalid_branch" });
    });

    it("keeps the other open branches untouched", async () => {
      await pushToRemote(remote, "other", { "o.txt": "1" }, "other");
      const main = join(fx.root, "library-app", "main");
      await writeFile(join(main, "wip.txt"), "work in progress");
      await ws.openBranch({ repo: "library-app", branch: "other" });
      expect(git(main, "status", "--porcelain")).toBe("?? wip.txt");
    });

    it("warns fetch_failed and still opens a local branch when the remote is unreachable", async () => {
      await ws.openBranch({ repo: "library-app", branch: "wip", create: true });
      await rm(join(fx.root, "library-app", "wip"), { recursive: true, force: true });
      await rename(remote.bare, `${remote.bare}.moved`);
      const res = await ws.openBranch({ repo: "library-app", branch: "wip" });
      expect(res.created_worktree).toBe(true);
      expect(res.warnings).toHaveLength(1);
      expect(res.warnings[0]).toMatchObject({ kind: "fetch_failed" });
    });

    it("maps worktrees to branches by `git worktree list`, not by folder names (names with /, %, and Windows-invalid characters)", async () => {
      const names = WINDOWS ? ["feature/a", "rel/100%-done"] : ["feature/a", "rel/100%-done", 'x<y>|"z'];
      for (const branch of names) {
        const res = await ws.openBranch({ repo: "library-app", branch, create: true });
        expect(res.created_branch).toBe(true);
      }
      const worktrees = (await ws.listRepos({ repo: "library-app" })).repos[0]!.worktrees;
      expect(worktrees.map((w) => w.branch).sort()).toEqual([...names, "main"].sort());
      expect(await readdir(join(fx.root, "library-app"))).toEqual(expect.arrayContaining(["feature%2Fa", "rel%2F100%25-done"]));
      // open again: found through the porcelain mapping, no second worktree
      expect((await ws.openBranch({ repo: "library-app", branch: "rel/100%-done" })).created_worktree).toBe(false);
    });
  });

  describe("create a branch from a base", () => {
    it("creates it from the latest fetched default branch, with no upstream", async () => {
      const tip = await pushToRemote(remote, "main", { "m.txt": "newer" }, "newer main");
      const res = await ws.openBranch({ repo: "library-app", branch: "feature/overdue-notices", create: true });
      expect(res).toMatchObject({ branch: "feature/overdue-notices", created_branch: true, created_worktree: true });
      expect(git(res.path, "rev-parse", "HEAD")).toBe(tip);
      expect(git(bare, "config", "--list")).not.toContain("branch.feature/overdue-notices");
      expect(git(bare, "rev-list", "--count", "feature/overdue-notices", "--not", "--remotes=origin")).toBe("0");
    });

    it("creates it from an explicit remote base", async () => {
      const release = await pushToRemote(remote, "release/1", { "r.txt": "1" }, "release");
      const res = await ws.openBranch({ repo: "library-app", branch: "hotfix", create: true, base: "release/1" });
      expect(git(res.path, "rev-parse", "HEAD")).toBe(release);
    });

    it("prefers a local base over the remote one", async () => {
      const first = await ws.openBranch({ repo: "library-app", branch: "local-base", create: true });
      await writeFile(join(first.path, "l.txt"), "1");
      await ws.commitBranch({ repo: "library-app", branch: "local-base", message: "local commit" });
      const sha = git(first.path, "rev-parse", "HEAD");
      const res = await ws.openBranch({ repo: "library-app", branch: "child", create: true, base: "local-base" });
      expect(git(res.path, "rev-parse", "HEAD")).toBe(sha);
    });

    it("refuses an unknown base as not_found / base_not_found and creates nothing", async () => {
      expect(await refusal(ws.openBranch({ repo: "library-app", branch: "x", create: true, base: "nowhere" }))).toMatchObject({ code: "not_found", reason: "base_not_found" });
      expect(git(bare, "branch", "--list", "x")).toBe("");
      expect(await readdir(join(fx.root, "library-app"))).not.toContain("x");
    });

    it("refuses an existing local or remote branch name as conflict / branch_exists", async () => {
      await pushToRemote(remote, "on-remote", { "r.txt": "1" }, "r");
      expect(await refusal(ws.openBranch({ repo: "library-app", branch: "on-remote", create: true }))).toMatchObject({ code: "conflict", reason: "branch_exists" });
      // a branch that is already open is returned as it is (ADR-015 §6 step 2 comes before step 3): `create` is idempotent
      expect(await ws.openBranch({ repo: "library-app", branch: "main", create: true })).toMatchObject({ created_branch: false, created_worktree: false });
      // a local branch without a worktree is a conflict
      const { path } = await ws.openBranch({ repo: "library-app", branch: "local-only", create: true });
      await rm(path, { recursive: true, force: true });
      expect(await refusal(ws.openBranch({ repo: "library-app", branch: "local-only", create: true }))).toMatchObject({ code: "conflict", reason: "branch_exists" });
    });

    it("accepts `base` only together with `create: true`", async () => {
      expect(await refusal(ws.openBranch({ repo: "library-app", branch: "main", base: "main" }))).toMatchObject({ code: "validation_failed" });
    });

    it("refuses a name git does not allow", async () => {
      expect(await refusal(ws.openBranch({ repo: "library-app", branch: "bad name", create: true }))).toMatchObject({ reason: "invalid_branch" });
    });
  });

  describe("Artisign projects inside a worktree", () => {
    it("finds projects at the top level and nested, ignoring git-ignored folders", async () => {
      const proj = await createRemote(fx, "with-projects", {
        "artisign.json": "{}\n",
        "design/artisign.json": "{}\n",
        "apps/web/design/artisign.json": "{}\n",
        ".gitignore": "ignored/\n",
      });
      const res = await ws.cloneRepo({ url: proj.url });
      await mkdir(join(res.worktree.path, "ignored"));
      await writeFile(join(res.worktree.path, "ignored", "artisign.json"), "{}\n");
      await mkdir(join(res.worktree.path, "scratch"));
      await writeFile(join(res.worktree.path, "scratch", "artisign.json"), "{}\n"); // untracked but not ignored
      const { projects } = await ws.openBranch({ repo: "with-projects", branch: "main" });
      expect(projects.map((p) => p.dir).sort()).toEqual([".", "apps/web/design", "design", "scratch"]);
      expect(projects.find((p) => p.dir === ".")!.project).toBe(res.worktree.path);
    });

    it("marks projects the daemon has open", async () => {
      const proj = await createRemote(fx, "with-design", { "design/artisign.json": "{}\n" });
      await ws.cloneRepo({ url: proj.url });
      const root = join(fx.root, "with-design", "main", "design");
      const res = await ws.openBranch({ repo: "with-design", branch: "main" }, { listProjects: async () => [{ name: "design", root, open: true }] });
      expect(res.projects).toEqual([{ dir: "design", project: root, open: true }]);
    });

    it("returns no projects for a branch without one (no-project branch)", async () => {
      const res = await ws.openBranch({ repo: "library-app", branch: "main" });
      expect(res.projects).toEqual([]);
    });
  });

  it.skipIf(WINDOWS)("surfaces a git error without user info", async () => {
    const gitBinary = await fakeGit(fx, "leaky", "*\" fetch \"*", `echo "fatal: unable to access 'https://u:hunter2@example.com/x.git/'" >&2; exit 128`);
    const leaky = await createWorkspace({ testSeam: { ...LOCAL_REMOTES, gitBinary } });
    const res = await leaky.openBranch({ repo: "library-app", branch: "main" });
    expect(res.warnings[0]!.message).toContain("https://***@example.com");
    expect(res.warnings[0]!.message).not.toContain("hunter2");
  });
});
