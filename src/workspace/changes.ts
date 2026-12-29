/**
 * What a branch changes, as design objects (ADR-017 §2, §3): the change set of a worktree against a commit and its
 * mapping to screens, components, patterns, tokens, mockups and use cases. Read-only.
 */
import { lstat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CONFIG_FILENAME } from "../init/artisign-config.js";
import { categorize } from "../store/watcher.js";
import { discoverProjects, gitRaw, type Env } from "./core.js";
import { seconds, type StatusEntry } from "./reader.js";
import type { ChangeSummary, DesignItem } from "./types.js";

export type ChangedFile = {
  /** Relative to the worktree. */
  path: string;
  status: "added" | "modified" | "deleted";
  /** On disk but not in the index; with `modified` it was removed from the index only. */
  untracked?: true;
};

const STATUS: Record<string, ChangedFile["status"]> = { A: "added", D: "deleted" };

/** The files of `git diff <range>`, renames as a deletion and an addition. */
export async function diffFiles(env: Env, worktree: string, ...range: string[]): Promise<ChangedFile[]> {
  const out = await gitRaw(env, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-status", "-z", ...range, "--"], { cwd: worktree });
  const tokens = out.split("\0");
  const files: ChangedFile[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) files.push({ path: tokens[i + 1]!, status: STATUS[tokens[i]!] ?? "modified" });
  return files;
}

/**
 * The net difference between commit `from` and the current state of the worktree, plus untracked files. Renames are
 * a deletion and an addition. A path deleted against `from` that exists as an untracked file is `modified`.
 * `knownUntracked` saves reading them again when a `git status` of the worktree has just listed them.
 */
export async function changedFiles(env: Env, worktree: string, from: string, knownUntracked?: string[]): Promise<ChangedFile[]> {
  // One after the other, untracked first: both read the index and nothing queues this behind a commit, so a file
  // staged in between must end up in both lists, never in neither.
  const untracked = knownUntracked ?? (await gitRaw(env, ["ls-files", "--others", "--exclude-standard", "-z"], { cwd: worktree })).split("\0").filter(Boolean);
  const files = new Map((await diffFiles(env, worktree, from)).map((file) => [file.path, file]));
  for (const path of untracked) {
    const diffed = files.get(path)?.status;
    // In both lists without being deleted: staged between the two reads, so the diff's answer stands.
    if (diffed !== undefined && diffed !== "deleted") continue;
    files.set(path, { path, status: diffed === "deleted" ? "modified" : "added", untracked: true });
  }
  return [...files.values()];
}

/** What two commits decide about a branch: its merge-base with the default branch, and what lies between it and the tip. */
export type Committed = { base: string; files?: ChangedFile[]; times?: Map<string, number> };

const CACHE_LIMIT = 500;
/** Commits never change, so nothing here is ever invalidated: a new commit is a new key (ADR-017 §5). */
const cache = new Map<string, Committed>();

export const committedKey = (gitDir: string, onDefault: string | undefined, tip: string): string => `${gitDir}\0${onDefault}\0${tip}`;

export const committedFor = (key: string): Committed | undefined => cache.get(key);

export function remember(key: string, value: Committed): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
}

/** The newest author date (ms) per path among the non-merge commits of `tip` that `exclude` does not reach. */
export async function commitTimes(env: Env, cwd: string, tip: string, exclude: string): Promise<Map<string, number>> {
  const out = await gitRaw(env, ["log", "--no-show-signature", "--no-merges", "--no-renames", "--format=%x01%at", "--name-only", "-z", tip, "--not", exclude, "--"], { cwd });
  const times = new Map<string, number>();
  let at: number | null = null;
  // Each commit is `\x01<date>`, then its files, the first of them after a newline.
  for (const token of out.split("\0")) {
    if (token.startsWith("\x01")) {
      const value = seconds(token.slice(1));
      at = value === null ? null : value * 1000;
      continue;
    }
    const path = token.startsWith("\n") ? token.slice(1) : token;
    if (path !== "" && at !== null && at > (times.get(path) ?? -Infinity)) times.set(path, at);
  }
  return times;
}

/** Status entries whose file time is looked at (ADR-017 §1). */
const TIMED_ENTRIES = 1000;

const mtime = async (path: string): Promise<number | null> => (await lstat(path).catch(() => null))?.mtimeMs ?? null;

/** The time of the nearest folder above `path` that still exists, the worktree itself at the latest. */
async function folderTime(worktree: string, path: string): Promise<number | null> {
  for (let folder = dirname(path); ; folder = dirname(folder)) {
    const time = await mtime(folder === "." ? worktree : join(worktree, folder));
    if (time !== null || folder === ".") return time;
  }
}

/** The time of each uncommitted path (ADR-017 §1a); a path that is gone takes its folder's. */
export async function fileTimes(worktree: string, entries: StatusEntry[]): Promise<Map<string, number>> {
  const times = new Map<string, number>();
  const note = (path: string, time: number | null): void => {
    if (time !== null) times.set(path, time);
  };
  await Promise.all(
    entries.slice(0, TIMED_ENTRIES).map(async ({ path, oldPath }) => {
      note(path, (await mtime(join(worktree, path))) ?? (await folderTime(worktree, path)));
      // A file may exist again under the old name of a rename; its own time counts then, as for its own status entry.
      if (oldPath !== undefined) note(oldPath, (await mtime(join(worktree, oldPath))) ?? (await folderTime(worktree, oldPath)));
    }),
  );
  return times;
}

/** The folder of a path, `"."` at the top. */
export const folderOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");

export const isProjectFile = (path: string): boolean => path === CONFIG_FILENAME || path.endsWith(`/${CONFIG_FILENAME}`);

/** The nearest enclosing project folder of a file, and the file's path inside it. */
function inProject(path: string, dirs: Set<string>): { dir: string; rel: string } | null {
  for (let dir = folderOf(path); ; dir = folderOf(dir)) {
    if (dirs.has(dir)) return { dir, rel: dir === "." ? path : path.slice(dir.length + 1) };
    if (dir === ".") return null;
  }
}

type ObjectFile = { kind: Exclude<DesignItem["kind"], "token">; name: string; main: boolean };

/** The design object a project-relative file belongs to; `main` marks the file that decides the object's status. */
function objectOf(rel: string): ObjectFile | null {
  const parts = rel.split("/");
  const last = parts[parts.length - 1]!;
  const stem = (suffix: string): string | null => (last.length > suffix.length && last.endsWith(suffix) ? last.slice(0, -suffix.length) : null);
  switch (categorize(rel)) {
    case "screen": {
      if (parts.length !== 2) return null;
      const meta = stem(".meta.json");
      if (meta !== null) return { kind: "screen", name: meta, main: false };
      const name = stem(".html");
      return name === null ? null : { kind: "screen", name, main: true };
    }
    case "component":
    case "pattern": {
      const name = parts.length === 3 ? stem(".html") : null;
      return name === null ? null : { kind: parts[1] === "components" ? "component" : "pattern", name, main: true };
    }
    case "mockup":
      return parts.length < 3 ? null : { kind: "mockup", name: parts[1]!, main: parts.length === 3 && last === "mockup.json" };
    case "usecases": {
      const name = parts.length === 3 && parts[1] === "cases" ? stem(".json") : null;
      return name === null ? null : { kind: "use_case", name, main: true };
    }
    default:
      return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** `tokens.json` as `<bucket>.<name>` → value; `null` when it is not a JSON object of objects. */
function flattenTokens(text: string): Map<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const values = new Map<string, unknown>();
  for (const [bucket, members] of Object.entries(parsed)) {
    if (!isRecord(members)) return null;
    for (const [name, value] of Object.entries(members)) values.set(`${bucket}.${name}`, value);
  }
  return values;
}

/**
 * The changed tokens of one `tokens.json`, against commit `to` or else the file in the worktree; `null` when either
 * side cannot be parsed. An absent side holds no tokens.
 */
async function tokenChanges(env: Env, worktree: string, from: string, file: ChangedFile, to?: string): Promise<{ name: string; status: DesignItem["status"] }[] | null> {
  const blob = (commit: string): Promise<string> => gitRaw(env, ["cat-file", "blob", `${commit}:${file.path}`], { cwd: worktree });
  const before = file.status === "added" ? "{}" : await blob(from);
  let after = "{}";
  if (file.status !== "deleted" && to !== undefined) after = await blob(to);
  else if (file.status !== "deleted") {
    const path = join(worktree, file.path);
    // A symlink or folder in place of the file is not read.
    if (!(await lstat(path)).isFile()) return null;
    after = await readFile(path, "utf-8");
  }
  const old = flattenTokens(before);
  const now = flattenTokens(after);
  if (old === null || now === null) return null;
  const changes: { name: string; status: DesignItem["status"] }[] = [];
  for (const [name, value] of now) {
    if (!old.has(name)) changes.push({ name, status: "added" });
    else if (!isDeepStrictEqual(old.get(name), value)) changes.push({ name, status: "modified" });
  }
  for (const name of old.keys()) if (!now.has(name)) changes.push({ name, status: "deleted" });
  return changes;
}

/** What makes an item one design object. */
export const itemKey = (item: { project: string; kind: string; name: string }): string => `${item.project}\0${item.kind}\0${item.name}`;

/**
 * Maps the changed files of a worktree (as `changedFiles` against `from` returns them) to design objects. A project is
 * the nearest folder with an `artisign.json`, a removed one included; every file without an item counts in `other_files`.
 * With `to` the files are those between the commits `from` and `to`, and nothing is read from disk (`worktree` may be bare).
 */
export async function designChanges(
  env: Env,
  worktree: string,
  from: string,
  files: ChangedFile[],
  options: { projectDirs?: string[]; to?: string; onFile?: (item: DesignItem, path: string) => void } = {},
): Promise<{ items: DesignItem[]; other_files: number }> {
  if (files.length === 0) return { items: [], other_files: 0 };
  const dirs = new Set(options.projectDirs ?? (await discoverProjects(env, worktree)).map((p) => p.dir));
  for (const { path } of files) if (isProjectFile(path)) dirs.add(folderOf(path));

  const items = new Map<string, DesignItem>();
  let other = 0;
  for (const file of files) {
    const found = inProject(file.path, dirs);
    if (found !== null && categorize(found.rel) === "tokens") {
      const changes = await tokenChanges(env, worktree, from, file, options.to);
      const listed = changes ?? [{ name: "*", status: file.status }];
      // A rewrite that changes no value is still a changed file of the branch.
      if (listed.length === 0) other++;
      for (const change of listed) {
        const item: DesignItem = { project: found.dir, kind: "token", ...change };
        items.set(itemKey(item), item);
        options.onFile?.(item, file.path);
      }
      continue;
    }
    const object = found === null ? null : objectOf(found.rel);
    if (object === null) {
      other++;
      continue;
    }
    // Only the main file says added or deleted; side files alone mean modified.
    const item: DesignItem = { project: found!.dir, kind: object.kind, name: object.name, status: object.main ? file.status : "modified" };
    options.onFile?.(item, file.path);
    if (object.main || !items.has(itemKey(item))) items.set(itemKey(item), item);
  }
  return { items: [...items.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, item]) => item), other_files: other };
}

/** Screen names of a summary. */
const SCREEN_NAMES = 3;

/** The counts of a row (ADR-017 §3); `screenTimes` (by project and name) puts the screens changed last first. */
export function summaryOf(items: DesignItem[], otherFiles: number, screenTimes: Map<string, number> = new Map()): ChangeSummary {
  const screens = items.filter((item) => item.kind === "screen");
  const timeOf = (item: DesignItem): number => screenTimes.get(`${item.project}\0${item.name}`) ?? -1;
  const ordered = [...screens].sort((a, b) => timeOf(b) - timeOf(a) || a.name.localeCompare(b.name));
  const summary: ChangeSummary = { screens: ordered.slice(0, SCREEN_NAMES).map((item) => item.name), screen_count: screens.length };
  const count = (kind: DesignItem["kind"]): number => items.filter((item) => item.kind === kind).length;
  const counts = { components: count("component"), patterns: count("pattern"), tokens: count("token"), mockups: count("mockup"), use_cases: count("use_case"), other_files: otherFiles };
  for (const [name, value] of Object.entries(counts) as [keyof typeof counts, number][]) if (value > 0) summary[name] = value;
  return summary;
}
