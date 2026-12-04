// CHR-1268 — the Comments tool's thread list (design `comments-panel`): the shown scope's threads in the right column, Open | Resolved, a row per thread; a row opens that thread's pin popover on the canvas. Pure rendering — app.js owns the data and hands in `onOpen`.

import { icon } from "./icons.js";
import { lastAuthorOf, markLastAuthor } from "./comment-last.js";
import { authorLabel, bareId, numberThreads, relativeTime, threadKind } from "./comment-canvas.js";

/**
 * @typedef {{ id: string, node_id: string | null, screen?: string, author: "human" | "agent", agent?: string, status: "open" | "resolved", detached: boolean, variant?: string }} PanelThread
 * @typedef {{ id: string, text: string, author: "human" | "agent", agent?: string, parent_id: string | null, ts: string }} PanelComment
 * @typedef {{ id: string, number: number, kind: "open" | "detached" | "resolved", author: "human" | "agent", agent?: string, node: string | null, time: string, preview: string, variant: string | null, screen: string | null, label: string }} PanelRow
 */

/**
 * The list rows of one tab. Detached threads come first (they need attention), then the log order; a thread keeps its number across tabs.
 * @param {PanelThread[]} threads in log order
 * @param {PanelComment[]} comments every message of the scope, in log order
 * @param {"open" | "resolved"} tab
 * @param {{ now?: number, variantLabel?: (variant: string) => string, perScreen?: boolean, nodeLabel?: (ref: string) => string }} [opts] `variantLabel` names a mockup variant (its column letter); `perScreen`: the threads are the Board's, of many screens — each is numbered among its own screen's (as its pin is) and its row names the screen; `nodeLabel` (the Use Cases views, CHR-1328): the card's readable name for an anchor ref, shown in the row's node chip instead of the raw ref (a detached thread keeps its raw ref)
 * @returns {PanelRow[]}
 */
export function panelRows(threads, comments, tab, { now = Date.now(), variantLabel, perScreen = false, nodeLabel } = {}) {
  const numbers = perScreen ? new Map([...new Set(threads.map((t) => t.screen))].flatMap((screen) => [...numberThreads(threads.filter((t) => t.screen === screen))])) : numberThreads(threads);
  const rows = threads
    .filter((t) => (tab === "resolved" ? t.status === "resolved" : t.status === "open"))
    .map((t) => {
      const messages = comments.filter((c) => c.id === t.id || c.parent_id === t.id);
      const last = messages[messages.length - 1];
      const kind = threadKind(t);
      const who = lastAuthorOf(t, last);
      const variant = t.variant !== undefined && variantLabel ? variantLabel(t.variant) : null;
      const node = nodeLabel && t.node_id !== null && !t.detached ? nodeLabel(t.node_id) : nodeLabel ? t.node_id : bareId(t.node_id);
      return {
        id: t.id,
        number: /** @type {number} */ (numbers.get(t.id)),
        kind,
        author: who.author, // CHR-1359: the last author, not the opener
        ...(who.agent ? { agent: who.agent } : {}),
        node,
        time: relativeTime(last?.ts, now),
        preview: last ? `${authorLabel(last)}: ${last.text}` : "",
        variant,
        screen: perScreen ? (t.screen ?? null) : null,
        label: `Comment ${numbers.get(t.id)}${variant ? ` in variant ${variant}` : ""}${perScreen && t.screen ? ` in ${t.screen}` : ""} on ${node ?? (nodeLabel ? "the card" : "the whole screen")}${kind === "detached" ? ", detached" : ""}${kind === "resolved" ? ", resolved" : ""}`,
      };
    });
  return [...rows.filter((r) => r.kind === "detached"), ...rows.filter((r) => r.kind !== "detached")];
}

/**
 * The foot line under the list: what a row does, and what detached means.
 * @param {PanelRow[]} rows
 * @param {"open" | "resolved"} tab
 * @param {{ cards?: boolean }} [opts] `cards`: the Use Cases views' words (CHR-1328)
 * @returns {string}
 */
export function panelFootText(rows, tab, { cards = false } = {}) {
  if (cards) {
    if (tab === "resolved") return "Resolved pins show on the canvas while this tab is open. Reopen a thread from its popover.";
    if (rows.some((r) => r.kind === "detached")) return "Detached threads lost their card. Open one to move it or resolve it.";
    return "Select a thread to show its card on the canvas. Reply and resolve in its popover.";
  }
  if (tab === "resolved") return "Resolved pins show on the canvas while this tab is open. Reopen a thread from its popover.";
  if (rows.some((r) => r.kind === "detached")) return "Detached threads lost their element. Open one to move it or resolve it.";
  return "Select a thread to open it on the canvas. Reply and resolve in its popover.";
}

/**
 * Draws the list.
 * @param {{ tabOpenEl: HTMLElement, tabResolvedEl: HTMLElement, countOpenEl: HTMLElement, countResolvedEl: HTMLElement, listEl: HTMLElement, emptyEl: HTMLElement, footEl: HTMLElement }} els
 * @param {{ threads: PanelThread[], comments: PanelComment[], tab: "open" | "resolved", activeId: string | null, variantLabel?: (variant: string) => string, perScreen?: boolean, onOpen: (id: string) => void, nodeLabel?: (ref: string) => string }} data `nodeLabel`: see panelRows; it also puts the Use Cases views' words on the foot line
 */
export function renderCommentsPanel(els, { threads, comments, tab, activeId, variantLabel, perScreen, onOpen, nodeLabel }) {
  const openCount = threads.filter((t) => t.status === "open").length;
  const resolvedCount = threads.length - openCount;
  els.countOpenEl.textContent = String(openCount);
  els.countResolvedEl.textContent = String(resolvedCount);
  els.tabOpenEl.setAttribute("aria-selected", String(tab === "open"));
  els.tabResolvedEl.setAttribute("aria-selected", String(tab === "resolved"));
  els.tabOpenEl.tabIndex = tab === "open" ? 0 : -1;
  els.tabResolvedEl.tabIndex = tab === "resolved" ? 0 : -1;
  els.listEl.setAttribute("aria-labelledby", tab === "open" ? els.tabOpenEl.id : els.tabResolvedEl.id);

  const rows = panelRows(threads, comments, tab, { variantLabel, perScreen, nodeLabel });
  els.listEl.replaceChildren(
    ...rows.map((row) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "comment-row";
      btn.dataset.thread = row.id;
      btn.dataset.state = row.kind;
      markLastAuthor(btn, row); // CHR-1334/CHR-1359: the row takes the colour of the thread's last author
      btn.setAttribute("aria-label", `${row.label}: ${row.preview}`);
      btn.setAttribute("aria-current", String(row.id === activeId));
      if (row.id === activeId) btn.classList.add("is-active");

      const num = document.createElement("span");
      num.className = "comment-row-num";
      num.dataset.kind = row.author;
      num.dataset.state = row.kind;
      num.setAttribute("aria-hidden", "true");
      if (row.kind === "resolved") num.append(icon("check"));
      else num.textContent = String(row.number);

      const head = document.createElement("span");
      head.className = "comment-row-head";
      if (row.screen) {
        const screen = document.createElement("span");
        screen.className = "comment-row-variant";
        screen.textContent = row.screen;
        head.append(screen);
      }
      if (row.variant) {
        const letter = document.createElement("span");
        letter.className = "comment-row-variant";
        letter.textContent = row.variant;
        head.append(letter);
      }
      const node = document.createElement("code");
      node.className = "comment-row-node";
      node.textContent = row.node ?? (nodeLabel ? "card" : "screen");
      if (nodeLabel && row.node) node.title = row.node;
      if (nodeLabel && row.kind === "detached") node.classList.add("is-detached"); // the raw anchor, struck through
      head.append(node);
      if (row.kind === "detached") {
        const tag = document.createElement("span");
        tag.className = "comment-row-tag";
        tag.textContent = "Detached";
        head.append(tag);
      }
      const time = document.createElement("span");
      time.className = "comment-row-time";
      time.textContent = row.time;

      const text = document.createElement("span");
      text.className = "comment-row-text";
      text.textContent = row.preview;

      btn.append(num, head, time, text);
      btn.addEventListener("click", () => onOpen(row.id));
      li.append(btn);
      return li;
    }),
  );

  els.emptyEl.hidden = rows.length > 0;
  els.emptyEl.textContent = tab === "resolved" ? "No resolved comments." : "No open comments. Use Comment to start a thread.";
  els.footEl.hidden = rows.length === 0;
  els.footEl.textContent = panelFootText(rows, tab, { cards: nodeLabel !== undefined });
}
