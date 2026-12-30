// @vitest-environment jsdom
//
// CHR-1521 — the workspace, driven the way its use cases describe it (open-last-changed-branch, find-finished-branch,
// find-one-of-many-branches, browse-workspace, clone-repository, open-branch, create-branch, open-project-in-branch,
// commit-branch, push-branch): the markup of index.html, a fake daemon behind `POST /api/tools/<name>`, real clicks.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { installDialogStubs, pressEscape } from "./dialog-stub.test-helper.js";
import { createWorkspaceView } from "./workspace-view.js";
import { sharedPrefix } from "./workspace-list.js";
import { ROOT, branch, fakeDaemon, libraryApp, project } from "./workspace-fake.test-helper.js";

vi.mock("./workspace-list.js", async (original) => {
  const module = /** @type {typeof import("./workspace-list.js")} */ (await original());
  return { ...module, sharedPrefix: vi.fn(module.sharedPrefix) };
});

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
// The whole file runs on fake timers: no timer of a view can fire because the machine was slow.
const flush = async () => {
  for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(1);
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

function mount({ extra = {}, ...options } = {}) {
  // A view left shown keeps asking: it would call into the daemon of this test, or of a later one.
  view?.hide();
  document.body.innerHTML = bodyHtml;
  installDialogStubs();
  daemon = fakeDaemon(options);
  vi.stubGlobal("fetch", daemon.fetchStub);
  opened = [];
  initialised = [];
  shownChanges = [];
  worktreeChanges = 0;
  addFolderClicks = 0;
  view = createWorkspaceView({
    rootEl: $("#workspace-view"),
    home: () => "/home/me",
    openProject: async (dir) => {
      opened.push(dir);
      return { ok: true };
    },
    initProject: async (dir, name, options) => {
      initialised.push(options?.git === false ? [dir, name, options] : [dir, name]);
      return { ok: true };
    },
    onAddFolder: () => addFolderClicks++,
    onOpened: () => view.hide(),
    onShownChange: (shown) => shownChanges.push(shown),
    onWorktreeChanged: () => worktreeChanges++,
    ...extra,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 5, 15, 12) });
  mount();
});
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
    await vi.advanceTimersByTimeAsync(350);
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
    expect(alert.textContent).toContain("The folder for this branch is already taken");
    expect(alert.querySelector(".ws-daemon-message").textContent).toBe("in the way");
    expect(alert.textContent).toContain("Move or rename that folder, then try again.");
    byText(".ws-tray button", "Try again").click();
    await flush();
    expect(callsOf("open_branch").length).toBe(2);
  });
});

describe("use case browse-workspace", () => {
  it("names a repository with its newest change and lists its branches with older ones collapsed", async () => {
    daemon.lib.branches.push(branch("feature/old", { age: 40 * DAY }), branch("feature/dirty-old", { age: 40 * DAY, worktree: `${ROOT}/library-app/d`, changes: 1 }));
    await show();
    expect($("#ws-repo-library-app .ws-time-long").textContent).toBe("1 min ago");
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
    daemon.state.repos.push({ repo: "cafe-website", kind: "workspace", url: "u", default_branch: "main", branches: [], broken: "fatal: bad object\nmore" });
    await show();
    expect($("#ws-notices").textContent).toContain("cafe-website can't be read, its branches are missing below");
    expect($("#ws-notices").textContent).toContain("fatal: bad object");
    expect($("#ws-repo-cafe-website").textContent).toContain("Can't be read");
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
    row("web").querySelector(".ws-name").click();
    await flush();
    expect(opened).toEqual(["/home/me/Sites/portfolio/web"]);
  });

  it("puts Add folder and Clone at their headings and New project and New branch in the header", async () => {
    await show();
    $("#ws-add-folder").click();
    expect(addFolderClicks).toBe(1);
    expect($("#ws-add-folder").closest(".ws-group-head").textContent).toContain("Folders");
    expect($("#ws-clone").closest(".ws-group-head").textContent).toContain("Repositories");
    expect($$("#ws-repo-list [role=listbox] button:not([role=option])")).toEqual([]);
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

  it("is your checkout, with its path, checked out and not checked out", async () => {
    mount({ repos: [libraryApp(), cafe()] });
    await show();
    $(`#ws-repo-ext-_home_me_code_cafe-website`).click();
    await flush();
    expect($("#ws-checkout-chip").hidden).toBe(false);
    expect($("#ws-new-branch").hidden).toBe(false);
    expect($("#ws-main-sub").textContent).toContain("3 branches in ~/code/cafe-website");
    expect(headings()).toEqual(["Checked out", "Not checked out"]);
    expect($("#ws-foot-note").textContent).toContain("This checkout stays on design/menu-page, and your files here are not touched.");
    row("fix/opening-hours").querySelector(".ws-name").click();
    await flush();
    expect(callsOf("open_branch")).toEqual([{ repo: EXT, branch: "fix/opening-hours" }]);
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
    expect([...dialog.querySelectorAll("select")].map((el) => el.value)).toEqual(["library-app", "feature/loan"]);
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

// ---- review round 1 (PR #349) ------------------------------------------------

const keydown = (target, key) => {
  const evt = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  target.dispatchEvent(evt);
  return evt;
};
const wt = (b) => `${ROOT}/library-app/${b.replace(/\//g, "%2F")}`;
const submit = async (dialog, button, text) => {
  const field = dialog.querySelector("textarea, input");
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  byText(`#${dialog.id} button`, button).click();
  await flush();
};

describe("review: unknown is not empty", () => {
  it("1: a repository the answer leaves out is still named, also when it is the only one", async () => {
    mount({ repos: [{ ...libraryApp(), broken: "fatal: bad object" }] });
    await show();
    expect($("#ws-notices").textContent).toContain("library-app can't be read");
    expect($("#ws-repo-library-app").textContent).toContain("Can't be read");
    expect($("#workspace-view").textContent).not.toContain("Nothing to open yet");
  });

  it("1: a single unreadable branch does not claim the repository's branches are missing", async () => {
    daemon.state.warnings = [{ kind: "repo_unreadable", repo: "library-app", message: "fatal: broken ref" }];
    await show();
    expect($("#ws-notices").textContent).toContain("fatal: broken ref");
    expect($("#ws-notices").textContent).not.toContain("branches are missing");
    expect($("#ws-repo-library-app").textContent).not.toContain("Can't be read");
  });

  it("2: a branch whose folder could not be read does not offer to create a project in it", async () => {
    daemon.lib.branches.push(branch("feature/broken", { worktree: wt("feature/broken"), changed: null, ahead: null, behind: null }));
    await show();
    row("feature/broken").querySelector(".ws-name").click();
    expect($(".ws-tray").textContent).toContain("This branch can't be read");
    expect($("#ws-create-dir")).toBeNull();
  });

  it("3: after a commit in Review code the counts are fresh, also with a repository visited before", async () => {
    await show();
    await openRepo();
    $("#ws-nav-recent").click();
    await flush();
    openMenu("feature/loan");
    menuItem("Review code").click();
    await flush();
    $("#ws-changes-foot button").click();
    await flush();
    await submit($("#ws-commit-dialog"), "Commit", "Add loan screens");
    pressEscape($("#ws-commit-dialog"));
    expect($("#ws-changes-foot").textContent).toContain("Push 3 commits");
    expect(byText("#ws-changes-foot button", "Commit changes").disabled).toBe(true);
  });

  it("4: going back to Recently changed reads it again at once", async () => {
    await show();
    await openRepo();
    daemon.lib.branches[1].changed = { screens: ["sign-in"], screen_count: 1 };
    $("#ws-nav-recent").click();
    await flush();
    expect(row("feature/loan").textContent).toContain("sign-in");
  });

  it("5: a failed search says so, offers Try again and is repeated", async () => {
    await show();
    daemon.fail.list_repos = { status: 500, code: "io_error", message: "boom" };
    await type("loan");
    expect($("#ws-content").textContent).toContain("Could not search");
    expect($("#ws-content").textContent).toContain("boom");
    byText("#ws-content button", "Try again").click();
    await flush();
    expect(rowNames()).toEqual(["feature/loan"]);
  });

  it("6: New branch says why it cannot start", async () => {
    await show();
    daemon.fail.list_repos = { status: 500, code: "io_error", message: "boom" };
    openMenu("feature/loan");
    menuItem("New branch from here…").click();
    await flush();
    expect($("#ws-problem-dialog").open).toBe(true);
    expect($("#ws-problem-dialog").textContent).toContain("boom");
  });

  it("6: Commit says why it cannot start, also from Review code and with the workspace hidden", async () => {
    await show();
    view.hide();
    daemon.fail.list_repos = { status: 500, code: "io_error", message: "boom" };
    await view.openCommit("library-app", "feature/loan");
    expect($("#ws-problem-dialog").textContent).toContain("boom");
    pressEscape($("#ws-problem-dialog"));
    await view.openPush("library-app", "no-such-branch");
    expect($("#ws-problem-dialog").open).toBe(true);
    expect($("#ws-problem-dialog").textContent).toContain("no longer open");
  });
});

describe("review: opening and creating", () => {
  it("7: of two clicks the later one wins", async () => {
    const release = {};
    mount({ extra: { openProject: (dir) => new Promise((done) => (release[dir] = () => (opened.push(dir), done({ ok: true })))), onOpened: () => shownChanges.push("opened") } });
    await show();
    row("feature/loan").querySelector(".ws-name").click();
    row("main").querySelector(".ws-name").click();
    await flush();
    release[`${wt("main")}/design`]?.();
    release[`${wt("feature/loan")}/design`]?.();
    await flush();
    release[`${wt("main")}/design`]?.();
    await flush();
    expect(opened.at(-1)).toBe(`${wt("main")}/design`);
    expect(shownChanges.filter((s) => s === "opened")).toEqual(["opened"]);
  });

  it("8: a new branch does not pull the tab away after another one was opened", async () => {
    await show();
    openMenu("feature/loan");
    menuItem("New branch from here…").click();
    await flush();
    const answer = daemon.handlers.open_branch;
    daemon.handlers.open_branch = async (input) => {
      daemon.lib.branches.push(branch(input.branch, { projects: [project(wt(input.branch))] }));
      return answer({ ...input, create: false });
    };
    let release;
    const list = daemon.handlers.list_repos;
    const dialog = $("#ws-branch-dialog");
    dialog.querySelector("input").value = "design/new";
    dialog.querySelector("input").dispatchEvent(new Event("input"));
    daemon.handlers.list_repos = async (input) => {
      await new Promise((r) => (release = r));
      return list(input);
    };
    byText("#ws-branch-dialog button", "Create branch").click();
    await flush();
    daemon.handlers.list_repos = list;
    $("#ws-nav-recent").click();
    release();
    await flush();
    expect(opened).toEqual([]);
  });

  it("9: a new branch without a time is shown, its Older group opened", async () => {
    await show();
    await openRepo();
    const answer = daemon.handlers.open_branch;
    daemon.handlers.open_branch = async (input) => {
      const res = answer(input);
      daemon.lib.branches.at(-1).age = null;
      return res;
    };
    $("#ws-new-branch").click();
    await flush();
    const list = daemon.handlers.list_repos;
    daemon.handlers.list_repos = async (input) => {
      await new Promise((r) => setTimeout(r, 400)); // slower than the skeleton delay: a render happens before the answer
      return list(input);
    };
    await submit($("#ws-branch-dialog"), "Create branch", "design/empty");
    await vi.advanceTimersByTimeAsync(1500);
    expect(row("design/empty")).toBeTruthy();
    expect($(".ws-tray").textContent).toContain("No artisign project in this branch yet");
    expect(document.activeElement).toBe($("#ws-create-dir"));
  });

  it("10: with an unusable workspace folder, an added folder's project opens directly", async () => {
    daemon.fail.list_repos = { status: 500, code: "io_error", reason: "workspace_root_invalid", message: "workspaceRoot is a file" };
    await show();
    await view.showFolder("/home/me/notes/design");
    await flush();
    expect(opened).toEqual(["/home/me/notes/design"]);
    expect(view.isShown()).toBe(false);
  });
});

describe("review: keyboard, focus, menu", () => {
  it("12: Enter on a sidebar row keeps the focus on it", async () => {
    await show();
    const repo = $("#ws-repo-library-app");
    repo.focus();
    repo.click();
    await flush();
    expect(document.activeElement).toBe($("#ws-repo-library-app"));
  });

  it("12: a row leaving a group keeps the focus on a later row and in the folder field", async () => {
    daemon.lib.branches[0].age = 3 * DAY;
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    row("design/login").querySelector(".ws-name").click();
    const field = $("#ws-create-dir");
    expect(document.activeElement).toBe(field);
    daemon.lib.branches[1].age = 30 * DAY;
    await vi.advanceTimersByTimeAsync(10_100);
    expect(document.activeElement).toBe($("#ws-create-dir"));
  });

  it("13: the … button closes its own menu", async () => {
    await show();
    const more = row("feature/loan").querySelector(".ws-row-more");
    const press = () => {
      more.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      more.click();
    };
    press();
    expect(view.isMenuOpen()).toBe(true);
    press();
    expect(view.isMenuOpen()).toBe(false);
    press();
    expect(view.isMenuOpen()).toBe(true);
  });

  it("14: rows are not rebuilt under an open menu; they are when it closes", async () => {
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    openMenu("feature/loan");
    const before = row("feature/loan");
    daemon.lib.branches[1].changed = { screens: ["sign-in"], screen_count: 1 };
    await vi.advanceTimersByTimeAsync(10_100);
    expect(row("feature/loan")).toBe(before);
    keydown(document.activeElement, "Escape");
    expect(row("feature/loan").textContent).toContain("sign-in");
    expect(document.activeElement).toBe(row("feature/loan").querySelector(".ws-row-more"));
  });

  it("15: in Review code the first Esc leaves it, also with a search and a tray behind it", async () => {
    await show();
    await type("loan");
    openMenu("feature/loan");
    menuItem("Review code").click();
    await flush();
    keydown(document.body, "Escape");
    expect($("#ws-col-changes").hidden).toBe(true);
    expect($("#ws-search").value).toBe("loan");
  });

  it("15: Esc works with the focus in the top bar", async () => {
    await show();
    $("#project-button").focus();
    keydown($("#project-button"), "Escape");
    expect(view.isShown()).toBe(false);
  });
});

describe("review: the tray of several projects", () => {
  const item = (dir, name, status, age, kind = "screen") => ({ project: dir, kind, name, status, changed_at: age === null ? null : new Date(Date.now() - age).toISOString() });
  const setup = (items) => {
    daemon.lib.branches[1].projects = [project(wt("feature/loan"), "design"), project(wt("feature/loan"), "site"), project(wt("feature/loan"), "kiosk")];
    daemon.lib.branches[1].items = items;
  };
  const open = async () => {
    await show();
    row("feature/loan").querySelector(".ws-projects-chip").click();
    await flush();
    return $$(".ws-tray-project").map((b) => b.textContent);
  };

  it("17: says what changed in each project and which changed last, with one call", async () => {
    setup([item("design", "loan", "modified", 60 * 60_000), item("site", "home", "added", 60_000), item("site", "about", "deleted", 2 * 60_000), item("site", "faq", "modified", 3 * 60_000), item("site", "card", "added", 60_000, "component")]);
    const texts = await open();
    expect(callsOf("get_branch_diff")).toEqual([{ repo: "library-app", branch: "feature/loan", compare: "default" }]);
    expect(texts[0]).toBe("designloan edited");
    expect(texts[1]).toBe("sitehome, about, 1 more screen, 1 componentChanged last");
    expect(texts[2]).toBe("kioskNothing changed");
  });

  it("17: with an unknown time the change is named, but no project as changed last", async () => {
    setup([item("design", "loan", "modified", 60_000), item("site", "home", "added", null)]);
    expect(await open()).toEqual(["designloan edited", "sitehome new", "kioskNothing changed"]);
  });

  it("17: a failed call says the changes are unknown, and the projects still open", async () => {
    setup([item("design", "loan", "modified", 60_000)]);
    daemon.fail.get_branch_diff = { status: 500, code: "io_error", message: "boom" };
    expect(await open()).toEqual(["designChanged files unknown", "siteChanged files unknown", "kioskChanged files unknown"]);
    $$(".ws-tray-project")[1].click();
    await flush();
    expect(opened).toEqual([`${wt("feature/loan")}/site`]);
  });

  it.each([
    ["other files", { other_files: 2 }, ["designloan editedChanged last", "siteChanged files unknown", "kioskChanged files unknown"]],
    ["a cut answer", { truncated: true }, ["designChanged files unknown", "siteChanged files unknown", "kioskChanged files unknown"]],
    ["no base", { base: null }, ["designChanged files unknown", "siteChanged files unknown", "kioskChanged files unknown"]],
  ])("17: never says Nothing changed with %s", async (_, over, expected) => {
    setup([item("design", "loan", "modified", 60_000)]);
    Object.assign(daemon.lib.branches[1], { diff: over });
    expect(await open()).toEqual(expected);
  });

  it("17: says that it is reading, keeps the focus when the answer arrives, and drops it for a closed tray", async () => {
    setup([item("design", "loan", "modified", 60_000)]);
    let release;
    const answer = daemon.handlers.get_branch_diff;
    daemon.handlers.get_branch_diff = async (input) => {
      await new Promise((r) => (release = r));
      return answer(input);
    };
    await open();
    expect($(".ws-tray").textContent).toContain("Reading changed screens…");
    $$(".ws-tray-project")[1].focus();
    release();
    await flush();
    expect($(".ws-tray").textContent).toContain("loan edited");
    expect(document.activeElement).toBe($$(".ws-tray-project")[1]);
    row("feature/loan").querySelector(".ws-projects-chip").click();
    expect($(".ws-tray")).toBeNull();
  });
});

describe("review: pending names, texts, states", () => {
  it("18: expanding Older or searching asks for pending names at once", async () => {
    daemon.lib.branches.push(branch("old/one", { age: 40 * DAY, changed: null, changed_pending: true }));
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    $("#ws-repo-library-app").click();
    await vi.advanceTimersByTimeAsync(10);
    const before = callsOf("list_repos").length;
    $(".ws-older-toggle").click();
    await vi.advanceTimersByTimeAsync(10);
    expect(callsOf("list_repos").length).toBeGreaterThan(before);
  });

  it("19: the empty state has a copy button for the prompt, the invalid root its icon", async () => {
    mount({ repos: [] });
    await show();
    expect($("#ws-blank .code-field-copy")).toBeTruthy();
    mount();
    daemon.fail.list_repos = { status: 500, code: "io_error", reason: "workspace_root_invalid", message: "bad" };
    await show();
    expect($("#ws-blank .ws-blank-icon").textContent).toBe("folder_off");
  });

  it("20: says why branches older than 14 days stay listed", async () => {
    daemon.lib.branches.forEach((b) => (b.age = 30 * DAY));
    await show();
    expect($("#ws-content").textContent).toContain("These branches and folders changed last. Work from another computer shows up after you fetch its repository.");
  });
});

// The daemon's errors have to stay visible at every way into a write, and the dialogs explain them.
describe("review: the dialogs of a branch", () => {
  const act = async (name, item) => {
    await show();
    openMenu(name);
    menuItem(item).click();
    await flush();
  };

  it("22: clone shows repo_exists on the name field and a failed clone as a notice", async () => {
    mount({ repos: [] });
    await show();
    byText("#ws-blank button", "Clone repository…").click();
    const dialog = $("#ws-clone-dialog");
    const [url, name] = dialog.querySelectorAll("input");
    daemon.fail.clone_repo = { status: 409, code: "conflict", reason: "repo_exists", message: "x" };
    url.value = "https://github.com/acme/library-app";
    url.dispatchEvent(new Event("input", { bubbles: true }));
    byText("#ws-clone-dialog button", "Clone").click();
    await flush();
    expect(name.getAttribute("aria-invalid")).toBe("true");
    daemon.fail.clone_repo = { status: 500, code: "git_error", reason: "git_failed", message: "fatal: repository not found\ndetails" };
    byText("#ws-clone-dialog button", "Clone").click();
    await flush();
    expect(dialog.querySelector(".ws-notice--error").textContent).toContain("Could not clone the repository.");
    expect(dialog.querySelector(".ws-notice-code, .ws-dialog-slot code").textContent).toBe("fatal: repository not found");
  });

  it("22: branch_exists is an error on the Branch name field", async () => {
    await act("feature/loan", "New branch from here…");
    daemon.fail.open_branch = { status: 409, code: "conflict", reason: "branch_exists", message: "x" };
    const dialog = $("#ws-branch-dialog");
    await submit(dialog, "Create branch", "main");
    expect(dialog.querySelector("input").getAttribute("aria-invalid")).toBe("true");
    expect(dialog.open).toBe(true);
  });

  it("22: nothing_to_commit and an unfinished merge are notices", async () => {
    await act("feature/loan", "Commit 12 files…");
    const dialog = $("#ws-commit-dialog");
    daemon.fail.commit_branch = { status: 409, code: "invalid_state", reason: "operation_in_progress", message: "x" };
    await submit(dialog, "Commit", "x");
    expect(dialog.querySelector(".ws-notice--error").textContent).toContain("merge or rebase is unfinished");
    daemon.handlers.commit_branch = async () => new Response(JSON.stringify({ repo: "library-app", branch: "feature/loan", skipped_reason: "nothing_to_commit", files: [], warnings: [] }), { status: 200 });
    byText("#ws-commit-dialog button", "Commit").click();
    await flush();
    expect(dialog.querySelector(".ws-notice").textContent.toLowerCase()).toContain("nothing to commit");
  });

  it("22: push warns about uncommitted changes, pushes and reports", async () => {
    await act("feature/loan", "Push 2 commits…");
    const dialog = $("#ws-push-dialog");
    expect(dialog.querySelector(".ws-notice--warning").textContent).toContain("uncommitted change");
    byText("#ws-push-dialog button", "Push 2 commits").click();
    await flush();
    expect(callsOf("push_branch")).toEqual([{ repo: "library-app", branch: "feature/loan" }]);
    expect(dialog.querySelector(".ws-notice--success").textContent).toContain("Pushed 2 commits");
    expect(dialog.querySelector(".ws-notice--warning").textContent).toContain("uncommitted change");
  });

  it("22: protected_branch offers a new branch, non_fast_forward names the git step", async () => {
    await act("feature/loan", "Push 2 commits…");
    daemon.fail.push_branch = { status: 409, code: "conflict", reason: "non_fast_forward", message: "x" };
    byText("#ws-push-dialog button", "Push 2 commits").click();
    await flush();
    expect($("#ws-push-dialog .ws-notice--error").textContent).toContain("pull or rebase");
    pressEscape($("#ws-push-dialog"));
    openMenu("feature/loan");
    menuItem("Push 2 commits…").click();
    await flush();
    daemon.fail.push_branch = { status: 409, code: "invalid_state", reason: "protected_branch", message: "x" };
    byText("#ws-push-dialog button", "Push 2 commits").click();
    await flush();
    expect($("#ws-push-dialog .ws-notice--error").textContent).toContain("never pushed from here");
    byText("#ws-push-dialog button", "New branch…").click();
    await flush();
    expect($("#ws-branch-dialog").open).toBe(true);
  });
});

describe("review: one click on a branch without a folder", () => {
  it("opens the project as soon as open_branch has answered, without waiting for the list", async () => {
    await show();
    const open = daemon.handlers.open_branch;
    const list = daemon.handlers.list_repos;
    daemon.handlers.open_branch = async (input) => {
      const res = await open(input);
      daemon.handlers.list_repos = () => new Promise(() => {});
      const body = await res.json();
      return new Response(JSON.stringify({ ...body, projects: [project(body.path)] }), { status: 200 });
    };
    const before = callsOf("list_repos").length;
    row("fix/search").querySelector(".ws-name").click();
    await flush();
    daemon.handlers.list_repos = list;
    expect(opened).toEqual([`${wt("fix/search")}/design`]);
    expect(view.isShown()).toBe(false);
    expect(callsOf("list_repos").length).toBe(before);
  });
});

describe("review: nothing is requested once hidden", () => {
  it("a repository read under way stops when the workspace closes", async () => {
    await show();
    await openRepo();
    const list = daemon.handlers.list_repos;
    let release;
    daemon.handlers.list_repos = async (input) => {
      await new Promise((r) => (release = r));
      return list(input);
    };
    void view.resync();
    await flush();
    view.hide();
    daemon.handlers.list_repos = list;
    const before = callsOf("list_repos").length;
    release();
    await flush();
    expect(callsOf("list_repos").length).toBe(before);
  });
});

// ---- review round 2 (PR #349) ------------------------------------------------

/** Holds `list_repos` answers back until released; `calls` counts what went out. */
const holdLists = () => {
  const list = daemon.handlers.list_repos;
  const held = [];
  daemon.handlers.list_repos = async (input) => {
    await new Promise((r) => held.push(r));
    return list(input);
  };
  return {
    held,
    release: () => held.splice(0).forEach((r) => r()),
    restore: () => {
      daemon.handlers.list_repos = list;
      held.splice(0).forEach((r) => r());
    },
  };
};

describe("review 2: requests", () => {
  it("1: a restored focus does not scroll", async () => {
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    const spy = vi.spyOn(HTMLElement.prototype, "focus");
    const scroller = $(".ws-main-scroll");
    scroller.scrollTop = 120;
    daemon.lib.branches[1].changed = { screens: ["sign-in"], screen_count: 1 };
    await vi.advanceTimersByTimeAsync(10_100);
    expect(spy.mock.calls.length).toBeGreaterThan(0);
    for (const [options] of spy.mock.calls) expect(options).toEqual({ preventScroll: true });
    expect(scroller.scrollTop).toBe(120);
  });

  it("2: an open menu does not make pending names poll without a pause", async () => {
    daemon.lib.branches[1].changed = null;
    daemon.lib.branches[1].changed_pending = true;
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    openMenu("feature/loan");
    daemon.lib.branches[1].changed_pending = false;
    await vi.advanceTimersByTimeAsync(500);
    const before = callsOf("list_repos").length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(callsOf("list_repos").length).toBe(before);
  });

  it("3: pending names of a selected repository are asked for after a short pause", async () => {
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    daemon.lib.branches.push(branch("new/pending", { changed: null, changed_pending: true }));
    $("#ws-repo-library-app").click();
    await vi.advanceTimersByTimeAsync(10);
    const before = callsOf("list_repos").length;
    await vi.advanceTimersByTimeAsync(500);
    expect(callsOf("list_repos").length).toBeGreaterThan(before);
  });

  it("4: a queued read is not sent after closing", async () => {
    await show();
    const lists = holdLists();
    void view.resync();
    await flush();
    $("#ws-repo-library-app").click();
    await flush();
    view.hide();
    const before = callsOf("list_repos").length;
    lists.release();
    await flush();
    lists.release();
    await flush();
    expect(callsOf("list_repos").length).toBe(before);
  });

  it("4: nothing is sent from the queue while the tab is hidden", async () => {
    await show();
    const lists = holdLists();
    void view.resync();
    await flush();
    $("#ws-repo-library-app").click();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    const before = callsOf("list_repos").length;
    lists.release();
    await flush();
    lists.release();
    await flush();
    delete document.visibilityState;
    expect(callsOf("list_repos").length).toBe(before);
  });
});

describe("review 2: a refresh keeps what was typed", () => {
  it("7: the folder name, the selection and the focus survive a move to another group", async () => {
    daemon.lib.branches[2].age = 30 * 60 * 60_000;
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    row("design/login").querySelector(".ws-name").click();
    const field = $("#ws-create-dir");
    field.value = "my-folder";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.setSelectionRange(2, 5);
    field.dispatchEvent(new Event("select", { bubbles: true }));
    daemon.lib.branches[2].age = 1000;
    await vi.advanceTimersByTimeAsync(10_100);
    const moved = $("#ws-create-dir");
    expect(moved.value).toBe("my-folder");
    expect(document.activeElement).toBe(moved);
    expect([moved.selectionStart, moved.selectionEnd]).toEqual([2, 5]);
  });
});

describe("review 2: every answer belongs to its click", () => {
  const unreachable = () => Promise.reject(new TypeError("Failed to fetch"));

  it("5: a project that cannot be reached says so", async () => {
    mount({ extra: { openProject: unreachable } });
    await show();
    row("feature/loan").querySelector(".ws-name").click();
    await flush();
    expect($(".ws-tray").textContent).toContain("Could not reach artisign. Try again.");
  });

  it("5: Create project says so and can be pressed again", async () => {
    mount({ extra: { initProject: unreachable } });
    await show();
    row("design/login").querySelector(".ws-name").click();
    byText(".ws-create button", "Create project").click();
    await flush();
    expect($(".ws-tray-error").textContent).toBe("Could not reach artisign. Try again.");
    expect(byText(".ws-create button", "Create project").disabled).toBe(false);
  });

  it("6: a late failure of an earlier click leaves the later tray alone and is still shown", async () => {
    let release;
    daemon.handlers.open_branch = async () => {
      await new Promise((r) => (release = r));
      return new Response(JSON.stringify({ code: "conflict", reason: "folder_exists", message: "in the way" }), { status: 409 });
    };
    await show();
    row("fix/search").querySelector(".ws-name").click();
    await flush();
    row("design/login").querySelector(".ws-name").click();
    const field = $("#ws-create-dir");
    field.value = "typed";
    release();
    await flush();
    expect($("#ws-create-dir").value).toBe("typed");
    expect($("#ws-notices").textContent).toContain("fix/search: The folder for this branch is already taken");
    byText("#ws-notices button", "Dismiss").click();
    expect($("#ws-notices").textContent).not.toContain("already taken");
  });
});

describe("review 2: unknown is not empty", () => {
  it("9: no 'Nothing changed' while a repository cannot be read", async () => {
    mount({ repos: [{ ...libraryApp(), broken: "fatal: bad object" }] });
    await show();
    expect($("#ws-notices").textContent).toContain("can't be read");
    expect($("#ws-content").textContent).not.toContain("Nothing changed");
  });
});

describe("review 2: state changes", () => {
  it("leaving Review code asks for names that are still pending", async () => {
    daemon.lib.branches[1].changed = null;
    daemon.lib.branches[1].changed_pending = true;
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    openMenu("feature/loan");
    menuItem("Review code").click();
    await vi.advanceTimersByTimeAsync(2000);
    const before = callsOf("list_repos").length;
    $("#ws-changes-back").click();
    await vi.advanceTimersByTimeAsync(10);
    expect(callsOf("list_repos").length).toBeGreaterThan(before);
  });
});

// ---- before the last re-review (PR #349) -------------------------------------

const hold = (tool) => {
  const real = daemon.handlers[tool];
  const held = [];
  daemon.handlers[tool] = async (input) => {
    await new Promise((r) => held.push(r));
    return real(input);
  };
  return {
    release: async () => {
      daemon.handlers[tool] = real;
      held.splice(0).forEach((r) => r());
      await flush();
    },
  };
};
const cafe = () => ({ ...libraryApp(), repo: "cafe-website", branches: [branch("main", { worktree: `${ROOT}/cafe-website/main`, projects: [project(`${ROOT}/cafe-website/main`)] })] });
const later = () => {
  let done;
  const promise = new Promise((r) => (done = r));
  return { promise, done };
};

describe("review 3: what cannot be read", () => {
  it("R1: an unreadable branch folder is named above the list and at its repository", async () => {
    daemon.state.warnings = [{ kind: "worktree_unreadable", repo: "library-app", message: "fatal: index file corrupt" }];
    await show();
    expect($("#ws-notices").textContent).toContain("Part of library-app can't be read");
    expect($("#ws-notices").textContent).toContain("fatal: index file corrupt");
    expect($("#ws-repo-library-app").textContent).toContain("Partly unreadable");
  });

  it("S: Review code does not claim there is nothing when the commits could not be compared", async () => {
    daemon.lib.branches[1].changes = 0;
    daemon.handlers.get_branch_diff = async () => new Response(JSON.stringify({ repo: "library-app", branch: "feature/loan", uncommitted: [], ahead: null, base: null, truncated: false, warnings: [{ kind: "repo_unreadable", message: "fatal: bad ref" }] }), { status: 200 });
    await show();
    openMenu("feature/loan");
    menuItem("Review code").click();
    await flush();
    expect($("#ws-col-changes").textContent).not.toContain("No changed files");
    expect($("#ws-col-changes").textContent).toContain("Commits can't be compared");
    expect($("#ws-col-changes").textContent).toContain("fatal: bad ref");
  });
});

describe("review 3: an answer only counts while it still applies", () => {
  it("R2: clicking the row again keeps the create form, and a failure shows in it", async () => {
    const answer = later();
    mount({ extra: { initProject: () => answer.promise } });
    await show();
    row("design/login").querySelector(".ws-name").click();
    $("#ws-create-dir").value = "mine";
    $("#ws-create-dir").dispatchEvent(new Event("input", { bubbles: true }));
    byText(".ws-create button", "Create project").click();
    await flush();
    row("design/login").querySelector(".ws-name").click();
    answer.done({ ok: false, message: "disk full" });
    await flush();
    expect($("#ws-create-dir").value).toBe("mine");
    expect($(".ws-tray-error").textContent).toBe("disk full");
    expect(byText(".ws-create button", "Create project").disabled).toBe(false);
  });

  it("R3: search hits take over the whole new row after a write", async () => {
    await show();
    await type("feature/loan");
    daemon.lib.branches[1].changes = 99;
    await view.resync();
    await flush();
    expect(row("feature/loan").textContent).toContain("99 files");
  });

  it("R5: a project that opens after Esc does not take the tab", async () => {
    const answer = later();
    const applied = [];
    mount({ extra: { openProject: () => answer.promise } });
    await show();
    row("feature/loan").querySelector(".ws-name").click();
    await flush();
    view.hide();
    answer.done({ ok: true, apply: async () => applied.push("tab") });
    await flush();
    expect(applied).toEqual([]);
  });

  it("R5: the latest click applies, once", async () => {
    const applied = [];
    mount({ extra: { openProject: async (dir) => ({ ok: true, apply: async () => applied.push(dir) }) } });
    await show();
    row("feature/loan").querySelector(".ws-name").click();
    await flush();
    expect(applied).toEqual([`${wt("feature/loan")}/design`]);
  });

  it("R6: the answer for the previous repository does not leave the newly selected one", async () => {
    mount({ repos: [libraryApp(), cafe()] });
    await show();
    $("#ws-repo-library-app").click();
    await flush();
    const lists = hold("list_repos");
    void view.resync();
    await flush();
    $("#ws-repo-cafe-website").click();
    daemon.state.repos = daemon.state.repos.filter((r) => r.repo !== "library-app");
    await lists.release();
    await flush();
    expect($("#ws-repo-cafe-website").getAttribute("aria-selected")).toBe("true");
  });

  it("S: a failed read of the previous repository says nothing about the newly selected one", async () => {
    mount({ repos: [libraryApp(), cafe()] });
    await show();
    const list = daemon.handlers.list_repos;
    let fail;
    daemon.handlers.list_repos = async (input) => {
      if (!input.fetch) return list(input);
      await new Promise((r) => (fail = r));
      return new Response(JSON.stringify({ code: "io_error", message: "boom" }), { status: 500 });
    };
    $("#ws-repo-library-app").click();
    await flush();
    $("#ws-refresh").click();
    await flush();
    $("#ws-repo-cafe-website").click();
    await flush();
    fail();
    await flush();
    expect($("#ws-notices").textContent).not.toContain("boom");
  });

  it("S: a clone that ends after its dialog was closed does not move the view", async () => {
    await show();
    $("#ws-clone").click();
    const dialog = $("#ws-clone-dialog");
    const url = dialog.querySelector("input");
    url.value = "https://github.com/acme/cafe.git";
    url.dispatchEvent(new Event("input", { bubbles: true }));
    const clone = hold("clone_repo");
    byText("#ws-clone-dialog button", "Clone").click();
    await flush();
    pressEscape(dialog);
    await clone.release();
    expect($("#ws-nav-recent").getAttribute("aria-selected")).toBe("true");
  });

  it("S: a branch created after its dialog was closed does not move or reopen the view", async () => {
    await show();
    openMenu("feature/loan");
    menuItem("New branch from here…").click();
    await flush();
    const open = hold("open_branch");
    await submit($("#ws-branch-dialog"), "Create branch", "design/late");
    pressEscape($("#ws-branch-dialog"));
    view.hide();
    await open.release();
    expect(view.isShown()).toBe(false);
  });

  it("S: a commit that ends in a reopened dialog does not write into it, and a failure still shows", async () => {
    await show();
    openMenu("feature/loan");
    menuItem("Commit 12 files…").click();
    await flush();
    daemon.handlers.commit_branch = async () => new Response(JSON.stringify({ code: "io_error", message: "hook failed" }), { status: 500 });
    const commit = hold("commit_branch");
    await submit($("#ws-commit-dialog"), "Commit", "x");
    pressEscape($("#ws-commit-dialog"));
    await commit.release();
    expect($("#ws-problem-dialog").open).toBe(true);
    expect($("#ws-problem-dialog").textContent).toContain("hook failed");
  });

  it("S: a dialog asked for before Esc does not open afterwards", async () => {
    await show();
    openMenu("feature/loan");
    const lists = hold("list_repos");
    menuItem("Commit 12 files…").click();
    await flush();
    view.hide();
    await lists.release();
    expect($("#ws-commit-dialog").open).toBe(false);
  });
});

describe("review 3: Add folder, fetch and many branches", () => {
  it("R4: a folder inside a branch shows that branch", async () => {
    await show();
    await view.showFolder(`${wt("feature/loan")}/design`);
    await flush();
    expect($("#ws-repo-library-app").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(row("feature/loan").querySelector(".ws-name"));
    expect(opened).toEqual([]);
  });

  it("R4: a project that no list shows opens", async () => {
    await show();
    await view.showFolder("/home/me/elsewhere/design");
    await flush();
    expect(opened).toEqual(["/home/me/elsewhere/design"]);
  });

  it("R7: a running fetch does not hold up the other reads", async () => {
    await show();
    await openRepo();
    const list = daemon.handlers.list_repos;
    let release;
    daemon.handlers.list_repos = async (input) => {
      if (input.fetch) await new Promise((r) => (release = r));
      return list(input);
    };
    $("#ws-refresh").click();
    await flush();
    const before = callsOf("list_repos").length;
    $("#ws-nav-recent").click();
    await flush();
    expect(callsOf("list_repos").length).toBeGreaterThan(before);
    $("#ws-repo-library-app").click();
    await flush();
    $("#ws-refresh").click();
    await flush();
    expect(callsOf("list_repos").filter((c) => c.fetch)).toHaveLength(1);
    release();
    await flush();
  });

  it("R8: the shared prefix is computed once per repository, not once per row", async () => {
    for (let i = 0; i < 200; i++) daemon.lib.branches.push(branch(`lib-${i}-topic`));
    await show();
    await type("lib");
    vi.mocked(sharedPrefix).mockClear();
    await type("lib-1");
    expect(vi.mocked(sharedPrefix).mock.calls.length).toBeLessThan(5);
  });
});

describe("review 3: the search is read once (ADR-017 §6)", () => {
  const searches = () => callsOf("list_repos").filter((c) => !c.repo && c.recent === 5000).length;

  it("stays at one call over several rounds, and the hits still follow the overview", async () => {
    view.show();
    await vi.advanceTimersByTimeAsync(10);
    $("#ws-search").value = "feature/loan";
    $("#ws-search").dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(10);
    daemon.lib.branches[1].changes = 99;
    await vi.advanceTimersByTimeAsync(35_000);
    expect(callsOf("list_repos").length).toBeGreaterThan(4);
    expect(searches()).toBe(1);
    expect(row("feature/loan").textContent).toContain("99 files");
  });

  it("is read once more after a push, and the hit is current", async () => {
    await show();
    await type("feature/loan");
    openMenu("feature/loan");
    menuItem("Push 2 commits…").click();
    await flush();
    daemon.handlers.push_branch = async () => {
      daemon.lib.branches[1].ahead = 0;
      return new Response(JSON.stringify({ repo: "library-app", branch: "feature/loan", result: "pushed", commits: 2, warnings: [] }), { status: 200 });
    };
    const before = searches();
    byText("#ws-push-dialog button", "Push 2 commits").click();
    await flush();
    expect(searches()).toBe(before + 1);
    openMenu("feature/loan");
    expect(menuItem("Push…").disabled).toBe(true);
  });
});

describe("CHR-1526: entered from the opened branch", () => {
  it("Review code from the project view goes back to the project with Esc", async () => {
    let left = 0;
    mount({ extra: { onReviewLeft: () => left++ } });
    await view.reviewBranch("library-app", "feature/loan", { uncommitted: 12, ahead: 2 });
    await flush();
    expect(view.isShown()).toBe(true);
    expect($("#ws-changes-back").getAttribute("aria-label")).toBe("Back to the project");
    pressEscape();
    expect(view.isShown()).toBe(false);
    expect(left).toBe(1);
  });

  it("a branch chosen in the branch menu that shows no project yet opens as a click on its row does", async () => {
    await view.openFromMenu("library-app", "design/login");
    await flush();
    expect($("#ws-create-dir")).not.toBeNull();
    await view.openFromMenu("library-app", "fix/search");
    await flush();
    expect(callsOf("open_branch")).toEqual([{ repo: "library-app", branch: "fix/search" }]);
  });

  it("4: a later Review code from a row goes back to the branches, not out of the workspace", async () => {
    await view.reviewBranch("library-app", "feature/loan", { uncommitted: 12, ahead: 2 });
    await flush();
    $(".ws-repo-row")?.click();
    await flush();
    openMenu("feature/loan");
    menuItem("Review code").click();
    await flush();
    $("#ws-changes-back").click();
    expect(view.isShown()).toBe(true);
    expect($("#ws-col-changes").hidden).toBe(true);
  });

  it("5: Find a branch keeps the focus in the search field when the rows arrive", async () => {
    view.findBranch("library-app");
    await flush();
    expect(document.activeElement).toBe($("#ws-search"));
  });
});

describe("use case create-project-from-workspace and create-branch-external-repository (CHR-1533)", () => {
  const EXT = "/home/me/code/cafe-website";
  const external = (over = {}) => ({
    repo: EXT,
    kind: "external",
    name: "cafe-website",
    url: "git@github.com:acme/cafe-website.git",
    default_branch: "main",
    fetchedAge: 60_000,
    branches: [branch("design/menu-page", { worktree: EXT, changes: 1, projects: [project(EXT)], age: 2 * 60_000 }), branch("main")],
    ...over,
  });
  const EXT_ROW = "#ws-repo-ext-_home_me_code_cafe-website";
  const projectDialog = () => $("#ws-project-dialog");
  const branchDialog = () => $("#ws-branch-dialog");
  const select = async (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
  };
  const typeInto = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const selects = (dialog) => [...dialog.querySelectorAll("select")];
  const press = async (dialog, label) => {
    [...dialog.querySelectorAll("button")].find((b) => b.textContent.includes(label) && !b.closest("[hidden]")).click();
    await flush();
  };
  const dirs = (over = {}) => (url) =>
    new Response(JSON.stringify({ path: "/home/me/Sites", parent: "/home/me", home: "/home/me", repository: null, entries: [], ...over, url }), { status: 200 });
  const withDirs = (answer) => {
    const tools = daemon.fetchStub;
    vi.stubGlobal("fetch", async (url, init) => (String(url).startsWith("/api/fs/dirs") ? answer(url) : tools(url, init)));
  };

  it("keeps both headings with their actions when a group is empty", async () => {
    mount({ repos: [], folders: [{ project: "/home/me/notes", age: DAY }] });
    await show();
    expect($("#ws-repo-list").textContent).toContain("No repositories yet. Clone one to work on its branches.");
    expect($("#ws-clone")).not.toBeNull();
    expect($("#ws-add-folder")).not.toBeNull();
    expect($('#ws-repo-list [role=listbox][aria-label="Repositories"]')).toBeNull();
  });

  it("has one tab stop per list and walks each list with the arrow keys", async () => {
    mount({ repos: [libraryApp(), external()] });
    await show();
    const box = $('#ws-repo-list [role=listbox][aria-label="Repositories"]');
    const rows = [...box.querySelectorAll("[role=option]")];
    expect(rows.map((r) => r.querySelector(".ws-repo-name").textContent)).toEqual(["library-app", "cafe-website"]);
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1]);
    rows[0].focus();
    rows[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(rows[1]);
  });

  it("New branch from Recently changed starts without a repository and creates nothing until one is chosen", async () => {
    mount({ repos: [libraryApp(), external()] });
    await show();
    $("#ws-new-branch").click();
    await flush();
    const dialog = branchDialog();
    const [repo, base] = selects(dialog);
    expect(repo.value).toBe("");
    expect(base.disabled).toBe(true);
    expect([...repo.options].map((o) => o.textContent)).toEqual(["Choose a repository", "library-app", "cafe-website (your checkout)"]);
    typeInto(dialog.querySelector("input"), "design/x");
    expect(byText("#ws-branch-dialog button", "Create branch").disabled).toBe(true);
    await select(repo, EXT);
    expect(base.value).toBe("main");
    expect(dialog.textContent).toContain("Your checkout stays on design/menu-page");
    await press(dialog, "Create branch");
    expect(callsOf("open_branch")).toEqual([{ repo: EXT, branch: "design/x", create: true }]);
  });

  it("keeps the default branch as base when the dialog was opened from it (regression: local commits were lost)", async () => {
    await show();
    openMenu("main");
    menuItem("New branch from here…").click();
    await flush();
    typeInto(branchDialog().querySelector("input"), "design/x");
    await press(branchDialog(), "Create branch");
    expect(callsOf("open_branch")).toEqual([{ repo: "library-app", branch: "design/x", create: true, base: "main" }]);
  });

  it("New branch after a refused push starts from the branch that could not be pushed", async () => {
    await show();
    daemon.fail.push_branch = { status: 400, code: "validation_failed", reason: "protected_branch", message: "protected" };
    await view.openPush("library-app", "main");
    await flush();
    await press($("#ws-push-dialog"), "Push");
    await press($("#ws-push-dialog"), "New branch");
    expect(selects(branchDialog())[1].value).toBe("main");
    typeInto(branchDialog().querySelector("input"), "design/x");
    await press(branchDialog(), "Create branch");
    expect(callsOf("open_branch").at(-1)).toMatchObject({ base: "main" });
  });

  it("keeps a base that is gone selected and disabled, and sends nothing until another one is chosen", async () => {
    await show();
    openMenu("feature/loan");
    menuItem("New branch from here…").click();
    await flush();
    const dialog = branchDialog();
    typeInto(dialog.querySelector("input"), "design/x");
    daemon.lib.branches.splice(1, 1);
    daemon.fail.open_branch = { status: 404, code: "not_found", reason: "base_not_found", message: "x" };
    await press(dialog, "Create branch");
    const base = selects(dialog)[1];
    expect(base.value).toBe("feature/loan");
    expect(base.selectedOptions[0].disabled).toBe(true);
    expect(base.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(base);
    await press(dialog, "Create branch");
    expect(callsOf("open_branch").length).toBe(1);
    await select(base, "design/login");
    expect([...base.options].map((o) => o.value)).not.toContain("feature/loan");
    await press(dialog, "Create branch");
    expect(callsOf("open_branch").at(-1)).toMatchObject({ base: "design/login" });
  });

  it("asks for a base when the default branch is unknown", async () => {
    mount({ repos: [external({ default_branch: null })] });
    await show();
    $(EXT_ROW).click();
    await flush();
    $("#ws-new-branch").click();
    await flush();
    const dialog = branchDialog();
    typeInto(dialog.querySelector("input"), "design/x");
    expect(selects(dialog)[1].value).toBe("");
    expect(byText("#ws-branch-dialog button", "Create branch").disabled).toBe(true);
  });

  it("offers to open an existing branch instead", async () => {
    await show();
    openMenu("feature/loan");
    menuItem("New branch from here…").click();
    await flush();
    typeInto(branchDialog().querySelector("input"), "fix/search");
    await press(branchDialog(), "Create branch");
    expect(branchDialog().textContent).toContain("fix/search already exists");
    await press(branchDialog(), "Open fix/search");
    expect(branchDialog().open).toBe(false);
    expect(callsOf("open_branch").at(-1)).toEqual({ repo: "library-app", branch: "fix/search" });
  });

  it.each(["folder_exists", "branch_checked_out", "branch_not_found", "workspace_root_invalid"])("shows the daemon's message for %s in the branch dialog", async (reason) => {
    mount({ repos: [external()] });
    await show();
    $(EXT_ROW).click();
    await flush();
    $("#ws-new-branch").click();
    await flush();
    typeInto(branchDialog().querySelector("input"), "design/x");
    daemon.fail.open_branch = { status: 409, code: "conflict", reason, message: "daemon says /home/me/x" };
    await press(branchDialog(), "Create branch");
    expect(branchDialog().querySelector(".ws-daemon-message").textContent).toBe("daemon says /home/me/x");
    expect(branchDialog().textContent).not.toContain("prune");
  });

  it("New project in a branch creates only a folder inside the branch", async () => {
    await show();
    await openRepo();
    $("#ws-new-project").click();
    await flush();
    const dialog = projectDialog();
    const [repo, branchSelect] = selects(dialog);
    expect(repo.value).toBe("library-app");
    // The one changed last without an artisign project.
    expect(branchSelect.value).toBe("design/login");
    const folder = dialog.querySelector('input[type="text"]');
    for (const value of [".", "./", "", "/tmp/x", "../x", "a/../.."]) {
      typeInto(folder, value);
      await press(dialog, "Create project");
      expect(folder.getAttribute("aria-invalid"), value).toBe("true");
      expect(document.activeElement).toBe(folder);
    }
    expect(initialised).toEqual([]);
    typeInto(folder, "./site/design/");
    expect(folder.hasAttribute("aria-invalid")).toBe(false);
    await press(dialog, "Create project");
    expect(initialised).toEqual([[`${wt("design/login")}/site/design`, ""]]);
    expect(dialog.open).toBe(false);
  });

  it("says that the checked-out branch of an external repository creates in your checkout", async () => {
    mount({ repos: [external()] });
    await show();
    $(EXT_ROW).click();
    await flush();
    $("#ws-new-project").click();
    await flush();
    expect(selects(projectDialog())[1].selectedOptions[0].textContent).toBe("design/menu-page (checked out)");
    expect(projectDialog().textContent).toContain("The project is created in your checkout, in ~/code/cafe-website.");
  });

  it("offers to open a project that is already there", async () => {
    mount({ extra: { initProject: async () => ({ ok: false, status: 409, message: "x" }) } });
    await show();
    await openRepo();
    $("#ws-new-project").click();
    await flush();
    await press(projectDialog(), "Create project");
    expect(projectDialog().textContent).toContain("design/ already holds an artisign project.");
    await press(projectDialog(), "Open design/");
    expect(opened).toEqual([`${wt("design/login")}/design`]);
  });

  it("switches between In a branch and In a folder with the arrow keys", async () => {
    await show();
    withDirs(dirs());
    $("#ws-new-project").click();
    await flush();
    const [inBranch, inFolder] = [...projectDialog().querySelectorAll('[role="tab"]')];
    inBranch.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await flush();
    expect(inFolder.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(inFolder);
    expect([inBranch.tabIndex, inFolder.tabIndex]).toEqual([-1, 0]);
  });

  it.each([
    [null, "Creates ~/Sites/notes. It appears under Folders."],
    [{ name: "cafe-website" }, "Creates ~/Sites/notes. It belongs to the git repository cafe-website."],
  ])("New project in a folder creates without git (repository %j)", async (repository, hint) => {
    await show();
    withDirs(dirs({ repository }));
    $("#ws-new-project").click();
    await flush();
    await press(projectDialog(), "In a folder");
    const name = $("#ws-project-name");
    typeInto(name, "notes");
    await flush();
    expect($("#ws-project-name-hint").textContent).toBe(hint);
    name.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
    expect(initialised).toEqual([["/home/me/Sites/notes", "notes", { git: false }]]);
  });

  it("New project of a selected folder starts in the folder tab with that folder preselected", async () => {
    mount({ folders: [{ project: "/home/me/Sites/portfolio/web", age: DAY }] });
    await show();
    withDirs(dirs({ entries: [{ name: "portfolio", path: "/home/me/Sites/portfolio", isArtisignProject: false, repository: null }] }));
    $('#ws-repo-list [role=listbox][aria-label="Folders"] [role=option]').click();
    await flush();
    $("#ws-new-project").click();
    await flush();
    expect(projectDialog().querySelector('[role="tab"][aria-selected="true"]').textContent).toBe("In a folder");
    expect(projectDialog().querySelector('[role="option"][aria-selected="true"]').textContent).toContain("portfolio");
  });

  it("the form below a branch refuses the top level before any call", async () => {
    await show();
    row("design/login").querySelector(".ws-name").click();
    const field = $("#ws-create-dir");
    typeInto(field, ".");
    byText(".ws-tray button", "Create project").click();
    await flush();
    expect(initialised).toEqual([]);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect($(".ws-tray").textContent).toContain("Enter a folder inside the branch, such as design.");
    expect(document.activeElement).toBe(field);
  });
});

describe("review of PR 360 (CHR-1533)", () => {
  const EXT = "/home/me/code/cafe-website";
  const OWN = `${ROOT}/_external/cafe-website-1/fix%2Fhours`;
  const external = () => ({
    repo: EXT,
    kind: "external",
    name: "cafe-website",
    url: "git@github.com:acme/cafe-website.git",
    default_branch: "main",
    fetchedAge: 60_000,
    branches: [
      branch("design/menu-page", { worktree: EXT, changes: 1, projects: [project(EXT)], uncommittedFiles: [{ path: "src/menu.js", status: "modified" }] }),
      branch("fix/hours", { worktree: OWN, changes: 1, ahead: 1, projects: [project(OWN)], uncommittedFiles: [{ path: "src/hours.js", status: "modified" }] }),
      branch("main"),
    ],
  });
  const dialogSelects = (id) => [...$(`#${id}`).querySelectorAll("select")];
  const holdList = () => {
    const list = daemon.handlers.list_repos;
    const held = [];
    daemon.handlers.list_repos = async (input) => {
      await new Promise((r) => held.push(r));
      return list(input);
    };
    return async () => {
      daemon.handlers.list_repos = list;
      held.splice(0).forEach((r) => r());
      await flush();
    };
  };

  it("1: New branch from the branch menu works before the workspace was ever opened", async () => {
    await view.openNewBranchFor("library-app");
    await flush();
    const [repo] = dialogSelects("ws-branch-dialog");
    expect(repo.value).toBe("library-app");
    expect(repo.selectedOptions[0].textContent).toBe("library-app");
    expect($("#ws-branch-dialog").textContent).toContain(`Gets its own folder in ${ROOT}/library-app`);
  });

  it("1: New branch offers its repository also when the list is older than it", async () => {
    await show();
    view.hide();
    daemon.state.repos.push({ ...libraryApp(), repo: "shelf-app" });
    await view.openNewBranchFor("shelf-app");
    await flush();
    expect(dialogSelects("ws-branch-dialog")[0].value).toBe("shelf-app");
  });

  it.each([
    ["ws-new-branch", "ws-branch-dialog"],
    ["ws-new-project", "ws-project-dialog"],
  ])("1: %s before the first answer still offers the repositories", async (button, dialog) => {
    const release = holdList();
    await show();
    $(`#${button}`).click();
    await release();
    expect($(`#${dialog}`).open).toBe(true);
    expect([...dialogSelects(dialog)[0].options].map((o) => o.textContent)).toContain("library-app");
  });

  it("2: says that there are no repositories or folders only after an answer that says so", async () => {
    mount({ repos: [] });
    daemon.fail.list_repos = { status: 500, code: "io_error", message: "boom" };
    const release = holdList();
    await show();
    const empty = () => $$("#ws-repo-list .ws-group-empty").length;
    expect(empty()).toBe(0);
    expect($("#ws-clone")).not.toBeNull();
    await release();
    expect(empty()).toBe(0);
    expect($("#ws-add-folder")).not.toBeNull();
    await view.refresh();
    expect(empty()).toBe(2);
  });

  it("3: New project offers no branch whose folder can't be read", async () => {
    daemon.lib.branches.push(branch("feature/broken", { worktree: `${ROOT}/library-app/broken`, changed: null, age: 1 }));
    await show();
    await openRepo();
    $("#ws-new-project").click();
    await flush();
    const select = dialogSelects("ws-project-dialog")[1];
    expect(select.value).toBe("design/login");
    expect([...select.options].find((o) => o.value === "feature/broken").disabled).toBe(true);
  });

  it("New project says why a repository could not be read, and Try again reads it", async () => {
    await show();
    await openRepo();
    daemon.state.repos[0].broken = "git log timed out after 10 s";
    $("#ws-new-project").click();
    await flush();
    const dialog = $("#ws-project-dialog");
    expect(dialog.textContent).toContain("Could not read the repository");
    expect(dialog.textContent).toContain("git log timed out after 10 s");
    expect(dialog.textContent).not.toContain("Reading branches");
    delete daemon.state.repos[0].broken;
    byText("#ws-project-dialog button", "Try again").click();
    await flush();
    expect(dialogSelects("ws-project-dialog")[1].value).toBe("design/login");
    expect(dialog.textContent).not.toContain("Could not read the repository");
  });

  it.each([
    ["New branch from the branch menu", () => view.openNewBranchFor("library-app"), "Could not start a new branch"],
    ["Commit", () => view.openCommit("library-app", "feature/loan"), "Could not read the repository"],
    [
      "choosing a repository in New branch",
      async () => {
        $("#ws-new-branch").click();
        const [repo] = dialogSelects("ws-branch-dialog");
        repo.value = "library-app";
        repo.dispatchEvent(new Event("change"));
      },
      "Could not read the repository",
    ],
  ])("an answer without the repository is a failure: %s", async (_name, act, title) => {
    await show();
    const real = daemon.handlers.list_repos;
    daemon.handlers.list_repos = (input) =>
      input.repo && !input.recent
        ? new Response(JSON.stringify({ workspace_root: ROOT, repos: [], agents: [], warnings: [{ kind: "repo_unreadable", repo: "library-app", message: "git log timed out" }] }), { status: 200 })
        : real(input);
    await act();
    await flush();
    const text = $$("dialog[open]").map((d) => d.textContent).join(" ");
    expect(text).toContain(title);
    expect(text).toContain("git log timed out");
  });

  it.each([
    ["branch", 1, "main"],
    ["repository", 0, "shelf-app"],
  ])("a late refusal does not appear after another %s was chosen", async (_what, index, value) => {
    let answer;
    mount({ repos: [libraryApp(), { ...libraryApp(), repo: "shelf-app" }], extra: { initProject: () => new Promise((r) => (answer = r)) } });
    await show();
    await openRepo();
    $("#ws-new-project").click();
    await flush();
    const dialog = $("#ws-project-dialog");
    dialog.querySelector("form").requestSubmit();
    await flush();
    const select = dialogSelects("ws-project-dialog")[index];
    select.value = value;
    select.dispatchEvent(new Event("change"));
    await flush();
    answer({ ok: false, status: 409, message: "x" });
    await flush();
    expect(dialog.textContent).not.toContain("already holds an artisign project");
    expect(dialog.querySelector("form .ws-dialog-offer").hidden).toBe(true);
    expect(byText("#ws-project-dialog button", "Create project").disabled).toBe(false);
  });

  it("4: browsing away takes the already-a-project error and its Open button along", async () => {
    mount({ extra: { initProject: async () => ({ ok: false, status: 409, message: "x" }) } });
    await show();
    const tools = daemon.fetchStub;
    vi.stubGlobal("fetch", async (url, init) => {
      if (!String(url).startsWith("/api/fs/dirs")) return tools(url, init);
      const path = new URL(String(url), "http://x").searchParams.get("path") ?? "/home/me/Sites";
      return new Response(JSON.stringify({ path, parent: "/home/me", home: "/home/me", repository: null, entries: [{ name: "other", path: `${path}/other`, isArtisignProject: false, repository: null }] }), { status: 200 });
    });
    $("#ws-new-project").click();
    await flush();
    $("#ws-project-tab-folder").click();
    await flush();
    const name = $("#ws-project-name");
    name.value = "notes";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    $("#ws-project-folder-panel .btn-confirm").click();
    await flush();
    expect($("#ws-project-folder-panel").textContent).toContain("notes/ already holds an artisign project.");
    $('#ws-project-folder-panel .dir-list [role="option"]').click();
    await flush();
    expect($("#ws-project-name-message").hidden).toBe(true);
    expect($("#ws-project-folder-panel .ws-dialog-offer").hidden).toBe(true);
    expect(name.hasAttribute("aria-invalid")).toBe(false);
  });

  it("5: an unusable workspace folder keeps its notice when Start from changes", async () => {
    mount({ repos: [external()] });
    await show();
    $("#ws-new-branch").click();
    await flush();
    const dialog = $("#ws-branch-dialog");
    const [repo, base] = dialogSelects("ws-branch-dialog");
    repo.value = EXT;
    repo.dispatchEvent(new Event("change"));
    await flush();
    dialog.querySelector("input").value = "design/x";
    dialog.querySelector("input").dispatchEvent(new Event("input"));
    daemon.fail.open_branch = { status: 409, code: "invalid_state", reason: "workspace_root_invalid", message: "inside the checkout" };
    byText("#ws-branch-dialog button", "Create branch").click();
    await flush();
    base.value = "fix/hours";
    base.dispatchEvent(new Event("change"));
    expect(dialog.querySelector(".ws-daemon-message")?.textContent).toBe("inside the checkout");
    expect(byText("#ws-branch-dialog button", "Create branch").disabled).toBe(true);
  });

  it.each([
    ["fix/hours", OWN, "These stay uncommitted in this branch's folder."],
    ["design/menu-page", EXT, "These stay uncommitted in your checkout."],
  ])("6: Commit and Push of %s name the folder the branch is in", async (name, path, hint) => {
    mount({ repos: [external()] });
    await show();
    await view.openCommit(EXT, name);
    await flush();
    const commit = $("#ws-commit-dialog");
    const shown = path.replace("/home/me", "~");
    expect(commit.querySelector(".ws-summary-url").textContent.trim()).toBe(shown);
    expect(commit.textContent).toContain(hint);
    pressEscape(commit);
    await view.openPush(EXT, name);
    await flush();
    expect($("#ws-push-dialog .ws-summary-url").textContent.trim()).toBe(shown);
  });
});

describe("CHR-1566: the name and path of a folder", () => {
  const NOTES = "/home/me/notes-app";
  const DESIGN = "/home/me/Sites/portfolio/design";
  const SITE = "/home/me/Sites/portfolio/site";
  const BRAND = "/home/me/Sites/portfolio/brand";
  const rows = () => $$('#ws-repo-list [role=listbox][aria-label="Folders"] [role=option]');
  const names = () => rows().map((r) => r.querySelector(".ws-repo-name").textContent);
  const header = () => [$("#ws-main-title").textContent, $("#ws-main-sub").textContent];
  const agent = (path) => ({ agent: { id: "a1", name: "Dex", client: "Claude Code" }, last_at: Date.now(), tool: "write_html", kind: "write", ok: true, project: path, repo: null, branch: null });
  const agentsText = () => $("#ws-agent-list").textContent;
  const folders = (...projects) => projects.map((p, i) => ({ project: p, age: (i + 1) * DAY }));

  it.each([
    ["one project", [NOTES], "notes-app", "~/notes-app"],
    ["one project called design", [DESIGN], "portfolio", "~/Sites/portfolio"],
    ["several projects", [SITE, BRAND], "portfolio", "~/Sites/portfolio"],
  ])("%s: the same name everywhere, the same path in tooltip and header", async (_case, projects, name, path) => {
    mount({ repos: [], folders: folders(...projects) });
    daemon.state.agents = [agent(projects[0])];
    await show();
    view.setAgents(daemon.state.agents);
    await flush();
    expect(names()).toEqual([name]);
    expect(rows()[0].dataset.tooltip).toContain(`${path}, changed`);
    expect(row(name).querySelector(".ws-name").textContent).toBe(name);
    expect(agentsText()).toContain(`\u00b7 ${name}`);
    await type(name);
    expect(rowNames()).toEqual([name]);
    await type("");
    rows()[0].click();
    await flush();
    expect(header()).toEqual([name, `Folder without git at ${path}`]);
  });

  it("changes with the number of projects and keeps the selection", async () => {
    mount({ repos: [], folders: folders(SITE) });
    daemon.state.agents = [agent(SITE)];
    await show();
    view.setAgents(daemon.state.agents);
    await flush();
    expect(agentsText()).toContain("\u00b7 site");
    rows()[0].click();
    await flush();
    expect(header()).toEqual(["site", "Folder without git at ~/Sites/portfolio/site"]);
    rows()[0].focus();
    daemon.state.folders = folders(SITE, BRAND);
    await view.refresh();
    expect(header()).toEqual(["portfolio", "Folder without git at ~/Sites/portfolio"]);
    expect(rows()[0].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(rows()[0]);
    expect(agentsText()).toContain("\u00b7 portfolio");
    daemon.state.folders = folders(SITE);
    await view.refresh();
    expect(header()).toEqual(["site", "Folder without git at ~/Sites/portfolio/site"]);
    expect(rows()[0].getAttribute("aria-selected")).toBe("true");
    expect(agentsText()).toContain("\u00b7 site");
  });

  it.each([
    ["whose name stays", [NOTES], "notes-app", "notes-app"],
    ["whose name changes", [SITE, BRAND], "site", "portfolio"],
  ])("an agent drawn before the first answer, in a folder %s, gets the folder's name and can be clicked", async (_case, projects, before, after) => {
    mount({ repos: [], folders: folders(...projects) });
    const list = daemon.handlers.list_repos;
    let release;
    const held = new Promise((r) => (release = r));
    daemon.handlers.list_repos = async (input) => {
      await held;
      return list(input);
    };
    daemon.state.agents = [agent(projects[0])];
    await show();
    view.setAgents(daemon.state.agents);
    await flush();
    expect(agentsText()).toContain(`\u00b7 ${before}`);
    expect($("#ws-agent-list button").disabled).toBe(true);
    release();
    await flush();
    expect(agentsText()).toContain(`\u00b7 ${after}`);
    $("#ws-agent-list button").click();
    await flush();
    expect(header()[0]).toBe(after);
  });

  it.each([
    ["/home/me/Sites/other/app", "app"],
    ["/home/me/Sites/other/design", "other"],
  ])("names a project that is not in the list, %s, like a single one", async (path, name) => {
    mount({ repos: [], folders: folders(NOTES) });
    daemon.state.agents = [agent(path)];
    await show();
    view.setAgents(daemon.state.agents);
    await flush();
    expect(agentsText()).toContain(`\u00b7 ${name}`);
  });
});
