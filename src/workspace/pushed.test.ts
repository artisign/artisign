import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Workspace } from "./index.js";
import type { BranchDiffResult } from "./types.js";
import { createRemote, fakeGit, git, LOCAL_REMOTES, newWorkspace, pushToRemote, refusal, setupWorkspaceFixture, WINDOWS, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

describe("use case pushed but not in the default branch (ADR-017 §4)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let wt: string;
  let bare: string;
  const branch = "feature/diff";

  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app", { "a.txt": "one\n", "b.txt": "b\n" });
    await ws.cloneRepo({ url: remote.url });
    wt = (await ws.openBranch({ repo: "library-app", branch, create: true })).path;
    bare = join(fx.root, "library-app", ".bare");
  });
  afterEach(() => fx.cleanup());

  const diff = (path?: string, on = branch, w = ws): Promise<BranchDiffResult> => w.branchDiff({ repo: "library-app", branch: on, pushed: true, ...(path ? { path } : {}) });
  const put = async (path: string, content: string): Promise<void> => {
    await mkdir(dirname(join(wt, path)), { recursive: true });
    await writeFile(join(wt, path), content);
  };
  const commit = (message = "work", on = branch) => ws.commitBranch({ repo: "library-app", branch: on, message });
  const push = () => ws.pushBranch({ repo: "library-app", branch });
  const paths = (entries: BranchDiffResult["pushed"]): string[] | null => entries?.map((e) => e.path) ?? null;

  it("holds the pushed files after a push, with ahead empty", async () => {
    await put("c.txt", "c\n");
    await commit();
    await push();
    const res = await diff();
    expect(res.ahead).toEqual([]);
    expect(res.pushed).toMatchObject([{ path: "c.txt", status: "added", additions: 1, deletions: 0, binary: false }]);
    expect(res.pushed_commits).toBe(1);
  });

  it("lists a file changed in all three sections in each, with that section's counts and patch", async () => {
    await put("a.txt", "one\npushed\n");
    await commit();
    await push();
    await put("a.txt", "one\npushed\nahead\n");
    await commit();
    await put("a.txt", "one\npushed\nahead\nloose\n");
    const res = await diff("a.txt");
    for (const [section, line] of [[res.pushed, "pushed"], [res.ahead, "ahead"], [res.uncommitted, "loose"]] as const) {
      expect(section).toMatchObject([{ path: "a.txt", additions: 1, deletions: 0 }]);
      expect(section![0]!.patch).toContain(`+${line}`);
      expect(section![0]!.patch!.match(/^\+[a-z]/gm)).toHaveLength(1);
    }
    expect(res.pushed_commits).toBe(1);
  });

  it("returns the patch of a file changed only in this range", async () => {
    await put("a.txt", "one\npushed\n");
    await commit();
    await push();
    await put("b.txt", "loose\n");
    const res = await diff("a.txt");
    expect(res.uncommitted).toEqual([]);
    expect(res.ahead).toEqual([]);
    expect(res.pushed![0]!.patch).toContain("+pushed");
    expect((await diff("b.txt")).pushed).toEqual([]);
    expect(await refusal(diff("nope.txt"))).toMatchObject({ code: "not_found", reason: "file_not_changed" });
  });

  it("leaves out merge commits and what the default branch brought in", async () => {
    await put("c.txt", "c\n");
    await commit();
    await pushToRemote(remote, "main", { "theirs.txt": "t\n" }, "theirs");
    await ws.listRepos({ repo: "library-app", fetch: true });
    git(wt, "merge", "-q", "--no-edit", "origin/main");
    await push();
    const res = await diff();
    expect(paths(res.pushed)).toEqual(["c.txt"]);
    expect(res.pushed_commits).toBe(1);
  });

  it("is empty for the default branch and for a branch without its origin ref", async () => {
    expect(await diff(undefined, "main")).toMatchObject({ pushed: [], pushed_commits: 0 });
    await put("c.txt", "c\n");
    await commit();
    const res = await diff();
    expect(res).toMatchObject({ pushed: [], pushed_commits: 0 });
    expect(paths(res.ahead)).toEqual(["c.txt"]);
  });

  it("is null when the default branch is unknown, dangling or unrelated, or there is no base", async () => {
    await put("c.txt", "c\n");
    await commit();
    await push();
    const main = git(bare, "rev-parse", "refs/remotes/origin/main");
    const none = { pushed: null, pushed_commits: null };
    git(bare, "update-ref", "refs/remotes/origin/main", git(bare, "commit-tree", "-m", "other", git(bare, "mktree")));
    expect(await diff()).toMatchObject(none);
    expect((await diff("a.txt").catch((e: { reason: string }) => e.reason))).toBe("file_not_changed");
    git(bare, "update-ref", "-d", "refs/remotes/origin/main");
    expect(await diff()).toMatchObject(none);
    git(bare, "update-ref", "refs/remotes/origin/main", main);
    git(bare, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    expect(await diff()).toMatchObject(none);
    git(bare, "update-ref", "-d", `refs/remotes/origin/${branch}`);
    expect(await diff()).toMatchObject({ ...none, base: null, ahead: null });
  });

  it("caps the section at 1000 entries and says so", async () => {
    await mkdir(join(wt, "many"));
    await Promise.all(Array.from({ length: 1005 }, (_, i) => writeFile(join(wt, "many", `f${i}.txt`), "x\n")));
    await commit();
    await push();
    const res = await diff();
    expect(res.pushed).toHaveLength(1000);
    expect(res.truncated).toBe(true);
  });

  it("leaves both fields out without pushed", async () => {
    const res = await ws.branchDiff({ repo: "library-app", branch });
    const off = await ws.branchDiff({ repo: "library-app", branch, pushed: false });
    for (const result of [res, off]) expect(Object.keys(result).sort()).toEqual(["ahead", "base", "branch", "head", "repo", "truncated", "uncommitted", "warnings"]);
  });

  // A failing git call is an error, never an empty or missing section.
  describe.skipIf(WINDOWS)("a git failure", () => {
    const failing = async (name: string, match: string): Promise<Workspace> => newWorkspace({ ...LOCAL_REMOTES, gitBinary: await fakeGit(fx, name, match, "echo 'fatal: broken' >&2; exit 128") });
    beforeEach(async () => {
      await put("c.txt", "c\n");
      await commit();
      await push();
    });

    for (const [name, match] of [
      ["merge-base of the ahead base", '*" merge-base "*'],
      ["merge-base with the default branch", '*" merge-base "*"refs/remotes/origin/main "*'],
      ["symbolic-ref", '*" symbolic-ref "*"origin/HEAD "*'],
      ["rev-list", '*" rev-list "*"--no-merges"*'],
    ] as const) {
      it(`in ${name} fails the call`, async () => {
        const broken = await failing("broken", match);
        expect(await refusal(diff(undefined, branch, broken))).toMatchObject({ code: "git_error", reason: "git_failed" });
      });
    }

    it("in the diff of the range fails the call", async () => {
      const main = git(bare, "rev-parse", "refs/remotes/origin/main");
      const broken = await failing("broken", `*" diff "*"--numstat -z ${main} "*`);
      expect(await refusal(diff(undefined, branch, broken))).toMatchObject({ code: "git_error", reason: "git_failed" });
    });

    it("in merge-base is an error in the default answer too", async () => {
      const broken = await failing("broken", '*" merge-base "*');
      expect(await refusal(broken.branchDiff({ repo: "library-app", branch }))).toMatchObject({ code: "git_error" });
    });

    it("by a damaged own origin ref or a missing commit is an error, not another range", async () => {
      const ref = join(bare, "refs", "remotes", "origin", ...branch.split("/"));
      await mkdir(dirname(ref), { recursive: true });
      await writeFile(ref, "garbage\n");
      expect(await refusal(diff())).toMatchObject({ code: "git_error" });
      await writeFile(ref, `${"1".repeat(40)}\n`);
      expect(await refusal(diff())).toMatchObject({ code: "git_error" });
    });

    it("by a timeout is an error", async () => {
      const gitBinary = await fakeGit(fx, "slow", '*" merge-base "*"refs/remotes/origin/main "*', "sleep 5");
      const slow = await newWorkspace({ ...LOCAL_REMOTES, gitBinary, timeoutMs: 1000, killGraceMs: 100 });
      expect(await refusal(diff(undefined, branch, slow))).toMatchObject({ code: "git_error", reason: "timeout" });
    });
  });

  it.skipIf(WINDOWS)("adds at most five git calls, six with path", async () => {
    await put("c.txt", "c\n");
    await commit();
    await push();
    const log = join(fx.scripts, "calls");
    const counted = await newWorkspace({ ...LOCAL_REMOTES, gitBinary: await fakeGit(fx, "counting", "*", `echo "$*" >> ${log}`) });
    const count = async (input: { pushed?: boolean; path?: string }): Promise<number> => {
      await writeFile(log, "");
      await counted.branchDiff({ repo: "library-app", branch, ...input });
      return (await readFile(log, "utf-8")).split("\n").filter(Boolean).length;
    };
    await put("c.txt", "loose\n");
    expect((await count({ pushed: true })) - (await count({}))).toBeLessThanOrEqual(5);
    expect((await count({ pushed: true, path: "c.txt" })) - (await count({ path: "c.txt" }))).toBeLessThanOrEqual(6);
  });
});
