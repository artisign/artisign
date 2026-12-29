import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { startDaemon, type DaemonHandle } from "../daemon/start.js";
import { createWorkspace } from "../workspace/index.js";
import { createRemote, git, LOCAL_REMOTES, setupWorkspaceFixture, type WorkspaceFixture } from "../workspace/test-helpers.js";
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

  type Seen = { agent?: { name?: string }; tool: string; ok: boolean; project: string | null; repo: string | null; branch: string | null };
  const agentOf = async (name: string): Promise<Seen | undefined> => ((await api("list_repos", {})).agents as Seen[]).find((a) => a.agent?.name === name);
  const as = (name: string): Record<string, string> => ({ "x-artisign-agent": name });

  async function settled(name: string, want: (a: Seen) => boolean): Promise<Seen> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const seen = await agentOf(name);
      if (seen && want(seen)) return seen;
      if (Date.now() > deadline) throw new Error(`presence of ${name} never settled: ${JSON.stringify(seen)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  it("puts an agent that opens a branch of an external repository at its id and branch", async () => {
    const checkout = join(fx.remotes, "..", "checkout");
    git(fx.remotes, "clone", "-q", remoteUrl, checkout);
    const id = await realpath(checkout);
    await daemon.registry.open(join(id, "design"));
    const opened = await mcp("open_branch", { repo: id, branch: "feature-x", create: true }, as("external-opener"));
    expect(opened.created_worktree, JSON.stringify(opened)).toBe(true);
    expect(await agentOf("external-opener")).toMatchObject({ tool: "open_branch", repo: id, branch: "feature-x", project: null });
  });

  it("puts an agent where the workspace tools say (ADR-016 §6 location table)", async () => {
    const cloned = await mcp("clone_repo", { url: remoteUrl }, as("cloner"));
    expect(await agentOf("cloner")).toMatchObject({ tool: "clone_repo", ok: true, repo: "library-app", branch: cloned.worktree && (cloned.worktree as { branch: string }).branch, project: null });

    const opened = await mcp("open_branch", { repo: "library-app", branch: "feature-a", create: true }, as("opener"));
    expect(opened.created_branch).toBe(true);
    expect(await agentOf("opener")).toMatchObject({ tool: "open_branch", repo: "library-app", branch: "feature-a", project: null });

    await writeFile(join(opened.path as string, "note.txt"), "x\n");
    const committed = await mcp("commit_branch", { repo: "library-app", branch: "feature-a", message: "note" }, as("committer"));
    expect(committed.sha).toBeTruthy();
    expect(await agentOf("committer")).toMatchObject({ tool: "commit_branch", repo: "library-app", branch: "feature-a", project: null });

    const pushed = await mcp("push_branch", { repo: "library-app", branch: "feature-a" }, as("pusher"));
    expect(pushed.result, JSON.stringify(pushed)).toBe("pushed");
    expect(await agentOf("pusher")).toMatchObject({ tool: "push_branch", ok: true, repo: "library-app", branch: "feature-a", project: null });

    const diffed = await mcp("get_branch_diff", { repo: "library-app", branch: "feature-a" }, as("differ"));
    expect(diffed.repo, JSON.stringify(diffed)).toBe("library-app");
    expect(await agentOf("differ")).toMatchObject({ tool: "get_branch_diff", kind: "read", ok: true, repo: "library-app", branch: "feature-a", project: null });

    // A failed call refreshes the call but keeps the place.
    await mcp("push_branch", { repo: "library-app", branch: "main" }, as("pusher"));
    expect(await agentOf("pusher")).toMatchObject({ tool: "push_branch", ok: false, repo: "library-app", branch: "feature-a" });
  });

  it("resolves the project of a call to its repository through the real resolver and locate", async () => {
    const base = dirname(fx.home);
    const worktree = ((await mcp("clone_repo", { url: remoteUrl }, as("setup"))).worktree as { path: string }).path;

    const inWorkspace = join(worktree, "scratch-design");
    const external = join(base, "external", "design");
    const plain = join(base, "plain", "design");
    git(base, "init", "-q", "-b", "trunk", join(base, "external"));
    for (const dir of [inWorkspace, external, plain]) {
      await mkdir(dir, { recursive: true });
      expect(await mcp("init_project", { dir, name: "p", seed: { kind: "empty" } }, as("setup"))).toHaveProperty("root");
    }
    await rm(join(plain, ".git"), { recursive: true, force: true }); // init_project made it a repository of its own
    git(join(base, "external"), "add", "-A");
    git(join(base, "external"), "commit", "-q", "-m", "init");

    await mcp("get_project", { project: inWorkspace, view: "summary" }, as("in-workspace"));
    expect(await settled("in-workspace", (a) => a.repo !== null)).toMatchObject({ ok: true, project: inWorkspace, repo: "library-app", branch: "main" });

    await mcp("get_project", { project: external, view: "summary" }, as("in-external"));
    const ext = await settled("in-external", (a) => a.repo !== null);
    expect(ext).toMatchObject({ project: external, branch: "trunk" });
    expect(ext.repo).toMatch(/external$/);

    // Start in a repository so that "outside git" is visible as a change.
    await mcp("open_branch", { repo: "library-app", branch: "main" }, as("in-plain"));
    await mcp("get_project", { project: plain, view: "summary" }, as("in-plain"));
    expect(await settled("in-plain", (a) => a.project === plain && a.repo === null)).toMatchObject({ ok: true, branch: null });
  });
});
