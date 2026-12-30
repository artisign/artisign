import { access, lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { CONFIG_FILENAME } from "../init/artisign-config.js";
import { ToolError } from "../tools/types.js";
import { GitFailure, runGit } from "./git-run.js";
import { isReadCommand, withReadSlot } from "./limit.js";
import { redactUserinfo } from "./redact.js";
import type { WorkspaceRoot } from "./root.js";
import type { WorkspaceCallContext, WorkspaceProject, WorkspaceTestSeam } from "./types.js";
import { isDetectedExternal } from "./locate.js";
import { validateCloneUrl, validateRepoName } from "./url.js";

/** What one workspace service holds: the root resolved at creation and the test seam (empty in production). */
/** `localOnly`: no git call made with it may contact a remote. */
export type Env = { root: WorkspaceRoot; seam: WorkspaceTestSeam; localOnly?: boolean };

const TIMEOUT_MS = 120_000;
const CLONE_TIMEOUT_MS = 600_000;
const KILL_GRACE_MS = 5_000;

export const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

export async function realOrSelf(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

/** The first line of what git said, past the progress line `worktree add` writes before its error. */
function firstLine(text: string): string {
  return text.trim().split("\n").find((line) => !line.startsWith("Preparing worktree (")) ?? "";
}

/** A git failure as the tool error callers see: first stderr line only (progress skipped), user info redacted. */
export function toToolError(err: unknown): unknown {
  if (!(err instanceof GitFailure)) return err;
  if (err.timedOut) return new ToolError("git_error", "git did not finish in time and was stopped", "timeout");
  return new ToolError("git_error", redactUserinfo(firstLine(err.stderr) || err.message), "git_failed");
}

type CallOptions = { cwd?: string; timeoutMs?: number; clone?: boolean; maxStdoutBytes?: number; okCodes?: number[] };

function run(env: Env, args: string[], options: CallOptions): Promise<{ stdout: string; stderr: string; truncated: boolean }> {
  const seam = env.seam;
  const spawn = (): ReturnType<typeof runGit> => runGit(args, {
    cwd: options.cwd,
    binary: seam.gitBinary ?? "git",
    timeoutMs: options.timeoutMs ?? (options.clone ? (seam.cloneTimeoutMs ?? CLONE_TIMEOUT_MS) : (seam.timeoutMs ?? TIMEOUT_MS)),
    killGraceMs: seam.killGraceMs ?? KILL_GRACE_MS,
    maxStdoutBytes: options.maxStdoutBytes,
    okCodes: options.okCodes,
    localOnly: env.localOnly,
  });
  // The time limit starts when git does, not while the call waits for a slot.
  return isReadCommand(args) ? withReadSlot(spawn) : spawn();
}

/** Trimmed stdout; a failure becomes a `git_error` ToolError. */
export async function git(env: Env, args: string[], options: CallOptions = {}): Promise<string> {
  try {
    return (await run(env, args, options)).stdout.trim();
  } catch (err) {
    throw toToolError(err);
  }
}

/** Untrimmed stdout (for `-z` output). */
export async function gitRaw(env: Env, args: string[], options: CallOptions = {}): Promise<string> {
  try {
    return (await run(env, args, options)).stdout;
  } catch (err) {
    throw toToolError(err);
  }
}

/** Untrimmed stdout read up to `maxStdoutBytes` (git is stopped past it); `truncated` says whether the cap was hit. */
export async function gitCapped(env: Env, args: string[], options: CallOptions & { maxStdoutBytes: number }): Promise<{ stdout: string; stderr: string; truncated: boolean }> {
  try {
    return await run(env, args, options);
  } catch (err) {
    throw toToolError(err);
  }
}

/** Trimmed stdout, or `null` when git says no — for questions whose answer may be "no" (`rev-parse --verify`). A timeout is still an error. */
export async function gitProbe(env: Env, args: string[], options: CallOptions = {}): Promise<string | null> {
  try {
    return (await run(env, args, options)).stdout.trim();
  } catch (err) {
    if (err instanceof GitFailure && err.timedOut) throw toToolError(err);
    return null;
  }
}

/** The exit code of a call whose non-zero code is an answer (`merge-base --is-ancestor`, `check-ref-format`). */
export async function gitExitCode(env: Env, args: string[], options: CallOptions = {}): Promise<number> {
  try {
    await run(env, args, options);
    return 0;
  } catch (err) {
    if (err instanceof GitFailure && !err.timedOut && err.code !== null && err.code !== 128) return err.code;
    throw toToolError(err);
  }
}

/** The merge-base of two commits; `null` when they share no history (exit 1). Every other failure is an error. */
export async function mergeBase(env: Env, a: string, b: string, cwd: string): Promise<string | null> {
  return (await git(env, ["merge-base", a, b], { cwd, okCodes: [1] })) || null;
}

/** Per-call `-c` flags of every call that talks to the remote (ADR-015 §3). */
export function transportFlags(env: Env): string[] {
  return [
    "-c",
    "protocol.allow=never",
    "-c",
    "protocol.https.allow=always",
    "-c",
    "protocol.ssh.allow=always",
    "-c",
    "submodule.recurse=false",
    ...(env.seam.allowLocalRemotes ? ["-c", "protocol.file.allow=always"] : []),
  ];
}

const queues = new Map<string, Promise<unknown>>();

/** Runs `fn` after every earlier call under the same `key` (a repository folder, or the common git dir of an external one) has settled; other keys run in parallel. */
export function serialise<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  queues.set(key, next);
  const clear = (): void => {
    if (queues.get(key) === next) queues.delete(key);
  };
  next.then(clear, clear);
  return next;
}

/** The root, with symlinks resolved when it exists; fails with `workspace_root_invalid` for an unusable setting. */
export async function usableRoot(env: Env): Promise<string> {
  if (!env.root.valid) {
    throw new ToolError("invalid_state", `workspace root ${env.root.path} is not usable: ${env.root.error ?? "invalid"}`, "workspace_root_invalid");
  }
  return realOrSelf(env.root.path);
}

export type Repo = {
  /** The id tools take and return as `repo`: the folder name, or the absolute identity path of an external repository. */
  name: string;
  /** The repository folder (workspace) or its identity path (external). */
  dir: string;
  /** The git cwd of every repository-level call: the bare directory, or the identity path of an external repository. */
  bare: string;
  /** The git directory holding refs and `FETCH_HEAD`. */
  gitDir: string;
  /** The per-repository queue key. */
  key: string;
  external: boolean;
};

/** A repository: a direct child of the root holding `.bare/HEAD`, or (absolute `repo`) an external repository currently detected from the Folders set. */
export async function resolveRepo(env: Env, name: string, ctx?: WorkspaceCallContext): Promise<Repo> {
  if (isAbsolute(name)) return resolveExternal(env, name, ctx);
  validateRepoName(name);
  const root = await usableRoot(env);
  const dir = join(root, name);
  const stat = await lstat(dir).catch(() => undefined);
  const bare = join(dir, ".bare");
  if (!stat?.isDirectory() || !(await exists(join(bare, "HEAD")))) {
    throw new ToolError("not_found", `no repository "${redactUserinfo(name)}" in the workspace — call list_repos`, "repo_not_found");
  }
  return { name, dir, bare, gitDir: bare, key: dir, external: false };
}

/** The git common directory of a repository (real path); the queue key of an external one. */
async function commonGitDir(env: Env, cwd: string): Promise<string> {
  const out = await gitProbe(env, ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd });
  return realOrSelf(out ? resolve(cwd, out) : cwd);
}

/** The `Repo` of a detected external repository. */
export async function externalRepo(env: Env, id: string): Promise<Repo> {
  const gitDir = await commonGitDir(env, id);
  return { name: id, dir: id, bare: id, gitDir, key: gitDir, external: true };
}

async function resolveExternal(env: Env, name: string, ctx?: WorkspaceCallContext): Promise<Repo> {
  const root = await usableRoot(env);
  const id = await realOrSelf(resolve(name));
  if (!(await isDetectedExternal(env, root, id, ctx))) throw new ToolError("not_found", `no repository "${redactUserinfo(name)}" in the workspace — call list_repos`, "repo_not_found");
  return externalRepo(env, id);
}

/** Every URL of `git remote get-url [--push] --all origin` (insteadOf rewrites applied), in git's order; `null` when the call fails or returns none. */
async function originUrls(env: Env, repo: Repo, push: boolean): Promise<string[] | null> {
  const out = await gitProbe(env, ["remote", "get-url", ...(push ? ["--push"] : []), "--all", "origin"], { cwd: repo.bare });
  const urls = (out ?? "").split("\n").filter(Boolean);
  return urls.length > 0 ? urls : null;
}

/** The push URLs of origin, redacted and space-separated in git's order (the push log's `url`); `null` when there is none. */
export async function redactedPushUrl(env: Env, repo: Repo): Promise<string | null> {
  const urls = await originUrls(env, repo, true);
  return urls ? urls.map(redactUserinfo).join(" ") : null;
}

/**
 * Before every network call on an external repository: both `get-url --all origin` and `get-url --push --all origin`
 * must succeed with at least one URL, and every URL of both must pass the clone URL rules (ADR-016 §3).
 */
export async function assertOriginSupported(env: Env, repo: Repo): Promise<void> {
  if (!repo.external) return;
  const lists = [await originUrls(env, repo, false), await originUrls(env, repo, true)];
  const refuse = (detail: string): never => {
    throw new ToolError("invalid_state", `the repository's origin ${detail} — nothing was fetched or pushed`, "origin_unsupported");
  };
  if (lists[0] === null || lists[1] === null) refuse("is missing");
  for (const url of lists.flat() as string[]) {
    try {
      validateCloneUrl(url, env.seam.allowLocalRemotes === true);
    } catch {
      refuse(`URL ${redactUserinfo(url)} is not an https or ssh URL without credentials`);
    }
  }
}

export type Worktree = { path: string; branch: string | null; /** git is still filling this worktree. */ initializing: boolean };

/** The branch-to-folder mapping, read from git and never from folder names; the bare entry is left out. */
export async function listWorktrees(env: Env, bare: string): Promise<Worktree[]> {
  const out = await git(env, ["worktree", "list", "--porcelain"], { cwd: bare });
  const result: Worktree[] = [];
  for (const block of out.split("\n\n")) {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    if (path === undefined || lines.includes("bare")) continue;
    const ref = lines.find((l) => l.startsWith("branch "))?.slice("branch ".length);
    const initializing = lines.includes("locked initializing");
    result.push({ path: resolve(path), branch: ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null, initializing });
  }
  return result;
}

/** The remote's default branch from `refs/remotes/origin/HEAD`, or `null`. */
export async function defaultBranch(env: Env, bare: string): Promise<string | null> {
  const ref = await gitProbe(env, ["symbolic-ref", "refs/remotes/origin/HEAD"], { cwd: bare });
  return ref?.startsWith("refs/remotes/origin/") ? ref.slice("refs/remotes/origin/".length) : null;
}

/** `git fetch --prune --no-tags origin`, then `remote set-head origin --auto` (a failing set-head only leaves the old default in place). */
export async function fetchRemote(env: Env, bare: string, clone = false, explicitRefspec = false): Promise<void> {
  // An external bare clone has no fetch refspec of its own; without one nothing lands in refs/remotes/origin.
  const refspec = explicitRefspec ? ["+refs/heads/*:refs/remotes/origin/*"] : [];
  await git(env, [...transportFlags(env), "fetch", "--prune", "--no-tags", "--no-recurse-submodules", "origin", ...refspec], { cwd: bare, clone });
  await gitProbe(env, [...transportFlags(env), "remote", "set-head", "origin", "--auto"], { cwd: bare });
}

export async function redactedUrl(env: Env, bare: string): Promise<string | null> {
  const url = await gitProbe(env, ["config", "--get", "remote.origin.url"], { cwd: bare });
  return url ? redactUserinfo(url) : null;
}

/** A branch name git accepts: `refs/heads/<name>` is a valid ref, not starting with `-`, not `HEAD`. */
export async function validateBranch(env: Env, branch: string): Promise<void> {
  const bad = (): never => {
    throw new ToolError("validation_failed", `"${redactUserinfo(branch)}" is not a valid branch name`, "invalid_branch");
  };
  if (branch === "" || branch.startsWith("-") || branch === "HEAD") bad();
  if ((await gitExitCode(env, ["check-ref-format", `refs/heads/${branch}`])) !== 0) bad();
}

export const hasRef = async (env: Env, bare: string, ref: string): Promise<string | null> =>
  gitProbe(env, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: bare });

export async function ensureDir(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

/** The real roots of the open projects. Reads every known project's `artisign.json`, so once per call. */
export async function openProjectRoots(ctx?: WorkspaceCallContext): Promise<Set<string>> {
  const open = new Set<string>();
  for (const project of (await ctx?.listProjects?.().catch(() => [])) ?? []) {
    if (project.open) open.add(await realOrSelf(project.root));
  }
  return open;
}

/** Below a folder named exactly `__fixtures__` (path relative to the repository root): never part of a design project. */
export const isTestData = (path: string): boolean => path.split("/").slice(0, -1).includes("__fixtures__");

/** An `artisign.json` that makes its folder a project; `path` is relative to the repository root. */
export const isProjectFile = (path: string): boolean => (path === CONFIG_FILENAME || path.endsWith(`/${CONFIG_FILENAME}`)) && !isTestData(path);

/** Artisign projects of a worktree: the folders of every non-ignored `artisign.json` outside test data. */
export async function discoverProjects(env: Env, worktree: string, ctx?: WorkspaceCallContext, openRoots?: Set<string>): Promise<WorkspaceProject[]> {
  const out = await gitRaw(env, ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ":(glob)**/artisign.json"], { cwd: worktree });
  const dirs = [...new Set(out.split("\0").filter(isProjectFile).map((file) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".")))].sort();
  const open = openRoots ?? (await openProjectRoots(ctx));
  const projects: WorkspaceProject[] = [];
  for (const dir of dirs) {
    const path = dir === "." ? worktree : join(worktree, dir);
    projects.push({ dir, project: path, open: open.has(await realOrSelf(path)) });
  }
  return projects;
}
