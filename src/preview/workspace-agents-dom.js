// The agent parts of the Open view (CHR-1453, design `workspace-view`, tag note chr-1449): the avatar stack on a row, the Agents
// section of the sidebar and the tray of the selected branch. The data and the words are workspace-agents.js; the avatar is the
// shared one of agent-presence.js. Names and tool names come from agent headers: they go in as text, never as markup.

import { h } from "./usecases-dom.js";
import { createAvatar } from "./agent-presence.js";
import { ageText, agentClause, clientLine, describeAgents, placeText, stateWord } from "./workspace-agents.js";

const avatarOf = (agent) => createAvatar({ initial: agent.initial, slot: agent.slot, variant: agent.variant });

/**
 * The stack on a repository, folder or branch row: at most three avatars (newest rightmost and on top), a "+n" for the rest, one
 * `role=img` with a label that names every agent and what it does. Null when nobody is there.
 * @param {import("./workspace-agents.js").AgentEntry[]} agents
 * @param {string} where
 */
export function agentStack(agents, where) {
  if (agents.length === 0) return null;
  const { shown, more, label } = describeAgents(agents, where);
  const parts = [];
  if (more > 0) parts.push(createAvatar({ initial: `+${more}`, slot: 1, variant: "more" }));
  for (const agent of shown) parts.push(avatarOf(agent));
  parts.forEach((part, index) => part.style.setProperty("--stack-index", String(index + 1)));
  return h("span", { class: "ws-agent-stack", role: "img", "aria-label": label }, parts);
}

/** What the stack looks like, so a row is only touched when it changed. */
export const stackSignature = (agents, where) => (agents.length === 0 ? "" : `${where}|${agents.map((a) => `${a.key}:${a.variant}:${a.slot}`).join(",")}`);

/**
 * One row of the Agents section: a native button with the avatar, name · client, and the state and place. A row without a place
 * the view can show (a repository that is not listed, a project in no listed folder) is a disabled button.
 * @param {import("./workspace-agents.js").AgentEntry} agent
 * @param {import("./workspace-agents.js").AgentEntry[]} all
 * @param {{ now: number, names: Parameters<typeof placeText>[1], onPick: (() => void) | null }} ctx
 */
export function agentRow(agent, all, { now, names, onPick }) {
  const client = clientLine(agent, all);
  const place = placeText(agent, names);
  return h(
    "li",
    { class: "ws-agent-item", role: "none" },
    h(
      "button",
      { type: "button", class: `ws-agent-row${agent.variant === "failed" ? " is-failed" : ""}${agent.active ? "" : " is-idle"}`, disabled: onPick === null, dataset: { agent: agent.key }, onClick: onPick ?? undefined },
      h("span", { class: "ws-agent-avatar" }, avatarOf(agent)),
      h(
        "span",
        { class: "ws-agent-text" },
        h("span", { class: "ws-agent-name" }, h("b", null, agent.name), client ? h("span", { class: "ws-agent-client" }, client) : null),
        h("span", { class: "ws-agent-status" }, place ? `${stateWord(agent, now)} \u00b7 ${place}` : stateWord(agent, now)),
      ),
    ),
  );
}

/**
 * The tray of the selected branch: who works in it, from the same data. One agent is a sentence; several are a list. Not a live
 * region: it follows the presence without announcing every change.
 * @param {import("./workspace-agents.js").AgentEntry[]} agents the agents of this branch
 * @param {number} now
 */
export function agentTray(agents, now) {
  if (agents.length === 0) return null;
  const line = (agent) => `${agentClause(agent, { withClient: true })} \u00b7 ${agent.tool}, ${ageText(now - agent.last_at)}`;
  if (agents.length === 1) {
    const agent = agents[0];
    const clause = agentClause(agent);
    return h(
      "div",
      { class: "ws-agent-tray", "aria-live": "off", id: "ws-agent-tray" },
      h("span", { class: "ws-agent-tray-line" }, avatarOf(agent), h("span", null, h("b", null, agent.name), clause.slice(agent.name.length), ` in this branch. Last call: ${agent.tool}, ${ageText(now - agent.last_at)}.`)),
    );
  }
  const ordered = [...agents].sort((a, b) => b.last_at - a.last_at);
  return h(
    "div",
    { class: "ws-agent-tray", "aria-live": "off", id: "ws-agent-tray" },
    h("strong", { class: "ws-agent-tray-title" }, `${agents.length} agents in this branch`),
    h(
      "ul",
      { class: "ws-agent-tray-list" },
      ordered.map((agent) => h("li", { class: "ws-agent-tray-line" }, avatarOf(agent), h("span", null, line(agent)))),
    ),
  );
}
