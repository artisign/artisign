// The pure rules of the workspace (CHR-1521, design tag note chr-1514): what a branch row says (state, changed screens,
// time), how rows are grouped, which branches count as older and how names are shortened. No DOM, no fetch, no clock of its own.

import { agentClause } from "./workspace-agents.js";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** A branch whose last change is older than this is "older" and no longer listed under Recently changed. */
export const RECENT_MS = 14 * DAY;

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Whole calendar days between `iso` and `now` in local time (0 = today). */
function daysAgo(iso, now) {
  const day = (ms) => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY;
  };
  return day(now) - day(Date.parse(iso));
}

const pad = (n) => String(n).padStart(2, "0");

/** The time of a row: "Just now", "38 min ago", "2 h ago", "Yesterday, 17:20", "3 weeks ago". Empty when unknown. */
export function timeLabel(iso, now) {
  if (!iso) return "";
  const diff = Math.max(0, now - Date.parse(iso));
  if (diff < MINUTE) return "Just now";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  const days = daysAgo(iso, now);
  if (days <= 0) return `${Math.floor(diff / HOUR)} h ago`;
  if (days === 1) {
    const d = new Date(iso);
    return `Yesterday, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
}

/** The shorter form of a sidebar row: "just now", "3 h ago", "yesterday", "last week". Empty when unknown. */
export function timeAgo(iso, now) {
  if (!iso) return "";
  const days = daysAgo(iso, now);
  if (days === 1) return "yesterday";
  if (days >= 7 && days < 14) return "last week";
  return timeLabel(iso, now).replace("Just", "just");
}

/** The time of a sidebar row, one line: "Just now", "3 h ago", "Yesterday", "Last week", "Last month"; `short` for a narrow window: "now", "3 h", "8 d". Empty when unknown. */
export function sidebarTime(iso, now) {
  if (!iso) return { long: "", short: "" };
  const days = daysAgo(iso, now);
  const diff = Math.max(0, now - Date.parse(iso));
  const ago = days >= 30 && days < 60 ? "last month" : timeAgo(iso, now);
  const long = ago.charAt(0).toUpperCase() + ago.slice(1);
  if (diff < MINUTE) return { long, short: "now" };
  if (diff < HOUR) return { long, short: `${Math.floor(diff / MINUTE)} min` };
  if (days <= 0) return { long, short: `${Math.floor(diff / HOUR)} h` };
  return { long, short: days < 60 ? `${days} d` : `${Math.floor(days / 30)} mo` };
}

/** The heading a row of Recently changed stands under, or null when it is more than 14 days old or has no time. */
export function groupOf(iso, now) {
  if (!iso || now - Date.parse(iso) > RECENT_MS) return null;
  const days = daysAgo(iso, now);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  const sinceMonday = (new Date(now).getDay() + 6) % 7;
  return days <= sinceMonday ? "Earlier this week" : "Last week";
}

/**
 * The one state text of a branch, first match wins (tag note chr-1514). Null when there is nothing artisign can say: what
 * could not be compared is never "Pushed".
 * @param {any} row a `BranchChange`
 * @param {string | null} url the repository's origin; without one the push, pull and origin texts do not apply
 * @returns {{ variant: string, text: string } | null}
 */
export function stateOf(row, url) {
  if (row.worktree && row.changed === null) return null;
  if (row.uncommitted > 0) return { variant: "uncommitted", text: `${count(row.uncommitted, "file")} not committed` };
  if (url === null) return null;
  if (row.gone) return { variant: "gone", text: "No longer on origin" };
  if (row.ahead > 0) return { variant: "to-push", text: `${count(row.ahead, "commit")} to push` };
  if (row.behind > 0) return { variant: "to-pull", text: `${count(row.behind, "commit")} to pull` };
  if (!row.local) return { variant: "origin-only", text: "Only on origin" };
  if (row.ahead === null) return null;
  return row.remote ? { variant: "pushed", text: "Pushed" } : { variant: "not-on-origin", text: "Not on origin yet" };
}

const OTHER_KINDS = [
  ["components", "component"],
  ["patterns", "pattern"],
  ["tokens", "token"],
  ["mockups", "mockup"],
  ["use_cases", "use case"],
];

/**
 * What the changed cell of a row says: the first two screen names with what else changed, or one note. Unknown changes are
 * never "nothing changed".
 * @returns {{ note: string } | { screens: string, more: string, moreScreens: number }}
 */
export function changedCell(row) {
  if (row.kind === "folder") return { note: "Changed files unknown" };
  const changed = row.changed;
  if (changed === null || changed === undefined) {
    if (row.worktree) return { note: "Changed files unknown" };
    return { note: row.changed_pending ? "Reading changed screens\u2026" : "Not opened yet" };
  }
  if (row.worktree && row.projects?.length === 0) return { note: "No artisign project in this branch" };
  const others = OTHER_KINDS.filter(([key]) => changed[key] > 0).map(([key, one]) => count(changed[key], one));
  const empty = changed.screen_count === 0 && others.length === 0;
  if (empty && row.default && !changed.other_files && !row.uncommitted && row.ahead === 0) return { note: "Everything merged so far" };
  if (empty) return { note: "No screens changed" };
  const names = changed.screens.slice(0, 2);
  const moreScreens = changed.screen_count - names.length;
  return { screens: names.join(", "), more: [moreScreens > 0 ? count(moreScreens, "more screen", "more screens") : null, ...others].filter(Boolean).join(", "), moreScreens: Math.max(0, moreScreens) };
}

/**
 * The branches of one repository in two parts. Upper: changed within 14 days or with work in progress (uncommitted files,
 * commits to push, an agent), the default branch last. Older: the rest. Both keep the order of the answer (newest first,
 * unknown times last).
 * @param {any[]} rows `BranchChange` of one repository
 * @param {{ now: number, present: Set<string> }} options `present`: branch names an agent is in
 */
export function partitionRepo(rows, { now, present }) {
  const upper = [];
  const older = [];
  let main = null;
  for (const row of rows) {
    if (row.default) {
      main = row;
      continue;
    }
    const fresh = row.changed_at !== null && now - Date.parse(row.changed_at) <= RECENT_MS;
    const busy = row.uncommitted > 0 || (row.ahead > 0 && !row.gone) || present.has(row.branch);
    (fresh || busy ? upper : older).push(row);
  }
  if (main) upper.push(main);
  return { upper, older };
}

/** The `x/` prefix that more than half of a repository's branches (and at least two) share, the default branch aside. */
export function sharedPrefix(names, defaultBranch) {
  const others = [...new Set(names)].filter((n) => n !== defaultBranch);
  const counts = new Map();
  for (const name of others) {
    const at = name.indexOf("/");
    if (at > 0) counts.set(name.slice(0, at + 1), (counts.get(name.slice(0, at + 1)) ?? 0) + 1);
  }
  for (const [prefix, n] of counts) if (n >= 2 && n > others.length / 2) return prefix;
  return "";
}

export const displayName = (branch, prefix) => (prefix && branch.startsWith(prefix) && branch.length > prefix.length ? branch.slice(prefix.length) : branch);

/**
 * What the agents of one branch do now: a sentence for one, a count for several. Never who made a change.
 * @param {import("./workspace-agents.js").AgentEntry[]} agents
 */
export function presenceText(agents) {
  if (agents.length === 0) return "";
  if (agents.length === 1) return agentClause(agents[0]);
  const writing = agents.filter((a) => a.active && a.variant === "writing");
  if (writing.length === 0) return `${agents.length} agents are here`;
  const rest = agents.length - writing.length;
  const lead = writing.length === 1 ? agentClause(writing[0]) : `${writing.length} agents are writing`;
  return rest > 0 ? `${lead}, ${rest} more ${rest === 1 ? "is" : "are"} here` : lead;
}

export const UNKNOWN_CHANGES = "Changed files unknown";
const STATUS_WORDS = { added: "new", modified: "edited", deleted: "removed" };

/**
 * What changed in each project of a branch, from `get_branch_diff {compare: "default"}`, and which one changed last. Unknown
 * is not empty: a cut answer or one without a base says nothing about any project, and "Nothing changed" needs a complete one
 * (other files belong to no project). Without the time of every change no project is named as changed last.
 * @param {{ base: string | null, truncated: boolean, other_files: number, warnings?: unknown[], items: { project: string, kind: string, name: string, status: string, changed_at: string | null }[] }} diff
 * @param {{ dir: string }[]} projects
 * @returns {Map<string, { text: string, last: boolean }>}
 */
export function projectNotes(diff, projects) {
  const notes = new Map();
  const cut = diff.base === null || diff.truncated;
  let newest = null;
  let timed = true;
  for (const { dir } of projects) {
    const items = cut ? [] : diff.items.filter((i) => i.project === dir);
    if (items.length === 0) {
      notes.set(dir, { text: cut || diff.other_files > 0 || diff.warnings?.length ? UNKNOWN_CHANGES : "Nothing changed", last: false });
      continue;
    }
    items.sort((a, b) => (b.changed_at ?? "").localeCompare(a.changed_at ?? "") || a.name.localeCompare(b.name));
    let text = `${items[0].name} ${STATUS_WORDS[items[0].status]}`;
    if (items.length > 1) {
      const screens = items.filter((i) => i.kind === "screen");
      const changed = { screens: screens.slice(0, 3).map((i) => i.name), screen_count: screens.length };
      for (const [key] of OTHER_KINDS) changed[key] = items.filter((i) => `${i.kind}s` === key).length;
      const cell = changedCell({ worktree: "-", projects: [{}], changed });
      text = [cell.screens, cell.more].filter(Boolean).join(", ");
    }
    notes.set(dir, { text, last: false });
    if (items.some((i) => i.changed_at === null)) timed = false;
    else if (!newest || items[0].changed_at > newest.at) newest = { dir, at: items[0].changed_at };
  }
  if (newest && timed) notes.get(newest.dir).last = true;
  return notes;
}
