import { ToolError } from "../tools/types.js";
import { redactUserinfo } from "./redact.js";
import { defaultBranch, gitCapped, gitProbe, gitRaw, listWorktrees, resolveRepo, serialise, validateBranch, type Env } from "./core.js";
import type { BranchDiffResult, DiffEntry, WorkspaceCallContext } from "./types.js";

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

/** A branch's changed files, and with `path` one file's patch (ADR-016 §4). Read-only: no stage, no fetch, no checkout. */
export async function branchDiff(env: Env, input: { repo: string; branch: string; path?: string }, ctx?: WorkspaceCallContext): Promise<BranchDiffResult> {
  const repo = await resolveRepo(env, input.repo, ctx);
  await validateBranch(env, input.branch);
  return serialise(repo.key, async () => {
    const worktree = (await listWorktrees(env, repo.bare)).find((w) => w.branch === input.branch);
    if (!worktree) {
      throw new ToolError("not_found", `branch "${redactUserinfo(input.branch)}" is not checked out in a worktree${repo.external ? " — check it out with git" : " — call open_branch"}`, "worktree_not_found");
    }
    const cwd = worktree.path;
    const head = await gitProbe(env, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { cwd });
    if (head === null) throw new ToolError("invalid_state", "the repository has no commits yet", "empty_repository");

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
        throw new ToolError("not_found", `"${redactUserinfo(wanted)}" is not a changed file of branch "${redactUserinfo(input.branch)}"`, "file_not_changed");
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
