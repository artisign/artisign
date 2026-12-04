// CHR-1359 — a thread wears the colour of the author of its newest message (design CHR-1369, tag note `chr-1359`).
//
// Pure helpers plus one lookup the app plugs in: the last author is derived from the thread's messages (no field in
// the comment model), and an agent's colour is its presence slot (CHR-1340, agent-registry.js). The DOM only gets
// data attributes; style.css turns them into `--comment-last-edge` / `--comment-last-w`, and only while the
// setting is on (`:root.comment-colours`), so switching the setting needs no re-render and "off" sets nothing.

/** @type {(agentName: string) => number | null} */
let slotLookup = () => null;

/**
 * Plugs in how an agent's name maps to its palette slot (1..5), or null when the agent has none in this session.
 * @param {(agentName: string) => number | null} fn
 */
export function setAgentSlotLookup(fn) {
  slotLookup = fn;
}

/**
 * The newest message of every thread, by thread id: the last of its messages in log order (the root, then its replies).
 * @template {{ id: string, parent_id: string | null }} M
 * @param {M[]} comments
 * @returns {Map<string, M>}
 */
export function lastMessages(comments) {
  const last = new Map();
  for (const c of comments) last.set(c.parent_id ?? c.id, c);
  return last;
}

/**
 * Who wrote last: the newest message's author, else the thread's opener.
 * @param {{ author: "human" | "agent", agent?: string }} thread
 * @param {{ author: "human" | "agent", agent?: string } | undefined} last
 * @returns {{ author: "human" | "agent", agent?: string }}
 */
export function lastAuthorOf(thread, last) {
  const src = last ?? thread;
  return src.author === "agent" ? { author: "agent", ...(src.agent ? { agent: src.agent } : {}) } : { author: "human" };
}

/**
 * Marks a thread element (pin, popover, row) with its last author. `data-kind` is the kind (the soft fill),
 * `data-last-slot` the agent's palette slot when it has one.
 * @param {HTMLElement} el
 * @param {{ author: "human" | "agent", agent?: string }} who
 */
export function markLastAuthor(el, who) {
  el.dataset.kind = who.author;
  el.dataset.last = who.author;
  const slot = who.author === "agent" && who.agent ? slotLookup(who.agent) : null;
  if (slot) el.dataset.lastSlot = String(slot);
  else delete el.dataset.lastSlot;
}

/**
 * The name a pin's accessible name ends with: "last reply by review-agent" (colour is never the only cue).
 * @param {{ author: "human" | "agent", agent?: string }} who
 * @returns {string}
 */
export function lastAuthorName(who) {
  return who.author === "agent" ? who.agent || "Agent" : "you";
}
