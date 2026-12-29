// The rows of the workspace's content column (CHR-1521, design components `ws-change-row`, `ws-branch-state`, `ws-row-tray`) and
// the keyed update that keeps them in place: a refresh only rebuilds what changed, and keeps the focus where it was.
// Names come from git and agent headers: they go in as text nodes, never as markup.

import { h, icon } from "./usecases-dom.js";
import { createAvatar } from "./agent-presence.js";
import { changedCell, stateOf, timeLabel, presenceText } from "./workspace-list.js";
import { agentStack } from "./workspace-agents-dom.js";

const STATE_ICONS = { gone: "cloud_off", "to-push": "upload", "to-pull": "download", "origin-only": "cloud", pushed: "cloud_done", "not-on-origin": "computer" };

/** The text with the part that matches `query` in a `<mark>`. */
export function marked(text, query) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return [text];
  return [text.slice(0, at), h("mark", null, text.slice(at, at + query.length)), text.slice(at + query.length)];
}

export function stateEl(state) {
  if (!state) return null;
  const mark = state.variant === "uncommitted" ? h("span", { class: "ws-state-mark", "aria-hidden": "true" }, h("span", { class: "ws-dot" })) : icon(STATE_ICONS[state.variant], "ws-state-mark");
  return h("span", { class: `ws-state ws-state--${state.variant}` }, mark, h("span", null, state.text));
}

function changesEl(cell, { pendingClass = false } = {}) {
  if ("note" in cell) return h("span", { class: `ws-changes-note${pendingClass ? " is-pending" : ""}` }, cell.note);
  return [cell.screens ? h("span", { class: "ws-screens" }, cell.screens) : null, cell.more ? h("span", { class: "ws-more" }, cell.more) : null];
}

/**
 * @typedef {{
 *   key: string, type: "branch" | "folder" | "project", layout: "recent" | "single" | "older",
 *   data: any, repo?: any, name: string, fullName: string, query?: string, now: number,
 *   agents?: import("./workspace-agents.js").AgentEntry[], opening?: boolean, projectsOpen?: boolean,
 * }} RowModel
 */

/** What makes a row look different: a row whose signature is unchanged keeps its element (and the focus on it). */
export function rowSignature(model) {
  const { data, repo, layout, name, query, opening, projectsOpen, now, agents = [] } = model;
  return JSON.stringify([layout, name, query, opening, projectsOpen, timeLabel(data.changed_at, now), data, repo?.url ?? null, repo?.name ?? repo?.repo, agents.map((a) => `${a.key}:${a.variant}:${a.slot}:${a.active}`)]);
}

/**
 * One row. The name is the button that opens it; "…" opens the menu.
 * @param {RowModel} model
 * @param {{ onOpen: (model: RowModel) => void, onMenu: (model: RowModel, trigger: HTMLElement) => void, onMenuDown: (model: RowModel) => void, onProjects: (model: RowModel) => void }} on
 */
export function rowEl(model, on) {
  const { key, type, layout, data, repo, name, fullName, query, now, agents = [] } = model;
  const time = timeLabel(data.changed_at, now);
  const cell = type === "branch" ? changedCell(data) : changedCell({ kind: "folder" });
  const state = type === "branch" ? stateOf(data, repo?.url ?? null) : null;

  const nameBtn = h("button", { type: "button", class: "ws-name", dataset: { focus: "name" }, "aria-label": name === fullName ? undefined : fullName, title: name === fullName ? undefined : fullName, onClick: () => on.onOpen(model) }, marked(name, query));
  const extra = [];
  if (data.default) extra.push(h("span", { class: "ws-badge" }, "default"));
  if (data.projects?.length > 1) extra.push(h("button", { type: "button", class: "ws-projects-chip", dataset: { focus: "projects" }, "aria-expanded": String(!!model.projectsOpen), onClick: () => on.onProjects(model) }, `${data.projects.length} projects`, icon(model.projectsOpen ? "expand_less" : "expand_more")));
  if (layout !== "recent" && agents.length > 0) extra.push(agentStack(agents, fullName));

  let sub = null;
  if (layout === "recent") {
    const source = type === "folder" ? "Folder without git" : repo ? (repo.name ?? repo.repo) : data.repo;
    const presence = presenceText(agents);
    // An active agent's line names the time itself: the hover time would say it a second time.
    const timed = !!time && agents.some((a) => a.active);
    sub = h(
      "span",
      { class: "ws-sub" },
      icon(type === "folder" ? "folder" : repo?.kind === "external" ? "source" : "folder_open"),
      h("span", { class: "ws-sub-source" }, marked(source, type === "folder" ? undefined : query)),
      presence ? [createAvatar({ initial: agents[0].initial, slot: agents[0].slot, variant: agents[0].variant }), h("span", { class: "ws-presence" }, timed ? `${presence}, last change ${time === "Just now" ? "just now" : time}` : presence)] : null,
      time && !timed ? h("span", { class: "ws-sub-time", "aria-hidden": "true" }, time) : null,
    );
  }

  const changes = model.opening
    ? h("span", { class: "ws-changes-note", role: "status" }, "Opening, creating its folder…")
    : changesEl(cell, { pendingClass: !!data.changed_pending });

  return h(
    "li",
    {
      class: `ws-row ws-row--${layout}${model.opening ? " is-opening" : ""}`,
      dataset: { key, branch: data.branch },
      onClick: (evt) => {
        if (!evt.target.closest("button")) on.onOpen(model);
      },
    },
    h("div", { class: "ws-main" }, h("div", { class: "ws-title" }, nameBtn, extra), sub),
    h("div", { class: "ws-changes" }, changes),
    h("div", { class: "ws-state-cell" }, stateEl(state)),
    h("div", { class: "ws-time" }, model.opening ? icon("progress_activity", "ws-spin") : [h("span", { class: "ws-time-text" }, time), h("span", { class: "ws-open-pill", "aria-hidden": "true" }, "Open")]),
    h("button", { type: "button", class: "ws-row-more", dataset: { focus: "more" }, "aria-label": `More actions for ${fullName}`, "aria-haspopup": "menu", title: "More actions", onPointerdown: () => on.onMenuDown(model), onClick: (evt) => on.onMenu(model, evt.currentTarget) }, icon("more_horiz")),
  );
}

export function skeletonRow(layout) {
  const bar = (name) => h("span", { class: `ws-skeleton ws-skeleton--${name}` });
  return h("li", { class: `ws-row ws-row--${layout} is-skeleton`, "aria-hidden": "true" }, h("div", { class: "ws-main" }, bar("name"), bar("sub")), bar("changes"), bar("state"), bar("time"));
}

/** A tray below a row. `content` are nodes. */
export function trayEl(...content) {
  return h("li", { class: "ws-tray" }, h("div", { class: "ws-tray-card" }, content));
}

/**
 * Updates `parent`'s children to `items`, keeping every node whose signature is unchanged, moving nodes only when the order
 * changes.
 * @param {HTMLElement} parent
 * @param {{ key: string, sig: string, build: () => HTMLElement, update?: (node: HTMLElement) => void }[]} items
 */
export function reconcile(parent, items) {
  const old = new Map([...parent.children].map((c) => [/** @type {HTMLElement} */ (c).dataset.rk, /** @type {HTMLElement} */ (c)]));
  // What is gone goes first: then the nodes that stay are not moved past it, and keep the focus.
  const wanted = new Set(items.map((item) => item.key));
  for (const [rk, node] of old) {
    if (wanted.has(rk)) continue;
    node.remove();
    old.delete(rk);
  }
  let index = 0;
  for (const item of items) {
    let node = old.get(item.key);
    if (!node || node.dataset.sig !== item.sig) {
      const next = item.build();
      next.dataset.rk = item.key;
      next.dataset.sig = item.sig;
      if (node) node.replaceWith(next);
      node = next;
    }
    old.delete(item.key);
    item.update?.(node);
    if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
    index++;
  }
  while (parent.children.length > index) parent.lastElementChild.remove();
}
