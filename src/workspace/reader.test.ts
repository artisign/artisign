import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Workspace, WorkspaceCallContext } from "./index.js";
import { isReadCommand, settleAll, withReadSlot } from "./limit.js";
import { createRemote, fakeGit, git, newWorkspace, pushToRemote, refusal, setupWorkspaceFixture, WINDOWS, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 60_000 });

describe("the list_repos reader (ADR-017 §5)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let bare: string;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app");
    await ws.cloneRepo({ url: remote.url });
    bare = join(fx.root, "library-app", ".bare");
  });
  afterEach(() => fx.cleanup());

  const folder = (branch: string): string => join(fx.root, "library-app", branch);
  const addWorktree = (branch: string, from: string): string => {
    git(bare, "worktree", "add", "-q", "-b", branch, folder(branch), from);
    return folder(branch);
  };
  const commit = async (dir: string, file: string): Promise<void> => {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), `${file}\n`);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", file);
  };

  /** `ahead` and `behind` as the previous implementation asked git for them, one branch at a time. */
  const previous = (branch: string): { ahead: number; behind: number | null } => {
    const ahead = Number(git(bare, "rev-list", "--count", `refs/heads/${branch}`, "--not", "--remotes=origin"));
    const onOrigin = git(bare, "for-each-ref", `refs/remotes/origin/${branch}`) !== "";
    return { ahead, behind: onOrigin ? Number(git(bare, "rev-list", "--count", `refs/heads/${branch}..refs/remotes/origin/${branch}`)) : null };
  };

  /** Diverged, merged, stacked, merged-into, local-only and remote-only branches. */
  async function history(): Promise<void> {
    const stackA = addWorktree("stack-a", "main");
    await commit(stackA, "a1");
    await commit(stackA, "a2");
    git(stackA, "push", "-q", "-u", "origin", "stack-a");
    await commit(stackA, "a3");
    const stackB = addWorktree("stack-b", "stack-a");
    await commit(stackB, "b1");
    await commit(stackB, "b2");

    const merged = addWorktree("merged", "main");
    await commit(merged, "m1");
    git(merged, "push", "-q", "-u", "origin", "merged");
    const diverged = addWorktree("diverged", "main");
    await commit(diverged, "d1");
    git(diverged, "push", "-q", "-u", "origin", "diverged");
    await commit(diverged, "d-local-1");
    await commit(diverged, "d-local-2");
    await pushToRemote(remote, "diverged", { "d-remote-1": "1" }, "remote 1");
    await pushToRemote(remote, "diverged", { "d-remote-2": "2" }, "remote 2");
    await pushToRemote(remote, "diverged", { "d-remote-3": "3" }, "remote 3");

    // `merged` lands on main with a merge commit, and main moves on.
    git(remote.seed, "fetch", "-q", "origin");
    git(remote.seed, "merge", "-q", "--no-ff", "-m", "merge", "origin/merged");
    git(remote.seed, "push", "-q", "origin", "main");
    await pushToRemote(remote, "elsewhere", { "e1": "1" }, "only on origin");

    git(bare, "fetch", "-q", "origin");
    const synced = addWorktree("synced", "main");
    await commit(synced, "s1");
    git(synced, "merge", "-q", "--no-ff", "-m", "merge main", "origin/main");
    addWorktree("fresh", "origin/main");
  }

  const expectPreviousCounts = async (): Promise<void> => {
    const [detail] = (await ws.listRepos({ repo: "library-app" })).repos;
    const locals = detail!.branches!.filter((b) => b.local);
    expect(locals.map((b) => b.branch)).toEqual(["diverged", "fresh", "main", "merged", "stack-a", "stack-b", "synced"]);
    for (const b of locals) expect({ branch: b.branch, ahead: b.ahead, behind: b.behind }).toEqual({ branch: b.branch, ...previous(b.branch) });
    expect(detail!.branches!.find((b) => b.branch === "elsewhere")).toEqual({ branch: "elsewhere", local: false, remote: true, ahead: null, behind: null, worktree: null });
    const [summary] = (await ws.listRepos({})).repos;
    for (const list of [detail!.worktrees, summary!.worktrees]) {
      expect(list).toHaveLength(7);
      for (const w of list) expect({ branch: w.branch, ahead: w.ahead, behind: w.behind }).toEqual({ branch: w.branch, ...previous(w.branch) });
    }
  };

  it("counts ahead and behind as the previous implementation did", async () => {
    await history();
    expect(previous("diverged")).toEqual({ ahead: 2, behind: 3 });
    expect(previous("stack-b")).toEqual({ ahead: 3, behind: null });
    await expectPreviousCounts();
  });

  it("counts the same when the default branch is unknown", async () => {
    await history();
    git(bare, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    expect((await ws.listRepos({})).repos[0]!.default_branch).toBeNull();
    await expectPreviousCounts();
  });

  it("still names a default branch whose ref is gone, and counts by git then", async () => {
    await history();
    git(bare, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/removed");
    expect((await ws.listRepos({})).repos[0]!.default_branch).toBe("removed");
    await expectPreviousCounts();
  });

  it("lists everything when a repository has a local branch pointing to a missing commit", async () => {
    const second = await createRemote(fx, "cafe-finder");
    await ws.cloneRepo({ url: second.url });
    await commit(folder("main"), "local-work");
    git(bare, "branch", "idle", "main");
    const listed = async (): Promise<unknown[]> => (await ws.listRepos({ repo: "library-app" })).repos[0]!.branches!;
    const intact = await listed();
    await writeFile(join(bare, "refs", "heads", "broken"), `${"1".repeat(40)}\n`);

    const res = await ws.listRepos({});
    expect(res.repos.map((r) => r.repo)).toEqual(["cafe-finder", "library-app"]);
    expect(res.repos[1]!.worktrees).toEqual([expect.objectContaining({ branch: "main", ahead: 1, behind: 0 })]);
    expect(res.warnings).toEqual([]);

    expect(intact).toEqual([expect.objectContaining({ branch: "idle", ahead: 1, behind: null }), expect.objectContaining({ branch: "main", ahead: 1, behind: 0 })]);
    const broken = { branch: "broken", local: true, remote: false, ahead: null, behind: null, worktree: null };
    expect(await listed()).toEqual([broken, ...intact]);

    // With a branch of the same name on origin, `behind` cannot be counted either.
    git(bare, "update-ref", "refs/remotes/origin/broken", "main~0");
    expect((await listed())[0]).toEqual({ ...broken, remote: true });
  });

  it("counts files in changes: a new folder with 5 files counts 5, a rename 1", async () => {
    const main = folder("main");
    await mkdir(join(main, "new-folder"));
    for (const n of [1, 2, 3, 4, 5]) await writeFile(join(main, "new-folder", `${n}.txt`), "x");
    expect((await ws.listRepos({})).repos[0]!.worktrees[0]).toMatchObject({ dirty: true, changes: 5 });
    await rename(join(main, "README.md"), join(main, "READ ME.md"));
    git(main, "add", "-A", "--", "README.md", "READ ME.md");
    expect((await ws.listRepos({ repo: "library-app" })).repos[0]!.worktrees[0]).toMatchObject({ changes: 6 });
  });

  it("does not list a worktree git is still creating", async () => {
    addWorktree("half", "main");
    git(bare, "worktree", "lock", "--reason", "initializing", folder("half"));
    const [repo] = (await ws.listRepos({ repo: "library-app" })).repos;
    expect(repo!.worktrees.map((w) => w.branch)).toEqual(["main"]);
    expect(repo!.branches!.find((b) => b.branch === "half")).toMatchObject({ worktree: null });
    // A killed `worktree add` leaves the lock behind: after 10 minutes the worktree is listed again.
    const age = async (minutes: number): Promise<void> => {
      const at = new Date(Date.now() - minutes * 60_000);
      await utimes(join(bare, "worktrees", "half", "locked"), at, at);
    };
    const listed = async (): Promise<string[]> => (await ws.listRepos({})).repos[0]!.worktrees.map((w) => w.branch);
    await age(9);
    expect(await listed()).toEqual(["main"]);
    await age(11);
    expect(await listed()).toEqual(["half", "main"]);

    git(bare, "worktree", "unlock", folder("half"));
    git(bare, "worktree", "lock", "--reason", "kept", folder("half"));
    expect((await ws.listRepos({})).repos[0]!.worktrees.map((w) => w.branch)).toEqual(["half", "main"]);
  });

  describe.skipIf(WINDOWS)("git calls", () => {
    it("puts every git call of get_branch_diff {compare} through the read limiter", async () => {
      const main = folder("main");
      await mkdir(join(main, "design", "design-system"), { recursive: true });
      await writeFile(join(main, "design", "artisign.json"), "{}\n");
      await writeFile(join(main, "design", "design-system", "tokens.json"), `{"color":{"ink":"#000"}}\n`);
      await commit(main, "design/notes.txt");
      git(main, "push", "-q", "origin", "main");
      await writeFile(join(main, "design", "design-system", "tokens.json"), `{"color":{"ink":"#111"}}\n`);
      await writeFile(join(main, "new.txt"), "x");

      const log = join(fx.scripts, "compare.log");
      const spied = await newWorkspace({ gitBinary: await fakeGit(fx, "compare", "*", `printf '%s\\n' "$*" >> '${log}'`) });
      for (const path of [undefined, "new.txt", "design/design-system/tokens.json"]) {
        await spied.compareBranch({ repo: "library-app", branch: "main", ...(path ? { path } : {}) });
      }
      const calls = (await readFile(log, "utf-8")).split("\n").filter(Boolean);
      expect(calls.some((c) => c.includes(" cat-file "))).toBe(true);
      expect(calls.filter((c) => !isReadCommand(c.split(" ")))).toEqual([]);
    });

    /** 20 worktrees and 40 local branches; 3 of the branches differ from their origin branch. */
    async function large(): Promise<void> {
      for (let i = 1; i < 20; i++) addWorktree(`wt-${i}`, "main");
      for (let i = 0; i < 20; i++) git(bare, "branch", `idle-${i}`, "main");
      for (const branch of ["wt-1", "wt-2", "wt-3"]) {
        git(folder(branch), "push", "-q", "-u", "origin", branch);
        await commit(folder(branch), `${branch}.txt`);
      }
    }

    /** A workspace whose git logs every call, and the `git <command>` of each logged one. */
    async function counted(): Promise<{ spied: Workspace; calls: () => Promise<string[]> }> {
      const log = join(fx.scripts, "calls");
      const spied = await newWorkspace({ gitBinary: await fakeGit(fx, "count", "*", `printf '%s\\n' "$*" >> '${log}'`) });
      const calls = async (): Promise<string[]> => {
        const lines = (await readFile(log, "utf-8")).split("\n").filter(Boolean);
        await writeFile(log, "");
        return lines.map((line) => line.replace(/^(-c \S+ )+/, "").split(" ")[0]!);
      };
      return { spied, calls };
    }

    it("makes a fixed number of calls per repository, per worktree and per differing branch", async () => {
      await large();
      const { spied, calls } = await counted();
      const tally = (list: string[]): Record<string, number> => list.reduce<Record<string, number>>((all, c) => ({ ...all, [c]: (all[c] ?? 0) + 1 }), {});

      await spied.listRepos({});
      const summary = await calls();
      expect(tally(summary)).toEqual({ worktree: 1, "for-each-ref": 1, config: 1, log: 1, status: 20, "rev-list": 3 });
      expect(summary.length).toBeLessThanOrEqual(8 + 20 + 3);

      const listProjects = vi.fn(async () => []);
      const res = await spied.listRepos({ repo: "library-app" }, { listProjects });
      expect(res.repos[0]!.branches).toHaveLength(40);
      const detail = await calls();
      // One `ls-files` per returned worktree row finds its projects.
      expect(tally(detail)).toEqual({ worktree: 1, "for-each-ref": 1, config: 1, log: 1, status: 20, "ls-files": 20, "rev-list": 3 });
      expect(detail.length).toBeLessThanOrEqual(8 + 20 + 20 + 3);
      expect(listProjects).toHaveBeenCalledTimes(1);
    });

    it("fails as a timeout when the log times out, without counting branch by branch", async () => {
      git(bare, "branch", "idle", "main");
      const log = join(fx.scripts, "timeout.log");
      const gitBinary = await fakeGit(fx, "slow-log", "*", `printf '%s\\n' "$*" >> '${log}'; case " $* " in *" log "*) exec sleep 30 ;; esac`);
      const slow = await newWorkspace({ gitBinary, timeoutMs: 2000, killGraceMs: 100 });
      for (const input of [{}, { repo: "library-app" }]) {
        await writeFile(log, "");
        // The listing leaves the repository out, its detail form fails.
        if ("repo" in input) expect(await refusal(slow.listRepos(input))).toMatchObject({ code: "git_error", reason: "timeout" });
        else expect(await slow.listRepos(input)).toMatchObject({ repos: [], warnings: [{ kind: "repo_unreadable", repo: "library-app" }] });
        const calls = await readFile(log, "utf-8");
        expect(calls).toContain(" log ");
        expect(calls).not.toContain(" rev-list ");
      }
    });

    it("locates the external candidates side by side, each once per call", async () => {
      const roots: string[] = [];
      for (let i = 0; i < 4; i++) {
        const dir = join(fx.scripts, `external-${i}`);
        git(fx.scripts, "clone", "-q", remote.url, dir);
        roots.push(dir);
      }
      const log = join(fx.scripts, "locating.log");
      const real = execFileSync("which", ["git"], { encoding: "utf-8" }).trim();
      // `--show-toplevel` is the first call of locating a candidate.
      const gitBinary = await fakeGit(fx, "locating", '*" --show-toplevel "*', `echo start >> '${log}'; sleep 0.3; ${real} "$@"; code=$?; echo end >> '${log}'; exit $code`);
      const spied = await newWorkspace({ gitBinary });
      const ctx: WorkspaceCallContext = { listFolderRoots: async () => roots };

      // An absolute `repo` checks that the repository is one of them: the candidate inside it is enough (ADR-018 §4).
      for (const input of [{}, { repo: roots[2]! }]) {
        await writeFile(log, "");
        await spied.listRepos(input, ctx);
        const lines = (await readFile(log, "utf-8")).split("\n").filter(Boolean);
        expect(lines.filter((l) => l === "start")).toHaveLength("repo" in input ? 1 : roots.length);
        if (!("repo" in input)) expect(lines.slice(0, 2)).toEqual(["start", "start"]);
      }
    });

    it("runs at most 8 git processes at once across repositories, external ones included", async () => {
      await large();
      const second = await createRemote(fx, "cafe-finder", { "design/artisign.json": "{}\n" });
      await ws.cloneRepo({ url: second.url });
      const roots: string[] = [];
      for (let i = 0; i < 12; i++) {
        const dir = join(fx.scripts, `external-${i}`);
        git(fx.scripts, "clone", "-q", second.url, dir);
        roots.push(join(dir, "design"));
      }
      const log = join(fx.scripts, "running");
      const real = execFileSync("which", ["git"], { encoding: "utf-8" }).trim();
      const gitBinary = await fakeGit(fx, "slow", "*", `echo start >> '${log}'; sleep 0.05; ${real} "$@"; code=$?; echo end >> '${log}'; exit $code`);
      const spied = await newWorkspace({ gitBinary });
      const ctx: WorkspaceCallContext = { listFolderRoots: async () => roots };

      const [all] = await Promise.all([spied.listRepos({}, ctx), spied.listRepos({ repo: "library-app" }, ctx)]);
      expect(all.repos).toHaveLength(14);

      let running = 0;
      let peak = 0;
      for (const line of (await readFile(log, "utf-8")).split("\n").filter(Boolean)) {
        running += line === "start" ? 1 : -1;
        peak = Math.max(peak, running);
      }
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(8);
    });
  });
});

describe("the read limiter", () => {
  it("limits reads, not the calls that talk to a remote or write", () => {
    for (const args of [["status"], ["-c", "a=b", "diff"], ["--literal-pathspecs", "diff"], ["worktree", "list"], ["remote", "get-url", "origin"]]) expect(isReadCommand(args)).toBe(true);
    for (const args of [["fetch"], ["-c", "protocol.allow=never", "push"], ["clone"], ["commit"], ["worktree", "add"], ["remote", "set-head"]]) expect(isReadCommand(args)).toBe(false);
  });

  it("frees the slot of a failed call and lets every waiting call run", async () => {
    let running = 0;
    let peak = 0;
    const calls = Array.from({ length: 30 }, (_, i) =>
      withReadSlot(async () => {
        peak = Math.max(peak, ++running);
        await new Promise((resolve) => setImmediate(resolve));
        running--;
        if (i % 3 === 0) throw new Error(`call ${i}`);
      }),
    );
    await expect(settleAll(calls)).rejects.toThrow("call 0");
    expect(peak).toBe(8);
    expect(running).toBe(0);
  });
});
