// What an opened branch says about its changes (CHR-1526, design tag note chr-1514: `app-shell-worktree` and
// `app-shell-branch-menu`): the rows of the Changed tab, the footer, the chip next to the frame's name and the rows of the
// branch menu. Pure: no DOM, no fetch, no clock of its own.

import { displayName, sharedPrefix, stateOf, timeLabel } from "./workspace-list.js";

/** How many branches the menu lists besides the current one and the default branch. */
const MENU_OTHERS = 4;

const STATUS_CHIP = { added: "New", modified: "Edited", deleted: "Removed" };
const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);

const inProject = (path, dir) => (dir === "." ? path : path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : null);

/**
 * The screens and mockups of the open project among changed paths, as `kind:name`.
 * @param {{ path: string }[]} entries @param {string} dir
 */
export function screenPathNames(entries, dir) {
  const names = new Set();
  for (const { path } of entries) {
    const rel = inProject(path, dir);
    if (rel === null) continue;
    const screen = /^screens\/(.+?)(?:\.meta\.json|\.html)$/.exec(rel);
    if (screen) names.add(`screen:${screen[1]}`);
    const mockup = /^mockups\/([^/]+)\//.exec(rel);
    if (mockup) names.add(`mockup:${mockup[1]}`);
  }
  return names;
}

const byName = (a, b) => a.name.localeCompare(b.name);
const newest = (a, b) => (b.changedAt ?? "").localeCompare(a.changedAt ?? "") || byName(a, b);

/** All changed tokens of the project are one row; it is New or Removed only when every one of them is. */
function tokenRow(tokens) {
  if (tokens.length === 0) return null;
  const status = tokens.every((t) => t.status === tokens[0].status) ? tokens[0].status : "modified";
  const unreadable = tokens.some((t) => t.name === "*");
  const changedAt = tokens.map((t) => t.changed_at ?? "").sort().at(-1) || null;
  return { key: "token", kind: "token", name: unreadable ? "tokens" : `${tokens.length} ${tokens.length === 1 ? "token" : "tokens"}`, status, changedAt };
}

/**
 * The Changed list from `get_branch_diff {compare: "default"}`, for the project at `dir`.
 * @param {any} data the compare answer
 * @param {{ dir: string, uncommitted?: Set<string> }} options `uncommitted`: `kind:name` of screens and mockups not committed
 */
export function changedModel(data, { dir, uncommitted = new Set() }) {
  const own = data.items.filter((i) => i.project === dir);
  const elsewhere = new Map();
  for (const i of data.items) if (i.project !== dir) elsewhere.set(i.project, (elsewhere.get(i.project) ?? 0) + 1);

  const row = (i) => ({ key: `${i.kind}:${i.name}`, kind: i.kind, name: i.name, status: i.status, changedAt: i.changed_at });
  const rows = own.filter((i) => i.kind !== "token").map(row);
  const tokens = tokenRow(own.filter((i) => i.kind === "token"));
  if (tokens) rows.push(tokens);

  const present = rows.filter((r) => r.status !== "deleted");
  // Screens and mockups order alike: not committed first, newest first, then the others by name.
  const views = (kind) => {
    const of = present.filter((r) => r.kind === kind);
    return [...of.filter((r) => uncommitted.has(r.key)).sort(newest), ...of.filter((r) => !uncommitted.has(r.key)).sort(byName)];
  };
  const system = ["component", "pattern", "token"].flatMap((kind) => present.filter((r) => r.kind === kind).sort(byName));
  const groups = [
    { id: "screens", label: "Screens", rows: views("screen") },
    { id: "mockups", label: "Mockups", rows: views("mockup") },
    { id: "system", label: "Design system", rows: system },
    { id: "usecases", label: "Use cases", rows: present.filter((r) => r.kind === "use_case").sort(byName) },
    { id: "removed", label: "Removed", rows: rows.filter((r) => r.status === "deleted").sort(byName) },
  ].filter((g) => g.rows.length > 0);

  // "The same as main" and "only other files" need a comparison with a base and a complete answer.
  const nothing = rows.length === 0 && elsewhere.size === 0 && !data.truncated && data.base !== null;
  return {
    groups,
    count: rows.length,
    elsewhere: [...elsewhere].map(([d, n]) => ({ dir: d, count: n })).sort((a, b) => a.dir.localeCompare(b.dir)),
    otherFiles: data.other_files,
    truncated: data.truncated,
    empty: !nothing ? null : data.other_files > 0 ? "outside" : "same",
  };
}

/** "Edited just now", "New 3 min ago"; without a time only the status. */
export function chipText(item, now) {
  const time = item.changed_at ?? item.changedAt;
  return time ? `${STATUS_CHIP[item.status]} ${lower(timeLabel(time, now))}` : STATUS_CHIP[item.status];
}

/**
 * The branch as the state rules read it: what the comparison knows is newer than the row of the branch list.
 * @param {any} row the `BranchChange` of the open branch, or null
 * @param {any} data the compare answer, or null
 */
export function branchNow(row, data) {
  if (!row && !data) return null;
  if (!data) return row;
  return {
    ...(row ?? { local: true, remote: false }),
    worktree: row?.worktree ?? "-",
    uncommitted: data.uncommitted_files,
    ahead: data.ahead,
    behind: data.behind,
    // `behind` is counted against origin/<branch>: a number means that the branch is on origin.
    remote: data.behind !== null || (row?.remote ?? false),
    changed: {},
  };
}

/** Whether the open branch is the repository's default branch: it is compared with nothing and has no Changed tab. */
export const isDefaultBranch = (state) => !!state.owner && (!!state.row?.default || (!!state.repo && state.repo.default_branch === state.owner.branch));

/** Whether the branch list could not be read: what it said before is no longer known to be true. */
export const isUnknown = (state) => !!(state.unreadable || state.failed);

/**
 * The footer of the Changed tab: the state and the one next step. Null when there is nothing to review, commit or push, or
 * when the changes could not be read.
 * @param {{ row: any, repo: any, compare: { status: string, data: any } }} state
 */
export function footerModel(state) {
  const { compare } = state;
  if (compare.status === "error") return null;
  const data = compare.status === "ready" ? compare.data : null;
  const now = branchNow(state.row, data);
  if (!now) return null;
  const url = state.repo?.url ?? null;
  const uncommitted = now.uncommitted ?? 0;
  const gone = !!now.gone && url !== null;
  if (data && data.base !== null && data.items.length === 0 && data.other_files === 0 && uncommitted === 0 && !(now.ahead > 0) && !gone) return null;
  const next = uncommitted > 0 ? "commit" : gone ? "push-again" : url !== null && now.ahead > 0 ? "push" : null;
  if (isUnknown(state)) return { state: null, actions: ["review"] };
  const found = stateOf(now, url);
  return {
    state: found?.variant === "pushed" ? { ...found, text: "Everything pushed" } : found,
    actions: ["review", ...(next ? [next] : [])],
  };
}

const ago = (iso, now) => timeLabel(iso, now).replace(/^Yesterday, .*/, "Yesterday");

/** The hint of the default branch: what it lacks or holds back, else when it changed. */
function defaultHint(row, now) {
  if (row.behind > 0) return `${row.behind} to pull`;
  if (row.ahead > 0) return `${row.ahead} to push`;
  if (row.uncommitted > 0) return `${row.uncommitted} not committed`;
  return ago(row.changed_at, now);
}

/**
 * The branches of the menu: the current one, up to four others by last change, and the default branch.
 * @param {any[]} rows `BranchChange` rows of one repository
 * @param {string} current @param {number} now
 */
export function menuRows(rows, current, now) {
  const fallback = rows.find((r) => r.default);
  const prefix = sharedPrefix(rows.map((r) => r.branch), fallback?.branch);
  const by = [...rows].sort((a, b) => (b.changed_at ?? "").localeCompare(a.changed_at ?? "") || a.branch.localeCompare(b.branch));
  const others = by.filter((r) => r.branch !== current && !r.default).slice(0, MENU_OTHERS);
  const chosen = [by.find((r) => r.branch === current), ...others, fallback && fallback.branch !== current ? fallback : null].filter(Boolean);
  return chosen.map((r) => ({
    row: r,
    name: displayName(r.branch, prefix),
    full: r.branch,
    current: r.branch === current,
    icon: r.local ? "call_split" : "cloud",
    hint: r.branch === current ? "" : r.default ? defaultHint(r, now) : ago(r.changed_at, now),
  }));
}
