// CHR-1526 — what an opened branch says about its changes (design tag note chr-1514, `app-shell-worktree`).
import { describe, it, expect } from "vitest";
import { changedModel, footerModel, chipText, screenPathNames, menuRows } from "./opened-branch-model.js";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const item = (kind, name, status = "modified", over = {}) => ({ project: "design", kind, name, status, changed_at: ago(60_000), ...over });
const diff = (items, over = {}) => ({ base: "abc", compared_to: "origin/main", uncommitted_files: 0, ahead: 0, behind: 0, items, other_files: 0, truncated: false, warnings: [], ...over });

describe("changedModel", () => {
  it("groups Screens, Mockups, Design system, Use cases and Removed, counts rows and leaves other files out of the count", () => {
    const m = changedModel(diff([item("use_case", "send-reminder"), item("screen", "gone", "deleted"), item("token", "color.a"), item("token", "color.b"), item("component", "card", "added"), item("mockup", "flow-a", "added"), item("screen", "home")], { other_files: 3 }), { dir: "design" });
    expect(m.groups.map((g) => [g.label, g.rows.map((r) => `${r.name}:${r.status}`)])).toEqual([
      ["Screens", ["home:modified"]],
      ["Mockups", ["flow-a:added"]],
      ["Design system", ["card:added", "2 tokens:modified"]],
      ["Use cases", ["send-reminder:modified"]],
      ["Removed", ["gone:deleted"]],
    ]);
    expect(m.count).toBe(6);
    expect(m.otherFiles).toBe(3);
  });

  it("puts uncommitted screens first, newest first, then the others by name", () => {
    const items = [item("screen", "b", "modified", { changed_at: ago(1000) }), item("screen", "z", "modified", { changed_at: ago(5000) }), item("screen", "y", "modified", { changed_at: ago(2000) }), item("screen", "a", "modified", { changed_at: ago(9_000_000) })];
    const m = changedModel(diff(items), { dir: "design", uncommitted: new Set(["screen:z", "screen:y"]) });
    expect(m.groups[0].rows.map((r) => r.name)).toEqual(["y", "z", "a", "b"]);
  });

  const shape = (items, options = {}) => changedModel(diff(items), { dir: "design", ...options }).groups.map((g) => [g.label, g.rows.map((r) => r.name)]);

  it("lists only Mockups for a branch that changed only mockups", () => {
    expect(shape([item("mockup", "b"), item("mockup", "a", "added")])).toEqual([["Mockups", ["a", "b"]]]);
  });

  it("lists only Screens for a branch that changed only screens", () => {
    expect(shape([item("screen", "b"), item("screen", "a", "added")])).toEqual([["Screens", ["a", "b"]]]);
  });

  it("orders each of Screens and Mockups for itself, uncommitted first, and keeps a removed mockup under Removed", () => {
    const items = [item("mockup", "a"), item("screen", "b"), item("mockup", "z", "added"), item("screen", "y"), item("mockup", "gone", "deleted")];
    expect(shape(items, { uncommitted: new Set(["screen:y", "mockup:z"]) })).toEqual([
      ["Screens", ["y", "b"]],
      ["Mockups", ["z", "a"]],
      ["Removed", ["gone"]],
    ]);
    expect(changedModel(diff(items), { dir: "design" }).count).toBe(5);
  });

  it("keeps the items of other projects out of the list and names them by project", () => {
    const m = changedModel(diff([item("screen", "home"), item("screen", "x", "added", { project: "website/design" }), item("screen", "y", "added", { project: "website/design" })]), { dir: "design" });
    expect(m.count).toBe(1);
    expect(m.elsewhere).toEqual([{ dir: "website/design", count: 2 }]);
    expect(m.empty).toBeNull();
  });

  it("says which empty state applies, and none when nothing can be told", () => {
    expect(changedModel(diff([]), { dir: "design" }).empty).toBe("same");
    expect(changedModel(diff([], { other_files: 2 }), { dir: "design" }).empty).toBe("outside");
    // Without a base only uncommitted work was compared: nothing says that the branch is the same as main.
    expect(changedModel(diff([], { base: null, compared_to: null }), { dir: "design" }).empty).toBeNull();
  });
});

describe("screenPathNames", () => {
  it("maps uncommitted paths of this project to screens and mockups", () => {
    const paths = [{ path: "design/screens/a.html" }, { path: "design/screens/b.meta.json" }, { path: "design/mockups/m/one.html" }, { path: "other/screens/c.html" }, { path: "design/flows.json" }];
    expect([...screenPathNames(paths, "design")]).toEqual(["screen:a", "screen:b", "mockup:m"]);
    expect([...screenPathNames([{ path: "screens/a.html" }], ".")]).toEqual(["screen:a"]);
  });
});

describe("chipText", () => {
  it("names the status and the time, and only the status without a time", () => {
    expect(chipText({ status: "modified", changed_at: ago(10_000) }, NOW)).toBe("Edited just now");
    expect(chipText({ status: "added", changed_at: ago(180_000) }, NOW)).toBe("New 3 min ago");
    expect(chipText({ status: "modified", changed_at: null }, NOW)).toBe("Edited");
  });
});

describe("footerModel", () => {
  const row = (over = {}) => ({ worktree: "/w", local: true, remote: true, ahead: 0, behind: 0, uncommitted: 0, changed: {}, ...over });
  const state = (rowOver, compareOver, url = "u") => ({ row: row(rowOver), repo: { url }, compare: compareOver === null ? { status: "loading", data: null } : { status: "ready", data: diff([item("screen", "a")], compareOver) } });
  const act = (s) => footerModel(s)?.actions;

  it("offers Commit while files are uncommitted, else Push, else nothing", () => {
    expect(footerModel(state({}, { uncommitted_files: 12, ahead: 2 })).state.text).toBe("12 files not committed");
    expect(act(state({}, { uncommitted_files: 12, ahead: 2 }))).toEqual(["review", "commit"]);
    expect(footerModel(state({}, { ahead: 2 })).state.text).toBe("2 commits to push");
    expect(act(state({}, { ahead: 2 }))).toEqual(["review", "push"]);
    expect(footerModel(state({}, {})).state.text).toBe("Everything pushed");
    expect(act(state({}, {}))).toEqual(["review"]);
  });

  it("offers to push a branch that is gone from origin again, without a number", () => {
    const f = footerModel(state({ gone: true, remote: false }, { ahead: 5, behind: null }));
    expect(f.state.text).toBe("No longer on origin");
    expect(f.actions).toEqual(["review", "push-again"]);
    expect(act(state({ gone: true, remote: false }, { uncommitted_files: 1, behind: null }))).toEqual(["review", "commit"]);
  });

  it("has no footer for a branch that is the same as main, and no push without an origin", () => {
    expect(footerModel({ row: row(), repo: { url: "u" }, compare: { status: "ready", data: diff([]) } })).toBeNull();
    expect(act(state({}, { ahead: 2 }, null))).toEqual(["review"]);
    expect(footerModel(state({}, {}, null)).state).toBeNull();
  });

  it("knows the state from the branch list while the comparison runs, and shows none after it failed", () => {
    expect(footerModel(state({ uncommitted: 3 }, null)).state.text).toBe("3 files not committed");
    expect(footerModel({ row: row({ uncommitted: 3 }), repo: { url: "u" }, compare: { status: "error", data: null } })).toBeNull();
  });
});

describe("menuRows", () => {
  const r = (branch, over = {}) => ({ repo: "app", branch, changed_at: ago(60_000), local: true, remote: true, ahead: 0, behind: 0, uncommitted: 0, worktree: "/w", projects: [], ...over });

  it("lists the current branch, up to four others by last change, and the default branch", () => {
    const rows = [r("feature/a", { changed_at: ago(1000) }), r("feature/b"), r("feature/c"), r("feature/d"), r("feature/e"), r("feature/f", { changed_at: null }), r("main", { default: true, behind: 3 }), r("feature/x")];
    const out = menuRows(rows, "feature/x", NOW);
    expect(out.map((o) => o.name)).toEqual(["x", "a", "b", "c", "d", "main"]);
    expect(out[0]).toMatchObject({ current: true, hint: "" });
    expect(out.at(-1).hint).toBe("3 to pull");
    expect(out[1].full).toBe("feature/a");
    expect(menuRows([r("x", { local: false }), r("y", { changed_at: ago(86_400_000) })], "y", NOW)[1].icon).toBe("cloud");
  });
});
