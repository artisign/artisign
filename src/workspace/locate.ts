import { ToolError } from "../tools/types.js";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { exists, git, gitProbe, realOrSelf, type Env } from "./core.js";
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
  const listing = await git(env, ["worktree", "list", "--porcelain"], { cwd: dir });
  const first = listing.split("\n\n")[0]?.split("\n").find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
  if (!first) throw new ToolError("git_error", "git worktree list returned no repository", "git_failed");
  const identity = await realOrSelf(resolve(first));
  const worktree = await realOrSelf(top);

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

/** An external repository's display name: the basename of its identity path (the parent's for `.bare` / `.git`), without a trailing `.git`. */
export function externalName(id: string): string {
  let name = basename(id);
  if (name === ".bare" || name === ".git") name = basename(dirname(id));
  return name.replace(/\.git$/, "") || name;
}

export type ExternalRepo = { id: string; name: string; roots: string[] };

export type LocatedFolder = { candidate: string; found: LocatedRepo | null };

/** Where each folder of the Folders set lies in git. A folder that cannot be located is reported and left out. */
export async function locateFolders(env: Env, ctx?: WorkspaceCallContext, onError?: (candidate: string, err: unknown) => void): Promise<LocatedFolder[]> {
  const candidates = (await ctx?.listFolderRoots?.().catch(() => [])) ?? [];
  // Side by side (the read limiter bounds the processes), then taken in the order of the candidates.
  const located = await Promise.allSettled(candidates.map((candidate) => locate(env, candidate)));
  const folders: LocatedFolder[] = [];
  for (const [i, result] of located.entries()) {
    const candidate = candidates[i]!;
    if (result.status === "rejected") onError?.(candidate, result.reason);
    else folders.push({ candidate, found: result.value });
  }
  return folders;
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

/** The external repositories holding a folder of the Folders set: open projects plus recent ones. */
export async function detectExternals(env: Env, ctx?: WorkspaceCallContext, onError?: (candidate: string, err: unknown) => void): Promise<ExternalRepo[]> {
  return externalsOf(await locateFolders(env, ctx, onError));
}
