// The pure rules of the workspace (CHR-1521, tag note chr-1514). Neutral sample data (public repository).
import { describe, it, expect } from "vitest";
import { changedCell, displayName, groupOf, partitionRepo, presenceText, sharedPrefix, stateOf, timeAgo, timeLabel } from "./workspace-list.js";

const NOW = new Date(2026, 11, 30, 15, 0, 0).getTime(); // a Wednesday
const at = (ms) => new Date(NOW - ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const row = (over = {}) => ({ repo: "library-app", branch: "feature/x", changed_at: at(HOUR), local: true, remote: true, worktree: "/w", uncommitted: 0, ahead: 0, behind: 0, projects: [{ dir: "design", project: "/w/design" }], changed: { screens: [], screen_count: 0 }, ...over });
const URL = "git@example.com:acme/library-app.git";
const text = (over, url = URL) => stateOf(row(over), url)?.text ?? null;

describe("state of a branch: first match wins", () => {
  it("uncommitted, gone, ahead, behind, only on origin, unknown ahead, pushed, not on origin", () => {
    expect(text({ uncommitted: 1, gone: true, ahead: 3 })).toBe("1 file not committed");
    expect(text({ uncommitted: 12 })).toBe("12 files not committed");
    expect(text({ gone: true, ahead: 3 })).toBe("No longer on origin");
    expect(text({ ahead: 2, behind: 4 })).toBe("2 commits to push");
    expect(text({ behind: 1 })).toBe("1 commit to pull");
    expect(text({ local: false, worktree: null, uncommitted: null, ahead: null, behind: null })).toBe("Only on origin");
    expect(text({ ahead: null })).toBeNull();
    expect(text({})).toBe("Pushed");
    expect(text({ remote: false })).toBe("Not on origin yet");
  });

  it("never claims Pushed for what could not be compared", () => {
    expect(text({ ahead: null, behind: null })).toBeNull();
    expect(text({ remote: false, ahead: null })).toBeNull();
    expect(text({ changed: null })).toBeNull(); // an unreadable worktree has no state text
  });

  it("has no push, pull or origin text without an origin", () => {
    for (const over of [{ gone: true }, { ahead: 2 }, { behind: 2 }, {}, { remote: false }]) expect(text(over, null)).toBeNull();
    expect(text({ uncommitted: 2 }, null)).toBe("2 files not committed");
  });
});

describe("changed cell", () => {
  const cell = (over) => changedCell(row(over));
  it("names the first two screens and counts the rest", () => {
    expect(cell({ changed: { screens: ["a", "b", "c"], screen_count: 8, components: 1, tokens: 2, use_cases: 1 } })).toEqual({ screens: "a, b", more: "6 more screens, 1 component, 2 tokens, 1 use case", moreScreens: 6 });
    expect(cell({ changed: { screens: ["a"], screen_count: 1 } })).toEqual({ screens: "a", more: "", moreScreens: 0 });
    expect(cell({ changed: { screens: [], screen_count: 0, patterns: 1, mockups: 2 } })).toEqual({ screens: "", more: "1 pattern, 2 mockups", moreScreens: 0 });
  });

  it("never reads unknown changes as nothing changed", () => {
    expect(cell({ worktree: null, changed: null, changed_pending: true })).toEqual({ note: "Reading changed screens…" });
    expect(cell({ worktree: null, changed: null })).toEqual({ note: "Not opened yet" });
    expect(cell({ changed: null })).toEqual({ note: "Changed files unknown" });
    expect(changedCell({ kind: "folder" })).toEqual({ note: "Changed files unknown" });
  });

  it("says No screens changed for an empty or code-only summary, also without a worktree", () => {
    expect(cell({})).toEqual({ note: "No screens changed" });
    expect(cell({ changed: { screens: [], screen_count: 0, other_files: 3 } })).toEqual({ note: "No screens changed" });
    expect(cell({ worktree: null, projects: [], uncommitted: null })).toEqual({ note: "No screens changed" });
  });

  it("says a branch with a worktree has no artisign project, never one without", () => {
    expect(cell({ projects: [] })).toEqual({ note: "No artisign project in this branch" });
    expect(cell({ worktree: null, projects: [], changed: null })).toEqual({ note: "Not opened yet" });
  });

  it("says Everything merged so far only for a clean default branch", () => {
    expect(cell({ default: true })).toEqual({ note: "Everything merged so far" });
    expect(cell({ default: true, worktree: null, uncommitted: null, projects: [] })).toEqual({ note: "Everything merged so far" });
    expect(cell({ default: true, ahead: 1 })).toEqual({ note: "No screens changed" });
    expect(cell({ default: true, uncommitted: 1 })).toEqual({ note: "No screens changed" });
    expect(cell({ default: true, changed: { screens: [], screen_count: 0, other_files: 1 } })).toEqual({ note: "No screens changed" });
    expect(cell({ default: true, changed: null })).toEqual({ note: "Changed files unknown" });
  });
});

describe("time", () => {
  it("reads as in the design", () => {
    expect(timeLabel(at(20_000), NOW)).toBe("Just now");
    expect(timeLabel(at(38 * MIN), NOW)).toBe("38 min ago");
    expect(timeLabel(at(2 * HOUR), NOW)).toBe("2 h ago");
    expect(timeLabel(new Date(2026, 11, 29, 17, 20).toISOString(), NOW)).toBe("Yesterday, 17:20");
    expect(timeLabel(at(2 * DAY), NOW)).toBe("2 days ago");
    expect(timeLabel(at(9 * DAY), NOW)).toBe("9 days ago");
    expect(timeLabel(at(21 * DAY), NOW)).toBe("3 weeks ago");
    expect(timeLabel(at(65 * DAY), NOW)).toBe("2 months ago");
    expect(timeLabel(null, NOW)).toBe("");
  });

  it("reads shorter for a sidebar row", () => {
    expect(timeAgo(at(3 * HOUR), NOW)).toBe("3 h ago");
    expect(timeAgo(at(DAY), NOW)).toBe("yesterday");
    expect(timeAgo(at(9 * DAY), NOW)).toBe("last week");
  });

  it("groups up to 14 days", () => {
    expect(groupOf(at(HOUR), NOW)).toBe("Today");
    expect(groupOf(at(DAY), NOW)).toBe("Yesterday");
    expect(groupOf(at(2 * DAY), NOW)).toBe("Earlier this week");
    expect(groupOf(at(7 * DAY), NOW)).toBe("Last week");
    expect(groupOf(at(15 * DAY), NOW)).toBeNull();
    expect(groupOf(null, NOW)).toBeNull();
  });
});

describe("older branches", () => {
  const b = (branch, over = {}) => row({ branch, changed_at: at(30 * DAY), ...over });
  const split = (rows, present = new Set()) => {
    const { upper, older } = partitionRepo(rows, { now: NOW, present });
    return { upper: upper.map((r) => r.branch), older: older.map((r) => r.branch) };
  };

  it("collapses old and unknown times, keeps work in progress, puts the default branch last", () => {
    const rows = [
      b("main", { default: true }),
      b("fresh", { changed_at: at(DAY) }),
      b("dirty", { uncommitted: 2 }),
      b("topush", { ahead: 1 }),
      b("watched"),
      b("gone", { gone: true, ahead: 2 }),
      b("stale"),
      b("unknown", { changed_at: null }),
      b("newdirty", { changed_at: null, uncommitted: 1 }),
    ];
    expect(split(rows, new Set(["watched"]))).toEqual({ upper: ["fresh", "dirty", "topush", "watched", "newdirty", "main"], older: ["gone", "stale", "unknown"] });
  });
});

describe("shared prefix", () => {
  it("is the one most branches of the repository share, the default branch aside", () => {
    expect(sharedPrefix(["main", "marlow/a", "marlow/b"], "main")).toBe("marlow/");
    expect(sharedPrefix(["main", "marlow/a", "design/b", "fix/c"], "main")).toBe("");
    expect(sharedPrefix(["main", "marlow/a"], "main")).toBe(""); // one branch shares nothing
    expect(displayName("marlow/a", "marlow/")).toBe("a");
    expect(displayName("design/b", "marlow/")).toBe("design/b");
  });
});

describe("presence text: only what agents do now", () => {
  const agent = (name, variant, active = true) => ({ name, variant, active, client: "" });
  it("names one agent and counts several", () => {
    expect(presenceText([agent("Dex", "writing")])).toBe("Dex is writing");
    expect(presenceText([agent("Coda", "reading")])).toBe("Coda is reading");
    expect(presenceText([agent("Agent", "present", false)])).toBe("Agent is idle");
    expect(presenceText([agent("Dex", "writing"), agent("Dex", "writing"), agent("Mira", "failed")])).toBe("2 agents are writing, 1 more is here");
    expect(presenceText([agent("A", "reading"), agent("B", "reading")])).toBe("2 agents are here");
    expect(presenceText([])).toBe("");
  });
});
