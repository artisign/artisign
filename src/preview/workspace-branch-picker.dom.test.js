// @vitest-environment jsdom
//
// CHR-1412 — the branch picker in the top bar (design `app-shell-worktree`, `app-shell-branch-menu`).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { makeNativePopover } from "./dialog-stub.test-helper.js";
import { createBranchPicker } from "./workspace-branch-picker.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const $ = (sel) => document.querySelector(sel);
const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};
const json = (body) => ({ ok: true, status: 200, statusText: "ok", json: async () => body });

const wt = (branch, extra = {}) => ({ branch, path: `/srv/ws/app/${branch.replace("/", "%2F")}`, dirty: false, changes: 0, ahead: 0, behind: 0, projects: [{ dir: "design", project: `/srv/ws/app/${branch.replace("/", "%2F")}/design`, open: false }], ...extra });
const repo = { repo: "app", url: "u", default_branch: "main", last_fetched_at: null, worktrees: [wt("main", { behind: 3 }), wt("feature/x", { dirty: true, changes: 4, ahead: 2 }), wt("design/y", { projects: [] })], branches: [] };

let view;
let current = repo; // what the fake daemon answers; a test changes the worktree under the picker
let switched;
let picker;

beforeEach(() => {
  document.body.innerHTML = bodyHtml;
  vi.stubGlobal("fetch", async (url, init) => {
    expect(String(url)).toBe("/api/tools/list_repos");
    JSON.parse(init.body);
    return json({ workspace_root: "/srv/ws", repos: [current], warnings: [] });
  });
  switched = [];
  current = structuredClone(repo);
  view = { showBranch: vi.fn(), openNewBranchFor: vi.fn(), openCommit: vi.fn(), openPush: vi.fn() };
  picker = createBranchPicker({ rootEl: $("#ws-branch-picker"), triggerEl: $("#ws-branch-trigger"), labelEl: $("#ws-branch-label"), dirtyEl: $("#ws-branch-dirty"), menuEl: $("#ws-branch-menu"), switchProject: async (dir) => void switched.push(dir), view });
});
afterEach(() => vi.unstubAllGlobals());

describe("branch picker", () => {
  it("is hidden for a project outside the workspace", async () => {
    await picker.sync("/home/me/notes/design");
    expect($("#ws-branch-picker").hidden).toBe(true);
  });

  it("shows the branch of a project in a worktree, with a dot when the worktree has changes", async () => {
    await picker.sync("/srv/ws/app/feature%2Fx/design");
    expect($("#ws-branch-picker").hidden).toBe(false);
    expect($("#ws-branch-label").textContent).toBe("feature/x");
    expect($("#ws-branch-dirty").hidden).toBe(false);
    await picker.sync("/srv/ws/app/main/design");
    expect($("#ws-branch-dirty").hidden).toBe(true);
  });

  it("names the repository for the project button, a checkout outside the workspace by its folder name", async () => {
    const owners = [];
    const own = createBranchPicker({ rootEl: $("#ws-branch-picker"), triggerEl: $("#ws-branch-trigger"), labelEl: $("#ws-branch-label"), dirtyEl: $("#ws-branch-dirty"), menuEl: $("#ws-branch-menu"), switchProject: async () => {}, view, onOwner: (name) => owners.push(name) });
    vi.stubGlobal("fetch", async () => json({ workspace_root: "/srv/ws", repos: [{ ...repo, repo: "/home/me/code/cafe-website", kind: "external", name: "cafe-website", worktrees: [{ ...wt("main"), path: "/home/me/code/cafe-website" }] }] }));
    await own.sync("/home/me/code/cafe-website/design");
    expect(owners.at(-1)).toBe("cafe-website");
  });

  it("lists the open branches, switches to another branch's project and keeps no-project branches for the workspace", async () => {
    await picker.sync("/srv/ws/app/feature%2Fx/design");
    $("#ws-branch-trigger").click();
    await flush();
    const rows = [...document.querySelectorAll("#ws-branch-menu [role=menuitemradio]")];
    expect(rows.map((r) => r.querySelector("span:not(.icon)").textContent)).toEqual(["main", "design/y", "feature/x"]);
    expect(rows.find((r) => r.getAttribute("aria-checked") === "true").textContent).toContain("feature/x");
    expect(rows[0].textContent).toContain("default · 3 to pull");
    expect(rows[1].textContent).toContain("no project");
    rows[0].click();
    expect(switched).toEqual(["/srv/ws/app/main/design"]);
    $("#ws-branch-trigger").click();
    await flush();
    [...document.querySelectorAll("#ws-branch-menu [role=menuitemradio]")][1].click();
    expect(view.showBranch).toHaveBeenCalledWith("app", "design/y");
  });

  it("offers New branch, Commit (with changes), Push (with commits) and Show in workspace", async () => {
    await picker.sync("/srv/ws/app/feature%2Fx/design");
    $("#ws-branch-trigger").click();
    await flush();
    const item = (text) => [...document.querySelectorAll("#ws-branch-menu .ws-menu-item")].find((el) => el.textContent.includes(text));
    expect(item("Commit changes…").textContent).toContain("4 changes");
    expect(item("Push 2 commits…").disabled).toBe(false);
    item("Commit changes…").click();
    expect(view.openCommit).toHaveBeenCalledWith("app", "feature/x");
    $("#ws-branch-trigger").click();
    await flush();
    item("New branch…").click();
    expect(view.openNewBranchFor).toHaveBeenCalledWith("app");
    $("#ws-branch-trigger").click();
    await flush();
    item("Show in workspace").click();
    expect(view.showBranch).toHaveBeenCalledWith("app", "feature/x");
  });

  it("disables Commit and Push on a clean, pushed branch, and Escape closes the menu to the trigger", async () => {
    await picker.sync("/srv/ws/app/main/design");
    $("#ws-branch-trigger").click();
    await flush();
    const items = [...document.querySelectorAll("#ws-branch-menu .ws-menu-item")];
    expect(items.find((el) => el.textContent.includes("Commit changes…")).disabled).toBe(true);
    expect(items.find((el) => el.textContent.includes("Push")).disabled).toBe(true);
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect($("#ws-branch-menu").hidden).toBe(true);
    expect(document.activeElement).toBe($("#ws-branch-trigger"));
  });
});

describe("the uncommitted-changes dot stays current", () => {
  it("is cleared by resync after a commit made from the menu or the Open view", async () => {
    await picker.sync("/srv/ws/app/feature%2Fx/design");
    expect($("#ws-branch-dirty").hidden).toBe(false);
    const w = current.worktrees.find((x) => x.branch === "feature/x");
    w.dirty = false;
    w.changes = 0;
    await picker.resync();
    expect($("#ws-branch-dirty").hidden).toBe(true);
  });

  it("is set by a file-change event, debounced into one lookup", async () => {
    vi.useFakeTimers();
    try {
      await picker.sync("/srv/ws/app/main/design");
      expect($("#ws-branch-dirty").hidden).toBe(true);
      current.worktrees.find((x) => x.branch === "main").dirty = true;
      let calls = 0;
      const base = globalThis.fetch;
      vi.stubGlobal("fetch", async (...args) => (calls++, base(...args)));
      picker.scheduleResync();
      picker.scheduleResync();
      picker.scheduleResync();
      await vi.advanceTimersByTimeAsync(600);
      expect(calls).toBe(1);
      expect($("#ws-branch-dirty").hidden).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("with the native Popover API", () => {
  it("opens as an auto popover anchored to the trigger and closes on light dismiss without the trigger click reopening it", async () => {
    const menu = $("#ws-branch-menu");
    expect(menu.getAttribute("popover")).toBe("auto");
    const pop = makeNativePopover(menu);
    let source = null;
    const show = menu.showPopover;
    menu.showPopover = (opts) => {
      source = opts?.source;
      show();
    };
    const p = createBranchPicker({ rootEl: $("#ws-branch-picker"), triggerEl: $("#ws-branch-trigger"), labelEl: $("#ws-branch-label"), dirtyEl: $("#ws-branch-dirty"), menuEl: menu, switchProject: async () => {}, view });
    await p.sync("/srv/ws/app/main/design");
    $("#ws-branch-trigger").click();
    await flush();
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
});

describe("a resync of the same project (an agent writes into it) leaves the menu alone", () => {
  const menuOpen = () => !$("#ws-branch-menu").hidden;

  it("keeps an open menu open and refreshes the dot", async () => {
    vi.useFakeTimers();
    try {
      await picker.sync("/srv/ws/app/main/design");
      $("#ws-branch-trigger").click();
      await vi.advanceTimersByTimeAsync(10);
      expect(menuOpen()).toBe(true);
      current.worktrees.find((x) => x.branch === "main").dirty = true;
      picker.scheduleResync();
      await vi.advanceTimersByTimeAsync(600);
      expect(menuOpen()).toBe(true);
      expect($("#ws-branch-trigger").getAttribute("aria-expanded")).toBe("true");
      expect($("#ws-branch-dirty").hidden).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still opens when the resync fires while the menu waits for list_repos", async () => {
    await picker.sync("/srv/ws/app/main/design");
    let release;
    const gate = new Promise((r) => (release = r));
    const base = globalThis.fetch;
    let held = false;
    vi.stubGlobal("fetch", async (url, init) => {
      if (!held && JSON.parse(init.body).repo) {
        held = true;
        await gate; // the open's own lookup
      }
      return base(url, init);
    });
    $("#ws-branch-trigger").click();
    await flush();
    await picker.resync(); // the SSE-driven lookup finishes first
    release();
    await flush();
    expect(menuOpen()).toBe(true);
    expect(document.querySelectorAll("#ws-branch-menu .ws-menu-item").length).toBeGreaterThan(0);
  });

  it("a failed lookup of the same project keeps the picker", async () => {
    await picker.sync("/srv/ws/app/main/design");
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 500, statusText: "x", json: async () => ({ code: "io_error", message: "busy" }) }));
    await picker.resync();
    expect($("#ws-branch-picker").hidden).toBe(false);
    expect($("#ws-branch-label").textContent).toBe("main");
  });

  it("a different project closes an open menu and cancels a pending open", async () => {
    await picker.sync("/srv/ws/app/main/design");
    $("#ws-branch-trigger").click();
    await flush();
    expect(menuOpen()).toBe(true);
    await picker.sync("/srv/ws/app/feature%2Fx/design");
    expect(menuOpen()).toBe(false);
    expect($("#ws-branch-label").textContent).toBe("feature/x");

    let release;
    const gate = new Promise((r) => (release = r));
    const base = globalThis.fetch;
    let held = false;
    vi.stubGlobal("fetch", async (url, init) => {
      if (!held && JSON.parse(init.body).repo) {
        held = true;
        await gate;
      }
      return base(url, init);
    });
    $("#ws-branch-trigger").click();
    await flush();
    await picker.sync("/srv/ws/app/main/design");
    release();
    await flush();
    expect(menuOpen()).toBe(false);
  });
});
