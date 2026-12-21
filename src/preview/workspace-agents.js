// Who works where, as the Open view shows it (CHR-1453, ADR-016 §6, design tag note chr-1449). Pure: no DOM, no clock of its own.
//
// The daemon holds the presence of every agent that called an artisign tool (in memory, from MCP calls only). The preview gets
// it twice: the `agents` field of `list_repos` (the first state and every resync) and the daemon-wide `agents` event on /events
// (a full snapshot whenever something changed, at most once a second). Both are the same list, so the registry here only ever
// replaces its list. What the preview adds is `active`: computed from `last_at` with the same IDLE_AFTER_MS the Agent bar uses,
// and the 30-minute cut after which an entry is no longer shown.

import { IDLE_AFTER_MS } from "./agent-bar.js";
import { agentKey, AGENT_SLOTS, MAX_STACK } from "./agent-registry.js";

/** An entry whose latest call is older than this is not shown. */
export const HIDE_AFTER_MS = 30 * 60_000;

const UNNAMED = "Agent";

/**
 * @typedef {{ agent?: { id?: string, name?: string, client?: string }, last_at: number, tool: string, kind: "read" | "write", ok: boolean, project: string | null, repo: string | null, branch: string | null }} Presence
 * @typedef {{
 *   key: string, name: string, client: string, initial: string, slot: number,
 *   active: boolean, variant: "reading" | "writing" | "failed" | "present",
 *   tool: string, kind: "read" | "write", ok: boolean, last_at: number,
 *   repo: string | null, branch: string | null, project: string | null,
 * }} AgentEntry
 */

/** @param {number} ms */
export function ageText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.floor(m / 60)} h ago`;
}

/** "Idle for 4 min": the time since the latest call, without "ago". */
function idleFor(ms) {
  const m = Math.max(1, Math.floor(ms / 60_000));
  return m < 60 ? `Idle for ${m} min` : `Idle for ${Math.floor(m / 60)} h`;
}

/**
 * The agents of the daemon as the view shows them. A colour slot is the first free of the five in order of first appearance and
 * stays with the agent for as long as the agent is in the list.
 */
export function createWorkspaceAgents() {
  /** @type {Presence[]} */
  let list = [];
  /** @type {Map<string, number>} key → colour slot */
  let slots = new Map();

  return {
    /**
     * Replaces the list with the daemon's latest snapshot.
     * @param {Presence[] | undefined} agents
     */
    set(agents) {
      list = Array.isArray(agents) ? agents : [];
      const next = new Map();
      const keys = [...new Set([...list].sort((a, b) => a.last_at - b.last_at).map((p) => agentKey(p.agent)))];
      for (const key of keys) if (slots.has(key)) next.set(key, slots.get(key));
      let created = next.size;
      for (const key of keys) {
        if (next.has(key)) continue;
        const used = new Set(next.values());
        let slot = 0;
        for (let s = 1; s <= AGENT_SLOTS; s++) if (!used.has(s)) { slot = s; break; }
        next.set(key, slot || (created % AGENT_SLOTS) + 1);
        created++;
      }
      slots = next;
    },

    /**
     * Everyone whose latest call is at most 30 minutes old, the most recent first; the active ones before the idle ones.
     * @param {number} now
     * @returns {AgentEntry[]}
     */
    entries(now) {
      const out = [];
      for (const p of list) {
        const age = now - p.last_at;
        if (age > HIDE_AFTER_MS) continue;
        const key = agentKey(p.agent);
        const name = agentName(p.agent);
        const active = age <= IDLE_AFTER_MS;
        out.push({
          key,
          name,
          client: p.agent?.client ?? "",
          initial: (Array.from(name.trim())[0] ?? "A").toUpperCase(),
          slot: slots.get(key) ?? 1,
          active,
          variant: !active ? "present" : !p.ok ? "failed" : p.kind === "write" ? "writing" : "reading",
          tool: p.tool,
          kind: p.kind,
          ok: p.ok,
          last_at: p.last_at,
          repo: p.repo ?? null,
          branch: p.branch ?? null,
          project: p.project ?? null,
        });
      }
      return out.sort((a, b) => Number(b.active) - Number(a.active) || b.last_at - a.last_at);
    },

    /**
     * Milliseconds until the picture changes by itself (an agent turns idle, one drops out); null when nobody is listed.
     * @param {number} now
     * @returns {number | null}
     */
    nextChange(now) {
      let next = Infinity;
      for (const p of list) {
        for (const at of [p.last_at + IDLE_AFTER_MS + 1, p.last_at + HIDE_AFTER_MS + 1]) if (at > now && at < next) next = at;
      }
      return next === Infinity ? null : next - now;
    },
  };
}

/** What an agent is called: its role, else its client, else "Agent". */
export function agentName(agent) {
  return agent?.name ?? agent?.client ?? UNNAMED;
}

/**
 * The small line after the name: the client ("Claude Code") when the agent has a role; "no name sent" for the unnamed one; for an
 * agent known only by its client, the session id, but only when another agent goes by the same name.
 * @param {AgentEntry} entry
 * @param {AgentEntry[]} all
 */
export function clientLine(entry, all) {
  if (entry.key === "unnamed") return "no name sent";
  if (entry.client && entry.client !== entry.name) return entry.client;
  const twin = all.some((other) => other !== entry && other.name === entry.name);
  return twin && entry.key.startsWith("id:") ? `session ${entry.key.slice(3, 7)}` : "";
}

/** The state word of a row of the Agents section: "Writing", "Reading", "Last call failed", "Idle for 4 min". */
export function stateWord(entry, now) {
  if (!entry.active) return idleFor(now - entry.last_at);
  return entry.variant === "failed" ? "Last call failed" : entry.variant === "writing" ? "Writing" : "Reading";
}

// ---- where an agent is -------------------------------------------------------------------------

/** @param {AgentEntry} entry @param {string} repo */
export const inRepo = (entry, repo) => entry.repo === repo;
/** @param {AgentEntry} entry @param {string} repo @param {string} branch */
export const inBranch = (entry, repo, branch) => entry.repo === repo && entry.branch === branch;
/** An agent in a plain folder: no repository, and its project is exactly one of the folder group's project roots (a nested group never claims the projects of its parent). */
export const inFolder = (entry, folder) => entry.repo === null && entry.project !== null && folder.projects.some((p) => p.root === entry.project);

/**
 * Where an agent is, in words: "library-app › feature/loan-reminders", "library-app", or the folder's name.
 * @param {AgentEntry} entry
 * @param {{ repoName: (id: string) => string, folderName: (project: string) => string }} names
 */
export function placeText(entry, names) {
  if (entry.repo !== null) return entry.branch ? `${names.repoName(entry.repo)} › ${entry.branch}` : names.repoName(entry.repo);
  return entry.project ? names.folderName(entry.project) : "";
}

// ---- stacks and their words --------------------------------------------------------------------

/** "a", "a and b", "a, b and c". */
function joinNames(names) {
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** What one agent does, as a clause: "Dex is writing", "Mira's last call failed", "Agent is idle". */
export function agentClause(entry, { withClient = false } = {}) {
  const who = withClient && entry.client && entry.client !== entry.name ? `${entry.name} (${entry.client})` : entry.name;
  if (!entry.active) return `${who} is idle`;
  if (entry.variant === "failed") return `${who}'s last call failed`;
  return `${who} is ${entry.variant === "writing" ? "writing" : "reading"}`;
}

/**
 * What a group of avatars on one row stands for: the avatars (oldest call first, so the newest is rightmost and on top), the "+n"
 * for those that do not fit, and the one label of the whole group naming every agent and what it does.
 * @param {AgentEntry[]} agents
 * @param {string} where "library-app", "design/login"
 * @returns {{ shown: AgentEntry[], more: number, label: string }}
 */
export function describeAgents(agents, where) {
  const ordered = [...agents].sort((a, b) => a.last_at - b.last_at);
  const shown = ordered.slice(-MAX_STACK);
  const names = new Set();
  const repeated = new Set();
  for (const a of ordered) (names.has(a.name) ? repeated : names).add(a.name);
  const clauses = [...ordered].reverse().map((a) => agentClause(a, { withClient: repeated.has(a.name) }));
  return { shown, more: ordered.length - shown.length, label: `${joinNames(clauses)} in ${where}` };
}

/** The heading count of the Agents section: "2 active · 1 idle", "5 active", "1 idle", "None". */
export function countText(entries) {
  const active = entries.filter((e) => e.active).length;
  const idle = entries.length - active;
  const parts = [];
  if (active > 0) parts.push(`${active} active`);
  if (idle > 0) parts.push(`${idle} idle`);
  return parts.length ? parts.join(" · ") : "None";
}
