import { describe, it, expect, afterEach } from "vitest";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { setupProject, type ProjectFixture } from "../tools/test-fixtures.js";
import type { ActivityEvent } from "./activity.js";
import { cleanLabel, eventAgent, readAgentIdentity } from "./agent-identity.js";
import { createMcpHttpHandler } from "./http.js";
import { createMcpServer } from "./server.js";

const ID_A = "a8d9fcc5-1111-4222-8333-444455556666";
const ID_B = "b8d9fcc5-1111-4222-8333-444455556666";

describe("readAgentIdentity", () => {
  it("reads the three headers", () => {
    expect(readAgentIdentity({ "x-artisign-bridge-id": ID_A, "x-artisign-agent": "ux", "x-artisign-client": "claude-code" })).toEqual({
      id: ID_A,
      name: "ux",
      client: "claude-code",
    });
  });

  it("returns an empty identity without headers", () => {
    expect(readAgentIdentity({})).toEqual({});
  });

  it("drops untrusted values instead of repairing them", () => {
    expect(
      readAgentIdentity({ "x-artisign-bridge-id": "not-a-uuid", "x-artisign-agent": "x".repeat(65), "x-artisign-client": "bad\u0007name" }),
    ).toEqual({});
    expect(cleanLabel("   ")).toBeUndefined();
    expect(cleanLabel("é")).toBeUndefined();
    expect(cleanLabel(" ux ")).toBe("ux");
    expect(cleanLabel("x".repeat(64))).toBe("x".repeat(64));
  });

  it("takes the first of a repeated header", () => {
    expect(readAgentIdentity({ "x-artisign-agent": ["ux", "dx"] })).toEqual({ name: "ux" });
  });
});

describe("eventAgent", () => {
  it("falls back from name to client and omits an empty identity", () => {
    expect(eventAgent({ id: ID_A, client: "claude-code" })).toEqual({ id: ID_A, name: "claude-code", client: "claude-code" });
    expect(eventAgent({ name: "ux", client: "claude-code" })).toEqual({ name: "ux", client: "claude-code" });
    expect(eventAgent({})).toBeUndefined();
    expect(eventAgent(undefined)).toBeUndefined();
  });
});

describe("activity events carry the agent", () => {
  let fx: ProjectFixture;
  let client: Client | undefined;
  afterEach(async () => {
    await client?.close();
    await fx.cleanup();
  });

  async function connect(identity?: { id?: string; name?: string; client?: string }): Promise<ActivityEvent[]> {
    fx = await setupProject();
    const events: ActivityEvent[] = [];
    const server = createMcpServer(fx.store, undefined, { broadcastActivity: (e) => events.push(e) }, undefined, identity);
    const [c, s] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([client.connect(c), server.connect(s)]);
    return events;
  }

  it("puts the identity on the event", async () => {
    const events = await connect({ id: ID_A, name: "ux", client: "claude-code" });
    await client!.callTool({ name: "get_project", arguments: {} });
    expect(events[0]).toMatchObject({ tool: "get_project", agent: { id: ID_A, name: "ux", client: "claude-code" } });
  });

  it("emits the event without an agent when no identity is known", async () => {
    const events = await connect();
    await client!.callTool({ name: "get_project", arguments: {} });
    expect(events).toHaveLength(1);
    expect(events[0]).not.toHaveProperty("agent");
  });

  it("names the token on the event and leaves successful tool responses byte-identical (CHR-1347)", async () => {
    const withSink = await connect({ name: "ux" });
    const calls = [
      {
        name: "set_use_cases",
        arguments: {
          use_cases: [{ id: "borrow-book", title: "Borrow a book", inputs: [{ object: "loan", example: { status: "none" } }], outputs: [{ object: "loan", example: { status: "open" } }], steps: [{ id: "s1", actor: "system", action: "Records the loan" }] }],
        },
      },
      { name: "set_tokens", arguments: { tokens: { "color.accent": "#123456" }, mode: "patch" } },
    ];
    const seen: string[] = [];
    for (const c of calls) {
      const res = await client!.callTool(c);
      expect(res.isError, JSON.stringify(res.content)).not.toBe(true);
      seen.push(JSON.stringify(res));
    }
    expect(withSink.map((e) => e.ok)).toEqual([true, true]);
    expect(withSink[0]?.target).toEqual({ kind: "use_case", name: "borrow-book" });
    expect(withSink[1]?.target).toEqual({ kind: "token", name: "color.accent" });
    await client!.close();
    await fx.cleanup();

    fx = await setupProject();
    const plain = createMcpServer(fx.store);
    const [c, s] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([client.connect(c), plain.connect(s)]);
    for (const [i, call] of calls.entries()) expect(JSON.stringify(await client.callTool(call))).toBe(seen[i]);
  });

  it("uses the resolved identity name as the author of an agent comment", async () => {
    const events = await connect({ id: ID_A, name: "ux" });
    await fx.store.writeScreen("home", '<div id="root">x</div>');
    const made = await client!.callTool({ name: "create_comment", arguments: { screen: "home", body: "hello" } });
    expect(made.isError, JSON.stringify(made.content)).not.toBe(true);
    const listed = await client!.callTool({ name: "list_comments", arguments: {} });
    const text = (listed.content as { text: string }[])[0]!.text;
    expect(JSON.parse(text).threads?.[0]?.agent ?? JSON.parse(text).comments?.[0]?.agent).toBe("ux");
    expect(events.map((e) => e.tool)).toEqual(["create_comment", "list_comments"]);
  });
});

describe("/mcp over HTTP", () => {
  let http: Server | undefined;
  let fx: ProjectFixture;
  afterEach(async () => {
    await new Promise<void>((r) => (http ? http.close(() => r()) : r()));
    await fx.cleanup();
  });

  it("reads the identity per request, so two bridges stay apart, and leaves the response byte-identical", async () => {
    fx = await setupProject();
    const events: ActivityEvent[] = [];
    const handler = createMcpHttpHandler(fx.store, undefined, { broadcastActivity: (e) => events.push(e) });
    http = createServer((req, res) => void handler(req, res));
    await new Promise<void>((r) => http!.listen(0, "127.0.0.1", r));
    const port = (http.address() as AddressInfo).port;
    const post = (headers: Record<string, string>): Promise<void> =>
      new Promise((resolve, reject) => {
        const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_project", arguments: {} } });
        const req = request(
          { host: "127.0.0.1", port, path: "/mcp", method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } },
          (res) => {
            res.resume();
            res.on("end", resolve);
          },
        );
        req.on("error", reject);
        req.end(body);
      });
    const bodies: string[] = [];
    const bodyOf = (headers: Record<string, string>): Promise<string> =>
      new Promise((resolve, reject) => {
        const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_project", arguments: {} } });
        const req = request(
          { host: "127.0.0.1", port, path: "/mcp", method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } },
          (res) => {
            let text = "";
            res.on("data", (c: Buffer) => (text += c.toString()));
            res.on("end", () => resolve(text));
          },
        );
        req.on("error", reject);
        req.end(body);
      });
    bodies.push(await bodyOf({}), await bodyOf({ "x-artisign-bridge-id": ID_A, "x-artisign-agent": "ux", "x-artisign-client": "claude-code" }));
    expect(bodies[0]).toContain("result");
    expect(bodies[1]).toBe(bodies[0]); // the identity never changes a tool response
    events.length = 0;
    await post({ "x-artisign-bridge-id": ID_A, "x-artisign-agent": "ux" });
    await post({ "x-artisign-bridge-id": ID_B, "x-artisign-client": "claude-code" });
    await post({});
    expect(events.map((e) => e.agent)).toEqual([{ id: ID_A, name: "ux" }, { id: ID_B, name: "claude-code", client: "claude-code" }, undefined]);
  });
});
