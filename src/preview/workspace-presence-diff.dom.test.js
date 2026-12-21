// @vitest-environment jsdom
//
// CHR-1453 — the Open view with checkouts outside the workspace, agent presence, changed files and the diff, driven the way the
// use cases of CHR-1448 describe them (see-external-repository, commit-external-repository, push-external-repository,
// review-branch-changes, see-agent-presence, see-all-agents): the markup of index.html, a fake daemon behind
// `POST /api/tools/<name>`, real clicks. Neutral sample data (public repository).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { installDialogStubs, pressEscape } from "./dialog-stub.test-helper.js";
import { createWorkspaceView } from "./workspace-view.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const ROOT = "/srv/ws";
const EXT = "/home/me/code/cafe-website";
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
const byText = (sel, text) => $$(sel).find((el) => el.textContent.includes(text));
const json = (status, body) => ({ ok: status < 400, status, statusText: "x", json: async () => body });

let clock = 1_800_000_000_000;
const NOW = () => clock;
const presence = (over = {}) => ({ agent: { id: "b-dex", name: "Dex", client: "Claude Code" }, last_at: clock - 2000, tool: "write_html", kind: "write", ok: true, project: `${ROOT}/library-app/feature%2Floan-reminders/design`, repo: "library-app", branch: "feature/loan-reminders", ...over });

const wt = (branch, path, over = {}) => ({ branch, path, dirty: false, changes: 0, ahead: 0, behind: 0, ...over });

/** A fake daemon: the workspace repository `library-app` and the checkout `cafe-website` outside the workspace. */
function fakeDaemon() {
  const calls = [];
  const fail = {};
  let agents = [];
  /** @type {Record<string, any>} */
  let diffs = {};
  let pending = null; // a promise the next list read waits for
  const lib = {
    repo: "library-app",
    kind: "workspace",
    url: "git@github.com:acme/library-app.git",
    default_branch: "main",
    last_fetched_at: new Date(Date.now() - 2 * 60_000).toISOString(),
    worktrees: [
      wt("main", `${ROOT}/library-app/main`, { behind: 3, projects: [{ dir: "design", project: `${ROOT}/library-app/main/design`, open: false }] }),
      wt("design/login", `${ROOT}/library-app/design%2Flogin`, { projects: [] }),
      wt("feature/loan-reminders", `${ROOT}/library-app/feature%2Floan-reminders`, { dirty: true, changes: 12, ahead: 2, projects: [{ dir: "design", project: `${ROOT}/library-app/feature%2Floan-reminders/design`, open: false }] }),
    ],
    branches: [
      { branch: "main", local: true, remote: true, ahead: 0, behind: 3, worktree: `${ROOT}/library-app/main` },
      { branch: "design/login", local: true, remote: true, ahead: 0, behind: 0, worktree: `${ROOT}/library-app/design%2Flogin` },
      { branch: "feature/loan-reminders", local: true, remote: true, ahead: 2, behind: 0, worktree: `${ROOT}/library-app/feature%2Floan-reminders` },
      { branch: "design/onboarding", local: false, remote: true, ahead: null, behind: null, worktree: null },
    ],
  };
  const cafe = {
    repo: EXT,
    kind: "external",
    name: "cafe-website",
    url: "git@github.com:acme/cafe-website.git",
    default_branch: "main",
    last_fetched_at: new Date(Date.now() - 20 * 60_000).toISOString(),
    worktrees: [wt("design/menu-page", EXT, { dirty: true, changes: 8, ahead: 1, projects: [{ dir: "design", project: `${EXT}/design`, open: false }] })],
    branches: [
      { branch: "design/menu-page", local: true, remote: false, ahead: 1, behind: null, worktree: EXT },
      { branch: "main", local: true, remote: true, ahead: 0, behind: 0, worktree: null },
      { branch: "fix/opening-hours", local: true, remote: true, ahead: 2, behind: 1, worktree: null },
      { branch: "design/gallery", local: false, remote: true, ahead: null, behind: null, worktree: null },
    ],
  };
  const repos = [lib, cafe];
  const summary = (r) => ({ repo: r.repo, kind: r.kind, name: r.name, url: r.url, default_branch: r.default_branch, last_fetched_at: r.last_fetched_at, worktrees: r.worktrees.map((w) => ({ ...w, projects: undefined })) });
  let warnings = [];
  const handlers = {
    list_repos: (input) => {
      if (input.repo) {
        const r = repos.find((x) => x.repo === input.repo);
        if (!r) return json(404, { code: "not_found", reason: "repo_not_found", message: "no such repository" });
        if (input.fetch && fail.origin) return json(409, { code: "invalid_state", reason: "origin_unsupported", message: "origin push address /mnt/backup/cafe-website.git is not an ssh://, https:// or git@host:path address" });
        return json(200, { workspace_root: ROOT, repos: [r], agents, warnings: [] });
      }
      return json(200, { workspace_root: ROOT, repos: repos.map(summary), agents, warnings });
    },
    get_branch_diff: async (input) => {
      if (pending) await pending;
      if (fail.diff) return json(404, fail.diff);
      const d = diffs[`${input.repo}|${input.branch}`];
      if (!input.path) return json(200, { repo: input.repo, branch: input.branch, head: "abc", base: "def", uncommitted: d.uncommitted.map((e) => ({ ...e, patch: undefined, ...(e.untracked ? { binary: null, additions: null, deletions: null } : {}) })), ahead: d.ahead === null ? null : d.ahead.map((e) => ({ ...e, patch: undefined })), truncated: d.truncated === true, warnings: [] });
      if (fail.file) return json(404, { code: "not_found", reason: "file_not_changed", message: "not changed" });
      const pick = (list) => (list ?? []).filter((e) => e.path === input.path);
      return json(200, { repo: input.repo, branch: input.branch, head: "abc", base: "def", uncommitted: pick(d.uncommitted), ahead: d.ahead === null ? null : pick(d.ahead), truncated: false, warnings: [] });
    },
    commit_branch: (input) => {
      const w = repos.find((x) => x.repo === input.repo).worktrees.find((x) => x.branch === input.branch);
      w.changes = 2;
      w.ahead += 1;
      return json(200, { repo: input.repo, branch: input.branch, sha: "7c1e0b4aa", files: ["design/screens/menu.html", "design/screens/menu-item.html", "design/screens/specials.html", "design/design-system/components/price-tag.html", "design/design-system/tokens.json", "design/flows.json"] });
    },
    push_branch: () => (fail.origin ? json(409, { code: "invalid_state", reason: "origin_unsupported", message: "origin push address /mnt/backup/cafe-website.git is not an ssh://, https:// or git@host:path address" }) : json(200, { repo: EXT, branch: "design/menu-page", result: "pushed", old: null, new: "a", commits: 1, warnings: [] })),
  };
  const fetchStub = async (url, init) => {
    const name = String(url).replace("/api/tools/", "");
    const input = JSON.parse(init.body);
    calls.push({ name, input });
    return handlers[name](input);
  };
  return {
    fetchStub,
    calls,
    fail,
    lib,
    cafe,
    repos,
    setAgents: (list) => (agents = list),
    setDiffs: (d) => (diffs = d),
    setWarnings: (w) => (warnings = w),
    hold: () => {
      let release;
      pending = new Promise((r) => (release = r));
      return () => {
        pending = null;
        release();
      };
    },
  };
}

const entry = (path, over = {}) => ({ path, status: "modified", binary: false, additions: 1, deletions: 1, ...over });
const PATCH = ["diff --git a/f b/f", "index 1..2 100644", "--- a/f", "+++ b/f", '@@ -12,3 +12,4 @@ <section id="reminders">', " keep", "-<b>old</b> line", "+<img src=x onerror=alert(1)> line", "+new line", " tail", ""].join("\n");

/** The changes of feature/loan-reminders: two sections, a rename, a binary, an untracked file. */
const loanDiffs = () => ({
  [`library-app|feature/loan-reminders`]: {
    uncommitted: [
      entry("design/screens/loan-reminder.html", { additions: 14, deletions: 3, patch: PATCH }),
      entry("design/screens/reminder-settings.html", { status: "added", untracked: true, patch: "@@ -0,0 +1,1 @@\n+<p>new</p>\n", additions: 1, deletions: 0 }),
      entry("design/screens/reminder-sent.html", { status: "renamed", old_path: "design/screens/reminder-done.html", additions: 2, deletions: 2, patch: "@@ -1 +1 @@\n-a\n+b\n" }),
      entry("design/screens/overdue-banner.html", { status: "deleted", additions: 0, deletions: 22, patch: "@@ -1,2 +0,0 @@\n-a\n-b\n" }),
      entry("design/assets/cover.png", { status: "added", untracked: true, patch: null, binaryOnRead: true }),
      entry("design/flows.json", { additions: 3, deletions: 1, patch: "@@ -1 +1 @@\n-x\n+y\n" }),
    ],
    ahead: [entry("design/flows.json", { additions: 2140, deletions: 0, patch: "@@ -2318,2 +2318,3 @@\n a\n+b\n+c\n", patch_truncated: true }), entry("design/screens/loan-detail.html", { status: "added", additions: 64, deletions: 0, patch: "@@ -0,0 +1 @@\n+z\n" })],
  },
});

let daemon;
let view;
let projects;
let opened;

function mount(extra = {}) {
  document.body.innerHTML = bodyHtml;
  installDialogStubs();
  clock = 1_800_000_000_000;
  daemon = fakeDaemon();
  vi.stubGlobal("fetch", daemon.fetchStub);
  projects = { open: [], recent: [] };
  opened = [];
  view = createWorkspaceView({
    rootEl: $("#workspace-view"),
    getProjects: () => projects,
    home: () => "/home/me",
    openProject: async (dir) => {
      opened.push(dir);
      return { ok: true };
    },
    initProject: async () => ({ ok: true }),
    onAddFolder: () => {},
    onNewProject: () => {},
    onOpened: () => view.hide(),
    now: NOW,
    ...extra,
  });
}

beforeEach(() => mount());
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const callsOf = (name) => daemon.calls.filter((c) => c.name === name).map((c) => c.input);
const showView = async () => {
  view.show();
  await flush();
};
const pickRepo = async (id) => {
  $(id).click();
  await flush();
};
const labelOf = (el) => el.querySelector('[role="img"]')?.getAttribute("aria-label");

describe("use case see-external-repository", () => {
  it("lists a checkout outside the workspace under Repositories after the workspace ones, with its path, and keeps its project out of Folders", async () => {
    projects = { open: [{ root: `${EXT}/design`, name: "design" }], recent: ["/home/me/Sites/portfolio/web"] };
    await showView();
    const names = $$("#ws-group-repos ~ li .ws-repo-name").map((n) => n.textContent);
    expect(names).toEqual(["library-app", "cafe-website"]);
    const row = byText(".ws-repo-row", "cafe-website");
    expect(row.querySelector(".ws-repo-icon").textContent).toBe("source");
    expect(row.querySelector(".ws-repo-meta").textContent).toBe("design/menu-page · ~/code/cafe-website");
    expect($$("#ws-group-folders ~ li .ws-repo-name").map((n) => n.textContent)).toEqual(["portfolio"]);
  });

  it("tells two checkouts with one folder name apart by their paths", async () => {
    daemon.repos.push({ ...daemon.cafe, repo: "/home/me/work/cafe-website", worktrees: [wt("main", "/home/me/work/cafe-website")] });
    await showView();
    const metas = $$(".ws-repo-row[data-external] .ws-repo-meta").map((m) => m.textContent);
    expect(metas).toEqual(["design/menu-page · ~/code/cafe-website", "main · ~/work/cafe-website"]);
    expect(new Set($$(".ws-repo-row[data-external]").map((r) => r.id)).size).toBe(2);
  });

  it("selects it with its branches: your checkout, no New branch, checked out first, the rest not checked out, nothing to open", async () => {
    await showView();
    await pickRepo("#ws-repo-ext-_home_me_code_cafe-website");
    expect(callsOf("list_repos")).toContainEqual({ repo: EXT });
    expect($("#ws-branches-title").textContent).toBe("cafe-website");
    expect($("#ws-checkout-chip").hidden).toBe(false);
    expect($("#ws-new-branch").hidden).toBe(true);
    expect($$("#ws-branch-list [role=group] .ws-group-label").map((g) => g.textContent)).toEqual(["Checked out in ~/code/cafe-website", "Not checked out"]);
    expect($$("#ws-branch-list .ws-branch-row")[0].dataset.branch).toBe("design/menu-page");
    expect(byText("#ws-branch-list .ws-branch-row", "fix/opening-hours").textContent).toContain("2 ahead · 1 behind");
    expect(byText("#ws-branch-list .ws-branch-row", "main").textContent).toContain("Up to date");
    expect(byText("#ws-branch-list .ws-branch-row", "design/gallery").textContent).toContain("origin");
    expect(byText("#ws-branch-list .ws-branch-row", "main").textContent).not.toContain("default");
    expect($("#ws-branches-hint").hidden).toBe(false);
    expect($("#ws-branches-foot").hidden).toBe(true);
    expect($("#ws-col-detail").textContent).toContain("Checked out in your own folder");
    expect($("#ws-col-detail").textContent).toContain("only the files inside its project folders");
    expect($("#ws-col-detail").textContent).toContain("Artisign projects in this checkout");
  });

  it("a branch that is not checked out gets the git hint, never Open branch", async () => {
    await showView();
    await pickRepo("#ws-repo-ext-_home_me_code_cafe-website");
    byText("#ws-branch-list .ws-branch-row", "design/gallery").click();
    expect($("#ws-open-branch")).toBeNull();
    expect($("#ws-col-detail").textContent).toContain("This branch has no folder of its own");
    expect($("#ws-col-detail").textContent).toContain("git switch design/gallery");
    byText("#ws-branch-list .ws-branch-row", "fix/opening-hours").click();
    expect($("#ws-col-detail").textContent).toContain("To push");
    expect(callsOf("open_branch")).toEqual([]);
  });

  it("refreshes from the remote with the path, and an origin artisign refuses says so in the fetch bar", async () => {
    await showView();
    await pickRepo("#ws-repo-ext-_home_me_code_cafe-website");
    $("#ws-refresh").click();
    await flush();
    expect(callsOf("list_repos")).toContainEqual({ repo: EXT, fetch: true });
    expect($("#ws-fetch-notice").textContent).toBe("");
    daemon.fail.origin = true;
    $("#ws-refresh").click();
    await flush();
    expect($("#ws-fetch-notice").textContent).toContain("artisign can't fetch from this origin");
    expect($("#ws-fetch-notice").textContent).toContain("/mnt/backup/cafe-website.git");
    expect($$("#ws-branch-list .ws-branch-row").length).toBe(4);
  });

  it("a workspace repository keeps New branch and the legend", async () => {
    await showView();
    expect($("#ws-new-branch").hidden).toBe(false);
    expect($("#ws-checkout-chip").hidden).toBe(true);
    expect($("#ws-branches-foot").hidden).toBe(false);
  });

  it("marks a folder whose checkout could not be read, from the external_unreadable warning", async () => {
    projects = { open: [{ root: "/home/me/code/broken/design", name: "design" }], recent: [] };
    daemon.setWarnings([{ kind: "external_unreadable", repo: "/home/me/code/broken", message: "fatal: bad object" }]);
    await showView();
    const row = byText(".ws-repo-row", "broken");
    expect(row.querySelector(".ws-repo-meta").textContent).toBe("can't read this checkout");
    expect(row.querySelector("[aria-label=\"Can't read this checkout\"]")).toBeTruthy();
  });
});

describe("use case see-agent-presence", () => {
  const agents = () => [
    presence(),
    presence({ agent: { id: "b-coda", name: "Coda", client: "Codex" }, kind: "read", tool: "get_screen", last_at: clock - 40_000, branch: "design/login", project: `${ROOT}/library-app/design%2Flogin/design` }),
    presence({ agent: undefined, last_at: clock - 4 * 60_000, repo: null, branch: null, project: "/home/me/Sites/portfolio/web", tool: "get_project", kind: "read" }),
  ];

  it("marks the repository, branch and folder rows with who works there, and says it in one label", async () => {
    projects = { open: [], recent: ["/home/me/Sites/portfolio/web"] };
    daemon.setAgents(agents());
    await showView();
    expect(labelOf(byText(".ws-repo-row", "library-app"))).toBe("Dex is writing and Coda is reading in library-app".replace("Dex is writing and Coda is reading", "Coda is reading and Dex is writing".split(" and ").reverse().join(" and ")));
    expect(byText(".ws-repo-row", "library-app").querySelectorAll(".agent-avatar").length).toBe(2);
    expect(labelOf(byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders"))).toBe("Dex is writing in feature/loan-reminders");
    expect(labelOf(byText("#ws-branch-list .ws-branch-row", "design/login"))).toBe("Coda is reading in design/login");
    expect(byText("#ws-branch-list .ws-branch-row", "main").querySelector(".agent-avatar")).toBeNull();
    const folder = byText(".ws-repo-row", "portfolio");
    expect(labelOf(folder)).toBe("Agent is idle in portfolio");
    const avatar = folder.querySelector(".agent-avatar");
    expect(avatar.dataset.variant).toBeUndefined();
    expect(byText(".ws-repo-row", "library-app").querySelector('.agent-avatar[data-variant="writing"]')).toBeTruthy();
    expect(byText(".ws-repo-row", "library-app").querySelector('.agent-avatar[data-variant="reading"]')).toBeTruthy();
  });

  it("seeds from list_repos.agents, then follows the snapshots of the event stream without another list_repos", async () => {
    daemon.setAgents([presence()]);
    await showView();
    const lists = callsOf("list_repos").length;
    expect(labelOf(byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders"))).toContain("Dex is writing");
    view.setAgents([presence({ agent: { id: "b-coda", name: "Coda" }, kind: "read", branch: "main", last_at: clock - 1000 })]);
    expect(byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").querySelector(".agent-avatar")).toBeNull();
    expect(labelOf(byText("#ws-branch-list .ws-branch-row", "main"))).toBe("Coda is reading in main");
    view.setAgents([]);
    expect($$(".ws-agent-stack").length).toBe(0);
    expect(callsOf("list_repos").length).toBe(lists);
  });

  it("reads the presence again when the event stream reconnects, because the snapshots in between are lost", async () => {
    await showView();
    expect($$(".ws-agent-stack").length).toBe(0);
    daemon.setAgents([presence()]);
    const lists = callsOf("list_repos").length;
    await view.resync();
    await flush();
    expect(callsOf("list_repos").length).toBeGreaterThan(lists);
    expect($$(".ws-agent-stack").length).toBeGreaterThan(0);
  });

  it("a hidden view reads nothing on a reconnect; it reads when it is shown", async () => {
    await view.resync();
    expect(daemon.calls).toEqual([]);
  });

  it("an agent is active for 60 seconds and idle after that, still on its row; after 30 minutes it is gone", async () => {
    daemon.setAgents([presence({ last_at: clock - 50_000 })]);
    await showView();
    const row = () => byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders");
    expect(row().querySelector(".agent-avatar").dataset.variant).toBe("writing");
    clock += 15_000;
    view.setAgents([presence({ last_at: clock - 65_000 })]);
    expect(row().querySelector(".agent-avatar").dataset.variant).toBeUndefined();
    expect(labelOf(row())).toBe("Dex is idle in feature/loan-reminders");
    expect($("#ws-agent-list").textContent).toContain("Idle for 1 min");
    clock += 31 * 60_000;
    view.setAgents([presence({ last_at: clock - 31 * 60_000 })]);
    expect($$(".ws-agent-stack").length).toBe(0);
    expect($("#ws-agents-count").textContent).toBe("None");
  });

  it("a failed call shows the failed avatar and says so", async () => {
    daemon.setAgents([presence({ ok: false, agent: { id: "m", name: "Mira" }, tool: "patch_html" })]);
    await showView();
    expect(labelOf(byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders"))).toBe("Mira's last call failed in feature/loan-reminders");
    expect(byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").querySelector('.agent-avatar[data-variant="failed"]')).toBeTruthy();
  });

  it("shows at most three avatars and a +n, and lists every agent of the selected branch in its tray", async () => {
    daemon.setAgents(["Ann", "Bo", "Cy", "Di"].map((name, i) => presence({ agent: { id: `x${i}`, name, client: "Claude Code" }, last_at: clock - (4 - i) * 1000, tool: i === 3 ? "write_html" : "get_screen", kind: i === 3 ? "write" : "read" })));
    await showView();
    const stack = byText(".ws-repo-row", "library-app").querySelector(".ws-agent-stack");
    expect(stack.querySelectorAll(".agent-avatar").length).toBe(4);
    expect(stack.querySelector('.agent-avatar[data-variant="more"]').textContent).toBe("+1");
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    const tray = $("#ws-agent-tray");
    expect(tray.querySelector("strong").textContent).toBe("4 agents in this branch");
    expect(tray.querySelectorAll("li").length).toBe(4);
    expect(tray.textContent).toContain("Di (Claude Code) is writing");
    expect(tray.getAttribute("aria-live")).toBe("off");
  });

  it("the tray of one agent is a sentence with its last call", async () => {
    daemon.setAgents([presence()]);
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    expect($("#ws-agent-tray").textContent).toContain("Dex is writing in this branch. Last call: write_html, just now.");
    byText("#ws-branch-list .ws-branch-row", "main").click();
    expect($("#ws-agent-tray")).toBeNull();
  });

  it("agent names are text, never markup", async () => {
    daemon.setAgents([presence({ agent: { id: "x", name: "<img src=x onerror=alert(1)>" } })]);
    await showView();
    expect($("#ws-agent-list img")).toBeNull();
    expect($("#ws-agent-list").textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("nested folder groups (CHR-1453)", () => {
  it("an agent in a nested group's project shows on that group only, not on the group above it", async () => {
    projects = { open: [], recent: ["/home/me/Sites/shop/web", "/home/me/Sites/shop/web/apps/admin"] };
    daemon.setAgents([presence({ repo: null, branch: null, project: "/home/me/Sites/shop/web/apps/admin" })]);
    await showView();
    const outer = byText(".ws-repo-row", "shop");
    const nested = byText(".ws-repo-row", "apps");
    expect(outer.querySelector(".agent-avatar")).toBeNull();
    expect(nested.querySelector(".agent-avatar")).toBeTruthy();
    expect($("#ws-agent-list .ws-agent-status").textContent).toContain("apps");
    $("#ws-agent-list .ws-agent-row").click();
    await flush();
    expect($("#ws-detail-name").textContent).toBe("apps");
  });
});

describe("use case see-all-agents", () => {
  it("lists every agent below Folders, active first, with client, state and place, and counts them", async () => {
    projects = { open: [], recent: ["/home/me/Sites/portfolio/web"] };
    daemon.setAgents([
      presence({ agent: undefined, last_at: clock - 4 * 60_000, repo: null, branch: null, project: "/home/me/Sites/portfolio/web" }),
      presence({ agent: { id: "b-coda", name: "Coda", client: "Codex" }, kind: "read", last_at: clock - 40_000, branch: "design/login" }),
      presence(),
    ]);
    await showView();
    expect($("#ws-agents-count").textContent).toBe("2 active · 1 idle");
    const rows = $$("#ws-agent-list .ws-agent-row").map((r) => [r.querySelector(".ws-agent-name").textContent, r.querySelector(".ws-agent-status").textContent]);
    expect(rows).toEqual([
      ["DexClaude Code", "Writing · library-app › feature/loan-reminders"],
      ["CodaCodex", "Reading · library-app › design/login"],
      ["Agentno name sent", "Idle for 4 min · portfolio"],
    ]);
    expect($$("#ws-agent-list .ws-agent-row").every((r) => r.tagName === "BUTTON")).toBe(true);
    expect($("#ws-agents").compareDocumentPosition($("#ws-repo-list")) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it("selecting an agent selects its repository and branch and shows the branch detail", async () => {
    daemon.setAgents([presence({ agent: { id: "b-coda", name: "Coda" }, kind: "read", branch: "design/login" })]);
    await showView();
    await pickRepo("#ws-repo-ext-_home_me_code_cafe-website");
    expect($("#ws-branches-title").textContent).toBe("cafe-website");
    $("#ws-agent-list .ws-agent-row").click();
    await flush();
    expect($("#ws-branches-title").textContent).toBe("library-app");
    expect($("#ws-detail-name").textContent).toBe("design/login");
    expect(byText("#ws-branch-list .ws-branch-row", "design/login").getAttribute("aria-selected")).toBe("true");
  });

  it("selecting an agent in a folder selects the folder", async () => {
    projects = { open: [], recent: ["/home/me/Sites/portfolio/web"] };
    daemon.setAgents([presence({ repo: null, branch: null, project: "/home/me/Sites/portfolio/web" })]);
    await showView();
    $("#ws-agent-list .ws-agent-row").click();
    await flush();
    expect($("#ws-detail-name").textContent).toBe("portfolio");
  });

  it("an agent in a place the view does not list is shown, but its row leads nowhere", async () => {
    daemon.setAgents([presence({ repo: "elsewhere", branch: "main", project: null })]);
    await showView();
    const row = $("#ws-agent-list .ws-agent-row");
    expect(row.textContent).toContain("elsewhere › main");
    expect(row.disabled).toBe(true);
  });

  it("with no agent the section says None and how agents show up", async () => {
    await showView();
    expect($("#ws-agents-count").textContent).toBe("None");
    expect($("#ws-agents-empty").hidden).toBe(false);
    expect($$("#ws-agent-list li").length).toBe(0);
    view.setAgents([presence()]);
    expect($("#ws-agents-empty").hidden).toBe(true);
  });

  it("the sidebar updates while it is shown and keeps the focus on the focused agent row", async () => {
    daemon.setAgents([presence()]);
    await showView();
    $("#ws-agent-list .ws-agent-row").focus();
    view.setAgents([presence({ tool: "set_tokens", last_at: clock - 100 }), presence({ agent: { id: "b2", name: "Coda" }, kind: "read", last_at: clock - 10_000 })]);
    expect($$("#ws-agent-list .ws-agent-row").length).toBe(2);
    expect(document.activeElement.dataset.agent).toBe("id:b-dex");
  });
});

describe("use case review-branch-changes", () => {
  const select = async () => {
    daemon.setDiffs(loanDiffs());
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
  };
  const review = async () => {
    await select();
    $("#ws-btn-review").click();
    await flush();
  };

  it("Review changes swaps the branch column for the changed files and the detail column for the diff", async () => {
    await select();
    expect($("#ws-btn-review").textContent).toContain("Review changes");
    $("#ws-btn-review").click();
    expect($("#ws-col-changes").hidden).toBe(false);
    expect($("#ws-col-diff").hidden).toBe(false);
    expect($("#ws-col-branches").hidden).toBe(true);
    expect($("#ws-col-detail").hidden).toBe(true);
    expect($("#ws-changes-branch").textContent).toBe("library-app › feature/loan-reminders");
    expect($("#ws-file-list").getAttribute("aria-busy")).toBe("true");
    await flush();
    expect($("#ws-file-list").getAttribute("aria-busy")).toBe("false");
    expect(callsOf("get_branch_diff")[0]).toEqual({ repo: "library-app", branch: "feature/loan-reminders" });
  });

  it("lists Not committed and Committed, not on origin, with status letters, counts and renames", async () => {
    await review();
    expect($$("#ws-file-list [role=group] .ws-group-label").map((g) => g.textContent)).toEqual(["Not committed6 files", "Committed, not on origin2 commits · 2 files"]);
    const row = (path, section = "uncommitted") => $(`#ws-file-list [data-key="${section}:${path}"]`);
    expect(row("design/screens/loan-reminder.html").querySelector(".ws-file-status").textContent).toBe("M");
    expect(row("design/screens/loan-reminder.html").querySelector(".ws-counts").textContent).toBe("+14 \u22123");
    expect(row("design/screens/reminder-settings.html").querySelector(".ws-file-status").textContent).toBe("A");
    expect(row("design/screens/reminder-settings.html").querySelector(".ws-counts").textContent).toBe("new, untracked");
    expect(row("design/screens/reminder-sent.html").querySelector(".ws-file-status").textContent).toBe("R");
    expect(row("design/screens/reminder-sent.html").textContent).toContain("reminder-done.html \u2192 reminder-sent.html");
    expect(row("design/screens/overdue-banner.html").querySelector(".ws-file-status").textContent).toBe("D");
    expect(row("design/screens/overdue-banner.html").querySelector(".ws-counts").textContent).toBe("\u221222");
    expect(row("design/flows.json", "ahead").querySelector(".ws-counts").textContent).toBe("+2140");
    expect(row("design/flows.json").getAttribute("aria-selected")).toBe("false");
    expect(row("design/flows.json", "ahead")).not.toBe(row("design/flows.json"));
  });

  it("opens the first file's diff with old and new line numbers and a +/\u2212 glyph in each changed line", async () => {
    await review();
    expect(callsOf("get_branch_diff")[1]).toEqual({ repo: "library-app", branch: "feature/loan-reminders", path: "design/screens/loan-reminder.html" });
    expect($("#ws-diff-path").textContent).toBe("design/screens/loan-reminder.html");
    const lines = $$("#ws-diff-body .ws-diff-line");
    expect(lines.map((l) => l.dataset.type)).toEqual(["hunk", "context", "removed", "added", "added", "context"]);
    expect(lines[1].querySelectorAll(".ws-diff-no")[0].textContent).toBe("12");
    expect(lines[2].querySelector(".ws-diff-mark").textContent).toBe("\u2212");
    expect(lines[3].querySelector(".ws-diff-mark").textContent).toBe("+");
    expect($("#ws-diff-body").getAttribute("role")).toBe("region");
    expect($("#ws-diff-body").getAttribute("aria-label")).toBe("Diff of design/screens/loan-reminder.html");
    expect($("#ws-diff-body").tabIndex).toBe(0);
    expect($("#ws-diff-path").closest("header").textContent).toContain("Not committed");
  });

  it("escapes file content: markup in a diff is text", async () => {
    await review();
    expect($("#ws-diff-body img")).toBeNull();
    expect($("#ws-diff-body b")).toBeNull();
    expect($("#ws-diff-body").textContent).toContain("<img src=x onerror=alert(1)> line");
    expect($("#ws-diff-body").textContent).toContain("<b>old</b> line");
    expect($("#ws-diff-body").textContent).toContain('<section id="reminders">');
  });

  it("escapes file names too", async () => {
    daemon.setDiffs({ "library-app|feature/loan-reminders": { uncommitted: [entry("x/<img src=x onerror=alert(1)>.html", { patch: "@@ -1 +1 @@\n-a\n+b\n" })], ahead: null } });
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    $("#ws-btn-review").click();
    await flush();
    expect($("#ws-file-list img")).toBeNull();
    expect($("#ws-diff-path").textContent).toContain("<img src=x onerror=alert(1)>.html");
  });

  it("picking another file loads its diff; the same path in both sections is two rows with their own diff", async () => {
    await review();
    $('#ws-file-list [data-key="ahead:design/flows.json"]').click();
    await flush();
    expect(callsOf("get_branch_diff").at(-1)).toEqual({ repo: "library-app", branch: "feature/loan-reminders", path: "design/flows.json" });
    expect($("#ws-diff-path").closest("header").textContent).toContain("Committed, not on origin");
    expect($('#ws-file-list [data-key="ahead:design/flows.json"]').getAttribute("aria-selected")).toBe("true");
    expect($('#ws-file-list [data-key="uncommitted:design/flows.json"]').getAttribute("aria-selected")).toBe("false");
  });

  it("a cut diff says so after the lines, with the 64 KiB and the way to read the rest", async () => {
    await review();
    $('#ws-file-list [data-key="ahead:design/flows.json"]').click();
    await flush();
    const note = $("#ws-diff-body .ws-notice--warning");
    expect(note.textContent).toContain("Only the first 64 KiB of this diff are shown");
    expect(note.textContent).toContain("flows.json changed by 2,140 lines in these commits");
    expect(note.textContent).toContain("git diff");
    expect($$("#ws-diff-body .ws-diff-line").length).toBeGreaterThan(0);
  });

  it("a binary file the list names needs no diff call; an untracked one is known once it was read", async () => {
    const d = loanDiffs();
    d["library-app|feature/loan-reminders"].uncommitted.push(entry("design/assets/logo.png", { binary: true, additions: null, deletions: null, status: "modified" }));
    daemon.setDiffs(d);
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    $("#ws-btn-review").click();
    await flush();
    const before = callsOf("get_branch_diff").length;
    $('#ws-file-list [data-key="uncommitted:design/assets/logo.png"]').click();
    await flush();
    expect(callsOf("get_branch_diff").length).toBe(before);
    expect($("#ws-diff-body").textContent).toContain("logo.png is a binary file");
    expect($("#ws-diff-body").textContent).toContain("artisign shows line changes for text files only");
    expect($('#ws-file-list [data-key="uncommitted:design/assets/logo.png"] .ws-counts').textContent).toBe("binary");
  });

  it("an untracked binary shows as binary after its read, with no lines", async () => {
    daemon.setDiffs(loanDiffs());
    const d = loanDiffs();
    d["library-app|feature/loan-reminders"].uncommitted = [entry("design/assets/cover.png", { status: "added", untracked: true, binary: true, additions: null, deletions: null, patch: null })];
    daemon.setDiffs(d);
    // The list form of an untracked file says nothing about binary: the fake turns that into null; the path form carries the flag.
    const list = daemon.calls;
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    $("#ws-btn-review").click();
    await flush();
    expect(list.some((c) => c.input.path === "design/assets/cover.png")).toBe(true);
    expect($("#ws-diff-body").textContent).toContain("cover.png is a binary file");
    expect($("#ws-diff-body").textContent).toContain("new in feature/loan-reminders and not committed yet");
    expect($$("#ws-diff-body .ws-diff-line").length).toBe(0);
    expect($('#ws-file-list [data-key="uncommitted:design/assets/cover.png"] .ws-counts').textContent).toBe("binary");
  });

  it("an untracked folder (a nested repository) is listed once, as a folder, without a diff call", async () => {
    daemon.setDiffs({ "library-app|feature/loan-reminders": { uncommitted: [entry("vendor/lib/", { status: "added", untracked: true, directory: true, binary: null, additions: null, deletions: null })], ahead: null } });
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    $("#ws-btn-review").click();
    await flush();
    expect($("#ws-file-list .ws-counts").textContent).toBe("folder");
    expect(callsOf("get_branch_diff").every((c) => !c.path)).toBe(true);
    expect($("#ws-diff-body").textContent).toContain("lib/ is a folder with its own git repository");
  });

  it("while it reads, the list and the diff say so; a list cut at 1000 files says that too", async () => {
    daemon.setDiffs(loanDiffs());
    const release = daemon.hold();
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    $("#ws-btn-review").click();
    await flush();
    expect($("#ws-file-list").textContent).toContain("Reading the changes of feature/loan-reminders");
    expect($("#ws-file-list progress")).toBeTruthy();
    expect($("#ws-col-diff").textContent).toContain("The diff of the file you pick shows here.");
    release();
    await flush();
    expect($("#ws-file-list progress")).toBeNull();
  });

  it("a list over the cap shows the line under the section", async () => {
    const many = Array.from({ length: 1000 }, (_, i) => entry(`d/f${i}.txt`));
    daemon.setDiffs({ "library-app|feature/loan-reminders": { uncommitted: many, ahead: null, truncated: true } });
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    $("#ws-btn-review").click();
    await flush();
    expect($("#ws-file-list").textContent).toContain("Showing the first 1,000 changed files.");
    expect($("#ws-files-uncommitted").textContent).toContain("1,000 files");
  });

  it("a branch folder that is gone leads to the error state with Try again and Back; Try again reads again", async () => {
    daemon.setDiffs(loanDiffs());
    daemon.fail.diff = { code: "not_found", reason: "worktree_not_found", message: "gone" };
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    $("#ws-btn-review").click();
    await flush();
    expect($("#ws-file-list .ws-notice--error").getAttribute("role")).toBe("alert");
    expect($("#ws-file-list").textContent).toContain("The changes of feature/loan-reminders can't be read");
    expect($("#ws-col-diff").textContent).toContain("No diff to show.");
    delete daemon.fail.diff;
    $("#ws-changes-retry").click();
    await flush();
    expect($$("#ws-file-list .ws-file-row").length).toBeGreaterThan(0);
    $("#ws-changes-back").click();
    expect($("#ws-col-branches").hidden).toBe(false);
  });

  it("a file that changed under the list (file_not_changed) refreshes the list and drops it", async () => {
    await review();
    const d = loanDiffs();
    d["library-app|feature/loan-reminders"].uncommitted = d["library-app|feature/loan-reminders"].uncommitted.filter((e) => e.path !== "design/flows.json");
    daemon.setDiffs(d);
    daemon.fail.file = true;
    $('#ws-file-list [data-key="uncommitted:design/flows.json"]').click();
    await flush();
    delete daemon.fail.file;
    await flush();
    expect($('#ws-file-list [data-key="uncommitted:design/flows.json"]')).toBeNull();
  });

  it("Back and Escape return to the branches; a second Escape closes the view", async () => {
    await review();
    $("#ws-changes-back").click();
    expect($("#ws-col-branches").hidden).toBe(false);
    expect($("#ws-col-changes").hidden).toBe(true);
    expect(document.activeElement.id).toBe("ws-btn-review");
    $("#ws-btn-review").click();
    await flush();
    $("#ws-file-list .ws-file-row").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect($("#ws-col-branches").hidden).toBe(false);
    expect(view.isShown()).toBe(true);
    $("#ws-btn-review").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(view.isShown()).toBe(false);
  });

  it("previous and next walk the files across both sections, J and K too, disabled at the ends", async () => {
    await review();
    const total = $$("#ws-file-list .ws-file-row").length;
    expect($("#ws-prev-file").getAttribute("aria-disabled")).toBe("true");
    expect($("#ws-next-file").getAttribute("aria-disabled")).toBeNull();
    $("#ws-next-file").click();
    await flush();
    expect($("#ws-diff-path").textContent).toBe("design/screens/reminder-settings.html");
    $("#ws-file-list").dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true }));
    await flush();
    expect($("#ws-diff-path").textContent).toBe("design/screens/loan-reminder.html");
    for (let i = 0; i < total - 1; i++) {
      $("#ws-file-list").dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }));
      await flush();
    }
    expect($("#ws-diff-path").textContent).toBe("design/screens/loan-detail.html");
    expect($("#ws-next-file").getAttribute("aria-disabled")).toBe("true");
    expect($('#ws-file-list [role="option"][aria-selected="true"]').dataset.key).toBe("ahead:design/screens/loan-detail.html");
  });

  it("keeps the keyboard alive after a pick: focus follows the selected row, J, K and Escape work on the focused element", async () => {
    await review();
    const press = (key) => {
      document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    };
    $("#ws-file-list [role=option]").focus();
    press("j");
    await flush();
    expect($("#ws-diff-path").textContent).toBe("design/screens/reminder-settings.html");
    expect(document.activeElement.getAttribute("role")).toBe("option");
    expect(document.activeElement.getAttribute("aria-selected")).toBe("true");
    press("j");
    await flush();
    expect($("#ws-diff-path").textContent).toBe("design/screens/reminder-sent.html");
    press("k");
    await flush();
    expect($("#ws-diff-path").textContent).toBe("design/screens/reminder-settings.html");
    press("Escape");
    expect($("#ws-col-branches").hidden).toBe(false);
  });

  it("focus in the diff body survives J: the loading body that replaces it is focusable too, so the next J, K and Escape still arrive", async () => {
    await review();
    $("#ws-diff-body").focus();
    const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    const release = daemon.hold();
    press("j");
    await flush();
    expect($("#ws-diff-body").getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe($("#ws-diff-body"));
    press("j");
    release();
    await flush();
    expect($("#ws-diff-path").textContent).toBe("design/screens/reminder-sent.html");
    press("Escape");
    expect($("#ws-col-branches").hidden).toBe(false);
  });

  it("a focused next button keeps focus after it loads the next diff", async () => {
    await review();
    $("#ws-next-file").focus();
    $("#ws-next-file").click();
    await flush();
    expect(document.activeElement.id).toBe("ws-next-file");
  });

  it("the footer opens the same Commit and Push dialogs as the branch detail", async () => {
    await review();
    $("#ws-changes-commit").click();
    expect($("#ws-commit-dialog").open).toBe(true);
    expect($("#ws-commit-dialog").textContent).toContain("12 changed files");
    pressEscape($("#ws-commit-dialog"));
    expect(byText("#ws-changes-foot button", "Push 2 commits")).toBeTruthy();
    $("#ws-changes-push").click();
    expect($("#ws-push-dialog").open).toBe(true);
  });

  it("a branch with nothing to review shows no actions, only a quiet note; the default branch keeps its chip and the trunk look", async () => {
    await showView();
    byText("#ws-branch-list .ws-branch-row", "main").click();
    expect($("#ws-btn-review")).toBeNull();
    expect($("#ws-btn-commit")).toBeNull();
    expect($("#ws-btn-push")).toBeNull();
    expect($("#ws-col-detail").textContent).toContain("Nothing to review");
    expect($("#ws-col-detail").textContent).toContain("Open in the workspace \u00b7 default branch");
    const row = byText("#ws-branch-list .ws-branch-row", "main");
    expect(row.classList.contains("is-trunk")).toBe(true);
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(row.textContent).toContain("default");
  });

  it("if only one side is empty Review changes is still there, and the list has one section", async () => {
    daemon.lib.worktrees[2].ahead = 0;
    daemon.lib.worktrees[2].changes = 3;
    daemon.setDiffs({ "library-app|feature/loan-reminders": { uncommitted: [entry("a.txt", { patch: "@@ -1 +1 @@\n-a\n+b\n" })], ahead: [] } });
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    expect($("#ws-btn-review")).toBeTruthy();
    expect($("#ws-btn-push").disabled).toBe(true);
    $("#ws-btn-review").click();
    await flush();
    expect($$("#ws-file-list [role=group]").length).toBe(1);
  });

  it("with no origin to compare to the list has only Not committed", async () => {
    const d = loanDiffs();
    d["library-app|feature/loan-reminders"].ahead = null;
    daemon.setDiffs(d);
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    $("#ws-btn-review").click();
    await flush();
    expect($$("#ws-file-list [role=group] .ws-group-label").map((g) => g.id)).toEqual(["ws-files-uncommitted"]);
  });

  it("never writes: Review changes only reads", async () => {
    await review();
    $("#ws-next-file").click();
    await flush();
    const names = new Set(daemon.calls.map((c) => c.name));
    expect([...names].sort()).toEqual(["get_branch_diff", "list_repos"]);
  });

  it("works for a checkout outside the workspace, addressed by its path", async () => {
    daemon.setDiffs({ [`${EXT}|design/menu-page`]: { uncommitted: [entry("design/screens/menu.html", { patch: "@@ -1 +1 @@\n-a\n+b\n" }), entry("src/menu.js", { patch: "@@ -1 +1 @@\n-a\n+b\n" })], ahead: [] } });
    await showView();
    await pickRepo("#ws-repo-ext-_home_me_code_cafe-website");
    $("#ws-btn-review").click();
    await flush();
    expect(callsOf("get_branch_diff")[0]).toEqual({ repo: EXT, branch: "design/menu-page" });
    expect($("#ws-changes-branch").textContent).toBe("cafe-website \u203a design/menu-page");
    expect($$("#ws-file-list .ws-file-row").length).toBe(2);
  });
});

describe("use case commit-external-repository", () => {
  const filesOf = () => ({
    uncommitted: [
      entry("design/screens/menu.html", { status: "added", untracked: true }),
      entry("design/screens/menu-item.html", { additions: 5, deletions: 1 }),
      entry("design/screens/specials.html", { status: "deleted", additions: 0, deletions: 41 }),
      entry("design/design-system/components/price-tag.html", { status: "added", additions: 12, deletions: 0 }),
      entry("design/design-system/tokens.json", { additions: 3, deletions: 0 }),
      entry("design/flows.json", { additions: 2, deletions: 1 }),
      entry("src/menu.js", { additions: 9, deletions: 2 }),
      entry("README.md", { additions: 1, deletions: 0 }),
    ],
    ahead: [],
  });
  const open = async () => {
    daemon.setDiffs({ [`${EXT}|design/menu-page`]: filesOf() });
    await showView();
    await pickRepo("#ws-repo-ext-_home_me_code_cafe-website");
    $("#ws-btn-commit").click();
    await flush();
  };
  const type = (text) => {
    const message = $("#ws-commit-dialog textarea");
    message.value = text;
    message.dispatchEvent(new Event("input", { bubbles: true }));
  };

  it("lists what will be committed and what stays out, and names the count on the confirm button", async () => {
    await open();
    const dialog = $("#ws-commit-dialog");
    expect(dialog.querySelector(".float-dialog-sub").textContent).toBe("Saves the changes in the artisign project folders as one commit.");
    expect(dialog.querySelector(".ws-summary").textContent).toContain("cafe-website");
    expect(dialog.querySelector(".ws-summary").textContent).toContain("~/code/cafe-website");
    const heads = $$("#ws-commit-dialog .ws-commit-head").map((n) => n.textContent);
    expect(heads).toEqual(["Will be committed6 files in design/", "Not included2 files outside the project folders"]);
    const lists = $$("#ws-commit-dialog .ws-commit-files");
    expect([...lists[0].querySelectorAll(".ws-file-name")].map((n) => n.textContent)).toEqual(["menu.html", "menu-item.html", "specials.html", "price-tag.html", "tokens.json", "flows.json"]);
    expect([...lists[1].querySelectorAll(".ws-file-path")].map((n) => n.textContent)).toEqual(["src/menu.js", "README.md"]);
    expect(dialog.textContent).toContain("These stay uncommitted in your checkout. Commit them with git when you're ready.");
    expect(byText("#ws-commit-dialog button", "Commit 6 files")).toBeTruthy();
    expect(byText("#ws-commit-dialog button", "Commit 6 files").disabled).toBe(true);
  });

  it("commits, then says which files are still uncommitted and offers the push", async () => {
    await open();
    type("docs: screens for the menu page");
    byText("#ws-commit-dialog button", "Commit 6 files").click();
    await flush();
    expect(callsOf("commit_branch")).toEqual([{ repo: EXT, branch: "design/menu-page", message: "docs: screens for the menu page" }]);
    const note = $("#ws-commit-dialog .ws-notice--success");
    expect(note.textContent).toContain("Committed 6 files to design/menu-page");
    expect(note.textContent).toContain("7c1e0b4 docs: screens for the menu page");
    expect(note.textContent).toContain("The branch now has 2 commits that are not on origin yet.");
    expect(note.textContent).toContain("2 files outside the project folders are still uncommitted: src/menu.js, README.md.");
    expect(byText("#ws-commit-dialog button", "Done")).toBeTruthy();
    byText("#ws-commit-dialog button", "Push 2 commits").click();
    expect($("#ws-push-dialog").open).toBe(true);
    expect($("#ws-push-dialog").textContent).toContain("cafe-website");
  });

  it("with only files outside the project folders there is nothing to commit and no message to ask for", async () => {
    daemon.setDiffs({ [`${EXT}|design/menu-page`]: { uncommitted: [entry("src/menu.js"), entry("README.md")], ahead: [] } });
    await showView();
    await pickRepo("#ws-repo-ext-_home_me_code_cafe-website");
    $("#ws-btn-commit").click();
    await flush();
    const dialog = $("#ws-commit-dialog");
    expect(dialog.querySelector(".ws-notice--info").textContent).toContain("Nothing to commit in the project folders");
    expect(dialog.querySelector(".ws-notice--info").textContent).toContain("design/ has no changes since the last commit of design/menu-page. artisign makes no commit.");
    expect(dialog.querySelectorAll(".ws-commit-files").length).toBe(1);
    expect(dialog.querySelector("textarea").closest(".text-field").hidden).toBe(true);
    expect(byText("#ws-commit-dialog button", "Close")).toBeTruthy();
    expect(dialog.textContent).not.toContain("Commit 0 files");
    expect(callsOf("commit_branch")).toEqual([]);
  });

  it("a cut file list never concludes there is nothing to commit: Commit stays available with a note that the list is incomplete", async () => {
    daemon.setDiffs({ [`${EXT}|design/menu-page`]: { uncommitted: [entry("src/menu.js"), entry("README.md")], ahead: [], truncated: true } });
    await showView();
    await pickRepo("#ws-repo-ext-_home_me_code_cafe-website");
    $("#ws-btn-commit").click();
    await flush();
    const dialog = $("#ws-commit-dialog");
    expect(dialog.querySelector(".ws-notice--info")).toBeNull();
    expect(dialog.textContent).toContain("The list of changed files is incomplete");
    expect(dialog.querySelector("textarea").closest(".text-field").hidden).toBe(false);
    type("docs: more screens");
    const commit = byText("#ws-commit-dialog button", "Commit changes");
    expect(commit.disabled).toBe(false);
    commit.click();
    await flush();
    expect(callsOf("commit_branch")).toEqual([{ repo: EXT, branch: "design/menu-page", message: "docs: more screens" }]);
  });

  it("a workspace repository commits the whole worktree as before, with no file list", async () => {
    await showView();
    byText("#ws-branch-list .ws-branch-row", "feature/loan-reminders").click();
    $("#ws-btn-commit").click();
    await flush();
    expect($("#ws-commit-dialog .ws-commit-files")).toBeNull();
    expect($("#ws-commit-dialog .float-dialog-sub").textContent).toBe("Commits every change in this branch's folder.");
    expect(callsOf("get_branch_diff")).toEqual([]);
  });
});

describe("use case push-external-repository", () => {
  it("a push artisign refuses before it connects says why, with the address, and pushes nothing", async () => {
    daemon.fail.origin = true;
    await showView();
    await pickRepo("#ws-repo-ext-_home_me_code_cafe-website");
    $("#ws-btn-push").click();
    const dialog = $("#ws-push-dialog");
    expect(dialog.querySelector(".ws-summary").textContent).toContain("cafe-website");
    expect(dialog.querySelector(".ws-summary").textContent).toContain("~/code/cafe-website");
    expect(dialog.querySelector(".ws-summary").textContent).toContain("design/menu-page \u2192 origin/design/menu-page");
    byText("#ws-push-dialog button", "Push 1 commit").click();
    await flush();
    const note = dialog.querySelector(".ws-notice--error");
    expect(note.textContent).toContain("Nothing was pushed: artisign can't push to this origin");
    expect(note.textContent).toContain("/mnt/backup/cafe-website.git");
    expect(note.textContent).toContain("ssh:// or https:// address");
    expect(callsOf("push_branch")).toEqual([{ repo: EXT, branch: "design/menu-page" }]);
    expect(byText("#ws-push-dialog button", "Close")).toBeTruthy();
  });

  it("an accepted push reports the commit", async () => {
    await showView();
    await pickRepo("#ws-repo-ext-_home_me_code_cafe-website");
    $("#ws-btn-push").click();
    byText("#ws-push-dialog button", "Push 1 commit").click();
    await flush();
    expect($("#ws-push-dialog .ws-notice--success").textContent).toContain("Pushed 1 commit");
  });
});
