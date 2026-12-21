import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { ToolError } from "../tools/types.js";
import { redactUserinfo } from "./redact.js";
import {
  assertOriginSupported,
  defaultBranch,
  discoverProjects,
  externalRepo,
  exists,
  fetchRemote,
  git,
  gitProbe,
  listWorktrees,
  redactedUrl,
  resolveRepo,
  serialise,
  toToolError,
  usableRoot,
  type Env,
  type Repo,
} from "./core.js";
import { detectExternals, externalName } from "./locate.js";
import type { BranchEntry, ListReposResult, RepoEntry, WorkspaceCallContext, WorkspaceWarning, WorktreeSummary } from "./types.js";

const REPO_REFS = ["refs/heads", "refs/remotes/origin"];

/** `ahead` and `behind` of a local branch against what origin has. */
async function counts(env: Env, bare: string, branch: string): Promise<{ ahead: number; behind: number | null }> {
  const ahead = Number(await git(env, ["rev-list", "--count", `refs/heads/${branch}`, "--not", "--remotes=origin"], { cwd: bare }));
  const remote = await gitProbe(env, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`], { cwd: bare });
  const behind = remote === null ? null : Number(await git(env, ["rev-list", "--count", `refs/heads/${branch}..refs/remotes/origin/${branch}`], { cwd: bare }));
  return { ahead, behind };
}

/** When the repository was last fetched: the mtime of `.bare/FETCH_HEAD`, null if it never was. */
async function lastFetchedAt(gitDir: string): Promise<string | null> {
  const info = await stat(join(gitDir, "FETCH_HEAD")).catch(() => null);
  return info ? info.mtime.toISOString() : null;
}

async function entryFor(env: Env, repo: Repo, detailed: boolean, ctx?: WorkspaceCallContext): Promise<RepoEntry> {
  const worktrees: WorktreeSummary[] = [];
  const paths = new Map<string, string>();
  for (const wt of await listWorktrees(env, repo.bare)) {
    if (wt.branch === null || !(await exists(wt.path))) continue;
    paths.set(wt.branch, wt.path);
    const { ahead, behind } = await counts(env, repo.bare, wt.branch);
    const changes = (await git(env, ["status", "--porcelain"], { cwd: wt.path })).split("\n").filter(Boolean).length;
    worktrees.push({
      branch: wt.branch,
      path: wt.path,
      dirty: changes > 0,
      changes,
      ahead,
      behind,
      ...(detailed ? { projects: await discoverProjects(env, wt.path, ctx) } : {}),
    });
  }
  worktrees.sort((a, b) => a.branch.localeCompare(b.branch));
  const entry: RepoEntry = { repo: repo.name, kind: repo.external ? "external" : "workspace", ...(repo.external ? { name: externalName(repo.name) } : {}), url: await redactedUrl(env, repo.bare), default_branch: await defaultBranch(env, repo.bare), worktrees, last_fetched_at: await lastFetchedAt(repo.gitDir) };
  if (!detailed) return entry;

  const names = (await git(env, ["for-each-ref", "--format=%(refname)", ...REPO_REFS], { cwd: repo.bare })).split("\n").filter(Boolean);
  const locals = new Set(names.filter((n) => n.startsWith("refs/heads/")).map((n) => n.slice("refs/heads/".length)));
  const remotes = new Set(names.filter((n) => n.startsWith("refs/remotes/origin/")).map((n) => n.slice("refs/remotes/origin/".length)).filter((n) => n !== "HEAD"));
  const branches: BranchEntry[] = [];
  for (const branch of [...new Set([...locals, ...remotes])].sort()) {
    const local = locals.has(branch);
    const count = local ? await counts(env, repo.bare, branch) : { ahead: null, behind: null };
    branches.push({ branch, local, remote: remotes.has(branch), ahead: count.ahead, behind: count.behind, worktree: paths.get(branch) ?? null });
  }
  entry.branches = branches;
  return entry;
}

export async function listRepos(env: Env, input: { repo?: string; fetch?: boolean }, ctx?: WorkspaceCallContext): Promise<ListReposResult> {
  if (input.fetch === true && input.repo === undefined) throw new ToolError("validation_failed", "fetch needs a repo — it fetches one repository");
  const root = await usableRoot(env);
  const warnings: WorkspaceWarning[] = [];

  if (input.repo !== undefined) {
    const repo = await resolveRepo(env, input.repo, ctx);
    const entry = await serialise(repo.key, async () => {
      if (input.fetch === true) {
        await assertOriginSupported(env, repo);
        try {
          await fetchRemote(env, repo.bare, false, repo.external);
        } catch (err) {
          const failure = toToolError(err);
          if (!(failure instanceof ToolError) || failure.code !== "git_error") throw failure;
          warnings.push({ kind: "fetch_failed", message: failure.message });
        }
      }
      return entryFor(env, repo, true, ctx);
    });
    return { workspace_root: env.root.path, repos: [entry], agents: ctx?.listAgents?.() ?? [], warnings };
  }

  const names = (await readdir(root).catch(() => [])).sort();
  const repos: RepoEntry[] = [];
  for (const name of names) {
    const repo = await resolveRepo(env, name).catch(() => null);
    if (repo) repos.push(await serialise(repo.key, () => entryFor(env, repo, false, ctx)));
  }
  const unreadable = (repo: string, err: unknown): void => {
    const failure = toToolError(err);
    warnings.push({ kind: "external_unreadable", repo: redactUserinfo(repo), message: redactUserinfo(failure instanceof Error ? failure.message : String(failure)) });
  };
  for (const external of await detectExternals(env, ctx, unreadable)) {
    try {
      const repo = await externalRepo(env, external.id);
      repos.push(await serialise(repo.key, () => entryFor(env, repo, false, ctx)));
    } catch (err) {
      unreadable(external.id, err);
    }
  }
  return { workspace_root: env.root.path, repos, agents: ctx?.listAgents?.() ?? [], warnings };
}
