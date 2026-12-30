import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { access, chmod, mkdir, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Workspace, WorkspaceCallContext } from "./index.js";
import { createRemote, fakeGit, git, newWorkspace, pushToRemote, refusal, setupWorkspaceFixture, WINDOWS, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

type LogLine = { repo: string; branch: string; result: string; reason?: string };

describe("use case external repositories (ADR-016 §2, §3)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let outside: string;
  let roots: string[];
  const ctx = (): WorkspaceCallContext => ({ source: "agent", listFolderRoots: async () => roots });

  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app", { "design/artisign.json": "{}\n", "other/artisign.json": "{}\n", "README.md": "x\n" });
    outside = join(fx.remotes, "..", "elsewhere");
    await mkdir(outside, { recursive: true });
    outside = await realpath(outside);
    roots = [];
  });
  afterEach(() => fx.cleanup());

  const clone = (name: string, url = remote.url): string => {
    const dir = join(outside, name);
    git(outside, "clone", "-q", url, dir);
    return dir;
  };
  const pushLog = async (): Promise<LogLine[]> =>
    (await readFile(join(fx.home, "push-log.jsonl"), "utf-8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l) as LogLine);

  describe("detection in list_repos", () => {
    it("lists two projects of one checkout as one external entry with kind, name and id", async () => {
      const dir = clone("library-app");
      roots = [join(dir, "design"), join(dir, "other")];
      const { repos } = await ws.listRepos({}, ctx());
      expect(repos).toHaveLength(1);
      expect(repos[0]).toMatchObject({ repo: dir, kind: "external", name: "library-app", default_branch: "main" });
      expect(repos[0]!.worktrees.map((w) => w.branch)).toEqual(["main"]);
    });

    it("lists workspace repositories first (kind workspace, no name), then externals", async () => {
      await ws.cloneRepo({ url: remote.url });
      const dir = clone("alpha");
      roots = [join(dir, "design")];
      const { repos } = await ws.listRepos({}, ctx());
      expect(repos.map((r) => [r.kind, r.repo])).toEqual([["workspace", "library-app"], ["external", dir]]);
      expect(repos[0]).not.toHaveProperty("name");
    });

    it("lists two checkouts with the same basename as two entries with the same name and different ids", async () => {
      const a = join(outside, "one", "website");
      const b = join(outside, "two", "website");
      await mkdir(join(outside, "one"));
      await mkdir(join(outside, "two"));
      git(outside, "clone", "-q", remote.url, a);
      git(outside, "clone", "-q", remote.url, b);
      roots = [join(b, "design"), join(a, "design")];
      const { repos } = await ws.listRepos({}, ctx());
      expect(repos.map((r) => [r.name, r.repo])).toEqual([["website", a], ["website", b]]);
    });

    it("names a bare repository after its folder without .git", async () => {
      const bare = join(outside, "shared.git");
      git(outside, "clone", "-q", "--bare", remote.url, bare);
      const linked = join(outside, "bare-tree");
      git(bare, "worktree", "add", "-q", linked, "main");
      roots = [join(linked, "design")];
      const { repos } = await ws.listRepos({}, ctx());
      expect(repos[0]).toMatchObject({ repo: bare, name: "shared", kind: "external" });
      expect(repos[0]!.worktrees.map((w) => w.path)).toEqual([linked]);
    });

    it("omits a root that vanished, a folder outside git and every root when the context knows no folders", async () => {
      const dir = clone("gone");
      await mkdir(join(outside, "plain"));
      roots = [join(outside, "missing"), join(outside, "plain"), join(dir, "design")];
      await ws.listRepos({}, ctx()).then((r) => expect(r.repos).toHaveLength(1));
      roots = [join(outside, "missing"), join(outside, "plain")];
      expect((await ws.listRepos({}, ctx())).repos).toEqual([]);
      expect((await ws.listRepos({})).repos).toEqual([]);
    });

    it("leaves folders inside the workspace root to the workspace entries", async () => {
      await ws.cloneRepo({ url: remote.url });
      const { path } = await ws.openBranch({ repo: "library-app", branch: "feature/a", create: true });
      roots = [join(path, "design")];
      expect((await ws.listRepos({}, ctx())).repos.map((r) => r.kind)).toEqual(["workspace"]);
    });

    it("gives the detail form branches, worktree projects and url for an external id", async () => {
      const dir = clone("detail");
      roots = [join(dir, "design")];
      const { repos } = await ws.listRepos({ repo: dir }, ctx());
      expect(repos[0]).toMatchObject({ repo: dir, kind: "external", url: remote.url, last_fetched_at: null });
      expect(repos[0]!.branches).toEqual([{ branch: "main", local: true, remote: true, ahead: 0, behind: 0, worktree: dir }]);
      expect(repos[0]!.worktrees[0]!.projects!.map((p) => p.dir)).toEqual(["design", "other"]);
    });

    it("fails with workspace_root_invalid when the root is unusable, externals included", async () => {
      const dir = clone("any");
      roots = [join(dir, "design")];
      process.env.ARTISIGN_WORKSPACE = "relative/root";
      const broken = await newWorkspace();
      expect((await refusal(broken.listRepos({}, ctx()))).reason).toBe("workspace_root_invalid");
    });
  });

  describe("the repo input", () => {
    it("accepts the absolute id of a detected repository and refuses an undetected one with repo_not_found", async () => {
      const dir = clone("known");
      const stranger = clone("stranger");
      roots = [join(dir, "design")];
      await expect(ws.listRepos({ repo: dir }, ctx())).resolves.toBeDefined();
      expect(await refusal(ws.listRepos({ repo: stranger }, ctx()))).toMatchObject({ code: "not_found", reason: "repo_not_found" });
      expect(await refusal(ws.listRepos({ repo: dir }))).toMatchObject({ reason: "repo_not_found" });
      expect(await refusal(ws.commitBranch({ repo: stranger, branch: "main", message: "m" }, ctx()))).toMatchObject({ reason: "repo_not_found" });
    });

    it("accepts the id spelled with a trailing slash", async () => {
      const dir = clone("spelled");
      roots = [join(dir, "design")];
      await expect(ws.listRepos({ repo: `${dir}/` }, ctx())).resolves.toBeDefined();
    });

    it("still resolves a relative name only inside the workspace root", async () => {
      const dir = clone("relative");
      roots = [join(dir, "design")];
      expect(await refusal(ws.listRepos({ repo: "relative" }, ctx()))).toMatchObject({ reason: "repo_not_found" });
      expect(await refusal(ws.listRepos({ repo: "../elsewhere/relative" }, ctx()))).toMatchObject({ reason: "invalid_name" });
    });
  });

  describe("open_branch (ADR-018 §1, §2)", () => {
    const external = (name: string, url?: string): string => {
      const dir = clone(name, url);
      roots = [...roots, join(dir, "design")];
      return dir;
    };
    const open = (dir: string, branch: string, extra: { create?: boolean; base?: string } = {}, on: Workspace = ws) =>
      on.openBranch({ repo: dir, branch, ...extra }, ctx());
    const refsOf = (dir: string): string[] => git(dir, "for-each-ref", "--format=%(refname) %(objectname)").split("\n");
    const folderOf = (path: string): string => basename(dirname(path));
    const worktreesOf = (dir: string): string => git(dir, "worktree", "list", "--porcelain");
    const spy = async (name: string, match: string): Promise<{ on: Workspace; called: () => Promise<boolean> }> => {
      const marker = join(fx.scripts, `${name}.called`);
      const gitBinary = await fakeGit(fx, name, match, `echo x >> ${marker}`);
      return { on: await newWorkspace({ allowLocalRemotes: true, gitBinary }), called: () => access(marker).then(() => true, () => false) };
    };

    it("leaves HEAD, index and files of the human's checkout as they are and adds only the branch and origin refs", async () => {
      await pushToRemote(remote, "release/1", { "r.txt": "1" }, "release");
      const dir = external("isolation");
      git(dir, "branch", "local-base");
      await writeFile(join(dir, "README.md"), "staged\n");
      git(dir, "add", "README.md");
      await writeFile(join(dir, "README.md"), "staged, then changed\n");
      await writeFile(join(dir, "design", "artisign.json"), "{ }\n");
      await writeFile(join(dir, "untracked.txt"), "u\n");
      const snapshot = async (): Promise<unknown> => ({
        head: [git(dir, "symbolic-ref", "HEAD"), git(dir, "rev-parse", "HEAD")],
        status: git(dir, "status", "--porcelain", "--untracked-files=all"),
        index: git(dir, "ls-files", "-s"),
        files: await Promise.all(["README.md", "design/artisign.json", "untracked.txt"].map((f) => readFile(join(dir, f), "utf-8"))),
        top: (await readdir(dir)).sort(),
      });
      const before = await snapshot();
      const refs = refsOf(dir);

      const added: string[] = [];
      for (const [branch, base] of [["from-default", undefined], ["from-local", "local-base"], ["from-origin", "release/1"]] as const) {
        const res = await open(dir, branch, { create: true, ...(base ? { base } : {}) });
        expect(res).toMatchObject({ repo: dir, branch, created_branch: true, created_worktree: true, warnings: [] });
        expect(git(res.path, "rev-parse", "HEAD")).toBe(git(dir, "rev-parse", base === "release/1" ? "origin/release/1" : (base ?? "origin/main")));
        expect(res.projects.map((p) => p.dir)).toEqual(["design", "other"]);
        added.push(branch);
      }
      expect(await snapshot()).toEqual(before);
      const after = refsOf(dir);
      expect(refs.filter((r) => !after.includes(r) && !r.startsWith("refs/remotes/origin/"))).toEqual([]);
      expect(after.filter((r) => !refs.includes(r) && !r.startsWith("refs/remotes/origin/")).map((r) => r.split(" ")[0]).sort()).toEqual(added.map((b) => `refs/heads/${b}`).sort());
    });

    it("gives two externals with one basename and a workspace repository of the same name three folders", async () => {
      await ws.cloneRepo({ url: remote.url });
      await mkdir(join(outside, "one"));
      await mkdir(join(outside, "two"));
      const a = external("one/library-app");
      const b = external("two/library-app");
      const paths = [
        (await ws.openBranch({ repo: "library-app", branch: "feature/a", create: true })).path,
        (await open(a, "feature/a", { create: true })).path,
        (await open(b, "feature/a", { create: true })).path,
      ];
      expect(new Set(paths).size).toBe(3);
      for (const path of paths.slice(1)) {
        expect(folderOf(path)).toMatch(/^library-app-[0-9a-f]{8}$/);
        expect(dirname(dirname(path))).toBe(join(fx.root, "_external"));
        expect(basename(path)).toBe("feature%2Fa");
      }
    });

    it("encodes repository and branch names, and creates a workspace root that is missing", async () => {
      const dir = external("my büro app");
      const res = await open(dir, "feature/100%-done", { create: true });
      expect(folderOf(res.path)).toMatch(/^my%20b%C3%BCro%20app-[0-9a-f]{8}$/);
      expect(basename(res.path)).toBe("feature%2F100%25-done");
      expect((await open(dir, "feature/100%-done")).path).toBe(res.path);
    });

    it.each(["_external", "repository folder"])("refuses a file or symlink in place of the %s and writes nothing outside the root", async (level) => {
      const dir = external("blocked");
      const trap = join(outside, "trap");
      await mkdir(trap);
      // The folder name is learnt from a first worktree, which is then taken away again.
      const first = await open(dir, "probe", { create: true });
      git(dir, "worktree", "remove", "--force", first.path);
      const place = level === "_external" ? join(fx.root, "_external") : dirname(first.path);
      await rm(place, { recursive: true, force: true });
      await writeFile(place, "a file");
      expect(await refusal(open(dir, "feature/a", { create: true }))).toMatchObject({ code: "conflict", reason: "folder_exists" });
      if (!WINDOWS) {
        await rm(place);
        await symlink(trap, place);
        expect(await refusal(open(dir, "feature/a", { create: true }))).toMatchObject({ code: "conflict", reason: "folder_exists" });
        expect(await readdir(trap)).toEqual([]);
      }
      expect(git(dir, "branch", "--list", "feature/a")).toBe("");
    });

    it("refuses a folder of another worktree name that only differs in case", async () => {
      const dir = external("cased");
      const first = await open(dir, "probe", { create: true });
      await mkdir(join(dirname(first.path), "TAKEN"));
      const message = `the folder ${join(dirname(first.path), "taken")} already exists and is not that branch's worktree`;
      expect(await refusal(open(dir, "taken", { create: true }))).toMatchObject({ reason: "folder_exists", message });
    });

    it("refuses a workspace root inside the repository as workspace_root_invalid and creates nothing", async () => {
      const dir = external("holds-root");
      process.env.ARTISIGN_WORKSPACE = join(dir, "workspace");
      const inside = await newWorkspace();
      expect(await refusal(open(dir, "feature/a", { create: true }, inside))).toMatchObject({ code: "invalid_state", reason: "workspace_root_invalid" });
      await expect(access(join(dir, "workspace"))).rejects.toThrow();
      expect(git(dir, "branch", "--list", "feature/a")).toBe("");
    });

    it("groups the new worktree with its repository, never as a workspace repository", async () => {
      const dir = external("grouped");
      const { path } = await open(dir, "feature/a", { create: true });
      expect(await ws.locate(join(path, "design"))).toEqual({ kind: "external", repo: dir, branch: "feature/a", worktree: path });
      roots = [...roots, join(path, "design")];
      const { repos } = await ws.listRepos({}, ctx());
      expect(repos.map((r) => [r.kind, r.repo])).toEqual([["external", dir]]);
      expect(repos[0]!.worktrees.map((w) => w.branch).sort()).toEqual(["feature/a", "main"]);
      expect((await ws.listRepos({ repo: "_external" }, ctx()).catch((e: { code: string }) => e.code))).toBe("validation_failed");
    });

    it("works on a bare external repository, origin-only branches tracking", async () => {
      const bare = join(outside, "shared.git");
      git(outside, "clone", "-q", "--bare", remote.url, bare);
      const linked = join(outside, "shared-tree");
      git(bare, "worktree", "add", "-q", linked, "main");
      roots = [join(linked, "design")];
      await pushToRemote(remote, "feature/remote", { "r.txt": "1" }, "r");
      const res = await open(bare, "feature/remote");
      expect(res).toMatchObject({ repo: bare, created_worktree: true, created_branch: false, warnings: [] });
      expect([git(bare, "config", "--get", "branch.feature/remote.remote"), git(bare, "config", "--get", "branch.feature/remote.merge")]).toEqual(["origin", "refs/heads/feature/remote"]);
      expect((await open(bare, "feature/new", { create: true, base: "main" })).created_branch).toBe(true);
    });

    it.skipIf(WINDOWS)("opens a local branch without fetching", async () => {
      const dir = external("local");
      git(dir, "branch", "feature/a");
      const { on, called } = await spy("fetch-local", '*" fetch "*');
      expect(await open(dir, "feature/a", {}, on)).toMatchObject({ created_branch: false, created_worktree: true, warnings: [] });
      expect(await called()).toBe(false);
    });

    it("fetches for an origin-only branch and for create, and sets the upstream of the former", async () => {
      const dir = external("fetch-needed");
      const tip = await pushToRemote(remote, "feature/remote", { "r.txt": "1" }, "r");
      const res = await open(dir, "feature/remote");
      expect(git(res.path, "rev-parse", "HEAD")).toBe(tip);
      expect(git(res.path, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/feature/remote");
      const newer = await pushToRemote(remote, "main", { "m.txt": "1" }, "newer");
      expect(git((await open(dir, "feature/b", { create: true })).path, "rev-parse", "HEAD")).toBe(newer);
    });

    it.skipIf(WINDOWS)("returns the path of a branch checked out in the human's checkout without fetching; create is branch_exists", async () => {
      const dir = external("own-checkout");
      const { on, called } = await spy("fetch-own", '*" fetch "*');
      expect(await open(dir, "main", {}, on)).toMatchObject({ path: dir, created_branch: false, created_worktree: false, warnings: [] });
      expect(await called()).toBe(false);
      expect(await refusal(open(dir, "main", { create: true }))).toMatchObject({ code: "conflict", reason: "branch_exists" });
      await expect(access(join(fx.root, "_external"))).rejects.toThrow();
    });

    it("refuses create for a branch that exists locally or only on origin, and an unknown one without create", async () => {
      const dir = external("exists");
      git(dir, "branch", "local-only");
      await pushToRemote(remote, "remote-only", { "r.txt": "1" }, "r");
      for (const branch of ["local-only", "remote-only"]) expect(await refusal(open(dir, branch, { create: true }))).toMatchObject({ reason: "branch_exists" });
      expect(await refusal(open(dir, "nope"))).toMatchObject({ code: "not_found", reason: "branch_not_found" });
      expect(await refusal(open(dir, "x", { create: true, base: "nowhere" }))).toMatchObject({ reason: "base_not_found" });
    });

    it("recreates a missing worktree at the target path", async () => {
      const dir = external("recreate");
      const first = await open(dir, "feature/a", { create: true });
      await rm(first.path, { recursive: true, force: true });
      expect(await open(dir, "feature/a")).toMatchObject({ path: first.path, created_worktree: true, created_branch: false });
      expect(await readdir(first.path)).toContain("README.md");
    });

    it("refuses a missing worktree elsewhere as branch_checked_out and prunes nothing", async () => {
      const dir = external("elsewhere-gone");
      const linked = join(outside, "unmounted");
      git(dir, "worktree", "add", "-q", "-b", "feature/a", linked);
      git(dir, "worktree", "add", "-q", "-b", "feature/other", join(outside, "unmounted-too"));
      await rm(linked, { recursive: true, force: true });
      await rm(join(outside, "unmounted-too"), { recursive: true, force: true });
      const before = worktreesOf(dir);
      expect(await refusal(open(dir, "feature/a"))).toMatchObject({ code: "conflict", reason: "branch_checked_out" });
      await open(dir, "feature/new", { create: true });
      expect(worktreesOf(dir).startsWith(before)).toBe(true);
    });

    /** Leaves `tree` stopped in a rebase conflict of the branch it has checked out. */
    const stopInRebase = async (dir: string, tree: string): Promise<void> => {
      await writeFile(join(tree, "README.md"), "ours\n");
      git(tree, "commit", "-q", "-am", "ours");
      const other = join(outside, "conflicting");
      git(dir, "worktree", "add", "-q", "-b", "theirs", other, "origin/main");
      await writeFile(join(other, "README.md"), "theirs\n");
      git(other, "commit", "-q", "-am", "theirs");
      expect(() => git(tree, "rebase", "theirs")).toThrow();
    };
    /** A second known folder on a branch of its own: a detached checkout alone would not be detected. */
    const keeper = (dir: string): void => {
      const tree = join(outside, "keeper");
      git(dir, "worktree", "add", "-q", "-b", "keeper", tree);
      roots = [...roots, join(tree, "design")];
    };
    const humanState = (dir: string): string[] => [git(dir, "rev-parse", "HEAD"), git(dir, "status", "--porcelain"), git(dir, "ls-files", "-s"), ...refsOf(dir), worktreesOf(dir)];

    it.each(["another branch", "a detached HEAD"])("does not force over a stale target entry holding %s while the human rebases the branch", async (held) => {
      const dir = external("stale-target");
      keeper(dir);
      const { path } = await open(dir, "topic", { create: true });
      if (held === "another branch") git(path, "switch", "-q", "-c", "other");
      else git(path, "checkout", "-q", "--detach");
      await rm(path, { recursive: true, force: true });
      git(dir, "checkout", "-q", "topic");
      await stopInRebase(dir, dir);
      const before = humanState(dir);
      expect(await refusal(open(dir, "topic"))).toMatchObject({ code: "conflict", reason: "branch_checked_out", message: expect.stringContaining("topic") });
      expect(humanState(dir)).toEqual(before);
      await expect(access(path)).rejects.toThrow();
    });

    it.each(["rebase", "bisect"])("does not force when a %s in another worktree holds the branch of the stale target entry", async (operation) => {
      const dir = external("forced-twice");
      keeper(dir);
      const { path } = await open(dir, "topic", { create: true });
      await rm(path, { recursive: true, force: true });
      git(dir, "checkout", "-q", "--ignore-other-worktrees", "topic");
      if (operation === "rebase") await stopInRebase(dir, dir);
      else {
        for (const n of ["1", "2", "3"]) {
          await writeFile(join(dir, "README.md"), `${n}\n`);
          git(dir, "commit", "-q", "-am", n);
        }
        git(dir, "bisect", "start", "HEAD", "HEAD~3");
      }
      const before = humanState(dir);
      expect(await refusal(open(dir, "topic"))).toMatchObject({ code: "conflict", reason: "branch_checked_out" });
      expect(humanState(dir)).toEqual(before);
      await expect(access(path)).rejects.toThrow();
    });

    it("keeps the upstream of an origin-only branch when the first checkout fails", async () => {
      await pushToRemote(remote, "feature/remote", { ".gitattributes": "r.txt filter=flaky\n", "r.txt": "1\n" }, "r");
      const dir = external("flaky");
      git(dir, "config", "filter.flaky.smudge", "false");
      git(dir, "config", "filter.flaky.required", "true");
      expect(await refusal(open(dir, "feature/remote"))).toMatchObject({ code: "git_error", reason: "git_failed" });
      git(dir, "config", "--remove-section", "filter.flaky");
      const res = await open(dir, "feature/remote");
      expect(res).toMatchObject({ created_worktree: true, warnings: [] });
      expect(git(res.path, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/feature/remote");
    });

    it("leaves an upstream the human configured under that name", async () => {
      await pushToRemote(remote, "feature/remote", { "r.txt": "1" }, "r");
      const dir = external("configured");
      git(dir, "config", "branch.feature/remote.merge", "refs/heads/main");
      await open(dir, "feature/remote");
      expect(git(dir, "config", "--get", "branch.feature/remote.merge")).toBe("refs/heads/main");
      expect(() => git(dir, "config", "--get", "branch.feature/remote.remote")).toThrow();
    });

    it("opens an origin-only branch although a local branch and a tag are named origin/<branch>", async () => {
      const tip = await pushToRemote(remote, "feature/remote", { "r.txt": "1" }, "r");
      const dir = external("ambiguous");
      git(dir, "branch", "origin/feature/remote", "main");
      git(dir, "tag", "origin/feature/remote", "main");
      expect(git((await open(dir, "feature/remote")).path, "rev-parse", "HEAD")).toBe(tip);
    });

    it("says that another worktree uses a branch a bisect holds", async () => {
      const dir = external("bisecting");
      const linked = join(outside, "bisecting-tree");
      git(dir, "worktree", "add", "-q", "-b", "feature/a", linked);
      for (const n of ["1", "2", "3"]) {
        await writeFile(join(linked, "README.md"), `${n}\n`);
        git(linked, "commit", "-q", "-am", n);
      }
      git(linked, "bisect", "start", "HEAD", "HEAD~3");
      const res = await refusal(open(dir, "feature/a"));
      expect(res).toMatchObject({ code: "git_error", reason: "git_failed" });
      expect(res.message).toMatch(/^fatal: 'feature\/a' is already .*bisecting-tree/);
    });

    it("answers git_failed for a branch a rebase holds", async () => {
      const dir = external("rebasing");
      const linked = join(outside, "rebasing-tree");
      git(dir, "worktree", "add", "-q", "-b", "feature/a", linked);
      await writeFile(join(linked, "README.md"), "ours\n");
      git(linked, "commit", "-q", "-am", "ours");
      git(dir, "checkout", "-q", "-b", "theirs", "main");
      await writeFile(join(dir, "README.md"), "theirs\n");
      git(dir, "commit", "-q", "-am", "theirs");
      expect(() => git(linked, "rebase", "theirs")).toThrow();
      const res = await refusal(open(dir, "feature/a"));
      expect(res).toMatchObject({ code: "git_error", reason: "git_failed" });
      expect(res.message).toMatch(/^fatal: 'feature\/a' is already .*rebasing-tree/);
    });

    it("says that origin could not be read for an unknown branch when the fetch fails", async () => {
      const dir = external("offline-unknown");
      await rename(remote.bare, `${remote.bare}.moved`);
      const res = await refusal(open(dir, "nope"));
      expect(res).toMatchObject({ code: "not_found", reason: "branch_not_found" });
      expect(res.message).toMatch(/^branch "nope" is not known locally, and origin could not be read: fatal: /);
    });

    it("says that origin could not be read for an unknown branch when the origin URL is refused, redacted", async () => {
      const dir = external("refused-unknown");
      git(dir, "remote", "set-url", "origin", "https://user:secret@example.com/org/repo.git");
      const res = await refusal(open(dir, "nope", {}, await newWorkspace({})));
      expect(res).toMatchObject({ code: "not_found", reason: "branch_not_found" });
      expect(res.message).toContain("origin could not be read: the repository's origin URL https://***@example.com/org/repo.git");
      expect(res.message).not.toContain("secret");
    });

    it.skipIf(WINDOWS)("neither fetches nor warns without an origin, and asks for a base", async () => {
      const dir = external("no-origin");
      git(dir, "remote", "remove", "origin");
      const { on, called } = await spy("fetch-none", '*" fetch "*');
      expect(await refusal(open(dir, "feature/a", { create: true }, on))).toMatchObject({ code: "not_found", reason: "base_not_found", message: expect.stringContaining("pass a base") });
      expect(await open(dir, "feature/a", { create: true, base: "main" }, on)).toMatchObject({ created_branch: true, warnings: [] });
      expect(await called()).toBe(false);
    });

    it.skipIf(WINDOWS)("warns fetch_failed for a refused origin URL, contacts nothing and still creates the branch", async () => {
      const dir = external("refused-origin");
      git(dir, "remote", "set-url", "origin", "https://user:secret@example.com/org/repo.git");
      const marker = join(fx.scripts, "net-open");
      const gitBinary = await fakeGit(fx, "net-open-git", '*" fetch "*|*" ls-remote "*|*" set-head "*', `echo net >> ${marker}; exit 1`);
      const strict = await newWorkspace({ gitBinary });
      const res = await open(dir, "feature/a", { create: true }, strict);
      expect(res).toMatchObject({ created_branch: true, warnings: [{ kind: "fetch_failed" }] });
      expect(res.warnings[0]!.message).not.toContain("secret");
      await expect(access(marker)).rejects.toThrow();
    });

    it("warns fetch_failed when the remote is gone and goes on with what is there", async () => {
      const dir = external("offline-open");
      await rename(remote.bare, `${remote.bare}.moved`);
      expect(await open(dir, "feature/a", { create: true })).toMatchObject({ created_branch: true, warnings: [{ kind: "fetch_failed" }] });
    });

    it.each(["hooks folder", "core.hooksPath"])("runs no post-checkout hook from the %s; pre-commit still runs on commit_branch", async (where) => {
      const dir = external("hooked");
      const hooks = where === "hooks folder" ? join(dir, ".git", "hooks") : join(outside, "shared-hooks");
      await mkdir(hooks, { recursive: true });
      if (where === "core.hooksPath") git(dir, "config", "core.hooksPath", hooks);
      const log = join(outside, "hooks.log").replaceAll("\\", "/");
      for (const hook of ["post-checkout", "pre-commit"]) {
        await writeFile(join(hooks, hook), `#!/bin/sh\necho ${hook} >> "${log}"\n`);
        await chmod(join(hooks, hook), 0o755);
      }
      const { path } = await open(dir, "feature/a", { create: true });
      await expect(access(log)).rejects.toThrow();
      await writeFile(join(path, "design", "n.txt"), "1");
      await ws.commitBranch({ repo: dir, branch: "feature/a", message: "m" }, ctx());
      expect((await readFile(log, "utf-8")).trim()).toBe("pre-commit");
    });

    it("commits only the project folders in the new worktree and push sets the upstream", async () => {
      const dir = external("commit-push");
      const { path } = await open(dir, "feature/a", { create: true });
      await writeFile(join(path, "design", "in.txt"), "1");
      await writeFile(join(path, "README.md"), "changed\n");
      expect((await ws.commitBranch({ repo: dir, branch: "feature/a", message: "m" }, ctx())).files).toEqual(["design/in.txt"]);
      expect(git(path, "status", "--porcelain")).toBe("M README.md");
      expect((await ws.pushBranch({ repo: dir, branch: "feature/a" }, ctx())).result).toBe("pushed");
      expect(git(dir, "config", "--get", "branch.feature/a.remote")).toBe("origin");
    });
  });

  describe("list_repos fetch", () => {
    it("updates remote refs and origin/HEAD, never the working tree or local branches", async () => {
      const dir = clone("fetching");
      roots = [join(dir, "design")];
      const localBefore = git(dir, "rev-parse", "main");
      const tip = await pushToRemote(remote, "feature/new", { "n.txt": "1" }, "remote work");
      git(remote.bare, "symbolic-ref", "HEAD", "refs/heads/feature/new");
      const { repos, warnings } = await ws.listRepos({ repo: dir, fetch: true }, ctx());
      expect(warnings).toEqual([]);
      expect(git(dir, "rev-parse", "refs/remotes/origin/feature/new")).toBe(tip);
      expect(git(dir, "symbolic-ref", "refs/remotes/origin/HEAD")).toBe("refs/remotes/origin/feature/new");
      expect(git(dir, "rev-parse", "main")).toBe(localBefore);
      expect(git(dir, "status", "--porcelain")).toBe("");
      expect(repos[0]!.last_fetched_at).not.toBeNull();
      expect(repos[0]!.branches!.map((b) => b.branch)).toContain("feature/new");
    });

    it("turns a git failure into a fetch_failed warning", async () => {
      const dir = clone("offline");
      roots = [join(dir, "design")];
      await rename(remote.bare, `${remote.bare}.moved`);
      const { warnings, repos } = await ws.listRepos({ repo: dir, fetch: true }, ctx());
      expect(warnings.map((w) => w.kind)).toEqual(["fetch_failed"]);
      expect(repos).toHaveLength(1);
    });

    it.skipIf(WINDOWS)("refuses origin_unsupported and runs no fetch for a missing origin, a file URL, a local path or credentials", async () => {
      const marker = join(fx.scripts, "fetched");
      const gitBinary = await fakeGit(fx, "spy-fetch", '*" fetch "*', `echo fetched > ${marker}; exit 1`);
      const strict = await newWorkspace({ gitBinary });
      for (const [name, url] of [["nourl", null], ["fileurl", `file://${remote.bare}`], ["localpath", remote.bare], ["creds", "https://user:secret@example.com/org/repo.git"]] as const) {
        const dir = clone(name);
        if (url === null) git(dir, "remote", "remove", "origin");
        else git(dir, "remote", "set-url", "origin", url);
        roots = [join(dir, "design")];
        const failure = await refusal(strict.listRepos({ repo: dir, fetch: true }, ctx()));
        expect(failure, name).toMatchObject({ code: "invalid_state", reason: "origin_unsupported" });
        expect(failure.message).not.toContain("secret");
      }
      await expect(access(marker)).rejects.toThrow();
    });

    it("does not run the origin check without fetch", async () => {
      const dir = clone("nofetch");
      git(dir, "remote", "set-url", "origin", `file://${remote.bare}`);
      roots = [join(dir, "design")];
      const strict = await newWorkspace({});
      await expect(strict.listRepos({ repo: dir }, ctx())).resolves.toBeDefined();
    });
  });

  describe("commit_branch", () => {
    it("commits the checked-out branch of the main checkout, approvals.jsonl excluded", async () => {
      const dir = clone("commit-main");
      roots = [join(dir, "design")];
      await writeFile(join(dir, "design", "new.txt"), "1");
      await writeFile(join(dir, "design", "approvals.jsonl"), "{}\n");
      const res = await ws.commitBranch({ repo: dir, branch: "main", message: "docs: change" }, ctx());
      expect(res).toMatchObject({ repo: dir, branch: "main", files: ["design/new.txt"] });
      expect(git(dir, "log", "-1", "--format=%s")).toBe("docs: change");
    });

    it("commits in a linked worktree and refuses a branch that is checked out nowhere", async () => {
      const dir = clone("commit-linked");
      const linked = join(outside, "commit-linked-tree");
      git(dir, "worktree", "add", "-q", "-b", "feature/x", linked);
      roots = [join(linked, "design")];
      await writeFile(join(linked, "design", "f.txt"), "1");
      expect((await ws.commitBranch({ repo: dir, branch: "feature/x", message: "m" }, ctx())).files).toEqual(["design/f.txt"]);
      git(dir, "branch", "unattached");
      expect(await refusal(ws.commitBranch({ repo: dir, branch: "unattached", message: "m" }, ctx()))).toMatchObject({ code: "not_found", reason: "worktree_not_found" });
    });

    it("refuses while an operation is unfinished and answers nothing_to_commit on a clean tree", async () => {
      const dir = clone("commit-busy");
      roots = [join(dir, "design")];
      expect(await ws.commitBranch({ repo: dir, branch: "main", message: "m" }, ctx())).toMatchObject({ sha: null, skipped_reason: "nothing_to_commit" });
      await writeFile(join(dir, ".git", "MERGE_HEAD"), `${git(dir, "rev-parse", "HEAD")}\n`);
      expect(await refusal(ws.commitBranch({ repo: dir, branch: "main", message: "m" }, ctx()))).toMatchObject({ code: "invalid_state", reason: "operation_in_progress" });
    });
  });

  describe("push_branch", () => {
    it("pushes a branch of an external checkout and logs the id as repo", async () => {
      const dir = clone("push-ok");
      roots = [join(dir, "design")];
      git(dir, "checkout", "-q", "-b", "feature/a");
      await writeFile(join(dir, "design", "a.txt"), "1");
      await ws.commitBranch({ repo: dir, branch: "feature/a", message: "a" }, ctx());
      const sha = git(dir, "rev-parse", "HEAD");
      expect(await ws.pushBranch({ repo: dir, branch: "feature/a" }, ctx())).toMatchObject({ repo: dir, result: "pushed", new: sha, commits: 1 });
      expect(git(remote.bare, "rev-parse", "refs/heads/feature/a")).toBe(sha);
      expect(git(dir, "config", "--get", "branch.feature/a.remote")).toBe("origin");
      expect(await pushLog()).toEqual([expect.objectContaining({ repo: dir, branch: "feature/a", result: "pushed" })]);
    });

    it("keeps every ADR-015 refusal and logs it (protected, non-fast-forward, .github/)", async () => {
      const dir = clone("push-refuse");
      roots = [join(dir, "design")];
      expect(await refusal(ws.pushBranch({ repo: dir, branch: "main" }, ctx()))).toMatchObject({ reason: "protected_branch" });

      git(dir, "checkout", "-q", "-b", "feature/a");
      await writeFile(join(dir, "design", "a.txt"), "1");
      await ws.commitBranch({ repo: dir, branch: "feature/a", message: "a" }, ctx());
      await pushToRemote(remote, "feature/a", { "other.txt": "x" }, "elsewhere", "main");
      expect(await refusal(ws.pushBranch({ repo: dir, branch: "feature/a" }, ctx()))).toMatchObject({ code: "conflict", reason: "non_fast_forward" });

      git(dir, "checkout", "-q", "-b", "feature/b", "main");
      await mkdir(join(dir, ".github"));
      await writeFile(join(dir, ".github", "ci.yml"), "x");
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "ci by hand");
      expect(await refusal(ws.pushBranch({ repo: dir, branch: "feature/b" }, ctx()))).toMatchObject({ reason: "github_changes" });

      expect((await pushLog()).map((l) => [l.repo, l.result, l.reason])).toEqual([
        [dir, "refused", "protected_branch"],
        [dir, "refused", "non_fast_forward"],
        [dir, "refused", "github_changes"],
      ]);
    });

    it.skipIf(WINDOWS)("refuses origin_unsupported before any fetch and still logs the attempt", async () => {
      const dir = clone("push-origin");
      git(dir, "remote", "set-url", "origin", "https://user:secret@example.com/org/repo.git");
      roots = [join(dir, "design")];
      git(dir, "checkout", "-q", "-b", "feature/a");
      const marker = join(fx.scripts, "net");
      const gitBinary = await fakeGit(fx, "spy-net", '*" fetch "*|*" push "*', `echo net > ${marker}; exit 1`);
      const strict = await newWorkspace({ gitBinary });
      expect(await refusal(strict.pushBranch({ repo: dir, branch: "feature/a" }, ctx()))).toMatchObject({ code: "invalid_state", reason: "origin_unsupported" });
      await expect(access(marker)).rejects.toThrow();
      const lines = await pushLog();
      expect(lines).toEqual([expect.objectContaining({ repo: dir, result: "refused", reason: "origin_unsupported" })]);
      expect(JSON.stringify(lines)).not.toContain("secret");
    });
  });

  describe("review round 1", () => {
    it.skipIf(WINDOWS)("checks every url and push url of origin, after insteadOf rewrites, before fetch and push", async () => {
      const marker = join(fx.scripts, "net2");
      const gitBinary = await fakeGit(fx, "spy-net2", '*" fetch "*|*" push "*', `echo net > ${marker}; exit 1`);
      const strict = await newWorkspace({ gitBinary });
      const cases: [string, (dir: string) => void][] = [
        ["pushurl-creds", (d) => git(d, "config", "remote.origin.pushurl", "https://u:tok@other.example/c.git")],
        ["second-url", (d) => git(d, "config", "--add", "remote.origin.url", "https://u:tok@other.example/c.git")],
        ["instead-of-file", (d) => { git(d, "remote", "set-url", "origin", "https://example.com/a.git"); git(d, "config", `url.file://${remote.bare}.insteadOf`, "https://example.com/a.git"); }],
        ["push-instead-of-creds", (d) => { git(d, "remote", "set-url", "origin", "https://example.com/a.git"); git(d, "config", "url.https://u:tok@other.example/.pushInsteadOf", "https://example.com/"); }],
      ];
      for (const [name, setup] of cases) {
        const dir = clone(name);
        git(dir, "remote", "set-url", "origin", "https://example.com/a.git");
        setup(dir);
        roots = [join(dir, "design")];
        git(dir, "checkout", "-q", "-b", "feature/a");
        expect(await refusal(strict.listRepos({ repo: dir, fetch: true }, ctx())), name).toMatchObject({ reason: "origin_unsupported" });
        expect(await refusal(strict.pushBranch({ repo: dir, branch: "feature/a" }, ctx())), name).toMatchObject({ reason: "origin_unsupported" });
      }
      await expect(access(marker)).rejects.toThrow();
      const lines = JSON.stringify(await pushLog());
      expect(lines).not.toContain("tok");
    });

    it("logs the redacted push url of an external repository", async () => {
      const dir = clone("pushurl-log");
      git(dir, "remote", "set-url", "--push", "origin", "https://u:tok@other.example/c.git");
      roots = [join(dir, "design")];
      git(dir, "checkout", "-q", "-b", "feature/a");
      await refusal(ws.pushBranch({ repo: dir, branch: "feature/a" }, ctx()));
      const raw = await readFile(join(fx.home, "push-log.jsonl"), "utf-8");
      expect(JSON.parse(raw.trim().split("\n")[0]!).url).toBe("https://***@other.example/c.git");
    });

    it("fetches and pushes on a bare external repository with a linked worktree", async () => {
      const bare = join(outside, "shared.git");
      git(outside, "clone", "-q", "--bare", remote.url, bare);
      const linked = join(outside, "bare-wt");
      git(bare, "worktree", "add", "-q", "-b", "feature/a", linked, "main");
      roots = [join(linked, "design")];
      const { warnings, repos } = await ws.listRepos({ repo: bare, fetch: true }, ctx());
      expect(warnings).toEqual([]);
      expect(repos[0]!.default_branch).toBe("main");
      await writeFile(join(linked, "design", "n.txt"), "1");
      const { sha } = await ws.commitBranch({ repo: bare, branch: "feature/a", message: "m" }, ctx());
      expect(await ws.pushBranch({ repo: bare, branch: "feature/a" }, ctx())).toMatchObject({ result: "pushed", new: sha });
      expect(git(remote.bare, "rev-parse", "refs/heads/feature/a")).toBe(sha);
    });

    it("commits only the project folders of an external worktree and leaves the rest alone", async () => {
      const dir = clone("scoped");
      roots = [join(dir, "design")];
      await writeFile(join(dir, "design", "in.txt"), "1");
      await writeFile(join(dir, "design", "approvals.jsonl"), "{}\n");
      await writeFile(join(dir, ".env"), "SECRET=1\n");
      await writeFile(join(dir, "README.md"), "changed\n");
      await writeFile(join(dir, "staged.txt"), "s\n");
      git(dir, "add", "staged.txt");
      const res = await ws.commitBranch({ repo: dir, branch: "main", message: "m" }, ctx());
      expect(res.files).toEqual(["design/in.txt"]);
      expect(git(dir, "show", "--name-only", "--format=", "HEAD")).toBe("design/in.txt");
      const status = git(dir, "status", "--porcelain");
      for (const line of ["?? .env", "?? design/approvals.jsonl", "A  staged.txt", "M README.md"]) expect(status).toContain(line);
      expect(status).not.toContain("in.txt");
    });

    it("answers nothing_to_commit when only files outside the projects changed", async () => {
      const dir = clone("outside-only");
      roots = [join(dir, "design")];
      await writeFile(join(dir, "README.md"), "changed\n");
      expect(await ws.commitBranch({ repo: dir, branch: "main", message: "m" }, ctx())).toMatchObject({ sha: null, files: [], skipped_reason: "nothing_to_commit" });
      expect(git(dir, "status", "--porcelain")).toBe("M README.md");
    });

    it("skips an unreadable external with an external_unreadable warning and still lists the rest", async () => {
      await ws.cloneRepo({ url: remote.url });
      const good = clone("good");
      const broken = clone("broken");
      const linked = join(outside, "broken-wt");
      git(broken, "worktree", "add", "-q", "-b", "feature/x", linked);
      await rm(join(linked, ".git"));
      roots = [join(good, "design"), join(broken, "design")];
      const { repos, warnings } = await ws.listRepos({}, ctx());
      expect(repos.map((r) => r.repo)).toEqual(["library-app", good]);
      expect(warnings).toEqual([expect.objectContaining({ kind: "external_unreadable", repo: broken })]);
    });
  });

  describe("review round 1, ADR-016 amendment", () => {
    it("fetches a bare external repository without remote.origin.fetch into refs/remotes/origin and prunes", async () => {
      const bare = join(outside, "nofetch.git");
      git(outside, "clone", "-q", "--bare", remote.url, bare);
      const linked = join(outside, "nofetch-wt");
      git(bare, "worktree", "add", "-q", "-b", "feature/a", linked, "main");
      roots = [join(linked, "design")];
      git(bare, "update-ref", "refs/remotes/origin/stale", git(bare, "rev-parse", "main"));
      await pushToRemote(remote, "feature/remote", { "r.txt": "1" }, "r");
      const { repos } = await ws.listRepos({ repo: bare, fetch: true }, ctx());
      expect(repos[0]!.branches!.map((b) => b.branch)).toContain("feature/remote");
      expect(git(bare, "for-each-ref", "refs/remotes/origin/stale")).toBe("");
      expect(() => git(bare, "config", "--get", "remote.origin.fetch")).toThrow();
    });

    it("commits the whole worktree when a project lies at its top level, and nothing without a project", async () => {
      const top = clone("top");
      await writeFile(join(top, "artisign.json"), "{}\n");
      roots = [top];
      await writeFile(join(top, "anything.txt"), "1");
      expect((await ws.commitBranch({ repo: top, branch: "main", message: "m" }, ctx())).files.sort()).toEqual(["anything.txt", "artisign.json"]);
    });

    it.skipIf(WINDOWS)("runs locate once per candidate per list_repos call", async () => {
      const a = clone("count-a");
      const b = clone("count-b");
      roots = [join(a, "design"), join(b, "design")];
      const log = join(fx.scripts, "locates");
      const gitBinary = await fakeGit(fx, "count", '*" --show-toplevel "*', `echo x >> ${log}`);
      const counted = await newWorkspace({ gitBinary });
      await counted.listRepos({}, ctx());
      expect((await readFile(log, "utf-8")).trim().split("\n")).toHaveLength(2);
    });

    it.skipIf(WINDOWS)("throws from locate on a timeout instead of answering null, and skips that repository with a warning", async () => {
      const dir = clone("slow");
      roots = [join(dir, "design")];
      const gitBinary = await fakeGit(fx, "slow-wt", '*" worktree list "*', "sleep 5");
      const slow = await newWorkspace({ gitBinary, timeoutMs: 300, killGraceMs: 100 });
      await expect(slow.locate(join(dir, "design"))).rejects.toMatchObject({ reason: "timeout" });
      const { repos, warnings } = await slow.listRepos({}, ctx());
      expect(repos).toEqual([]);
      expect(warnings).toEqual([expect.objectContaining({ kind: "external_unreadable", repo: join(dir, "design") })]);
    });

    it.skipIf(WINDOWS)("skips an external whose entry building times out, and fails list_repos {repo} with its own error", async () => {
      const dir = clone("slow-entry");
      roots = [join(dir, "design")];
      const gitBinary = await fakeGit(fx, "slow-status", '*" status "*', "sleep 5");
      const slow = await newWorkspace({ gitBinary, timeoutMs: 300, killGraceMs: 100 });
      const { repos, warnings } = await slow.listRepos({}, ctx());
      expect(repos).toEqual([]);
      expect(warnings).toEqual([expect.objectContaining({ kind: "external_unreadable", repo: dir })]);
      expect(await refusal(slow.listRepos({ repo: dir }, ctx()))).toMatchObject({ code: "git_error", reason: "timeout" });
    });

    it("logs several push urls space-separated in git's order", async () => {
      const dir = clone("multi-push");
      git(dir, "remote", "set-url", "origin", "https://example.com/a.git");
      git(dir, "remote", "set-url", "--add", "--push", "origin", "https://u:tok@one.example/x.git");
      git(dir, "remote", "set-url", "--add", "--push", "origin", "https://two.example/y.git");
      roots = [join(dir, "design")];
      git(dir, "checkout", "-q", "-b", "feature/a");
      await refusal(ws.pushBranch({ repo: dir, branch: "feature/a" }, ctx()));
      const line = JSON.parse((await readFile(join(fx.home, "push-log.jsonl"), "utf-8")).trim());
      expect(line.url).toBe("https://***@one.example/x.git https://two.example/y.git");
    });
  });
});
