import { createWorkspace, type Workspace } from "../workspace/index.js";
import type { ToolHandlerContext } from "./types.js";

/** The daemon's workspace (resolved once at its start); the stdio server has none and resolves the root per call. */
async function workspaceOf(ctx: ToolHandlerContext | undefined): Promise<Workspace> {
  return ctx?.workspace ?? createWorkspace();
}

type Input = Record<string, unknown>;

export async function listRepos(input: Input, ctx?: ToolHandlerContext): Promise<unknown> {
  return (await workspaceOf(ctx)).listRepos(input as { repo?: string; fetch?: boolean }, ctx);
}

export async function cloneRepo(input: Input, ctx?: ToolHandlerContext): Promise<unknown> {
  return (await workspaceOf(ctx)).cloneRepo(input as { url: string; name?: string }, ctx);
}

export async function openBranch(input: Input, ctx?: ToolHandlerContext): Promise<unknown> {
  return (await workspaceOf(ctx)).openBranch(input as { repo: string; branch: string; create?: boolean; base?: string }, ctx);
}

export async function commitBranch(input: Input, ctx?: ToolHandlerContext): Promise<unknown> {
  return (await workspaceOf(ctx)).commitBranch(input as { repo: string; branch: string; message: string }, ctx);
}

export async function pushBranch(input: Input, ctx?: ToolHandlerContext): Promise<unknown> {
  return (await workspaceOf(ctx)).pushBranch(input as { repo: string; branch: string }, ctx);
}

export async function getBranchDiff(input: Input, ctx?: ToolHandlerContext): Promise<unknown> {
  const workspace = await workspaceOf(ctx);
  const { compare, ...rest } = input as { repo: string; branch: string; path?: string; compare?: "origin" | "default" };
  return compare === "default" ? workspace.compareBranch(rest, ctx) : workspace.branchDiff(rest, ctx);
}
