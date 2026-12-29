/**
 * `list_repos {recent}` (ADR-017): the branches changed last across the repositories. Every branch gets its time
 * from the shared reader; only the returned rows are compared with the default branch. Nothing here waits in a
 * repository's queue and nothing is stored but what immutable commits decide.
 */
import { lstat, readdir } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { FsStore } from "../store/fs-store.js";
import { ToolError } from "../tools/types.js";
import { changedFiles, designChanges, diffFiles, type ChangedFile } from "./changes.js";
import { discoverProjects, externalRepo, git, gitProbe, openProjectRoots, resolveRepo, serialise, toToolError, usableRoot, type Env, type Repo } from "./core.js";
import { settleAll } from "./limit.js";
import { fetchForListing } from "./list.js";
import { externalName, externalsOf, locateFolders, type LocatedFolder } from "./locate.js";
import { reachable, readRepo, readStatus, seconds, type RepoSnapshot, type StatusEntry } from "./reader.js";
import { redactUserinfo } from "./redact.js";
import type { BranchChange, ChangeSummary, DesignItem, RecentRepo, RecentReposResult, WorkspaceCallContext, WorkspaceProject, WorkspaceWarning } from "./types.js";

/** The time limit of each git call here (ADR-017 §5). */
const TIMEOUT_MS = 10_000;
/** Status entries whose file time is looked at (ADR-017 §1). */
const TIMED_ENTRIES = 1000;
const CACHE_LIMIT = 500;
/** Screen names of a summary. */
const SCREEN_NAMES = 3;

/** `merge-base` and the committed change set of one tip against one default commit; commits never change. */
type Committed = { base: string; files?: ChangedFile[] };
const cache = new Map<string, Committed>();

function remember(key: string, value: Committed): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
}

/** What `git status` said about a worktree; `entries` is `null` when it cannot be read. */
type Worktree = { path: string; entries: StatusEntry[] | null; times: Map<string, number>; error?: unknown };

/** A branch with its time, and the rest of its row to be read if it is returned. */
type Candidate = { repo: string; branch: string; at: number | null; row: () => Promise<BranchChange> };

type Call = { env: Env; ctx?: WorkspaceCallContext; openRoots: Set<string>; warnings: WorkspaceWarning[] };

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

const newest = (times: (number | null | undefined)[]): number | null => {
  let result: number | null = null;
  for (const time of times) if (typeof time === "number" && (result === null || time > result)) result = time;
  return result;
};

/** Never later than now: a wrong clock must not pin a row to the top. */
const notAfterNow = (ms: number | null): number | null => (ms === null ? null : Math.min(ms, Date.now()));

/** One warning per kind, repository and message; `branch` names the branch or worktree it is about. */
function warn(call: Call, kind: WorkspaceWarning["kind"], repo: string, err: unknown, branch?: string): void {
  const failure = toToolError(err);
  const reason = redactUserinfo(failure instanceof Error ? failure.message : String(failure));
  const message = branch === undefined ? reason : `branch "${branch}": ${reason}`;
  if (!call.warnings.some((w) => w.kind === kind && w.repo === redactUserinfo(repo) && w.message === message)) {
    call.warnings.push({ kind, repo: redactUserinfo(repo), message });
  }
}

const isTimeout = (err: unknown): boolean => err instanceof ToolError && err.reason === "timeout";

const unreadableKind = (repo: Repo): WorkspaceWarning["kind"] => (repo.external ? "external_unreadable" : "repo_unreadable");

const mtime = async (path: string): Promise<number | null> => (await lstat(path).catch(() => null))?.mtimeMs ?? null;

/** The time of the nearest folder above `path` that still exists, the worktree itself at the latest. */
async function folderTime(worktree: string, path: string): Promise<number | null> {
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    const time = await mtime(folder === "." ? worktree : join(worktree, folder));
    if (time !== null || folder === ".") return time;
  }
}

/** The time of each uncommitted path (ADR-017 §1a); a path that is gone takes its folder's. */
async function fileTimes(worktree: string, entries: StatusEntry[]): Promise<Map<string, number>> {
  const times = new Map<string, number>();
  const note = (path: string, time: number | null): void => {
    if (time !== null) times.set(path, time);
  };
  await Promise.all(
    entries.slice(0, TIMED_ENTRIES).map(async ({ path, oldPath }) => {
      note(path, (await mtime(join(worktree, path))) ?? (await folderTime(worktree, path)));
      if (oldPath !== undefined) note(oldPath, await folderTime(worktree, oldPath));
    }),
  );
  return times;
}

async function readWorktree(env: Env, path: string): Promise<Worktree> {
  try {
    const entries = await readStatus(env, path);
    return { path, entries, times: await fileTimes(path, entries) };
  } catch (err) {
    return { path, entries: null, times: new Map(), error: err };
  }
}

/** The newest author date (ms) of the branch's own commits (ADR-017 §1b). */
async function ownCommitTime(call: Call, repo: Repo, snapshot: RepoSnapshot, branch: string): Promise<number | null> {
  const local = snapshot.locals.get(branch);
  const remote = snapshot.remotes.get(branch);
  const head = snapshot.defaultBranch;
  const known = head !== null && snapshot.remotes.has(head);
  const own = async (): Promise<number | null> => {
    const tips = [local, remote].filter((tip): tip is string => tip !== undefined);
    // The default branch, and every branch without a known default: the tip's own date.
    if (!known || branch === head) return tips[0] === undefined ? null : snapshot.tipDate(tips[0]);
    const graph = await snapshot.graph();
    if (graph) return newest([...reachable(graph, tips)].map((commit) => graph.get(commit)!).filter((c) => c.parents.length < 2).map((c) => c.at));
    // The log of all branches failed: ask for this one.
    const out = await git(call.env, ["log", "--no-show-signature", "--no-merges", "--format=%at", ...tips, "--not", `refs/remotes/origin/${head}`, "--"], { cwd: repo.bare });
    return newest(out.split("\n").map(seconds));
  };
  const found = await own().catch((err: unknown) => {
    // A commit git cannot read has no date (a damaged branch); running out of time is worth a warning.
    if (isTimeout(err)) warn(call, unreadableKind(repo), repo.name, err, branch);
    else if (!(err instanceof ToolError)) throw err;
    return null;
  });
  return found === null ? null : found * 1000;
}

/** Why the details of a worktree's row cannot be read, or `undefined` (ADR-017 §5). */
async function problemOf(snapshot: RepoSnapshot, branch: string, worktree: Worktree): Promise<unknown> {
  const tip = snapshot.locals.get(branch);
  try {
    // git status still answers for a branch whose commit is missing in some states.
    if (tip !== undefined) await snapshot.tipDate(tip);
  } catch (err) {
    return err;
  }
  return worktree.entries === null ? worktree.error : undefined;
}

/** The merge-base with the default branch and, for a clean worktree, the files between it and the tip. */
async function changesOf(env: Env, repo: Repo, snapshot: RepoSnapshot, branch: string, worktree: Worktree): Promise<{ from: string | null; files: ChangedFile[] }> {
  const entries = worktree.entries!;
  const tip = snapshot.locals.get(branch);
  const untracked = entries.filter((e) => e.code === "??").map((e) => e.path);
  // An unborn branch: everything in the worktree is new.
  if (tip === undefined) return { from: null, files: entries.map((e) => ({ path: e.path, status: "added" })) };

  const onDefault = snapshot.defaultBranch === null ? undefined : snapshot.remotes.get(snapshot.defaultBranch);
  const key = `${repo.gitDir}\0${onDefault}\0${tip}`;
  let committed = cache.get(key);
  if (!committed) {
    // No common history, like an unknown default branch, leaves only the uncommitted work.
    const base = onDefault === undefined || onDefault === tip ? tip : await gitProbe(env, ["merge-base", tip, onDefault], { cwd: worktree.path });
    committed = { base: base ?? tip };
    if (base !== null) remember(key, committed);
  }
  const { base } = committed;
  if (entries.length > 0) return { from: base, files: await changedFiles(env, worktree.path, base, untracked) };
  if (!committed.files) {
    // Between two commits, so the answer holds for as long as they are the key.
    committed.files = base === tip ? [] : await diffFiles(env, worktree.path, base, tip);
  }
  return { from: base, files: committed.files };
}

function summaryOf(items: DesignItem[], otherFiles: number, screenTimes: Map<string, number>): ChangeSummary {
  const screens = items.filter((item) => item.kind === "screen");
  const timeOf = (item: DesignItem): number => screenTimes.get(`${item.project}\0${item.name}`) ?? -1;
  const ordered = [...screens].sort((a, b) => timeOf(b) - timeOf(a) || a.name.localeCompare(b.name));
  const summary: ChangeSummary = { screens: ordered.slice(0, SCREEN_NAMES).map((item) => item.name), screen_count: screens.length };
  const count = (kind: DesignItem["kind"]): number => items.filter((item) => item.kind === kind).length;
  const counts = { components: count("component"), patterns: count("pattern"), tokens: count("token"), mockups: count("mockup"), use_cases: count("use_case"), other_files: otherFiles };
  for (const [name, value] of Object.entries(counts) as [keyof typeof counts, number][]) if (value > 0) summary[name] = value;
  return summary;
}

/** Projects, and what the worktree changes in them; projects with changes come first. */
async function describeWorktree(call: Call, repo: Repo, snapshot: RepoSnapshot, branch: string, worktree: Worktree): Promise<{ projects: WorkspaceProject[]; changed: ChangeSummary }> {
  const projects = await discoverProjects(call.env, worktree.path, call.ctx, call.openRoots);
  const { from, files } = await changesOf(call.env, repo, snapshot, branch, worktree);
  const screenTimes = new Map<string, number>();
  const changes = await designChanges(call.env, worktree.path, from ?? "", files, {
    projectDirs: projects.map((p) => p.dir),
    onScreenFile: (project, name, path) => {
      const key = `${project}\0${name}`;
      const time = newest([screenTimes.get(key), worktree.times.get(path)]);
      if (time !== null) screenTimes.set(key, time);
    },
  });
  const changedDirs = new Set(changes.items.map((item) => item.project));
  const ordered = [...projects].sort((a, b) => Number(changedDirs.has(b.dir)) - Number(changedDirs.has(a.dir)));
  return { projects: ordered, changed: summaryOf(changes.items, changes.other_files, screenTimes) };
}

/** Every branch of one repository with its time; a failure here leaves the repository out. */
async function scan(call: Call, repo: Repo): Promise<{ entry: RecentRepo; candidates: Candidate[] }> {
  const snapshot = await readRepo(call.env, repo, { dates: true });
  // Read here, so that a log that runs out of time fails the repository instead of every branch in turn.
  await snapshot.graph();
  const paths = new Map(snapshot.worktrees.map((w) => [w.branch, w.path]));
  const worktrees = new Map(await settleAll([...paths].map(async ([branch, path]) => [branch, await readWorktree(call.env, path)] as const)));
  // Reported here and not with the row: an unreadable worktree sinks without its file times and may be cut.
  const unreadable = new Set<string>();
  await settleAll(
    [...worktrees].map(async ([branch, worktree]) => {
      const problem = await problemOf(snapshot, branch, worktree);
      if (problem === undefined) return;
      unreadable.add(branch);
      warn(call, "worktree_unreadable", repo.name, problem, branch);
    }),
  );
  const branches = [...new Set([...snapshot.locals.keys(), ...snapshot.remotes.keys(), ...paths.keys()])];

  const candidates = await settleAll(
    branches.map(async (branch): Promise<Candidate> => {
      const worktree = worktrees.get(branch);
      const at = notAfterNow(newest([await ownCommitTime(call, repo, snapshot, branch), ...(worktree?.times.values() ?? [])]));
      return { repo: repo.name, branch, at, row: () => rowOf(call, repo, snapshot, { branch, at, worktree, unreadable: unreadable.has(branch) }) };
    }),
  );
  const entry: RecentRepo = {
    repo: repo.name,
    kind: repo.external ? "external" : "workspace",
    ...(repo.external ? { name: externalName(repo.name) } : {}),
    url: snapshot.url,
    default_branch: snapshot.defaultBranch,
    last_fetched_at: snapshot.lastFetchedAt,
    changed_at: iso(newest(candidates.map((c) => c.at))),
    branch_count: branches.length,
  };
  return { entry, candidates };
}

/** One returned row. It never fails: what cannot be read stays `null`, with a warning. */
async function rowOf(call: Call, repo: Repo, snapshot: RepoSnapshot, scanned: { branch: string; at: number | null; worktree?: Worktree; unreadable: boolean }): Promise<BranchChange> {
  const { branch, at, worktree } = scanned;
  const local = snapshot.locals.has(branch);
  const upstream = snapshot.upstreams.get(branch);
  const originRef = "refs/remotes/origin/";
  const gone = upstream?.startsWith(originRef) === true && !snapshot.remotes.has(upstream.slice(originRef.length));
  let counts: { ahead: number | null; behind: number | null } = { ahead: null, behind: null };
  if (local) {
    try {
      counts = await snapshot.readableCounts(branch);
    } catch (err) {
      warn(call, unreadableKind(repo), repo.name, err, branch);
    }
  }
  const row: BranchChange = {
    repo: repo.name,
    branch,
    ...(branch === snapshot.defaultBranch ? { default: true as const } : {}),
    changed_at: iso(at),
    local,
    remote: snapshot.remotes.has(branch),
    ...(gone ? { gone: true as const } : {}),
    worktree: worktree?.path ?? null,
    uncommitted: null,
    ...counts,
    projects: [],
    changed: null,
  };
  if (!worktree || scanned.unreadable) return row;
  try {
    const described = await describeWorktree(call, repo, snapshot, branch, worktree);
    return { ...row, uncommitted: worktree.entries!.length, ...described };
  } catch (err) {
    warn(call, "worktree_unreadable", repo.name, err, branch);
    return row;
  }
}

/** Project folders that belong to no listed repository (ADR-017 §4), each with its last write. */
async function plainFolders(located: LocatedFolder[], listed: Set<string>): Promise<{ project: string; changed_at: string | null }[]> {
  const outside = located.filter(({ found }) => found === null || !listed.has(found.repo));
  return settleAll(
    outside.map(async ({ candidate }) => {
      const written = await new FsStore(candidate).lastWriteAt().catch(() => undefined);
      return { project: candidate, changed_at: written === undefined ? null : iso(notAfterNow(Date.parse(written))) };
    }),
  );
}

export async function recentRepos(env: Env, input: { repo?: string; fetch?: boolean; recent: number }, ctx?: WorkspaceCallContext): Promise<RecentReposResult> {
  if (input.fetch === true && input.repo === undefined) throw new ToolError("validation_failed", "fetch needs a repo — it fetches one repository");
  const root = await usableRoot(env);
  const call: Call = { env: { root: env.root, seam: { ...env.seam, timeoutMs: env.seam.timeoutMs ?? TIMEOUT_MS } }, ctx, openRoots: await openProjectRoots(ctx), warnings: [] };

  let located: LocatedFolder[] = [];
  let repos: Repo[];
  if (input.repo !== undefined) {
    const named = input.repo;
    // A repository that cannot be read is a warning here too; an unknown one is still refused.
    const gitFailure = (err: unknown): null => {
      if (!(err instanceof ToolError) || err.code !== "git_error") throw err;
      warn(call, isAbsolute(named) ? "external_unreadable" : "repo_unreadable", named, err);
      return null;
    };
    const repo = await resolveRepo(call.env, named, ctx).catch(gitFailure);
    // The fetch waits its turn in the repository's queue; the read after it does not.
    if (repo && input.fetch === true) {
      await serialise(repo.key, () => fetchForListing(env, repo, call.warnings)).catch((err: unknown) => {
        if (!(err instanceof ToolError) || err.code !== "git_error") throw err;
        call.warnings.push({ kind: "fetch_failed", message: err.message });
      });
    }
    repos = repo ? [repo] : [];
  } else {
    const workspace = async (): Promise<(Repo | null)[]> => {
      const names = (await readdir(root).catch(() => [])).sort();
      return settleAll(names.map((name) => resolveRepo(call.env, name).catch(() => null)));
    };
    const externals = async (): Promise<(Repo | null)[]> => {
      located = await locateFolders(call.env, ctx, (folder, err) => warn(call, "external_unreadable", folder, err));
      return settleAll(
        externalsOf(located).map((external) =>
          externalRepo(call.env, external.id).catch((err: unknown) => {
            warn(call, "external_unreadable", external.id, err);
            return null;
          }),
        ),
      );
    };
    const [first = [], second = []] = await settleAll([workspace(), externals()]);
    repos = [...first, ...second].filter((repo) => repo !== null);
  }

  const scanned = (
    await settleAll(
      repos.map((repo) =>
        scan(call, repo).catch((err: unknown) => {
          warn(call, unreadableKind(repo), repo.name, err);
          return null;
        }),
      ),
    )
  ).filter((result) => result !== null);

  const candidates = scanned.flatMap((result) => result.candidates);
  // Newest first; without a time last, by repository and name.
  candidates.sort((a, b) => (b.at ?? -1) - (a.at ?? -1) || a.repo.localeCompare(b.repo) || a.branch.localeCompare(b.branch));
  const recent = await settleAll(candidates.slice(0, input.recent).map((candidate) => candidate.row()));

  const listed = new Set(scanned.map((result) => result.entry.repo));
  return {
    workspace_root: env.root.path,
    repos: scanned.map((result) => result.entry),
    recent,
    ...(input.repo === undefined ? { folders: await plainFolders(located, listed) } : {}),
    agents: ctx?.listAgents?.() ?? [],
    warnings: call.warnings,
  };
}
