import { ToolError } from "../tools/types.js";
import { changedFiles, designChanges, type ChangedFile } from "./changes.js";
import { redactUserinfo } from "./redact.js";
import { defaultBranch, git, gitCapped, gitProbe, gitRaw, listWorktrees, mergeBase, resolveRepo, serialise, validateBranch, type Env, type Repo } from "./core.js";
import type { BranchCompareResult, BranchDiffResult, DiffEntry, WorkspaceCallContext } from "./types.js";

/** Entries per section; beyond it the section is cut and `truncated` is set (ADR-016 §4). */
const ENTRY_CAP = 1000;
/** Bytes of one patch (UTF-8); the cut falls on the last newline before it. */
const PATCH_CAP = 65_536;

/** On every diff call: no user-configured diff programs or filters run, renames are detected. */
const DIFF_FLAGS = ["--no-color", "--no-ext-diff", "--no-textconv", "-M"];

const STATUS: Record<string, DiffEntry["status"]> = { A: "added", M: "modified", T: "modified", D: "deleted", U: "modified" };

type Counts = { binary: boolean; additions: number | null; deletions: number | null };

/** `--name-status -z`: `<status>\0<path>\0` and `R<n>\0<old>\0<new>\0`. */
function parseNameStatus(out: string): DiffEntry[] {
  const tokens = out.split("\0");
  const entries: DiffEntry[] = [];
  for (let i = 0; i < tokens.length; ) {
    const code = tokens[i++] ?? "";
    if (code === "") continue;
    if (code[0] === "R" || code[0] === "C") {
      const old = tokens[i++] ?? "";
      const path = tokens[i++] ?? "";
      entries.push({ path, ...(code[0] === "R" ? { old_path: old } : {}), status: code[0] === "R" ? "renamed" : "added", binary: false, additions: null, deletions: null });
    } else {
      entries.push({ path: tokens[i++] ?? "", status: STATUS[code[0]!] ?? "modified", binary: false, additions: null, deletions: null });
    }
  }
  return entries;
}

/** `--numstat -z`: `<add>\t<del>\t<path>\0`, renames `<add>\t<del>\t\0<old>\0<new>\0`; `-` counts mark a binary file. Keyed by the new path. */
function parseNumstat(out: string): Map<string, Counts> {
  const tokens = out.split("\0");
  const counts = new Map<string, Counts>();
  for (let i = 0; i < tokens.length; ) {
    const match = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(tokens[i++] ?? "");
    if (!match) continue;
    let path = match[3]!;
    if (path === "") {
      i++; // old path
      path = tokens[i++] ?? "";
    }
    const binary = match[1] === "-";
    counts.set(path, { binary, additions: binary ? null : Number(match[1]), deletions: binary ? null : Number(match[2]) });
  }
  return counts;
}

/** The changed files of `git diff <range>`, in git's order, with line counts. */
async function trackedEntries(env: Env, cwd: string, range: string[]): Promise<DiffEntry[]> {
  const entries = parseNameStatus(await gitRaw(env, ["diff", ...DIFF_FLAGS, "--name-status", "-z", ...range], { cwd }));
  const counts = parseNumstat(await gitRaw(env, ["diff", ...DIFF_FLAGS, "--numstat", "-z", ...range], { cwd }));
  return entries.map((e) => {
    const c = counts.get(e.path);
    return c ? { ...e, binary: c.binary, additions: c.additions, deletions: c.deletions } : e;
  });
}

async function untrackedEntries(env: Env, cwd: string): Promise<DiffEntry[]> {
  const out = await gitRaw(env, ["ls-files", "--others", "--exclude-standard", "-z"], { cwd });
  return out
    .split("\0")
    .filter(Boolean)
    .map((path) => ({ path, status: "added" as const, untracked: true as const, ...(path.endsWith("/") ? { directory: true as const } : {}), binary: null, additions: null, deletions: null }));
}

/** The merge-base `ahead` is measured from: the branch's own origin ref, else the remote's default branch; `null` when there is none. */
async function aheadBase(env: Env, bare: string, worktree: string, branch: string): Promise<string | null> {
  const exists = async (ref: string): Promise<boolean> => (await gitProbe(env, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: worktree })) !== null;
  const own = `refs/remotes/origin/${branch}`;
  let ref: string | null = (await exists(own)) ? own : null;
  if (ref === null) {
    const fallback = await defaultBranch(env, bare);
    if (fallback !== null && (await exists(`refs/remotes/origin/${fallback}`))) ref = `refs/remotes/origin/${fallback}`;
  }
  if (ref === null) return null;
  return gitProbe(env, ["merge-base", "HEAD", ref], { cwd: worktree });
}

/** Cuts a patch to the cap at the last newline before it. */
function capPatch(raw: string, stoppedByCap: boolean): { patch: string; patch_truncated?: true } {
  const bytes = Buffer.from(raw);
  if (!stoppedByCap && bytes.length <= PATCH_CAP) return { patch: raw };
  const head = bytes.subarray(0, PATCH_CAP);
  const newline = head.lastIndexOf(0x0a);
  const cut = newline >= 0 ? head.subarray(0, newline + 1) : head;
  return { patch: cut.toString().replace(/\uFFFD$/, ""), patch_truncated: true };
}

/** Fills `patch` of one entry (and, for an untracked file, its counts). */
async function withPatch(env: Env, cwd: string, entry: DiffEntry, range: string[]): Promise<DiffEntry> {
  const read = async (args: string[], okCodes?: number[]): Promise<{ stdout: string; truncated: boolean }> => {
    const result = await gitCapped(env, args, { cwd, maxStdoutBytes: PATCH_CAP + 1, okCodes });
    // Exit 1 is "differences" only for --no-index, and only without an error:/fatal: line; warnings (autocrlf) are ignored.
    const failure = result.stderr.split("\n").find((line) => /^(error|fatal):/.test(line));
    if (failure !== undefined) throw new ToolError("git_error", redactUserinfo(failure), "git_failed");
    return result;
  };
  if (entry.directory) return { ...entry, patch: null };
  if (entry.untracked) {
    // `--no-index` exits 1 when the files differ, which is the normal answer here.
    const stat = await read(["diff", ...DIFF_FLAGS, "--numstat", "-z", "--no-index", "--", "/dev/null", entry.path], [1]);
    const counts = [...parseNumstat(stat.stdout).values()][0] ?? { binary: false, additions: 0, deletions: 0 };
    const base = { ...entry, binary: counts.binary, additions: counts.additions, deletions: counts.deletions };
    if (counts.binary) return { ...base, patch: null };
    const { stdout, truncated } = await read(["diff", ...DIFF_FLAGS, "-U3", "--no-index", "--", "/dev/null", entry.path], [1]);
    return { ...base, ...capPatch(stdout, truncated) };
  }
  if (entry.binary) return { ...entry, patch: null };
  const paths = entry.old_path !== undefined ? [entry.old_path, entry.path] : [entry.path];
  const { stdout, truncated } = await read(["--literal-pathspecs", "diff", ...DIFF_FLAGS, "-U3", ...range, "--", ...paths]);
  return { ...entry, ...capPatch(stdout, truncated) };
}

/** The branch's worktree and its `HEAD` commit. */
async function checkedOut(env: Env, repo: Repo, branch: string): Promise<{ cwd: string; head: string }> {
  const worktree = (await listWorktrees(env, repo.bare)).find((w) => w.branch === branch);
  if (!worktree) {
    throw new ToolError("not_found", `branch "${redactUserinfo(branch)}" is not checked out in a worktree${repo.external ? " — check it out with git" : " — call open_branch"}`, "worktree_not_found");
  }
  const cwd = worktree.path;
  const head = await gitProbe(env, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { cwd });
  if (head === null) throw new ToolError("invalid_state", "the repository has no commits yet", "empty_repository");
  return { cwd, head };
}

function notChanged(path: string, branch: string): ToolError {
  return new ToolError("not_found", `"${redactUserinfo(path)}" is not a changed file of branch "${redactUserinfo(branch)}"`, "file_not_changed");
}

/** A branch's changed files, and with `path` one file's patch (ADR-016 §4). Read-only: no stage, no fetch, no checkout. */
export async function branchDiff(env: Env, input: { repo: string; branch: string; path?: string }, ctx?: WorkspaceCallContext): Promise<BranchDiffResult> {
  const repo = await resolveRepo(env, input.repo, ctx);
  await validateBranch(env, input.branch);
  return serialise(repo.key, async () => {
    const { cwd, head } = await checkedOut(env, repo, input.branch);

    const uncommitted = [...(await trackedEntries(env, cwd, ["HEAD"])), ...(await untrackedEntries(env, cwd))];
    const base = await aheadBase(env, repo.bare, cwd, input.branch);
    const ahead = base === null ? null : base === head ? [] : await trackedEntries(env, cwd, [base, "HEAD"]);
    const result = { repo: repo.name, branch: input.branch, head, base };

    if (input.path !== undefined) {
      const wanted = input.path;
      const matches = (e: DiffEntry): boolean => e.path === wanted || e.old_path === wanted;
      const inUncommitted = uncommitted.filter(matches);
      const inAhead = (ahead ?? []).filter(matches);
      if (inUncommitted.length === 0 && inAhead.length === 0) {
        throw notChanged(wanted, input.branch);
      }
      return {
        ...result,
        uncommitted: await Promise.all(inUncommitted.map((e) => withPatch(env, cwd, e, ["HEAD"]))),
        ahead: ahead === null ? null : await Promise.all(inAhead.map((e) => withPatch(env, cwd, e, [base!, "HEAD"]))),
        truncated: false,
        warnings: [],
      };
    }
    return {
      ...result,
      uncommitted: uncommitted.slice(0, ENTRY_CAP),
      ahead: ahead === null ? null : ahead.slice(0, ENTRY_CAP),
      truncated: uncommitted.length > ENTRY_CAP || (ahead?.length ?? 0) > ENTRY_CAP,
      warnings: [],
    };
  });
}

/** The net patch of one changed file from `from` to its current state. */
async function netPatch(env: Env, cwd: string, from: string, file: ChangedFile): Promise<DiffEntry> {
  const entry: DiffEntry = { path: file.path, status: file.status, binary: false, additions: null, deletions: null };
  if (file.untracked && file.status === "added") {
    return withPatch(env, cwd, { ...entry, untracked: true, ...(file.path.endsWith("/") ? { directory: true as const } : {}), binary: null }, []);
  }
  // Removed from the index but still on disk: compare the old blob with the file, which a pathspec diff would call deleted.
  const range = ["--no-renames", file.untracked ? `${from}:${file.path}` : from];
  const numstat = await gitRaw(env, ["--literal-pathspecs", "diff", ...DIFF_FLAGS, "--numstat", "-z", ...range, "--", file.path], { cwd });
  const counts = parseNumstat(numstat).get(file.path) ?? { binary: false, additions: 0, deletions: 0 };
  // `withPatch` compares an untracked entry with /dev/null, so the mark is added afterwards.
  const patched = await withPatch(env, cwd, { ...entry, ...counts }, range);
  return file.untracked ? { ...patched, untracked: true } : patched;
}

/**
 * A branch's net changes against `origin/<default>` plus uncommitted work (ADR-017 §2), as design objects; with
 * `path` one file's net patch instead. Reads commit ids only, so it does not wait in the repository's queue.
 */
export async function compareBranch(env: Env, input: { repo: string; branch: string; path?: string }, ctx?: WorkspaceCallContext): Promise<BranchCompareResult> {
  const repo = await resolveRepo(env, input.repo, ctx);
  await validateBranch(env, input.branch);
  const { cwd, head } = await checkedOut(env, repo, input.branch);

  const fallback = await defaultBranch(env, repo.bare);
  const ref = fallback === null ? null : `refs/remotes/origin/${fallback}`;
  // `null` without the ref or without a common history; no guess at main or master. Exit 1 is git's "no such ref".
  const known = ref !== null && (await git(env, ["rev-parse", "--verify", "--quiet", ref], { cwd, okCodes: [1] })) !== "";
  const base = known ? await mergeBase(env, head, ref!, cwd) : null;
  const from = base ?? head;

  const revCount = async (...args: string[]): Promise<number> => Number(await gitRaw(env, ["rev-list", "--count", ...args], { cwd }));
  const own = `refs/remotes/origin/${input.branch}`;
  const [files, status, ahead, behind] = await Promise.all([
    changedFiles(env, cwd, from),
    gitRaw(env, ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd }),
    // As list_repos counts them (ADR-015 §10).
    revCount(head, "--not", "--remotes=origin"),
    gitProbe(env, ["rev-parse", "--verify", "--quiet", `${own}^{commit}`], { cwd }).then((remote) => (remote === null ? null : revCount(`${head}..${remote}`))),
  ]);
  const result = {
    repo: repo.name,
    branch: input.branch,
    head,
    base,
    compared_to: base === null ? null : `origin/${fallback}`,
    uncommitted_files: countStatus(status),
    ahead,
    behind,
  };

  if (input.path !== undefined) {
    const file = files.find((f) => f.path === input.path);
    if (!file) throw notChanged(input.path, input.branch);
    return { ...result, items: [], other_files: 0, files: [await netPatch(env, cwd, from, file)], truncated: false, warnings: [] };
  }
  const changes = await designChanges(env, cwd, from, files);
  return { ...result, items: changes.items.slice(0, ENTRY_CAP), other_files: changes.other_files, truncated: changes.items.length > ENTRY_CAP, warnings: [] };
}

/** Files of `git status --porcelain -z`; a rename or copy carries its old path as a second field. */
function countStatus(out: string): number {
  const fields = out.split("\0");
  let count = 0;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (field === "") continue;
    count++;
    if (/^([RC]|.[RC])/.test(field)) i++;
  }
  return count;
}
