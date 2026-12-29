import { ToolError } from "../tools/types.js";
import { changedFiles, commitTimes, committedFor, committedKey, designChanges, diffFiles, fileTimes, itemKey, remember, type ChangedFile, type Committed } from "./changes.js";
import { redactUserinfo } from "./redact.js";
import { settleAll, settleBoth } from "./limit.js";
import { git, gitCapped, gitProbe, gitRaw, listWorktrees, mergeBase, resolveRepo, serialise, validateBranch, type Env, type Repo } from "./core.js";
import { readStatus } from "./reader.js";
import type { BranchCompareResult, BranchDiffResult, DesignItem, DiffEntry, WorkspaceCallContext, WorkspaceWarning } from "./types.js";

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

/** The status letters of an unmerged path. */
const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

/** What `git diff HEAD` calls a path with these two `git status` letters; `null` when it does not list it. */
function againstHead(code: string): DiffEntry["status"] | null {
  if (UNMERGED.has(code)) return "modified";
  // Staged as new and gone from disk again.
  if (code === "AD") return null;
  if (code.includes("D")) return "deleted";
  return code.includes("A") ? "added" : "modified";
}

/**
 * The files changed against `HEAD`. When the line counts cannot be read, the files still are, from `git status`, which
 * needs no file contents: without counts and without rename detection.
 */
async function uncommittedEntries(env: Env, cwd: string): Promise<DiffEntry[]> {
  try {
    return await trackedEntries(env, cwd, ["HEAD"]);
  } catch (err) {
    if (!(err instanceof ToolError) || err.code !== "git_error" || err.reason === "timeout") throw err;
    const entries = await readStatus(env, cwd, ["--no-renames", "--untracked-files=no"]);
    return entries.flatMap(({ path, code }) => {
      const status = againstHead(code);
      return status === null ? [] : [{ path, status, binary: null, additions: null, deletions: null }];
    });
  }
}

async function untrackedEntries(env: Env, cwd: string): Promise<DiffEntry[]> {
  const out = await gitRaw(env, ["ls-files", "--others", "--exclude-standard", "-z"], { cwd });
  return out
    .split("\0")
    .filter(Boolean)
    .map((path) => ({ path, status: "added" as const, untracked: true as const, ...(path.endsWith("/") ? { directory: true as const } : {}), binary: null, additions: null, deletions: null }));
}

const ORIGIN = "refs/remotes/origin/";

/**
 * The commit a ref points to, `null` when there is no such ref. A damaged ref is an error: git answers for it like
 * for a missing one (exit 1), and only warns that it is broken.
 */
async function refCommit(env: Env, cwd: string, ref: string): Promise<string | null> {
  const { stdout, stderr } = await gitCapped(env, ["rev-parse", "--verify", "--quiet", ref], { cwd, maxStdoutBytes: 200, okCodes: [1] });
  if (stdout.trim() !== "") return stdout.trim();
  const broken = stderr.split("\n").find((line) => line.includes("broken ref"));
  if (broken !== undefined) throw new ToolError("git_error", redactUserinfo(broken), "git_failed");
  return null;
}

/** The default branch as `origin/HEAD` names it, `null` when it names none. Unlike `defaultBranch`, a failure is an error. */
async function namedDefault(env: Env, cwd: string): Promise<string | null> {
  const ref = await git(env, ["symbolic-ref", "-q", `${ORIGIN}HEAD`], { cwd, okCodes: [1] });
  return ref.startsWith(ORIGIN) ? ref.slice(ORIGIN.length) : null;
}

/** The merge-base `ahead` is measured from: the branch's own origin ref, else the remote's default branch; `null` when there is none. */
async function aheadBase(env: Env, cwd: string, head: string, branch: string, defaultName: () => Promise<string | null>): Promise<string | null> {
  let commit = await refCommit(env, cwd, `${ORIGIN}${branch}`);
  if (commit === null) {
    const fallback = await defaultName();
    if (fallback !== null) commit = await refCommit(env, cwd, `${ORIGIN}${fallback}`);
  }
  return commit === null ? null : mergeBase(env, head, commit, cwd);
}

/**
 * What lies between the default branch and `base`, so that `pushed`, `ahead` and `uncommitted` follow one another
 * without a gap (ADR-017 §4). `null` when the default branch is unknown or shares no history with `base`.
 */
async function pushedSection(env: Env, cwd: string, base: string | null, defaultName: () => Promise<string | null>): Promise<{ from: string; entries: DiffEntry[]; commits: number } | null> {
  const name = base === null ? null : await defaultName();
  if (base === null || name === null) return null;
  const ref = `${ORIGIN}${name}`;
  let from: string | null;
  try {
    from = await mergeBase(env, base, ref, cwd);
  } catch (err) {
    // `origin/HEAD` may name a branch that was pruned; every other failure stands.
    if ((await refCommit(env, cwd, ref)) === null) return null;
    throw err;
  }
  if (from === null) return null;
  if (from === base) return { from, entries: [], commits: 0 };
  const entries = await trackedEntries(env, cwd, [from, base]);
  const commits = Number(await git(env, ["rev-list", "--count", "--no-merges", base, "--not", ref], { cwd }));
  return { from, entries, commits };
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
  if (entry.binary === null) {
    // Listed without counts: whether the file is binary is not known yet.
    const stat = await read(["--literal-pathspecs", "diff", ...DIFF_FLAGS, "--numstat", "-z", ...range, "--", entry.path]);
    entry = { ...entry, ...(parseNumstat(stat.stdout).get(entry.path) ?? { binary: false, additions: 0, deletions: 0 }) };
  }
  if (entry.binary) return { ...entry, patch: null };
  const paths = entry.old_path !== undefined ? [entry.old_path, entry.path] : [entry.path];
  const { stdout, truncated } = await read(["--literal-pathspecs", "diff", ...DIFF_FLAGS, "-U3", ...range, "--", ...paths]);
  return { ...entry, ...capPatch(stdout, truncated) };
}

/** The folder of the branch's worktree. */
async function worktreeOf(env: Env, repo: Repo, branch: string): Promise<string> {
  const worktree = (await listWorktrees(env, repo.bare)).find((w) => w.branch === branch);
  if (!worktree) {
    throw new ToolError("not_found", `branch "${redactUserinfo(branch)}" is not checked out in a worktree${repo.external ? " — check it out with git" : " — call open_branch"}`, "worktree_not_found");
  }
  return worktree.path;
}

/** A worktree and its `HEAD` commit. */
async function checkedOut(env: Env, cwd: string): Promise<{ cwd: string; head: string }> {
  const head = await gitProbe(env, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { cwd });
  if (head === null) throw new ToolError("invalid_state", "the repository has no commits yet", "empty_repository");
  return { cwd, head };
}

function notChanged(path: string, branch: string): ToolError {
  return new ToolError("not_found", `"${redactUserinfo(path)}" is not a changed file of branch "${redactUserinfo(branch)}"`, "file_not_changed");
}

/** A branch's changed files, and with `path` one file's patch (ADR-016 §4). Read-only: no stage, no fetch, no checkout. */
export async function branchDiff(env: Env, input: { repo: string; branch: string; path?: string; pushed?: boolean }, ctx?: WorkspaceCallContext): Promise<BranchDiffResult> {
  // Reading never contacts the remote, also in a partial clone: what is not there fails the call that needs it.
  env = { ...env, localOnly: true };
  const repo = await resolveRepo(env, input.repo, ctx);
  await validateBranch(env, input.branch);
  return serialise(repo.key, async () => {
    const { cwd, head } = await checkedOut(env, await worktreeOf(env, repo, input.branch));

    const uncommitted = [...(await uncommittedEntries(env, cwd)), ...(await untrackedEntries(env, cwd))];
    let named: Promise<string | null> | undefined;
    const defaultName = (): Promise<string | null> => (named ??= namedDefault(env, cwd));
    const warnings: WorkspaceWarning[] = [];
    // Without `pushed`, what git cannot determine of `ahead` costs only the sections that need it: `uncommitted` does not.
    let unreadable: ToolError | undefined;
    const withoutAhead = (err: unknown): null => {
      if (input.pushed === true || !(err instanceof ToolError) || err.code !== "git_error" || err.reason === "timeout") throw err;
      unreadable = err;
      warnings.push({ kind: repo.external ? "external_unreadable" : "repo_unreadable", repo: redactUserinfo(repo.name), message: err.message });
      return null;
    };
    let base = await aheadBase(env, cwd, head, input.branch, defaultName).catch(withoutAhead);
    // `head` is from before the uncommitted files were read; a commit made since then must show as ahead.
    const nothingAhead = base === head && (await gitProbe(env, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { cwd })) === head;
    const ahead = base === null ? null : nothingAhead ? [] : await trackedEntries(env, cwd, [base, "HEAD"]).catch(withoutAhead);
    if (ahead === null) base = null;
    const result = { repo: repo.name, branch: input.branch, head, base };
    const pushed = input.pushed === true ? await pushedSection(env, cwd, base, defaultName) : undefined;
    const pushedFields = (entries: DiffEntry[] | null): Pick<BranchDiffResult, "pushed" | "pushed_commits"> =>
      pushed === undefined ? {} : { pushed: entries, pushed_commits: pushed?.commits ?? null };

    if (input.path !== undefined) {
      const wanted = input.path;
      const matches = (e: DiffEntry): boolean => e.path === wanted || e.old_path === wanted;
      const inUncommitted = uncommitted.filter(matches);
      const inAhead = (ahead ?? []).filter(matches);
      const inPushed = (pushed?.entries ?? []).filter(matches);
      if (inUncommitted.length === 0 && inAhead.length === 0 && inPushed.length === 0) {
        // Without a base the file may well be changed; that cannot be told.
        throw unreadable ?? notChanged(wanted, input.branch);
      }
      return {
        ...result,
        uncommitted: await settleAll(inUncommitted.map((e) => withPatch(env, cwd, e, ["HEAD"]))),
        ahead: ahead === null ? null : await settleAll(inAhead.map((e) => withPatch(env, cwd, e, [base!, "HEAD"]))),
        ...pushedFields(pushed ? await settleAll(inPushed.map((e) => withPatch(env, cwd, e, [pushed.from, base!]))) : null),
        truncated: false,
        warnings,
      };
    }
    return {
      ...result,
      uncommitted: uncommitted.slice(0, ENTRY_CAP),
      ahead: ahead === null ? null : ahead.slice(0, ENTRY_CAP),
      ...pushedFields(pushed ? pushed.entries.slice(0, ENTRY_CAP) : null),
      truncated: [uncommitted, ahead, pushed?.entries].some((section) => (section?.length ?? 0) > ENTRY_CAP),
      warnings,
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
  // Reading never contacts the remote, also in a partial clone: what is not there fails the call that needs it.
  env = { ...env, localOnly: true };
  const repo = await resolveRepo(env, input.repo, ctx);
  await validateBranch(env, input.branch);
  const worktree = await worktreeOf(env, repo, input.branch);
  const readDefault = async (): Promise<{ fallback: string | null; onDefault: string | null }> => {
    const fallback = await namedDefault(env, worktree);
    return { fallback, onDefault: fallback === null ? null : await refCommit(env, worktree, `${ORIGIN}${fallback}`) };
  };
  // The status is read before `HEAD`: nothing queues this behind a commit, and only a `HEAD` read after a clean
  // status is sure to hold everything the status no longer lists (ADR-017 §2).
  const [status, { fallback, onDefault }] = await settleBoth(readStatus(env, worktree), readDefault());
  const { cwd, head } = await checkedOut(env, worktree);
  const key = onDefault === null ? null : committedKey(repo.gitDir, onDefault, head);
  let committed = key === null ? undefined : committedFor(key);
  if (!committed && onDefault !== null) {
    // `null` without a common history; no guess at main or master.
    const mergeable = await mergeBase(env, head, onDefault, cwd);
    if (mergeable !== null) remember(key!, (committed = { base: mergeable }));
  }
  const base = committed?.base ?? null;
  const from = base ?? head;

  const revCount = async (...args: string[]): Promise<number> => Number(await gitRaw(env, ["rev-list", "--count", ...args], { cwd }));
  const [ahead, behind] = await settleBoth(
    // As list_repos counts them (ADR-015 §10).
    revCount(head, "--not", "--remotes=origin"),
    refCommit(env, cwd, `${ORIGIN}${input.branch}`).then((remote) => (remote === null ? null : revCount(`${head}..${remote}`))),
  );
  const files = await committedOrWorktree(env, cwd, from, head, status.length === 0, committed);
  const result = {
    repo: repo.name,
    branch: input.branch,
    head,
    base,
    compared_to: base === null ? null : `origin/${fallback}`,
    uncommitted_files: status.length,
    ahead,
    behind,
  };

  if (input.path !== undefined) {
    const file = files.find((f) => f.path === input.path);
    if (!file) throw notChanged(input.path, input.branch);
    return { ...result, items: [], other_files: 0, files: [await netPatch(env, cwd, from, file)], truncated: false, warnings: [] };
  }

  const pathsOf = new Map<string, string[]>();
  const changes = await designChanges(env, cwd, from, files, {
    onFile: (item, path) => {
      const paths = pathsOf.get(itemKey(item));
      if (paths) paths.push(path);
      else pathsOf.set(itemKey(item), [path]);
    },
  });
  const listed = changes.items.slice(0, ENTRY_CAP);
  const items = await datedItems(env, cwd, listed, pathsOf, await fileTimes(cwd, status), committed, head, onDefault);
  return { ...result, items, other_files: changes.other_files, truncated: changes.items.length > ENTRY_CAP, warnings: [] };
}

/** The change set; for a clean worktree it is the one between two commits, which is kept. */
async function committedOrWorktree(env: Env, cwd: string, from: string, head: string, clean: boolean, committed: Committed | undefined): Promise<ChangedFile[]> {
  if (!clean) return changedFiles(env, cwd, from);
  if (from === head) return [];
  if (!committed) return diffFiles(env, cwd, from, head);
  return (committed.files ??= await diffFiles(env, cwd, from, head));
}

/** Each item with the newest time of its files (ADR-017 §4): uncommitted ones and, with a base, the branch's own commits. */
async function datedItems(
  env: Env,
  cwd: string,
  items: DesignItem[],
  pathsOf: Map<string, string[]>,
  uncommitted: Map<string, number>,
  committed: Committed | undefined,
  head: string,
  onDefault: string | null,
): Promise<BranchCompareResult["items"]> {
  let times = new Map<string, number>();
  if (items.length > 0 && committed && onDefault !== null && committed.base !== head) times = committed.times ??= await commitTimes(env, cwd, head, onDefault);
  const now = Date.now();
  return items.map((item) => {
    let at = -Infinity;
    for (const path of pathsOf.get(itemKey(item)) ?? []) at = Math.max(at, times.get(path) ?? -Infinity, uncommitted.get(path) ?? -Infinity);
    return { ...item, changed_at: at === -Infinity ? null : new Date(Math.min(at, now)).toISOString() };
  });
}
