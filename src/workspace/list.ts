import { readdir } from "node:fs/promises";
import { ToolError } from "../tools/types.js";
import { redactUserinfo } from "./redact.js";
import {
  assertOriginSupported,
  discoverProjects,
  externalRepo,
  fetchRemote,
  openProjectRoots,
  resolveRepo,
  serialise,
  toToolError,
  usableRoot,
  type Env,
  type Repo,
} from "./core.js";
import { settleAll } from "./limit.js";
import { detectExternals, externalName } from "./locate.js";
import { countChanges, readRepo } from "./reader.js";
import type { BranchEntry, ListReposResult, RepoEntry, WorkspaceCallContext, WorkspaceWarning, WorktreeSummary } from "./types.js";

/** `fetch: true` of a listing: a failed fetch is a warning and the last known state is listed. */
export async function fetchForListing(env: Env, repo: Repo, warnings: WorkspaceWarning[]): Promise<void> {
  await assertOriginSupported(env, repo);
  try {
    await fetchRemote(env, repo.bare, false, repo.external);
  } catch (err) {
    const failure = toToolError(err);
    if (!(failure instanceof ToolError) || failure.code !== "git_error") throw failure;
    warnings.push({ kind: "fetch_failed", message: failure.message });
  }
}

/** One repository's entry; with `detail` (the single-repository form) it carries projects and every branch. */
async function entryFor(env: Env, repo: Repo, detail?: { ctx?: WorkspaceCallContext; openRoots: Set<string> }): Promise<RepoEntry> {
  const snapshot = await readRepo(env, repo);
  const worktrees = await settleAll(
    snapshot.worktrees.map(async ({ branch, path }): Promise<WorktreeSummary> => {
      const reads = [snapshot.counts(branch), countChanges(env, path), detail ? discoverProjects(env, path, detail.ctx, detail.openRoots) : Promise.resolve(undefined)] as const;
      // Every read has to settle before a failure ends the call (no git process outlives the repository queue).
      await Promise.allSettled(reads);
      const [{ ahead, behind }, changes, projects] = await Promise.all(reads);
      return { branch, path, dirty: changes > 0, changes, ahead, behind, ...(projects ? { projects } : {}) };
    }),
  );
  worktrees.sort((a, b) => a.branch.localeCompare(b.branch));
  const entry: RepoEntry = { repo: repo.name, kind: repo.external ? "external" : "workspace", ...(repo.external ? { name: externalName(repo.name) } : {}), url: snapshot.url, default_branch: snapshot.defaultBranch, worktrees, last_fetched_at: snapshot.lastFetchedAt };
  if (!detail) return entry;

  const { locals, remotes } = snapshot;
  const paths = new Map(worktrees.map((w) => [w.branch, w.path]));
  entry.branches = await settleAll(
    [...new Set([...locals.keys(), ...remotes.keys()])].sort().map(async (branch): Promise<BranchEntry> => {
      const local = locals.has(branch);
      // A branch without a worktree may be damaged; one with a worktree was counted above.
      const count = local ? await snapshot.readableCounts(branch) : { ahead: null, behind: null };
      return { branch, local, remote: remotes.has(branch), ahead: count.ahead, behind: count.behind, worktree: paths.get(branch) ?? null };
    }),
  );
  return entry;
}

export async function listRepos(env: Env, input: { repo?: string; fetch?: boolean }, ctx?: WorkspaceCallContext): Promise<ListReposResult> {
  if (input.fetch === true && input.repo === undefined) throw new ToolError("validation_failed", "fetch needs a repo — it fetches one repository");
  const root = await usableRoot(env);
  const warnings: WorkspaceWarning[] = [];
  // Reading never contacts the remote, also in a partial clone; only `fetch: true` does.
  const read: Env = { ...env, localOnly: true };

  if (input.repo !== undefined) {
    const repo = await resolveRepo(read, input.repo, ctx);
    const entry = await serialise(repo.key, async () => {
      if (input.fetch === true) await fetchForListing(env, repo, warnings);
      return entryFor(read, repo, { ctx, openRoots: await openProjectRoots(ctx) });
    });
    return { workspace_root: env.root.path, repos: [entry], agents: ctx?.listAgents?.() ?? [], warnings };
  }

  const unreadable = (repo: string, err: unknown, kind: WorkspaceWarning["kind"] = "external_unreadable"): void => {
    const failure = toToolError(err);
    warnings.push({ kind, repo: redactUserinfo(repo), message: redactUserinfo(failure instanceof Error ? failure.message : String(failure)) });
  };
  const workspaceEntries = async (): Promise<(RepoEntry | null)[]> => {
    const names = (await readdir(root).catch(() => [])).sort();
    return settleAll(
      names.map(async (name) => {
        const repo = await resolveRepo(read, name).catch(() => null);
        if (!repo) return null;
        try {
          return await serialise(repo.key, () => entryFor(read, repo));
        } catch (err) {
          unreadable(name, err, "repo_unreadable");
          return null;
        }
      }),
    );
  };
  const externalEntries = async (): Promise<(RepoEntry | null)[]> => {
    const externals = await detectExternals(read, ctx, unreadable);
    return settleAll(
      externals.map(async (external) => {
        try {
          const repo = await externalRepo(read, external.id);
          return await serialise(repo.key, () => entryFor(read, repo));
        } catch (err) {
          unreadable(external.id, err);
          return null;
        }
      }),
    );
  };
  const [workspace = [], external = []] = await settleAll([workspaceEntries(), externalEntries()]);
  const repos = [...workspace, ...external].filter((entry) => entry !== null);
  return { workspace_root: env.root.path, repos, agents: ctx?.listAgents?.() ?? [], warnings };
}
