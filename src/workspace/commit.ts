import { redactUserinfo } from "./redact.js";
import { ToolError } from "../tools/types.js";
import { FALLBACK_IDENTITY, operationInProgress } from "../store/git.js";
import { git, gitRaw, listWorktrees, resolveRepo, serialise, validateBranch, type Env } from "./core.js";
import type { CommitBranchResult, WorkspaceCallContext } from "./types.js";

async function commitWithFallback(env: Env, worktree: string, message: string): Promise<void> {
  try {
    await git(env, ["commit", "-m", message], { cwd: worktree });
  } catch (err) {
    // Git refused only for want of an identity: fill in the half it lacks, per call, never into any config.
    if (!(err instanceof ToolError) || !/identity unknown|unable to auto-detect/i.test(err.message)) throw err;
    const flags: string[] = [];
    for (const key of ["name", "email"] as const) {
      const configured = await git(env, ["config", `user.${key}`], { cwd: worktree }).catch(() => "");
      if (configured === "") flags.push("-c", `user.${key}=${FALLBACK_IDENTITY[key]}`);
    }
    await git(env, [...flags, "commit", "-m", message], { cwd: worktree });
  }
}

export async function commitBranch(env: Env, input: { repo: string; branch: string; message: string }, ctx?: WorkspaceCallContext): Promise<CommitBranchResult> {
  const repo = await resolveRepo(env, input.repo, ctx);
  await validateBranch(env, input.branch);
  if (input.message.trim() === "") throw new ToolError("validation_failed", "the commit message must not be empty");
  return serialise(repo.key, async () => {
    const worktree = (await listWorktrees(env, repo.bare)).find((w) => w.branch === input.branch);
    if (!worktree) throw new ToolError("not_found", `branch "${redactUserinfo(input.branch)}" is not checked out in a worktree${repo.external ? " — check it out with git" : " — call open_branch"}`, "worktree_not_found");
    if (await operationInProgress(worktree.path)) {
      throw new ToolError("invalid_state", "a merge, cherry-pick, revert, rebase or am is unfinished in this worktree", "operation_in_progress");
    }
    await git(env, ["add", "-A", "--", ".", ":(exclude,glob)**/approvals.jsonl"], { cwd: worktree.path });
    // A by-hand staged approvals.jsonl would otherwise ride along in the commit.
    await git(env, ["reset", "-q", "--", ":(glob)**/approvals.jsonl"], { cwd: worktree.path });
    const files = (await gitRaw(env, ["diff", "--cached", "--name-only", "-z"], { cwd: worktree.path })).split("\0").filter(Boolean);
    if (files.length === 0) return { repo: repo.name, branch: input.branch, sha: null, files: [], skipped_reason: "nothing_to_commit" };
    await commitWithFallback(env, worktree.path, input.message);
    return { repo: repo.name, branch: input.branch, sha: await git(env, ["rev-parse", "HEAD"], { cwd: worktree.path }), files };
  });
}
