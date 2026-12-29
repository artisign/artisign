// A fake daemon behind `POST /api/tools/<name>` for the workspace tests: one model of repositories and branches, answered in the
// shape of `list_repos {}` / `list_repos {repo}` (worktrees) and of `list_repos {recent}` (ADR-017 §4). Neutral sample data.

export const ROOT = "/srv/ws";
export const json = (status, body) => ({ ok: status < 400, status, statusText: "x", json: async () => body });

const MIN = 60_000;

/** One branch of the model. `worktree` is a path or null; `changes` are uncommitted files. */
export const branch = (name, over = {}) => ({ branch: name, local: true, remote: true, ahead: 0, behind: 0, changes: 0, worktree: null, projects: [], changed: { screens: [], screen_count: 0 }, age: MIN, ...over });

export const project = (worktree, dir = "design") => ({ dir, project: dir === "." ? worktree : `${worktree}/${dir}`, open: false });

/** `library-app` with a default branch, a branch with work in progress, one without a project and one only on origin. */
export function libraryApp() {
  const wt = (b) => `${ROOT}/library-app/${b.replace(/\//g, "%2F")}`;
  return {
    repo: "library-app",
    kind: "workspace",
    url: "git@github.com:acme/library-app.git",
    default_branch: "main",
    fetchedAge: 2 * MIN,
    branches: [
      branch("main", { worktree: wt("main"), behind: 3, projects: [project(wt("main"))], age: 5 * MIN }),
      branch("feature/loan", { worktree: wt("feature/loan"), changes: 12, ahead: 2, projects: [project(wt("feature/loan"))], changed: { screens: ["loan", "reminder", "fines"], screen_count: 4 }, age: MIN }),
      branch("design/login", { worktree: wt("design/login"), age: 10 * MIN }),
      branch("fix/search", { local: false, ahead: null, behind: null, changed: null, age: 20 * MIN }),
    ],
  };
}

/**
 * @param {{ repos?: any[], folders?: { project: string, age: number | null }[], now?: () => number }} [options]
 */
export function fakeDaemon({ repos = [libraryApp()], folders = [], now = () => Date.now() } = {}) {
  const calls = [];
  const fail = {}; // tool name → error body, one shot
  const state = { repos, folders, warnings: [], agents: [], fetchFails: false, originRefused: false };

  const at = (age) => (age === null || age === undefined ? null : new Date(now() - age).toISOString());
  const head = (r) => ({ repo: r.repo, kind: r.kind, ...(r.name ? { name: r.name } : {}), url: r.url, default_branch: r.default_branch, last_fetched_at: at(r.fetchedAge) });
  const worktrees = (r) => r.branches.filter((b) => b.worktree).map((b) => ({ branch: b.branch, path: b.worktree, dirty: b.changes > 0, changes: b.changes, ahead: b.ahead ?? 0, behind: b.behind, projects: b.projects }));
  const full = (r) => ({ ...head(r), worktrees: worktrees(r), branches: r.branches.map((b) => ({ branch: b.branch, local: b.local, remote: b.remote, ahead: b.ahead, behind: b.behind, worktree: b.worktree })) });
  const row = (r, b) => ({
    repo: r.repo,
    branch: b.branch,
    ...(b.branch === r.default_branch ? { default: true } : {}),
    changed_at: at(b.age),
    local: b.local,
    remote: b.remote,
    ...(b.gone ? { gone: true } : {}),
    worktree: b.worktree,
    uncommitted: b.worktree ? b.changes : null,
    ahead: b.ahead,
    behind: b.behind,
    projects: b.projects,
    changed: b.changed,
    ...(b.changed_pending ? { changed_pending: true } : {}),
  });

  // As the daemon: a repository that cannot be read (`broken: "<message>"`) is missing in `repos` and only named in `warnings`.
  const readable = () => state.repos.filter((r) => !r.broken);
  const allWarnings = () => [...state.warnings, ...state.repos.filter((r) => r.broken).map((r) => ({ kind: r.kind === "external" ? "external_unreadable" : "repo_unreadable", repo: r.repo, message: r.broken }))];

  function recent(input) {
    const scope = input.repo ? readable().filter((r) => r.repo === input.repo) : readable();
    const rows = scope.flatMap((r) => r.branches.map((b) => row(r, b))).sort((a, b) => (b.changed_at ?? "").localeCompare(a.changed_at ?? ""));
    return {
      workspace_root: ROOT,
      repos: scope.map((r) => ({ ...head(r), changed_at: at(Math.min(...r.branches.map((b) => b.age ?? Infinity))), branch_count: r.branches.length })),
      recent: rows.slice(0, input.recent),
      ...(input.repo ? {} : { folders: state.folders.map((f) => ({ project: f.project, changed_at: at(f.age) })) }),
      agents: state.agents,
      warnings: allWarnings(),
    };
  }

  const find = (input) => readable().find((r) => r.repo === input.repo);

  const handlers = {
    list_repos: (input) => {
      const known = !input.repo || state.repos.some((r) => r.repo === input.repo);
      if (!known) return json(404, { code: "not_found", reason: "repo_not_found", message: "no such repository" });
      // As the daemon (ADR-017 §5): a repository that cannot be read fails `{repo}`, and is only warned about with `recent`.
      if (input.repo && !find(input)) return input.recent ? json(200, recent(input)) : json(500, { code: "git_error", message: state.repos.find((r) => r.repo === input.repo).broken });
      if (input.fetch && state.originRefused) return json(409, { code: "invalid_state", reason: "origin_unsupported", message: "origin address /mnt/backup/cafe-website.git is not an ssh://, https:// or git@host:path address" });
      if (input.fetch && !state.fetchFails) find(input).fetchedAge = 0;
      const warnings = input.fetch && state.fetchFails ? [{ kind: "fetch_failed", message: "fatal: unable to access origin\nmore" }] : allWarnings();
      if (input.recent) return json(200, { ...recent(input), warnings });
      const list = input.repo ? [full(find(input))] : readable().map((r) => ({ ...head(r), worktrees: worktrees(r).map(({ projects: _p, ...w }) => w) }));
      return json(200, { workspace_root: ROOT, repos: list, agents: state.agents, warnings });
    },
    get_branch_diff: (input) => {
      const b = find(input).branches.find((x) => x.branch === input.branch);
      const head = { repo: input.repo, branch: input.branch, head: b.head ?? "h1" };
      if (input.compare !== "default") return json(200, { ...head, base: "abc", uncommitted: b.uncommittedFiles ?? [], ahead: [], ...(input.pushed ? { pushed: [], pushed_commits: 0 } : {}), truncated: false, warnings: [] });
      return json(200, { ...head, base: "abc", compared_to: "origin/main", uncommitted_files: b.changes, ahead: b.ahead ?? 0, behind: b.behind, items: b.items ?? [], other_files: 0, truncated: false, warnings: [], ...b.diff });
    },
    clone_repo: (input) => {
      const name = input.name ?? input.url.split("/").pop().replace(/\.git$/, "");
      state.repos.push({ repo: name, kind: "workspace", url: input.url, default_branch: "main", fetchedAge: 0, branches: [branch("main", { worktree: `${ROOT}/${name}/main` })] });
      return json(200, { repo: name, url: input.url, default_branch: "main", worktree: { branch: "main", path: `${ROOT}/${name}/main`, projects: [] } });
    },
    open_branch: (input) => {
      const r = find(input);
      const path = `${ROOT}/${input.repo}/${input.branch.replace(/\//g, "%2F")}`;
      const known = r.branches.find((b) => b.branch === input.branch);
      if (input.create && known) return json(409, { code: "conflict", reason: "branch_exists", message: "exists" });
      const entry = known ?? branch(input.branch, { remote: false, behind: null });
      if (!known) r.branches.push(entry);
      entry.worktree = path;
      entry.local = true;
      return json(200, { repo: input.repo, branch: input.branch, path, created_branch: !known, created_worktree: true, projects: entry.projects, warnings: [] });
    },
    commit_branch: (input) => {
      const b = find(input).branches.find((x) => x.branch === input.branch);
      if (b.changes === 0) return json(200, { repo: input.repo, branch: input.branch, sha: null, files: [], skipped_reason: "nothing_to_commit" });
      const files = Array.from({ length: b.changes }, (_, i) => `f${i}.txt`);
      b.changes = 0;
      b.ahead += 1;
      return json(200, { repo: input.repo, branch: input.branch, sha: "abcdef1234567", files });
    },
    push_branch: (input) => {
      if (input.branch === "main") return json(400, { code: "validation_failed", reason: "protected_branch", message: "protected" });
      const b = find(input).branches.find((x) => x.branch === input.branch);
      const commits = b.ahead;
      b.ahead = 0;
      const warnings = b.changes > 0 ? [{ kind: "uncommitted_changes", message: `the worktree has ${b.changes} uncommitted changes; a push carries commits only` }] : [];
      return json(200, { repo: input.repo, branch: input.branch, result: "pushed", old: null, new: "abc", commits, warnings });
    },
  };

  const fetchStub = async (url, init) => {
    const name = String(url).replace("/api/tools/", "");
    const input = JSON.parse(init.body);
    calls.push({ name, input });
    if (fail[name]) {
      const body = fail[name];
      delete fail[name];
      return json(body.status ?? 400, body);
    }
    return handlers[name](input);
  };

  return { fetchStub, calls, fail, state, handlers, lib: state.repos[0] };
}
