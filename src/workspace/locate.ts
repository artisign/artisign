import { ToolError } from "../tools/types.js";
import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { exists, git, gitProbe, isTestData, realOrSelf, type Env } from "./core.js";
import { encodeBranch } from "./encode.js";
import { pathIdentity } from "../store/paths.js";
import type { LocatedRepo, WorkspaceCallContext } from "./types.js";

/** Where a folder lies in git for artisign's purposes, or `null` (ADR-016 §1). Only a non-zero exit of steps 1 to 3 is `null`; a timeout, or a failure of the worktree listing (steps 4 and 5), throws. */
export async function locate(env: Env, dir: string): Promise<LocatedRepo | null> {
  const top = await gitProbe(env, ["rev-parse", "--show-toplevel"], { cwd: dir });
  if (!top) return null;
  // An ignored project file means the folder is not part of the repository (ADR-015 §7).
  if ((await gitProbe(env, ["check-ignore", "-q", "--", "artisign.json"], { cwd: dir })) !== null) return null;
  const branch = await gitProbe(env, ["symbolic-ref", "-q", "--short", "HEAD"], { cwd: dir });
  if (!branch) return null;
  // An unborn branch has a name but nothing to commit onto or push from.
  if (!(await gitProbe(env, ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: dir }))) return null;

  // From here on a failure is an error, never a guessed result (ADR-016 §1).
  const { identity } = await readListing(env, dir);
  return classify(env, identity, branch, await realOrSelf(top));
}

/** What one `git worktree list` says about a repository: its identity (the first entry) and the state of each worktree. */
type Listing = { identity: string; worktrees: Map<string, { branch: string | null; unborn: boolean }> };

async function readListing(env: Env, cwd: string): Promise<Listing> {
  const out = await git(env, ["worktree", "list", "--porcelain"], { cwd });
  const blocks = out.split("\n\n").map((block) => block.split("\n"));
  const pathOf = (lines: string[]): string | undefined => lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
  const first = pathOf(blocks[0] ?? []);
  if (!first) throw new ToolError("git_error", "git worktree list returned no repository", "git_failed");
  const worktrees: Listing["worktrees"] = new Map();
  for (const lines of blocks) {
    const path = pathOf(lines);
    if (path === undefined) continue;
    const ref = lines.find((l) => l.startsWith("branch refs/heads/"));
    worktrees.set(pathIdentity(await realOrSelf(resolve(path))), {
      branch: ref?.slice("branch refs/heads/".length) ?? null,
      // An unborn branch is listed with an all-zero HEAD.
      unborn: lines.some((l) => /^HEAD 0+$/.test(l)),
    });
  }
  return { identity: await realOrSelf(resolve(first)), worktrees };
}

async function classify(env: Env, identity: string, branch: string, worktree: string): Promise<LocatedRepo> {
  if (env.root.valid) {
    const root = await realOrSelf(env.root.path);
    const rel = relative(root, identity);
    const name = rel.split(sep)[0] ?? "";
    if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && (await exists(join(root, name, ".bare", "HEAD")))) {
      return { kind: "workspace", repo: name, branch, worktree };
    }
  }
  return { kind: "external", repo: identity, branch, worktree };
}

/**
 * `locate` for one of many candidates, with the same result and fewer git calls (ADR-018 §4): branch, detached and
 * unborn state come from the repository's worktree listing, read once per repository (`listings`, by common git
 * directory). `"test_data"`: the folder lies below `__fixtures__` in its repository and counts for nothing.
 */
async function locateCandidate(env: Env, dir: string, listings: Map<string, Promise<Listing>>): Promise<LocatedRepo | null | "test_data"> {
  const parsed = await gitProbe(env, ["rev-parse", "--show-toplevel", "--git-common-dir"], { cwd: dir });
  if (!parsed) return null;
  const [top = "", common = ""] = parsed.split("\n");
  const real = await realOrSelf(dir);
  const worktree = await realOrSelf(top);
  // `isTestData` judges a file path; the file name stands for the project file inside `dir`.
  if (isTestData(join(relative(worktree, real), "artisign.json").split(sep).join("/"))) return "test_data";
  if ((await gitProbe(env, ["check-ignore", "-q", "--", "artisign.json"], { cwd: dir })) !== null) return null;

  const key = pathIdentity(await realOrSelf(resolve(real, common)));
  let listing = listings.get(key);
  if (!listing) listings.set(key, (listing = readListing(env, dir)));
  const { identity, worktrees } = await listing;

  const entry = worktrees.get(pathIdentity(worktree));
  if (entry) return entry.branch === null || entry.unborn ? null : classify(env, identity, entry.branch, worktree);
  // Not listed under this path (a submodule, a moved worktree): ask git about the folder itself.
  const branch = await gitProbe(env, ["symbolic-ref", "-q", "--short", "HEAD"], { cwd: dir });
  if (!branch || !(await gitProbe(env, ["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: dir }))) return null;
  return classify(env, identity, branch, worktree);
}

/** An external repository's display name: the basename of its identity path (the parent's for `.bare` / `.git`), without a trailing `.git`. */
export function externalName(id: string): string {
  let name = basename(id);
  if (name === ".bare" || name === ".git") name = basename(dirname(id));
  return name.replace(/\.git$/, "") || name;
}

export type ExternalRepo = { id: string; name: string; roots: string[] };

export type LocatedFolder = { candidate: string; found: LocatedRepo | null };

const folderRoots = async (ctx?: WorkspaceCallContext): Promise<string[]> => (await ctx?.listFolderRoots?.().catch(() => [])) ?? [];

/** Where each folder of the Folders set lies in git. Test data is left out; a folder that cannot be located is reported and left out. */
export async function locateFolders(env: Env, ctx?: WorkspaceCallContext, onError?: (candidate: string, err: unknown) => void): Promise<LocatedFolder[]> {
  const candidates = await folderRoots(ctx);
  const listings = new Map<string, Promise<Listing>>();
  // Side by side (the read limiter bounds the processes), then taken in the order of the candidates.
  const located = await Promise.allSettled(candidates.map((candidate) => locateCandidate(env, candidate, listings)));
  const folders: LocatedFolder[] = [];
  for (const [i, result] of located.entries()) {
    const candidate = candidates[i]!;
    if (result.status === "rejected") onError?.(candidate, result.reason);
    else if (result.value !== "test_data") folders.push({ candidate, found: result.value });
  }
  return folders;
}

/** The folder below the workspace root that holds the worktrees of the external repository `id` (ADR-018 §1). */
export function externalDir(root: string, id: string): string {
  return join(root, "_external", `${encodeBranch(externalName(id))}-${createHash("sha256").update(id).digest("hex").slice(0, 8)}`);
}

/**
 * Whether a folder of the Folders set belongs to the external repository `id`. Folders inside the repository, or inside
 * its folder below `_external/`, are asked first, and the search stops at the first match (ADR-018 §4).
 */
export async function isDetectedExternal(env: Env, root: string, id: string, ctx?: WorkspaceCallContext): Promise<boolean> {
  const inside = (dir: string, parent: string): boolean => {
    const rel = relative(parent, dir);
    return !isAbsolute(rel) && rel.split(sep)[0] !== "..";
  };
  const homes = [id, externalDir(root, id)];
  const candidates = await Promise.all((await folderRoots(ctx)).map(async (dir) => {
    const real = await realOrSelf(dir);
    return { dir, near: homes.some((home) => inside(real, home)) };
  }));
  const listings = new Map<string, Promise<Listing>>();
  for (const { dir } of [...candidates.filter((c) => c.near), ...candidates.filter((c) => !c.near)]) {
    // A folder that cannot be located belongs to nothing.
    const found = await locateCandidate(env, dir, listings).catch(() => null);
    if (found !== "test_data" && found?.kind === "external" && found.repo === id) return true;
  }
  return false;
}

/**
 * The external repositories among located folders (ADR-016 §2): one entry per identity path, however many folders
 * lie inside it; roots inside the workspace root are skipped.
 */
export function externalsOf(folders: LocatedFolder[]): ExternalRepo[] {
  const byId = new Map<string, ExternalRepo>();
  for (const { candidate, found } of folders) {
    if (found?.kind !== "external") continue;
    const entry = byId.get(found.repo) ?? { id: found.repo, name: externalName(found.repo), roots: [] };
    entry.roots.push(candidate);
    byId.set(found.repo, entry);
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The external repositories holding a folder of the Folders set: open and known projects. */
export async function detectExternals(env: Env, ctx?: WorkspaceCallContext, onError?: (candidate: string, err: unknown) => void): Promise<ExternalRepo[]> {
  return externalsOf(await locateFolders(env, ctx, onError));
}
