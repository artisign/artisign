// The branch of the open project in the top bar (CHR-1412, design `app-shell-worktree` and `app-shell-branch-menu`). It shows only when the open project lies in a worktree of the workspace (its root under a path of `list_repos`); the menu switches to another open branch of the same repository, starts a branch, commits, pushes, or jumps to the Open view.

import { h, icon, fill } from "./usecases-dom.js";
import { callTool } from "./workspace-api.js";
import { branchStatus, ownerOfProject, sortBranches } from "./workspace-data.js";

/**
 * @param {{
 *   rootEl: HTMLElement, triggerEl: HTMLElement, labelEl: HTMLElement, dirtyEl: HTMLElement, menuEl: HTMLElement,
 *   switchProject: (dir: string) => Promise<unknown>,
 *   view: { showBranch: (repo: string, branch: string) => void, openNewBranchFor: (repo: string) => void, openCommit: (repo: string, branch: string) => void, openPush: (repo: string, branch: string) => void },
 * }} options
 */
export function createBranchPicker({ rootEl, triggerEl, labelEl, dirtyEl, menuEl, switchProject, view }) {
  /** @type {{ repo: string, branch: string, dir: string } | null} */ let owner = null;
  let projectRoot = null;
  let seq = 0;

  function close({ focus = false } = {}) {
    menuEl.hidden = true;
    triggerEl.setAttribute("aria-expanded", "false");
    if (focus) triggerEl.focus();
  }

  /** Looks the open project up in the workspace; hides the picker when it is not in a worktree (or the workspace is unavailable). */
  async function sync(root) {
    projectRoot = root;
    const mine = ++seq;
    close();
    if (!root) {
      owner = null;
      rootEl.hidden = true;
      return;
    }
    const res = await callTool("list_repos", {});
    if (mine !== seq) return;
    owner = res.ok ? ownerOfProject(root, res.data.repos ?? []) : null;
    rootEl.hidden = owner === null;
    if (!owner) return;
    labelEl.textContent = owner.branch;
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
    const mine = seq;
    const res = await callTool("list_repos", { repo: owner.repo });
    if (mine !== seq || !res.ok || !res.data.repos?.[0]) return;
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
    menuEl.hidden = false;
    triggerEl.setAttribute("aria-expanded", "true");
    /** @type {HTMLElement | null} */ (menuEl.querySelector('[aria-checked="true"], .ws-menu-item'))?.focus();
  }

  triggerEl.addEventListener("click", () => {
    if (menuEl.hidden) void open();
    else close();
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
    if (!menuEl.hidden && !rootEl.contains(/** @type {Node} */ (evt.target))) close();
  });

  return { sync, /** The open project's root changed or its worktree did. */ resync: () => sync(projectRoot) };
}
