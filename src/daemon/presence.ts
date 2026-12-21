// ADR-016 §6 — daemon-level agent presence. In memory, fed only by the `registerTool` wrapper of the MCP server
// (`/api/tools/*` never reaches it, so the browser is never an agent), gone on restart. Presence is information about who
// called artisign recently, self-declared and not authenticated; it is never used for authorisation.

import { eventAgent, identityName, type AgentIdentity } from "../mcp/agent-identity.js";
import type { LocatedRepo } from "../workspace/types.js";

export type AgentPresence = {
  agent?: AgentIdentity;
  /** Epoch ms of the latest MCP call (any tool, ok or not). */
  last_at: number;
  tool: string;
  kind: "read" | "write";
  ok: boolean;
  /** Root of the project of the latest successful project-bound call. */
  project: string | null;
  /** Workspace repository name or external id (absolute path). */
  repo: string | null;
  branch: string | null;
  /** Only in `list_repos`: the latest call is at most `ACTIVE_WINDOW_MS` old. */
  active?: boolean;
};

/** Where a successful call puts its agent (ADR-016 §6 location table). */
export type PresencePlace =
  | { kind: "project"; root: string }
  | { kind: "repo"; repo: string; branch: string | null };

export type PresenceCall = { tool: string; kind: "read" | "write"; ok: boolean; place?: PresencePlace };

/** What the MCP wrapper records into — a separate parameter, never on the handler context. */
export type PresenceSink = { record: (identity: AgentIdentity | undefined, call: PresenceCall) => void };

export const ACTIVE_WINDOW_MS = 60_000;
export const EXPIRY_MS = 30 * 60_000;
export const MAX_ENTRIES = 32;
export const LOCATE_TTL_MS = 30_000;
export const BROADCAST_INTERVAL_MS = 1_000;
const LOCATE_CACHE_CAP = 256;

/** The preview's `agentKey` rule: bridge id, else name, else one shared `unnamed`. */
export function agentKey(identity: AgentIdentity | undefined): string {
  if (identity?.id) return `id:${identity.id}`;
  const name = identityName(identity);
  return name ? `name:${name}` : "unnamed";
}

export type PresenceRegistry = PresenceSink & {
  /** Live entries (expired ones dropped), most recent first; `active` set when `withActive`. */
  snapshot: (withActive: boolean) => AgentPresence[];
  /** Cancels the pending broadcast and waits for locates in flight (they run git inside project folders); nothing new starts afterwards. */
  close: () => Promise<void>;
};

export type PresenceOptions = {
  /** Maps a project root to its repository and branch; absent: every project root is a plain folder. */
  locate?: (dir: string) => Promise<LocatedRepo | null>;
  /** Receives the full snapshot (without `active`), at most once per `BROADCAST_INTERVAL_MS`. */
  broadcast?: (agents: AgentPresence[]) => void;
  /** No listener, no event. */
  hasClients?: () => boolean;
  now?: () => number;
};

export function createPresenceRegistry(options: PresenceOptions = {}): PresenceRegistry {
  const now = options.now ?? Date.now;
  const entries = new Map<string, AgentPresence>();
  const located = new Map<string, { at: number; value: { repo: string; branch: string } | null }>();
  const inflight = new Map<string, Promise<void>>();
  let timer: NodeJS.Timeout | undefined;
  let lastEmit = Number.NEGATIVE_INFINITY;
  let closed = false;

  function purge(): void {
    const cutoff = now() - EXPIRY_MS;
    for (const [key, entry] of entries) if (entry.last_at < cutoff) entries.delete(key);
    while (entries.size > MAX_ENTRIES) {
      let oldest: string | undefined;
      for (const [key, entry] of entries) if (oldest === undefined || entry.last_at < entries.get(oldest)!.last_at) oldest = key;
      entries.delete(oldest!);
    }
  }

  function snapshot(withActive: boolean): AgentPresence[] {
    purge();
    const at = now();
    return [...entries.values()]
      .sort((a, b) => b.last_at - a.last_at)
      .map((entry) => ({ ...entry, ...(entry.agent ? { agent: { ...entry.agent } } : {}), ...(withActive ? { active: at - entry.last_at <= ACTIVE_WINDOW_MS } : {}) }));
  }

  function emit(): void {
    timer = undefined;
    if (closed || !options.broadcast || options.hasClients?.() === false) return;
    lastEmit = now();
    try {
      options.broadcast(snapshot(false));
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
    }
  }

  function schedule(): void {
    if (closed || timer || !options.broadcast) return;
    const wait = Math.max(0, lastEmit + BROADCAST_INTERVAL_MS - now());
    if (wait === 0) {
      emit();
      return;
    }
    timer = setTimeout(emit, wait);
    timer.unref();
  }

  function remember(root: string, value: { repo: string; branch: string } | null): void {
    located.set(root, { at: now(), value });
    if (located.size > LOCATE_CACHE_CAP) {
      const cutoff = now() - LOCATE_TTL_MS;
      for (const [key, hit] of located) if (hit.at < cutoff) located.delete(key);
      if (located.size > LOCATE_CACHE_CAP) located.delete(located.keys().next().value!);
    }
  }

  /** Runs after the response, on a cache miss: the entry keeps its previous repo and branch until this settles; a throw keeps them for good. */
  function resolveLocation(root: string): void {
    if (!options.locate || closed || inflight.has(root)) return;
    const run = options
      .locate(root)
      .then((found) => {
        const value = found ? { repo: found.repo, branch: found.branch } : null;
        remember(root, value);
        // Every agent that came to this root while the locate ran gets the result, not only the one that started it.
        let changed = false;
        for (const entry of entries.values()) {
          if (entry.project !== root) continue;
          entry.repo = value?.repo ?? null;
          entry.branch = value?.branch ?? null;
          changed = true;
        }
        if (changed) schedule();
      })
      .catch(() => undefined)
      .finally(() => inflight.delete(root));
    inflight.set(root, run);
  }

  function record(identity: AgentIdentity | undefined, call: PresenceCall): void {
    try {
      const key = agentKey(identity);
      const agent = eventAgent(identity);
      const previous = entries.get(key);
      const entry: AgentPresence = {
        ...(agent ? { agent } : {}),
        last_at: now(),
        tool: call.tool,
        kind: call.kind,
        ok: call.ok,
        project: previous?.project ?? null,
        repo: previous?.repo ?? null,
        branch: previous?.branch ?? null,
      };
      entries.delete(key); // re-insert: Map order is not relied on, but keeps the entry fresh for eviction ties
      entries.set(key, entry);
      const place = call.ok ? call.place : undefined;
      if (place?.kind === "repo") {
        entry.project = null;
        entry.repo = place.repo;
        entry.branch = place.branch;
      } else if (place?.kind === "project") {
        entry.project = place.root;
        const hit = located.get(place.root);
        if (!options.locate) {
          entry.repo = null;
          entry.branch = null;
        } else if (hit && now() - hit.at <= LOCATE_TTL_MS) {
          entry.repo = hit.value?.repo ?? null;
          entry.branch = hit.value?.branch ?? null;
        } else {
          resolveLocation(place.root);
        }
      }
      purge();
      schedule();
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
    }
  }

  async function close(): Promise<void> {
    closed = true;
    if (timer) clearTimeout(timer);
    timer = undefined;
    await Promise.all(inflight.values());
  }

  return { record, snapshot, close };
}
