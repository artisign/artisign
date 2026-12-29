/**
 * Names and counts of what a branch without a worktree changes against the default branch (ADR-017 §9), read from
 * commits only: no checkout, no worktree, no index, no fetch.
 */
import { designChanges, diffFiles, folderOf, summaryOf } from "./changes.js";
import { gitRaw, isProjectFile, mergeBase, type Env, type Repo } from "./core.js";
import type { BranchChange, ChangeSummary } from "./types.js";

/** Rows one call computes at most; the rest are pending and filled by later calls. */
const ROWS_PER_CALL = 60;
/** As many as one call can return, so a repeated call never recomputes what the previous one computed. */
const CACHE_LIMIT = 5000;
const NULL_HOLDS_MS = 10 * 60_000;

/**
 * A summary holds as long as the commits are the key. `null` ends after a while: a failure may pass, and a history that
 * was cut short may be complete later.
 */
type Known = { changed: ChangeSummary | null; until?: number };
const cache = new Map<string, Known>();

function remember(key: string, value: Known): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
}

export type Names = Pick<BranchChange, "changed" | "changed_pending">;

/** The rows one call may still compute. */
export type NameBudget = { left: number };
export const nameBudget = (): NameBudget => ({ left: ROWS_PER_CALL });

async function summarise(env: Env, repo: Repo, tip: string, onDefault: string): Promise<ChangeSummary | null> {
  const base = await mergeBase(env, tip, onDefault, repo.bare);
  if (base === null) return null;
  const files = base === tip ? [] : await diffFiles(env, repo.bare, base, tip);
  if (files.length === 0) return summaryOf([], 0);
  const tree = await gitRaw(env, ["ls-tree", "-r", "--full-tree", "--name-only", "-z", tip], { cwd: repo.bare });
  const projectDirs = tree.split("\0").filter(isProjectFile).map(folderOf);
  const changes = await designChanges(env, repo.bare, base, files, { projectDirs, to: tip });
  return summaryOf(changes.items, changes.other_files);
}

/**
 * The names of one branch without a worktree. `ownCommits` is `false` when the tip holds nothing the default branch
 * lacks. Takes its place in the budget before it first waits, so calls in row order spend it on the newest rows.
 * Never fails: what git cannot answer is `null`, without a warning. Every `null` is asked again after 10 minutes.
 */
export async function branchNames(env: Env, repo: Repo, budget: NameBudget, branch: { tip: string; onDefault: string; ownCommits: boolean }): Promise<Names> {
  const { tip, onDefault, ownCommits } = branch;
  if (!ownCommits) return { changed: summaryOf([], 0) };
  const now = env.seam.now ?? Date.now;
  const key = `${repo.gitDir}\0${onDefault}\0${tip}`;
  const known = cache.get(key);
  if (known && (known.until === undefined || now() < known.until)) {
    remember(key, known);
    return { changed: known.changed };
  }
  if (budget.left === 0) return { changed: null, changed_pending: true };
  budget.left--;
  try {
    const changed = await summarise(env, repo, tip, onDefault);
    remember(key, { changed, ...(changed === null ? { until: now() + NULL_HOLDS_MS } : {}) });
    return { changed };
  } catch {
    remember(key, { changed: null, until: now() + NULL_HOLDS_MS });
    return { changed: null };
  }
}
