// The "Projects" column (CHR-1521, design `ws-repo-row`): Recently changed, repositories, folders without git and the Agents
// section. The controller (workspace-view.js) says what is selected and what a repository's meta line says.

import { h, icon, fill } from "./usecases-dom.js";
import { setRovingTabindex } from "./menu-keys.js";
import { agentRow, agentStack } from "./workspace-agents-dom.js";
import { countText, inFolder, inRepo } from "./workspace-agents.js";
import { isExternal, repoName, shortenHome } from "./workspace-data.js";
import { reconcile } from "./workspace-rows.js";
import { timeAgo } from "./workspace-list.js";

/**
 * @param {{ listEl: HTMLElement, agentListEl: HTMLElement, agentCountEl: HTMLElement, agentEmptyEl: HTMLElement }} els
 */
export function createWorkspaceSidebar({ listEl, agentListEl, agentCountEl, agentEmptyEl }) {
  let agentSig = "";

  const slug = (text) => text.replace(/[^A-Za-z0-9_-]/g, "_");

  function rowItem({ id, iconName, name, meta, selected, onPick, stack, warn, busy, title, external, disabled }) {
    const sig = JSON.stringify([iconName, name, meta, selected, warn, busy, stack?.getAttribute("aria-label"), stack?.innerHTML]);
    return {
      key: id,
      sig,
      build: () =>
        h(
          "button",
          { type: "button", class: "ws-repo-row", role: "option", id, "aria-selected": String(selected), "aria-disabled": disabled ? "true" : undefined, "aria-busy": busy ? "true" : undefined, title, dataset: external ? { external: "true" } : {}, onClick: onPick },
          icon(selected && iconName === "folder" ? "folder_open" : iconName, "ws-repo-icon"),
          h("span", { class: "ws-repo-text" }, h("span", { class: "ws-repo-name" }, name), h("span", { class: "ws-repo-meta" }, meta)),
          stack,
          busy ? h("span", { class: "icon ws-repo-status ws-spin", role: "img", "aria-label": "Fetching from origin" }, "progress_activity") : null,
          warn && !busy ? h("span", { class: "icon ws-repo-status ws-repo-warn", role: "img", "aria-label": warn }, "warning") : null,
        ),
    };
  }

  const group = (key, label, items) => ({
    key,
    sig: label,
    build: () => h("div", { class: "ws-group", role: "group", "aria-label": label }, h("div", { class: "ws-group-label", role: "presentation" }, label), h("div", { class: "ws-group-rows", role: "presentation" })),
    update: (node) => reconcile(/** @type {HTMLElement} */ (node.lastElementChild), items),
  });

  /**
   * @param {{
   *   repos: any[], folders: { name: string, path: string, changed_at: string | null, projects: any[], unreadable: boolean }[],
   *   selected: { type: string, repo?: string, path?: string }, agents: import("./workspace-agents.js").AgentEntry[],
   *   now: number, home: string, loading: boolean, fetching: string | null, failed: Set<string>, partly: Set<string>,
   *   missing: { repo: string, name: string, external: boolean }[],
   *   onRecent: () => void, onRepo: (id: string) => void, onFolder: (path: string) => void,
   * }} model
   */
  function renderList(model) {
    const { repos, folders, selected, agents, now, home, missing } = model;
    const meta = (changed_at) => (changed_at ? `Changed ${timeAgo(changed_at, now)}` : "No changes yet");
    const items = [
      group("all", "All projects", [rowItem({ id: "ws-nav-recent", iconName: "schedule", name: "Recently changed", meta: "All repositories and folders", selected: selected.type === "recent", onPick: model.onRecent })]),
    ];
    if (repos.length + missing.length > 0) {
      items.push(
        group(
          "repos",
          "Repositories",
          repos.map((r) => {
            const busy = model.fetching === r.repo;
            const warn = model.partly.has(r.repo) ? "Partly unreadable" : model.failed.has(r.repo) ? "Last fetch failed" : null;
            return rowItem({
              id: isExternal(r) ? `ws-repo-ext-${slug(r.repo)}` : `ws-repo-${r.repo}`,
              iconName: isExternal(r) ? "source" : "folder",
              name: repoName(r),
              meta: busy ? "Fetching…" : (warn ?? (model.loading ? "Reading…" : meta(r.changed_at))),
              selected: selected.type === "repo" && selected.repo === r.repo,
              onPick: () => model.onRepo(r.repo),
              stack: agentStack(agents.filter((a) => inRepo(a, r.repo)), repoName(r)),
              warn,
              busy,
              title: isExternal(r) ? `Your checkout at ${shortenHome(r.repo, home)}` : undefined,
              external: isExternal(r),
            });
          }).concat(
            // A repository that cannot be read has no list to show: it is named, not selectable.
            missing.map((r) => rowItem({ id: r.external ? `ws-repo-ext-${slug(r.repo)}` : `ws-repo-${r.repo}`, iconName: r.external ? "source" : "folder", name: r.name, meta: "Can't be read", selected: false, warn: "Can't be read", external: r.external, disabled: true })),
          ),
        ),
      );
    }
    if (folders.length > 0) {
      items.push(
        group(
          "folders",
          "Folders",
          folders.map((f) =>
            rowItem({
              id: `ws-folder-${slug(f.path)}`,
              iconName: "folder",
              name: f.name,
              meta: f.unreadable ? "Can't be read" : meta(f.changed_at),
              selected: selected.type === "folder" && selected.path === f.path,
              onPick: () => model.onFolder(f.path),
              stack: agentStack(agents.filter((a) => inFolder(a, f)), f.name),
              warn: f.unreadable ? "Can't read this checkout" : null,
              title: shortenHome(f.path, home),
            }),
          ),
        ),
      );
    }
    const focused = document.activeElement instanceof HTMLElement && listEl.contains(document.activeElement) ? document.activeElement.id : "";
    reconcile(listEl, items);
    if (focused && document.activeElement?.id !== focused) /** @type {HTMLElement | undefined} */ ([...listEl.querySelectorAll(".ws-repo-row")].find((r) => r.id === focused))?.focus({ preventScroll: true });
    const rows = /** @type {HTMLElement[]} */ ([...listEl.querySelectorAll(".ws-repo-row")]);
    setRovingTabindex(rows, rows.find((r) => r.getAttribute("aria-selected") === "true") ?? rows[0]);
  }

  /**
   * @param {{ agents: import("./workspace-agents.js").AgentEntry[], now: number, names: any, target: (a: any) => (() => void) | null, known: string }} model
   */
  function renderAgents({ agents, now, names, target, known }) {
    const count = countText(agents);
    agentCountEl.textContent = agents.length === 0 ? "" : count.replace(" · ", ", ");
    agentEmptyEl.hidden = agents.length > 0;
    const sig = agents.map((a) => `${a.key}:${a.variant}:${a.active}:${a.repo}:${a.branch}:${a.project}:${a.tool}:${Math.floor((now - a.last_at) / 60_000)}`).join("|") + `|${known}`;
    if (sig === agentSig) return;
    agentSig = sig;
    const focused = document.activeElement instanceof HTMLElement && agentListEl.contains(document.activeElement) ? document.activeElement.closest("[data-agent]")?.getAttribute("data-agent") : null;
    fill(agentListEl, agents.map((a) => agentRow(a, agents, { now, names, onPick: target(a) })));
    if (focused) /** @type {HTMLElement | undefined} */ ([...agentListEl.querySelectorAll("[data-agent]")].find((el) => el.getAttribute("data-agent") === focused))?.focus({ preventScroll: true });
  }

  return { renderList, renderAgents };
}
