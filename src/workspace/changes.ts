/**
 * What a branch changes, as design objects (ADR-017 §2, §3): the change set of a worktree against a commit and its
 * mapping to screens, components, patterns, tokens, mockups and use cases. Read-only.
 */
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CONFIG_FILENAME } from "../init/artisign-config.js";
import { categorize } from "../store/watcher.js";
import { discoverProjects, gitRaw, type Env } from "./core.js";
import type { DesignItem } from "./types.js";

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

/** The folder of a path, `"."` at the top. */
const folderOf = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");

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

/** The changed tokens of one `tokens.json`; `null` when either side cannot be parsed. An absent side holds no tokens. */
async function tokenChanges(env: Env, worktree: string, from: string, file: ChangedFile): Promise<{ name: string; status: DesignItem["status"] }[] | null> {
  const before = file.status === "added" ? "{}" : await gitRaw(env, ["cat-file", "blob", `${from}:${file.path}`], { cwd: worktree });
  let after = "{}";
  if (file.status !== "deleted") {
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

/**
 * Maps the changed files of a worktree (as `changedFiles` against `from` returns them) to design objects. A project is
 * the nearest folder with an `artisign.json`, a removed one included; every file without an item counts in `other_files`.
 */
export async function designChanges(
  env: Env,
  worktree: string,
  from: string,
  files: ChangedFile[],
  options: { projectDirs?: string[]; onScreenFile?: (project: string, name: string, path: string) => void } = {},
): Promise<{ items: DesignItem[]; other_files: number }> {
  if (files.length === 0) return { items: [], other_files: 0 };
  const dirs = new Set(options.projectDirs ?? (await discoverProjects(env, worktree)).map((p) => p.dir));
  for (const { path } of files) if (path === CONFIG_FILENAME || path.endsWith(`/${CONFIG_FILENAME}`)) dirs.add(folderOf(path));

  const items = new Map<string, DesignItem>();
  let other = 0;
  for (const file of files) {
    const found = inProject(file.path, dirs);
    if (found !== null && categorize(found.rel) === "tokens") {
      const changes = await tokenChanges(env, worktree, from, file);
      const listed = changes ?? [{ name: "*", status: file.status }];
      // A rewrite that changes no value is still a changed file of the branch.
      if (listed.length === 0) other++;
      for (const change of listed) items.set(`${found.dir}\0token\0${change.name}`, { project: found.dir, kind: "token", ...change });
      continue;
    }
    const object = found === null ? null : objectOf(found.rel);
    if (object === null) {
      other++;
      continue;
    }
    if (object.kind === "screen") options.onScreenFile?.(found!.dir, object.name, file.path);
    const key = `${found!.dir}\0${object.kind}\0${object.name}`;
    // Only the main file says added or deleted; side files alone mean modified.
    if (object.main || !items.has(key)) items.set(key, { project: found!.dir, kind: object.kind, name: object.name, status: object.main ? file.status : "modified" });
  }
  return { items: [...items.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, item]) => item), other_files: other };
}
