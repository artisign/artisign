// @vitest-environment jsdom
//
// CHR-1521 — the workspace, driven the way its use cases describe it (open-last-changed-branch, find-finished-branch,
// find-one-of-many-branches, browse-workspace, clone-repository, open-branch, create-branch, open-project-in-branch,
// commit-branch, push-branch): the markup of index.html, a fake daemon behind `POST /api/tools/<name>`, real clicks.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { installDialogStubs, pressEscape } from "./dialog-stub.test-helper.js";
import { createWorkspaceView } from "./workspace-view.js";
import { ROOT, branch, fakeDaemon, libraryApp, project } from "./workspace-fake.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const byText = (sel, text) => $$(sel).find((el) => el.textContent.includes(text));
const DAY = 24 * 60 * 60_000;

let daemon;
let view;
let opened;
let initialised;
let shownChanges;
let worktreeChanges;
let addFolderClicks;
let newProjectDirs;

function mount({ extra = {}, ...options } = {}) {
  document.body.innerHTML = bodyHtml;
  installDialogStubs();
  daemon = fakeDaemon(options);
  vi.stubGlobal("fetch", daemon.fetchStub);
  opened = [];
  initialised = [];
  shownChanges = [];
  worktreeChanges = 0;
  addFolderClicks = 0;
  newProjectDirs = [];
  view = createWorkspaceView({
    rootEl: $("#workspace-view"),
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
    onNewProject: (dir) => newProjectDirs.push(dir),
    onOpened: () => view.hide(),
    onShownChange: (shown) => shownChanges.push(shown),
    onWorktreeChanged: () => worktreeChanges++,
    ...extra,
  });
}

beforeEach(() => mount());
afterEach(() => {
  view.hide();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

const callsOf = (name) => daemon.calls.filter((c) => c.name === name).map((c) => c.input);
const show = async () => {
  view.show();
  await flush();
};
const row = (name) => $(`#ws-content .ws-row[data-branch="${name}"]`);
const rowNames = () => $$("#ws-content .ws-row").map((r) => r.dataset.branch);
const headings = () => $$("#ws-content .ws-section-title").map((h) => h.textContent);
const menuItem = (label) => byText("#ws-row-menu button", label);
const openMenu = (name) => row(name).querySelector(".ws-row-more").click();
const openRepo = async (id = "library-app") => {
  $(`#ws-repo-${id}`).click();
  await flush();
};
const type = async (text) => {
  $("#ws-search").value = text;
  $("#ws-search").dispatchEvent(new Event("input"));
  await flush();
};

describe("use case open-last-changed-branch", () => {
  it("leads with the branches changed last, newest first, under day headings, and focuses the first", async () => {
    await show();
    expect(callsOf("list_repos")).toEqual([{ recent: 200 }]);
    expect($("#ws-main-title").textContent).toBe("Recently changed");
    expect(rowNames()).toEqual(["feature/loan", "main", "design/login", "fix/search"]);
    expect(headings()).toEqual(["Today"]);
    expect(document.activeElement).toBe(row("feature/loan").querySelector(".ws-name"));
    expect($("#ws-nav-recent").getAttribute("aria-selected")).toBe("true");
    expect(shownChanges).toEqual([true]);
  });

  it("every row shows changed screens, commit and push state and the time", async () => {
    await show();
    const text = row("feature/loan").textContent;
    expect(text).toContain("loan, reminder");
    expect(text).toContain("2 more screens");
    expect(text).toContain("12 files not committed");
    expect(text).toContain("1 min ago");
    expect(row("fix/search").textContent).toContain("Not opened yet");
    expect(row("fix/search").textContent).toContain("Only on origin");
    expect(row("design/login").textContent).toContain("No artisign project in this branch");
    expect(row("main").textContent).toContain("1 commit to pull".replace("1 commit", "3 commits"));
  });

  it("never reads unknown changes as nothing changed or Pushed", async () => {
    daemon.lib.branches.push(branch("feature/broken", { worktree: `${ROOT}/library-app/broken`, changed: null, ahead: null, behind: null, age: 2 * 60_000 }));
    await show();
    const text = row("feature/broken").textContent;
    expect(text).toContain("Changed files unknown");
    expect(text).not.toContain("No screens changed");
    expect(text).not.toContain("Pushed");
  });

  it("one click opens the project of a branch with a worktree, without any workspace write", async () => {
    await show();
    row("feature/loan").querySelector(".ws-name").click();
    await flush();
    expect(opened).toEqual([`${ROOT}/library-app/feature%2Floan/design`]);
    expect(callsOf("open_branch")).toEqual([]);
    expect(view.isShown()).toBe(false);
  });

  it("one click on a branch only on origin creates its folder at once, without a question", async () => {
    daemon.lib.branches.find((b) => b.branch === "fix/search").projects = [project(`${ROOT}/library-app/fix%2Fsearch`)];
    await show();
    row("fix/search").click();
    await flush();
    expect(callsOf("open_branch")).toEqual([{ repo: "library-app", branch: "fix/search" }]);
    expect($("dialog[open]")).toBeNull();
    expect(opened).toEqual([`${ROOT}/library-app/fix%2Fsearch/design`]);
  });

  it("says that it is opening after a moment, with the real branch name", async () => {
    await show();
    let release;
    const answer = daemon.handlers.open_branch;
    daemon.handlers.open_branch = async (input) => {
      await new Promise((r) => (release = r));
      return answer(input);
    };
    row("fix/search").querySelector(".ws-name").click();
    expect(row("fix/search").textContent).not.toContain("Opening");
    await new Promise((r) => setTimeout(r, 350));
    expect(row("fix/search").querySelector("[role=status]").textContent).toContain("Opening, creating its folder");
    expect(document.body.textContent).not.toContain("%2F");
    release();
    await flush();
  });

  it("a branch without a project offers Create project in a folder of the branch", async () => {
    await show();
    row("design/login").querySelector(".ws-name").click();
    expect($(".ws-tray").textContent).toContain("No artisign project in this branch yet");
    const input = $("#ws-create-dir");
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("design");
    $(".ws-create button").click();
    await flush();
    expect(initialised).toEqual([[`${ROOT}/library-app/design%2Flogin/design`, ""]]);
  });

  it("a branch with several projects lists them below the row, first focused, and Esc closes the tray", async () => {
    const wt = `${ROOT}/library-app/feature%2Floan`;
    daemon.lib.branches[1].projects = [project(wt, "design"), project(wt, "site")];
    await show();
    row("feature/loan").querySelector(".ws-name").click();
    const items = $$(".ws-tray-project");
    expect(items.map((i) => i.textContent)).toEqual(["design", "site"]);
    expect(document.activeElement).toBe(items[0]);
    items[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect($(".ws-tray")).toBeNull();
    expect(view.isShown()).toBe(true);
    row("feature/loan").querySelector(".ws-projects-chip").click();
    $$(".ws-tray-project")[1].click();
    await flush();
    expect(opened).toEqual([`${wt}/site`]);
  });

  it("says why a branch could not be opened, and Try again tries again", async () => {
    await show();
    daemon.fail.open_branch = { status: 409, code: "conflict", reason: "folder_exists", message: "in the way" };
    row("fix/search").querySelector(".ws-name").click();
    await flush();
    const alert = $(".ws-tray [role=alert]");
    expect(alert.textContent).toContain("A folder that is not this branch is in the way");
    byText(".ws-tray button", "Try again").click();
    await flush();
    expect(callsOf("open_branch").length).toBe(2);
  });
});

describe("use case browse-workspace", () => {
  it("names a repository with its newest change and lists its branches with older ones collapsed", async () => {
    daemon.lib.branches.push(branch("feature/old", { age: 40 * DAY }), branch("feature/dirty-old", { age: 40 * DAY, worktree: `${ROOT}/library-app/d`, changes: 1 }));
    await show();
    expect($("#ws-repo-library-app").textContent).toContain("Changed 1 min ago");
    await openRepo();
    expect($("#ws-main-title").textContent).toBe("library-app");
    expect($("#ws-main-sub").textContent).toBe("6 branches, fetched 2 min ago");
    expect($("#ws-search").placeholder).toBe("Find one of 6 branches");
    expect(rowNames()).toEqual(["feature/loan", "design/login", "fix/search", "feature/dirty-old", "main"]);
    const toggle = $(".ws-older-toggle");
    expect(toggle.textContent).toContain("Older, 1 branch");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    expect(row("feature/old")).not.toBeNull();
    expect($(".ws-older-toggle").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe($(".ws-older-toggle"));
  });

  it("leaves out the prefix most branches share, keeping the full name accessible", async () => {
    daemon.state.repos[0].branches = ["main", "marlow/a", "marlow/b"].map((n) => branch(n));
    await show();
    const name = row("marlow/a").querySelector(".ws-name");
    expect(name.textContent).toBe("a");
    expect(name.getAttribute("aria-label")).toBe("marlow/a");
    expect(name.dataset.tooltip).toBe("marlow/a");
  });

  it("fetches on the refresh button and keeps the list with a notice when origin cannot be reached", async () => {
    await show();
    await openRepo();
    $("#ws-refresh").click();
    await flush();
    expect(callsOf("list_repos")).toContainEqual({ repo: "library-app", recent: 5000, fetch: true });
    daemon.state.fetchFails = true;
    $("#ws-refresh").click();
    await flush();
    expect($("#ws-notices").textContent).toContain("Couldn't fetch from origin");
    expect($("#ws-notices").textContent).toContain("fatal: unable to access origin");
    expect($$("#ws-content .ws-row").length).toBe(4);
    expect($("#ws-repo-library-app").textContent).toContain("Last fetch failed");
    daemon.state.fetchFails = false;
    byText("#ws-notices button", "Try again").click();
    await flush();
    expect($("#ws-notices").textContent).toBe("");
  });

  it("says which repository cannot be read, above the list", async () => {
    daemon.state.warnings = [{ kind: "repo_unreadable", repo: "library-app", message: "fatal: bad object\nmore" }];
    await show();
    expect($("#ws-notices").textContent).toContain("library-app can't be read, its branches are missing below");
    expect($("#ws-repo-library-app").textContent).toContain("Can't be read");
  });

  it("lists folders without git in Recently changed and in the sidebar, and shows a folder's projects", async () => {
    mount({ folders: [{ project: "/home/me/Sites/portfolio/web", age: 2 * DAY }, { project: "/home/me/Sites/portfolio/blog", age: 3 * DAY }] });
    await show();
    const folder = row("portfolio");
    expect(folder.textContent).toContain("Folder without git");
    expect(folder.textContent).toContain("Changed files unknown");
    folder.querySelector(".ws-name").click();
    await flush();
    expect($("#ws-main-title").textContent).toBe("portfolio");
    expect($("#ws-main-sub").textContent).toBe("Folder without git at ~/Sites/portfolio");
    expect(rowNames()).toEqual(["web", "blog"]);
    expect($("#ws-foot-note").textContent).toContain("Without git");
    $("#ws-folder-new").click();
    expect(newProjectDirs).toEqual(["/home/me/Sites/portfolio"]);
    row("web").querySelector(".ws-name").click();
    await flush();
    expect(opened).toEqual(["/home/me/Sites/portfolio/web"]);
  });

  it("shows the header actions Add folder, Clone and New project", async () => {
    await show();
    $("#ws-add-folder").click();
    expect(addFolderClicks).toBe(1);
    $("#ws-new-project").click();
    expect(newProjectDirs).toEqual([""]);
    $("#ws-clone").click();
    expect($("#ws-clone-dialog").hasAttribute("open")).toBe(true);
  });

  it("an empty workspace offers Add folder and Clone", async () => {
    mount({ repos: [] });
    await show();
    expect($("#ws-blank").textContent).toContain("Nothing to open yet");
    expect($("#ws-col-repos").hidden).toBe(true);
    expect(document.activeElement.textContent).toBe("Clone repository…");
    byText("#ws-blank button", "Add folder…").click();
    expect(addFolderClicks).toBe(1);
  });

  it("a workspace root that cannot be used says what is wrong and how to fix it", async () => {
    daemon.fail.list_repos = { status: 500, code: "io_error", reason: "workspace_root_invalid", message: "workspaceRoot must be absolute" };
    await show();
    expect($("#ws-blank").textContent).toContain("The workspace folder can't be used");
    expect($("#ws-blank").textContent).toContain("workspaceRoot must be absolute");
    expect($("#ws-blank").textContent).toContain("ARTISIGN_WORKSPACE");
    expect(document.activeElement.textContent).toBe("Add folder…"); // the keyboard lands on the one action
  });

  it("a failed read is a notice with Try again, not an empty workspace", async () => {
    daemon.fail.list_repos = { status: 500, code: "io_error", message: "boom" };
    await show();
    expect($("#ws-notices").textContent).toContain("Could not read the workspace");
    byText("#ws-notices button", "Try again").click();
    await flush();
    expect(rowNames().length).toBe(4);
  });

  it("says so when nothing changed in the last 14 days and keeps what changed last", async () => {
    daemon.lib.branches.forEach((b) => (b.age = 30 * DAY));
    await show();
    expect($("#ws-content").textContent).toContain("Nothing changed in the last 14 days");
    expect(headings()).toEqual(["Before that"]);
    expect(rowNames().length).toBe(4);
  });

  it("moves between rows with the arrow keys", async () => {
    await show();
    const first = row("feature/loan").querySelector(".ws-name");
    first.focus();
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(row("main").querySelector(".ws-name"));
  });
});

describe("external checkouts", () => {
  const EXT = "/home/me/code/cafe-website";
  const cafe = () => ({
    repo: EXT,
    kind: "external",
    name: "cafe-website",
    url: "git@github.com:acme/cafe-website.git",
    default_branch: "main",
    fetchedAge: 60_000,
    branches: [branch("design/menu-page", { worktree: EXT, changes: 8, projects: [project(EXT)] }), branch("main"), branch("fix/opening-hours", { ahead: 2, behind: 1 })],
  });

  it("is your checkout, with its path, checked out and not checked out, and no New branch", async () => {
    mount({ repos: [libraryApp(), cafe()] });
    await show();
    $(`#ws-repo-ext-_home_me_code_cafe-website`).click();
    await flush();
    expect($("#ws-checkout-chip").hidden).toBe(false);
    expect($("#ws-new-branch").hidden).toBe(true);
    expect($("#ws-main-sub").textContent).toContain("3 branches in ~/code/cafe-website");
    expect(headings()).toEqual(["Checked out", "Not checked out"]);
    expect($("#ws-foot-note").textContent).toContain("artisign works in the branch that is checked out here");
    row("fix/opening-hours").querySelector(".ws-name").click();
    expect($(".ws-tray").textContent).toContain("git switch fix/opening-hours");
    expect(callsOf("open_branch")).toEqual([]);
  });

  it("an origin artisign refuses says so", async () => {
    mount({ repos: [cafe()] });
    await show();
    $(`#ws-repo-ext-_home_me_code_cafe-website`).click();
    await flush();
    daemon.state.originRefused = true;
    $("#ws-refresh").click();
    await flush();
    expect($("#ws-notices").textContent).toContain("artisign can't fetch from this origin");
    expect($("#ws-notices").textContent).toContain("/mnt/backup/cafe-website.git");
  });
});

describe("use case find-one-of-many-branches", () => {
  it("searches every branch of every repository with one call, marks the match and clears with Esc", async () => {
    daemon.lib.branches.push(branch("lib-184-library-card-lost", { age: 90 * DAY }));
    await show();
    await type("card");
    expect(callsOf("list_repos").filter((c) => c.recent === 5000)).toEqual([{ recent: 5000 }]);
    await type("car");
    expect(callsOf("list_repos").filter((c) => c.recent === 5000).length).toBe(1);
    expect(rowNames()).toEqual(["lib-184-library-card-lost"]);
    expect($("#ws-status").textContent).toBe("1 branch in all repositories, newest first");
    expect(row("lib-184-library-card-lost").querySelector("mark").textContent).toBe("car");
    $("#ws-search").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect($("#ws-search").value).toBe("");
    expect(view.isShown()).toBe(true);
    expect(rowNames().length).toBeGreaterThan(1);
  });

  it("searches inside a repository, older branches included", async () => {
    daemon.lib.branches.push(branch("lib-117-digital-card", { age: 90 * DAY }));
    await show();
    await openRepo();
    await type("card");
    expect(rowNames()).toEqual(["lib-117-digital-card"]);
    expect($("#ws-status").textContent).toBe("1 of 5 branches, newest first");
  });

  it("no hit explains what to do and Clear search keeps the focus in the field", async () => {
    await show();
    await type("wishlist");
    expect($("#ws-content").textContent).toContain("No branch or folder matches “wishlist”");
    byText("#ws-content button", "Clear search").click();
    expect(document.activeElement).toBe($("#ws-search"));
    expect(rowNames().length).toBe(4);
  });
});

describe("the row menu", () => {
  it("holds open, review, commit, push, new branch and all branches, with reasons for what is not possible", async () => {
    await show();
    openMenu("fix/search");
    expect(menuItem("Review code").disabled).toBe(true);
    expect(menuItem("Review code").textContent).toContain("Not opened yet");
    expect(menuItem("Commit…").disabled).toBe(true);
    expect(menuItem("New branch from here…").disabled).toBe(false);
    expect(menuItem("All branches of library-app")).toBeTruthy();
    openMenu("feature/loan");
    expect(menuItem("Commit 12 files…").disabled).toBe(false);
    expect(menuItem("Push 2 commits…").disabled).toBe(false);
  });

  it("never offers to push the default branch, and Push to origin again when it is gone", async () => {
    daemon.lib.branches[0].ahead = 1;
    daemon.lib.branches[2].gone = true;
    await show();
    openMenu("main");
    expect(menuItem("Push 1 commit…").disabled).toBe(true);
    openMenu("design/login");
    expect(menuItem("Push to origin again…").disabled).toBe(false);
  });

  it("returns the focus to the button on Esc", async () => {
    await show();
    const more = row("feature/loan").querySelector(".ws-row-more");
    more.focus();
    more.click();
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(more);
    expect(view.isShown()).toBe(true);
  });

  it("All branches goes to the repository", async () => {
    await show();
    openMenu("feature/loan");
    menuItem("All branches of library-app").click();
    await flush();
    expect($("#ws-main-title").textContent).toBe("library-app");
  });

  it("commits, refreshes the row and tells the top bar", async () => {
    await show();
    openMenu("feature/loan");
    menuItem("Commit 12 files…").click();
    await flush();
    const dialog = $("#ws-commit-dialog");
    expect(dialog.hasAttribute("open")).toBe(true);
    const message = dialog.querySelector("textarea");
    message.value = "Add loan screens";
    message.dispatchEvent(new Event("input"));
    byText("#ws-commit-dialog button", "Commit").click();
    await flush();
    expect(callsOf("commit_branch")).toEqual([{ repo: "library-app", branch: "feature/loan", message: "Add loan screens" }]);
    expect(worktreeChanges).toBe(1);
    expect(row("feature/loan").textContent).toContain("3 commits to push");
  });

  it("pushes the commits of a branch", async () => {
    await show();
    openMenu("feature/loan");
    menuItem("Push 2 commits…").click();
    await flush();
    byText("#ws-push-dialog button", "Push 2 commits").click();
    await flush();
    expect(callsOf("push_branch")).toEqual([{ repo: "library-app", branch: "feature/loan" }]);
  });

  it("New branch from here preselects the branch as the base and opens the new branch", async () => {
    await show();
    openMenu("feature/loan");
    menuItem("New branch from here…").click();
    await flush();
    const dialog = $("#ws-branch-dialog");
    expect(dialog.querySelector("select").value).toBe("feature/loan");
    const input = dialog.querySelector("input");
    input.value = "design/search-filters";
    input.dispatchEvent(new Event("input"));
    byText("#ws-branch-dialog button", "Create branch").click();
    await flush();
    expect(callsOf("open_branch")).toEqual([{ repo: "library-app", branch: "design/search-filters", create: true, base: "feature/loan" }]);
    expect($("#ws-main-title").textContent).toBe("library-app");
    expect($(".ws-tray").textContent).toContain("No artisign project in this branch yet");
  });

  it("selects a cloned repository", async () => {
    await show();
    $("#ws-clone").click();
    const input = $("#ws-clone-dialog input");
    input.value = "https://example.com/acme/cafe-finder.git";
    input.dispatchEvent(new Event("input"));
    byText("#ws-clone-dialog button", "Clone").click();
    await flush();
    expect($("#ws-main-title").textContent).toBe("cafe-finder");
  });
});

describe("Esc", () => {
  const escape = () => $("#ws-repo-list .ws-repo-row").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

  it("leaves the workspace, but not while a dialog is open", async () => {
    await show();
    $("#ws-clone").click();
    pressEscape($("#ws-clone-dialog"));
    expect(view.isShown()).toBe(true);
    escape();
    expect(view.isShown()).toBe(false);
    expect(shownChanges).toEqual([true, false]);
  });

  it("stays when there is no project to go back to", async () => {
    mount({ extra: { canLeave: () => false } });
    await show();
    escape();
    expect(view.isShown()).toBe(true);
  });
});

describe("staying current (ADR-017 §6)", () => {
  const writes = () => daemon.calls.filter((c) => c.name === "list_repos").length;

  it("asks again 10 s after the answer, not while hidden", async () => {
    vi.useFakeTimers();
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    expect(writes()).toBe(1);
    await vi.advanceTimersByTimeAsync(10_100);
    expect(writes()).toBe(2);
    view.hide();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(writes()).toBe(2);
  });

  it("shows a change made while it is open without a manual refresh, keeping the focus on the row", async () => {
    vi.useFakeTimers();
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    row("feature/loan").querySelector(".ws-name").focus();
    daemon.lib.branches[1].changed = { screens: ["sign-in"], screen_count: 1 };
    await vi.advanceTimersByTimeAsync(10_100);
    expect(row("feature/loan").textContent).toContain("sign-in");
    expect(document.activeElement).toBe(row("feature/loan").querySelector(".ws-name"));
  });

  it("asks at once when an agent wrote", async () => {
    await show();
    daemon.state.agents = [{ agent: { id: "a", name: "Dex" }, last_at: Date.now(), tool: "write_html", kind: "write", ok: true, project: null, repo: "library-app", branch: "feature/loan" }];
    view.setAgents(daemon.state.agents);
    await flush();
    expect(writes()).toBe(2);
    expect(row("feature/loan").textContent).toContain("Dex is writing");
  });

  it("fills in pending names without moving rows", async () => {
    vi.useFakeTimers();
    Object.assign(daemon.lib.branches[3], { changed: null, changed_pending: true });
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    expect(row("fix/search").textContent).toContain("Reading changed screens…");
    const order = rowNames();
    Object.assign(daemon.lib.branches[3], { changed: { screens: ["search-results"], screen_count: 1 }, changed_pending: false });
    await vi.advanceTimersByTimeAsync(200);
    expect(row("fix/search").textContent).toContain("search-results");
    expect(rowNames()).toEqual(order);
  });
});
