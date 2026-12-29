/**
 * What `list_repos` reads of one repository, with a fixed number of git calls (ADR-017 §5): the worktrees, one
 * `for-each-ref`, one `log` of the commits not on the default branch (`ahead` is computed from it in memory) and
 * the origin URL; `status` once per worktree. Independent of the response shape.
 */
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ToolError } from "../tools/types.js";
import { defaultBranch, exists, git, gitCapped, gitRaw, listWorktrees, redactedUrl, type Env, type Repo } from "./core.js";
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
  /** Local branch to its configured upstream ref, only for branches that have one. */
  upstreams: Map<string, string>;
  defaultBranch: string | null;
  url: string | null;
  /** The mtime of `FETCH_HEAD`, `null` if the repository was never fetched. */
  lastFetchedAt: string | null;
  /** `ahead` and `behind` of a local branch against what origin has. */
  counts: (branch: string) => Promise<Counts>;
  /** The same, with `null` instead of a git error (a damaged branch); a timeout still throws. */
  readableCounts: (branch: string) => Promise<ReadableCounts>;
  /** The commits off the default branch; `null` when it is unknown or the log fails. Read once. */
  graph: () => Promise<Graph | null>;
  /** The author date (seconds) of a tip commit, `null` when it has none; fails when git cannot read the commit. */
  tipDate: (commit: string) => Promise<number | null>;
};

/** `at` is the author date in seconds, `null` for a commit without one. */
export type Commit = { at: number | null; parents: string[] };
export type Graph = Map<string, Commit>;

/** A git call that failed, as opposed to one that ran out of time. */
const isGitError = (err: unknown): boolean => err instanceof ToolError && err.reason !== "timeout";

export async function nullOnGitError<T>(read: Promise<T>): Promise<T | null> {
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

/** A date as git prints it (`%at`, `%(authordate:unix)`); `null` when the commit has none. */
export function seconds(text: string): number | null {
  const value = Number(text);
  return text.trim() === "" || !Number.isFinite(value) ? null : value;
}

async function lastFetchedAt(gitDir: string): Promise<string | null> {
  const info = await stat(join(gitDir, "FETCH_HEAD")).catch(() => null);
  return info ? info.mtime.toISOString() : null;
}

/** `broken` holds the full names of the refs git left out with a warning. */
type Refs = { locals: Map<string, string>; remotes: Map<string, string>; upstreams: Map<string, string>; dates: Map<string, number | null>; head: string | null; broken: string[] };

/** Far above any ref listing; the output is read whole. */
const REFS_BYTES = 256 * 1024 * 1024;

async function readRefs(env: Env, bare: string, dated: boolean): Promise<Refs> {
  const format = `%(refname)%00%(objectname)%00%(symref)%00%(upstream)${dated ? "%00%(authordate:unix)" : ""}`;
  // An empty or garbage ref file does not fail git: the ref is left out and only stderr says so.
  const { stdout: out, stderr } = await gitCapped(env, ["for-each-ref", `--format=${format}`, "refs/heads", "refs/remotes/origin"], { cwd: bare, maxStdoutBytes: REFS_BYTES });
  const broken = [...stderr.matchAll(/^warning: ignoring broken ref (.+)$/gm)].map((match) => match[1]!);
  const refs: Refs = { locals: new Map(), remotes: new Map(), upstreams: new Map(), dates: new Map(), head: null, broken };
  for (const line of out.split("\n")) {
    const [ref = "", commit = "", symref = "", upstream = "", date = ""] = line.split("\0");
    if (dated && commit !== "") refs.dates.set(commit, seconds(date));
    if (ref === `${REMOTE}HEAD`) refs.head = symref.startsWith(REMOTE) ? symref.slice(REMOTE.length) : null;
    else if (ref.startsWith(LOCAL)) {
      refs.locals.set(ref.slice(LOCAL.length), commit);
      if (upstream !== "") refs.upstreams.set(ref.slice(LOCAL.length), upstream);
    } else if (ref.startsWith(REMOTE)) refs.remotes.set(ref.slice(REMOTE.length), commit);
  }
  return refs;
}

/**
 * The refs with the author date of every tip. git reads the commits for the dates and fails on one that is missing;
 * then the refs are read without them. A damaged ref under `refs/remotes/origin/` fails the repository (ADR-017 §5),
 * whether git stumbles over its commit or only warns about its file.
 */
async function readDatedRefs(env: Env, bare: string): Promise<Refs> {
  const dated = await nullOnGitError(readRefs(env, bare, true));
  const refs = dated ?? (await readRefs(env, bare, false));
  const origin = refs.broken.find((ref) => ref.startsWith(REMOTE) && ref !== `${REMOTE}HEAD`);
  if (origin !== undefined) throw new ToolError("git_error", `the ref ${origin} cannot be read`, "git_failed");
  // Without a matching ref `log` would fall back to HEAD.
  if (!dated && refs.remotes.size > 0) await git(env, ["log", "--no-walk", "--no-show-signature", "--format=%H", "--remotes=origin", "--"], { cwd: bare });
  return refs;
}

/** The commits not on the default branch, each with its author date and parents. */
async function readGraph(env: Env, bare: string, fallback: string): Promise<Graph> {
  const out = await git(env, ["log", "--no-show-signature", "--format=%H %at %P", "--branches", "--remotes=origin", "--not", `${REMOTE}${fallback}`, "--"], { cwd: bare });
  const graph: Graph = new Map();
  for (const line of out.split("\n").filter(Boolean)) {
    // Empty fields stay: a commit without a date has an empty one before its parents.
    const [commit = "", at = "", ...parents] = line.split(" ");
    graph.set(commit, { at: seconds(at), parents: parents.filter(Boolean) });
  }
  return graph;
}

/** The commits of `graph` reachable from `tips`, not walking into `stop`. A commit outside the graph is on the default branch. */
export function reachable(graph: Graph, tips: Iterable<string>, stop: Set<string> = new Set()): Set<string> {
  const seen = new Set<string>();
  const next = [...tips];
  while (next.length > 0) {
    const commit = next.pop()!;
    const parents = graph.get(commit)?.parents;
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

/** With `dates` the tips carry their author date, at the price of reading each tip commit. */
export async function readRepo(env: Env, repo: Repo, options: { dates?: boolean } = {}): Promise<RepoSnapshot> {
  const [listed, refs, url, fetchedAt] = await Promise.all([
    listWorktrees(env, repo.bare),
    options.dates ? readDatedRefs(env, repo.bare) : readRefs(env, repo.bare, false),
    redactedUrl(env, repo.bare),
    lastFetchedAt(repo.gitDir),
  ]);
  const { locals, remotes, upstreams } = refs;
  // for-each-ref skips a dangling origin/HEAD; git still names the default branch then.
  const head = refs.head ?? (await defaultBranch(env, repo.bare));

  const worktrees: RepoSnapshot["worktrees"] = [];
  for (const wt of listed) {
    if (wt.branch === null || !(await exists(wt.path))) continue;
    if (wt.initializing && (await stillCreating(wt.path))) continue;
    worktrees.push({ branch: wt.branch, path: wt.path });
  }

  // Read once, on the first count; without the default branch on origin, or when the log fails, git counts every branch.
  let offOrigin: Promise<{ graph: Graph; onOrigin: Set<string> } | null> | undefined;
  const readOffOrigin = async (): Promise<{ graph: Graph; onOrigin: Set<string> } | null> => {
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

  const graph = async (): Promise<Graph | null> => (await (offOrigin ??= readOffOrigin()))?.graph ?? null;
  const tipDate = async (commit: string): Promise<number | null> => {
    const known = refs.dates.get(commit);
    if (known !== undefined) return known;
    return seconds(await git(env, ["log", "-1", "--no-show-signature", "--format=%at", commit, "--"], { cwd: repo.bare }));
  };

  return { worktrees, locals, remotes, upstreams, graph, tipDate, defaultBranch: head, url, lastFetchedAt: fetchedAt, counts, readableCounts };
}

/** One entry of `git status`: the two status letters, the path and, for a rename or copy, the old path. */
export type StatusEntry = { code: string; path: string; oldPath?: string };

/** `git status` of a worktree; every file of a new folder is an entry of its own. */
export async function readStatus(env: Env, worktree: string): Promise<StatusEntry[]> {
  const out = await gitRaw(env, ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: worktree });
  const fields = out.split("\0");
  const entries: StatusEntry[] = [];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (field === "") continue;
    const code = field.slice(0, 2);
    // A rename or copy is followed by its old path as a field of its own.
    entries.push({ code, path: field.slice(3), ...(/[RC]/.test(code) ? { oldPath: fields[++i]! } : {}) });
  }
  return entries;
}

/** The number of files `git status` reports for a worktree. */
export async function countChanges(env: Env, worktree: string): Promise<number> {
  return (await readStatus(env, worktree)).length;
}
