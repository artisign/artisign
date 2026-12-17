import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Workspace } from "./index.js";
import { createRemote, git, newWorkspace, refusal, setupWorkspaceFixture, type WorkspaceFixture } from "./test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

describe("use case commit-branch (ADR-015 §8)", () => {
  let fx: WorkspaceFixture;
  let ws: Workspace;
  let wt: string;
  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    ws = await newWorkspace();
    const remote = await createRemote(fx, "library-app", { "design/artisign.json": "{}\n", "README.md": "x\n" });
    await ws.cloneRepo({ url: remote.url });
    wt = (await ws.openBranch({ repo: "library-app", branch: "feature/loan-reminders", create: true })).path;
  });
  afterEach(() => fx.cleanup());

  it("commits every change of a nested project, including new files, with the given message", async () => {
    await mkdir(join(wt, "design", "screens"), { recursive: true });
    await writeFile(join(wt, "design", "screens", "home.html"), "<div></div>");
    await writeFile(join(wt, "design", "artisign.json"), '{"name":"x"}\n');
    const res = await ws.commitBranch({ repo: "library-app", branch: "feature/loan-reminders", message: "docs: screens for loan reminders" });
    expect(res.repo).toBe("library-app");
    expect(res.branch).toBe("feature/loan-reminders");
    expect(res.sha).toBe(git(wt, "rev-parse", "HEAD"));
    expect([...res.files].sort()).toEqual(["design/artisign.json", "design/screens/home.html"]);
    expect(git(wt, "log", "-1", "--format=%s")).toBe("docs: screens for loan reminders");
    expect(git(wt, "status", "--porcelain")).toBe("");
  });

  it("makes the branch one commit ahead of its remote", async () => {
    await writeFile(join(wt, "a.txt"), "1");
    await ws.commitBranch({ repo: "library-app", branch: "feature/loan-reminders", message: "a" });
    const [repo] = (await ws.listRepos({ repo: "library-app" })).repos;
    expect(repo!.branches!.find((b) => b.branch === "feature/loan-reminders")).toMatchObject({ ahead: 1 });
  });

  it("answers nothing_to_commit without an empty commit (nothing-to-commit branch)", async () => {
    const before = git(wt, "rev-parse", "HEAD");
    const res = await ws.commitBranch({ repo: "library-app", branch: "feature/loan-reminders", message: "noop" });
    expect(res).toMatchObject({ sha: null, skipped_reason: "nothing_to_commit" });
    expect(git(wt, "rev-parse", "HEAD")).toBe(before);
  });

  it("leaves approvals.jsonl out of the commit, at any depth", async () => {
    await writeFile(join(wt, "design", "approvals.jsonl"), "{}\n");
    await writeFile(join(wt, "approvals.jsonl"), "{}\n");
    await writeFile(join(wt, "design", "real.txt"), "1");
    const res = await ws.commitBranch({ repo: "library-app", branch: "feature/loan-reminders", message: "m" });
    expect(res.files).toEqual(["design/real.txt"]);
    expect(git(wt, "status", "--porcelain").split("\n").sort()).toEqual(["?? approvals.jsonl", "?? design/approvals.jsonl"]);
  });

  it("never commits an approvals.jsonl that was staged by hand (fix, review round 1)", async () => {
    await writeFile(join(wt, "design", "approvals.jsonl"), "{}\n");
    await writeFile(join(wt, "design", "real.txt"), "1");
    git(wt, "add", "design/approvals.jsonl");
    const res = await ws.commitBranch({ repo: "library-app", branch: "feature/loan-reminders", message: "m" });
    expect(res.files).toEqual(["design/real.txt"]);
    expect(git(wt, "show", "--name-only", "--format=", "HEAD")).toBe("design/real.txt");
    expect(git(wt, "status", "--porcelain")).toBe("?? design/approvals.jsonl");
  });

  it("keeps a tracked approvals.jsonl out of the commit when it was changed and staged by hand", async () => {
    await writeFile(join(wt, "design", "approvals.jsonl"), "one\n");
    git(wt, "add", "design/approvals.jsonl");
    git(wt, "commit", "-m", "track approvals");
    await writeFile(join(wt, "design", "approvals.jsonl"), "two\n");
    git(wt, "add", "design/approvals.jsonl");
    expect(await ws.commitBranch({ repo: "library-app", branch: "feature/loan-reminders", message: "m" })).toMatchObject({ sha: null, skipped_reason: "nothing_to_commit" });
  });

  it("commits nothing when only approvals.jsonl changed", async () => {
    await writeFile(join(wt, "design", "approvals.jsonl"), "{}\n");
    expect(await ws.commitBranch({ repo: "library-app", branch: "feature/loan-reminders", message: "m" })).toMatchObject({ sha: null, skipped_reason: "nothing_to_commit" });
  });

  it("refuses while a merge is unfinished and stages nothing (operation_in_progress)", async () => {
    await writeFile(join(wt, "a.txt"), "1");
    const mergeHead = git(wt, "rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD");
    await writeFile(mergeHead, `${git(wt, "rev-parse", "HEAD")}\n`);
    expect(await refusal(ws.commitBranch({ repo: "library-app", branch: "feature/loan-reminders", message: "m" }))).toMatchObject({
      code: "invalid_state",
      reason: "operation_in_progress",
    });
    expect(git(wt, "diff", "--cached", "--name-only")).toBe("");
  });

  it("refuses an empty message", async () => {
    await writeFile(join(wt, "a.txt"), "1");
    for (const message of ["", "   \n"]) {
      expect(await refusal(ws.commitBranch({ repo: "library-app", branch: "feature/loan-reminders", message }))).toMatchObject({ code: "validation_failed" });
    }
    expect(git(wt, "diff", "--cached", "--name-only")).toBe("");
  });

  it("reports a branch without a worktree as not_found / worktree_not_found", async () => {
    expect(await refusal(ws.commitBranch({ repo: "library-app", branch: "elsewhere", message: "m" }))).toMatchObject({ code: "not_found", reason: "worktree_not_found" });
  });

  it("reports an unknown repository and an invalid branch", async () => {
    expect(await refusal(ws.commitBranch({ repo: "nope", branch: "x", message: "m" }))).toMatchObject({ code: "not_found", reason: "repo_not_found" });
    expect(await refusal(ws.commitBranch({ repo: "library-app", branch: "-x", message: "m" }))).toMatchObject({ code: "validation_failed", reason: "invalid_branch" });
  });

  it("falls back to Artisign's identity when git has none", async () => {
    await writeFile(process.env.GIT_CONFIG_GLOBAL!, "[init]\n\tdefaultBranch = main\n[user]\n\tuseConfigOnly = true\n");
    await writeFile(join(wt, "a.txt"), "1");
    const res = await ws.commitBranch({ repo: "library-app", branch: "feature/loan-reminders", message: "m" });
    expect(res.sha).not.toBeNull();
    expect(git(wt, "log", "-1", "--format=%an <%ae>")).toBe("artisign <noreply@artisign.dev>");
  });
});
