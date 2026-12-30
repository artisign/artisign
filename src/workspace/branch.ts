import { redactUserinfo } from "./redact.js";
import { lstat, mkdir, readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ToolError } from "../tools/types.js";
import {
  assertOriginSupported,
  discoverProjects,
  exists,
  fetchRemote,
  git,
  gitProbe,
  hasRef,
  listWorktrees,
  resolveRepo,
  serialise,
  toToolError,
  transportFlags,
  usableRoot,
  validateBranch,
  type Env,
  type Repo,
} from "./core.js";
import { encodeBranch } from "./encode.js";
import { externalDir } from "./locate.js";
import { isWithin, pathIdentity } from "../store/paths.js";
import type { OpenBranchResult, WorkspaceCallContext, WorkspaceWarning } from "./types.js";

type Ensured = { path: string; created_branch: boolean; created_worktree: boolean };

/** `owner` names the repository of a workspace folder; without it the message names the folder by its full path. */
async function assertFolderFree(parent: string, folder: string, owner?: string): Promise<string> {
  const taken = (await readdir(parent)).some((entry) => entry.toLowerCase() === folder.toLowerCase());
  const path = join(parent, folder);
  if (taken) {
    const where = owner === undefined ? `${path} already exists` : `${folder} already exists in ${owner}`;
    throw new ToolError("conflict", `the folder ${where} and is not that branch's worktree`, "folder_exists");
  }
  return path;
}

/** A branch found nowhere; after a fetch that failed or was refused, nothing is known about origin. */
function branchNotFound(branch: string, warnings: WorkspaceWarning[]): ToolError {
  const name = redactUserinfo(branch);
  const unread = warnings.find((w) => w.kind === "fetch_failed");
  const message = unread ? `branch "${name}" is not known locally, and origin could not be read: ${unread.message}` : `branch "${name}" exists neither locally nor on origin`;
  return new ToolError("not_found", message, "branch_not_found");
}

async function resolveBase(env: Env, repo: Repo, base: string | undefined): Promise<string> {
  const sha =
    base === undefined
      ? await hasRef(env, repo.bare, "refs/remotes/origin/HEAD")
      : ((await hasRef(env, repo.bare, `refs/heads/${base}`)) ?? (await hasRef(env, repo.bare, `refs/remotes/origin/${base}`)));
  if (sha === null) {
    throw new ToolError("not_found", base === undefined ? "the remote's default branch is unknown — nothing to start from, pass a base" : `base "${redactUserinfo(base ?? "")}" is neither a local nor a remote branch`, "base_not_found");
  }
  return sha;
}

/** The worktree of `branch`, created when it is not open yet (ADR-015 §6 steps 2 to 5). The caller holds the repository's queue. */
export async function ensureWorktree(env: Env, repo: Repo, branch: string, create: boolean, base: string | undefined, warnings: WorkspaceWarning[] = []): Promise<Ensured> {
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
    const path = await assertFolderFree(repo.dir, folder, repo.name);
    await git(env, ["worktree", "add", "--no-track", "-b", branch, path, start], { cwd: repo.bare });
    return { path, created_branch: true, created_worktree: true };
  }
  if (local !== null) {
    const path = await assertFolderFree(repo.dir, folder, repo.name);
    await git(env, ["worktree", "add", path, branch], { cwd: repo.bare });
    return { path, created_branch: false, created_worktree: true };
  }
  if (remote !== null) {
    const path = await assertFolderFree(repo.dir, folder, repo.name);
    await git(env, ["worktree", "add", "--track", "-b", branch, path, `origin/${branch}`], { cwd: repo.bare });
    return { path, created_branch: false, created_worktree: true };
  }
  throw branchNotFound(branch, warnings);
}

/** The real path of a path that need not exist: that of its nearest existing ancestor, plus the rest. */
async function realPathOf(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(await realPathOf(parent), basename(path));
  }
}

/** Creates `path` unless it is there; anything but a real directory in its place (a symlink too) is a conflict. */
async function ensureRealDir(path: string): Promise<void> {
  await mkdir(path).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "EEXIST") throw err;
  });
  if (!(await lstat(path)).isDirectory()) {
    throw new ToolError("conflict", `${path} is not a folder, so no worktree can be created below it`, "folder_exists");
  }
}

/** `_external/<name>-<hash>/` below the workspace root, both created on demand (ADR-018 §1). */
async function ensureExternalDir(env: Env, id: string): Promise<string> {
  try {
    await mkdir(env.root.path, { recursive: true });
  } catch {
    throw new ToolError("invalid_state", `workspace root ${env.root.path} is not usable: it cannot be created`, "workspace_root_invalid");
  }
  const root = await realpath(env.root.path);
  const dir = externalDir(root, id);
  await ensureRealDir(dirname(dir));
  await ensureRealDir(dir);
  if (!isWithin(root, await realpath(dir))) throw new ToolError("conflict", `${dir} lies outside the workspace root`, "folder_exists");
  return dir;
}

/** The lines of a file git may or may not have written; any other failure to read it is an error. */
async function linesOf(path: string): Promise<string[]> {
  try {
    return (await readFile(path, "utf-8")).split("\n").map((line) => line.trim());
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw err;
  }
}

/**
 * Whether a rebase or bisect of any worktree holds `branch`. The worktree listing shows such a worktree as detached,
 * and `worktree add --force` would not stop at it.
 */
async function heldByOperation(gitDir: string, branch: string): Promise<boolean> {
  const linked = await readdir(join(gitDir, "worktrees")).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
  const ref = `refs/heads/${branch}`;
  for (const dir of [gitDir, ...linked.map((name) => join(gitDir, "worktrees", name))]) {
    for (const file of ["rebase-merge/head-name", "rebase-apply/head-name", "rebase-merge/update-refs"]) {
      if ((await linesOf(join(dir, file))).includes(ref)) return true;
    }
    if ((await linesOf(join(dir, "BISECT_START")))[0] === branch) return true;
  }
  return false;
}

/**
 * A local branch for an origin-only one, made before its worktree: it keeps its upstream when the checkout fails and
 * the next call continues from it. An upstream already configured under that name is left as it is.
 */
async function createTrackingBranch(env: Env, repo: Repo, branch: string, sha: string): Promise<void> {
  await git(env, ["-c", "core.hooksPath=/dev/null", "branch", "--no-track", branch, sha], { cwd: repo.bare });
  for (const key of ["remote", "merge"]) {
    if ((await gitProbe(env, ["config", "--get", `branch.${branch}.${key}`], { cwd: repo.bare })) !== null) return;
  }
  // Written by hand: `--track` fails in a bare repository without a fetch refspec of its own.
  await git(env, ["config", `branch.${branch}.remote`, "origin"], { cwd: repo.bare });
  await git(env, ["config", `branch.${branch}.merge`, `refs/heads/${branch}`], { cwd: repo.bare });
}

/** What artisign may ask of an external repository's origin (ADR-018 §2): `refused` carries the reason. */
async function originState(env: Env, repo: Repo): Promise<{ state: "none" | "ok" } | { state: "refused"; message: string }> {
  if (!(await git(env, ["remote"], { cwd: repo.bare })).split("\n").includes("origin")) return { state: "none" };
  try {
    await assertOriginSupported(env, repo);
    return { state: "ok" };
  } catch (err) {
    if (!(err instanceof ToolError) || err.reason !== "origin_unsupported") throw err;
    return { state: "refused", message: err.message };
  }
}

/**
 * `open_branch` on an external repository (ADR-018 §2): the worktree goes below the workspace root, and the human's
 * checkout is never switched, pruned or written to. The caller holds the repository's queue.
 */
async function openExternal(env: Env, repo: Repo, branch: string, create: boolean, base: string | undefined, warnings: WorkspaceWarning[]): Promise<Ensured & { env: Env }> {
  const origin = await originState(env, repo);
  // Without a checked origin, no git call may contact a remote, not even to fetch a missing object.
  const net: Env = origin.state === "ok" ? env : { ...env, localOnly: true };
  const root = await realPathOf(await usableRoot(env));
  const target = join(externalDir(root, repo.name), encodeBranch(branch));

  const worktrees = await listWorktrees(net, repo.bare);
  const holding = worktrees.filter((w) => w.branch === branch);
  let force = false;
  for (const worktree of holding) {
    if (await exists(worktree.path)) {
      if (create) break;
      return { path: worktree.path, created_branch: false, created_worktree: false, env: net };
    }
  }
  for (const worktree of holding) {
    if (await exists(worktree.path)) continue;
    if (pathIdentity(await realPathOf(worktree.path)) !== pathIdentity(target)) {
      throw new ToolError("conflict", `branch "${redactUserinfo(branch)}" is checked out at ${worktree.path}, whose folder is missing`, "branch_checked_out");
    }
  }
  // `--force` only to fill the target again for the branch its stale entry already holds.
  for (const worktree of worktrees) {
    if ((await exists(worktree.path)) || pathIdentity(await realPathOf(worktree.path)) !== pathIdentity(target)) continue;
    if (worktree.branch !== branch) {
      const held = worktree.branch === null ? "a detached HEAD" : `branch "${redactUserinfo(worktree.branch)}"`;
      throw new ToolError("conflict", `the folder ${worktree.path} is missing but still registered in git for ${held} — remove that stale entry with git (git worktree remove)`, "branch_checked_out");
    }
    force = true;
  }
  // Forced, git no longer refuses a branch that is in use elsewhere.
  if (force && (await heldByOperation(repo.gitDir, branch))) {
    throw new ToolError("conflict", `branch "${redactUserinfo(branch)}" is in use by a rebase or bisect in another worktree — finish it first`, "branch_checked_out");
  }
  for (const worktree of worktrees) {
    if (isWithin(await realPathOf(worktree.path), root)) {
      throw new ToolError("invalid_state", `workspace root ${root} lies inside the repository's worktree ${worktree.path}`, "workspace_root_invalid");
    }
  }

  let local = await hasRef(net, repo.bare, `refs/heads/${branch}`);
  if (create || local === null) {
    if (origin.state === "refused") warnings.push({ kind: "fetch_failed", message: origin.message });
    if (origin.state === "ok") {
      try {
        await fetchRemote(env, repo.bare, false, true);
      } catch (err) {
        const failure = toToolError(err);
        if (!(failure instanceof ToolError) || failure.code !== "git_error") throw failure;
        warnings.push({ kind: "fetch_failed", message: failure.message });
      }
      local = await hasRef(net, repo.bare, `refs/heads/${branch}`);
    }
  }
  const remote = await hasRef(net, repo.bare, `refs/remotes/origin/${branch}`);

  let args: (path: string) => string[];
  if (create) {
    if (local !== null || remote !== null || holding.length > 0) throw new ToolError("conflict", `branch "${redactUserinfo(branch)}" already exists`, "branch_exists");
    const start = await resolveBase(net, repo, base);
    args = (path) => ["--no-track", "-b", branch, path, start];
  } else if (local !== null) {
    args = (path) => [path, branch];
  } else if (remote !== null) {
    args = (path) => [path, branch];
  } else {
    throw branchNotFound(branch, warnings);
  }

  const path = await assertFolderFree(await ensureExternalDir(env, repo.name), basename(target));
  if (!create && local === null && remote !== null) await createTrackingBranch(net, repo, branch, remote);
  // Hooks of the hooks folder and core.hooksPath are off: they are written for the human's checkout, and a failing post-checkout would look like a failed call.
  await git(net, [...transportFlags(env), "-c", "core.hooksPath=/dev/null", "worktree", "add", ...(force ? ["--force"] : []), ...args(path)], { cwd: repo.bare });
  return { path, created_branch: create, created_worktree: true, env: net };
}

export async function openBranch(
  env: Env,
  input: { repo: string; branch: string; create?: boolean; base?: string },
  ctx?: WorkspaceCallContext,
): Promise<OpenBranchResult> {
  const repo = await resolveRepo(env, input.repo, ctx);
  await validateBranch(env, input.branch);
  if (input.base !== undefined && input.create !== true) {
    throw new ToolError("validation_failed", "base is only allowed together with create: true");
  }
  return serialise(repo.key, async () => {
    const warnings: WorkspaceWarning[] = [];
    let ensured: Ensured;
    let readEnv = env;
    if (repo.external) {
      const opened = await openExternal(env, repo, input.branch, input.create === true, input.base, warnings);
      ensured = opened;
      readEnv = opened.env;
    } else {
      try {
        await fetchRemote(env, repo.bare);
      } catch (err) {
        const failure = toToolError(err);
        if (!(failure instanceof ToolError) || failure.code !== "git_error") throw failure;
        warnings.push({ kind: "fetch_failed", message: failure.message });
      }
      ensured = await ensureWorktree(env, repo, input.branch, input.create === true, input.base, warnings);
    }
    return {
      repo: repo.name,
      branch: input.branch,
      path: ensured.path,
      created_branch: ensured.created_branch,
      created_worktree: ensured.created_worktree,
      projects: await discoverProjects(readEnv, ensured.path, ctx),
      warnings,
    };
  });
}
