import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace, WorkspaceCallContext } from "./index.js";
import type { Env } from "./core.js";
import { externalDir, locateFolders } from "./locate.js";
import { resolveWorkspaceRoot } from "./root.js";
import { createRemote, fakeGit, git, newWorkspace, refusal, setupWorkspaceFixture, WINDOWS, type Remote, type WorkspaceFixture } from "./test-helpers.js";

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

describe("use case locating many folders (ADR-018 §4)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let outside: string;
  let roots: string[];
  const ctx = (): WorkspaceCallContext => ({ listFolderRoots: async () => roots });
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app", { "design/artisign.json": "{}\n", "README.md": "x\n" });
    outside = join(fx.remotes, "..", "elsewhere");
    await mkdir(outside, { recursive: true });
    outside = await realpath(outside);
    roots = [];
  });
  afterEach(() => fx.cleanup());

  const clone = (name: string): string => {
    const dir = join(outside, name);
    git(outside, "clone", "-q", remote.url, dir);
    return dir;
  };
  const projectsIn = async (dir: string, count: number): Promise<string[]> => {
    const made: string[] = [];
    for (let i = 0; i < count; i++) {
      const project = join(dir, `project-${i}`);
      await mkdir(project, { recursive: true });
      await writeFile(join(project, "artisign.json"), "{}\n");
      made.push(project);
    }
    return made;
  };
  /** A git stand-in that records the folder and arguments of every call. */
  const recorder = async (): Promise<{ gitBinary: string; calls: () => Promise<string[]> }> => {
    const log = join(fx.scripts, "calls.log");
    await writeFile(log, "");
    const gitBinary = await fakeGit(fx, "recorder", "*", `echo "$(pwd -P) $*" >> '${log}'`);
    return { gitBinary, calls: async () => (await readFile(log, "utf-8")).split("\n").filter(Boolean) };
  };
  const envFor = async (gitBinary: string): Promise<Env> => ({ root: await resolveWorkspaceRoot(), seam: { gitBinary }, localOnly: true });

  it.skipIf(WINDOWS)("locates 20 folders in 2 repositories with at most 42 git calls", async () => {
    const a = clone("count-a");
    const b = clone("count-b");
    roots = [...(await projectsIn(a, 10)), ...(await projectsIn(b, 10))];
    const spy = await recorder();
    const folders = await locateFolders(await envFor(spy.gitBinary), ctx());
    expect(folders.map((f) => f.found?.repo)).toEqual([...Array(10).fill(a), ...Array(10).fill(b)]);
    expect((await spy.calls()).length).toBeLessThanOrEqual(42);
  });

  it.skipIf(WINDOWS)("locates one folder for an absolute repo with a project inside it, or inside its folder below _external", async () => {
    const other = clone("other");
    const dir = clone("wanted");
    const spy = await recorder();
    const spied = await newWorkspace({ gitBinary: spy.gitBinary });
    const located = async (): Promise<string[]> => (await spy.calls()).filter((l) => l.includes(" rev-parse --show-toplevel "));

    roots = [join(other, "design"), join(dir, "design")];
    await spied.listRepos({ repo: dir }, ctx());
    expect(await located()).toEqual([expect.stringContaining(join(dir, "design"))]);

    const workspaceRoot = (await resolveWorkspaceRoot()).path;
    await mkdir(workspaceRoot, { recursive: true });
    const linked = join(externalDir(await realpath(workspaceRoot), dir), "feature");
    git(dir, "worktree", "add", "-q", "-b", "feature", linked);
    roots = [join(other, "design"), join(linked, "design")];
    const before = (await located()).length;
    await spied.listRepos({ repo: dir }, ctx());
    expect((await located()).slice(before)).toEqual([expect.stringContaining(join(linked, "design"))]);
  });

  it.skipIf(WINDOWS)("never runs git in an unknown absolute path", async () => {
    const dir = clone("known");
    const stranger = clone("stranger");
    roots = [join(dir, "design")];
    const spy = await recorder();
    const spied = await newWorkspace({ gitBinary: spy.gitBinary });
    expect(await refusal(spied.listRepos({ repo: stranger }, ctx()))).toMatchObject({ reason: "repo_not_found" });
    expect((await spy.calls()).filter((l) => l.startsWith(stranger))).toEqual([]);
  });

  it("finds a repository through a linked worktree outside it", async () => {
    const dir = clone("main-checkout");
    const linked = join(outside, "linked");
    git(dir, "worktree", "add", "-q", "-b", "feature/x", linked);
    roots = [join(linked, "design")];
    await expect(ws.listRepos({ repo: dir }, ctx())).resolves.toBeDefined();
  });

  it("answers what locate answers for every folder: branch, linked worktree, detached, unborn, ignored, submodule, no git", async () => {
    const dir = clone("states");
    const linked = join(outside, "states-linked");
    git(dir, "worktree", "add", "-q", "-b", "feature/x", linked);
    // A tag of the same name must not change the branch name.
    git(dir, "tag", "main");
    const detached = clone("detached");
    git(detached, "checkout", "-q", "--detach");
    const unborn = join(outside, "unborn");
    await mkdir(unborn);
    git(unborn, "init", "-q");
    const ignored = join(dir, "ignored");
    await mkdir(ignored);
    await writeFile(join(dir, ".gitignore"), "ignored/\n");
    git(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", remote.url, "sub");
    const plain = join(outside, "plain");
    await mkdir(plain);
    roots = [join(dir, "design"), join(linked, "design"), join(detached, "design"), unborn, ignored, join(dir, "sub", "design"), plain];

    const folders = await locateFolders(await envFor("git"), ctx());
    const expected = await Promise.all(roots.map(async (candidate) => ({ candidate, found: await ws.locate(candidate) })));
    // Only the ambiguous name differs: `locate` keeps `symbolic-ref`, the listing gives the branch itself.
    const branchNames = (list: typeof expected): typeof expected => list.map((f) => (f.found ? { ...f, found: { ...f.found, branch: f.found.branch.replace(/^heads\//, "") } } : f));
    expect(folders).toEqual(branchNames(expected));
    expect(folders.map((f) => f.found?.branch ?? null)).toEqual(["main", "feature/x", null, null, null, "main", null]);
  });

  it("drops folders below __fixtures__: no repository and no folder entry, also in a detached checkout", async () => {
    const dir = clone("fixtures-only");
    const detached = clone("fixtures-detached");
    git(detached, "checkout", "-q", "--detach");
    const [a] = await projectsIn(join(dir, "src", "__fixtures__"), 1);
    const [b] = await projectsIn(join(detached, "__fixtures__"), 1);
    const [plain] = await projectsIn(join(outside, "__fixtures__"), 1);
    roots = [a!, b!];

    expect((await ws.listRepos({}, ctx())).repos).toEqual([]);
    expect((await ws.recentRepos({ recent: 5 }, ctx())).folders).toEqual([]);
    expect(await refusal(ws.listRepos({ repo: dir }, ctx()))).toMatchObject({ reason: "repo_not_found" });
    // Outside git there is no repository to judge the path against.
    roots = [plain!];
    expect((await ws.recentRepos({ recent: 5 }, ctx())).folders).toEqual([expect.objectContaining({ project: plain })]);
  });
});

