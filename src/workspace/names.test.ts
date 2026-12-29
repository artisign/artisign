import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { BranchChange, ChangeSummary, RecentReposResult, Workspace, WorkspaceCallContext } from "./index.js";
import { createRemote, fakeGit, git, LOCAL_REMOTES, newWorkspace, pushToRemote, refusal, setupWorkspaceFixture, WINDOWS, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 60_000 });

const tokens = (ink: string): string => `${JSON.stringify({ color: { ink } })}\n`;
const BASE: Record<string, string> = {
  "README.md": "library\n",
  "design/artisign.json": "{}\n",
  "design/screens/catalog.html": "<p>catalog</p>\n",
  "design/screens/loans.html": "<p>loans</p>\n",
  "design/design-system/tokens.json": tokens("#000"),
  "old/artisign.json": "{}\n",
  "old/screens/gone.html": "<p></p>\n",
};
const EMPTY: ChangeSummary = { screens: [], screen_count: 0 };
const MINUTE = 60_000;

describe("list_repos {recent}: names for branches without a folder (ADR-017 §9)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let bare: string;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app", BASE);
    await ws.cloneRepo({ url: remote.url });
    bare = join(fx.root, "library-app", ".bare");
  });
  afterEach(() => fx.cleanup());

  const folder = (branch: string): string => join(fx.root, "library-app", branch);
  /** A branch with one commit of `files` (`null` deletes), its worktree removed again. */
  const branchWith = async (branch: string, files: Record<string, string | null>, from = "main"): Promise<string> => {
    const dir = join(fx.scripts, "scratch");
    git(bare, "worktree", "add", "-q", "--no-track", "-b", branch, dir, from);
    await commitIn(dir, files);
    git(bare, "worktree", "remove", "--force", dir);
    return git(bare, "rev-parse", `refs/heads/${branch}`);
  };
  const commitIn = async (dir: string, files: Record<string, string | null>): Promise<void> => {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) await rm(join(dir, path));
      else {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), content);
      }
    }
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "work");
  };
  const screen = (name: string): Record<string, string> => ({ [`design/screens/${name}.html`]: "<p></p>\n" });
  const recent = (input: { repo?: string; recent?: number } = {}, using = ws, ctx?: WorkspaceCallContext): Promise<RecentReposResult> => using.recentRepos({ recent: 5000, ...input }, ctx);
  const find = (res: RecentReposResult, branch: string): BranchChange => {
    const found = res.recent.find((r) => r.branch === branch);
    if (!found) throw new Error(`no row for ${branch}`);
    return found;
  };
  const row = async (branch: string): Promise<BranchChange> => find(await recent(), branch);

  const EVERYTHING: Record<string, string | null> = {
    "design/screens/search.html": "<p></p>\n",
    "design/screens/catalog.html": "<p>new</p>\n",
    "design/screens/loans.html": null,
    "design/design-system/tokens.json": tokens("#111"),
    "design/design-system/components/card.html": "<div></div>\n",
    "old/artisign.json": null,
    "old/screens/gone.html": null,
    "docs/deep/proj/artisign.json": "{}\n",
    "docs/deep/proj/screens/nested.html": "<p></p>\n",
    "code.ts": "export {};\n",
  };

  it("names what a local branch and a branch only on origin change, as their opened worktree would", async () => {
    await branchWith("local", EVERYTHING);
    await pushToRemote(remote, "elsewhere", { "design/screens/search.html": "<p></p>\n", "design/design-system/tokens.json": "no json\n" }, "elsewhere");
    git(bare, "fetch", "-q", "origin");

    const res = await recent();
    const closed = { local: find(res, "local"), elsewhere: find(res, "elsewhere") };
    expect(closed.local).toMatchObject({ worktree: null, uncommitted: null, projects: [] });
    expect(closed.local.changed).toEqual({ screens: ["catalog", "gone", "loans"], screen_count: 5, components: 1, tokens: 1, other_files: 3 });
    expect(closed.elsewhere.changed).toEqual({ screens: ["search"], screen_count: 1, tokens: 1 });
    expect(res.warnings).toEqual([]);

    for (const branch of ["local", "elsewhere"] as const) {
      await ws.openBranch({ repo: "library-app", branch });
      expect((await row(branch)).changed).toEqual(closed[branch].changed);
    }
  });

  it("takes the local tip when it differs from origin's", async () => {
    await pushToRemote(remote, "shared", screen("theirs"), "theirs");
    git(bare, "fetch", "-q", "origin");
    await branchWith("shared", screen("mine"));
    expect((await row("shared")).changed).toEqual({ screens: ["mine"], screen_count: 1 });
  });

  it("counts a fixture project of a branch without a worktree as other files", async () => {
    await branchWith("fixtures", { "artisign.json": "{}\n", "src/__fixtures__/notes-app/artisign.json": "{}\n", "src/__fixtures__/notes-app/screens/note.html": "<p></p>\n" });
    expect((await row("fixtures")).changed).toEqual({ screens: [], screen_count: 0, other_files: 3 });
  });

  it("counts a branch of code only as other files", async () => {
    await branchWith("code", { "code.ts": "export {};\n" });
    expect((await row("code")).changed).toEqual({ screens: [], screen_count: 0, other_files: 1 });
  });

  it("works on an external repository", async () => {
    const checkout = join(fx.scripts, "checkout");
    git(fx.scripts, "clone", "-q", remote.url, checkout);
    git(checkout, "switch", "-q", "-c", "outside");
    await commitIn(checkout, screen("outside"));
    git(checkout, "switch", "-q", "main");
    const res = await recent({ repo: checkout }, ws, { listFolderRoots: async () => [join(checkout, "design")] });
    expect(find(res, "outside").changed).toEqual({ screens: ["outside"], screen_count: 1 });
  });

  it("answers null, not pending, for a gone branch, an unrelated one and one whose objects are missing", async () => {
    await branchWith("done", screen("done"));
    git(folder("main"), "push", "-q", "origin", "done");
    git(bare, "config", "branch.done.remote", "origin");
    git(bare, "config", "branch.done.merge", "refs/heads/done");
    git(remote.bare, "branch", "-q", "-D", "done");
    git(bare, "fetch", "-q", "--prune", "origin");
    const orphan = git(bare, "commit-tree", "-m", "other", git(bare, "mktree"));
    git(bare, "update-ref", "refs/heads/unrelated", orphan);
    const tip = await branchWith("holes", screen("holes"));
    const tree = git(bare, "rev-parse", `${tip}^{tree}`);
    await rm(join(bare, "objects", tree.slice(0, 2), tree.slice(2)));
    await writeFile(join(bare, "refs", "heads", "broken"), `${"1".repeat(40)}\n`);

    const res = await recent();
    for (const branch of ["done", "unrelated", "holes", "broken"]) {
      expect(find(res, branch).changed, branch).toBeNull();
      expect(find(res, branch), branch).not.toHaveProperty("changed_pending");
    }
    expect(find(res, "done").gone).toBe(true);
    expect(find(res, "main").changed).toEqual(EMPTY);
    expect(res.warnings).toEqual([]);
  });

  it("answers null without a known default branch", async () => {
    await branchWith("work", screen("work"));
    git(bare, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    const work = await row("work");
    expect(work.changed).toBeNull();
    expect(work).not.toHaveProperty("changed_pending");
  });

  it("creates no folder, ref, index or FETCH_HEAD, and get_branch_diff still needs a worktree", async () => {
    await branchWith("work", screen("work"));
    await recent({ repo: "library-app" });
    const state = async (): Promise<unknown> => [
      git(bare, "worktree", "list", "--porcelain"),
      git(bare, "for-each-ref"),
      await readdir(join(fx.root, "library-app")),
      await readFile(join(bare, "worktrees", "main", "index")),
      (await stat(join(bare, "FETCH_HEAD")).catch(() => null))?.mtimeMs,
    ];
    await branchWith("second", screen("second"));
    const before = await state();
    expect((await row("second")).changed).toEqual({ screens: ["second"], screen_count: 1 });
    expect(await state()).toEqual(before);
    expect(await refusal(ws.branchDiff({ repo: "library-app", branch: "second" }))).toMatchObject({ reason: "worktree_not_found" });
    expect(await refusal(ws.compareBranch({ repo: "library-app", branch: "second" }))).toMatchObject({ reason: "worktree_not_found" });
  });

  describe("a clone that does not hold every object", () => {
    /** An external checkout of the remote, cloned over the `file` transport so that the clone options apply. */
    const checkoutWith = (...options: string[]): { checkout: string; ctx: WorkspaceCallContext } => {
      const checkout = join(fx.scripts, "checkout");
      git(fx.scripts, "clone", "-q", ...options, pathToFileURL(remote.bare).href, checkout);
      return { checkout, ctx: { listFolderRoots: async () => [join(checkout, "design")] } };
    };
    /** `work` and `other` fork before `main` changes the tokens again, so their base values are on no tip. */
    const forkThenMoveOn = async (): Promise<void> => {
      git(remote.bare, "config", "uploadpack.allowFilter", "true");
      await pushToRemote(remote, "work", { "design/design-system/tokens.json": tokens("#111") }, "work");
      await pushToRemote(remote, "other", { "design/design-system/tokens.json": tokens("#222") }, "other");
      await pushToRemote(remote, "main", { "design/design-system/tokens.json": tokens("#333") }, "main moves on", "main");
    };
    const packs = async (checkout: string): Promise<string[]> => (await readdir(join(checkout, ".git", "objects", "pack"))).sort();

    it.each(["blob:none", "tree:0"])("listing never contacts the remote, also in a partial clone (%s)", async (filter) => {
      await forkThenMoveOn();
      const { checkout, ctx } = checkoutWith(`--filter=${filter}`);
      // The worktree has the files of its tip, not those of the merge-base.
      git(checkout, "worktree", "add", "-q", join(fx.scripts, "work"), "work");
      const before = await packs(checkout);

      const res = await recent({ repo: checkout }, ws, ctx);
      expect(await packs(checkout)).toEqual(before);
      const other = find(res, "other");
      expect(other.changed).toBeNull();
      expect(other).not.toHaveProperty("changed_pending");
      expect(find(res, "work").changed).toBeNull();
      expect(res.warnings.map((w) => w.kind)).toEqual(["worktree_unreadable"]);
    });

    it("asks again after 10 minutes about a history that was cut short", async () => {
      await forkThenMoveOn();
      const { checkout, ctx } = checkoutWith("--depth=1", "--no-single-branch");
      let time = Date.parse("2030-01-01T00:00:00Z");
      const clocked = await newWorkspace({ ...LOCAL_REMOTES, now: () => time });
      const other = async (): Promise<ChangeSummary | null> => find(await recent({ repo: checkout }, clocked, ctx), "other").changed;
      expect(await other()).toBeNull();
      git(checkout, "fetch", "-q", "--unshallow");
      time += 10 * MINUTE;
      expect(await other()).toEqual({ screens: [], screen_count: 0, tokens: 1 });
    });

    it.skipIf(WINDOWS)("turns transfers off for every git call of the listing, not for a fetch", async () => {
      const log = join(fx.scripts, "env.log");
      const gitBinary = await fakeGit(fx, "env", "*", `printf '%s|%s|%s\\n' "\${GIT_NO_LAZY_FETCH-unset}" "\${GIT_ALLOW_PROTOCOL-unset}" "$*" >> '${log}'`);
      const spied = await newWorkspace({ ...LOCAL_REMOTES, gitBinary });
      await branchWith("closed", screen("closed"));
      await recent({ repo: "library-app", recent: 100 }, spied);
      const lines = async (): Promise<string[]> => (await readFile(log, "utf-8")).split("\n").filter(Boolean);
      const listing = await lines();
      expect(listing.filter((line) => !line.startsWith("1||"))).toEqual([]);
      await writeFile(log, "");
      await spied.recentRepos({ repo: "library-app", recent: 1, fetch: true });
      expect((await lines()).find((line) => / fetch /.test(line))).not.toMatch(/^1\|\|/);
    });
  });

  describe.skipIf(WINDOWS)("git calls", () => {
    let flag: string;
    let time: number;
    beforeEach(() => {
      flag = join(fx.scripts, "broken");
      time = Date.parse("2030-01-01T00:00:00Z");
    });

    /** A workspace with a clock the test moves, whose git logs every call and runs `extra` on it. */
    async function counted(extra = "", timeoutMs?: number): Promise<{ spied: Workspace; calls: () => Promise<Record<string, number>> }> {
      const log = join(fx.scripts, "calls.log");
      const gitBinary = await fakeGit(fx, "count", "*", `printf '%s\\n' "$*" >> '${log}'; ${extra}`);
      const spied = await newWorkspace({ ...LOCAL_REMOTES, gitBinary, now: () => time, ...(timeoutMs ? { timeoutMs } : {}) });
      const calls = async (): Promise<Record<string, number>> => {
        const lines = (await readFile(log, "utf-8")).split("\n").filter(Boolean);
        await writeFile(log, "");
        const all: Record<string, number> = {};
        for (const line of lines) {
          const command = line.replace(/^(-c \S+ )+/, "").split(" ")[0]!;
          all[command] = (all[command] ?? 0) + 1;
        }
        return all;
      };
      return { spied, calls };
    }
    const named = (calls: Record<string, number>): number[] => ["merge-base", "diff", "ls-tree", "cat-file"].map((c) => calls[c] ?? 0);

    it("runs three calls per row, two more per changed tokens.json, none without own commits, and none again", async () => {
      await branchWith("screens", screen("a"));
      await branchWith("colors", { "design/design-system/tokens.json": tokens("#222") });
      git(bare, "branch", "--no-track", "idle", "main");
      const { spied, calls } = await counted();
      const res = await recent({}, spied);
      expect(find(res, "idle").changed).toEqual(EMPTY);
      expect(find(res, "colors").changed).toEqual({ screens: [], screen_count: 0, tokens: 1 });
      expect(named(await calls())).toEqual([2, 2, 2, 2]);
      expect((await recent({}, spied)).recent).toEqual(res.recent);
      expect(named(await calls())).toEqual([0, 0, 0, 0]);
    });

    /** 130 branches with a screen of their own, `b129` the newest, plus two that cost nothing: `idle` and `gone`. */
    const many = (): void => {
      const main = git(bare, "rev-parse", "refs/heads/main");
      const stream = Array.from({ length: 130 }, (_, i) => {
        const name = `b${String(i).padStart(3, "0")}`;
        const file = `design/screens/${name}.html`;
        return `commit refs/heads/${name}\nauthor T <t@example.com> ${1_600_000_000 + i} +0000\ncommitter T <t@example.com> ${1_600_000_000 + i} +0000\ndata 1\nw\nfrom ${main}\nM 644 inline ${file}\ndata 1\nx\n`;
      }).join("");
      execFileSync("git", ["fast-import", "--quiet"], { cwd: bare, input: stream });
      // Neither uses up the limit: no own commits, and gone from origin.
      git(bare, "branch", "--no-track", "idle", "main");
      git(bare, "branch", "--no-track", "gone", "b129");
      git(bare, "config", "branch.gone.remote", "origin");
      git(bare, "config", "branch.gone.merge", "refs/heads/gone");
    };
    const pending = (res: RecentReposResult): string[] => res.recent.filter((r) => r.changed_pending).map((r) => r.branch);

    it("leaves nothing pending with recent: 60, and cached rows do not use up the limit", async () => {
      many();
      const { spied, calls } = await counted();
      expect(pending(await recent({ recent: 60 }, spied))).toEqual([]);
      // Two of the 60 rows, `main` and `gone`, cost nothing.
      expect((await calls())["merge-base"]).toBe(58);
      expect(pending(await recent({}, spied))).toHaveLength(12);
      expect((await calls())["merge-base"]).toBe(60);
    });

    it("computes at most 60 rows a call, newest first, and finishes over later calls", async () => {
      many();
      const { spied, calls } = await counted();

      const first = await recent({}, spied);
      expect(pending(first)).toHaveLength(70);
      expect(pending(first).sort()[69]).toBe("b069");
      expect(first.recent.filter((r) => r.changed_pending).every((r) => r.changed === null)).toBe(true);
      expect(find(first, "idle").changed).toEqual(EMPTY);
      expect(find(first, "gone").changed).toBeNull();
      expect((await calls())["merge-base"]).toBe(60);

      expect(pending(await recent({}, spied))).toHaveLength(10);
      expect((await calls())["merge-base"]).toBe(60);
      const third = await recent({}, spied);
      expect(pending(third)).toEqual([]);
      expect(find(third, "b000").changed).toEqual({ screens: ["b000"], screen_count: 1 });
      expect((await calls())["merge-base"]).toBe(10);

      await recent({}, spied);
      expect(named(await calls())).toEqual([0, 0, 0, 0]);
    });

    it.each([
      ["a git error", "exit 128", undefined],
      ["a timeout", "exec sleep 30", 3000],
    ])("remembers %s for 10 minutes", async (_name, failure, timeoutMs) => {
      await branchWith("work", screen("work"));
      await writeFile(flag, "");
      const { spied, calls } = await counted(`case " $* " in *" merge-base "*) if [ -e '${flag}' ]; then ${failure}; fi ;; esac`, timeoutMs);
      const ask = async (): Promise<[BranchChange, number]> => {
        const res = await recent({}, spied);
        expect(res.warnings).toEqual([]);
        return [find(res, "work"), (await calls())["merge-base"] ?? 0];
      };
      const failed = async (runs: number): Promise<void> => {
        const [work, ran] = await ask();
        expect(work.changed).toBeNull();
        expect(work).not.toHaveProperty("changed_pending");
        expect(ran).toBe(runs);
      };
      await failed(1);
      time += 10 * MINUTE - 1000;
      await failed(0);
      time += 1000;
      await failed(1);
      time += 10 * MINUTE - 1000;
      await failed(0);
      await rm(flag);
      time += 1000;
      expect((await ask())[0].changed).toEqual({ screens: ["work"], screen_count: 1 });
      time += 24 * 60 * MINUTE;
      const [work, ran] = await ask();
      expect(work.changed).not.toBeNull();
      expect(ran).toBe(0);
    });

    it("computes a new commit at once after a failure", async () => {
      await branchWith("work", screen("work"));
      await writeFile(flag, "");
      const { spied } = await counted(`case " $* " in *" merge-base "*) if [ -e '${flag}' ]; then exit 128; fi ;; esac`);
      expect(find(await recent({}, spied), "work").changed).toBeNull();
      await rm(flag);
      const dir = join(fx.scripts, "again");
      git(bare, "worktree", "add", "-q", dir, "work");
      await commitIn(dir, screen("more"));
      git(bare, "worktree", "remove", "--force", dir);
      expect(find(await recent({}, spied), "work").changed).toMatchObject({ screen_count: 2 });
    });

    it.each(["diff", "ls-tree", "cat-file"])("leaves only that row unnamed when %s fails", async (command) => {
      await branchWith("colors", { "design/design-system/tokens.json": tokens("#333") });
      await branchWith("fine", screen("fine"));
      const sha = git(bare, "rev-parse", "refs/heads/colors");
      const match = command === "cat-file" ? `*" cat-file "*"tokens.json"*` : `*" ${command} "*"${sha}"*`;
      const { spied } = await counted(`case " $* " in ${match}) exit 128 ;; esac`);
      const res = await recent({}, spied);
      expect(find(res, "colors").changed).toBeNull();
      expect(find(res, "fine").changed).toEqual({ screens: ["fine"], screen_count: 1 });
      expect(res.warnings).toEqual([]);
    });
  });
});
