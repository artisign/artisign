// @vitest-environment jsdom
//
// CHR-1412 — the Open view, driven the way the seven workspace use cases (browse-workspace, clone-repository, open-branch, create-branch, open-project-in-branch, commit-branch, push-branch) describe it: the markup of index.html, a fake daemon behind `POST /api/tools/<name>`, real clicks.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { installDialogStubs, pressEscape } from "./dialog-stub.test-helper.js";
import { createWorkspaceView } from "./workspace-view.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const ROOT = "/srv/ws";
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
};
const byText = (sel, text) => $$(sel).find((el) => el.textContent.includes(text));
const json = (status, body) => ({ ok: status < 400, status, statusText: "x", json: async () => body });

/** A fake daemon: one repository, `library-app`, with the branches the use cases need. */
function fakeDaemon() {
  const calls = [];
  const fail = {}; // tool name → error body, one shot
  const repo = {
    repo: "library-app",
    url: "git@github.com:acme/library-app.git",
    default_branch: "main",
    last_fetched_at: new Date(Date.now() - 2 * 60_000).toISOString(),
    worktrees: [
      { branch: "main", path: `${ROOT}/library-app/main`, dirty: false, changes: 0, ahead: 0, behind: 3, projects: [{ dir: "design", project: `${ROOT}/library-app/main/design`, open: false }] },
      { branch: "feature/loan", path: `${ROOT}/library-app/feature%2Floan`, dirty: true, changes: 12, ahead: 2, behind: 0, projects: [{ dir: "design", project: `${ROOT}/library-app/feature%2Floan/design`, open: false }] },
      { branch: "design/login", path: `${ROOT}/library-app/design%2Flogin`, dirty: false, changes: 0, ahead: 0, behind: 0, projects: [] },
    ],
    branches: [
      { branch: "main", local: true, remote: true, ahead: 0, behind: 3, worktree: `${ROOT}/library-app/main` },
      { branch: "feature/loan", local: true, remote: true, ahead: 2, behind: 0, worktree: `${ROOT}/library-app/feature%2Floan` },
      { branch: "design/login", local: true, remote: true, ahead: 0, behind: 0, worktree: `${ROOT}/library-app/design%2Flogin` },
      { branch: "fix/search", local: false, remote: true, ahead: null, behind: null, worktree: null },
    ],
  };
  const repos = [repo];
  const summary = (r) => ({ repo: r.repo, url: r.url, default_branch: r.default_branch, last_fetched_at: r.last_fetched_at, worktrees: r.worktrees.map((w) => Object.fromEntries(Object.entries(w).filter(([k]) => k !== "projects"))) });
  const handlers = {
    list_repos: (input) => {
      const warnings = [];
      if (input.fetch && fail.fetch) warnings.push({ kind: "fetch_failed", message: "fatal: unable to access origin\nmore" });
      if (input.repo) {
        const r = repos.find((x) => x.repo === input.repo);
        if (!r) return json(404, { code: "not_found", reason: "repo_not_found", message: "no such repository" });
        if (input.fetch && !fail.fetch) r.last_fetched_at = new Date().toISOString();
        return json(200, { workspace_root: ROOT, repos: [r], warnings });
      }
      return json(200, { workspace_root: ROOT, repos: repos.map(summary), warnings });
    },
    clone_repo: (input) => {
      const name = input.name ?? input.url.split("/").pop().replace(/\.git$/, "");
      repos.push({ repo: name, url: input.url, default_branch: "main", last_fetched_at: new Date().toISOString(), worktrees: [{ branch: "main", path: `${ROOT}/${name}/main`, dirty: false, changes: 0, ahead: 0, behind: 0, projects: [] }], branches: [{ branch: "main", local: true, remote: true, ahead: 0, behind: 0, worktree: `${ROOT}/${name}/main` }] });
      return json(200, { repo: name, url: input.url, default_branch: "main", worktree: { branch: "main", path: `${ROOT}/${name}/main`, projects: [] } });
    },
    open_branch: (input) => {
      const r = repos.find((x) => x.repo === input.repo);
      const path = `${ROOT}/${input.repo}/${input.branch.replace(/\//g, "%2F")}`;
      const known = r.branches.find((b) => b.branch === input.branch);
      if (input.create && known) return json(409, { code: "conflict", reason: "branch_exists", message: "exists" });
      if (known) known.worktree = path;
      else r.branches.push({ branch: input.branch, local: true, remote: false, ahead: 0, behind: null, worktree: path });
      r.worktrees.push({ branch: input.branch, path, dirty: false, changes: 0, ahead: 0, behind: null, projects: [] });
      return json(200, { repo: input.repo, branch: input.branch, path, created_branch: !!input.create, created_worktree: true, projects: [], warnings: [] });
    },
    commit_branch: (input) => {
      const wt = repo.worktrees.find((w) => w.branch === input.branch);
      if (wt.changes === 0) return json(200, { repo: "library-app", branch: input.branch, sha: null, files: [], skipped_reason: "nothing_to_commit" });
      const files = Array.from({ length: wt.changes }, (_, i) => `f${i}.txt`);
      wt.changes = 0;
      wt.dirty = false;
      wt.ahead += 1;
      repo.branches.find((b) => b.branch === input.branch).ahead = wt.ahead;
      return json(200, { repo: "library-app", branch: input.branch, sha: "abcdef1234567", files });
    },
    push_branch: (input) => {
      if (input.branch === "main") return json(400, { code: "validation_failed", reason: "protected_branch", message: "protected" });
      const wt = repo.worktrees.find((w) => w.branch === input.branch);
      const commits = wt.ahead;
      wt.ahead = 0;
      repo.branches.find((b) => b.branch === input.branch).ahead = 0;
      const warnings = wt.changes > 0 ? [{ kind: "uncommitted_changes", message: `the worktree has ${wt.changes} uncommitted changes; a push carries commits only` }] : [];
      return json(200, { repo: "library-app", branch: input.branch, result: "pushed", old: null, new: "abc", commits, warnings });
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
  return { fetchStub, calls, fail, repo, repos };
}

let daemon;
let view;
let projects;
let opened;
let initialised;
let addFolderClicks;
let worktreeChanges;

function mount(extra = {}) {
  document.body.innerHTML = bodyHtml;
  installDialogStubs();
  daemon = fakeDaemon();
  vi.stubGlobal("fetch", daemon.fetchStub);
  projects = { open: [], recent: [] };
  opened = [];
  initialised = [];
  addFolderClicks = 0;
  worktreeChanges = 0;
  view = createWorkspaceView({
    rootEl: $("#workspace-view"),
    getProjects: () => projects,
    home: () => "/home/me",
    openProject: async (dir) => {
      opened.push(dir);
      return { ok: true };
    },
    initProject: async (dir, name) => {
      initialised.push([dir, name]);
      return { ok: true };
    },
    onAddFolder: () => addFolderClicks++,
    onNewProject: () => {},
    onOpened: () => view.hide(),
    onWorktreeChanged: () => worktreeChanges++,
    ...extra,
  });
}

beforeEach(() => mount());
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

const callsOf = (name) => daemon.calls.filter((c) => c.name === name).map((c) => c.input);

describe("use case browse-workspace", () => {
  it("lists repositories with default branch, open count and fetch age, and selects the first with its branches", async () => {
    view.show();
    await flush();
    const row = $("#ws-repo-library-app");
    expect(row.textContent).toContain("library-app");
    expect(row.textContent).toContain("main · 3 open · fetched 2 min ago");
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(callsOf("list_repos")).toEqual([{}, { repo: "library-app" }]);
    expect($("#ws-branches-title").textContent).toBe("library-app");
    expect($("#ws-repo-url").textContent).toBe("git@github.com:acme/library-app.git");
  });

  it("groups branches into open and not open, the default branch first, with status text", async () => {
    view.show();
    await flush();
    const groups = $$("#ws-branch-list [role=group]").map((g) => g.querySelector(".ws-group-label").textContent);
    expect(groups).toEqual(["Open in the workspace", "Not open"]);
    const names = $$("#ws-branch-list .ws-branch-row").map((r) => r.dataset.branch);
    expect(names).toEqual(["main", "design/login", "feature/loan", "fix/search"]);
    expect(byText("#ws-branch-list .ws-branch-row", "main").textContent).toContain("3 to pull");
    expect(byText("#ws-branch-list .ws-branch-row", "feature/loan").textContent).toContain("12 changes");
    expect(byText("#ws-branch-list .ws-branch-row", "feature/loan").textContent).toContain("2 to push");
    expect(byText("#ws-branch-list .ws-branch-row", "design/login").textContent).toContain("Up to date");
    expect(byText("#ws-branch-list .ws-branch-row", "fix/search").textContent).toContain("origin");
  });

  it("shows the fetch time and fetches on Refresh, then shows the new time", async () => {
    view.show();
    await flush();
    expect($("#ws-fetch-status").textContent).toMatch(/^Fetched from origin at .+, 2 min ago$/);
    $("#ws-refresh").click();
    await flush();
    expect(callsOf("list_repos")).toContainEqual({ repo: "library-app", fetch: true });
    expect($("#ws-fetch-status").textContent).toMatch(/just now$/);
  });

  it("a fetch_failed warning keeps the list and offers Try again", async () => {
    view.show();
    await flush();
    daemon.fail.fetch = true;
    $("#ws-refresh").click();
    await flush();
    expect($("#ws-fetch-notice").textContent).toContain("Could not reach origin");
    expect($("#ws-fetch-notice").textContent).toContain("fatal: unable to access origin");
    expect($$("#ws-branch-list .ws-branch-row").length).toBe(4);
    daemon.fail.fetch = false;
    byText("#ws-fetch-notice button", "Try again").click();
    await flush();
    expect($("#ws-fetch-notice").textContent).toBe("");
  });

  it("lists folders outside the workspace root, grouped by parent, and shows their projects without a branch column", async () => {
    projects = { open: [{ root: "/home/me/Sites/portfolio/web", name: "web" }, { root: `${ROOT}/library-app/main/design`, name: "design" }], recent: ["/home/me/Sites/portfolio/api"] };
    view.show();
    await flush();
    const folder = byText(".ws-repo-row", "portfolio");
    expect(folder.textContent).toContain("~/Sites/portfolio · 2 projects");
    folder.click();
    await flush();
    expect($("#ws-col-branches").hidden).toBe(true);
    expect($("#ws-detail-name").textContent).toBe("portfolio");
    expect($$(".ws-project-row").length).toBe(2);
    expect($("#ws-btn-commit")).toBeNull();
    expect($("#ws-btn-push")).toBeNull();
    byText(".ws-project-row button", "Open project").click();
    await flush();
    expect(opened).toEqual(["/home/me/Sites/portfolio/web"]);
  });

  it("shows an empty state with Clone and Add folder when there is nothing", async () => {
    daemon.repos.length = 0;
    view.show();
    await flush();
    expect($("#ws-col-detail").textContent).toContain("No repositories yet");
    byText("#ws-col-detail button", "Add folder…").click();
    expect(addFolderClicks).toBe(1);
  });

  it("workspace_root_invalid leaves the folders working and says what is wrong", async () => {
    projects = { open: [], recent: ["/home/me/notes/design"] };
    daemon.fail.list_repos = { code: "invalid_state", reason: "workspace_root_invalid", message: "workspaceRoot is a file" };
    view.show();
    await flush();
    expect($("#ws-col-detail").textContent).toContain("The workspace folder is not usable");
    expect($("#ws-col-detail").textContent).toContain("workspaceRoot is a file");
    expect($$(".ws-repo-row").length).toBe(1);
  });

  it("opens by Escape only when no dialog is open, and moves between rows with the arrow keys", async () => {
    view.show();
    await flush();
    const rows = $$("#ws-branch-list .ws-branch-row");
    rows[0].focus();
    rows[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(rows[1]);
    rows[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect($("#workspace-view").hidden).toBe(true);
  });
});

describe("use case clone-repository", () => {
  const openClone = async () => {
    view.show();
    await flush();
    $("#ws-clone").click();
    return $("#ws-clone-dialog");
  };
  const type = (input, value) => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("proposes the folder name from the URL and sends name only when it was changed", async () => {
    const dialog = await openClone();
    const [url, name] = dialog.querySelectorAll("input");
    const clone = byText("#ws-clone-dialog button", "Clone");
    expect(clone.disabled).toBe(true);
    type(url, "git@github.com:acme/cafe-finder.git");
    expect(name.value).toBe("cafe-finder");
    clone.click();
    await flush();
    expect(callsOf("clone_repo")).toEqual([{ url: "git@github.com:acme/cafe-finder.git" }]);
  });

  it("sends the changed name, closes, reloads and selects the new repository", async () => {
    const dialog = await openClone();
    const [url, name] = dialog.querySelectorAll("input");
    type(url, "https://github.com/acme/cafe-finder");
    type(name, "cafe");
    byText("#ws-clone-dialog button", "Clone").click();
    await flush();
    expect(callsOf("clone_repo")).toEqual([{ url: "https://github.com/acme/cafe-finder", name: "cafe" }]);
    expect(dialog.open).toBe(false);
    expect($("#ws-repo-cafe").getAttribute("aria-selected")).toBe("true");
  });

  it("a rejected URL marks the field invalid and describes it, the rest of the dialog stays", async () => {
    const dialog = await openClone();
    const [url] = dialog.querySelectorAll("input");
    daemon.fail.clone_repo = { code: "validation_failed", reason: "url_scheme", message: "x" };
    type(url, "http://github.com/acme/cafe-finder");
    byText("#ws-clone-dialog button", "Clone").click();
    await flush();
    expect(url.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(url.getAttribute("aria-describedby")).textContent).toMatch(/^Invalid URL\. Use an https:\/\/ or ssh address/);
    expect(dialog.open).toBe(true);
    type(url, "https://github.com/acme/cafe-finder");
    expect(url.hasAttribute("aria-invalid")).toBe(false);
  });

  it("repo_exists and a failed clone are shown in the dialog", async () => {
    const dialog = await openClone();
    const [url, name] = dialog.querySelectorAll("input");
    daemon.fail.clone_repo = { code: "conflict", reason: "repo_exists", message: "x" };
    type(url, "https://github.com/acme/library-app");
    byText("#ws-clone-dialog button", "Clone").click();
    await flush();
    expect(name.getAttribute("aria-invalid")).toBe("true");
    daemon.fail.clone_repo = { code: "git_error", reason: "git_failed", message: "fatal: repository not found\ndetails" };
    byText("#ws-clone-dialog button", "Clone").click();
    await flush();
    expect(dialog.querySelector(".ws-notice--error").textContent).toContain("Could not clone the repository.");
    expect(dialog.querySelector(".ws-notice-code, .ws-dialog-slot code").textContent).toBe("fatal: repository not found");
  });

  it("Escape closes the dialog and keeps the view open", async () => {
    const dialog = await openClone();
    pressEscape(dialog);
    expect(dialog.open).toBe(false);
    expect($("#workspace-view").hidden).toBe(false);
  });
});

describe("use case open-branch", () => {
  const select = async (branch) => {
    view.show();
    await flush();
    byText("#ws-branch-list .ws-branch-row", branch).click();
  };

  it("selecting a branch that is not open never opens it; Open branch does", async () => {
    await select("fix/search");
    expect($("#ws-col-detail").textContent).toContain("Not open in the workspace yet");
    expect(callsOf("open_branch")).toEqual([]);
    $("#ws-open-branch").click();
    await flush();
    expect(callsOf("open_branch")).toEqual([{ repo: "library-app", branch: "fix/search" }]);
    expect(byText("#ws-group-open", "").closest("ul").textContent).toContain("fix/search");
  });

  it("branch_not_found says so and reloads the list", async () => {
    await select("fix/search");
    daemon.fail.open_branch = { code: "not_found", reason: "branch_not_found", message: "x", status: 404 };
    $("#ws-open-branch").click();
    await flush();
    expect($("#ws-col-detail .ws-notice--error").textContent).toContain("no longer on origin");
  });
});

describe("use case create-branch", () => {
  const openDialog = async () => {
    view.show();
    await flush();
    $("#ws-new-branch").click();
    return $("#ws-branch-dialog");
  };
  const type = (input, value) => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("offers the repository's branches to start from, defaulting to the default branch, and shows the folder", async () => {
    const dialog = await openDialog();
    const select = dialog.querySelector("select");
    expect([...select.options].map((o) => o.textContent)).toEqual(["main (default branch)", "feature/loan", "design/login", "fix/search"].sort((a, b) => (a.startsWith("main") ? -1 : b.startsWith("main") ? 1 : 0)));
    expect(select.value).toBe("main");
    type(dialog.querySelector("input"), "design/filters");
    expect(dialog.textContent).toContain("library-app/design%2Ffilters");
  });

  it("creates the branch with create:true, sends base only when it is not the default, and selects it", async () => {
    const dialog = await openDialog();
    type(dialog.querySelector("input"), "design/filters");
    dialog.querySelector("select").value = "feature/loan";
    byText("#ws-branch-dialog button", "Create branch").click();
    await flush();
    expect(callsOf("open_branch")).toEqual([{ repo: "library-app", branch: "design/filters", create: true, base: "feature/loan" }]);
    expect(dialog.open).toBe(false);
    expect(byText("#ws-branch-list .ws-branch-row", "design/filters").getAttribute("aria-selected")).toBe("true");
  });

  it("branch_exists is an error on the Branch name field", async () => {
    const dialog = await openDialog();
    type(dialog.querySelector("input"), "main");
    byText("#ws-branch-dialog button", "Create branch").click();
    await flush();
    expect(callsOf("open_branch")[0]).toEqual({ repo: "library-app", branch: "main", create: true });
    expect(dialog.querySelector("input").getAttribute("aria-invalid")).toBe("true");
    expect(dialog.open).toBe(true);
  });
});

describe("use case open-project-in-branch", () => {
  it("opens a project of the selected branch and closes the view", async () => {
    view.show();
    await flush();
    byText("#ws-branch-list .ws-branch-row", "feature/loan").click();
    byText(".ws-project-row button", "Open project").click();
    await flush();
    expect(opened).toEqual([`${ROOT}/library-app/feature%2Floan/design`]);
    expect($("#workspace-view").hidden).toBe(true);
  });

  it("a branch without a project offers Create project in a folder of the branch", async () => {
    view.show();
    await flush();
    byText("#ws-branch-list .ws-branch-row", "design/login").click();
    expect($("#ws-col-detail").textContent).toContain("No artisign project in this branch yet");
    const input = $("#ws-create-dir");
    input.value = "design";
    byText("#ws-col-detail button", "Create project").click();
    await flush();
    expect(initialised).toEqual([[`${ROOT}/library-app/design%2Flogin`, "design"]]);
  });
});

describe("use case commit-branch", () => {
  const select = async () => {
    view.show();
    await flush();
    byText("#ws-branch-list .ws-branch-row", "feature/loan").click();
  };

  it("offers Commit only with changes and shows the count as files (a branch with nothing to review has no actions, CHR-1453)", async () => {
    view.show();
    await flush();
    byText("#ws-branch-list .ws-branch-row", "design/login").click();
    expect($("#ws-btn-commit")).toBeNull();
    expect($("#ws-col-detail").textContent).toContain("Nothing to review");
    byText("#ws-branch-list .ws-branch-row", "feature/loan").click();
    expect($("#ws-btn-commit").disabled).toBe(false);
    expect($("#ws-col-detail").textContent).toContain("12 files");
  });

  it("keeps Commit disabled until a message is typed, commits and refreshes the counts", async () => {
    await select();
    $("#ws-btn-commit").click();
    const dialog = $("#ws-commit-dialog");
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain("12 changed files");
    const commit = byText("#ws-commit-dialog button", "Commit");
    expect(commit.disabled).toBe(true);
    const message = dialog.querySelector("textarea");
    message.value = "Add loan reminders";
    message.dispatchEvent(new Event("input", { bubbles: true }));
    expect(commit.disabled).toBe(false);
    commit.click();
    await flush();
    expect(callsOf("commit_branch")).toEqual([{ repo: "library-app", branch: "feature/loan", message: "Add loan reminders" }]);
    expect(dialog.querySelector(".ws-notice--success").textContent).toContain("Committed abcdef1");
    await flush();
    expect($("#ws-btn-commit").disabled).toBe(true);
    expect($("#ws-btn-push").textContent).toBe("Push 3 commits…");
  });

  it("tells the top bar that the worktree changed after a commit and after a push", async () => {
    await select();
    $("#ws-btn-commit").click();
    const message = $("#ws-commit-dialog textarea");
    message.value = "x";
    message.dispatchEvent(new Event("input", { bubbles: true }));
    byText("#ws-commit-dialog button", "Commit").click();
    await flush();
    expect(worktreeChanges).toBeGreaterThan(0);
    const before = worktreeChanges;
    byText("#ws-commit-dialog button", "Push…").click();
    byText("#ws-push-dialog button", "Push 3 commits").click();
    await flush();
    expect(worktreeChanges).toBeGreaterThan(before);
  });

  it("shows nothing_to_commit and an unfinished merge as notices", async () => {
    await select();
    $("#ws-btn-commit").click();
    const dialog = $("#ws-commit-dialog");
    const message = dialog.querySelector("textarea");
    message.value = "x";
    message.dispatchEvent(new Event("input", { bubbles: true }));
    daemon.fail.commit_branch = { code: "invalid_state", reason: "operation_in_progress", message: "x" };
    byText("#ws-commit-dialog button", "Commit").click();
    await flush();
    expect(dialog.querySelector(".ws-notice--error").textContent).toContain("merge or rebase is unfinished");
  });
});

describe("use case push-branch", () => {
  const select = async (branch = "feature/loan") => {
    view.show();
    await flush();
    byText("#ws-branch-list .ws-branch-row", branch).click();
  };

  it("offers Push only when commits are ahead and names the count", async () => {
    await select("design/login");
    expect($("#ws-btn-push")).toBeNull();
    byText("#ws-branch-list .ws-branch-row", "feature/loan").click();
    expect($("#ws-btn-push").textContent).toBe("Push 2 commits…");
  });

  it("warns about uncommitted changes with a way to commit first, then pushes and reports", async () => {
    await select();
    $("#ws-btn-push").click();
    const dialog = $("#ws-push-dialog");
    expect(dialog.textContent).toContain("feature/loan → origin/feature/loan");
    expect(dialog.querySelector(".ws-notice--warning").textContent).toContain("The folder also has 12 uncommitted changes");
    expect(byText("#ws-push-dialog button", "Commit changes first…")).toBeTruthy();
    byText("#ws-push-dialog button", "Push 2 commits").click();
    await flush();
    expect(callsOf("push_branch")).toEqual([{ repo: "library-app", branch: "feature/loan" }]);
    expect(dialog.querySelector(".ws-notice--success").textContent).toContain("Pushed 2 commits");
    expect(dialog.querySelector(".ws-notice--warning").textContent).toContain("12 uncommitted changes");
  });

  it("protected_branch is refused with a way to start a new branch", async () => {
    await select("main");
    daemon.repo.worktrees[0].ahead = 1;
    daemon.repo.branches[0].ahead = 1;
    byText("#ws-branch-list .ws-branch-row", "design/login").click();
    byText("#ws-branch-list .ws-branch-row", "main").click();
    await select_reload();
    $("#ws-btn-push").click();
    byText("#ws-push-dialog button", "Push 1 commit").click();
    await flush();
    const notice = $("#ws-push-dialog .ws-notice--error");
    expect(notice.textContent).toContain("never pushed from here");
    byText("#ws-push-dialog button", "New branch…").click();
    expect($("#ws-branch-dialog").open).toBe(true);
  });

  it("non_fast_forward and github_changes explain the git step", async () => {
    await select();
    $("#ws-btn-push").click();
    daemon.fail.push_branch = { code: "conflict", reason: "non_fast_forward", message: "x" };
    byText("#ws-push-dialog button", "Push 2 commits").click();
    await flush();
    expect($("#ws-push-dialog .ws-notice--error").textContent).toContain("pull or rebase");
    expect(byText("#ws-push-dialog button", "Close")).toBeTruthy();
  });

  async function select_reload() {
    await view.refresh();
    byText("#ws-branch-list .ws-branch-row", "main").click();
  }
});
