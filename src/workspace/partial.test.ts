import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Workspace, WorkspaceCallContext } from "./index.js";
import { createRemote, fakeGit, git, LOCAL_REMOTES, newWorkspace, pushToRemote, refusal, setupWorkspaceFixture, WINDOWS, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 60_000 });

const tokens = (ink: string): string => `${JSON.stringify({ color: { ink } })}\n`;

describe("reading a repository that does not hold every object (ADR-017 §5)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let checkout: string;
  let ctx: WorkspaceCallContext;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app", { "README.md": "library\n", "design/artisign.json": "{}\n", "design/design-system/tokens.json": tokens("#000"), "logo.bin": "\u0000one" });
    git(remote.bare, "config", "uploadpack.allowFilter", "true");
    // `work` changes the tokens twice before `main` changes them again, so the values at the fork are on no tip.
    await pushToRemote(remote, "work", { "design/design-system/tokens.json": tokens("#111") }, "first");
    await pushToRemote(remote, "work", { "design/design-system/tokens.json": tokens("#222") }, "second");
    await pushToRemote(remote, "main", { "design/design-system/tokens.json": tokens("#333") }, "main moves on", "main");
  });
  afterEach(() => fx.cleanup());

  const folder = (branch: string): string => join(fx.scripts, branch);
  /** An external checkout with the worktrees `work` and `mine`; `mine` has no branch on origin. */
  const clone = (filter: string): void => {
    checkout = join(fx.scripts, "checkout");
    git(fx.scripts, "clone", "-q", `--filter=${filter}`, pathToFileURL(remote.bare).href, checkout);
    // The clone options need a `file:` URL; the transport checks of fetch and push accept the plain path.
    git(checkout, "remote", "set-url", "origin", remote.bare);
    git(checkout, "worktree", "add", "-q", folder("work"), "work");
    git(checkout, "worktree", "add", "-q", "--no-track", "-b", "mine", folder("mine"), "origin/work");
    ctx = { listFolderRoots: async () => [join(checkout, "design")] };
  };
  const packs = async (): Promise<string[]> => (await readdir(join(checkout, ".git", "objects", "pack"))).sort();
  const put = async (dir: string, file: string, content: string): Promise<void> => {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), content);
  };
  const diff = (branch: string, more: { path?: string; pushed?: boolean } = {}, using = ws) => using.branchDiff({ repo: checkout, branch, ...more }, ctx);
  const compare = (branch: string, using = ws) => using.compareBranch({ repo: checkout, branch }, ctx);

  describe.each(["blob:none", "tree:0"])("a partial clone (%s)", (filter) => {
    beforeEach(async () => {
      clone(filter);
      await put(folder("mine"), "README.md", "edited\n");
    });

    it("reading never contacts the remote", async () => {
      const before = await packs();
      await ws.listRepos({}, ctx);
      await ws.listRepos({ repo: checkout }, ctx);
      for (const branch of ["work", "mine"]) {
        for (const read of [() => diff(branch), () => diff(branch, { pushed: true }), () => diff(branch, { path: "README.md" }), () => compare(branch)]) await read().catch(() => undefined);
      }
      expect(await packs()).toEqual(before);
    });

    it("lists the repository with its counts", async () => {
      const [entry] = (await ws.listRepos({ repo: checkout }, ctx)).repos;
      expect(entry!.worktrees.find((w) => w.branch === "mine")).toMatchObject({ changes: 1, ahead: 0 });
      expect(entry!.worktrees.find((w) => w.branch === "work")).toMatchObject({ changes: 0, ahead: 0, behind: 0 });
    });

    it("keeps the uncommitted files when what is ahead cannot be read", async () => {
      const res = await diff("mine");
      expect(res).toMatchObject({ base: null, ahead: null, uncommitted: [{ path: "README.md", status: "modified" }] });
      expect(res.warnings).toEqual([expect.objectContaining({ kind: "external_unreadable", repo: checkout })]);
      expect((await diff("mine", { path: "README.md" })).uncommitted[0]!.patch).toContain("+edited");
      expect(await refusal(diff("mine", { path: "design/design-system/tokens.json" }))).toMatchObject({ code: "git_error" });
    });

    it("fails the forms that need the missing objects", async () => {
      expect(await refusal(compare("mine"))).toMatchObject({ code: "git_error" });
      expect(await refusal(diff("work", { pushed: true }))).toMatchObject({ code: "git_error" });
    });

    it("still fetches, commits and pushes", async () => {
      await pushToRemote(remote, "work", { "new.txt": "n\n" }, "elsewhere");
      const res = await ws.listRepos({ repo: checkout, fetch: true }, ctx);
      expect(res.warnings).toEqual([]);
      expect(res.repos[0]!.worktrees.find((w) => w.branch === "work")).toMatchObject({ behind: 1 });
      await put(folder("mine"), "design/screens/search.html", "<p></p>\n");
      expect((await ws.commitBranch({ repo: checkout, branch: "mine", message: "search" }, ctx)).sha).toEqual(expect.any(String));
      expect(await ws.pushBranch({ repo: checkout, branch: "mine" }, ctx)).toMatchObject({ branch: "mine" });
    });
  });

  it("still lists the changed files when their line counts cannot be read", async () => {
    clone("blob:none");
    // Moved without a checkout: the contents of the new `HEAD` were never downloaded.
    git(checkout, "update-ref", "refs/heads/mine", "refs/remotes/origin/work~1");
    const res = await diff("mine");
    expect(res.uncommitted).toEqual([{ path: "design/design-system/tokens.json", status: "modified", binary: null, additions: null, deletions: null }]);
  });

  it("treats a worktree whose status needs missing objects like any unreadable repository", async () => {
    clone("tree:0");
    git(checkout, "update-ref", "refs/heads/mine", "refs/remotes/origin/work~1");
    const all = await ws.listRepos({}, ctx);
    expect(all.repos).toEqual([]);
    expect(all.warnings).toEqual([expect.objectContaining({ kind: "external_unreadable", repo: checkout })]);
    expect(await refusal(ws.listRepos({ repo: checkout }, ctx))).toMatchObject({ code: "git_error" });
  });

  describe("when the contents of HEAD are not there", () => {
    const TOKENS = "design/design-system/tokens.json";
    const changed = (path: string, status: string) => ({ path, status, binary: null, additions: null, deletions: null });
    beforeEach(() => {
      clone("blob:none");
      // Moved without a checkout: the tokens of the new `HEAD` were never downloaded.
      git(checkout, "update-ref", "refs/heads/mine", "refs/remotes/origin/work~1");
    });

    it("lists staged and unstaged changes side by side", async () => {
      await put(folder("mine"), TOKENS, tokens("#444"));
      await put(folder("mine"), "README.md", "edited\n");
      expect((await diff("mine")).uncommitted).toEqual([changed("README.md", "modified"), changed(TOKENS, "modified")]);
    });

    it("lists a renamed file as deleted and added", async () => {
      git(folder("mine"), "mv", "README.md", "READ.md");
      expect((await diff("mine")).uncommitted).toEqual([changed("READ.md", "added"), changed("README.md", "deleted"), changed(TOKENS, "modified")]);
    });

    it("maps a file that is gone again and a conflict as the diff would", async () => {
      await put(folder("mine"), "brief.txt", "x\n");
      git(folder("mine"), "add", "brief.txt");
      await rm(join(folder("mine"), "brief.txt"));
      await rm(join(folder("mine"), "logo.bin"));
      const blob = git(folder("mine"), "rev-parse", "HEAD:README.md");
      const stages = [1, 2, 3].map((stage) => `100644 ${blob} ${stage}\tREADME.md\n`).join("");
      execFileSync("git", ["update-index", "--index-info"], { cwd: folder("mine"), input: `0 ${"0".repeat(40)}\tREADME.md\n${stages}` });
      expect((await diff("mine")).uncommitted).toEqual([changed("README.md", "modified"), changed(TOKENS, "modified"), changed("logo.bin", "deleted")]);
    });

    it("answers for a binary file without a text patch, and fails for a patch whose content is missing", async () => {
      await put(folder("mine"), "logo.bin", "\u0000two");
      git(folder("mine"), "add", "logo.bin");
      expect((await diff("mine", { path: "logo.bin" })).uncommitted).toEqual([{ path: "logo.bin", status: "modified", binary: true, additions: null, deletions: null, patch: null }]);
      expect(await refusal(diff("mine", { path: TOKENS }))).toMatchObject({ code: "git_error" });
    });

    it("counts the lines of a patch it can give", async () => {
      await put(folder("mine"), "README.md", "edited\n");
      expect((await diff("mine", { path: "README.md" })).uncommitted[0]).toMatchObject({ binary: false, additions: 1, deletions: 1, patch: expect.stringContaining("+edited") });
    });
  });

  it("fails when the folders of HEAD are not there either", async () => {
    clone("tree:0");
    git(checkout, "update-ref", "refs/heads/mine", "refs/remotes/origin/work~1");
    expect(await refusal(diff("mine"))).toMatchObject({ code: "git_error" });
  });

  describe.each(["blob:none", "tree:0"])("a partial clone of the workspace (%s)", (filter) => {
    let bare: string;
    beforeEach(async () => {
      const other = await createRemote(fx, "cafe-finder");
      await ws.cloneRepo({ url: other.url });
      bare = join(fx.root, "library-app", ".bare");
      await mkdir(dirname(bare), { recursive: true });
      git(fx.scripts, "clone", "-q", "--bare", `--filter=${filter}`, pathToFileURL(remote.bare).href, bare);
      git(bare, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
      git(bare, "fetch", "-q", "origin");
      git(bare, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    });

    it("keeps the uncommitted files when what is ahead cannot be read", async () => {
      const opened = await ws.openBranch({ repo: "library-app", branch: "mine", create: true, base: "work" });
      await put(opened.path, "README.md", "edited\n");
      const res = await ws.branchDiff({ repo: "library-app", branch: "mine" });
      expect(res).toMatchObject({ base: null, ahead: null, uncommitted: [{ path: "README.md" }] });
      expect(res.warnings).toEqual([expect.objectContaining({ kind: "repo_unreadable", repo: "library-app" })]);
    });

    it("lists the other repositories when this one cannot be read", async () => {
      await ws.openBranch({ repo: "library-app", branch: "work" });
      // `status` fails: with `tree:0` the folders of this commit are not there; with `blob:none` the index is damaged.
      if (filter === "tree:0") git(bare, "update-ref", "refs/heads/work", "refs/remotes/origin/work~1");
      else await writeFile(join(bare, "worktrees", "work", "index"), "not an index");
      const res = await ws.listRepos({});
      expect(res.repos.map((r) => r.repo)).toEqual(["cafe-finder"]);
      expect(res.warnings).toEqual([expect.objectContaining({ kind: "repo_unreadable", repo: "library-app" })]);
      expect(await refusal(ws.listRepos({ repo: "library-app" }))).toMatchObject({ code: "git_error" });
    });

    it.skipIf(WINDOWS)("treats a repository that runs out of time the same way", async () => {
      await ws.openBranch({ repo: "library-app", branch: "work" });
      const binary = await fakeGit(fx, "hanging", '*" status "*', `case "$(pwd)" in */library-app/*) exec sleep 30 ;; esac`);
      const spied = await newWorkspace({ ...LOCAL_REMOTES, gitBinary: binary, timeoutMs: 3000 });
      const res = await spied.listRepos({});
      expect(res.repos.map((r) => r.repo)).toEqual(["cafe-finder"]);
      expect(res.warnings).toEqual([expect.objectContaining({ kind: "repo_unreadable", repo: "library-app" })]);
    });
  });

  it.each(["blob:none", "tree:0"])("opens a branch in a partial clone of the workspace (%s)", async (filter) => {
    const bare = join(fx.root, "library-app", ".bare");
    await mkdir(dirname(bare), { recursive: true });
    git(fx.scripts, "clone", "-q", "--bare", `--filter=${filter}`, pathToFileURL(remote.bare).href, bare);
    git(bare, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
    git(bare, "fetch", "-q", "origin");
    const opened = await ws.openBranch({ repo: "library-app", branch: "work" });
    expect(JSON.parse(await readFile(join(opened.path, "design/design-system/tokens.json"), "utf-8"))).toEqual({ color: { ink: "#222" } });
  });

  describe.skipIf(WINDOWS)("git calls", () => {
    it("reading never starts a transfer, with older git versions too", async () => {
      const bundle = join(fx.scripts, "objects.bundle");
      git(remote.bare, "bundle", "create", "-q", bundle, "main", "work");
      git(checkout, "config", "fetch.bundleURI", bundle);
      // Stands in for a git that does not know `GIT_NO_LAZY_FETCH`.
      const old = await newWorkspace({ ...LOCAL_REMOTES, gitBinary: await fakeGit(fx, "old-git", "*", "unset GIT_NO_LAZY_FETCH") });
      const state = async (): Promise<unknown> => [git(checkout, "for-each-ref"), await packs()];
      const before = await state();
      for (const read of [() => compare("mine", old), () => diff("mine", {}, old), () => old.listRepos({}, ctx), () => old.recentRepos({ repo: checkout, recent: 10 }, ctx)]) await read().catch(() => undefined);
      expect(await state()).toEqual(before);
    });

    beforeEach(async () => {
      clone("blob:none");
      await put(folder("mine"), "README.md", "edited\n");
    });

    it("turns transfers off for every git call of a read, not for a fetch", async () => {
      const log = join(fx.scripts, "env.log");
      const gitBinary = await fakeGit(fx, "env", "*", `printf '%s|%s|%s\\n' "\${GIT_NO_LAZY_FETCH-unset}" "\${GIT_ALLOW_PROTOCOL-unset}" "$*" >> '${log}'`);
      const spied = await newWorkspace({ ...LOCAL_REMOTES, gitBinary });
      const lines = async (): Promise<string[]> => (await readFile(log, "utf-8")).split("\n").filter(Boolean);
      await spied.listRepos({}, ctx);
      await spied.listRepos({ repo: checkout }, ctx);
      await diff("work", { pushed: true }, spied).catch(() => undefined);
      await diff("mine", { path: "README.md" }, spied);
      await compare("work", spied).catch(() => undefined);
      expect((await lines()).filter((line) => !line.startsWith("1||"))).toEqual([]);
      await writeFile(log, "");
      await spied.listRepos({ repo: checkout, fetch: true }, ctx);
      expect((await lines()).find((line) => / fetch /.test(line))).not.toMatch(/^1\|\|/);
    });

    it("leaves no git process running after compare fails beside the status", async () => {
      const marker = join(fx.scripts, "finished");
      const gitBinary = await fakeGit(fx, "slow", "*", `case " $* " in *" symbolic-ref "*"refs/remotes/origin/HEAD"*) exit 128 ;; *" status "*) sleep 1; : > '${marker}' ;; esac`);
      const spied = await newWorkspace({ ...LOCAL_REMOTES, gitBinary });
      expect(await refusal(compare("work", spied))).toMatchObject({ code: "git_error" });
      await expect(access(marker)).resolves.toBeUndefined();
    });

    it("leaves no git process running after compare fails on a count", async () => {
      const marker = join(fx.scripts, "finished");
      const gitBinary = await fakeGit(fx, "slow-count", "*", `case " $* " in *" rev-list "*"--remotes=origin"*) exit 128 ;; *" rev-parse "*"refs/remotes/origin/work "*) sleep 1; : > '${marker}' ;; esac`);
      const spied = await newWorkspace({ ...LOCAL_REMOTES, gitBinary });
      expect(await refusal(compare("work", spied))).toMatchObject({ code: "git_error" });
      await expect(access(marker)).resolves.toBeUndefined();
    });
  });
});
