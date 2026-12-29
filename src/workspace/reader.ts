/**
 * What `list_repos` reads of one repository, with a fixed number of git calls (ADR-017 §5): the worktrees, one
 * `for-each-ref`, one `log` of the commits not on the default branch (`ahead` is computed from it in memory) and
 * the origin URL; `status` once per worktree. Independent of the response shape.
 */
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ToolError } from "../tools/types.js";
import { defaultBranch, exists, git, gitRaw, listWorktrees, redactedUrl, type Env, type Repo } from "./core.js";
import { settleAll } from "./limit.js";

const LOCAL = "refs/heads/";
const REMOTE = "refs/remotes/origin/";

/** An `initializing` lock older than this was left by a killed `git worktree add`. */
const INITIALIZING_MAX_AGE_MS = 10 * 60_000;

export type Counts = { ahead: number; behind: number | null };
/** `Counts` of a branch git may not be able to read: what it cannot count is `null`. */
export type ReadableCounts = { ahead: number | null; behind: number | null };

export type RepoSnapshot = {
  /** Worktrees with a branch whose folder exists; one git is still creating (locked `initializing` for under 10 minutes) is left out. */
  worktrees: { branch: string; path: string }[];
  /** Branch name to tip commit: `refs/heads` and `refs/remotes/origin`. */
  locals: Map<string, string>;
  remotes: Map<string, string>;
  defaultBranch: string | null;
  url: string | null;
  /** The mtime of `FETCH_HEAD`, `null` if the repository was never fetched. */
  lastFetchedAt: string | null;
  /** `ahead` and `behind` of a local branch against what origin has. */
  counts: (branch: string) => Promise<Counts>;
  /** The same, with `null` instead of a git error (a damaged branch); a timeout still throws. */
  readableCounts: (branch: string) => Promise<ReadableCounts>;
};

/** A git call that failed, as opposed to one that ran out of time. */
const isGitError = (err: unknown): boolean => err instanceof ToolError && err.reason !== "timeout";

async function nullOnGitError<T>(read: Promise<T>): Promise<T | null> {
  return read.catch((err: unknown) => {
    if (isGitError(err)) return null;
    throw err;
  });
}

/** `read` with one answer per branch, so a branch is counted once however often it is asked for. */
function oncePerBranch<T>(read: (branch: string) => Promise<T>): (branch: string) => Promise<T> {
  const answers = new Map<string, Promise<T>>();
  return (branch) => {
    let answer = answers.get(branch);
    if (!answer) answers.set(branch, (answer = read(branch)));
    return answer;
  };
}

async function lastFetchedAt(gitDir: string): Promise<string | null> {
  const info = await stat(join(gitDir, "FETCH_HEAD")).catch(() => null);
  return info ? info.mtime.toISOString() : null;
}

async function readRefs(env: Env, bare: string): Promise<{ locals: Map<string, string>; remotes: Map<string, string>; head: string | null }> {
  const out = await git(env, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", "refs/heads", "refs/remotes/origin"], { cwd: bare });
  const locals = new Map<string, string>();
  const remotes = new Map<string, string>();
  let head: string | null = null;
  for (const line of out.split("\n")) {
    const [ref = "", commit = "", symref = ""] = line.split("\0");
    if (ref === `${REMOTE}HEAD`) head = symref.startsWith(REMOTE) ? symref.slice(REMOTE.length) : null;
    else if (ref.startsWith(LOCAL)) locals.set(ref.slice(LOCAL.length), commit);
    else if (ref.startsWith(REMOTE)) remotes.set(ref.slice(REMOTE.length), commit);
  }
  return { locals, remotes, head };
}

/** The commits not on the default branch, each with its parents. */
async function readGraph(env: Env, bare: string, fallback: string): Promise<Map<string, string[]>> {
  const out = await git(env, ["log", "--no-show-signature", "--format=%H %P", "--branches", "--remotes=origin", "--not", `${REMOTE}${fallback}`, "--"], { cwd: bare });
  const graph = new Map<string, string[]>();
  for (const line of out.split("\n").filter(Boolean)) {
    const [commit = "", ...parents] = line.split(" ").filter(Boolean);
    graph.set(commit, parents);
  }
  return graph;
}

/** The commits of `graph` reachable from `tips`, not walking into `stop`. A commit outside the graph is on the default branch. */
function reachable(graph: Map<string, string[]>, tips: Iterable<string>, stop: Set<string> = new Set()): Set<string> {
  const seen = new Set<string>();
  const next = [...tips];
  while (next.length > 0) {
    const commit = next.pop()!;
    const parents = graph.get(commit);
    if (parents === undefined || seen.has(commit) || stop.has(commit)) continue;
    seen.add(commit);
    next.push(...parents);
  }
  return seen;
}

/** Whether git is still filling the worktree. Without a readable lock file its age is unknown and it counts as young. */
async function stillCreating(worktree: string): Promise<boolean> {
  const link = await readFile(join(worktree, ".git"), "utf-8").catch(() => "");
  const gitDir = link.startsWith("gitdir: ") ? resolve(worktree, link.slice("gitdir: ".length).trim()) : null;
  const lock = gitDir === null ? null : await stat(join(gitDir, "locked")).catch(() => null);
  return lock === null || Date.now() - lock.mtimeMs < INITIALIZING_MAX_AGE_MS;
}

export async function readRepo(env: Env, repo: Repo): Promise<RepoSnapshot> {
  const [listed, refs, url, fetchedAt] = await Promise.all([
    listWorktrees(env, repo.bare),
    readRefs(env, repo.bare),
    redactedUrl(env, repo.bare),
    lastFetchedAt(repo.gitDir),
  ]);
  const { locals, remotes } = refs;
  // for-each-ref skips a dangling origin/HEAD; git still names the default branch then.
  const head = refs.head ?? (await defaultBranch(env, repo.bare));

  const worktrees: RepoSnapshot["worktrees"] = [];
  for (const wt of listed) {
    if (wt.branch === null || !(await exists(wt.path))) continue;
    if (wt.initializing && (await stillCreating(wt.path))) continue;
    worktrees.push({ branch: wt.branch, path: wt.path });
  }

  // Read once, on the first count; without the default branch on origin, or when the log fails, git counts every branch.
  let offOrigin: Promise<{ graph: Map<string, string[]>; onOrigin: Set<string> } | null> | undefined;
  const readOffOrigin = async (): Promise<{ graph: Map<string, string[]>; onOrigin: Set<string> } | null> => {
    if (head === null || !remotes.has(head)) return null;
    // One branch pointing to a missing commit fails the log of all of them; the others can still be counted.
    const graph = await nullOnGitError(readGraph(env, repo.bare, head));
    return graph && { graph, onOrigin: reachable(graph, remotes.values()) };
  };

  const revCount = async (...range: string[]): Promise<number> => Number(await git(env, ["rev-list", "--count", ...range], { cwd: repo.bare }));
  const ahead = oncePerBranch(async (branch) => {
    const local = locals.get(branch);
    const computed = local === undefined ? null : await (offOrigin ??= readOffOrigin());
    return computed ? reachable(computed.graph, [local!], computed.onOrigin).size : revCount(`${LOCAL}${branch}`, "--not", "--remotes=origin");
  });
  const behind = oncePerBranch(async (branch) => {
    const remote = remotes.get(branch);
    if (remote === undefined) return null;
    return locals.get(branch) === remote ? 0 : revCount(`${LOCAL}${branch}..${REMOTE}${branch}`);
  });
  const counts = async (branch: string): Promise<Counts> => {
    const [a, b] = await settleAll<number | null>([ahead(branch), behind(branch)]);
    return { ahead: a!, behind: b! };
  };
  const readableCounts = async (branch: string): Promise<ReadableCounts> => {
    const [a, b] = await settleAll([nullOnGitError(ahead(branch)), nullOnGitError(behind(branch))]);
    return { ahead: a!, behind: b! };
  };

  return { worktrees, locals, remotes, defaultBranch: head, url, lastFetchedAt: fetchedAt, counts, readableCounts };
}

/** The number of files `git status` reports for a worktree; every file of a new folder counts. */
export async function countChanges(env: Env, worktree: string): Promise<number> {
  const out = await gitRaw(env, ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: worktree });
  const fields = out.split("\0");
  let changes = 0;
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (field === "") continue;
    changes++;
    // A rename or copy is followed by its old path as a field of its own.
    if (/^(?:[RC].|.[RC]) /.test(field)) i++;
  }
  return changes;
}
