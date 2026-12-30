// The branch of the open project in the top bar (CHR-1412, CHR-1526; design `app-shell-worktree` and `app-shell-branch-menu`).
// It shows only when the open project lies in a branch of the workspace. The menu lists the branches that changed last and
// the default branch, finds any other in the workspace, starts a branch, commits and pushes. What it shows comes from the
// opened branch's state (opened-branch.js): it asks nothing itself.

import { h, icon, fill } from "./usecases-dom.js";
import { repoName } from "./workspace-data.js";
import { branchNow, isUnknown, menuRows } from "./opened-branch-model.js";
import { displayName, sharedPrefix } from "./workspace-list.js";

/**
 * @param {{
 *   rootEl: HTMLElement, triggerEl: HTMLElement, labelEl: HTMLElement, dirtyEl: HTMLElement, menuEl: HTMLElement,
 *   switchProject: (dir: string) => Promise<unknown>,
 *   refresh: () => Promise<unknown>,
 *   view: { findBranch: (repo: string) => void, openFromMenu: (repo: string, branch: string) => void, openNewBranchFor: (repo: string) => void, openCommit: (repo: string, branch: string) => void, openPush: (repo: string, branch: string, gone?: boolean) => void },
 *   onDraw?: () => void,
 *   now?: () => number,
 * }} options
 */
export function createBranchPicker({ rootEl, triggerEl, labelEl, dirtyEl, menuEl, switchProject, refresh, view, onDraw = () => {}, now = () => Date.now() }) {
  /** @type {any} the opened branch's state */ let state = null;
  let key = "";
  let drawn = "";

  // Native `popover="auto"` where the browser has the API (top layer, light dismiss, Escape, focus back to the trigger), a plain toggled box with the same outside-click and Escape behaviour where it does not — like the settings menu. It opens from script with `showPopover({ source })`, which also anchors it to the trigger.
  const native = typeof menuEl.showPopover === "function";
  const isOpen = () => (native ? menuEl.matches(":popover-open") : !menuEl.hidden);
  if (!native) menuEl.hidden = true;
  menuEl.addEventListener("toggle", () => triggerEl.setAttribute("aria-expanded", String(isOpen())));

  function close({ focus = false } = {}) {
    // Back to the button before the popover hides: its tooltip cannot open while the popover itself restores the focus.
    if (menuEl.contains(document.activeElement)) triggerEl.focus();
    if (native) {
      if (isOpen()) menuEl.hidePopover();
    } else menuEl.hidden = true;
    triggerEl.setAttribute("aria-expanded", "false");
    if (focus) triggerEl.focus();
  }

  const item = (id, label, { iconName, hint, checked, disabled, title, onClick }) =>
    h(
      "button",
      {
        type: "button",
        role: checked === undefined ? "menuitem" : "menuitemradio",
        "aria-checked": checked === undefined ? null : String(checked),
        class: "ws-menu-item",
        disabled,
        dataset: title ? { id, full: title } : { id },
        "aria-label": title ? [title, hint].filter(Boolean).join(", ") : undefined,
        onClick: () => {
          close();
          onClick?.();
        },
      },
      icon(iconName, "ws-menu-icon"),
      h("span", { class: "ws-menu-text" }, label),
      hint ? h("span", { class: "ws-menu-note" }, hint) : null,
      checked ? icon("check", "ws-menu-check") : null,
    );

  const separator = () => h("div", { class: "ws-menu-sep", role: "separator" });

  function branchItem(entry) {
    const { owner, repo } = state;
    const projects = entry.row.projects ?? [];
    const project = projects.find((p) => p.dir === owner.dir) ?? projects[0];
    return item(`branch:${entry.full}`, entry.name, {
      iconName: entry.icon,
      hint: entry.hint,
      checked: entry.current,
      title: entry.full,
      onClick: () => {
        if (entry.current) return;
        if (entry.row.worktree && project) void switchProject(project.project);
        else view.openFromMenu(repo.repo, entry.full);
      },
    });
  }

  function unreadableNotice(name) {
    return [
      h("div", { class: "ws-menu-problem", role: "alert" }, h("strong", null, `${name} can’t be read right now`), state.unreadable ?? state.failed),
      item("retry", "Try again", { iconName: "refresh", onClick: () => void open({ read: true }) }),
    ];
  }

  function items() {
    const { owner, repo, rows } = state;
    const name = repo ? repoName(repo) : owner.repo;
    const problem = state.unreadable || state.failed ? unreadableNotice(name) : null;
    const current = branchNow(state.row, state.compare.data);
    const uncommitted = current?.uncommitted ?? 0;
    const ahead = current?.ahead ?? 0;
    const gone = !!state.row?.gone && !!repo?.url;
    const isDefault = !!state.row?.default || repo?.default_branch === owner.branch;
    const branches = menuRows(rows, owner.branch, now()).map(branchItem);
    const total = repo?.branch_count ?? rows.length;
    const push = gone
      ? item("push", "Push to origin again…", { iconName: "upload", onClick: () => view.openPush(owner.repo, owner.branch, true) })
      : item("push", ahead > 0 ? `Push ${ahead} ${ahead === 1 ? "commit" : "commits"}…` : "Push…", { iconName: "upload", disabled: ahead === 0 || isDefault, onClick: () => view.openPush(owner.repo, owner.branch, false) });
    return [
      problem,
      h("div", { class: "ws-menu-label", role: "presentation" }, h("span", null, `Changed last in ${name}`), h("kbd", { "aria-hidden": "true" }, "B")),
      branches,
      item("find", !repo || total === 1 ? "Find a branch…" : `Find one of ${total} branches…`, {
        iconName: "search",
        onClick: () => view.findBranch(owner.repo),
      }),
      separator(),
      item("new", "New branch…", { iconName: "add", onClick: () => void view.openNewBranchFor(owner.repo) }),
      item("commit", uncommitted > 0 ? `Commit ${uncommitted} ${uncommitted === 1 ? "file" : "files"}…` : "Commit…", { iconName: "commit", disabled: uncommitted === 0, onClick: () => view.openCommit(owner.repo, owner.branch) }),
      push,
    ];
  }

  /** The whole name as a tooltip only where the menu does not show it: shortened by its prefix, or cut at the end. */
  function markCut() {
    for (const el of /** @type {NodeListOf<HTMLElement>} */ (menuEl.querySelectorAll("[data-full]"))) {
      const text = /** @type {HTMLElement} */ (el.querySelector(".ws-menu-text"));
      if (text.textContent !== el.dataset.full || text.scrollWidth > text.clientWidth) el.dataset.tooltip = el.dataset.full;
    }
  }

  const focusable = () => /** @type {HTMLElement[]} */ ([...menuEl.querySelectorAll(".ws-menu-item:not(:disabled)")]);

  /** Fills the menu, again only when what it shows differs; the focused entry stays focused. */
  function draw() {
    const signature = JSON.stringify([state.owner, state.repo, state.rows, state.row, state.compare.data, state.unreadable, state.failed, Math.floor(now() / 60_000)]);
    if (signature === drawn) return;
    drawn = signature;
    const id = menuEl.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.id : null;
    fill(menuEl, items());
    if (isOpen()) markCut();
    if (id) (focusable().find((el) => el.dataset.id === id) ?? focusable()[0])?.focus();
  }

  let opening = 0;

  async function open({ read = true } = {}) {
    if (!state?.owner) return;
    const mine = ++opening;
    const wanted = key;
    if (read) await refresh();
    // Closed again, asked again or another branch in the meantime: that decides.
    if (mine !== opening || wanted !== key || !state.owner) return;
    drawn = "";
    draw();
    if (native) {
      if (!isOpen()) menuEl.showPopover({ source: triggerEl });
    } else menuEl.hidden = false;
    triggerEl.setAttribute("aria-expanded", "true");
    markCut();
    (focusable().find((el) => el.getAttribute("aria-checked") === "true") ?? focusable()[0])?.focus();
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
    const all = focusable();
    const at = all.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[evt.key];
    if (next === undefined) return;
    evt.preventDefault();
    all[(next + all.length) % all.length]?.focus();
  });
  document.addEventListener("click", (evt) => {
    if (!native && !menuEl.hidden && !rootEl.contains(/** @type {Node} */ (evt.target))) close();
  });

  return {
    /** The opened branch changed (opened-branch.js). */
    update(next) {
      state = next;
      const { owner } = state;
      const nextKey = owner ? `${owner.repo}\n${owner.branch}` : "";
      if (nextKey !== key) {
        key = nextKey;
        opening++;
        close();
      }
      rootEl.hidden = !owner;
      if (!owner) return onDraw();
      const names = state.rows.map((r) => r.branch);
      labelEl.dataset.name = displayName(owner.branch, sharedPrefix(names, state.rows.find((r) => r.default)?.branch));
      labelEl.textContent = labelEl.dataset.name;
      // Unknown shows no dot, as the footer then names no state.
      const uncommitted = isUnknown(state) ? 0 : (branchNow(state.row, state.compare.data)?.uncommitted ?? 0);
      const files = uncommitted > 0 ? `${uncommitted} ${uncommitted === 1 ? "file" : "files"} not committed` : "";
      dirtyEl.hidden = !files;
      // On the button, so keyboard focus opens it too.
      triggerEl.dataset.tooltip = [owner.branch, files].filter(Boolean).join(", ");
      triggerEl.setAttribute("aria-label", [`Branch ${owner.branch}`, files].filter(Boolean).join(", "));
      onDraw();
      if (isOpen()) draw();
    },
  };
}
