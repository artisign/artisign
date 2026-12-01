import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Store } from "../store/index.js";
import type { ToolHandlerContext } from "../tools/index.js";
import { createMcpServer, type ProjectResolver } from "./server.js";
import type { ActivitySink, AgentIdentity } from "./activity.js";

/**
 * Builds a `/mcp` request handler backed by the streamable-HTTP transport,
 * in stateless mode (no session id) — a fitting match for a single local
 * writer with no multi-client coordination story.
 *
 * A fresh `McpServer` + `StreamableHTTPServerTransport` pair is built per
 * request rather than reused across requests: in stateless mode the SDK
 * tears the transport down at the end of each request/response cycle, so a
 * shared instance serves exactly one request successfully and then 500s on
 * every subsequent call.
 */
export function createMcpHttpHandler(
  store: Store | undefined,
  ctx?: ToolHandlerContext,
  activity?: ActivitySink,
  resolveProject?: ProjectResolver,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const h = (name: string): string | undefined => {
      const v = req.headers[name];
      return Array.isArray(v) ? v[0] : v;
    };
    const pid = h("x-artisign-bridge-pid");
    const identity: AgentIdentity = {
      bridgeId: h("x-artisign-bridge-id"),
      name: h("x-artisign-agent"),
      ...(pid ? { bridgePid: Number(pid) } : {}),
      mcpSessionId: h("mcp-session-id"),
    };
    const server = createMcpServer(store, ctx, activity, resolveProject, identity);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  };
}
