import type { Warning } from "../tools/types.js";
import type { AgentPresence } from "../daemon/presence.js";

/** What the workspace tools need from the calling context. */
export type WorkspaceCallContext = {
  source?: "agent" | "human";
  clientName?: string;
  listProjects?: () => Promise<{ name: string; root: string; open: boolean }[]>;
  /** The Folders set of the Open view: roots of open projects plus recent ones that still exist (ADR-016 §2). */
  listFolderRoots?: () => Promise<string[]>;
  /** The daemon's agent presence with `active` (ADR-016 §6). */
  listAgents?: () => AgentPresence[];
};

/** Where a folder lies in git (ADR-016 §1): the repository (workspace name or external id), its checked-out branch and worktree. */
export type LocatedRepo = { kind: "workspace" | "external"; repo: string; branch: string; worktree: string };

/** Test-only seam of `createWorkspace`; never reachable through product config or environment. */
export type WorkspaceTestSeam = {
  /** Lets a local absolute path through URL validation and the `file` transport, so tests can use bare repositories as remotes. */
  allowLocalRemotes?: boolean;
  /** Replaces the `git` executable (a stand-in script). */
  gitBinary?: string;
  /** Replaces the 600 s limit of clone's initial fetch. */
  cloneTimeoutMs?: number;
  /** Replaces the 120 s limit of every other call. */
  timeoutMs?: number;
  /** Replaces the 5 s between SIGTERM and SIGKILL. */
  killGraceMs?: number;
  /** Replaces the clock of the remembered failures of `list_repos {recent}`. */
  now?: () => number;
};

export type WorkspaceWarning = Warning & { kind: "fetch_failed" | "uncommitted_changes" | "external_unreadable" | "repo_unreadable" | "worktree_unreadable"; repo?: string };

export type WorkspaceProject = { dir: string; project: string; open: boolean };

export type WorktreeSummary = { branch: string; path: string; dirty: boolean; changes: number; ahead: number; behind: number | null; projects?: WorkspaceProject[] };

export type BranchEntry = { branch: string; local: boolean; remote: boolean; ahead: number | null; behind: number | null; worktree: string | null };

export type RepoEntry = {
  /** The id every tool takes as `repo`: the folder name of a workspace repository, the absolute path of an external one. */
  repo: string;
  kind: "workspace" | "external";
  /** Display name; only external entries carry it (their `repo` is a path). */
  name?: string;
  url: string | null;
  default_branch: string | null;
  last_fetched_at: string | null;
  worktrees: WorktreeSummary[];
  branches?: BranchEntry[];
};

export type ListReposResult = { workspace_root: string; repos: RepoEntry[]; agents: AgentPresence[]; warnings: WorkspaceWarning[] };

/** What a row's branch changes against the default branch (ADR-017 §3); counts of 0 are left out. */
export type ChangeSummary = {
  /** At most 3 names: uncommitted ones first (newest first), then by name. */
  screens: string[];
  screen_count: number;
  components?: number;
  patterns?: number;
  tokens?: number;
  mockups?: number;
  use_cases?: number;
  other_files?: number;
};

export type BranchChange = {
  repo: string;
  branch: string;
  default?: true;
  changed_at: string | null;
  local: boolean;
  remote: boolean;
  /** The configured upstream is on origin and that ref no longer exists. */
  gone?: true;
  worktree: string | null;
  /** Files; `null` without a worktree or when it cannot be read. */
  uncommitted: number | null;
  ahead: number | null;
  behind: number | null;
  /** Projects with changes first; `[]` without a worktree, also when `changed` is filled. */
  projects: WorkspaceProject[];
  /** `null` is "not known", never "nothing changed"; without a worktree read from commits only. */
  changed: ChangeSummary | null;
  /** Only with `changed: null`: not computed yet, a later call fills it. */
  changed_pending?: true;
};

export type RecentRepo = Pick<RepoEntry, "repo" | "kind" | "name" | "url" | "default_branch" | "last_fetched_at"> & { changed_at: string | null; branch_count: number };

/** `list_repos {recent}` (ADR-017 §4). */
export type RecentReposResult = {
  workspace_root: string;
  repos: RecentRepo[];
  recent: BranchChange[];
  /** Project folders that belong to no listed repository; only without `repo`. */
  folders?: { project: string; changed_at: string | null }[];
  agents: AgentPresence[];
  warnings: WorkspaceWarning[];
};

export type CloneRepoResult = {
  repo: string;
  url: string;
  default_branch: string;
  worktree: { branch: string; path: string; projects: WorkspaceProject[] };
};

export type OpenBranchResult = {
  repo: string;
  branch: string;
  path: string;
  created_branch: boolean;
  created_worktree: boolean;
  projects: WorkspaceProject[];
  warnings: WorkspaceWarning[];
};

export type CommitBranchResult = { repo: string; branch: string; sha: string | null; files: string[]; skipped_reason?: "nothing_to_commit" };

export type PushBranchResult = {
  repo: string;
  branch: string;
  result: "pushed" | "up_to_date";
  old: string | null;
  new: string;
  commits: number;
  warnings: WorkspaceWarning[];
};

export type DiffEntry = {
  path: string;
  old_path?: string;
  status: "added" | "modified" | "deleted" | "renamed";
  untracked?: true;
  /** An untracked directory (a nested repository): listed, never expanded, never has a patch. */
  directory?: true;
  binary: boolean | null;
  additions: number | null;
  deletions: number | null;
  /** Only with `path`: the unified diff of this file; `null` for a binary file. */
  patch?: string | null;
  patch_truncated?: boolean;
};

export type BranchDiffResult = {
  repo: string;
  branch: string;
  head: string;
  /** The merge-base `ahead` is measured from; `null` when there is no origin ref to compare with. */
  base: string | null;
  uncommitted: DiffEntry[];
  ahead: DiffEntry[] | null;
  /** Only with `pushed`: what origin has of the branch and the default branch has not; `null` when that cannot be told. */
  pushed?: DiffEntry[] | null;
  pushed_commits?: number | null;
  /** A section hit the 1000-entry cap. */
  truncated: boolean;
  warnings: WorkspaceWarning[];
};

export type DesignItem = {
  /** The project folder as in `WorkspaceProject.dir`. */
  project: string;
  kind: "screen" | "component" | "pattern" | "token" | "mockup" | "use_case";
  /** A token is `<bucket>.<name>`, `*` when `tokens.json` cannot be parsed. */
  name: string;
  status: "added" | "modified" | "deleted";
};

/** `get_branch_diff {compare: "default"}` (ADR-017 §4). */
export type BranchCompareResult = {
  repo: string;
  branch: string;
  head: string;
  /** The merge-base with `compared_to`; `null` when there is none, then only uncommitted work is listed. */
  base: string | null;
  compared_to: string | null;
  uncommitted_files: number;
  ahead: number;
  behind: number | null;
  /** `changed_at`: when a file of the object was last changed; `null` when unknown. */
  items: (DesignItem & { changed_at: string | null })[];
  other_files: number;
  /** Only with `path`: the matching file with its net patch. */
  files?: DiffEntry[];
  /** `items` was cut at 1000. */
  truncated: boolean;
  warnings: WorkspaceWarning[];
};

export type Workspace = {
  /** Resolved once when the service is created; a changed setting needs a restart. */
  readonly root: import("./root.js").WorkspaceRoot;
  listRepos(input: { repo?: string; fetch?: boolean }, ctx?: WorkspaceCallContext): Promise<ListReposResult>;
  /** The branches changed last across repositories (ADR-017 §4). Read-only apart from `fetch`; does not queue. */
  recentRepos(input: { repo?: string; fetch?: boolean; recent: number }, ctx?: WorkspaceCallContext): Promise<RecentReposResult>;
  cloneRepo(input: { url: string; name?: string }, ctx?: WorkspaceCallContext): Promise<CloneRepoResult>;
  openBranch(input: { repo: string; branch: string; create?: boolean; base?: string }, ctx?: WorkspaceCallContext): Promise<OpenBranchResult>;
  commitBranch(input: { repo: string; branch: string; message: string }, ctx?: WorkspaceCallContext): Promise<CommitBranchResult>;
  pushBranch(input: { repo: string; branch: string }, ctx?: WorkspaceCallContext): Promise<PushBranchResult>;
  /** A branch's changed files (uncommitted and ahead of origin); with `path` that file's patch (ADR-016 §4). Read-only. */
  branchDiff(input: { repo: string; branch: string; path?: string; pushed?: boolean }, ctx?: WorkspaceCallContext): Promise<BranchDiffResult>;
  /** A branch's net changes against the default branch plus uncommitted work (ADR-017 §2). Read-only. */
  compareBranch(input: { repo: string; branch: string; path?: string }, ctx?: WorkspaceCallContext): Promise<BranchCompareResult>;
  /** Where a folder lies in git (ADR-016 §1); `null` when it is not in a usable repository. */
  locate(dir: string): Promise<LocatedRepo | null>;
};
