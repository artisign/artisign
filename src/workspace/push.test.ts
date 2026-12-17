import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "./index.js";
import { createRemote, git, newWorkspace, pushToRemote, refusal, setupWorkspaceFixture, type Remote, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

type LogLine = { at: string; source: string; client?: string; repo: string; url: string | null; branch: string; old: string | null; new: string | null; commits: number; result: string; reason?: string };

describe("use case push-branch (ADR-015 §9)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let remote: Remote;
  let bare: string;
  const agent = { source: "agent" as const, clientName: "claude-code" };

  async function log(): Promise<LogLine[]> {
    const text = await readFile(join(fx.home, "push-log.jsonl"), "utf-8").catch(() => "");
    return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as LogLine);
  }

  async function branchWithCommit(branch: string, file = "work.txt"): Promise<string> {
    const { path } = await ws.openBranch({ repo: "library-app", branch, create: true });
    await writeFile(join(path, file), `${branch}\n`);
    await ws.commitBranch({ repo: "library-app", branch, message: `work on ${branch}` });
    return path;
  }

  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    remote = await createRemote(fx, "library-app");
    await ws.cloneRepo({ url: remote.url });
    bare = join(fx.root, "library-app", ".bare");
  });
  afterEach(() => fx.cleanup());

  it("pushes a new branch fast-forward, sets the upstream and logs the attempt", async () => {
    const path = await branchWithCommit("feature/a");
    const sha = git(path, "rev-parse", "HEAD");
    const res = await ws.pushBranch({ repo: "library-app", branch: "feature/a" }, agent);
    expect(res).toMatchObject({ repo: "library-app", branch: "feature/a", result: "pushed", old: null, new: sha, commits: 1, warnings: [] });
    expect(git(remote.bare, "rev-parse", "refs/heads/feature/a")).toBe(sha);
    expect(git(bare, "config", "--get", "branch.feature/a.remote")).toBe("origin");
    const lines = await log();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ source: "agent", client: "claude-code", repo: "library-app", url: remote.url, branch: "feature/a", old: null, new: sha, commits: 1, result: "pushed" });
    expect(new Date(lines[0]!.at).toString()).not.toBe("Invalid Date");
  });

  it("answers up_to_date without pushing and logs it", async () => {
    await branchWithCommit("feature/a");
    await ws.pushBranch({ repo: "library-app", branch: "feature/a" }, agent);
    const again = await ws.pushBranch({ repo: "library-app", branch: "feature/a" }, { source: "human" });
    expect(again).toMatchObject({ result: "up_to_date", commits: 0 });
    expect((await log()).map((l) => [l.source, l.result])).toEqual([["agent", "pushed"], ["human", "up_to_date"]]);
  });

  it("pushes follow-up commits as a fast-forward and reports old and new", async () => {
    const path = await branchWithCommit("feature/a");
    const first = (await ws.pushBranch({ repo: "library-app", branch: "feature/a" })).new;
    await writeFile(join(path, "more.txt"), "2");
    await ws.commitBranch({ repo: "library-app", branch: "feature/a", message: "more" });
    const res = await ws.pushBranch({ repo: "library-app", branch: "feature/a" });
    expect(res).toMatchObject({ result: "pushed", old: first, commits: 1 });
    expect(git(remote.bare, "rev-parse", "refs/heads/feature/a")).toBe(res.new);
  });

  it("pushes a fresh branch without commits of its own by creating the remote ref", async () => {
    await ws.openBranch({ repo: "library-app", branch: "empty", create: true });
    const res = await ws.pushBranch({ repo: "library-app", branch: "empty" });
    expect(res).toMatchObject({ result: "pushed", commits: 0, old: null });
    expect(git(remote.bare, "branch", "--list", "empty")).toContain("empty");
  });

  it("pushes no tags", async () => {
    await branchWithCommit("feature/a");
    git(bare, "tag", "v1", "feature/a");
    await ws.pushBranch({ repo: "library-app", branch: "feature/a" });
    expect(git(remote.bare, "tag", "--list")).toBe("");
  });

  it("warns about uncommitted changes in the worktree and does not push them", async () => {
    const path = await branchWithCommit("feature/a");
    await writeFile(join(path, "dirty.txt"), "wip");
    const res = await ws.pushBranch({ repo: "library-app", branch: "feature/a" });
    expect(res.warnings).toEqual([expect.objectContaining({ kind: "uncommitted_changes", message: expect.stringContaining("1 ") })]);
    expect(git(remote.bare, "ls-tree", "-r", "--name-only", "feature/a")).not.toContain("dirty.txt");
  });

  describe("refusals — each one is logged as refused with its reason", () => {
    it("never pushes main or master", async () => {
      await ws.openBranch({ repo: "library-app", branch: "master", create: true });
      for (const branch of ["main", "master"]) {
        expect(await refusal(ws.pushBranch({ repo: "library-app", branch }))).toMatchObject({ code: "validation_failed", reason: "protected_branch" });
      }
      const lines = await log();
      expect(lines.map((l) => [l.branch, l.result, l.reason])).toEqual([["main", "refused", "protected_branch"], ["master", "refused", "protected_branch"]]);
      expect(git(remote.bare, "branch", "--list", "master")).toBe("");
    });

    it("never pushes the live default branch of the remote, whatever it is called", async () => {
      const trunk = await createRemote(fx, "trunky", { "a.txt": "1" }, "trunk");
      await ws.cloneRepo({ url: trunk.url });
      expect(await refusal(ws.pushBranch({ repo: "trunky", branch: "trunk" }))).toMatchObject({ code: "validation_failed", reason: "protected_branch" });
    });

    it("reads the default branch fresh: a remote that switched its default now protects the new one", async () => {
      await branchWithCommit("develop");
      git(remote.bare, "branch", "develop", "main", "-f");
      git(remote.bare, "symbolic-ref", "HEAD", "refs/heads/develop");
      expect(await refusal(ws.pushBranch({ repo: "library-app", branch: "develop" }))).toMatchObject({ reason: "protected_branch" });
    });

    it("refuses with invalid_state / default_branch_unknown when it cannot be determined", async () => {
      await branchWithCommit("feature/a");
      // a remote whose HEAD points nowhere: `set-head --auto` cannot find a default, and git's own fetch does not create origin/HEAD
      git(remote.bare, "symbolic-ref", "HEAD", "refs/heads/nowhere");
      git(bare, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
      const blind = ws;
      expect(await refusal(blind.pushBranch({ repo: "library-app", branch: "feature/a" }))).toMatchObject({ code: "invalid_state", reason: "default_branch_unknown" });
      expect((await log()).at(-1)).toMatchObject({ result: "refused", reason: "default_branch_unknown" });
    });

    it("refuses a branch that does not exist locally", async () => {
      await pushToRemote(remote, "remote-only", { "r.txt": "1" }, "r");
      expect(await refusal(ws.pushBranch({ repo: "library-app", branch: "remote-only" }))).toMatchObject({ code: "not_found", reason: "branch_not_found" });
    });

    it("refuses a non-fast-forward push and never forces", async () => {
      await branchWithCommit("feature/a");
      await ws.pushBranch({ repo: "library-app", branch: "feature/a" });
      const remoteTip = await pushToRemote(remote, "feature/a", { "elsewhere.txt": "1" }, "pushed from the laptop");
      // diverge locally: a second commit on top of the old tip
      const { path } = await ws.openBranch({ repo: "library-app", branch: "feature/a" });
      await writeFile(join(path, "mine.txt"), "1");
      await ws.commitBranch({ repo: "library-app", branch: "feature/a", message: "mine" });
      expect(await refusal(ws.pushBranch({ repo: "library-app", branch: "feature/a" }))).toMatchObject({ code: "conflict", reason: "non_fast_forward" });
      expect(git(remote.bare, "rev-parse", "refs/heads/feature/a")).toBe(remoteTip);
      expect((await log()).at(-1)).toMatchObject({ result: "refused", reason: "non_fast_forward" });
    });

    it("refuses a plain commit that touches .github/ and names the commit", async () => {
      const path = await branchWithCommit("feature/a");
      await mkdir(join(path, ".github", "workflows"), { recursive: true });
      await writeFile(join(path, ".github", "workflows", "ci.yml"), "on: push\n");
      await ws.commitBranch({ repo: "library-app", branch: "feature/a", message: "ci" });
      const bad = git(path, "rev-parse", "--short", "HEAD");
      const res = await refusal(ws.pushBranch({ repo: "library-app", branch: "feature/a" }));
      expect(res).toMatchObject({ code: "invalid_state", reason: "github_changes" });
      expect(res.message).toContain(bad);
      expect(git(remote.bare, "branch", "--list", "feature/a")).toBe("");
      expect((await log()).at(-1)).toMatchObject({ result: "refused", reason: "github_changes" });
    });

    it("pushes a merge of origin/main after main changed .github/ (review round 1: --cc, not -m)", async () => {
      const path = await branchWithCommit("feature/a", "a.txt");
      await pushToRemote(remote, "main", { ".github/workflows/ci.yml": "on: push\n" }, "ci on main");
      await ws.listRepos({ repo: "library-app", fetch: true });
      git(path, "merge", "--no-ff", "-m", "merge main", "origin/main");
      expect(git(path, "rev-list", "--merges", "--count", "HEAD")).toBe("1");
      expect((await ws.pushBranch({ repo: "library-app", branch: "feature/a" })).result).toBe("pushed");
    });

    it("refuses a merge commit whose own result differs from all parents under .github/", async () => {
      const path = await branchWithCommit("feature/a", "a.txt");
      git(path, "checkout", "-q", "-b", "side");
      await writeFile(join(path, "side.txt"), "1");
      git(path, "add", "-A");
      git(path, "commit", "-m", "side work");
      git(path, "checkout", "-q", "feature/a");
      git(path, "merge", "--no-ff", "--no-commit", "side");
      await mkdir(join(path, ".github"), { recursive: true });
      await writeFile(join(path, ".github", "CODEOWNERS"), "* @x\n");
      git(path, "add", "-A");
      git(path, "commit", "-m", "merge side");
      expect(git(path, "rev-list", "--merges", "--count", "HEAD")).toBe("1");
      expect(await refusal(ws.pushBranch({ repo: "library-app", branch: "feature/a" }))).toMatchObject({ code: "invalid_state", reason: "github_changes" });
    });

    it("refuses a root commit that adds .github/", async () => {
      const path = await branchWithCommit("feature/a");
      git(path, "checkout", "-q", "--orphan", "orphaned");
      git(path, "rm", "-rf", "-q", ".");
      await mkdir(join(path, ".github"), { recursive: true });
      await writeFile(join(path, ".github", "x.yml"), "x\n");
      git(path, "add", "-A");
      git(path, "commit", "-m", "root");
      expect(await refusal(ws.pushBranch({ repo: "library-app", branch: "orphaned" }))).toMatchObject({ code: "invalid_state", reason: "github_changes" });
    });

    it("lets a commit touching a folder merely named like .github through", async () => {
      const path = await branchWithCommit("feature/a");
      await mkdir(join(path, "docs", ".github-notes"), { recursive: true });
      await writeFile(join(path, "docs", ".github-notes", "n.md"), "x\n");
      await ws.commitBranch({ repo: "library-app", branch: "feature/a", message: "notes" });
      expect((await ws.pushBranch({ repo: "library-app", branch: "feature/a" })).result).toBe("pushed");
    });

    it("refuses an invalid branch name and an unknown repository", async () => {
      expect(await refusal(ws.pushBranch({ repo: "library-app", branch: "--all" }))).toMatchObject({ code: "validation_failed", reason: "invalid_branch" });
      expect(await refusal(ws.pushBranch({ repo: "nope", branch: "x" }))).toMatchObject({ code: "not_found", reason: "repo_not_found" });
    });
  });

  describe("failures", () => {
    it("surfaces a server rejection as git_error / git_failed, redacted, and logs it as failed", async () => {
      await branchWithCommit("feature/a");
      const hook = join(remote.bare, "hooks", "pre-receive");
      await writeFile(hook, "#!/bin/sh\necho 'rejected by https://user:topsecret@example.com/policy' >&2\nexit 1\n");
      await chmod(hook, 0o755);
      const res = await refusal(ws.pushBranch({ repo: "library-app", branch: "feature/a" }));
      expect(res).toMatchObject({ code: "git_error", reason: "git_failed" });
      expect(res.message).not.toContain("topsecret");
      const last = (await log()).at(-1)!;
      expect(last).toMatchObject({ result: "failed", reason: "git_failed" });
      expect(JSON.stringify(last)).not.toContain("topsecret");
    });

    it("treats a failing fetch before the push as fatal", async () => {
      await branchWithCommit("feature/a");
      await rename(remote.bare, `${remote.bare}.moved`);
      expect(await refusal(ws.pushBranch({ repo: "library-app", branch: "feature/a" }))).toMatchObject({ code: "git_error", reason: "git_failed" });
      expect((await log()).at(-1)).toMatchObject({ result: "failed" });
    });

    it("pushes nothing when the push log cannot be opened (io_error / push_log_unwritable)", async () => {
      await branchWithCommit("feature/a");
      await mkdir(join(fx.home, "push-log.jsonl"));
      expect(await refusal(ws.pushBranch({ repo: "library-app", branch: "feature/a" }))).toMatchObject({ code: "io_error", reason: "push_log_unwritable" });
      expect(git(remote.bare, "branch", "--list", "feature/a")).toBe("");
    });
  });

  it("pushes nothing when ARTISIGN_HOME is a regular file (push_log_unwritable on every OS)", async () => {
    await branchWithCommit("feature/a");
    const file = join(fx.scripts, "not-a-folder");
    await writeFile(file, "x");
    process.env.ARTISIGN_HOME = file;
    expect(await refusal(ws.pushBranch({ repo: "library-app", branch: "feature/a" }))).toMatchObject({ code: "io_error", reason: "push_log_unwritable" });
    expect(git(remote.bare, "branch", "--list", "feature/a")).toBe("");
  });

  it("appends one line per attempt, never rewrites earlier ones, and stores no user info", async () => {
    await branchWithCommit("feature/a");
    git(bare, "remote", "set-url", "--push", "origin", remote.url);
    await ws.pushBranch({ repo: "library-app", branch: "feature/a" });
    const first = (await readFile(join(fx.home, "push-log.jsonl"), "utf-8")).split("\n")[0];
    await refusal(ws.pushBranch({ repo: "library-app", branch: "main" }));
    await ws.pushBranch({ repo: "library-app", branch: "feature/a" });
    const lines = (await readFile(join(fx.home, "push-log.jsonl"), "utf-8")).trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(first);
    expect(lines.map((l) => (JSON.parse(l) as LogLine).result)).toEqual(["pushed", "refused", "up_to_date"]);
  });
});
