import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "./index.js";
import { createRemote, git, newWorkspace, setupWorkspaceFixture, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

describe("use case locate (ADR-016 §1)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let outside: string;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app", { "design/artisign.json": "{}\n", "README.md": "x\n" });
    outside = join(fx.remotes, "..", "elsewhere");
    await mkdir(outside, { recursive: true });
    outside = await realpath(outside);
  });
  afterEach(() => fx.cleanup());

  const clone = (name: string): string => {
    const dir = join(outside, name);
    git(outside, "clone", "-q", remote.url, dir);
    return dir;
  };

  it("answers null for a folder that is not in git or does not exist", async () => {
    await mkdir(join(outside, "plain"));
    expect(await ws.locate(join(outside, "plain"))).toBeNull();
    expect(await ws.locate(join(outside, "missing"))).toBeNull();
  });

  it("locates a project folder of an ordinary checkout as an external repository, keyed by its path", async () => {
    const dir = clone("checkout");
    expect(await ws.locate(join(dir, "design"))).toEqual({ kind: "external", repo: dir, branch: "main", worktree: dir });
  });

  it("is not in git when artisign.json is git-ignored", async () => {
    const dir = clone("ignored");
    await writeFile(join(dir, ".gitignore"), "design/artisign.json\n");
    git(dir, "rm", "-q", "--cached", "design/artisign.json");
    expect(await ws.locate(join(dir, "design"))).toBeNull();
  });

  it("is not in git on a detached HEAD", async () => {
    const dir = clone("detached");
    git(dir, "checkout", "-q", "--detach");
    expect(await ws.locate(join(dir, "design"))).toBeNull();
  });

  it("is not in git on an unborn HEAD", async () => {
    const dir = join(outside, "unborn");
    await mkdir(dir);
    git(dir, "init", "-q", "-b", "main");
    await writeFile(join(dir, "artisign.json"), "{}\n");
    expect(await ws.locate(dir)).toBeNull();
  });

  it("resolves a nested design folder to the repository that contains it", async () => {
    const dir = clone("nested");
    await mkdir(join(dir, "docs", "deep"), { recursive: true });
    expect(await ws.locate(join(dir, "docs", "deep"))).toMatchObject({ kind: "external", repo: dir });
  });

  it("groups a linked worktree under the main working tree's path", async () => {
    const dir = clone("main-tree");
    const linked = join(outside, "linked-tree");
    git(dir, "worktree", "add", "-q", "-b", "feature/x", linked);
    expect(await ws.locate(join(linked, "design"))).toEqual({ kind: "external", repo: dir, branch: "feature/x", worktree: linked });
  });

  it("uses the bare directory as the identity of a bare repository with worktrees outside the root", async () => {
    const bare = join(outside, "shared.git");
    git(outside, "clone", "-q", "--bare", remote.url, bare);
    const linked = join(outside, "bare-tree");
    git(bare, "worktree", "add", "-q", linked, "main");
    expect(await ws.locate(join(linked, "design"))).toMatchObject({ kind: "external", repo: bare, branch: "main" });
  });

  it("resolves a project inside a nested repository to the innermost one", async () => {
    const dir = clone("outer");
    const inner = join(dir, "vendor", "inner");
    await mkdir(inner, { recursive: true });
    git(inner, "init", "-q", "-b", "main");
    await writeFile(join(inner, "artisign.json"), "{}\n");
    git(inner, "add", "-A");
    git(inner, "commit", "-q", "-m", "init");
    expect(await ws.locate(inner)).toMatchObject({ kind: "external", repo: await realpath(inner) });
  });

  it("locates a worktree inside the workspace root as the workspace repository", async () => {
    await ws.cloneRepo({ url: remote.url });
    const { path } = await ws.openBranch({ repo: "library-app", branch: "feature/a", create: true });
    expect(await ws.locate(join(path, "design"))).toMatchObject({ kind: "workspace", repo: "library-app", branch: "feature/a" });
  });
});
