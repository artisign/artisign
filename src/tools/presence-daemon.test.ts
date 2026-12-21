import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { startDaemon, type DaemonHandle } from "../daemon/start.js";
import { createWorkspace } from "../workspace/index.js";
import { createRemote, LOCAL_REMOTES, setupWorkspaceFixture, type WorkspaceFixture } from "../workspace/test-helpers.js";
import { toolKind } from "../mcp/activity.js";

vi.setConfig({ testTimeout: 30_000 });

const ID_A = "a8d9fcc5-1111-4222-8333-444455556666";
const ID_B = "b8d9fcc5-1111-4222-8333-444455556666";

describe("agent presence over the daemon (ADR-016 §6)", () => {
  let fx: WorkspaceFixture;
  let daemon: DaemonHandle;
  let remoteUrl: string;

  beforeEach(async () => {
    fx = await setupWorkspaceFixture();
    const remote = await createRemote(fx, "library-app", { "design/artisign.json": '{"name":"design","version":"0.1.0","settings":{"autoCommit":false}}\n' });
    remoteUrl = remote.url;
    daemon = await startDaemon({ port: 0, workspace: await createWorkspace({ testSeam: LOCAL_REMOTES }) });
  });
  afterEach(async () => {
    await daemon.stop();
    await fx.cleanup();
  });

  const url = (path: string): string => `http://127.0.0.1:${daemon.port}${path}`;

  async function mcp(name: string, args: Record<string, unknown>, headers: Record<string, string>): Promise<Record<string, unknown>> {
    const res = await fetch(url("/mcp"), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const text = await res.text();
    const data = res.headers.get("content-type")?.includes("text/event-stream") ? text.split("\n").find((l) => l.startsWith("data: "))!.slice(6) : text;
    const result = (JSON.parse(data) as { result: { content: { text: string }[] } }).result;
    return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
  }

  async function api(name: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(url(`/api/tools/${name}`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return (await res.json()) as Record<string, unknown>;
  }

  it("classifies list_repos and get_branch_diff as reads", () => {
    expect(toolKind("list_repos", {})).toBe("read");
    expect(toolKind("get_branch_diff", {})).toBe("read");
    expect(toolKind("open_branch", {})).toBe("write");
  });

  it("records MCP calls of workspace tools, never an /api/tools call, and puts the agents in list_repos", async () => {
    expect(((await api("list_repos", {})).agents as unknown[])).toEqual([]);
    await mcp("clone_repo", { url: "file:///nonexistent" }, { "x-artisign-bridge-id": ID_A, "x-artisign-agent": "ux" }); // refused: location stays empty
    expect(((await api("list_repos", {})).agents as unknown[])).toHaveLength(1);
    await api("clone_repo", { url: remoteUrl }); // the browser path: not recorded
    await mcp("list_repos", { repo: "library-app" }, { "x-artisign-bridge-id": ID_A, "x-artisign-agent": "ux" });
    await mcp("list_repos", {}, { "x-artisign-bridge-id": ID_B, "x-artisign-agent": "ux" });
    await mcp("list_repos", {}, {});

    const agents = (await api("list_repos", {})).agents as { agent?: { id?: string; name?: string }; tool: string; kind: string; ok: boolean; repo: string | null; branch: string | null; active: boolean }[];
    expect(agents).toHaveLength(3);
    const a = agents.find((x) => x.agent?.id === ID_A);
    expect(a).toMatchObject({ tool: "list_repos", kind: "read", ok: true, repo: "library-app", branch: null, active: true });
    expect(agents.find((x) => x.agent?.id === ID_B)).toMatchObject({ repo: null });
    expect(agents.filter((x) => x.agent === undefined)).toHaveLength(1);
  });

  it("sends an agents event on /events without any project open", async () => {
    await api("clone_repo", { url: remoteUrl });
    const res = await fetch(url("/events"));
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    await mcp("list_repos", { repo: "library-app" }, { "x-artisign-bridge-id": ID_A, "x-artisign-agent": "ux" });
    let seen = "";
    const deadline = Date.now() + 5_000;
    while (!seen.includes('"type":"agents"') && Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += decoder.decode(value);
    }
    await reader.cancel();
    const line = seen.split("\n").find((l) => l.includes('"type":"agents"'))!;
    const event = JSON.parse(line.slice(6)) as { agents: { agent: { name: string }; repo: string }[] };
    expect(event.agents[0]).toMatchObject({ agent: { name: "ux" }, repo: "library-app" });
    expect(event.agents[0]).not.toHaveProperty("active");
  });
});
