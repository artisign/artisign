import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isWithin } from "./paths.js";
import type { CommitResult, CommitSkippedReason, HeadCommitResult } from "./types.js";

const execFileAsync = promisify(execFile);

// `git commit` spawns `git maintenance run --auto --detach` — a *detached*
// child that keeps writing into `.git/objects/` after the command that
// started it has returned. Artisign commits once per tool write, so a write
// would answer while git work it started is still running in the user's
// repository, and a caller acting on the directory (a cleanup, a move) races
// it. `--no-detach` keeps the maintenance — an agent-driven repo needs it
// more than most, not less, since nobody else ever writes to it — and only
// makes it finish before the commit call does. `gc.autoDetach` is the older
// spelling that gits without `maintenance.autoDetach` honour; both are set so
// this holds across versions. Disabling maintenance instead would leave a
// long-lived project accumulating loose objects nothing ever packs.
// Passed per invocation, so the user's own config is untouched.
// `core.autocrlf=false` (also per invocation) keeps Git for Windows, which
// defaults to `core.autocrlf=true`, from rewriting line endings: what Artisign
// wrote is what lands in the commit, and a commit shows only the changed lines.
export const GIT_FLAGS = [
  "-c",
  "gc.autoDetach=false",
  "-c",
  "maintenance.autoDetach=false",
  "-c",
  "core.autocrlf=false",
];

/**
 * The identity Artisign's own commits carry when git has none to offer. Git
 * refuses to commit without `user.name`/`user.email` and, on a fresh machine,
 * tries to derive them from the login and hostname — which fails on most VMs
 * and containers ("unable to auto-detect email address"). The audit log is
 * the product claim, so a project must not end up with design state and no
 * history just because nobody ran `git config --global user.email` yet.
 * Passed per invocation (`-c`), never written to any config, and only reached
 * after git itself refused for want of an identity: one configured anywhere —
 * global or repo config, `GIT_AUTHOR_*`/`GIT_COMMITTER_*` — made the first
 * attempt succeed and is never replaced. Only the half git lacks is filled
 * in, so a configured `user.email` without a `user.name` keeps that email.
 */
export const FALLBACK_IDENTITY = { name: "artisign", email: "noreply@artisign.dev" } as const;

async function git(projectDir: string, args: string[]): Promise<string> {
  // Git translates its messages on gettext builds (most Linux distributions,
  // Homebrew), and the checks below recognise failures by their English text.
  const { stdout } = await execFileAsync("git", [...GIT_FLAGS, ...args], {
    cwd: projectDir,
    env: { ...process.env, LC_ALL: "C" },
    windowsHide: true,
  });
  return stdout.trim();
}

/** `-c` flags for the parts of `FALLBACK_IDENTITY` git has no value for; a configured one is kept. */
async function fallbackIdentityFlags(projectDir: string): Promise<string[]> {
  const flags: string[] = [];
  for (const key of ["name", "email"] as const) {
    const configured = await git(projectDir, ["config", `user.${key}`]).catch(() => "");
    if (configured === "") flags.push("-c", `user.${key}=${FALLBACK_IDENTITY[key]}`);
  }
  return flags;
}

async function isGitRepo(projectDir: string): Promise<boolean> {
  try {
    await git(projectDir, ["rev-parse", "--git-dir"]);
    return true;
  } catch {
    return false;
  }
}

/** The first line of a git failure, for a compact `skipped_reason`/`head_reason`. */
function errorFirstLine(err: unknown): string {
  const text = (err as { stderr?: string })?.stderr || (err instanceof Error ? err.message : String(err));
  return text.trim().split("\n")[0] ?? "unknown error";
}

/** `rev-parse HEAD` fails identically for "no commits yet" and other errors; only the message tells them apart. */
function isEmptyRepoError(err: unknown): boolean {
  return errorFirstLine(err).includes("unknown revision");
}

/** Every "who are you" refusal — missing config, failed auto-detection, `user.useConfigOnly` — opens with this line. */
function isIdentityUnknownError(err: unknown): boolean {
  const text = (err as { stderr?: string })?.stderr ?? "";
  return /^(Author|Committer) identity unknown$/m.test(text);
}

/** `rev-parse --git-dir` also fails on a genuinely missing repo *and* a corrupted `.git`; only the message tells them apart. */
function isNoRepoError(err: unknown): boolean {
  return errorFirstLine(err).includes("not a git repository");
}

/** The current HEAD commit sha, or `null` (with a reason) if there is no repo yet, no commits yet, or a git error. */
export async function getHeadCommit(projectDir: string): Promise<HeadCommitResult> {
  try {
    await git(projectDir, ["rev-parse", "--git-dir"]);
  } catch (err) {
    return { sha: null, head_reason: isNoRepoError(err) ? "no_repo" : "git_error" };
  }
  try {
    return { sha: await git(projectDir, ["rev-parse", "HEAD"]) };
  } catch (err) {
    return { sha: null, head_reason: isEmptyRepoError(err) ? "no_commits" : "git_error" };
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Resolves symlinks so it compares on equal footing with `git rev-parse --show-toplevel` (which prints `C:/…` on Windows). */
async function realOrSelf(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

/**
 * Commits all current changes in `projectDir` with `message`, initializing a
 * git repo on first use. `sha` is `null` (with `skipped_reason`) if there
 * was nothing to commit, the commit could not be made, or the project dir
 * lives inside an outer repo, or a merge, cherry-pick, revert, rebase or
 * `git am` is unfinished (`operation_in_progress`; nothing is staged
 * then) — a failing auto-commit must never break the
 * write it follows. A commit git refuses only for want of an identity is
 * retried once as `FALLBACK_IDENTITY`.
 *
 * If `projectDir` turns out to live inside a git repo whose root is some
 * *other* directory (an agent running Artisign inside an existing user
 * repo), auto-commit is skipped entirely rather than staging that whole
 * outer repo with `git add -A`.
 */
export async function autoCommit(projectDir: string, message: string): Promise<CommitResult> {
  try {
    const nested = await prepareRepo(projectDir);
    if (nested) return nested;

    const busy = await operationInProgress(projectDir);
    if (busy) return { sha: null, skipped_reason: busy };

    await git(projectDir, ["add", "-A", "--", "."]);
    const status = await git(projectDir, ["status", "--porcelain"]);
    if (status === "") {
      return { sha: null, skipped_reason: "nothing_to_commit" };
    }
    await commitWith(projectDir, ["commit", "-m", message]);
    return { sha: await git(projectDir, ["rev-parse", "HEAD"]) };
  } catch (err) {
    return { sha: null, skipped_reason: `git_error: ${errorFirstLine(err)}` };
  }
}

/** Initializes a repo on first use; a project dir that lives inside some other repo is reported as skipped instead. */
async function prepareRepo(projectDir: string): Promise<CommitResult | undefined> {
  if (!(await isGitRepo(projectDir))) {
    await git(projectDir, ["init"]);
  }
  const [toplevel, real] = await Promise.all([
    git(projectDir, ["rev-parse", "--show-toplevel"]),
    realOrSelf(projectDir),
  ]);
  // Not `===`: on Windows git prints `C:/Work/proj` while realpath gives `C:\Work\proj`.
  return !(isWithin(toplevel, real) && isWithin(real, toplevel)) ? { sha: null, skipped_reason: "nested_repo" } : undefined;
}

/** Runs a git commit, retried once with `FALLBACK_IDENTITY` when git refused only for want of an identity. */
async function commitWith(projectDir: string, args: string[]): Promise<void> {
  try {
    await git(projectDir, args);
  } catch (err) {
    if (!isIdentityUnknownError(err)) throw err;
    await git(projectDir, [...(await fallbackIdentityFlags(projectDir)), ...args]);
  }
}

/** True when `path` is in HEAD or in the index — i.e. git has something to record when the file is gone. */
async function isKnownToGit(projectDir: string, path: string): Promise<{ inHead: boolean; inIndex: boolean }> {
  const inHead = (await git(projectDir, ["ls-tree", "--name-only", "HEAD", "--", path]).catch(() => "")) !== "";
  const inIndex = (await git(projectDir, ["ls-files", "--cached", "--", path])) !== "";
  return { inHead, inIndex };
}

const OPERATION_REASON = "operation_in_progress" satisfies CommitSkippedReason;

/**
 * The markers git leaves behind while a history-rewriting operation is
 * unfinished. `sequencer` outlives a resolved step of a multi-commit
 * cherry-pick or revert; `rebase-apply` is also what `git am` uses.
 */
const OPERATION_MARKERS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "sequencer", "rebase-merge", "rebase-apply"];

/**
 * The reason to skip the commit while the user has a merge, cherry-pick,
 * revert, rebase or `git am` unfinished, else `undefined`. Committing then
 * would finish that operation under an Artisign message, or record conflict
 * markers that `git add` just marked as resolved. `--git-path` resolves each
 * marker to the real git dir, so a worktree or a repo whose `.git` is a file
 * is covered; one call resolves all markers.
 */
export async function operationInProgress(projectDir: string): Promise<typeof OPERATION_REASON | undefined> {
  const args = OPERATION_MARKERS.flatMap((marker) => ["--git-path", marker]);
  const paths = (await git(projectDir, ["rev-parse", ...args])).split("\n");
  for (const path of paths) {
    if (await pathExists(resolve(projectDir, path))) return OPERATION_REASON;
  }
  return undefined;
}

/**
 * Commits exactly `paths` (project-relative) and nothing else: `git add -- <paths>`
 * then `git commit --only -- <paths>`. Anything else that is modified or staged
 * stays out of the commit and goes into the next one. A path that is gone from
 * disk and was never committed (a file created and deleted before any commit)
 * cannot be part of a pathspec and is dropped; if no path remains, or none has
 * a change, nothing is committed (`nothing_to_commit`). A deletion that is
 * already staged is committed as it stands. During an unfinished merge,
 * cherry-pick, revert, rebase or `git am` nothing is staged or committed
 * (`operation_in_progress`).
 * Same repo rules as `autoCommit`: initialized on first use, skipped inside
 * an outer repo.
 */
export async function autoCommitPaths(projectDir: string, message: string, paths: string[]): Promise<CommitResult> {
  try {
    const nested = await prepareRepo(projectDir);
    if (nested) return nested;

    const busy = await operationInProgress(projectDir);
    if (busy) return { sha: null, skipped_reason: busy };

    // `git add` refuses a pathspec that matches neither disk nor index (a deletion that is already staged);
    // such a path stays in `specs` and is committed as it stands in the index.
    const specs: string[] = [];
    const toAdd: string[] = [];
    for (const path of [...new Set(paths)]) {
      if (await pathExists(join(projectDir, path))) {
        specs.push(path);
        toAdd.push(path);
        continue;
      }
      const known = await isKnownToGit(projectDir, path);
      if (known.inHead) {
        specs.push(path);
        if (known.inIndex) toAdd.push(path);
      }
      // Staged earlier, deleted since, never committed: forget the index entry so it cannot leak into a later commit.
      else if (known.inIndex) await git(projectDir, ["rm", "--cached", "--quiet", "--", path]);
    }
    if (specs.length === 0) return { sha: null, skipped_reason: "nothing_to_commit" };

    if (toAdd.length > 0) await git(projectDir, ["add", "--", ...toAdd]);
    if ((await git(projectDir, ["status", "--porcelain", "--", ...specs])) === "") {
      return { sha: null, skipped_reason: "nothing_to_commit" };
    }
    await commitWith(projectDir, ["commit", "--only", "-m", message, "--", ...specs]);
    return { sha: await git(projectDir, ["rev-parse", "HEAD"]) };
  } catch (err) {
    return { sha: null, skipped_reason: `git_error: ${errorFirstLine(err)}` };
  }
}
