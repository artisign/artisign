import type { IncomingHttpHeaders } from "node:http";

/**
 * Who made an MCP call, as far as the daemon can tell. `id` is the bridge process (one per `artisign mcp`), `name` the
 * configured `ARTISIGN_AGENT` (or the client's), `client` the MCP client name from its `initialize`. All optional: a
 * client without the bridge sends at most a name. Sessions the daemon starts itself can fill the same shape later.
 */
export type AgentIdentity = { id?: string; name?: string; client?: string };

export const BRIDGE_ID_HEADER = "x-artisign-bridge-id";
export const AGENT_HEADER = "x-artisign-agent";
export const CLIENT_HEADER = "x-artisign-client";

const MAX_LENGTH = 64;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Printable ASCII only: the value travels as an HTTP header and ends up in an SSE event.
const PRINTABLE = /^[\x20-\x7e]+$/;

/** Header values are untrusted input: a value that is too long, not printable ASCII or blank is dropped, never repaired. */
export function cleanLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed !== "" && trimmed.length <= MAX_LENGTH && PRINTABLE.test(trimmed) ? trimmed : undefined;
}

function cleanId(value: unknown): string | undefined {
  return typeof value === "string" && UUID.test(value) ? value.toLowerCase() : undefined;
}

const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

/** The identity a `/mcp` request carries in its headers; `{}` when it carries none. */
export function readAgentIdentity(headers: IncomingHttpHeaders): AgentIdentity {
  const id = cleanId(first(headers[BRIDGE_ID_HEADER]));
  const name = cleanLabel(first(headers[AGENT_HEADER]));
  const client = cleanLabel(first(headers[CLIENT_HEADER]));
  return { ...(id ? { id } : {}), ...(name ? { name } : {}), ...(client ? { client } : {}) };
}

/** The name an agent goes by: the configured one, else the MCP client's. */
export function identityName(identity: AgentIdentity | undefined): string | undefined {
  return identity?.name ?? identity?.client;
}

/** The identity as it goes on an activity event (`name` falls back to `client`); undefined when there is nothing to say. */
export function eventAgent(identity: AgentIdentity | undefined): AgentIdentity | undefined {
  if (!identity) return undefined;
  const name = identityName(identity);
  const agent: AgentIdentity = { ...(identity.id ? { id: identity.id } : {}), ...(name ? { name } : {}), ...(identity.client ? { client: identity.client } : {}) };
  return Object.keys(agent).length > 0 ? agent : undefined;
}
