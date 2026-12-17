import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { access, lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createWorkspace, type Workspace } from "./index.js";
import { createRemote, fakeGit, WINDOWS, git, LOCAL_REMOTES, newWorkspace, refusal, setupWorkspaceFixture, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

describe("use case clone-repository (ADR-015 §5)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
  });
  afterEach(() => fx.cleanup());

  it("clones into <root>/<repo>/.bare and opens the default branch in its own worktree", async () => {
    const remote = await createRemote(fx, "library-app", { "README.md": "x\n", "design/artisign.json": "{}\n" });
    const res = await ws.cloneRepo({ url: remote.url });
    expect(res).toMatchObject({ repo: "library-app", url: remote.url, default_branch: "main" });
    expect(res.worktree.branch).toBe("main");
    expect(res.worktree.path).toBe(join(fx.root, "library-app", "main"));
    expect(res.worktree.projects).toEqual([{ dir: "design", project: join(fx.root, "library-app", "main", "design"), open: false }]);
    expect(await exists(join(fx.root, "library-app", ".bare", "HEAD"))).toBe(true);
    expect(await exists(join(res.worktree.path, "README.md"))).toBe(true);
    expect(git(join(fx.root, "library-app", ".bare"), "config", "--get", "remote.origin.fetch")).toBe("+refs/heads/*:refs/remotes/origin/*");
    expect(git(res.worktree.path, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/main");
  });

  it("creates the workspace root on demand and lists it afterwards", async () => {
    expect(await exists(fx.root)).toBe(false);
    const remote = await createRemote(fx, "acme-tools");
    await ws.cloneRepo({ url: remote.url });
    expect(await exists(fx.root)).toBe(true);
    expect((await ws.listRepos({})).repos.map((r) => r.repo)).toEqual(["acme-tools"]);
  });

  it("lets `name` override the derived folder name", async () => {
    const remote = await createRemote(fx, "library-app");
    const res = await ws.cloneRepo({ url: remote.url, name: "library-copy" });
    expect(res.repo).toBe("library-copy");
    expect(await exists(join(fx.root, "library-copy", ".bare"))).toBe(true);
  });

  it("refuses an invalid name with invalid_name and creates nothing", async () => {
    const remote = await createRemote(fx, "library-app");
    for (const name of ["..", "a/b", "-x", ""]) {
      expect(await refusal(ws.cloneRepo({ url: remote.url, name }))).toMatchObject({ code: "validation_failed", reason: "invalid_name" });
    }
    expect(await exists(fx.root)).toBe(false);
  });

  it.each([
    ["file:///tmp/x.git", "url_scheme"],
    ["ext::sh -c 'echo hi'", "url_scheme"],
    ["http://example.com/acme/x.git", "url_scheme"],
    ["git://example.com/acme/x.git", "url_scheme"],
    ["/srv/repos/x.git", "url_local"],
    ["~/x.git", "url_local"],
    ["https://user:pw@example.com/acme/x.git", "url_credentials"],
    ["user:pw@example.com:acme/x.git", "url_credentials"],
  ])("refuses %s with %s and touches nothing (no test seam)", async (url, reason) => {
    const strict = await createWorkspace();
    expect(await refusal(strict.cloneRepo({ url }))).toMatchObject({ code: "validation_failed", reason });
    expect(await exists(fx.root)).toBe(false);
  });

  it("still refuses file:// and local paths under the test seam's own policy only for ext:: and credentials", async () => {
    // The seam lets a *local path* through so tests can use bare repos; it never lets user info or ext:: through.
    expect(await refusal(ws.cloneRepo({ url: "ext::sh -c 'echo hi'" }))).toMatchObject({ reason: "url_scheme" });
    expect(await refusal(ws.cloneRepo({ url: "https://user:pw@example.com/x.git" }))).toMatchObject({ reason: "url_credentials" });
  });

  it("refuses an existing folder with conflict / repo_exists and overwrites nothing", async () => {
    const remote = await createRemote(fx, "library-app");
    await mkdir(join(fx.root, "library-app"), { recursive: true });
    await writeFile(join(fx.root, "library-app", "keep.txt"), "mine");
    expect(await refusal(ws.cloneRepo({ url: remote.url }))).toMatchObject({ code: "conflict", reason: "repo_exists" });
    expect(await readdir(join(fx.root, "library-app"))).toEqual(["keep.txt"]);
  });

  it.skipIf(WINDOWS)("refuses a dangling symlink at the target (lstat, not stat)", async () => {
    const remote = await createRemote(fx, "library-app");
    await mkdir(fx.root, { recursive: true });
    const { symlink } = await import("node:fs/promises");
    await symlink(join(fx.root, "nowhere"), join(fx.root, "library-app"));
    expect(await refusal(ws.cloneRepo({ url: remote.url }))).toMatchObject({ code: "conflict", reason: "repo_exists" });
    expect((await lstat(join(fx.root, "library-app"))).isSymbolicLink()).toBe(true);
  });

  it("reports an empty remote as invalid_state / empty_repository and removes the target", async () => {
    git(fx.remotes, "init", "--bare", "-b", "main", join(fx.remotes, "empty.git"));
    expect(await refusal(ws.cloneRepo({ url: join(fx.remotes, "empty.git") }))).toMatchObject({ code: "invalid_state", reason: "empty_repository" });
    expect(await exists(join(fx.root, "empty"))).toBe(false);
  });

  it("reports an unreachable remote as git_error / git_failed and removes the partial folder", async () => {
    const res = await refusal(ws.cloneRepo({ url: join(fx.remotes, "missing.git") }));
    expect(res).toMatchObject({ code: "git_error", reason: "git_failed" });
    expect(res.message.length).toBeGreaterThan(0);
    expect(res.message).not.toContain("\n");
    expect(await exists(join(fx.root, "missing"))).toBe(false);
  });

  it("does not initialise submodules", async () => {
    const sub = await createRemote(fx, "sub");
    const remote = await createRemote(fx, "outer");
    git(remote.seed, "-c", "protocol.file.allow=always", "submodule", "add", sub.bare, "vendor/sub");
    git(remote.seed, "commit", "-m", "add submodule");
    git(remote.seed, "push", "origin", "main");
    const res = await ws.cloneRepo({ url: remote.url });
    expect(await readdir(join(res.worktree.path, "vendor", "sub"))).toEqual([]);
  });

  it.skipIf(WINDOWS)("kills a stuck fetch after the time limit and removes the partial clone (git_error / timeout)", async () => {
    const remote = await createRemote(fx, "library-app");
    const pidFile = join(fx.scripts, "pid");
    const gitBinary = await fakeGit(fx, "slow-git", "*\" fetch \"*", `echo $$ > ${pidFile}; exec sleep 60`);
    const slow = await createWorkspace({ testSeam: { ...LOCAL_REMOTES, gitBinary, cloneTimeoutMs: 300, killGraceMs: 200 } });
    const started = Date.now();
    expect(await refusal(slow.cloneRepo({ url: remote.url }))).toMatchObject({ code: "git_error", reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await exists(join(fx.root, "library-app"))).toBe(false);
    const { readFile } = await import("node:fs/promises");
    const pid = Number((await readFile(pidFile, "utf-8")).trim());
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it.skipIf(WINDOWS)("redacts user info in a surfaced git error", async () => {
    const remote = await createRemote(fx, "library-app");
    const gitBinary = await fakeGit(
      fx,
      "leaky-git",
      "*\" fetch \"*",
      `echo "fatal: unable to access 'https://user:topsecret@example.com/acme/x.git/': nope" >&2; echo "second line" >&2; exit 128`,
    );
    const leaky = await createWorkspace({ testSeam: { ...LOCAL_REMOTES, gitBinary } });
    const res = await refusal(leaky.cloneRepo({ url: remote.url }));
    expect(res).toMatchObject({ code: "git_error", reason: "git_failed" });
    expect(res.message).toContain("https://***@example.com");
    expect(res.message).not.toContain("topsecret");
    expect(res.message).not.toContain("second line");
  });
});

describe("workspace root problems (ADR-015 §1)", () => {
  let fx: WorkspaceFixture;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
  });
  afterEach(() => fx.cleanup());

  it("starts anyway and fails every workspace tool with invalid_state / workspace_root_invalid", async () => {
    process.env.ARTISIGN_WORKSPACE = join(fx.home, "inside");
    const ws = await newWorkspace();
    const inputs: [string, () => Promise<unknown>][] = [
      ["list_repos", () => ws.listRepos({})],
      ["clone_repo", () => ws.cloneRepo({ url: "https://example.com/acme/x.git" })],
      ["open_branch", () => ws.openBranch({ repo: "x", branch: "b" })],
      ["commit_branch", () => ws.commitBranch({ repo: "x", branch: "b", message: "m" })],
      ["push_branch", () => ws.pushBranch({ repo: "x", branch: "b" })],
    ];
    for (const [, call] of inputs) {
      expect(await refusal(call())).toMatchObject({ code: "invalid_state", reason: "workspace_root_invalid" });
    }
    expect(await exists(join(fx.home, "inside"))).toBe(false);
  });
});
