import { redactUserinfo } from "./redact.js";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { isAbsolute } from "node:path";
import { ToolError } from "../tools/types.js";
import {
  discoverProjects,
  exists,
  fetchRemote,
  git,
  hasRef,
  listWorktrees,
  resolveRepo,
  serialise,
  toToolError,
  validateBranch,
  type Env,
  type Repo,
} from "./core.js";
import { encodeBranch } from "./encode.js";
import type { OpenBranchResult, WorkspaceCallContext, WorkspaceWarning } from "./types.js";

type Ensured = { path: string; created_branch: boolean; created_worktree: boolean };

async function assertFolderFree(repo: Repo, folder: string): Promise<string> {
  const taken = (await readdir(repo.dir)).some((entry) => entry.toLowerCase() === folder.toLowerCase());
  if (taken) throw new ToolError("conflict", `the folder ${folder} already exists in ${repo.name} and is not that branch's worktree`, "folder_exists");
  return join(repo.dir, folder);
}

async function resolveBase(env: Env, repo: Repo, base: string | undefined): Promise<string> {
  const sha =
    base === undefined
      ? await hasRef(env, repo.bare, "refs/remotes/origin/HEAD")
      : ((await hasRef(env, repo.bare, `refs/heads/${base}`)) ?? (await hasRef(env, repo.bare, `refs/remotes/origin/${base}`)));
  if (sha === null) {
    throw new ToolError("not_found", base === undefined ? "the remote's default branch is unknown — nothing to start from" : `base "${redactUserinfo(base ?? "")}" is neither a local nor a remote branch`, "base_not_found");
  }
  return sha;
}

/** The worktree of `branch`, created when it is not open yet (ADR-015 §6 steps 2 to 5). The caller holds the repository's queue. */
export async function ensureWorktree(env: Env, repo: Repo, branch: string, create: boolean, base: string | undefined): Promise<Ensured> {
  const open = (await listWorktrees(env, repo.bare)).find((w) => w.branch === branch);
  if (open) {
    if (await exists(open.path)) return { path: open.path, created_branch: false, created_worktree: false };
    await git(env, ["worktree", "prune"], { cwd: repo.bare });
  }

  const local = await hasRef(env, repo.bare, `refs/heads/${branch}`);
  const remote = await hasRef(env, repo.bare, `refs/remotes/origin/${branch}`);
  const folder = encodeBranch(branch);

  if (create) {
    if (local !== null || remote !== null) throw new ToolError("conflict", `branch "${redactUserinfo(branch)}" already exists`, "branch_exists");
    const start = await resolveBase(env, repo, base);
    const path = await assertFolderFree(repo, folder);
    await git(env, ["worktree", "add", "--no-track", "-b", branch, path, start], { cwd: repo.bare });
    return { path, created_branch: true, created_worktree: true };
  }
  if (local !== null) {
    const path = await assertFolderFree(repo, folder);
    await git(env, ["worktree", "add", path, branch], { cwd: repo.bare });
    return { path, created_branch: false, created_worktree: true };
  }
  if (remote !== null) {
    const path = await assertFolderFree(repo, folder);
    await git(env, ["worktree", "add", "--track", "-b", branch, path, `origin/${branch}`], { cwd: repo.bare });
    return { path, created_branch: false, created_worktree: true };
  }
  throw new ToolError("not_found", `branch "${redactUserinfo(branch)}" exists neither locally nor on origin`, "branch_not_found");
}

export async function openBranch(
  env: Env,
  input: { repo: string; branch: string; create?: boolean; base?: string },
  ctx?: WorkspaceCallContext,
): Promise<OpenBranchResult> {
  // An absolute repo is an external repository id; it can never name a workspace repository (ADR-016 §3). Refused before any git call.
  if (isAbsolute(input.repo)) {
    throw new ToolError("validation_failed", "artisign does not create branches or worktrees in an external repository — check the branch out with git", "external_repo");
  }
  const repo = await resolveRepo(env, input.repo);
  await validateBranch(env, input.branch);
  if (input.base !== undefined && input.create !== true) {
    throw new ToolError("validation_failed", "base is only allowed together with create: true");
  }
  return serialise(repo.key, async () => {
    const warnings: WorkspaceWarning[] = [];
    try {
      await fetchRemote(env, repo.bare);
    } catch (err) {
      const failure = toToolError(err);
      if (!(failure instanceof ToolError) || failure.code !== "git_error") throw failure;
      warnings.push({ kind: "fetch_failed", message: failure.message });
    }
    const ensured = await ensureWorktree(env, repo, input.branch, input.create === true, input.base);
    return {
      repo: repo.name,
      branch: input.branch,
      path: ensured.path,
      created_branch: ensured.created_branch,
      created_worktree: ensured.created_worktree,
      projects: await discoverProjects(env, ensured.path, ctx),
      warnings,
    };
  });
}

