import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { artisignHome, readGlobalConfig } from "../daemon/global-config.js";
import { isWithin } from "../store/paths.js";

export type WorkspaceRoot = {
  path: string;
  source: "env" | "config" | "default";
  valid: boolean;
  /** Why the root is unusable; present only when `valid` is false. */
  error?: string;
};

async function realOrSelf(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

/**
 * `ARTISIGN_WORKSPACE`, else `workspaceRoot` of the global config, else `~/artisign-workspace`.
 * Invalid when relative, equal to `artisignHome()`, inside it or containing it.
 */
export async function resolveWorkspaceRoot(): Promise<WorkspaceRoot> {
  const env = process.env.ARTISIGN_WORKSPACE;
  const configured = (await readGlobalConfig()).workspaceRoot;
  let source: WorkspaceRoot["source"] = "default";
  let path = join(homedir(), "artisign-workspace");
  if (env !== undefined && env.trim() !== "") {
    source = "env";
    path = env;
  } else if (typeof configured === "string" && configured.trim() !== "") {
    source = "config";
    path = configured;
  }

  if (!isAbsolute(path)) return { path, source, valid: false, error: "the workspace root must be an absolute path" };
  path = resolve(path);
  const [root, home] = await Promise.all([realOrSelf(path), realOrSelf(resolve(artisignHome()))]);
  if (isWithin(home, root)) return { path, source, valid: false, error: "the workspace root must not be, or lie inside, ARTISIGN_HOME" };
  if (isWithin(root, home)) return { path, source, valid: false, error: "the workspace root must not contain ARTISIGN_HOME" };
  return { path, source, valid: true };
}
