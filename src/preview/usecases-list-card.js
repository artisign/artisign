// CHR-1305 — the Use Cases tab's left card (design `nav-card` of `usecases-storyboard-list`, `list-button` of `usecases-storyboard`). Unfolded it is a floating card with the list (search, filters, sort, tree) in its body; folded it is the list button with the case count. The card only owns its frame and its fold state; the list panel fills `bodyEl`, the controller (usecases.js) decides when the card folds.

import { h, icon } from "./usecases-dom.js";

/**
 * @param {{ parent: HTMLElement, onNew: () => void }} args `parent` is the view root the card floats in (window coordinates, like the Screens card). `onFoldChange(folded)` runs when the fold button or the list button is used; the controller owns the state and calls setFolded back.
 */
export function createListCard({ parent, onNew, onFoldChange }) {
  let shown = false;
  let folded = false;
  let foldable = false;
  let count = 0;

  const countEl = h("span", { class: "uc-list-card-count" }, "0");
  const grip = h("button", { type: "button", class: "float-grip", id: "uc-list-card-grip", "aria-label": "Use cases card handle. Use arrow keys to move.", title: "Drag to move" }, icon("drag_indicator"));
  const newButton = h("button", { type: "button", class: "chrome-icon-btn chrome-icon-btn--sm", id: "uc-list-card-new", "aria-label": "New use case", title: "New use case", onClick: () => onNew() }, icon("add"));
  const foldButton = h("button", { type: "button", class: "chrome-icon-btn chrome-icon-btn--sm", id: "uc-list-card-fold", "aria-expanded": "true", "aria-label": "Fold the list", title: "Fold the list", onClick: () => {
      onFoldChange(true);
      buttonEl.focus();
    } }, icon("keyboard_arrow_up"));
  const resize = h("div", { class: "panel-resize", id: "uc-list-card-resize", dataset: { edge: "right" }, role: "separator", "aria-orientation": "vertical", "aria-label": "Resize use case list. Use left and right arrow keys; double-click to reset.", tabindex: "0" });
  const live = h("span", { class: "visually-hidden", role: "status", "aria-live": "polite" });
  const bodyEl = h("div", { class: "float-card-body", id: "uc-list-card-body" });
  const cardEl = h(
    "aside",
    { class: "float-card", id: "uc-list-card", "aria-label": "Use cases", dataset: { collapsed: "false" }, hidden: true },
    resize,
    h("div", { class: "float-card-head" }, grip, h("h2", { class: "float-card-title", id: "uc-list-card-title" }, "Use cases"), countEl, h("span", { class: "uc-list-card-spacer" }), newButton, foldButton),
    live,
    bodyEl,
  );
  const badge = h("span", { class: "uc-list-button-count", "aria-hidden": "true" }, "0");
  const buttonEl = h("button", { type: "button", class: "uc-list-button", id: "uc-list-button", "aria-controls": "uc-list-card", "aria-expanded": "false", hidden: true, onClick: () => {
      onFoldChange(false);
      api.focusList();
    } }, icon("format_list_bulleted", "uc-list-button-icon"), badge);
  parent.append(cardEl, buttonEl);

  function draw() {
    const showCard = shown && !(folded && foldable);
    cardEl.hidden = !showCard;
    cardEl.dataset.collapsed = "false";
    buttonEl.hidden = !(shown && folded && foldable);
    foldButton.hidden = !foldable;
    const label = `Use cases, ${count}. Unfold the list`;
    buttonEl.setAttribute("aria-label", label);
    buttonEl.setAttribute("data-tooltip", label);
    countEl.textContent = String(count);
    badge.textContent = String(count);
    // The folded button sits where the card was left (dragged or not).
    if (!buttonEl.hidden) {
      buttonEl.style.left = cardEl.style.left;
      buttonEl.style.top = cardEl.style.top;
    }
  }

  const api = {
    cardEl,
    buttonEl,
    bodyEl,
    gripEl: grip,
    resizeEl: resize,
    liveEl: live,
    /** The card belongs to the cases section of the visible tab. */
    setShown(next) {
      shown = next;
      draw();
    },
    /** Whether a case is open: only then may the card fold to the button (with nothing open the list is the page). */
    setFoldable(next) {
      foldable = next;
      draw();
    },
    setCount(next) {
      count = next;
      draw();
    },
    setFolded(next) {
      folded = next;
      draw();
    },
    isFolded: () => folded && foldable,
    focusList() {
      cardEl.querySelector(".uc-search-input")?.focus();
    },
    /** The pending write is paused: the + stays focusable and says why. */
    setNewPaused(reason, label) {
      newButton.setAttribute("aria-disabled", reason ? "true" : "false");
      newButton.dataset.tooltip = reason || label;
    },
  };
  draw();
  return api;
}
