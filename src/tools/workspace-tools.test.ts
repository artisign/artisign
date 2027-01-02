import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { readFile, writeFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { TOOLS, ToolError } from "./index.js";
import { createMcpServer } from "../mcp/server.js";
import { INSTRUCTIONS } from "../mcp/instructions.js";
import { startDaemon, type DaemonHandle } from "../daemon/start.js";
import { runStatus } from "../cli/status.js";
import { createWorkspace } from "../workspace/index.js";
import { createRemote, git, LOCAL_REMOTES, setupWorkspaceFixture, type Remote, type WorkspaceFixture } from "../workspace/test-helpers.js";

vi.setConfig({ testTimeout: 30_000 });

const WORKSPACE_TOOLS = ["list_repos", "clone_repo", "open_branch", "commit_branch", "push_branch", "get_branch_diff"];
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

describe("workspace tools in the palette (ADR-015 §12)", () => {
  it("registers the six tools, none of which needs a project or takes a `project` input", () => {
    for (const name of WORKSPACE_TOOLS) {
      const tool = TOOLS.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool!.requiresProject).toBe(false);
      expect(Object.keys(tool!.inputShape)).not.toContain("project");
      expect(tool!.description.length).toBeGreaterThan(20);
    }
    // CHR-1216 (ADR-019): analyze joins the palette: 37 to 38 tools.
    expect(TOOLS).toHaveLength(38);
  });

  it("validates inputs: clone_repo needs a url, push_branch takes exactly repo and branch (no force flag)", () => {
    const shape = (name: string): z.ZodObject => z.object(TOOLS.find((t) => t.name === name)!.inputShape);
    expect(shape("clone_repo").safeParse({}).success).toBe(false);
    expect(shape("clone_repo").safeParse({ url: "https://example.com/a/b.git" }).success).toBe(true);
    expect(Object.keys(TOOLS.find((t) => t.name === "push_branch")!.inputShape).sort()).toEqual(["branch", "repo"]);
    expect(Object.keys(TOOLS.find((t) => t.name === "open_branch")!.inputShape).sort()).toEqual(["base", "branch", "create", "repo"]);
    expect(Object.keys(TOOLS.find((t) => t.name === "commit_branch")!.inputShape).sort()).toEqual(["branch", "message", "repo"]);
    expect(Object.keys(TOOLS.find((t) => t.name === "list_repos")!.inputShape).sort()).toEqual(["fetch", "recent", "repo"]);
  });

  it("carries a WORKSPACE line in the MCP server instructions", () => {
    expect(INSTRUCTIONS).toMatch(/WORKSPACE:/);
    for (const name of ["list_repos", "open_branch", "commit_branch", "push_branch"]) expect(INSTRUCTIONS).toContain(name);
  });

  it("is listed in the README and the agent guide", async () => {
    const readme = await readFile(join(repoRoot, "README.md"), "utf-8");
    const guide = await readFile(join(repoRoot, "docs", "agent-guide.md"), "utf-8");
    for (const name of WORKSPACE_TOOLS) expect(readme, `README ${name}`).toContain(name);
    for (const name of ["list_repos", "open_branch", "commit_branch", "push_branch"]) expect(guide, `agent-guide ${name}`).toContain(name);
  });
});

describe("ToolError reason (ADR-015 §11)", () => {
  it("carries an optional snake_case reason next to the code", () => {
    const err = new ToolError("conflict", "folder taken", "repo_exists");
    expect(err).toMatchObject({ code: "conflict", message: "folder taken", reason: "repo_exists" });
    expect(new ToolError("conflict", "x").reason).toBeUndefined();
  });
});

describe("workspace tools over MCP and /api/tools", () => {
  let fx: WorkspaceFixture;
  let remote: Remote;
  let daemon: DaemonHandle;

  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    remote = await createRemote(fx, "library-app", { "design/artisign.json": '{"name":"design","version":"0.1.0","settings":{"autoCommit":false}}\n' });
    daemon = await startDaemon({ port: 0, workspace: await createWorkspace({ testSeam: LOCAL_REMOTES }) });
  });
  afterEach(async () => {
    await daemon.stop();
    await fx.cleanup();
  });

  async function api(name: string, body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/tools/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  async function mcp(name: string, args: Record<string, unknown>, clientName = "test-agent"): Promise<{ isError: boolean; body: Record<string, unknown> }> {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-artisign-agent": clientName },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const text = await res.text();
    const data = res.headers.get("content-type")?.includes("text/event-stream") ? text.split("\n").find((l) => l.startsWith("data: "))!.slice(6) : text;
    const result = (JSON.parse(data) as { result: { isError?: boolean; content: { text: string }[] } }).result;
    return { isError: result.isError === true, body: JSON.parse(result.content[0]!.text) as Record<string, unknown> };
  }

  async function pushLog(): Promise<Record<string, unknown>[]> {
    const text = await readFile(join(fx.home, "push-log.jsonl"), "utf-8").catch(() => "");
    return text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
  }

  it("serialises a refusal as {code, message, reason} with the HTTP status of its code", async () => {
    const refused = await api("clone_repo", { url: "file:///tmp/x.git" });
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({ code: "validation_failed", reason: "url_scheme" });
    expect(typeof refused.json.message).toBe("string");

    expect((await api("open_branch", { repo: "nope", branch: "x" })).json).toMatchObject({ code: "not_found", reason: "repo_not_found" });
    expect((await api("open_branch", { repo: "nope", branch: "x" })).status).toBe(404);
  });

  it("list_repos takes recent from 1 to 5000 and answers in its own shape", async () => {
    for (const recent of [1, 5000]) {
      expect((await api("list_repos", { recent })).json).toMatchObject({ workspace_root: fx.root, repos: [], recent: [], folders: [] });
    }
    for (const recent of [0, 5001, 1.5]) expect((await api("list_repos", { recent })).status).toBe(400);
  });

  it("get_branch_diff takes compare: the default form stays, \"default\" answers in its own shape", async () => {
    await api("clone_repo", { url: remote.url });
    const input = { repo: "library-app", branch: "main" };
    const plain = (await api("get_branch_diff", input)).json;
    expect((await api("get_branch_diff", { ...input, compare: "origin" })).json).toEqual(plain);
    expect(Object.keys(plain).sort()).toEqual(["ahead", "base", "branch", "head", "repo", "truncated", "uncommitted", "warnings"]);
    const compared = (await api("get_branch_diff", { ...input, compare: "default" })).json;
    expect(compared).toMatchObject({ compared_to: "origin/main", items: [], other_files: 0, ahead: 0 });
    expect((await api("get_branch_diff", { ...input, compare: "main" })).status).toBe(400);
    expect((await api("get_branch_diff", { ...input, pushed: true })).json).toMatchObject({ pushed: [], pushed_commits: 0 });
    expect((await api("get_branch_diff", { ...input, pushed: false })).json).toEqual(plain);
    const both = await api("get_branch_diff", { ...input, compare: "default", pushed: true });
    expect(both.status).toBe(400);
    expect(both.json).toMatchObject({ code: "validation_failed" });
    expect((await api("get_branch_diff", { ...input, compare: "default", pushed: false })).json).toEqual(compared);
  });

  it("omits `reason` where a ToolError has none", async () => {
    const res = await api("list_repos", { fetch: true });
    expect(res.status).toBe(400);
    expect(res.json).not.toHaveProperty("reason");
  });

  it("runs the whole workflow over POST /api/tools with no project open", async () => {
    expect((await api("list_repos", {})).json).toMatchObject({ workspace_root: fx.root, repos: [] });
    const cloned = await api("clone_repo", { url: remote.url });
    expect(cloned.status).toBe(200);
    expect(cloned.json).toMatchObject({ repo: "library-app", default_branch: "main" });
    const opened = await api("open_branch", { repo: "library-app", branch: "feature/x", create: true });
    expect(opened.status).toBe(200);
    const path = opened.json.path as string;
    await writeFile(join(path, "a.txt"), "1");
    expect((await api("commit_branch", { repo: "library-app", branch: "feature/x", message: "add a" })).status).toBe(200);
    const pushed = await api("push_branch", { repo: "library-app", branch: "feature/x" });
    expect(pushed.json).toMatchObject({ result: "pushed", commits: 1 });
    expect(git(remote.bare, "branch", "--list", "feature/x")).toContain("feature/x");
  });

  it("opens a new branch of an external repository over POST /api/tools", async () => {
    const checkout = join(fx.remotes, "..", "checkout");
    git(fx.remotes, "clone", "-q", remote.url, checkout);
    const id = await realpath(checkout);
    await daemon.registry.open(join(id, "design"));
    const opened = await api("open_branch", { repo: id, branch: "feature/x", create: true });
    expect(opened.status, JSON.stringify(opened.json)).toBe(200);
    expect(opened.json).toMatchObject({ repo: id, created_branch: true, created_worktree: true });
    expect(opened.json.path as string).toContain(join(fx.root, "_external"));
    expect(git(id, "status", "--porcelain")).toBe("");
  });

  it("reports the project an opened worktree holds as open once the daemon has it open", async () => {
    const cloned = await api("clone_repo", { url: remote.url });
    const projects = (cloned.json.worktree as { projects: { dir: string; project: string; open: boolean }[] }).projects;
    expect(projects).toHaveLength(1);
    expect(projects[0]!.open).toBe(false);
    await daemon.registry.open(projects[0]!.project);
    const listed = await api("list_repos", { repo: "library-app" });
    const repo = (listed.json.repos as { worktrees: { projects: { open: boolean }[] }[] }[])[0]!;
    expect(repo.worktrees[0]!.projects[0]!.open).toBe(true);
  });

  it("serves the same tools over /mcp, errors as {code, message, reason} with isError", async () => {
    const listed = await mcp("list_repos", {});
    expect(listed.isError).toBe(false);
    expect(listed.body).toMatchObject({ workspace_root: fx.root, repos: [] });
    const refused = await mcp("clone_repo", { url: "http://example.com/a/b.git" });
    expect(refused.isError).toBe(true);
    expect(refused.body).toMatchObject({ code: "validation_failed", reason: "url_scheme" });
  });

  it("tags the push log with source agent for /mcp and human for /api/tools", async () => {
    await api("clone_repo", { url: remote.url });
    for (const branch of ["via-mcp", "via-api"]) {
      const opened = await api("open_branch", { repo: "library-app", branch, create: true });
      await writeFile(join(opened.json.path as string, `${branch}.txt`), "1");
      await api("commit_branch", { repo: "library-app", branch, message: branch });
    }
    await mcp("push_branch", { repo: "library-app", branch: "via-mcp" }, "claude-code");
    await api("push_branch", { repo: "library-app", branch: "via-api" });
    await mcp("push_branch", { repo: "library-app", branch: "main" });
    const lines = await pushLog();
    expect(lines.map((l) => [l.branch, l.source, l.result])).toEqual([
      ["via-mcp", "agent", "pushed"],
      ["via-api", "human", "pushed"],
      ["main", "agent", "refused"],
    ]);
    expect(lines[0]!.client).toBeTruthy();
  });

  it("works over the in-memory MCP transport of a fixed-store server too (no daemon context)", async () => {
    const server = createMcpServer(undefined, { workspace: await createWorkspace({ testSeam: LOCAL_REMOTES }) });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    const result = await client.callTool({ name: "list_repos", arguments: {} });
    expect(result.isError).not.toBe(true);
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const name of WORKSPACE_TOOLS) expect(names).toContain(name);
    await client.close();
  });

  it("prints the root the daemon resolved at start, not one re-resolved by the CLI", async () => {
    process.env.ARTISIGN_WORKSPACE = join(fx.root, "changed-after-start");
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
    try {
      await runStatus();
    } finally {
      spy.mockRestore();
    }
    expect(lines.join("\n")).toContain(`workspace ${fx.root}`);
    expect(lines.join("\n")).not.toContain("changed-after-start");
  });

  it("prints the workspace root in `artisign status`", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => void lines.push(String(line)));
    try {
      await runStatus();
    } finally {
      spy.mockRestore();
    }
    expect(lines.join("\n")).toContain(`workspace ${fx.root}`);
  });
});
