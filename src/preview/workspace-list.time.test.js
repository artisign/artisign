// CHR-1533 — the one-line time of a sidebar row (design `ws-repo-row`).
import { describe, it, expect } from "vitest";
import { sidebarTime } from "./workspace-list.js";

const now = new Date(2026, 5, 15, 12).getTime();
const ago = (ms) => new Date(now - ms).toISOString();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

describe("sidebarTime", () => {
  it.each([
    [10_000, "Just now", "now"],
    [5 * MIN, "5 min ago", "5 min"],
    [3 * 60 * MIN, "3 h ago", "3 h"],
    [DAY, "Yesterday", "1 d"],
    [40 * DAY, "Last month", "40 d"],
  ])("says %i ms ago", (ms, long, short) => {
    expect(sidebarTime(ago(ms), now)).toEqual({ long, short });
  });

  it("is empty when the time is unknown", () => {
    expect(sidebarTime(null, now)).toEqual({ long: "", short: "" });
  });
});
