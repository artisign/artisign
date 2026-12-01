// CHR-1342 — who the connected agents are, as the avatars show them (design CHR-1340, tag note `chr-1340`).
//
// One entry per agent: a colour slot kept for the whole session, the name it goes by and its latest call.
// Everything here is pure (no DOM, no clock of its own): the avatar layer (agent-presence.js) draws what
// `buildSpots` returns, app.js places the agents on the view that is open, and the later placements (nav
// entries, tabs, the Agent bar, the in-view anchors of the other views) read the same registry.

import { IDLE_AFTER_MS } from "./agent-bar.js";
import { highlightDurationMs, WRITE_RERENDER_GRACE_MS } from "./activity.js";

/** The palette: `--chrome-agent-1` … `-5` (and `-on` for the initial). */
export const AGENT_SLOTS = 5;
/** An avatar group shows at most this many avatars; more agents on one spot add a "+n". */
export const MAX_STACK = 3;

/** An event without an agent is one unnamed agent: a client that sent no identity at all. */
const UNNAMED = "Agent";

/**
 * The key an agent is told apart by: its bridge id, else its name, else "the" unnamed agent.
 * @param {{ id?: string, name?: string, client?: string } | undefined} agent the activity event's `agent`
 * @returns {string}
 */
export function agentKey(agent) {
  if (agent?.id) return `id:${agent.id}`;
  const name = agent?.name ?? agent?.client;
  return name ? `name:${name}` : "unnamed";
}

/** What the agent is called: its role (`name`, which falls back to the client in the event), else "Agent". */
export function agentName(agent) {
  return agent?.name ?? agent?.client ?? UNNAMED;
}

/** The letter in the avatar: the first letter of the name, upper-cased. */
export function agentInitial(name) {
  return (Array.from(name.trim())[0] ?? "A").toUpperCase();
}

/**
 * @typedef {{ id?: string, name?: string, client?: string }} AgentIdentity
 * @typedef {{ key: string, name: string, slot: number, order: number, last: object }} AgentEntry
 */

/**
 * The agents of this session. A colour slot is the first free of the five in connection order and stays with the
 * agent; with all five taken the next agent wraps round (the 6th takes slot 1).
 */
export function createAgentRegistry() {
  /** @type {Map<string, AgentEntry>} */
  let agents = new Map();
  let connected = 0;

  function slotFor() {
    const used = new Set([...agents.values()].map((a) => a.slot));
    for (let slot = 1; slot <= AGENT_SLOTS; slot++) if (!used.has(slot)) return slot;
    return (connected % AGENT_SLOTS) + 1;
  }

  return {
    /**
     * Notes one activity event: the agent's latest call (a failed one stays on the avatar until the agent's next call).
     * @param {{ agent?: AgentIdentity, at: number }} event
     * @returns {AgentEntry}
     */
    record(event) {
      const key = agentKey(event.agent);
      const name = agentName(event.agent);
      let entry = agents.get(key);
      if (!entry) {
        entry = { key, name, slot: slotFor(), order: connected++, last: event };
        agents.set(key, entry);
      } else {
        entry.name = name;
        entry.last = event;
      }
      return entry;
    },
    /** Every agent seen in this session, in connection order. @returns {AgentEntry[]} */
    entries() {
      return [...agents.values()];
    },
    /** Forgets everyone (another project, a reload): the next agents take the slots from 1 again. */
    reset() {
      agents = new Map();
      connected = 0;
    },
  };
}

/**
 * @typedef {{
 *   key: string, name: string, initial: string, slot: number, order: number,
 *   variant: "reading" | "writing" | "failed" | "present", idle: boolean, event: object,
 * }} AgentView
 */

/**
 * The small line after an agent's name in the Agent bar's roster (design `agent-row`): its client ("Claude Code") when it has a role; for an agent known only by its client, the session id, but only when another agent goes by the same name.
 * @param {AgentEntry} entry
 * @param {AgentEntry[]} entries everyone seen in this session
 * @returns {string}
 */
export function agentClientLine(entry, entries) {
  const agent = entry.last.agent;
  if (agent?.name && agent.client && agent.name !== agent.client) return agent.client;
  const twin = entries.some((other) => other !== entry && other.name === entry.name);
  return twin && agent?.id ? `session ${agent.id.slice(0, 4)}` : "";
}

/**
 * What an agent looks like at `now` (design `agent-avatar` states): the badge of its latest call shows for as long as the
 * node highlight does, a failed call's "!" until the agent's next call; the agent is idle once its latest call is older than
 * the Agent bar's idle time (so it leaves the canvas and rests in the bar).
 * @param {AgentEntry} entry
 * @param {number} now
 * @returns {AgentView}
 */
export function agentView(entry, now) {
  const event = entry.last;
  const age = now - event.at;
  /** @type {AgentView["variant"]} */
  let variant = "present";
  if (!event.ok) variant = "failed";
  else if (age < highlightDurationMs(event.kind)) variant = event.kind === "write" ? "writing" : "reading";
  return { key: entry.key, name: entry.name, initial: agentInitial(entry.name), slot: entry.slot, order: entry.order, variant, idle: age > IDLE_AFTER_MS, event };
}

/**
 * The next moment (epoch ms, after `now`) at which any agent's look changes by itself: a badge runs out, a write's node
 * should have re-rendered, an agent turns idle. Null when nothing is pending.
 * @param {AgentEntry[]} entries
 * @param {number} now
 * @returns {number | null}
 */
export function nextViewChange(entries, now) {
  let next = Infinity;
  for (const { last } of entries) {
    if (now - last.at > IDLE_AFTER_MS) continue;
    const moments = [last.at + highlightDurationMs(last.kind), last.at + WRITE_RERENDER_GRACE_MS, last.at + IDLE_AFTER_MS + 1];
    for (const moment of moments) if (moment > now && moment < next) next = moment;
  }
  return next === Infinity ? null : next;
}

/**
 * @param {string[]} names
 * @returns {string} "a", "a and b", "a, b and c"
 */
function joinNames(names) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The verb an avatar's badge stands for, as it reads inside a list of agents ("ux reading"). */
const BADGE_WORD = { reading: " reading", writing: " writing", failed: " failed", present: "" };

/**
 * What a group of avatars on one spot shows: the avatars (newest rightmost), the "+n" for the ones that do not fit, the
 * flag's words and the one `aria-label` of the whole group.
 * @param {AgentView[]} agents oldest call first
 * @param {string} where where they are, in words ("home" or "the whole screen of home")
 * @returns {{ shown: AgentView[], more: number, flag: string, label: string }}
 */
export function describeStack(agents, where) {
  const newest = agents[agents.length - 1];
  const shown = agents.slice(-MAX_STACK);
  const more = agents.length - shown.length;
  if (agents.length === 1) {
    const label = {
      writing: `${newest.name} is writing ${where}`,
      reading: `${newest.name} is reading ${where}`,
      failed: `${newest.name}'s last call failed at ${where}`,
      present: `${newest.name} is at ${where}`,
    }[newest.variant];
    return { shown, more, flag: newest.name, label };
  }
  const names = [...agents].reverse().slice(0, MAX_STACK).map((a) => `${a.name}${BADGE_WORD[a.variant]}`);
  const rest = agents.length - names.length;
  const list = rest > 0 ? `${names.join(", ")} and ${rest} more` : joinNames(names);
  return { shown, more, flag: `${newest.name} and ${agents.length - 1} more`, label: `${agents.length} agents on ${where}: ${list}` };
}

/**
 * @typedef {{ view: AgentView, surface: string, anchorId: string, x: number, y: number, where: string, align?: "start" | "end", noFlag?: boolean }} Placement
 * One agent at one point of a surface: `surface` is the area it lives in (a screen's canvas, the Board), `anchorId` the
 * thing it is at (a node, a tile edge), `x`/`y` the layer position of the group's top-left corner (its top-right with
 * `align: "end"`); `noFlag`: the avatars alone, without the name flag (a persona's or data object's line, CHR-1345).
 *
 * @typedef {{
 *   key: string, surface: string, anchorId: string, x: number, y: number, align: "start" | "end", noFlag: boolean,
 *   agents: AgentView[], shown: AgentView[], more: number, flag: string, label: string,
 * }} Spot
 */

/**
 * Groups placements into the spots the layer draws. Agents at the same anchor stack (newest call rightmost); an agent alone
 * keeps one element across its moves (so it glides from anchor to anchor), a stack is an element of its own.
 * @param {Placement[]} placements
 * @returns {Spot[]}
 */
export function buildSpots(placements) {
  /** @type {Map<string, Placement[]>} */
  const groups = new Map();
  for (const placement of placements) {
    const id = `${placement.surface}|${placement.anchorId}`;
    groups.set(id, [...(groups.get(id) ?? []), placement]);
  }
  return [...groups.entries()].map(([id, members]) => {
    members.sort((a, b) => a.view.event.at - b.view.event.at || a.view.order - b.view.order);
    const first = members[0];
    const agents = members.map((m) => m.view);
    return {
      key: agents.length === 1 ? `agent:${agents[0].key}` : `stack:${id}`,
      surface: first.surface,
      anchorId: first.anchorId,
      x: first.x,
      y: first.y,
      align: first.align ?? "start",
      noFlag: first.noFlag === true,
      agents,
      ...describeStack(agents, first.where),
    };
  });
}
