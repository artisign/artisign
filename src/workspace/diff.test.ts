import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { chmod, mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "./index.js";
import { createRemote, git, newWorkspace, pushToRemote, refusal, setupWorkspaceFixture, WINDOWS, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

describe("use case branch diff (ADR-016 §4)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let wt: string;
  const branch = "feature/diff";
  const diff = (path?: string) => ws.branchDiff({ repo: "library-app", branch, ...(path ? { path } : {}) });

  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app", { "design/artisign.json": "{}\n", "a.txt": "one\ntwo\nthree\n", "gone.txt": "bye\n", "old-name.txt": "line1\nline2\nline3\nline4\nline5\n" });
    await ws.cloneRepo({ url: remote.url });
    wt = (await ws.openBranch({ repo: "library-app", branch, create: true })).path;
  });
  afterEach(() => fx.cleanup());

  it("lists modified, added (staged), deleted, renamed and untracked files with counts; ignored files are absent", async () => {
    await writeFile(join(wt, "a.txt"), "one\nTWO\nthree\nfour\n");
    await writeFile(join(wt, "staged.txt"), "s\n");
    git(wt, "add", "staged.txt");
    await rm(join(wt, "gone.txt"));
    await rename(join(wt, "old-name.txt"), join(wt, "new-name.txt"));
    git(wt, "add", "-A", "old-name.txt", "new-name.txt");
    await writeFile(join(wt, "fresh.txt"), "x\n");
    await writeFile(join(wt, ".gitignore"), "ignored.log\n");
    await writeFile(join(wt, "ignored.log"), "x\n");
    const res = await diff();
    const by = Object.fromEntries(res.uncommitted.map((e) => [e.path, e]));
    expect(by["a.txt"]).toMatchObject({ status: "modified", additions: 2, deletions: 1, binary: false });
    expect(by["staged.txt"]).toMatchObject({ status: "added", additions: 1 });
    expect(by["gone.txt"]).toMatchObject({ status: "deleted", deletions: 1 });
    expect(by["new-name.txt"]).toMatchObject({ status: "renamed", old_path: "old-name.txt" });
    expect(by["fresh.txt"]).toMatchObject({ status: "added", untracked: true, additions: null, deletions: null, binary: null });
    expect(by["ignored.log"]).toBeUndefined();
    expect(by[".gitignore"]).toMatchObject({ untracked: true });
    expect(res.head).toBe(git(wt, "rev-parse", "HEAD"));
    expect(res.truncated).toBe(false);
    expect(res.warnings).toEqual([]);
  });

  it("changes nothing in the worktree: no index write, no new status entries", async () => {
    await writeFile(join(wt, "a.txt"), "changed\n");
    const status = git(wt, "status", "--porcelain");
    await diff();
    await diff("a.txt");
    expect(git(wt, "status", "--porcelain")).toBe(status);
    expect(git(wt, "diff", "--cached", "--name-only")).toBe("");
  });

  it("ahead: nothing ahead of the default branch gives [] with base = HEAD; a commit shows under ahead, not uncommitted", async () => {
    let res = await diff();
    expect(res.ahead).toEqual([]);
    expect(res.base).toBe(res.head);
    await writeFile(join(wt, "b.txt"), "b\n");
    await ws.commitBranch({ repo: "library-app", branch, message: "b" });
    res = await diff();
    expect(res.uncommitted).toEqual([]);
    expect(res.ahead).toMatchObject([{ path: "b.txt", status: "added", additions: 1, deletions: 0 }]);
    expect(res.base).toBe(git(wt, "rev-parse", "refs/remotes/origin/main"));
  });

  it("ahead is null without any origin ref to compare with", async () => {
    const dir = join(fx.root, "library-app", ".bare");
    git(dir, "update-ref", "-d", "refs/remotes/origin/main");
    git(dir, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    const res = await diff();
    expect(res).toMatchObject({ ahead: null, base: null });
  });

  it("measures a diverged branch from its merge-base, so the remote's own new commits do not show", async () => {
    await writeFile(join(wt, "mine.txt"), "m\n");
    await ws.commitBranch({ repo: "library-app", branch, message: "mine" });
    await pushToRemote(remote, "main", { "theirs.txt": "t\n" }, "theirs");
    await ws.listRepos({ repo: "library-app", fetch: true });
    const res = await diff();
    expect(res.ahead!.map((e) => e.path)).toEqual(["mine.txt"]);
  });

  it("returns one file's unified patch for each section that has it", async () => {
    await writeFile(join(wt, "a.txt"), "one\nTWO\nthree\n");
    await ws.commitBranch({ repo: "library-app", branch, message: "a" });
    await writeFile(join(wt, "a.txt"), "one\nTWO\nTHREE\n");
    const res = await diff("a.txt");
    expect(res.uncommitted).toHaveLength(1);
    expect(res.uncommitted[0]!.patch).toContain("+THREE");
    expect(res.uncommitted[0]!.patch).not.toContain("+TWO");
    expect(res.ahead).toHaveLength(1);
    expect(res.ahead![0]!.patch).toContain("+TWO");
    expect(res.ahead![0]!.patch_truncated).toBeUndefined();
  });

  it("returns the patch of an untracked file and of a renamed one (by either path)", async () => {
    await writeFile(join(wt, "fresh.txt"), "hello\nworld\n");
    const fresh = (await diff("fresh.txt")).uncommitted[0]!;
    expect(fresh).toMatchObject({ untracked: true, additions: 2, deletions: 0, binary: false });
    expect(fresh.patch).toContain("+hello");
    await rename(join(wt, "old-name.txt"), join(wt, "new-name.txt"));
    git(wt, "add", "-A", "old-name.txt", "new-name.txt");
    for (const path of ["old-name.txt", "new-name.txt"]) {
      const entry = (await diff(path)).uncommitted[0]!;
      expect(entry).toMatchObject({ status: "renamed", old_path: "old-name.txt", path: "new-name.txt" });
      expect(entry.patch).toContain("rename from old-name.txt");
    }
  });

  // `:` and `*` are invalid in Windows file names; brackets are valid there.
  const literalPath = async (files: string[], pick: string): Promise<void> => {
    await mkdir(join(wt, "pages"), { recursive: true });
    for (const f of files) await writeFile(join(wt, f), "base\n");
    await ws.commitBranch({ repo: "library-app", branch, message: "files" });
    for (const f of files) await writeFile(join(wt, f), `edited ${f}\n`);
    const res = await diff(pick);
    expect(res.uncommitted.map((e) => e.path)).toEqual([pick]);
    expect(res.uncommitted[0]!.patch).toContain(`+edited ${pick}`);
    for (const other of files.filter((f) => f !== pick)) expect(res.uncommitted[0]!.patch).not.toContain(other);
  };
  it("takes path literally: brackets select exactly one file", () => literalPath(["pages/[id].tsx", "pages/i.tsx"], "pages/[id].tsx"));
  it.skipIf(WINDOWS)("takes path literally: a leading colon selects exactly one file", () => literalPath([":odd.txt", "o.txt"], ":odd.txt"));
  it.skipIf(WINDOWS)("takes path literally: a star selects exactly one file", () => literalPath(["s*.txt", "sa.txt"], "s*.txt"));

  it("returns the patch of an LF file under core.autocrlf=true (git's CRLF warning on stderr is not a failure)", async () => {
    await writeFile(join(wt, "lf.txt"), "one\n");
    await ws.commitBranch({ repo: "library-app", branch, message: "lf" });
    git(wt, "config", "core.autocrlf", "true");
    await writeFile(join(wt, "lf.txt"), "one\ntwo\n");
    await writeFile(join(wt, "fresh-lf.txt"), "a\nb\n");
    expect((await diff("lf.txt")).uncommitted[0]!.patch).toContain("+two");
    expect((await diff("fresh-lf.txt")).uncommitted[0]!.patch).toContain("+a");
  });

  it("lists an untracked nested repository as a directory entry with no patch, not a silent empty diff", async () => {
    const sub = join(wt, "sub");
    await mkdir(sub);
    git(sub, "init", "-q");
    await writeFile(join(sub, "f.txt"), "x\n");
    git(sub, "add", "-A");
    git(sub, "commit", "-qm", "x");
    const res = await diff();
    expect(res.uncommitted.find((e) => e.path === "sub/")).toMatchObject({ untracked: true, directory: true, additions: null });
    expect((await diff("sub/")).uncommitted[0]).toMatchObject({ directory: true, patch: null });
  });

  it("flags binary files (tracked and untracked) with no patch body", async () => {
    const bytes = Buffer.from([0, 1, 2, 3, 0, 255, 0, 7]);
    await writeFile(join(wt, "pic.bin"), bytes);
    expect((await diff("pic.bin")).uncommitted[0]).toMatchObject({ binary: true, additions: null, deletions: null, patch: null });
    await ws.commitBranch({ repo: "library-app", branch, message: "bin" });
    await writeFile(join(wt, "pic.bin"), Buffer.from([9, 0, 0, 1]));
    const res = await diff();
    expect(res.uncommitted[0]).toMatchObject({ path: "pic.bin", binary: true, additions: null });
    expect((await diff("pic.bin")).uncommitted[0]!.patch).toBeNull();
  });

  it("cuts a patch at the last newline before 64 KiB and marks it truncated", async () => {
    await writeFile(join(wt, "big.txt"), Array.from({ length: 20_000 }, (_, i) => `line number ${i}\n`).join(""));
    const entry = (await diff("big.txt")).uncommitted[0]!;
    expect(entry.patch_truncated).toBe(true);
    expect(Buffer.byteLength(entry.patch!)).toBeLessThanOrEqual(65_536);
    expect(entry.patch!.endsWith("\n")).toBe(true);
    expect(entry.additions).toBe(20_000);
  });

  it("stops git early instead of buffering a huge patch", async () => {
    await writeFile(join(wt, "huge.txt"), "x".repeat(50) + "\n".repeat(1) + Array.from({ length: 400_000 }, () => "0123456789abcdef\n").join(""));
    const started = Date.now();
    const entry = (await diff("huge.txt")).uncommitted[0]!;
    expect(entry.patch_truncated).toBe(true);
    expect(Buffer.byteLength(entry.patch!)).toBeLessThanOrEqual(65_536);
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it("caps each list at 1000 entries and says so", async () => {
    await mkdir(join(wt, "many"));
    await Promise.all(Array.from({ length: 1005 }, (_, i) => writeFile(join(wt, "many", `f${i}.txt`), "x\n")));
    const res = await diff();
    expect(res.uncommitted).toHaveLength(1000);
    expect(res.truncated).toBe(true);
  });

  it("refuses a path that is not a changed file, with no file read", async () => {
    await writeFile(join(wt, "a.txt"), "changed\n");
    expect(await refusal(diff("README.md"))).toMatchObject({ code: "not_found", reason: "file_not_changed" });
    expect(await refusal(diff("../../etc/passwd"))).toMatchObject({ reason: "file_not_changed" });
  });

  it("answers worktree_not_found, repo_not_found and invalid_branch", async () => {
    expect(await refusal(ws.branchDiff({ repo: "library-app", branch: "nope" }))).toMatchObject({ code: "not_found", reason: "worktree_not_found" });
    expect(await refusal(ws.branchDiff({ repo: "missing", branch }))).toMatchObject({ code: "not_found", reason: "repo_not_found" });
    expect(await refusal(ws.branchDiff({ repo: "library-app", branch: "-x" }))).toMatchObject({ reason: "invalid_branch" });
  });

  it("redacts credentials from caller input in error messages", async () => {
    const res = await refusal(ws.branchDiff({ repo: "library-app", branch: "https://user:secret@example.com/x" }));
    expect(res.message).not.toContain("secret");
  });

  it("answers empty_repository for an unborn HEAD", async () => {
    const dir = join(fx.root, "empty");
    await mkdir(join(dir, ".bare"), { recursive: true });
    git(dir, "init", "--bare", "-q", ".bare");
    git(join(dir, ".bare"), "worktree", "prune");
    // A bare repository with an unborn main, checked out as a worktree via --orphan.
    git(join(dir, ".bare"), "worktree", "add", "--orphan", "-b", "main", join(dir, "main"));
    expect(await refusal(ws.branchDiff({ repo: "empty", branch: "main" }))).toMatchObject({ code: "invalid_state", reason: "empty_repository" });
  });

  it.skipIf(WINDOWS)("never runs a configured external diff driver or textconv filter", async () => {
    const marker = join(fx.scripts, "ran");
    const script = join(fx.scripts, "driver.sh");
    await writeFile(script, `#!/bin/sh\ntouch ${marker}\nexit 0\n`);
    await chmod(script, 0o755);
    await writeFile(join(wt, ".gitattributes"), "*.txt diff=evil\n");
    git(wt, "config", "diff.external", script);
    git(wt, "config", "diff.evil.textconv", script);
    git(wt, "config", "diff.evil.command", script);
    await writeFile(join(wt, "a.txt"), "changed\n");
    const entry = (await diff("a.txt")).uncommitted[0]!;
    expect(entry.patch).toContain("+changed");
    await expect(realpath(marker)).rejects.toThrow();
  });
});

describe("use case branch diff on an external checkout (ADR-016 §4)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let dir: string;

  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    const remote = await createRemote(fx, "library-app", { "design/artisign.json": "{}\n", "src/code.ts": "a\n" });
    const outside = await realpath(await (async () => { const p = join(fx.remotes, "..", "elsewhere"); await mkdir(p, { recursive: true }); return p; })());
    dir = join(outside, "library-app");
    git(outside, "clone", "-q", remote.url, dir);
  });
  afterEach(() => fx.cleanup());

  it("lists changes outside the project folders too, and accepts the id as repo", async () => {
    await writeFile(join(dir, "src", "code.ts"), "b\n");
    await writeFile(join(dir, "design", "new.html"), "<p></p>\n");
    const ctx = { listFolderRoots: async () => [join(dir, "design")] };
    const res = await ws.branchDiff({ repo: dir, branch: "main" }, ctx);
    expect(res.repo).toBe(dir);
    expect(res.uncommitted.map((e) => e.path).sort()).toEqual(["design/new.html", "src/code.ts"]);
    expect(res.ahead).toEqual([]);
    expect(await refusal(ws.branchDiff({ repo: dir, branch: "main" }))).toMatchObject({ reason: "repo_not_found" });
  });
});
