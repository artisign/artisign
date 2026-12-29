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
import { ROOT, branch, fakeDaemon, json, project } from "./workspace-fake.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const EXT = "/home/me/code/cafe-website";
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
const byText = (sel, text) => $$(sel).find((el) => el.textContent.includes(text));

let clock = 1_800_000_000_000;
const NOW = () => clock;
const presence = (over = {}) => ({ agent: { id: "b-dex", name: "Dex", client: "Claude Code" }, last_at: clock - 2000, tool: "write_html", kind: "write", ok: true, project: `${ROOT}/library-app/feature%2Floan-reminders/design`, repo: "library-app", branch: "feature/loan-reminders", ...over });

/** The shared fake daemon with `library-app`, the checkout `cafe-website` outside the workspace, and `get_branch_diff`. */
function diffDaemon() {
  const at = (name) => `${ROOT}/library-app/${name.replace(/\//g, "%2F")}`;
  const lib = {
    repo: "library-app",
    kind: "workspace",
    url: "git@github.com:acme/library-app.git",
    default_branch: "main",
    fetchedAge: 120_000,
    branches: [
      branch("main", { worktree: at("main"), behind: 3, projects: [project(at("main"))], age: 3_600_000 }),
      branch("design/login", { worktree: at("design/login"), age: 600_000 }),
      branch("feature/loan-reminders", { worktree: at("feature/loan-reminders"), changes: 12, ahead: 2, projects: [project(at("feature/loan-reminders"))] }),
      branch("design/onboarding", { local: false, ahead: null, behind: null, changed: null, age: 7_200_000 }),
    ],
  };
  const cafe = {
    repo: EXT,
    kind: "external",
    name: "cafe-website",
    url: "git@github.com:acme/cafe-website.git",
    default_branch: "main",
    fetchedAge: 1_200_000,
    branches: [branch("design/menu-page", { worktree: EXT, remote: false, changes: 8, ahead: 1, behind: null, projects: [project(EXT)], age: 1_800_000 }), branch("main")],
  };
  const daemon = fakeDaemon({ repos: [lib, cafe], now: NOW });
  const { handlers, fail, state } = daemon;
  let diffs = {};
  let pending = null; // a promise the next diff read waits for
  handlers.get_branch_diff = async (input) => {
    if (pending) await pending;
    if (fail.diff) return json(404, fail.diff);
    const d = diffs[`${input.repo}|${input.branch}`];
    if (!input.path) return json(200, { repo: input.repo, branch: input.branch, head: "abc", base: "def", uncommitted: d.uncommitted.map((e) => ({ ...e, patch: undefined, ...(e.untracked ? { binary: null, additions: null, deletions: null } : {}) })), ahead: d.ahead === null ? null : d.ahead.map((e) => ({ ...e, patch: undefined })), truncated: d.truncated === true, warnings: [] });
    if (fail.file) return json(404, { code: "not_found", reason: "file_not_changed", message: "not changed" });
    const pick = (list) => (list ?? []).filter((e) => e.path === input.path);
    return json(200, { repo: input.repo, branch: input.branch, head: "abc", base: "def", uncommitted: pick(d.uncommitted), ahead: d.ahead === null ? null : pick(d.ahead), truncated: false, warnings: [] });
  };
  handlers.commit_branch = (input) => {
    const b = state.repos.find((r) => r.repo === input.repo).branches.find((x) => x.branch === input.branch);
    b.changes = 2;
    b.ahead += 1;
    return json(200, { repo: input.repo, branch: input.branch, sha: "7c1e0b4aa", files: ["design/screens/menu.html", "design/screens/menu-item.html", "design/screens/specials.html", "design/design-system/components/price-tag.html", "design/design-system/tokens.json", "design/flows.json"] });
  };
  handlers.push_branch = () => (fail.origin ? json(409, { code: "invalid_state", reason: "origin_unsupported", message: "origin push address /mnt/backup/cafe-website.git is not an ssh://, https:// or git@host:path address" }) : json(200, { repo: EXT, branch: "design/menu-page", result: "pushed", old: null, new: "a", commits: 1, warnings: [] }));
  return {
    ...daemon,
    lib,
    setAgents: (list) => (state.agents = list),
    setDiffs: (d) => (diffs = d),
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
let opened;

function mount(extra = {}) {
  document.body.innerHTML = bodyHtml;
  installDialogStubs();
  clock = 1_800_000_000_000;
  daemon = diffDaemon();
  vi.stubGlobal("fetch", daemon.fetchStub);
  opened = [];
  view = createWorkspaceView({
    rootEl: $("#workspace-view"),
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
  view.hide();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const callsOf = (name) => daemon.calls.filter((c) => c.name === name).map((c) => c.input);
const showView = async () => {
  view.show();
  await flush();
};
const row = (name) => $(`#ws-content .ws-row[data-branch="${name}"]`);
const labelOf = (el) => el.querySelector('[role="img"]')?.getAttribute("aria-label");
const menuItem = (label) => byText("#ws-row-menu button", label);
const openMenu = (name) => row(name).querySelector(".ws-row-more").click();
const choose = async (name, label) => {
  openMenu(name);
  menuItem(label).click();
  await flush();
};
const openRepo = async () => {
  $("#ws-repo-library-app").click();
  await flush();
};

const folder = (path, age = 3_600_000) => ({ project: path, age });

describe("use case see-agent-presence", () => {
  const agents = () => [
    presence(),
    presence({ agent: { id: "b-coda", name: "Coda", client: "Codex" }, kind: "read", tool: "get_screen", last_at: clock - 40_000, branch: "design/login" }),
    presence({ agent: undefined, last_at: clock - 4 * 60_000, repo: null, branch: null, project: "/home/me/Sites/portfolio/web", tool: "get_project", kind: "read" }),
  ];

  it("says on the rows of Recently changed who is there and what they do now, never who made a change", async () => {
    daemon.state.folders = [folder("/home/me/Sites/portfolio/web")];
    daemon.setAgents(agents());
    await showView();
    expect(row("feature/loan-reminders").querySelector(".ws-presence").textContent).toBe("Dex is writing, last change 1 min ago");
    expect(row("design/login").querySelector(".ws-presence").textContent).toMatch(/^Coda is reading, last change /);
    // The line that already names the time does not get the hover time on top ("3 h ago 3 h ago").
    expect(row("design/login").querySelector(".ws-sub-time")).toBeNull();
    expect(row("feature/loan-reminders").querySelector(".ws-sub-time")).toBeNull();
    expect(row("main").querySelector(".agent-avatar")).toBeNull();
    expect(row("portfolio").querySelector(".ws-presence").textContent).toBe("Agent is idle");
  });

  it("marks the repository and folder rows of the sidebar, and the branch rows of a repository", async () => {
    daemon.state.folders = [folder("/home/me/Sites/portfolio/web")];
    daemon.setAgents(agents());
    await showView();
    expect(byText(".ws-repo-row", "library-app").querySelectorAll(".agent-avatar").length).toBe(2);
    expect(labelOf(byText(".ws-repo-row", "portfolio"))).toBe("Agent is idle in portfolio");
    await openRepo();
    expect(labelOf(row("feature/loan-reminders"))).toBe("Dex is writing in feature/loan-reminders");
    expect(labelOf(row("design/login"))).toBe("Coda is reading in design/login");
  });

  it("follows the snapshots of the event stream, and drops an agent after 30 minutes", async () => {
    daemon.setAgents([presence()]);
    await showView();
    daemon.setAgents([presence({ ok: false, agent: { id: "m", name: "Mira" }, tool: "patch_html" })]);
    view.setAgents(daemon.state.agents);
    await flush();
    expect(row("feature/loan-reminders").querySelector(".ws-presence").textContent).toMatch(/^Mira's last call failed/);
    daemon.setAgents([]);
    view.setAgents([]);
    await flush();
    expect($$(".ws-agent-stack").length).toBe(0);
    expect($$(".ws-presence").length).toBe(0);
  });

  it("a hidden view reads nothing on a reconnect", async () => {
    await view.resync();
    expect(daemon.calls).toEqual([]);
  });

  it("agent names are text, never markup", async () => {
    daemon.setAgents([presence({ agent: { id: "x", name: "<img src=x onerror=alert(1)>" } })]);
    await showView();
    expect($("#ws-agent-list img")).toBeNull();
    expect($("#ws-content img")).toBeNull();
    expect($("#ws-agent-list").textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("use case see-all-agents", () => {
  it("lists every agent below Folders, active first, with client, state and place, and counts them", async () => {
    daemon.state.folders = [folder("/home/me/Sites/portfolio/web")];
    daemon.setAgents([
      presence({ agent: undefined, last_at: clock - 4 * 60_000, repo: null, branch: null, project: "/home/me/Sites/portfolio/web" }),
      presence({ agent: { id: "b-coda", name: "Coda", client: "Codex" }, kind: "read", last_at: clock - 40_000, branch: "design/login" }),
      presence(),
    ]);
    await showView();
    expect($("#ws-agents-count").textContent).toBe("2 active, 1 idle");
    const rows = $$("#ws-agent-list .ws-agent-row").map((r) => [r.querySelector(".ws-agent-name").textContent, r.querySelector(".ws-agent-status").textContent]);
    expect(rows).toEqual([
      ["DexClaude Code", "Writing · library-app › feature/loan-reminders"],
      ["CodaCodex", "Reading · library-app › design/login"],
      ["Agentno name sent", "Idle for 4 min · portfolio"],
    ]);
  });

  it("selecting an agent selects its repository and focuses its branch", async () => {
    daemon.setAgents([presence({ agent: { id: "b-coda", name: "Coda" }, kind: "read", branch: "design/login" })]);
    await showView();
    $("#ws-agent-list .ws-agent-row").click();
    await flush();
    expect($("#ws-main-title").textContent).toBe("library-app");
    expect(document.activeElement).toBe(row("design/login").querySelector(".ws-name"));
  });

  it("selecting an agent in a folder selects the folder", async () => {
    daemon.state.folders = [folder("/home/me/Sites/portfolio/web")];
    daemon.setAgents([presence({ repo: null, branch: null, project: "/home/me/Sites/portfolio/web" })]);
    await showView();
    $("#ws-agent-list .ws-agent-row").click();
    await flush();
    expect($("#ws-main-title").textContent).toBe("portfolio");
  });

  it("an agent in a place the view does not list is shown, but its row leads nowhere", async () => {
    daemon.setAgents([presence({ repo: "elsewhere", branch: "main", project: null })]);
    await showView();
    expect($("#ws-agent-list .ws-agent-row").disabled).toBe(true);
  });

  it("with no agent the section says how agents show up", async () => {
    await showView();
    expect($("#ws-agents-count").textContent).toBe("");
    expect($("#ws-agents-empty").hidden).toBe(false);
    expect($("#ws-agents-empty").textContent).toContain("No agent in the last 30 minutes");
  });

  it("keeps the focus on the focused agent row while it updates", async () => {
    daemon.setAgents([presence()]);
    await showView();
    $("#ws-agent-list .ws-agent-row").focus();
    view.setAgents([presence({ tool: "set_tokens", last_at: clock - 100 }), presence({ agent: { id: "b2", name: "Coda" }, kind: "read", last_at: clock - 10_000 })]);
    expect($$("#ws-agent-list .ws-agent-row").length).toBe(2);
    expect(document.activeElement.dataset.agent).toBe("id:b-dex");
  });
});

describe("use case review-branch-changes", () => {
  const review = async () => {
    daemon.setDiffs(loanDiffs());
    await showView();
    await choose("feature/loan-reminders", "Review code");
  };

  it("Review code swaps the content column for the changed files and the diff", async () => {
    daemon.setDiffs(loanDiffs());
    await showView();
    openMenu("feature/loan-reminders");
    expect(menuItem("Review code").textContent).toContain("12 files");
    menuItem("Review code").click();
    expect($("#ws-col-changes").hidden).toBe(false);
    expect($("#ws-col-diff").hidden).toBe(false);
    expect($("#ws-main").hidden).toBe(true);
    expect($("#ws-changes-branch").textContent).toBe("library-app \u203a feature/loan-reminders");
    expect($("#ws-file-list").getAttribute("aria-busy")).toBe("true");
    await flush();
    expect($("#ws-file-list").getAttribute("aria-busy")).toBe("false");
    expect(callsOf("get_branch_diff")[0]).toEqual({ repo: "library-app", branch: "feature/loan-reminders", pushed: true });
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
    expect(callsOf("get_branch_diff")[1]).toEqual({ repo: "library-app", branch: "feature/loan-reminders", path: "design/screens/loan-reminder.html", pushed: true });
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
    await choose("feature/loan-reminders", "Review code");
    await flush();
    expect($("#ws-file-list img")).toBeNull();
    expect($("#ws-diff-path").textContent).toContain("<img src=x onerror=alert(1)>.html");
  });

  it("picking another file loads its diff; the same path in both sections is two rows with their own diff", async () => {
    await review();
    $('#ws-file-list [data-key="ahead:design/flows.json"]').click();
    await flush();
    expect(callsOf("get_branch_diff").at(-1)).toEqual({ repo: "library-app", branch: "feature/loan-reminders", path: "design/flows.json", pushed: true });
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
    await choose("feature/loan-reminders", "Review code");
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
    await choose("feature/loan-reminders", "Review code");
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
    await choose("feature/loan-reminders", "Review code");
    await flush();
    expect($("#ws-file-list .ws-counts").textContent).toBe("folder");
    expect(callsOf("get_branch_diff").every((c) => !c.path)).toBe(true);
    expect($("#ws-diff-body").textContent).toContain("lib/ is a folder with its own git repository");
  });

  it("while it reads, the list and the diff say so; a list cut at 1000 files says that too", async () => {
    daemon.setDiffs(loanDiffs());
    const release = daemon.hold();
    await showView();
    await choose("feature/loan-reminders", "Review code");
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
    await choose("feature/loan-reminders", "Review code");
    await flush();
    expect($("#ws-file-list").textContent).toContain("Showing the first 1,000 changed files.");
    expect($("#ws-files-uncommitted").textContent).toContain("1,000 files");
  });

  it("a branch folder that is gone leads to the error state with Try again and Back; Try again reads again", async () => {
    daemon.setDiffs(loanDiffs());
    daemon.fail.diff = { code: "not_found", reason: "worktree_not_found", message: "gone" };
    await showView();
    await choose("feature/loan-reminders", "Review code");
    await flush();
    expect($("#ws-file-list .ws-notice--error").getAttribute("role")).toBe("alert");
    expect($("#ws-file-list").textContent).toContain("The changes of feature/loan-reminders can't be read");
    expect($("#ws-col-diff").textContent).toContain("No diff to show.");
    delete daemon.fail.diff;
    $("#ws-changes-retry").click();
    await flush();
    expect($$("#ws-file-list .ws-file-row").length).toBeGreaterThan(0);
    $("#ws-changes-back").click();
    expect($("#ws-main").hidden).toBe(false);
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

  it("Back and Escape return to the list; a second Escape closes the view", async () => {
    await review();
    $("#ws-changes-back").click();
    expect($("#ws-main").hidden).toBe(false);
    expect($("#ws-col-changes").hidden).toBe(true);
    expect(document.activeElement).toBe(row("feature/loan-reminders").querySelector(".ws-row-more"));
    await choose("feature/loan-reminders", "Review code");
    $("#ws-file-list .ws-file-row").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect($("#ws-main").hidden).toBe(false);
    expect(view.isShown()).toBe(true);
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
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
    expect($("#ws-main").hidden).toBe(false);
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
    expect($("#ws-main").hidden).toBe(false);
  });

  it("a focused next button keeps focus after it loads the next diff", async () => {
    await review();
    $("#ws-next-file").focus();
    $("#ws-next-file").click();
    await flush();
    expect(document.activeElement.id).toBe("ws-next-file");
  });

  it("the footer opens the same Commit and Push dialogs as the row menu", async () => {
    await review();
    $("#ws-changes-commit").click();
    await flush();
    expect($("#ws-commit-dialog").open).toBe(true);
    expect($("#ws-commit-dialog").textContent).toContain("12 changed files");
    pressEscape($("#ws-commit-dialog"));
    expect(byText("#ws-changes-foot button", "Push 2 commits")).toBeTruthy();
    $("#ws-changes-push").click();
    await flush();
    expect($("#ws-push-dialog").open).toBe(true);
  });

  it("a branch with nothing to review says so in its menu", async () => {
    await showView();
    openMenu("design/login");
    expect(menuItem("Review code").disabled).toBe(true);
    expect(menuItem("Review code").textContent).toContain("Nothing to review");
    expect(menuItem("Commit…").textContent).toContain("Nothing to commit");
  });

  it("if only one side is empty Review changes is still there, and the list has one section", async () => {
    daemon.lib.branches[2].ahead = 0;
    daemon.lib.branches[2].changes = 3;
    daemon.setDiffs({ "library-app|feature/loan-reminders": { uncommitted: [entry("a.txt", { patch: "@@ -1 +1 @@\n-a\n+b\n" })], ahead: [] } });
    await showView();
    openMenu("feature/loan-reminders");
    expect(menuItem("Push…").disabled).toBe(true);
    menuItem("Review code").click();
    await flush();
    expect($$("#ws-file-list [role=group]").length).toBe(1);
  });

  it("with no origin to compare to the list has only Not committed", async () => {
    const d = loanDiffs();
    d["library-app|feature/loan-reminders"].ahead = null;
    daemon.setDiffs(d);
    await showView();
    await choose("feature/loan-reminders", "Review code");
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
    await choose("design/menu-page", "Review code");
    expect(callsOf("get_branch_diff")[0]).toEqual({ repo: EXT, branch: "design/menu-page", pushed: true });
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
    await choose("design/menu-page", "Commit 8 files");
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
    await flush();
    expect($("#ws-push-dialog").open).toBe(true);
    expect($("#ws-push-dialog").textContent).toContain("cafe-website");
  });

  it("with only files outside the project folders there is nothing to commit and no message to ask for", async () => {
    daemon.setDiffs({ [`${EXT}|design/menu-page`]: { uncommitted: [entry("src/menu.js"), entry("README.md")], ahead: [] } });
    await showView();
    await choose("design/menu-page", "Commit 8 files");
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
    await choose("design/menu-page", "Commit 8 files");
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
    await choose("feature/loan-reminders", "Commit 12 files");
    expect($("#ws-commit-dialog .ws-commit-files")).toBeNull();
    expect($("#ws-commit-dialog .float-dialog-sub").textContent).toBe("Commits every change in this branch's folder.");
    expect(callsOf("get_branch_diff")).toEqual([]);
  });
});

describe("use case push-external-repository", () => {
  it("a push artisign refuses before it connects says why, with the address, and pushes nothing", async () => {
    daemon.fail.origin = true;
    await showView();
    await choose("design/menu-page", "Push 1 commit");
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
    await choose("design/menu-page", "Push 1 commit");
    byText("#ws-push-dialog button", "Push 1 commit").click();
    await flush();
    expect($("#ws-push-dialog .ws-notice--success").textContent).toContain("Pushed 1 commit");
  });
});
