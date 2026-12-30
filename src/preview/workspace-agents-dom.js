// The agent parts of the workspace (CHR-1453, design `workspace-view`, tag note chr-1449): the avatar stack on a row and the Agents
// section of the sidebar. The data and the words are workspace-agents.js; the avatar is the
// shared one of agent-presence.js. Names and tool names come from agent headers: they go in as text, never as markup.

import { h } from "./usecases-dom.js";
import { createAvatar } from "./agent-presence.js";
import { clientLine, describeAgents, placeText, stateWord } from "./workspace-agents.js";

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
  const status = place ? `${stateWord(agent, now)} \u00b7 ${place}` : stateWord(agent, now);
  return h(
    "li",
    { class: "ws-agent-item", role: "none" },
    h(
      "button",
      { type: "button", class: `ws-agent-row${agent.variant === "failed" ? " is-failed" : ""}${agent.active ? "" : " is-idle"}`, disabled: onPick === null, title: [agent.name, client, status].filter(Boolean).join(", "), dataset: { agent: agent.key }, onClick: onPick ?? undefined },
      h("span", { class: "ws-agent-avatar" }, avatarOf(agent)),
      h(
        "span",
        { class: "ws-agent-text" },
        h("span", { class: "ws-agent-name" }, h("b", null, agent.name), client ? h("span", { class: "ws-agent-client" }, client) : null),
        h("span", { class: "ws-agent-status" }, status),
      ),
    ),
  );
}
