// The Changed tab of the left card and its footer (CHR-1526, design `app-shell-worktree` and its states, tag note chr-1514):
// what an opened branch changed against the default branch, grouped, and the one next step. Everything shown comes from the
// opened branch's state; names are untrusted text and go into the DOM as text only.

import { h, icon, fill } from "./usecases-dom.js";
import { handleListArrowKeys, setRovingTabindex } from "./menu-keys.js";
import { notice } from "./workspace-dialogs.js";
import { stateEl } from "./workspace-rows.js";
import { changedModel, footerModel, isDefaultBranch, isUnknown } from "./opened-branch-model.js";
import { stateOf } from "./workspace-list.js";

const ICONS = { screen: "desktop_windows", mockup: "view_column", component: "widgets", pattern: "dashboard", token: "palette", use_case: "format_list_bulleted", other: "description" };
const CHIPS = { added: ["New", "is-new"], modified: ["Edited", "is-edited"] };
const ACTIONS = { review: "Review code", commit: "Commit\u2026", push: "Push\u2026", "push-again": "Push to origin again\u2026" };

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const otherText = (n) => `${plural(n, "other file")} changed`;
const firstLine = (message) => String(message ?? "").split("\n")[0];

/**
 * @param {{
 *   panelEl: HTMLElement, footEl: HTMLElement,
 *   onSelect: (row: { kind: string, name: string }) => void,
 *   onReview: () => void, onCommit: () => void, onPush: (options: { gone: boolean }) => void,
 *   onShowAll: () => void, onRetry: (options: { fetch: boolean }) => void,
 * }} options
 */
export function createChangesCard({ panelEl, footEl, onSelect, onReview, onCommit, onPush, onShowAll, onRetry }) {
  let drawn = "";

  panelEl.addEventListener("keydown", (evt) => {
    const target = /** @type {HTMLElement} */ (evt.target);
    if (target.getAttribute("role") !== "option") return;
    if (evt.key === "Enter" || evt.key === " ") {
      evt.preventDefault();
      target.click();
      return;
    }
    handleListArrowKeys(evt, /** @type {HTMLElement[]} */ ([...panelEl.querySelectorAll('[role="option"]')]), { wrap: false });
  });

  function rowEl(row, selected) {
    const removed = row.status === "deleted";
    const chip = CHIPS[row.status];
    const key = row.key;
    return h(
      "li",
      {
        role: "option",
        class: `opened-row${removed ? " is-removed" : ""}`,
        "aria-selected": String(!removed && key === selected),
        "aria-disabled": removed ? "true" : undefined,
        tabindex: "-1",
        dataset: { key },
        onClick: () => !removed && onSelect(row),
      },
      icon(ICONS[row.kind] ?? ICONS.other, "opened-row-icon"),
      h("span", { class: "opened-row-name", title: row.name }, row.name),
      chip ? h("span", { class: `opened-chip ${chip[1]}` }, chip[0]) : null,
    );
  }

  const otherRow = (n) =>
    h("li", { role: "option", class: "opened-row is-other", "aria-selected": "false", tabindex: "-1", dataset: { key: "other" }, onClick: () => onReview() }, icon(ICONS.other, "opened-row-icon"), h("span", { class: "opened-row-name" }, otherText(n)));

  const emptyState = (title, text, screenCount) =>
    h("div", { class: "opened-state" }, h("p", { class: "opened-state-title" }, title), h("p", { class: "opened-state-text" }, text), h("button", { type: "button", class: "dialog-btn", onClick: () => onShowAll() }, `Show all ${plural(screenCount, "screen")}`));

  /** git's messages often end without a full stop, and another sentence follows. */
  const sentence = (text) => (/[.!?\u2026]$/.test(text) ? text : `${text}.`);

  const fetchNote = (reason) => (reason ? `Fetching failed: ${reason}` : null);

  const errorState = (text, fetchError) => h("div", { class: "opened-state", role: "alert" }, notice("error", "The changes can\u2019t be read", text), fetchError ? h("p", { class: "opened-state-text" }, fetchNote(fetchError)) : null, h("button", { type: "button", class: "dialog-btn", onClick: () => onRetry({ fetch: true }) }, "Fetch and try again"));

  function listParts(model, data, state, selected) {
    const groups = model.groups.map((g) =>
      h("ul", { class: "opened-group", role: "group", "aria-labelledby": `opened-group-${g.id}` }, h("li", { class: "opened-group-label", id: `opened-group-${g.id}`, role: "presentation" }, g.label), g.rows.map((row) => rowEl(row, selected))),
    );
    const notes = [
      ...model.elsewhere.map((e) => `${plural(e.count, "change")} in ${e.dir === "." ? "the repository root" : e.dir}`),
      ...(model.truncated ? ["Only the first changes are listed."] : []),
      ...(state.fetchError && data.base !== null ? [fetchNote(state.fetchError)] : []),
      ...(data.base === null && !state.repo?.url ? ["This repository has no origin, so only uncommitted changes are listed."] : []),
    ];
    const listed = groups.length > 0 || model.otherFiles > 0;
    return [
      listed
        ? h("div", { class: "opened-list", role: "listbox", "aria-label": `Changed since ${state.repo?.default_branch ?? "main"}` }, groups, model.otherFiles > 0 ? h("ul", { class: "opened-group opened-group--other", role: "group", "aria-label": "Other files" }, otherRow(model.otherFiles)) : null)
        : null,
      notes.map((text) => h("p", { class: "opened-note" }, text)),
    ];
  }

  const emptyFor = (model, main, screenCount) =>
    model.empty === "same"
      ? emptyState("Nothing changed yet", `This branch is the same as ${main}. Screens show up here as soon as someone changes them.`, screenCount)
      : emptyState(otherText(model.otherFiles), "No screen or other design item changed. You can read the files in Review code.", screenCount);

  function panelParts(state, selected, screenCount) {
    const { compare, repo, owner } = state;
    const main = repo?.default_branch ?? "main";
    if (compare.status === "error") return errorState(`${sentence(firstLine(compare.error?.message) || "git couldn\u2019t read the changes")} Screens and mockups keep working.`, state.fetchError);
    if (compare.status !== "ready") {
      return h("div", { class: "opened-state" }, h("p", { class: "opened-state-title" }, `Comparing with ${main}\u2026`), h("progress", { class: "ws-progress", "aria-label": `Comparing with ${main}` }), h("p", { class: "opened-state-text" }, "Screens and mockups are ready to use already."));
    }
    const data = compare.data;
    const model = changedModel(data, { dir: owner.dir, uncommitted: compare.uncommitted });
    const stale = state.fetchError && data.base !== null ? h("p", { class: "opened-note" }, fetchNote(state.fetchError)) : null;
    if (model.empty) return [stale, emptyFor(model, main, screenCount)];
    // A repository with an origin whose default branch git cannot find: what is uncommitted is listed, and the rest is said to be unknown.
    const missing = data.base === null && repo?.url ? errorState(`git can\u2019t find origin/${main} to compare with. Fetch the repository, then try again. Screens and mockups keep working.`, state.fetchError) : null;
    return [missing, listParts(model, data, state, selected)];
  }

  function drawPanel(state, selected, screenCount) {
    const focused = panelEl.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement) : null;
    const key = focused?.dataset.key;
    const scroll = panelEl.scrollTop;
    fill(panelEl, panelParts(state, selected, screenCount));
    panelEl.scrollTop = scroll;
    panelEl.setAttribute("aria-busy", String(state.compare.status === "loading"));
    const options = /** @type {HTMLElement[]} */ ([...panelEl.querySelectorAll('[role="option"]')]);
    const again = options.find((o) => o.dataset.key === key);
    setRovingTabindex(options, again ?? options.find((o) => o.getAttribute("aria-selected") === "true") ?? options[0]);
    if (again) again.focus();
    else if (focused) /** @type {HTMLElement | null} */ (options[0] ?? panelEl.querySelector("button"))?.focus();
  }

  const unknownNote = (state) => (isUnknown(state) ? h("p", { class: "opened-foot-note" }, "The repository can\u2019t be read right now.") : null);

  function footParts(state) {
    if (isDefaultBranch(state)) {
      const found = state.row && !isUnknown(state) ? stateOf(state.row, state.repo?.url ?? null) : null;
      return [unknownNote(state), stateEl(found), h("p", { class: "opened-foot-note" }, "Other branches are compared with this one.")];
    }
    const model = footerModel(state);
    if (!model) return null;
    const gone = !!state.row?.gone;
    const run = { review: () => onReview(), commit: () => onCommit(), push: () => onPush({ gone }), "push-again": () => onPush({ gone }) };
    return [unknownNote(state), stateEl(model.state), h("div", { class: "opened-foot-actions" }, model.actions.map((id) => h("button", { type: "button", class: "dialog-btn", dataset: { action: id }, onClick: run[id] }, ACTIONS[id])))];
  }

  function drawFoot(state) {
    const action = footEl.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset.action : null;
    const parts = footParts(state);
    footEl.hidden = parts === null;
    fill(footEl, parts);
    if (action) /** @type {HTMLElement | null} */ (footEl.querySelector(`[data-action="${action}"]`) ?? footEl.querySelector("button"))?.focus();
  }

  return {
    /**
     * @param {any} state the opened branch's state, with an owner
     * @param {{ selected: string | null, screenCount: number, now: number }} view `selected`: `kind:name` of what the frame shows
     */
    update(state, { selected, screenCount, now }) {
      // A rebuild drops focus, scroll and a half-read name: only when what is drawn differs.
      const signature = JSON.stringify([state.owner, state.repo, state.row, state.compare.status, state.compare.data, [...state.compare.uncommitted], state.compare.error?.message, state.fetchError, isUnknown(state), selected, screenCount, Math.floor(now / 60_000)]);
      if (signature === drawn) return;
      drawn = signature;
      if (!isDefaultBranch(state)) drawPanel(state, selected, screenCount);
      drawFoot(state);
    },
    reset() {
      drawn = "";
      fill(panelEl);
      fill(footEl);
      footEl.hidden = true;
    },
  };
}
