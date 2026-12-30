// What the project view shows about the branch of the open project (CHR-1526, design `app-shell-worktree`): the Changed tab
// with its footer, the chip beside the frame's name and the branch menu, all from one state (opened-branch.js). app.js keeps
// the selection and the tab; this module says when the Changed tab exists and which screen an opened branch starts with.

import { h } from "./usecases-dom.js";
import { createOpenedBranch } from "./opened-branch.js";
import { createChangesCard } from "./opened-changes-card.js";
import { chipText, changedModel, isDefaultBranch } from "./opened-branch-model.js";

const TICK = 60_000;

/**
 * @param {{
 *   titleEl: HTMLElement, headEl: HTMLElement, tabsRowEl: HTMLElement, tabsEl: HTMLElement, changedTabEl: HTMLElement,
 *   changedCountEl: HTMLElement, panelEl: HTMLElement, footEl: HTMLElement,
 *   app: {
 *     tab: () => string, setTab: (tab: "changed" | "screens") => void, selected: () => string | null, screenCount: () => number,
 *     open: (row: { kind: string, name: string }) => void, select: (row: { kind: string, name: string }) => void, review: (owner: any, counts: any) => void,
 *     commit: (owner: any) => void, push: (owner: any, gone: boolean) => void,
 *   },
 *   picker?: { update: (state: any) => void },
 *   onOwner?: (name: string | null) => void,
 * }} options
 */
export function createOpenedBranchUi({ titleEl, headEl, tabsRowEl, tabsEl, changedTabEl, changedCountEl, panelEl, footEl, app, picker, onOwner = () => {} }) {
  const chipEl = h("span", { class: "frame-changed", hidden: true });
  let onBranch = false;
  let branchKey = "";
  /** Whether the person chose a screen or a tab since this project was opened: from then on nothing moves by itself. */
  let picked = false;
  /** Whether the project's screens are loaded, so a first selection is not undone by the boot's own. */
  let booted = false;
  let started = false;
  let lastWrite = 0;
  /** @type {string | null} */ let ownerName = null;
  /** @type {ReturnType<typeof setInterval> | null} */ let tick = null;

  const opened = createOpenedBranch({ onState: render });
  const card = createChangesCard({
    panelEl,
    footEl,
    onSelect: (row) => {
      picked = true;
      app.open(row);
    },
    onReview: () => app.review(opened.state().owner, counts()),
    onCommit: () => app.commit(opened.state().owner),
    onPush: ({ gone }) => app.push(opened.state().owner, gone),
    onShowAll: () => {
      picked = true;
      app.setTab("screens");
    },
    onRetry: (options) => void opened.retry(options),
  });

  function counts() {
    const { compare, row } = opened.state();
    return { uncommitted: compare.data?.uncommitted_files ?? row?.uncommitted ?? 0, ahead: compare.data?.ahead ?? row?.ahead ?? 0 };
  }

  function changedOf(state) {
    if (!state.owner || state.compare.status !== "ready") return null;
    return changedModel(state.compare.data, { dir: state.owner.dir, uncommitted: state.compare.uncommitted });
  }

  /** The tabs of an opened branch sit under the card's title; everywhere else they are the card's head, as before. */
  function placeTabs(state) {
    changedTabEl.hidden = !onBranch;
    titleEl.hidden = !onBranch;
    tabsRowEl.hidden = !onBranch;
    if (onBranch) titleEl.textContent = `Changed since ${state.repo?.default_branch ?? "main"}`;
    const home = onBranch ? tabsRowEl : headEl;
    if (tabsEl.parentElement === home) return;
    const focused = tabsEl.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement) : null;
    if (onBranch) tabsRowEl.append(tabsEl);
    else titleEl.after(tabsEl);
    focused?.focus();
  }

  function renderChip(state) {
    const selected = app.selected();
    const row = selected ? changedOf(state)?.groups.flatMap((g) => g.rows).find((r) => r.key === selected && r.status !== "deleted") : null;
    chipEl.hidden = !row || !onBranch;
    chipEl.textContent = row ? chipText(row, Date.now()) : "";
  }

  function render(state = opened.state()) {
    const owner = state.owner;
    const key = owner ? `${owner.repo}\n${owner.branch}\n${owner.dir}` : "";
    const same = key === branchKey;
    if (!same) {
      branchKey = key;
      started = false;
      card.reset();
    }
    // A branch whose repository is not known yet is not told apart from its default branch.
    // Once shown, the tab stays while the same branch is read again.
    const next = !!owner && !isDefaultBranch(state) && (!!state.repo || state.compare.status !== "loading" || (same && onBranch));
    const entered = next && !onBranch;
    onBranch = next;
    placeTabs(state);
    // The top bar first: it must not keep naming a branch whatever happens in the card below.
    picker?.update(state);
    if (entered && !picked) app.setTab("changed");
    else if (!onBranch && app.tab() === "changed") app.setTab("screens");

    const model = onBranch ? changedOf(state) : null;
    // Without a comparison (an origin whose default branch git cannot find) the number is unknown, not zero.
    const unknown = state.compare.data?.base === null && !!state.repo?.url;
    changedCountEl.textContent = model && !unknown ? String(model.count) : "";
    start(model);

    const onChanged = app.tab() === "changed";
    panelEl.hidden = !onBranch || !onChanged;
    if (onBranch || (owner && isDefaultBranch(state))) card.update(state, { selected: app.selected(), screenCount: app.screenCount(), now: Date.now() });
    // The default branch has no Changed tab: its footer stands under the screens.
    footEl.hidden = footEl.childElementCount === 0 || !owner || (onBranch ? !onChanged : !isDefaultBranch(state));
    renderChip(state);
    const name = state.repo ? (state.repo.name ?? state.repo.repo) : null;
    if (name !== ownerName) onOwner((ownerName = name));

    if (onBranch && tick === null) tick = setInterval(() => render(), TICK);
    else if (!onBranch && tick !== null) {
      clearInterval(tick);
      tick = null;
    }
  }

  /** An opened branch starts with its first changed screen or mockup, once, unless the person was quicker. */
  function start(model) {
    if (started || !model || !booted || picked || app.tab() !== "changed") return;
    started = true;
    const first = model.groups.find((g) => g.id === "screens" || g.id === "mockups")?.rows[0];
    // Only the selection: the view the person is on stays, and follow goes on.
    if (first && first.key !== app.selected()) app.select(first);
  }

  return {
    chipEl,
    opened,
    onBranch: () => onBranch,
    /** Another project (or none) is open in the tab. */
    setProject(root) {
      if (root !== opened.state().root) {
        booted = false;
        picked = false;
      }
      void opened.setProject(root);
    },
    /** The project's screens are on display. */
    booted() {
      booted = true;
      render();
    },
    /** The person chose a screen, mockup or tab themselves. */
    humanPicked() {
      picked = true;
    },
    /** The person asked for the branch that is already open: it shows what changed. */
    showChanged() {
      if (onBranch) app.setTab("changed");
    },
    /** The view changed: from the boot on that is a choice, which the first selection must not override. */
    viewChanged() {
      if (booted) picked = true;
    },
    /** The selection or the tab changed. */
    render: () => render(),
    changed: () => opened.changed(),
    reload: () => opened.reload(),
    /** A new write by an agent: it may have committed, which no file event says. */
    setAgents(list) {
      const write = Math.max(0, ...(list ?? []).filter((p) => p.kind === "write").map((p) => p.last_at));
      if (write > lastWrite) opened.changed();
      lastWrite = Math.max(lastWrite, write);
    },
  };
}
