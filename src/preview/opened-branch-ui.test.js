// @vitest-environment jsdom
//
// CHR-1526 — the project view of an opened branch: which tabs the card has, which screen it starts with, the chip.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { createOpenedBranchUi } from "./opened-branch-ui.js";
import { fakeDaemon, libraryApp, ROOT } from "./workspace-fake.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const $ = (sel) => document.querySelector(sel);
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const at = (b) => `${ROOT}/library-app/${b.replace("/", "%2F")}/design`;
const screen = (name, over = {}) => ({ project: "design", kind: "screen", name, status: "modified", changed_at: null, ...over });

let tab, selected, opened, ui, daemon, repo, moved;

beforeEach(() => {
  document.body.innerHTML = bodyHtml;
  repo = libraryApp();
  repo.branches[1].items = [screen("loan"), screen("fines", { status: "added" })];
  daemon = fakeDaemon({ repos: [repo] });
  vi.stubGlobal("fetch", daemon.fetchStub);
  tab = "screens";
  selected = null;
  opened = [];
  moved = [];
  ui = createOpenedBranchUi({
    titleEl: $("#nav-card-title"),
    headEl: $("#sidebar-screens .float-card-head"),
    tabsRowEl: $("#nav-tabs-row"),
    tabsEl: $("#nav-tabs"),
    changedTabEl: $("#nav-tab-changed"),
    changedCountEl: $("#nav-count-changed"),
    panelEl: $("#changed-panel"),
    footEl: $("#changed-foot"),
    app: {
      tab: () => tab,
      setTab: (next) => {
        tab = next;
        ui.render();
      },
      selected: () => selected,
      screenCount: () => 14,
      open: (row) => {
        moved.push(row.name);
      },
      select: (row) => {
        opened.push(row.name);
        selected = `${row.kind}:${row.name}`;
        ui.render();
      },
      review: vi.fn(),
      commit: vi.fn(),
      push: vi.fn(),
    },
  });
});
afterEach(() => {
  ui.setProject(null);
  vi.unstubAllGlobals();
});

async function show(dir, { boot = true } = {}) {
  ui.setProject(dir);
  if (boot) ui.booted();
  await flush();
}

describe("opened branch in the project view", () => {
  it("starts on the Changed tab with the first changed screen, under the title Changed since main", async () => {
    await show(at("feature/loan"));
    expect(tab).toBe("changed");
    expect($("#nav-card-title").textContent).toBe("Changed since main");
    expect($("#nav-tabs").parentElement.id).toBe("nav-tabs-row");
    expect($("#nav-count-changed").textContent).toBe("2");
    expect(opened).toEqual(["fines"]);
    expect(ui.chipEl.textContent).toBe("New");
  });

  it("starts with the first changed mockup when no screen changed", async () => {
    repo.branches[1].items = [screen("fine-payment", { kind: "mockup" })];
    await show(at("feature/loan"));
    expect(opened).toEqual(["fine-payment"]);
    expect(selected).toBe("mockup:fine-payment");
  });

  it("waits for the project's screens before it picks one", async () => {
    await show(at("feature/loan"), { boot: false });
    expect(opened).toEqual([]);
    ui.booted();
    expect(opened).toEqual(["fines"]);
  });

  it("moves nothing once the person chose something", async () => {
    ui.setProject(at("feature/loan"));
    ui.booted();
    ui.humanPicked();
    await flush();
    expect(opened).toEqual([]);
  });

  it("has no Changed tab on the default branch and puts the tabs back in the head", async () => {
    await show(at("feature/loan"));
    await show(at("main"));
    expect(tab).toBe("screens");
    expect($("#nav-tab-changed").hidden).toBe(true);
    expect($("#nav-card-title").hidden).toBe(true);
    expect($("#nav-tabs").parentElement.classList.contains("float-card-head")).toBe(true);
    expect($("#changed-foot").textContent).toContain("Other branches are compared with this one.");
    expect(ui.chipEl.hidden).toBe(true);
  });

  it("shows nothing of a branch for a project outside the workspace", async () => {
    await show("/home/me/notes/design");
    expect($("#nav-tab-changed").hidden).toBe(true);
    expect($("#changed-foot").hidden).toBe(true);
    expect($("#changed-panel").hidden).toBe(true);
  });

  it("1: picks the first changed screen without leaving the view it is on", async () => {
    await show(at("feature/loan"));
    expect(opened).toEqual(["fines"]);
    expect(moved).toEqual([]);
  });

  it("1: a view change after the boot counts as the person's choice", async () => {
    ui.setProject(at("feature/loan"));
    ui.booted();
    ui.viewChanged();
    await flush();
    expect(opened).toEqual([]);
  });

  it("6: keeps the Changed tab while Fetch and try again reads an unreadable repository", async () => {
    repo.broken = "fatal: bad config";
    daemon.fail.get_branch_diff = { status: 500, code: "git_error", message: "fatal: bad config" };
    await show(at("feature/loan"));
    expect(tab).toBe("changed");
    const tabs = [];
    const base = daemon.fetchStub;
    vi.stubGlobal("fetch", async (url, init) => {
      tabs.push(tab);
      return base(url, init);
    });
    $("#changed-panel button").click();
    await flush();
    expect(tabs.length).toBeGreaterThan(0);
    expect([...new Set(tabs), tab]).toEqual(["changed", "changed"]);
  });

  it("7: says why the fetch of Fetch and try again failed", async () => {
    daemon.fail.get_branch_diff = { status: 500, code: "git_error", message: "fatal: bad revision" };
    await show(at("feature/loan"));
    daemon.state.fetchFails = true;
    $("#changed-panel button").click();
    await flush();
    expect($("#changed-panel").textContent).toContain("fatal: unable to access origin");
  });

  it("12: says nothing about pushed or uncommitted once the repository cannot be read", async () => {
    repo.branches[1].changes = 0;
    repo.branches[1].ahead = 0;
    await show(at("feature/loan"));
    expect($("#changed-foot").textContent).toContain("Everything pushed");
    repo.broken = "git timed out";
    await ui.opened.refreshRows();
    await flush();
    expect($("#changed-foot").textContent).not.toContain("Everything pushed");
    expect($("#changed-foot").textContent).toContain("can’t be read");
  });

  it("review 3: shows no count when there is nothing to compare with", async () => {
    vi.stubGlobal("fetch", async (url, init) => {
      const res = await daemon.fetchStub(url, init);
      if (!String(url).endsWith("get_branch_diff") || !JSON.parse(init.body).compare) return res;
      const body = { ...(await res.json()), base: null, ahead: null };
      return { ok: true, status: 200, json: async () => body };
    });
    await show(at("feature/loan"));
    expect($("#changed-panel").textContent).toContain("can’t find origin/main");
    expect($("#nav-count-changed").textContent).toBe("");
  });

  it("review: a click on the workspace row of the open branch leads back to Changed", async () => {
    await show(at("feature/loan"));
    tab = "screens";
    ui.humanPicked();
    ui.showChanged();
    expect(tab).toBe("changed");
    await show(at("main"));
    ui.showChanged();
    expect(tab).toBe("screens");
  });

  it("review: ends git's message with a full stop before the next sentence", async () => {
    daemon.fail.get_branch_diff = { status: 500, code: "git_error", message: "fatal: bad config line 28 in file ./config" };
    await show(at("feature/loan"));
    expect($("#changed-panel").textContent).toContain("in file ./config. Screens and mockups keep working.");
  });

  it("review 3: takes the branch off the top bar even when switching the tab back throws", async () => {
    const seen = [];
    let broken = false;
    const other = createOpenedBranchUi({
      titleEl: $("#nav-card-title"),
      headEl: $("#sidebar-screens .float-card-head"),
      tabsRowEl: $("#nav-tabs-row"),
      tabsEl: $("#nav-tabs"),
      changedTabEl: $("#nav-tab-changed"),
      changedCountEl: $("#nav-count-changed"),
      panelEl: $("#changed-panel"),
      footEl: $("#changed-foot"),
      app: {
        tab: () => tab,
        setTab: (next) => {
          tab = next;
          if (broken) throw new Error("no screens");
        },
        selected: () => null,
        screenCount: () => 0,
        open: vi.fn(),
        select: vi.fn(),
        review: vi.fn(),
        commit: vi.fn(),
        push: vi.fn(),
      },
      picker: { update: (state) => seen.push(state.owner?.branch ?? null) },
    });
    other.setProject(at("feature/loan"));
    other.booted();
    await flush();
    expect(seen.at(-1)).toBe("feature/loan");
    broken = true;
    expect(() => other.setProject("/home/me/notes/design")).toThrow();
    expect(seen.at(-1)).toBeNull();
  });
});
