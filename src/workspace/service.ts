import { cloneRepo } from "./clone.js";
import { openBranch } from "./branch.js";
import { commitBranch } from "./commit.js";
import { branchDiff, compareBranch } from "./diff.js";
import { listRepos } from "./list.js";
import { recentRepos } from "./recent.js";
import { locate } from "./locate.js";
import { pushBranch } from "./push.js";
import { resolveWorkspaceRoot } from "./root.js";
import type { Workspace, WorkspaceTestSeam } from "./types.js";

/**
 * The workspace service (ADR-015): the root is resolved once, here. `testSeam` exists for tests only and is
 * never filled from config or environment.
 */
export async function createWorkspace(options: { testSeam?: WorkspaceTestSeam } = {}): Promise<Workspace> {
  const env = { root: await resolveWorkspaceRoot(), seam: options.testSeam ?? {} };
  return {
    root: env.root,
    listRepos: (input, ctx) => listRepos(env, input, ctx),
    recentRepos: (input, ctx) => recentRepos(env, input, ctx),
    cloneRepo: (input, ctx) => cloneRepo(env, input, ctx),
    openBranch: (input, ctx) => openBranch(env, input, ctx),
    commitBranch: (input, ctx) => commitBranch(env, input, ctx),
    pushBranch: (input, ctx) => pushBranch(env, input, ctx),
    branchDiff: (input, ctx) => branchDiff(env, input, ctx),
    compareBranch: (input, ctx) => compareBranch(env, input, ctx),
    locate: (dir) => locate(env, dir),
  };
}
