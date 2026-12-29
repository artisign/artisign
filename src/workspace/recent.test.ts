import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BranchChange, RecentReposResult, Workspace, WorkspaceCallContext } from "./index.js";
import { createRemote, fakeGit, git, newWorkspace, pushToRemote, refusal, setupWorkspaceFixture, WINDOWS, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 60_000 });

const JAN = "2020-01-10T10:00:00.000Z";
const FEB = "2020-02-10T10:00:00.000Z";
const MAR = "2020-03-10T10:00:00.000Z";
const APR = "2020-04-10T10:00:00.000Z";
const MISSING = "1".repeat(40);

describe("list_repos {recent} (ADR-017 §1, §4, §5)", () => {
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
  const addWorktree = (branch: string, from = "main"): string => {
    git(bare, "worktree", "add", "-q", "--no-track", "-b", branch, folder(branch), from);
    return folder(branch);
  };
  const put = async (dir: string, file: string, content = `${file}\n`, at?: string): Promise<void> => {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(join(dir, file), content);
    if (at) await utimes(join(dir, file), new Date(at), new Date(at));
  };
  const commit = async (dir: string, file: string, date: string, content?: string): Promise<void> => {
    await put(dir, file, content);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", `--date=${date}`, "-m", file);
  };
  const touchFolder = (dir: string, at: string): Promise<void> => utimes(dir, new Date(at), new Date(at));
  const recent = (input: { repo?: string; fetch?: boolean; recent?: number } = {}, ctx?: WorkspaceCallContext, using = ws): Promise<RecentReposResult> =>
    using.recentRepos({ recent: 100, ...input }, ctx);
  const row = async (branch: string, repo = "library-app"): Promise<BranchChange> => {
    const found = (await recent()).recent.find((r) => r.repo === repo && r.branch === branch);
    if (!found) throw new Error(`no row for ${branch}`);
    return found;
  };
  const changedAt = async (branch: string): Promise<string | null> => (await row(branch)).changed_at;

  describe("changed_at", () => {
    it("is the newest time of the uncommitted files: edited, untracked, deleted, renamed", async () => {
      const dir = addWorktree("work");
      expect(await changedAt("work")).toBeNull();
      await commit(dir, "docs/a.txt", JAN);
      await commit(dir, "docs/b.txt", JAN);
      await commit(dir, "old/c.txt", JAN);
      expect(await changedAt("work")).toBe(JAN);

      await put(dir, "docs/a.txt", "edited", FEB);
      expect(await changedAt("work")).toBe(FEB);
      await put(dir, "new.txt", "written with plain file writes", MAR);
      expect(await changedAt("work")).toBe(MAR);
      await rm(join(dir, "docs/b.txt"));
      await touchFolder(join(dir, "docs"), APR);
      expect(await changedAt("work")).toBe(APR);

      git(dir, "checkout", "-q", "--", ".");
      await rm(join(dir, "new.txt"));
      await mkdir(join(dir, "moved"));
      git(dir, "mv", "old/c.txt", "moved/c.txt");
      await utimes(join(dir, "moved/c.txt"), new Date(FEB), new Date(FEB));
      await touchFolder(join(dir, "old"), JAN);
      expect(await changedAt("work")).toBe(FEB);
      // Without the old folder the nearest one left is the worktree.
      await rm(join(dir, "old"), { recursive: true });
      await touchFolder(dir, MAR);
      expect(await changedAt("work")).toBe(MAR);
    });

    it("takes a deleted folder's time from the nearest folder that is left", async () => {
      const dir = addWorktree("work");
      await commit(dir, "docs/deep/a.txt", JAN);
      await rm(join(dir, "docs"), { recursive: true });
      await touchFolder(dir, APR);
      expect(await changedAt("work")).toBe(APR);
    });

    it("does not move with a fetch, a new worktree, a switch, a push, a rebase or a merge of the default branch", async () => {
      await pushToRemote(remote, "other-machine", { "o.txt": "1" }, "work elsewhere");
      git(bare, "fetch", "-q", "origin");
      const dir = addWorktree("work");
      await commit(dir, "a.txt", JAN);
      const still = async (): Promise<void> => expect(await changedAt("work")).toBe(JAN);
      await still();

      git(dir, "push", "-q", "-u", "origin", "work");
      await still();
      await pushToRemote(remote, "main", { "m.txt": "1" }, "main moves on", "main");
      await recent({ repo: "library-app", fetch: true });
      await still();
      git(dir, "switch", "-q", "-c", "elsewhere");
      git(dir, "switch", "-q", "work");
      await still();
      git(dir, "rebase", "-q", "origin/main");
      await still();
      await pushToRemote(remote, "main", { "n.txt": "1" }, "main moves on again", "main");
      git(bare, "fetch", "-q", "origin");
      git(dir, "merge", "-q", "--no-ff", "-m", "merge main", "origin/main");
      await still();
      git(bare, "worktree", "remove", "--force", dir);
      git(bare, "worktree", "add", "-q", dir, "work");
      await still();
    });

    it("counts a commit fetched today with its author date, and cuts a future date to now", async () => {
      git(remote.seed, "checkout", "-q", "-b", "late", "main");
      await writeFile(join(remote.seed, "l.txt"), "1");
      git(remote.seed, "add", "-A");
      git(remote.seed, "commit", "-q", `--date=${FEB}`, "-m", "late");
      git(remote.seed, "push", "-q", "origin", "late");
      git(remote.seed, "checkout", "-q", "main");
      await recent({ repo: "library-app", fetch: true });
      expect(await row("late")).toMatchObject({ changed_at: FEB, local: false, remote: true, worktree: null, uncommitted: null, ahead: null, behind: null, projects: [], changed: { screens: [], screen_count: 0, other_files: 1 } });

      const dir = addWorktree("future");
      await commit(dir, "f.txt", "2090-01-01T00:00:00Z");
      const before = Date.now();
      const at = Date.parse((await changedAt("future"))!);
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(Date.now());
    });

    it("is the tip's date for the default branch, with and without a local branch", async () => {
      await commit(folder("main"), "local.txt", JAN);
      expect(await row("main")).toMatchObject({ default: true, changed_at: JAN, ahead: 1 });
      git(bare, "worktree", "remove", "--force", folder("main"));
      git(bare, "branch", "-q", "-D", "main");
      const tip = git(bare, "log", "-1", "--format=%at", "refs/remotes/origin/main");
      expect(await row("main")).toMatchObject({ local: false, changed_at: new Date(Number(tip) * 1000).toISOString() });
    });

    it("is the tip's date when the default branch is unknown or there is no origin", async () => {
      const dir = addWorktree("work");
      await commit(dir, "a.txt", JAN);
      git(bare, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
      expect(await changedAt("work")).toBe(JAN);
      git(bare, "remote", "remove", "origin");
      expect(await row("work")).toMatchObject({ changed_at: JAN, remote: false });
    });

    it("is the folder's last write for a project folder without git, listed only without repo", async () => {
      const plain = join(fx.scripts, "notes");
      await put(plain, "artisign.json", "{}\n", JAN);
      await put(plain, "screens/home.html", "<main></main>", MAR);
      await touchFolder(join(plain, "screens"), JAN);
      const ctx: WorkspaceCallContext = { listFolderRoots: async () => [plain] };
      const all = await recent({}, ctx);
      expect(all.folders).toEqual([{ project: plain, changed_at: MAR }]);
      expect(await recent({ repo: "library-app" }, ctx)).not.toHaveProperty("folders");
    });
  });

  describe("the rows", () => {
    it("orders branches across repositories, newest first, those without a time last, and cuts to N", async () => {
      const second = await createRemote(fx, "cafe-finder");
      await ws.cloneRepo({ url: second.url });
      const cafe = join(fx.root, "cafe-finder", ".bare");
      await commit(addWorktree("loans"), "a.txt", FEB);
      await commit(addWorktree("returns"), "b.txt", APR);
      git(cafe, "worktree", "add", "-q", "--no-track", "-b", "menu", join(fx.root, "cafe-finder", "menu"), "main");
      await commit(join(fx.root, "cafe-finder", "menu"), "c.txt", MAR);
      git(bare, "branch", "zz-empty", "main");
      git(bare, "branch", "aa-empty", "main");
      // The default branches carry the date of their tip; make it the oldest.
      for (const r of ["library-app", "cafe-finder"]) git(join(fx.root, r, "main"), "commit", "-q", "--amend", `--date=${JAN}`, "--no-edit");

      const res = await recent();
      expect(res.recent.map((r) => [r.repo, r.branch, r.changed_at])).toEqual([
        ["library-app", "returns", APR],
        ["cafe-finder", "menu", MAR],
        ["library-app", "loans", FEB],
        ["cafe-finder", "main", JAN],
        ["library-app", "main", JAN],
        ["library-app", "aa-empty", null],
        ["library-app", "zz-empty", null],
      ]);
      expect(res.repos).toEqual([
        expect.objectContaining({ repo: "cafe-finder", kind: "workspace", changed_at: MAR, branch_count: 2, default_branch: "main", url: second.url }),
        expect.objectContaining({ repo: "library-app", changed_at: APR, branch_count: 5 }),
      ]);
      expect(res.repos[0]).not.toHaveProperty("worktrees");
      expect(res.repos[0]).not.toHaveProperty("branches");
      expect(res).toMatchObject({ workspace_root: fx.root, folders: [], agents: [], warnings: [] });

      expect((await recent({ recent: 2 })).recent.map((r) => r.branch)).toEqual(["returns", "menu"]);
      const one = await recent({ repo: "library-app", recent: 4 });
      expect(one.recent.map((r) => r.branch)).toEqual(["returns", "loans", "main", "aa-empty"]);
      expect(one.repos).toHaveLength(1);
      expect(one.repos[0]!.branch_count).toBe(5);
    });

    it("summarises what a worktree changes, uncommitted screens first, and puts changed projects first", async () => {
      const main = folder("main");
      await put(main, "alpha/artisign.json", "{}\n");
      await put(main, "design/artisign.json", "{}\n");
      await put(main, "design/design-system/tokens.json", `{"color":{"ink":"#000","paper":"#fff"}}\n`);
      git(main, "add", "-A");
      git(main, "commit", "-q", "-m", "projects");
      git(main, "push", "-q", "origin", "main");

      const dir = addWorktree("work", "origin/main");
      for (const screen of ["apple", "berry", "cherry", "damson"]) await commit(dir, `design/screens/${screen}.html`, JAN);
      await commit(dir, "design/design-system/components/card.html", JAN);
      await commit(dir, "README.md", JAN, "changed\n");
      await put(dir, "design/screens/mango.html", "<main></main>", FEB);
      await put(dir, "design/screens/lemon.html", "<main></main>", MAR);
      await put(dir, "design/design-system/tokens.json", `{"color":{"ink":"#111","paper":"#fff"}}\n`, FEB);

      expect(await row("work")).toMatchObject({
        uncommitted: 3,
        ahead: 6,
        behind: null,
        worktree: dir,
        projects: [
          { dir: "design", project: join(dir, "design"), open: false },
          { dir: "alpha", project: join(dir, "alpha"), open: false },
        ],
        changed: { screens: ["lemon", "mango", "apple"], screen_count: 6, components: 1, tokens: 1, other_files: 1 },
      });
      expect((await row("work")).changed).toEqual({ screens: ["lemon", "mango", "apple"], screen_count: 6, components: 1, tokens: 1, other_files: 1 });
      expect((await row("main")).changed).toEqual({ screens: [], screen_count: 0 });
    });

    it("marks a branch whose remote branch was deleted as gone", async () => {
      const dir = addWorktree("done");
      await commit(dir, "a.txt", JAN);
      git(dir, "push", "-q", "-u", "origin", "done");
      expect(await row("done")).not.toHaveProperty("gone");
      git(remote.bare, "branch", "-q", "-D", "done");
      git(bare, "fetch", "-q", "--prune", "origin");
      expect(await row("done")).toMatchObject({ gone: true, remote: false, ahead: 1 });
    });

    it("does not list a worktree still being created", async () => {
      addWorktree("half");
      git(bare, "worktree", "lock", "--reason", "initializing", folder("half"));
      expect((await row("half")).worktree).toBeNull();
    });
  });

  describe("broken parts", () => {
    it("keeps a damaged branch without a worktree with unknown counts and time; the others are unchanged", async () => {
      await commit(addWorktree("work"), "a.txt", JAN);
      git(bare, "branch", "idle", "work");
      const before = (await recent()).recent;
      await writeFile(join(bare, "refs", "heads", "broken"), `${MISSING}\n`);

      const res = await recent();
      expect(res.warnings).toEqual([]);
      expect(res.recent.filter((r) => r.branch !== "broken")).toEqual(before);
      expect(res.recent.find((r) => r.branch === "broken")).toEqual({
        repo: "library-app", branch: "broken", changed_at: null, local: true, remote: false, worktree: null,
        uncommitted: null, ahead: null, behind: null, projects: [], changed: null,
      });
    });

    it("keeps the row of a worktree whose commit is missing, with a warning", async () => {
      await commit(addWorktree("work"), "a.txt", JAN);
      await commit(addWorktree("lost"), "b.txt", FEB);
      const before = await row("work");
      await writeFile(join(bare, "refs", "heads", "lost"), `${MISSING}\n`);

      const res = await recent();
      expect(res.recent.find((r) => r.branch === "lost")).toMatchObject({ worktree: folder("lost"), uncommitted: null, changed: null, ahead: null });
      expect(res.recent.find((r) => r.branch === "work")).toEqual(before);
      expect(res.warnings).toEqual([expect.objectContaining({ kind: "worktree_unreadable", repo: "library-app" })]);
    });

    it("keeps the row of a worktree git cannot read, with a warning", async () => {
      await commit(addWorktree("work"), "a.txt", JAN);
      await writeFile(join(bare, "worktrees", "work", "index"), "not an index");
      const res = await recent();
      expect(res.recent.find((r) => r.branch === "work")).toMatchObject({ changed_at: JAN, uncommitted: null, changed: null, ahead: 1 });
      expect(res.warnings).toEqual([expect.objectContaining({ kind: "worktree_unreadable" })]);
    });

    it.each([
      ["an empty origin ref file", "work", ""],
      ["a garbage origin ref file", "work", "nonsense\n"],
      ["an empty origin/HEAD", "HEAD", ""],
      ["a garbage origin/HEAD", "HEAD", "nonsense\n"],
      // The name a file manager gives a duplicate.
      ["a ref file with an invalid name", "main 2", `${MISSING}\n`],
    ])("leaves out a repository with %s, which git does not fail on by itself; the other forms behave as before", async (_name, file, content) => {
      const second = await createRemote(fx, "cafe-finder", { "design/artisign.json": "{}\n" });
      await ws.cloneRepo({ url: second.url });
      const checkout = join(fx.scripts, "checkout");
      git(fx.scripts, "clone", "-q", second.url, checkout);
      const ctx: WorkspaceCallContext = { listFolderRoots: async () => [join(checkout, "design")] };
      const dir = addWorktree("work");
      await commit(dir, "a.txt", JAN);
      git(dir, "push", "-q", "-u", "origin", "work");
      await commit(dir, "b.txt", FEB);

      await writeFile(join(bare, "refs", "remotes", "origin", file), content);
      await mkdir(join(checkout, ".git", "refs", "remotes", "origin"), { recursive: true });
      await writeFile(join(checkout, ".git", "refs", "remotes", "origin", file), content);
      const res = await recent({}, ctx);
      expect(res.repos.map((r) => r.repo)).toEqual(["cafe-finder"]);
      expect(res.warnings.map((w) => [w.kind, w.repo]).sort()).toEqual([["external_unreadable", checkout], ["repo_unreadable", "library-app"]]);
      expect(res.warnings.every((w) => w.message.includes(`origin/${file}`))).toBe(true);

      // Counting fails: the listing leaves the repository out, its detail form fails.
      const listed = await ws.listRepos({}, ctx);
      expect(listed.repos.map((r) => r.repo)).toEqual(["cafe-finder"]);
      expect(listed.warnings.map((w) => w.kind).sort()).toEqual(["external_unreadable", "repo_unreadable"]);
      expect(await refusal(ws.listRepos({ repo: "library-app" }, ctx))).toMatchObject({ code: "git_error" });
    });

    it.each([
      ["no origin", (): void => void git(bare, "remote", "remove", "origin")],
      ["no origin refs", (): void => {
        git(bare, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
        git(bare, "update-ref", "-d", "refs/remotes/origin/main");
      }],
      ["no origin/HEAD", (): void => void git(bare, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD")],
      ["an origin/HEAD naming a missing branch", (): void => void git(bare, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/removed")],
    ])("lists a healthy repository with %s without a warning", async (_name, arrange) => {
      await commit(addWorktree("work"), "a.txt", JAN);
      arrange();
      const res = await recent();
      expect(res.warnings).toEqual([]);
      expect(res.recent.find((r) => r.branch === "work")).toMatchObject({ changed_at: JAN, ahead: expect.any(Number) });
    });

    it("says nothing about the changes of a worktree whose merge-base git cannot compute", async () => {
      const dir = addWorktree("work");
      await commit(dir, "a.txt", JAN);
      await commit(dir, "b.txt", FEB);
      const older = git(dir, "rev-parse", "HEAD^");
      await rm(join(bare, "objects", older.slice(0, 2), older.slice(2)));
      const res = await recent();
      expect(res.recent.find((r) => r.branch === "work")).toMatchObject({ worktree: dir, uncommitted: null, changed: null });
      expect(res.warnings).toEqual([expect.objectContaining({ kind: "worktree_unreadable", repo: "library-app" })]);
    });

    it("counts through a commit without an author date, in every form", async () => {
      const dir = addWorktree("work");
      await commit(dir, "a.txt", JAN);
      await commit(dir, "b.txt", FEB);
      const raw = `tree ${git(dir, "rev-parse", "HEAD^{tree}")}\nparent ${git(dir, "rev-parse", "HEAD")}\nauthor T <t@example.com>\ncommitter T <t@example.com> 1600000000 +0000\n\nno date\n`;
      const sha = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin", "--literally"], { cwd: dir, input: raw, encoding: "utf-8" }).trim();
      git(dir, "update-ref", "refs/heads/work", sha);
      expect(git(bare, "rev-list", "--count", "refs/heads/work", "--not", "--remotes=origin")).toBe("3");

      const ahead = async (): Promise<void> => {
        expect((await ws.listRepos({})).repos[0]!.worktrees.find((w) => w.branch === "work")).toMatchObject({ ahead: 3 });
        expect((await ws.listRepos({ repo: "library-app" })).repos[0]!.branches!.find((b) => b.branch === "work")).toMatchObject({ ahead: 3 });
        expect(await row("work")).toMatchObject({ ahead: 3, changed_at: FEB });
        expect((await recent()).warnings).toEqual([]);
      };
      await ahead();
      // With a damaged branch the dates are read branch by branch.
      await writeFile(join(bare, "refs", "heads", "broken"), `${MISSING}\n`);
      await ahead();
      // Without a known default branch only the tip's date counts, and this tip has none.
      git(bare, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
      expect(await row("work")).toMatchObject({ changed_at: null, uncommitted: 0 });
    });

    it("warns about an unreadable worktree also when its row is cut, once for each", async () => {
      for (const branch of ["work", "other"]) await commit(addWorktree(branch), `${branch}.txt`, JAN);
      await commit(addWorktree("newest"), "n.txt", APR);
      git(folder("main"), "commit", "-q", "--amend", `--date=${JAN}`, "--no-edit");
      for (const branch of ["work", "other"]) await writeFile(join(bare, "worktrees", branch, "index"), "not an index");
      for (const recentCount of [1, 100]) {
        const res = await recent({ recent: recentCount });
        expect(res.recent[0]!.branch).toBe("newest");
        expect(res.warnings.map((w) => w.kind)).toEqual(["worktree_unreadable", "worktree_unreadable"]);
        expect(res.warnings.map((w) => /branch "(\w+)"/.exec(w.message)?.[1]).sort()).toEqual(["other", "work"]);
      }
    });

    it("leaves out a repository with a damaged origin ref, workspace or external, and lists the others", async () => {
      const second = await createRemote(fx, "cafe-finder", { "design/artisign.json": "{}\n" });
      await ws.cloneRepo({ url: second.url });
      const checkout = join(fx.scripts, "checkout");
      git(fx.scripts, "clone", "-q", second.url, checkout);
      const ctx: WorkspaceCallContext = { listFolderRoots: async () => [join(checkout, "design")] };
      expect((await recent({}, ctx)).repos.map((r) => r.repo)).toEqual(["cafe-finder", "library-app", checkout]);

      await writeFile(join(bare, "refs", "remotes", "origin", "broken"), `${MISSING}\n`);
      await writeFile(join(checkout, ".git", "refs", "remotes", "origin", "broken"), `${MISSING}\n`);
      const res = await recent({}, ctx);
      expect(res.repos.map((r) => r.repo)).toEqual(["cafe-finder"]);
      expect(res.recent.map((r) => r.repo)).toEqual(["cafe-finder"]);
      expect(res.warnings.map((w) => [w.kind, w.repo]).sort()).toEqual([["external_unreadable", checkout], ["repo_unreadable", "library-app"]]);
    });
  });

  describe.skipIf(WINDOWS)("git calls", () => {
    /** A workspace whose git logs every call, and the `git <command>` of each logged one. */
    async function counted(extra = "", seam: { timeoutMs?: number } = {}): Promise<{ spied: Workspace; calls: () => Promise<string[]> }> {
      const log = join(fx.scripts, "calls.log");
      const gitBinary = await fakeGit(fx, "count", "*", `printf '%s\\n' "$*" >> '${log}'; ${extra}`);
      const spied = await newWorkspace({ allowLocalRemotes: true, gitBinary, ...seam });
      const calls = async (): Promise<string[]> => {
        const lines = (await readFile(log, "utf-8")).split("\n").filter(Boolean);
        await writeFile(log, "");
        return lines.map((line) => line.replace(/^(-c \S+ )+/, "").split(" ")[0]!);
      };
      return { spied, calls };
    }
    const tally = (list: string[]): Record<string, number> => list.reduce<Record<string, number>>((all, c) => ({ ...all, [c]: (all[c] ?? 0) + 1 }), {});

    it("stays within the calls per repository, worktree and row, and runs no merge-base twice", async () => {
      const main = folder("main");
      await commit(main, "design/artisign.json", JAN, "{}\n");
      await commit(main, "design/design-system/tokens.json", JAN, `{"color":{"ink":"#000"}}\n`);
      git(main, "push", "-q", "origin", "main");
      for (let i = 1; i < 20; i++) addWorktree(`wt-${i}`, "origin/main");
      for (let i = 0; i < 20; i++) git(bare, "branch", "--no-track", `idle-${i}`, "main");
      for (const branch of ["wt-1", "wt-2", "wt-3"]) {
        await commit(folder(branch), "design/design-system/tokens.json", FEB, `{"color":{"ink":"#111"}}\n`);
        git(folder(branch), "push", "-q", "-u", "origin", branch);
        await commit(folder(branch), `${branch}.txt`, FEB);
      }
      await put(folder("wt-4"), "new.txt");
      const { spied, calls } = await counted();
      const listProjects = vi.fn(async () => []);

      const res = await recent({ recent: 100 }, { listProjects }, spied);
      expect(res.recent).toHaveLength(40);
      expect(listProjects).toHaveBeenCalledTimes(1);
      const first = await calls();
      expect(tally(first)).toEqual({ worktree: 1, "for-each-ref": 1, config: 1, log: 1, status: 20, "rev-list": 3, "ls-files": 20, "merge-base": 3, diff: 4, "cat-file": 3 });
      expect(first.length).toBeLessThanOrEqual(8 + 20 + 4 * 20 + 3);

      await recent({ recent: 100 }, {}, spied);
      const second = tally(await calls());
      expect(second["merge-base"]).toBeUndefined();
      // Only the worktree with uncommitted work runs its diff again.
      expect(second.diff).toBe(1);

      // Rows that are not returned cost nothing beyond the worktree's status.
      await recent({ recent: 1 }, {}, spied);
      expect((await calls()).length).toBeLessThanOrEqual(8 + 20 + 4);
    });

    it("answers with every other row when a single git call of one branch times out", async () => {
      const main = folder("main");
      await commit(main, "design/artisign.json", JAN, "{}\n");
      await commit(main, "design/design-system/tokens.json", JAN, `{"color":{"ink":"#000"}}\n`);
      git(main, "push", "-q", "origin", "main");
      const dir = addWorktree("work", "origin/main");
      await commit(dir, "design/design-system/tokens.json", FEB, `{"color":{"ink":"#111"}}\n`);
      git(dir, "push", "-q", "-u", "origin", "work");
      await commit(dir, "a.txt", FEB);
      git(bare, "branch", "--no-track", "idle", "work");
      // A damaged branch makes git read the dates and the commits branch by branch.
      await writeFile(join(bare, "refs", "heads", "broken"), `${MISSING}\n`);
      const tip = git(bare, "rev-parse", "refs/heads/work");
      const inWork = `case "$(pwd)" in */work) exec sleep 30 ;; esac`;
      const hanging: [string, string][] = [
        ["the tip's date", `case " $* " in *" log -1 "*" ${tip} "*) exec sleep 30 ;; esac`],
        ["the branch's commits", `case " $* " in *" --no-merges "*" ${tip} "*) exec sleep 30 ;; esac`],
        ["the counts", `case " $* " in *" rev-list "*"refs/heads/work"*) exec sleep 30 ;; esac`],
        ["status", `case " $* " in *" status "*) ${inWork} ;; esac`],
        ["ls-files", `case " $* " in *" ls-files "*) ${inWork} ;; esac`],
        ["merge-base", `case " $* " in *" merge-base "*) ${inWork} ;; esac`],
        ["diff", `case " $* " in *" diff "*) ${inWork} ;; esac`],
        ["cat-file", `case " $* " in *" cat-file "*) ${inWork} ;; esac`],
      ];
      // The cache would answer what the earlier cases computed, so each case moves the default branch first.
      let n = 0;
      for (const [name, script] of hanging) {
        await commit(main, `case-${n++}.txt`, JAN);
        git(main, "push", "-q", "origin", "main");
        const { spied } = await counted(script, { timeoutMs: 2000 });
        for (const input of [{}, { repo: "library-app" }]) {
          const res = await recent(input, {}, spied);
          expect(res.recent.map((r) => r.branch).sort(), name).toEqual(["idle", "main", "work"].concat("broken").sort());
          expect(res.recent.find((r) => r.branch === "main")!.changed, name).not.toBeNull();
          expect(res.warnings.length, name).toBeGreaterThan(0);
        }
      }
    });

    it("leaves a repository out when the log times out, without reading branch by branch", async () => {
      git(bare, "branch", "idle", "main");
      const { spied, calls } = await counted(`case " $* " in *" log "*) exec sleep 30 ;; esac`, { timeoutMs: 2000 });
      const res = await recent({}, {}, spied);
      expect(res.repos).toEqual([]);
      expect(res.warnings).toEqual([expect.objectContaining({ kind: "repo_unreadable", repo: "library-app" })]);
      const seen = tally(await calls());
      expect(seen.log).toBe(1);
      expect(seen["rev-list"]).toBeUndefined();
    });

    it("does not wait for a fetch of the same repository", async () => {
      const release = join(fx.scripts, "release");
      const gitBinary = await fakeGit(fx, "held-fetch", '*" fetch "*', `while [ ! -e '${release}' ]; do sleep 0.05; done`);
      const spied = await newWorkspace({ allowLocalRemotes: true, gitBinary });
      const fetching = spied.listRepos({ repo: "library-app", fetch: true });
      const res = await recent({ repo: "library-app" }, {}, spied);
      expect(res.recent.map((r) => r.branch)).toEqual(["main"]);
      await writeFile(release, "");
      await fetching;
    });
  });

  it("keeps a renamed worktree folder out of the listing without failing", async () => {
    await commit(addWorktree("work"), "a.txt", JAN);
    await rename(folder("work"), folder("moved"));
    expect(await row("work")).toMatchObject({ worktree: null, changed_at: JAN });
  });
});
