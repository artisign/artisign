// @vitest-environment jsdom
//
// CHR-1526 — the Changed tab of the left card, its footer and the chip beside the frame's name (design `app-shell-worktree` and states).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createChangesCard } from "./opened-changes-card.js";

const NOW = Date.parse("2026-03-10T12:00:00Z");
const item = (kind, name, status = "modified", over = {}) => ({ project: "design", kind, name, status, changed_at: new Date(NOW - 10_000).toISOString(), ...over });
const data = (items, over = {}) => ({ branch: "feature/loan", base: "abc", uncommitted_files: 0, ahead: 0, behind: 0, items, other_files: 0, truncated: false, warnings: [], ...over });

const state = (compare, over = {}) => ({
  root: "/w/design",
  owner: { repo: "app", branch: "feature/loan", dir: "design", worktree: "/w" },
  repo: { default_branch: "main", url: "git@host:a/b.git" },
  row: { branch: "feature/loan", worktree: "/w", local: true, remote: true, ahead: 0, behind: 0, uncommitted: 0 },
  compare: { status: "ready", data: null, error: null, uncommitted: new Set(), ...compare },
  ...over,
});

let card, panel, foot, handlers;
const $ = (sel) => panel.querySelector(sel);
const rows = () => [...panel.querySelectorAll('[role="option"]')];
const show = (s, over = {}) => card.update(s, { selected: null, screenCount: 14, now: NOW, ...over });

beforeEach(() => {
  document.body.innerHTML = '<div id="panel"></div><div id="foot"></div>';
  panel = document.getElementById("panel");
  foot = document.getElementById("foot");
  handlers = { onSelect: vi.fn(), onReview: vi.fn(), onCommit: vi.fn(), onPush: vi.fn(), onShowAll: vi.fn(), onRetry: vi.fn() };
  card = createChangesCard({ panelEl: panel, footEl: foot, ...handlers });
});

describe("changed list", () => {
  it("lists the groups with chips, removed rows struck through and not selectable, and the other files", () => {
    show(state({ data: data([item("screen", "loan", "added"), item("component", "card"), item("screen", "old", "deleted")], { other_files: 3 }) }), { selected: "screen:loan" });
    expect([...panel.querySelectorAll(".opened-group-label")].map((n) => n.textContent)).toEqual(["Screens", "Design system", "Removed"]);
    expect(rows().map((r) => r.querySelector(".opened-row-name").textContent)).toEqual(["loan", "card", "old", "3 other files changed"]);
    expect(rows()[0].getAttribute("aria-selected")).toBe("true");
    expect(rows()[0].querySelector(".opened-chip").textContent).toBe("New");
    expect(rows()[2].getAttribute("aria-disabled")).toBe("true");
    rows()[2].click();
    expect(handlers.onSelect).not.toHaveBeenCalled();
    rows()[1].click();
    expect(handlers.onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "component", name: "card" }));
    rows()[3].click();
    expect(handlers.onReview).toHaveBeenCalled();
  });

  it("lists a changed mockup under Mockups with the icon of the mockup view", () => {
    show(state({ data: data([item("screen", "loan"), item("mockup", "fine-payment", "added")]) }));
    const groups = [...panel.querySelectorAll('[role="group"]')];
    expect(groups.map((g) => g.querySelector(".opened-group-label").textContent)).toEqual(["Screens", "Mockups"]);
    const row = groups[1].querySelector('[role="option"]');
    expect(row.querySelector(".opened-row-icon").textContent).toBe("view_column");
    expect(row.querySelector(".opened-row-name").textContent).toBe("fine-payment");
    row.click();
    expect(handlers.onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "mockup", name: "fine-payment" }));
  });

  it("walks the rows with the arrow keys and opens with Enter, and keeps the focused row across a rebuild", () => {
    show(state({ data: data([item("screen", "a"), item("screen", "b")]) }));
    rows()[0].focus();
    rows()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(rows()[1]);
    rows()[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(handlers.onSelect).toHaveBeenCalledWith(expect.objectContaining({ name: "b" }));
    show(state({ data: data([item("screen", "a"), item("screen", "b"), item("screen", "c")]) }));
    expect(document.activeElement.dataset.key).toBe("screen:b");
  });

  it("names the items of another project without listing them", () => {
    show(state({ data: data([item("screen", "a"), item("screen", "x", "added", { project: "website/design" })]) }));
    expect(panel.textContent).toContain("1 change in website/design");
    expect(rows()).toHaveLength(1);
  });

  it("shows loading with a busy bar and no live region", () => {
    show(state({ status: "loading" }));
    expect(panel.textContent).toContain("Comparing with main…");
    expect(panel.getAttribute("aria-busy")).toBe("true");
    expect(panel.querySelector("progress")).not.toBeNull();
    expect(panel.querySelector('[role="status"], [aria-live]')).toBeNull();
  });

  it("says that the changes cannot be read, never that nothing changed", () => {
    show(state({ status: "error", error: { code: "git_error", message: "fatal: bad object\nmore" } }));
    expect($('[role="alert"]').textContent).toContain("The changes can’t be read");
    expect($('[role="alert"]').textContent).toContain("fatal: bad object");
    expect(panel.textContent).not.toContain("Nothing changed");
    $("button").click();
    expect(handlers.onRetry).toHaveBeenCalledWith({ fetch: true });
    expect(foot.hidden).toBe(true);
  });

  it("shows the missing default branch as an error when the repository has an origin, keeping what is uncommitted", () => {
    show(state({ data: data([item("screen", "a")], { base: null, ahead: null, uncommitted_files: 1 }) }));
    expect($('[role="alert"]').textContent).toContain("origin/main");
    expect(rows()).toHaveLength(1);
  });

  it("lists uncommitted changes of a repository without an origin and says so", () => {
    show(state({ data: data([item("screen", "a")], { base: null, ahead: null, uncommitted_files: 1 }) }, { repo: { default_branch: "main", url: null } }));
    expect($('[role="alert"]')).toBeNull();
    expect(panel.textContent).toContain("no origin");
    expect(rows()).toHaveLength(1);
  });

  it("shows the two empty states with the way to all screens", () => {
    show(state({ data: data([]) }));
    expect(panel.textContent).toContain("Nothing changed yet");
    expect(panel.textContent).toContain("This branch is the same as main.");
    expect(foot.hidden).toBe(true);
    $("button").click();
    expect(handlers.onShowAll).toHaveBeenCalled();
    show(state({ data: data([], { other_files: 3 }) }));
    expect(panel.textContent).toContain("3 other files changed");
    expect(panel.textContent).toContain("No screen or other design item changed.");
    expect($("button").textContent).toBe("Show all 14 screens");
    expect(foot.hidden).toBe(false);
  });
});

describe("footer", () => {
  const buttons = () => [...foot.querySelectorAll("button")].map((b) => b.textContent);

  it("offers the next step and calls it", () => {
    show(state({ data: data([item("screen", "a")], { uncommitted_files: 12 }) }));
    expect(foot.textContent).toContain("12 files not committed");
    expect(buttons()).toEqual(["Review code", "Commit…"]);
    foot.querySelectorAll("button")[1].click();
    expect(handlers.onCommit).toHaveBeenCalled();
    show(state({ data: data([item("screen", "a")], { ahead: 5 }) }, { row: { worktree: "/w", local: true, remote: false, gone: true, ahead: 5, behind: null, uncommitted: 0 } }));
    expect(buttons()).toEqual(["Review code", "Push to origin again…"]);
    foot.querySelectorAll("button")[1].click();
    expect(handlers.onPush).toHaveBeenCalledWith({ gone: true });
  });

  it("on the default branch only says the state and what it is for", () => {
    show(state({}, { owner: { repo: "app", branch: "main", dir: "design", worktree: "/w" }, row: { default: true, worktree: "/w", local: true, remote: true, ahead: 0, behind: 3, uncommitted: 0 } }));
    expect(foot.textContent).toContain("3 commits to pull");
    expect(foot.textContent).toContain("Other branches are compared with this one.");
    expect(buttons()).toEqual([]);
  });
});
