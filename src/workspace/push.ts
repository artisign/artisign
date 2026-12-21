import { redactUserinfo } from "./redact.js";
import { ToolError } from "../tools/types.js";
import {
  assertOriginSupported,
  defaultBranch,
  fetchRemote,
  git,
  gitExitCode,
  gitProbe,
  hasRef,
  listWorktrees,
  redactedPushUrl,
  redactedUrl,
  resolveRepo,
  serialise,
  transportFlags,
  validateBranch,
  type Env,
} from "./core.js";
import { openPushLog, writePushLog, type PushLogLine } from "./push-log.js";
import type { PushBranchResult, WorkspaceCallContext, WorkspaceWarning } from "./types.js";

type Track = { repo: string | null; url: string | null; old: string | null; new: string | null; commits: number };

/** Every attempt appends exactly one line to the push log (ADR-015 §9); the log is opened first and a failure to open it stops the push. */
export async function pushBranch(env: Env, input: { repo: string; branch: string }, ctx?: WorkspaceCallContext): Promise<PushBranchResult> {
  const handle = await openPushLog();
  const track: Track = { repo: null, url: null, old: null, new: null, commits: 0 };
  const line: Omit<PushLogLine, "result"> = {
    at: new Date().toISOString(),
    source: ctx?.source ?? "agent",
    ...(ctx?.clientName ? { client: ctx.clientName } : {}),
    repo: redactUserinfo(input.repo),
    url: null,
    branch: redactUserinfo(input.branch),
    old: null,
    new: null,
    commits: 0,
  };
  let outcome: Pick<PushLogLine, "result" | "reason"> = { result: "failed" };
  try {
    const result = await attempt(env, input, track, ctx);
    outcome = { result: result.result };
    return result;
  } catch (err) {
    const toolError = err instanceof ToolError ? err : undefined;
    const failed = toolError === undefined || toolError.code === "git_error" || toolError.code === "io_error";
    outcome = { result: failed ? "failed" : "refused", ...(toolError?.reason ? { reason: toolError.reason } : {}) };
    throw err;
  } finally {
    await writePushLog(handle, { ...line, repo: track.repo ?? line.repo, url: track.url, old: track.old, new: track.new, commits: track.commits, ...outcome });
  }
}

async function attempt(env: Env, input: { repo: string; branch: string }, track: Track, ctx?: WorkspaceCallContext): Promise<PushBranchResult> {
  const repo = await resolveRepo(env, input.repo, ctx);
  track.repo = redactUserinfo(repo.name);
  const branch = input.branch;
  await validateBranch(env, branch);
  return serialise(repo.key, async () => {
    const ref = `refs/heads/${branch}`;
    const remoteRef = `refs/remotes/origin/${branch}`;
    track.url = repo.external ? await redactedPushUrl(env, repo) : await redactedUrl(env, repo.bare);
    track.new = await hasRef(env, repo.bare, ref);
    track.old = await hasRef(env, repo.bare, remoteRef);
    if (track.new === null) throw new ToolError("not_found", `branch "${redactUserinfo(branch)}" does not exist locally`, "branch_not_found");
    const protectedBranch = (): ToolError =>
      new ToolError("validation_failed", `"${redactUserinfo(branch)}" is a protected branch — create a new branch and push that`, "protected_branch");
    if (branch === "main" || branch === "master") throw protectedBranch();

    await assertOriginSupported(env, repo);
    await fetchRemote(env, repo.bare, false, repo.external);
    track.old = await hasRef(env, repo.bare, remoteRef);
    const base = await defaultBranch(env, repo.bare);
    if (base === null) throw new ToolError("invalid_state", "the remote's default branch cannot be determined, so nothing is pushed", "default_branch_unknown");
    if (base === branch) throw protectedBranch();

    if (track.old !== null && (await gitExitCode(env, ["merge-base", "--is-ancestor", remoteRef, ref], { cwd: repo.bare })) !== 0) {
      throw new ToolError("conflict", `origin/${redactUserinfo(branch)} has commits this branch does not have — nothing is forced`, "non_fast_forward");
    }

    const commits = (await git(env, ["rev-list", ref, "--not", "--remotes=origin"], { cwd: repo.bare })).split("\n").filter(Boolean);
    track.commits = commits.length;
    if (commits.length === 0 && track.old === track.new) return { repo: repo.name, branch, result: "up_to_date", old: track.old, new: track.new, commits: 0, warnings: [] };

    for (const commit of commits) {
      const touched = await git(env, ["diff-tree", "--cc", "--root", "-r", "--name-only", "--no-commit-id", commit, "--", ".github"], { cwd: repo.bare });
      if (touched !== "") {
        throw new ToolError("invalid_state", `commit ${commit.slice(0, 7)} changes ${touched.split("\n")[0]} — commits touching .github/ are not pushed`, "github_changes");
      }
    }

    await git(
      env,
      [...transportFlags(env), "-c", "push.followTags=false", "push", "--porcelain", "--set-upstream", "origin", `${ref}:${ref}`],
      { cwd: repo.bare },
    );

    const warnings: WorkspaceWarning[] = [];
    const worktree = (await listWorktrees(env, repo.bare)).find((w) => w.branch === branch);
    const status = worktree ? await gitProbe(env, ["status", "--porcelain"], { cwd: worktree.path }) : null;
    if (status !== null && status !== "") {
      const changes = status.split("\n").filter(Boolean).length;
      warnings.push({ kind: "uncommitted_changes", message: `the worktree has ${changes} uncommitted ${changes === 1 ? "change" : "changes"}; a push carries commits only` });
    }
    return { repo: repo.name, branch, result: "pushed", old: track.old, new: track.new, commits: commits.length, warnings };
  });
}
