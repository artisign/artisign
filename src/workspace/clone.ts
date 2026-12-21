import { lstat, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { ToolError } from "../tools/types.js";
import { discoverProjects, defaultBranch, ensureDir, fetchRemote, git, serialise, usableRoot, type Env, type Repo } from "./core.js";
import { ensureWorktree } from "./branch.js";
import type { CloneRepoResult, WorkspaceCallContext } from "./types.js";
import { deriveRepoName, validateCloneUrl, validateRepoName } from "./url.js";
import { redactUserinfo } from "./redact.js";

const repoExists = (name: string): ToolError => new ToolError("conflict", `"${name}" already exists in the workspace`, "repo_exists");

export async function cloneRepo(env: Env, input: { url: string; name?: string }, ctx?: WorkspaceCallContext): Promise<CloneRepoResult> {
  validateCloneUrl(input.url, env.seam.allowLocalRemotes === true);
  const name = input.name ?? deriveRepoName(input.url);
  validateRepoName(name);
  await usableRoot(env);
  await ensureDir(env.root.path);
  const root = await usableRoot(env);
  const dir = join(root, name);
  if (await lstat(dir).then(() => true, () => false)) throw repoExists(name);

  return serialise(dir, async () => {
    try {
      await mkdir(dir);
    } catch {
      throw repoExists(name);
    }
    const bare = join(dir, ".bare");
    const repo: Repo = { name, dir, bare, gitDir: bare, key: dir, external: false };
    try {
      await git(env, ["init", "--bare", repo.bare], { cwd: dir });
      await git(env, ["remote", "add", "origin", "--", input.url], { cwd: repo.bare });
      await fetchRemote(env, repo.bare, true);
      const branch = await defaultBranch(env, repo.bare);
      if (branch === null) {
        throw new ToolError("invalid_state", "the remote has no commits (or no default branch) — push a first commit, then clone", "empty_repository");
      }
      const ensured = await ensureWorktree(env, repo, branch, false, undefined);
      return {
        repo: name,
        url: redactUserinfo(input.url),
        default_branch: branch,
        worktree: { branch, path: ensured.path, projects: await discoverProjects(env, ensured.path, ctx) },
      };
    } catch (err) {
      await rm(dir, { recursive: true, force: true });
      throw err;
    }
  });
}
