import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "./index.js";
import { createRemote, git, newWorkspace, pushToRemote, refusal, setupWorkspaceFixture, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

describe("use case browse-workspace (ADR-015 §10)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app");
  });
  afterEach(() => fx.cleanup());

  it("lists zero repositories while the root does not exist (empty-workspace branch)", async () => {
    expect(await ws.listRepos({})).toEqual({ workspace_root: fx.root, repos: [], agents: [], warnings: [] });
  });

  it("ignores folders that are not repositories", async () => {
    await mkdir(join(fx.root, "stray", "folder"), { recursive: true });
    await writeFile(join(fx.root, "file.txt"), "x");
    expect((await ws.listRepos({})).repos).toEqual([]);
  });

  it("lists every repository with url, default branch and open worktrees", async () => {
    await ws.cloneRepo({ url: remote.url });
    const other = await createRemote(fx, "cafe-finder");
    await ws.cloneRepo({ url: other.url });
    const res = await ws.listRepos({});
    expect(res.workspace_root).toBe(fx.root);
    expect(res.repos.map((r) => r.repo)).toEqual(["cafe-finder", "library-app"]);
    expect(res.repos[1]).toMatchObject({
      repo: "library-app",
      url: remote.url,
      default_branch: "main",
      worktrees: [{ branch: "main", path: join(fx.root, "library-app", "main"), dirty: false, changes: 0, ahead: 0, behind: 0 }],
      last_fetched_at: expect.any(String),
    });
    expect(res.repos[1]).not.toHaveProperty("branches");
  });

  it("redacts user info in the listed url", async () => {
    await ws.cloneRepo({ url: remote.url });
    git(join(fx.root, "library-app", ".bare"), "remote", "set-url", "origin", "https://user:secret@example.com/acme/library-app.git");
    const [repo] = (await ws.listRepos({})).repos;
    expect(repo!.url).toBe("https://***@example.com/acme/library-app.git");
  });

  it("shows uncommitted changes, ahead and behind of an open branch", async () => {
    await ws.cloneRepo({ url: remote.url });
    await pushToRemote(remote, "main", { "a.txt": "1" }, "remote 1", "main");
    await pushToRemote(remote, "main", { "b.txt": "2" }, "remote 2", "main");
    await ws.listRepos({ repo: "library-app", fetch: true });
    const worktree = join(fx.root, "library-app", "main");
    await writeFile(join(worktree, "local.txt"), "dirty");
    const [repo] = (await ws.listRepos({})).repos;
    expect(repo!.worktrees[0]).toMatchObject({ branch: "main", dirty: true, changes: 1, ahead: 0, behind: 2 });
  });

  it("counts every changed entry of a worktree in changes", async () => {
    await ws.cloneRepo({ url: remote.url });
    const worktree = join(fx.root, "library-app", "main");
    await writeFile(join(worktree, "one.txt"), "1");
    await writeFile(join(worktree, "two.txt"), "2");
    await writeFile(join(worktree, "three.txt"), "3");
    const [repo] = (await ws.listRepos({})).repos;
    expect(repo!.worktrees[0]).toMatchObject({ dirty: true, changes: 3 });
  });

  it("reports last_fetched_at as the time of the last fetch", async () => {
    await ws.cloneRepo({ url: remote.url });
    const bare = join(fx.root, "library-app", ".bare");
    await rm(join(bare, "FETCH_HEAD"), { force: true });
    expect((await ws.listRepos({})).repos[0]!.last_fetched_at).toBeNull();
    const before = Date.now() - 2000;
    await ws.listRepos({ repo: "library-app", fetch: true });
    const [repo] = (await ws.listRepos({})).repos;
    expect(typeof repo!.last_fetched_at).toBe("string");
    expect(Date.parse(repo!.last_fetched_at!)).toBeGreaterThanOrEqual(before);
    expect((await ws.listRepos({ repo: "library-app" })).repos[0]!.last_fetched_at).toBe(repo!.last_fetched_at);
  });

  it("lists local and remote-only branches of one repository, remote-only ones with null counts", async () => {
    await ws.cloneRepo({ url: remote.url });
    await pushToRemote(remote, "feature/loan-reminders", { "x.txt": "1" }, "work from the laptop");
    const res = await ws.listRepos({ repo: "library-app", fetch: true });
    const [repo] = res.repos;
    expect(repo!.branches).toEqual([
      { branch: "feature/loan-reminders", local: false, remote: true, ahead: null, behind: null, worktree: null },
      { branch: "main", local: true, remote: true, ahead: 0, behind: 0, worktree: join(fx.root, "library-app", "main") },
    ]);
    expect(res.warnings).toEqual([]);
  });

  it("does not touch the network without fetch: a branch pushed elsewhere stays unseen until fetch: true", async () => {
    await ws.cloneRepo({ url: remote.url });
    await pushToRemote(remote, "late", { "x.txt": "1" }, "late work");
    const before = await ws.listRepos({ repo: "library-app" });
    expect(before.repos[0]!.branches!.map((b) => b.branch)).toEqual(["main"]);
    const after = await ws.listRepos({ repo: "library-app", fetch: true });
    expect(after.repos[0]!.branches!.map((b) => b.branch)).toEqual(["late", "main"]);
  });

  it("puts the projects of every worktree on the single-repository listing", async () => {
    const withProject = await createRemote(fx, "with-project", { "design/artisign.json": "{}\n" });
    await ws.cloneRepo({ url: withProject.url });
    const res = await ws.listRepos({ repo: "with-project" }, { listProjects: async () => [{ name: "design", root: join(fx.root, "with-project", "main", "design"), open: true }] });
    expect(res.repos[0]!.worktrees[0]!.projects).toEqual([{ dir: "design", project: join(fx.root, "with-project", "main", "design"), open: true }]);
  });

  it("leaves out every artisign.json below a folder named exactly __fixtures__", async () => {
    const files = Object.fromEntries(["artisign.json", "__fixtures__/artisign.json", "src/__fixtures__/notes-app/artisign.json", "__fixtures__x/artisign.json", "fixtures/artisign.json"].map((path) => [path, "{}\n"]));
    const remote = await createRemote(fx, "with-fixtures", files);
    await ws.cloneRepo({ url: remote.url });
    const res = await ws.listRepos({ repo: "with-fixtures" });
    expect(res.repos[0]!.worktrees[0]!.projects!.map((p) => p.dir)).toEqual([".", "__fixtures__x", "fixtures"]);
  });

  it("keeps the last known list and warns fetch_failed when the remote cannot be reached (fetch-fails branch)", async () => {
    await ws.cloneRepo({ url: remote.url });
    await rename(remote.bare, `${remote.bare}.moved`);
    const res = await ws.listRepos({ repo: "library-app", fetch: true });
    expect(res.repos[0]!.branches!.map((b) => b.branch)).toEqual(["main"]);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toMatchObject({ kind: "fetch_failed" });
    expect(res.warnings[0]!.message.length).toBeGreaterThan(0);
  });

  it("requires `repo` for `fetch`", async () => {
    expect(await refusal(ws.listRepos({ fetch: true }))).toMatchObject({ code: "validation_failed" });
  });

  it("reports an unknown repository as not_found / repo_not_found", async () => {
    expect(await refusal(ws.listRepos({ repo: "nope" }))).toMatchObject({ code: "not_found", reason: "repo_not_found" });
    expect(await refusal(ws.listRepos({ repo: "../etc" }))).toMatchObject({ code: "validation_failed", reason: "invalid_name" });
  });

  it("serialises calls per repository and lets different repositories run side by side", async () => {
    const a = await createRemote(fx, "alpha");
    const b = await createRemote(fx, "beta");
    await Promise.all([ws.cloneRepo({ url: a.url }), ws.cloneRepo({ url: b.url })]);
    for (const name of ["x1", "x2", "x3"]) await pushToRemote(a, name, { [`${name}.txt`]: "1" }, name);
    const results = await Promise.all(["x1", "x2", "x3"].map((branch) => ws.openBranch({ repo: "alpha", branch })));
    expect(results.every((r) => r.created_worktree)).toBe(true);
    expect((await ws.listRepos({ repo: "alpha" })).repos[0]!.worktrees).toHaveLength(4);
  });
});
