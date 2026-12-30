// The "Projects" column (CHR-1521, CHR-1533; design `ws-repo-row` and `ws-group-head`): Recently changed, repositories, folders
// without git and the Agents section. Three listboxes with the headings between them, because a listbox must not contain
// buttons; each heading carries its action and stays in view. The controller (workspace-view.js) says what is selected.

import { h, icon, fill } from "./usecases-dom.js";
import { setRovingTabindex } from "./menu-keys.js";
import { agentRow, agentStack } from "./workspace-agents-dom.js";
import { countText, inFolder, inRepo, placeText } from "./workspace-agents.js";
import { isExternal, repoName, shortenHome } from "./workspace-data.js";
import { reconcile } from "./workspace-rows.js";
import { sidebarTime } from "./workspace-list.js";

/**
 * @param {{ listEl: HTMLElement, agentListEl: HTMLElement, agentCountEl: HTMLElement, agentEmptyEl: HTMLElement, onClone: () => void, onAddFolder: () => void }} els
 */
export function createWorkspaceSidebar({ listEl, agentListEl, agentCountEl, agentEmptyEl, onClone, onAddFolder }) {
  let agentSig = "";

  const slug = (text) => text.replace(/[^A-Za-z0-9_-]/g, "_");

  /** A heading with the number of its rows and its action; built once, so that its button keeps the focus. */
  function groupHead(label, action, extra = "") {
    const count = h("span", { class: "ws-head-count" });
    return { el: h("div", { class: `ws-group-head ${extra}`.trim() }, h("h3", null, label), count, action), count };
  }

  const headAction = (id, iconName, label, onClick) => h("button", { type: "button", id, class: "ws-ghost-btn ws-head-action", onClick }, icon(iconName), label);
  const repoHead = groupHead("Repositories", headAction("ws-clone", "download", "Clone\u2026", onClone));
  const folderHead = groupHead("Folders", headAction("ws-add-folder", "create_new_folder", "Add folder\u2026", onAddFolder), "ws-group-head--second");

  function rowItem({ id, iconName, name, time, state, selected, onPick, stack, warn, busy, title, external, disabled }) {
    const sig = JSON.stringify([iconName, name, time, state, selected, warn, busy, title, stack?.getAttribute("aria-label"), stack?.innerHTML]);
    return {
      key: id,
      sig,
      build: () =>
        h(
          "button",
          { type: "button", class: `ws-repo-row${stack ? " has-agents" : ""}`, role: "option", id, "aria-selected": String(selected), "aria-disabled": disabled ? "true" : undefined, "aria-busy": busy ? "true" : undefined, title, dataset: external ? { external: "true" } : {}, onClick: onPick },
          icon(selected && iconName === "folder" ? "folder_open" : iconName, "ws-repo-icon"),
          h("span", { class: "ws-repo-name" }, name),
          stack,
          state
            ? h("span", { class: "ws-repo-meta" }, state)
            : h("span", { class: "ws-repo-meta ws-repo-time" }, h("span", { class: "ws-time-long" }, time?.long ?? ""), h("span", { class: "ws-time-short" }, time?.short ?? "")),
          busy ? h("span", { class: "icon ws-repo-status ws-spin", role: "img", "aria-label": "Fetching from origin" }, "progress_activity") : null,
          warn && !busy ? h("span", { class: "icon ws-repo-status ws-repo-warn", role: "img", "aria-label": warn }, "warning") : null,
        ),
    };
  }

  /** A listbox with its rows; without rows the place says why instead, and there is no listbox. */
  // `empty` is "" while no answer has said that there is nothing.
  const list = (key, label, items, empty) => ({
    key,
    sig: `${label}|${items.length > 0}|${items.length === 0 ? empty : ""}`,
    build: () => (items.length ? h("div", { class: "ws-group-rows", role: "listbox", "aria-label": label }) : empty ? h("p", { class: "ws-group-empty" }, empty) : h("div")),
    update: (node) => {
      if (items.length) reconcile(node, items);
    },
  });

  const headItem = (key, head, count) => ({
    key,
    sig: key,
    build: () => head.el,
    update: () => {
      head.count.textContent = count > 0 ? String(count) : "";
    },
  });

  /**
   * @param {{
   *   repos: any[], folders: { name: string, path: string, shownPath: string, changed_at: string | null, projects: any[], unreadable: boolean }[],
   *   selected: { type: string, repo?: string, path?: string }, agents: import("./workspace-agents.js").AgentEntry[],
   *   now: number, home: string, loading: boolean, fetching: Set<string>, failed: Set<string>, partly: Set<string>,
   *   missing: { repo: string, name: string, external: boolean }[],
   *   onRecent: () => void, onRepo: (id: string) => void, onFolder: (path: string) => void,
   * }} model
   */
  function renderList(model) {
    const { repos, folders, selected, agents, now, home, missing } = model;
    const changed = (title, time) => (time.long ? `${title}, changed ${time.long.toLowerCase()}` : title);
    const repoRows = repos
      .map((r) => {
        const busy = model.fetching.has(r.repo);
        const warn = model.partly.has(r.repo) ? "Partly unreadable" : model.failed.has(r.repo) ? "Last fetch failed" : null;
        const time = sidebarTime(r.changed_at, now);
        return rowItem({
          id: isExternal(r) ? `ws-repo-ext-${slug(r.repo)}` : `ws-repo-${r.repo}`,
          iconName: isExternal(r) ? "source" : "folder",
          name: repoName(r),
          time,
          state: busy ? "Fetching\u2026" : (warn ?? (model.loading ? "Reading\u2026" : null)),
          selected: selected.type === "repo" && selected.repo === r.repo,
          onPick: () => model.onRepo(r.repo),
          stack: agentStack(agents.filter((a) => inRepo(a, r.repo)), repoName(r)),
          warn,
          busy,
          title: changed(isExternal(r) ? `Your checkout at ${shortenHome(r.repo, home)}` : repoName(r), time),
          external: isExternal(r),
        });
      })
      .concat(
        // A repository that cannot be read has no list to show: it is named, not selectable.
        missing.map((r) => rowItem({ id: r.external ? `ws-repo-ext-${slug(r.repo)}` : `ws-repo-${r.repo}`, iconName: r.external ? "source" : "folder", name: r.name, state: "Can't be read", selected: false, warn: "Can't be read", external: r.external, disabled: true, title: r.name })),
      );
    const folderRows = folders.map((f) => {
      const time = sidebarTime(f.changed_at, now);
      return rowItem({
        id: `ws-folder-${slug(f.path)}`,
        iconName: "folder",
        name: f.name,
        time,
        state: f.unreadable ? "Can't be read" : null,
        selected: selected.type === "folder" && selected.path === f.path,
        onPick: () => model.onFolder(f.path),
        stack: agentStack(agents.filter((a) => inFolder(a, f)), f.name),
        warn: f.unreadable ? "Can't read this checkout" : null,
        title: changed(shortenHome(f.shownPath, home), time),
      });
    });

    const focused = document.activeElement instanceof HTMLElement && listEl.contains(document.activeElement) ? document.activeElement.id : "";
    reconcile(listEl, [
      list("all", "All projects", [rowItem({ id: "ws-nav-recent", iconName: "schedule", name: "Recently changed", state: "", selected: selected.type === "recent", onPick: model.onRecent })], ""),
      headItem("repos-head", repoHead, repoRows.length),
      list("repos", "Repositories", repoRows, model.loading ? "" : "No repositories yet. Clone one to work on its branches."),
      headItem("folders-head", folderHead, folderRows.length),
      list("folders", "Folders", folderRows, model.loading ? "" : "No folders yet. Add one to work on a project outside git."),
    ]);
    if (focused && document.activeElement?.id !== focused) /** @type {HTMLElement | undefined} */ ([...listEl.querySelectorAll("button")].find((r) => r.id === focused))?.focus({ preventScroll: true });
    // One tab stop per listbox.
    for (const box of listEl.querySelectorAll('[role="listbox"]')) {
      const rows = /** @type {HTMLElement[]} */ ([...box.querySelectorAll(".ws-repo-row")]);
      setRovingTabindex(rows, rows.find((r) => r.getAttribute("aria-selected") === "true") ?? rows[0]);
    }
  }

  /**
   * @param {{ agents: import("./workspace-agents.js").AgentEntry[], now: number, names: any, target: (a: any) => (() => void) | null }} model
   */
  function renderAgents({ agents, now, names, target }) {
    const count = countText(agents);
    agentCountEl.textContent = agents.length === 0 ? "" : count.replace(" · ", ", ");
    agentEmptyEl.hidden = agents.length > 0;
    // The place's name and whether it can be clicked come from the list, which may change while the agent does not.
    const sig = JSON.stringify(agents.map((a) => [a.key, a.variant, a.active, a.repo, a.branch, a.project, a.tool, Math.floor((now - a.last_at) / 60_000), placeText(a, names), target(a) !== null]));
    if (sig === agentSig) return;
    agentSig = sig;
    const focused = document.activeElement instanceof HTMLElement && agentListEl.contains(document.activeElement) ? document.activeElement.closest("[data-agent]")?.getAttribute("data-agent") : null;
    fill(agentListEl, agents.map((a) => agentRow(a, agents, { now, names, onPick: target(a) })));
    if (focused) /** @type {HTMLElement | undefined} */ ([...agentListEl.querySelectorAll("[data-agent]")].find((el) => el.getAttribute("data-agent") === focused))?.focus({ preventScroll: true });
  }

  return { renderList, renderAgents };
}
