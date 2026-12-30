// @vitest-environment jsdom
//
// CHR-1412, CHR-1526 — the branch picker in the top bar (design `app-shell-worktree`, `app-shell-branch-menu`).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { makeNativePopover } from "./dialog-stub.test-helper.js";
import { createBranchPicker } from "./workspace-branch-picker.js";
import { createOpenedBranch } from "./opened-branch.js";
import { initTooltips } from "./tooltip.js";
import { fakeDaemon, libraryApp, branch, project, ROOT } from "./workspace-fake.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const $ = (sel) => document.querySelector(sel);
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const menu = () => $("#ws-branch-menu");
const isOpen = () => !menu().hidden;
const entry = (text) => [...menu().querySelectorAll(".ws-menu-item")].find((el) => el.textContent.includes(text));
const names = () => [...menu().querySelectorAll("[role=menuitemradio] .ws-menu-text")].map((n) => n.textContent);
const at = (b) => `${ROOT}/library-app/${b.replace("/", "%2F")}/design`;

let daemon, repo, view, switched, opened;

function make(menuEl = menu()) {
  const p = createBranchPicker({ rootEl: $("#ws-branch-picker"), triggerEl: $("#ws-branch-trigger"), labelEl: $("#ws-branch-label"), dirtyEl: $("#ws-branch-dirty"), menuEl, switchProject: async (dir) => void switched.push(dir), refresh: () => opened.refreshRows(), view });
  opened = createOpenedBranch({ onState: (s) => p.update(s) });
  return p;
}

async function show(dir) {
  await opened.setProject(dir);
  await flush();
}

async function openMenu() {
  $("#ws-branch-trigger").click();
  await flush();
}

beforeEach(() => {
  document.body.innerHTML = bodyHtml;
  repo = libraryApp();
  daemon = fakeDaemon({ repos: [repo] });
  vi.stubGlobal("fetch", daemon.fetchStub);
  switched = [];
  view = { findBranch: vi.fn(), openFromMenu: vi.fn(), openNewBranchFor: vi.fn(), openCommit: vi.fn(), openPush: vi.fn() };
  make();
});
afterEach(() => {
  opened.setProject(null);
  vi.unstubAllGlobals();
});

describe("branch picker", () => {
  it("is hidden for a project outside the workspace", async () => {
    await show("/home/me/notes/design");
    expect($("#ws-branch-picker").hidden).toBe(true);
  });

  it("shows the branch with a dot, a tooltip and an accessible name when files are uncommitted", async () => {
    await show(at("feature/loan"));
    expect($("#ws-branch-label").textContent).toBe("feature/loan");
    expect($("#ws-branch-dirty").hidden).toBe(false);
    expect($("#ws-branch-trigger").dataset.tooltip).toBe("feature/loan, 12 files not committed");
    expect($("#ws-branch-trigger").getAttribute("aria-label")).toBe("Branch feature/loan, 12 files not committed");
    await show(at("main"));
    expect($("#ws-branch-dirty").hidden).toBe(true);
  });

  it("leaves out the prefix most branches share, but names the branch in full", async () => {
    const wt = `${ROOT}/library-app/marlow%2Floans`;
    repo.branches = [branch("main", { default: true }), branch("marlow/loans", { worktree: wt, projects: [project(wt)] }), branch("marlow/fines")];
    await show(`${wt}/design`);
    expect($("#ws-branch-label").textContent).toBe("loans");
    expect($("#ws-branch-label").dataset.name).toBe("loans");
    expect($("#ws-branch-trigger").dataset.tooltip).toBe("marlow/loans");
    expect($("#ws-branch-trigger").getAttribute("aria-label")).toBe("Branch marlow/loans");
  });

  it("lists the current branch, the others by last change and the default branch, without fetching", async () => {
    await show(at("feature/loan"));
    await openMenu();
    expect(names()).toEqual(["feature/loan", "design/login", "fix/search", "main"]);
    expect(entry("feature/loan").getAttribute("aria-checked")).toBe("true");
    expect(entry("main").textContent).toContain("3 to pull");
    expect(entry("fix/search").querySelector(".ws-menu-icon").textContent).toBe("cloud");
    expect(document.activeElement).toBe(entry("feature/loan"));
    expect(daemon.calls.every((c) => !c.input.fetch)).toBe(true);
  });

  it("opens another branch in this tab, or through the workspace when it shows no project yet", async () => {
    await show(at("feature/loan"));
    await openMenu();
    entry("main").click();
    expect(switched).toEqual([at("main")]);
    await openMenu();
    entry("design/login").click();
    expect(view.openFromMenu).toHaveBeenCalledWith("library-app", "design/login");
    await openMenu();
    entry("fix/search").click();
    expect(view.openFromMenu).toHaveBeenCalledWith("library-app", "fix/search");
  });

  it("keeps every action: find, New branch, Commit and Push", async () => {
    await show(at("feature/loan"));
    await openMenu();
    entry("Find one of 4 branches").click();
    expect(view.findBranch).toHaveBeenCalledWith("library-app");
    await openMenu();
    entry("New branch…").click();
    expect(view.openNewBranchFor).toHaveBeenCalledWith("library-app");
    await openMenu();
    entry("Commit 12 files…").click();
    expect(view.openCommit).toHaveBeenCalledWith("library-app", "feature/loan");
    await openMenu();
    entry("Push 2 commits…").click();
    expect(view.openPush).toHaveBeenCalledWith("library-app", "feature/loan", false);
  });

  it("offers to push a branch that is gone from origin again, even while files are uncommitted", async () => {
    Object.assign(repo.branches[1], { gone: true, remote: false });
    await show(at("feature/loan"));
    await openMenu();
    expect(entry("Push to origin again…").disabled).toBe(false);
    expect(entry("Push 2 commits…")).toBeUndefined();
  });

  it("disables Commit and Push on the default branch and Escape closes the menu to the trigger", async () => {
    await show(at("main"));
    await openMenu();
    expect(entry("Commit…").disabled).toBe(true);
    expect(entry("Push…").disabled).toBe(true);
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe($("#ws-branch-trigger"));
  });

  it("walks the entries with the arrow keys, Home and End", async () => {
    await show(at("feature/loan"));
    await openMenu();
    const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    press("ArrowDown");
    expect(document.activeElement).toBe(entry("design/login"));
    press("End");
    expect(document.activeElement).toBe(entry("Push 2 commits…"));
    press("Home");
    expect(document.activeElement).toBe(entry("feature/loan"));
    press("ArrowUp");
    expect(document.activeElement).toBe(entry("Push 2 commits…"));
  });

  it("lists every branch of a checkout outside the workspace and offers New branch", async () => {
    daemon.state.repos.push({ repo: "/home/me/code/cafe", name: "cafe", kind: "external", url: null, default_branch: "main", branches: [branch("menu", { worktree: "/home/me/code/cafe", projects: [project("/home/me/code/cafe")] }), branch("main")] });
    await show("/home/me/code/cafe/design");
    await openMenu();
    expect(names()).toEqual(["menu", "main"]);
    expect(entry("Show in workspace")).toBeUndefined();
    entry("New branch…").click();
    expect(view.openNewBranchFor).toHaveBeenCalledWith("/home/me/code/cafe");
  });

  it("stays and says what is wrong when the repository cannot be read, also after one timeout", async () => {
    await show(at("feature/loan"));
    repo.broken = "git timed out after 10 s\nmore";
    await openMenu();
    expect($("#ws-branch-picker").hidden).toBe(false);
    expect(isOpen()).toBe(true);
    expect(menu().querySelector("[role=alert]").textContent).toContain("git timed out after 10 s");
    expect(names()).toContain("feature/loan");
    delete repo.broken;
    entry("Try again").click();
    await flush();
    expect(menu().querySelector("[role=alert]")).toBeNull();
  });

  it("does not open for a branch that was left while it was being read", async () => {
    await show(at("feature/loan"));
    let release;
    const base = daemon.fetchStub;
    vi.stubGlobal("fetch", async (url, init) => {
      if (JSON.parse(init.body).repo) await new Promise((r) => (release = r));
      return base(url, init);
    });
    await openMenu();
    void opened.setProject("/home/me/notes/design");
    release();
    await flush();
    expect(isOpen()).toBe(false);
  });

  it("keeps an open menu and its focus when the branch changes by itself", async () => {
    await show(at("feature/loan"));
    await openMenu();
    entry("design/login").focus();
    repo.branches[1].changes = 3;
    await opened.refreshRows();
    await flush();
    expect(isOpen()).toBe(true);
    expect(daemon.calls.filter((c) => c.name === "get_branch_diff").length).toBe(2);
    expect(entry("Commit 3 files…")).toBeTruthy();
    expect(document.activeElement).toBe(entry("design/login"));
  });
});

describe("with the native Popover API", () => {
  it("opens as an auto popover anchored to the trigger and closes on light dismiss without the trigger click reopening it", async () => {
    expect(menu().getAttribute("popover")).toBe("auto");
    opened.setProject(null);
    const pop = makeNativePopover(menu());
    let source = null;
    const showIt = menu().showPopover;
    menu().showPopover = (opts) => {
      source = opts?.source;
      showIt();
    };
    make();
    await show(at("main"));
    await openMenu();
    expect(pop.isOpen()).toBe(true);
    expect(source).toBe($("#ws-branch-trigger"));
    expect($("#ws-branch-trigger").getAttribute("aria-expanded")).toBe("true");
    // a press on the trigger light-dismisses, then its click must not open the menu again
    $("#ws-branch-trigger").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    pop.lightDismiss();
    $("#ws-branch-trigger").click();
    await flush();
    expect(pop.isOpen()).toBe(false);
    expect($("#ws-branch-trigger").getAttribute("aria-expanded")).toBe("false");
  });

  it("review 4: offers Find without a number when the repository cannot be read", async () => {
    repo.broken = "fatal: bad config";
    await show(at("feature/loan"));
    await openMenu();
    expect($("#ws-branch-menu").textContent).toContain("Find a branch…");
    expect($("#ws-branch-menu").textContent).not.toContain("0 branches");
  });
});

// jsdom fires no blur when the focused button is hidden, as a browser may not either: the tooltip must not depend on it.
describe("the branch button's tooltip after a keyboard switch", () => {
  let dispose;
  const tooltip = () => (document.querySelector("#chrome-tooltip").hidden ? null : document.querySelector("#chrome-tooltip span").textContent);

  async function pick(entryText) {
    await openMenu();
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    entry(entryText).click();
  }

  beforeEach(() => {
    dispose = initTooltips(document);
  });
  afterEach(() => dispose());

  it("shows the new branch, or closes, when the branch changes under it", async () => {
    await show(at("feature/loan"));
    await pick("main");
    expect(tooltip()).toBe("feature/loan, 12 files not committed");
    await show(at("main"));
    expect([null, "main"]).toContain(tooltip());
  });

  it("closes when the new project has no branch", async () => {
    await show(at("feature/loan"));
    await pick("main");
    expect(tooltip()).not.toBeNull();
    await show("/home/me/notes/design");
    expect(tooltip()).toBeNull();
  });
});
