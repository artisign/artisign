import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { access, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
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

  describe("open_branch", () => {
    it.skipIf(WINDOWS)("refuses an external repository with external_repo and runs no git at all", async () => {
      const dir = clone("no-open");
      roots = [join(dir, "design")];
      const marker = join(fx.scripts, "called");
      const gitBinary = await fakeGit(fx, "spy", "*", `echo called > ${marker}; exit 99`);
      const spied = await newWorkspace({ allowLocalRemotes: true, gitBinary });
      expect(await refusal(spied.openBranch({ repo: dir, branch: "feature/a", create: true }, ctx()))).toMatchObject({ code: "validation_failed", reason: "external_repo" });
      await expect(access(marker)).rejects.toThrow();
      expect(git(dir, "branch", "--list")).not.toContain("feature/a");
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
