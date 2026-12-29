// The branch of the open project in the top bar (CHR-1412, design `app-shell-worktree` and `app-shell-branch-menu`). It shows only when the open project lies in a worktree of the workspace (its root under a path of `list_repos`); the menu switches to another open branch of the same repository, starts a branch, commits, pushes, or jumps to the Open view.

import { h, icon, fill } from "./usecases-dom.js";
import { callTool } from "./workspace-api.js";
import { branchStatus, ownerOfProject, repoName, sortBranches } from "./workspace-data.js";

/**
 * @param {{
 *   rootEl: HTMLElement, triggerEl: HTMLElement, labelEl: HTMLElement, dirtyEl: HTMLElement, menuEl: HTMLElement,
 *   switchProject: (dir: string) => Promise<unknown>,
 *   view: { showBranch: (repo: string, branch: string) => void, openNewBranchFor: (repo: string) => void, openCommit: (repo: string, branch: string) => void, openPush: (repo: string, branch: string) => void },
 * }} options
 */
export function createBranchPicker({ rootEl, triggerEl, labelEl, dirtyEl, menuEl, switchProject, view, onOwner = () => {} }) {
  /** @type {{ repo: string, branch: string, dir: string } | null} */ let owner = null;
  let projectRoot = null;
  let seq = 0;

  // Native `popover="auto"` where the browser has the API (top layer, light dismiss, Escape, focus back to the trigger), a plain toggled box with the same outside-click and Escape behaviour where it does not — like the settings menu. The items are loaded when the menu opens, so it opens from script with `showPopover({ source })`, which also anchors it to the trigger.
  const native = typeof menuEl.showPopover === "function";
  const isOpen = () => (native ? menuEl.matches(":popover-open") : !menuEl.hidden);
  if (!native) menuEl.hidden = true;
  menuEl.addEventListener("toggle", () => triggerEl.setAttribute("aria-expanded", String(isOpen())));

  function close({ focus = false } = {}) {
    if (native) {
      if (isOpen()) menuEl.hidePopover();
    } else menuEl.hidden = true;
    triggerEl.setAttribute("aria-expanded", "false");
    if (focus) triggerEl.focus();
  }

  let syncSeq = 0; // overlapping lookups for one project: the latest answer wins

  /**
   * Looks the open project up in the workspace; hides the picker when it is not in a worktree (or the workspace is unavailable).
   * A lookup for the project that is already shown only refreshes the label and the dot: an open menu stays open and a pending open continues (an agent writing into the project must not close the menu under the user). Only another project closes the menu and cancels a pending open.
   */
  async function sync(root) {
    const rootChanged = root !== projectRoot;
    projectRoot = root;
    if (rootChanged) {
      seq++;
      owner = null;
      onOwner(null);
      close();
    }
    const gen = seq;
    const mine = ++syncSeq;
    if (!root) {
      rootEl.hidden = true;
      return;
    }
    const res = await callTool("list_repos", {});
    if (gen !== seq || mine !== syncSeq) return;
    if (!res.ok && !rootChanged && owner) return; // a lookup that failed for the project already shown keeps what is shown
    owner = res.ok ? ownerOfProject(root, res.data.repos ?? []) : null;
    rootEl.hidden = owner === null;
    const entry = owner && res.data.repos.find((r) => r.repo === owner.repo);
    onOwner(entry ? repoName(entry) : null); // a checkout outside the workspace is known by its folder name, not its path
    if (!owner) {
      close();
      return;
    }
    labelEl.textContent = owner.branch;
    labelEl.dataset.tooltip = owner.branch; // two lines at most: the whole name is one hover away
    triggerEl.setAttribute("aria-label", `Branch ${owner.branch} of ${owner.repo}`);
    const wt = res.data.repos.find((r) => r.repo === owner.repo)?.worktrees.find((w) => w.branch === owner.branch);
    dirtyEl.hidden = !(wt?.dirty ?? false);
  }

  const item = (label, { iconName, note, checked, disabled, onClick }) =>
    h("button", { type: "button", role: checked === undefined ? "menuitem" : "menuitemradio", "aria-checked": checked === undefined ? null : String(checked), class: "ws-menu-item", disabled, onClick: () => {
      close();
      onClick();
    } }, icon(iconName, "ws-menu-icon"), h("span", null, label), note ? h("span", { class: "ws-menu-note" }, note) : null);

  async function open() {
    if (!owner) return;
    const gen = seq;
    const res = await callTool("list_repos", { repo: owner.repo });
    if (gen !== seq || !owner || !res.ok || !res.data.repos?.[0]) return;
    const repo = res.data.repos[0];
    const wts = sortBranches(repo.worktrees, repo.default_branch);
    const current = wts.find((w) => w.branch === owner.branch);
    const rows = wts.map((wt) => {
      const project = wt.projects?.find((p) => p.dir === owner.dir) ?? wt.projects?.[0];
      const st = branchStatus(wt, wt.changes ?? 0);
      const note = wt.branch === repo.default_branch ? ["default", st.sync].filter(Boolean).join(" · ") : project ? (st.sync ?? "") : "no project";
      return item(wt.branch, { iconName: "fork_right", checked: wt.branch === owner.branch, note, onClick: () => (project ? void switchProject(project.project) : view.showBranch(repo.repo, wt.branch)) });
    });
    const changes = current?.changes ?? 0;
    const ahead = current?.ahead ?? 0;
    fill(
      menuEl,
      h("div", { class: "ws-menu-label", role: "presentation" }, `Open in ${repo.repo}`),
      rows,
      h("div", { class: "ws-menu-sep", role: "separator" }),
      item("New branch…", { iconName: "add", onClick: () => void view.openNewBranchFor(repo.repo) }),
      item("Commit changes…", { iconName: "commit", disabled: changes === 0, note: changes > 0 ? `${changes} ${changes === 1 ? "change" : "changes"}` : null, onClick: () => view.openCommit(repo.repo, owner.branch) }),
      item(ahead > 0 ? `Push ${ahead} ${ahead === 1 ? "commit" : "commits"}…` : "Push…", { iconName: "upload", disabled: ahead === 0, onClick: () => view.openPush(repo.repo, owner.branch) }),
      h("div", { class: "ws-menu-sep", role: "separator" }),
      item("Show in workspace", { iconName: "account_tree", onClick: () => view.showBranch(repo.repo, owner.branch) }),
    );
    if (native) {
      if (!isOpen()) menuEl.showPopover({ source: triggerEl });
    } else menuEl.hidden = false;
    triggerEl.setAttribute("aria-expanded", "true");
    /** @type {HTMLElement | null} */ (menuEl.querySelector('[aria-checked="true"], .ws-menu-item'))?.focus();
  }

  // Light dismiss closes an open menu on the press that precedes the click; that click must not reopen it.
  let wasOpen = false;
  triggerEl.addEventListener("pointerdown", () => {
    wasOpen = isOpen();
  });
  triggerEl.addEventListener("click", () => {
    const reopen = !wasOpen;
    wasOpen = false;
    if (isOpen()) close();
    else if (reopen) void open();
  });
  menuEl.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape") {
      evt.preventDefault();
      evt.stopPropagation();
      close({ focus: true });
      return;
    }
    if (evt.key !== "ArrowDown" && evt.key !== "ArrowUp") return;
    const items = [...menuEl.querySelectorAll(".ws-menu-item:not(:disabled)")];
    const at = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    evt.preventDefault();
    items[(at + (evt.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  });
  document.addEventListener("click", (evt) => {
    if (!native && !menuEl.hidden && !rootEl.contains(/** @type {Node} */ (evt.target))) close();
  });

  let timer = null;
  /** A file of the open project changed (SSE): look the worktree up again, once for a burst of events. */
  function scheduleResync(delay = 400) {
    if (!owner) return;
    clearTimeout(timer);
    timer = setTimeout(() => void sync(projectRoot), delay);
  }

  return { sync, scheduleResync, /** The open project's root changed or its worktree did. */ resync: () => sync(projectRoot) };
}
