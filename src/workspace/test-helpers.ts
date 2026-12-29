import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createWorkspace, type Workspace, type WorkspaceTestSeam } from "./index.js";

/** Test-only fixture: private ARTISIGN_HOME, workspace root, remote folder and an isolated global git config. */
export type WorkspaceFixture = {
  home: string;
  root: string;
  remotes: string;
  scripts: string;
  cleanup: () => Promise<void>;
};

const ENV_KEYS = ["ARTISIGN_HOME", "ARTISIGN_WORKSPACE", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"] as const;

/** Sets up ARTISIGN_HOME, ARTISIGN_WORKSPACE and a global git config with an identity (never the machine's own). */
export async function setupWorkspaceFixture(): Promise<WorkspaceFixture> {
  const base = await realpath(await mkdtemp(join(tmpdir(), "artisign-ws-")));
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  const gitConfig = join(base, "gitconfig");
  await writeFile(gitConfig, "[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n");
  const home = join(base, "home");
  const root = join(base, "workspace");
  const remotes = join(base, "remotes");
  const scripts = join(base, "scripts");
  await Promise.all([mkdir(home), mkdir(remotes), mkdir(scripts)]);
  process.env.ARTISIGN_HOME = home;
  process.env.ARTISIGN_WORKSPACE = root;
  process.env.GIT_CONFIG_GLOBAL = gitConfig;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  return {
    home,
    root,
    remotes,
    scripts,
    cleanup: async () => {
      for (const key of ENV_KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      // A call that fails early can leave a git process of its own running for a moment; Windows locks its folder.
      await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

/** The test-only seam: local bare repositories as remotes. Never reachable through product config or env. */
export const LOCAL_REMOTES: WorkspaceTestSeam = { allowLocalRemotes: true };

export function newWorkspace(seam: WorkspaceTestSeam = LOCAL_REMOTES): Promise<Workspace> {
  return createWorkspace({ testSeam: seam });
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf-8", env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export type Remote = {
  /** A path the test seam accepts as clone URL; the folder name (without `.git`) is the derived repo name. */
  url: string;
  bare: string;
  /** A working clone used to put commits onto the remote the way "another computer" would. */
  seed: string;
};

/** A bare remote with `main` (or `defaultBranch`) holding `files`. */
export async function createRemote(fx: WorkspaceFixture, name: string, files: Record<string, string> = { "README.md": "hello\n" }, defaultBranch = "main"): Promise<Remote> {
  const bare = join(fx.remotes, `${name}.git`);
  const seed = join(fx.remotes, `${name}-seed`);
  git(fx.remotes, "init", "--bare", "-b", defaultBranch, bare);
  git(fx.remotes, "init", "-b", defaultBranch, seed);
  git(seed, "remote", "add", "origin", bare);
  const remote: Remote = { url: bare, bare, seed };
  await commitFiles(remote, files, "initial commit");
  git(seed, "push", "origin", defaultBranch);
  return remote;
}

export async function commitFiles(remote: Remote, files: Record<string, string>, message: string): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(remote.seed, path)), { recursive: true });
    await writeFile(join(remote.seed, path), content);
  }
  git(remote.seed, "add", "-A");
  git(remote.seed, "commit", "-m", message);
  return git(remote.seed, "rev-parse", "HEAD");
}

/** Puts a new commit on `branch` of the remote (created from `from` when it does not exist yet), as another computer would. */
export async function pushToRemote(remote: Remote, branch: string, files: Record<string, string>, message: string, from = "main"): Promise<string> {
  git(remote.seed, "fetch", "origin");
  const onRemote = git(remote.seed, "branch", "-r", "--list", `origin/${branch}`) !== "";
  if (onRemote) git(remote.seed, "checkout", "-q", "-B", branch, `origin/${branch}`);
  else git(remote.seed, "checkout", "-q", "-b", branch, from);
  const sha = await commitFiles(remote, files, message);
  git(remote.seed, "push", "origin", `${branch}:${branch}`);
  git(remote.seed, "checkout", "-q", "main");
  return sha;
}

/**
 * A stand-in for the `git` binary (the seam's `gitBinary`): runs `body` for the
 * calls whose arguments match `match` (a shell `case` pattern over `" $* "`),
 * everything else goes to the real git.
 */
export async function fakeGit(fx: WorkspaceFixture, name: string, match: string, body: string): Promise<string> {
  const real = execFileSync("which", ["git"], { encoding: "utf-8" }).trim();
  const path = join(fx.scripts, name);
  await writeFile(path, `#!/bin/sh\ncase " $* " in\n  ${match})\n    ${body}\n    ;;\nesac\nexec ${real} "$@"\n`);
  await chmod(path, 0o755);
  return path;
}

/** Resolves with the ToolError's `code` and `reason`, failing when the promise does not reject with one. */
export async function refusal(promise: Promise<unknown>): Promise<{ code: string; reason: string | undefined; message: string }> {
  try {
    await promise;
  } catch (err) {
    const { code, reason, message } = err as { code?: string; reason?: string; message: string };
    if (code === undefined) throw err;
    return { code, reason, message };
  }
  throw new Error("expected a ToolError, but the call succeeded");
}

/** Stand-in git scripts (`#!/bin/sh`), symlinks and `<>|"` in ref names are not available on a Windows runner. */
export const WINDOWS = process.platform === "win32";
