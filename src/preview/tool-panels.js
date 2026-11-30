// CHR-1268 / CHR-1332 — the right column's tool panels: Inspect, Notes, Comments, Coverage / the step drawer or — while comparing — Compare's Differences. Several can be open at once: each is a pane of its own (one shell each) and stacks in the right column (right-column.js). The grip drags a pane (position remembered per viewer and pane type), the cross closes it.
//
// Coverage and the step drawer are the wide panels of the Use Cases view and share one shell (opening one replaces the other); every other panel has a shell of its own. Compare's Differences are the pane of a mode, not of a tool: while comparing and no tool panel is open they show by themselves, and their cross leaves Compare (design: "Close leaves Compare"); a tool panel opened meanwhile takes their place, and closing the last one brings the Differences back.

import { makeCardDraggable } from "./float-card.js";

/** @typedef {"inspect" | "notes" | "comments" | "coverage" | "drawer" | "compare"} PanelId */

/** The panels, by id: their title. */
const PANELS = /** @type {const} */ ({
  inspect: { title: "Inspect" },
  notes: { title: "Notes" },
  comments: { title: "Comments" },
  coverage: { title: "Coverage" },
  drawer: { title: "Step details" }, // CHR-1303: the use-case step drawer shares the wide shell with Coverage; it draws its own head (position, pin, expand, close)
  compare: { title: "Differences" },
});

/** The shell each panel lives in. Coverage and the drawer share the one the page declares (`#tool-panel`); the others get a copy of it. */
const SLOT = /** @type {const} */ ({ inspect: "inspect", notes: "notes", comments: "comments", coverage: "wide", drawer: "wide", compare: "compare" });
/** The panel a tool opens that makes room for another one (they share a shell). */
const PARTNER = { coverage: "drawer", drawer: "coverage" };

/**
 * @param {{
 *   panelEl: HTMLElement,
 *   sections: Record<PanelId, HTMLElement>,
 *   storage: Storage,
 *   onChange: (shown: PanelId[], opened: Exclude<PanelId, "compare">[]) => void,
 *   onClose: (id: Exclude<PanelId, "compare">, returnFocus: boolean) => void,
 *   onLeaveCompare: () => void,
 * }} args `panelEl` is the page's shell (head with grip, title, context and cross, live region, body): it hosts Coverage and the step drawer and is copied for every other panel. `onChange` runs after every change of what shows (`shown`: the panels on screen, `opened`: the tool panels the user asked for, oldest first); `onClose` runs when a tool panel closes (cross, Escape, replaced by its partner) — before `onChange` — so the owner can leave the tool's mode.
 */
export function createToolPanels({ panelEl, sections, storage, onChange, onClose, onLeaveCompare }) {
  /** @type {Exclude<PanelId, "compare">[]} the tool panels the user opened, oldest first */
  let openedOrder = [];
  let comparing = false;

  // One shell per slot. The page's shell keeps Coverage and the drawer; the others are copies with their own ids.
  for (const section of Object.values(sections)) section.remove();
  const template = /** @type {HTMLElement} */ (panelEl.cloneNode(true));
  /** @type {Map<string, { shell: HTMLElement, titleEl: HTMLElement, contextEl: HTMLElement, closeEl: HTMLButtonElement, active: PanelId | null, drag: ReturnType<typeof makeCardDraggable> }>} */
  const slots = new Map();
  let previous = panelEl;
  for (const slotName of ["wide", "inspect", "notes", "comments", "compare"]) {
    let shell = panelEl;
    if (slotName !== "wide") {
      shell = /** @type {HTMLElement} */ (template.cloneNode(true));
      for (const el of [shell, ...shell.querySelectorAll("[id]")]) el.id = el.id.replace(/^tool-panel/, `tool-panel-${slotName}`);
      shell.setAttribute("aria-labelledby", `tool-panel-${slotName}-title`);
      shell.hidden = true;
      previous.after(shell);
      previous = shell;
    }
    shell.classList.add("tool-shell");
    const shellBody = /** @type {HTMLElement} */ (shell.querySelector(".float-card-body"));
    shellBody.replaceChildren();
    for (const [id, section] of Object.entries(sections)) if (SLOT[id] === slotName) shellBody.append(section);
    const entry = {
      shell,
      titleEl: /** @type {HTMLElement} */ (shell.querySelector(".float-card-title")),
      contextEl: /** @type {HTMLElement} */ (shell.querySelector(".tool-panel-context")),
      closeEl: /** @type {HTMLButtonElement} */ (shell.querySelector('[data-part="close"]')),
      active: /** @type {PanelId | null} */ (null),
      drag: /** @type {any} */ (null),
    };
    entry.drag = makeCardDraggable({
      cardEl: shell,
      gripEl: /** @type {HTMLElement} */ (shell.querySelector(".float-grip")),
      storage,
      // CHR-1321: the place is remembered per pane type (a docked pane stores none and opens in the right column).
      key: () => `artisign.tool-panel.position.${entry.active ?? slotName}`,
      label: "Panel",
      liveEl: /** @type {HTMLElement} */ (shell.querySelector('[role="status"]')),
    });
    entry.closeEl.addEventListener("click", () => {
      if (entry.active === "compare") onLeaveCompare();
      else if (entry.active !== null) closeOne(/** @type {Exclude<PanelId, "compare">} */ (entry.active), true);
    });
    slots.set(slotName, entry);
  }

  let shownKey = "";

  /** The panel each slot shows right now. */
  function wanted(slotName) {
    if (slotName === "compare") return comparing && openedOrder.length === 0 ? "compare" : null;
    if (slotName === "wide") return openedOrder.includes("drawer") ? "drawer" : openedOrder.includes("coverage") ? "coverage" : null;
    return openedOrder.includes(slotName) ? slotName : null;
  }

  function reconcile() {
    for (const [slotName, entry] of slots) {
      const next = wanted(slotName);
      if (next === entry.active) continue;
      entry.active = next;
      entry.shell.hidden = next === null;
      // CHR-1311: Coverage is wider than the column (size.uc-drawer); the stylesheet keys on this.
      if (next === null) delete entry.shell.dataset.panel;
      else entry.shell.dataset.panel = next;
      for (const [id, section] of Object.entries(sections)) if (SLOT[id] === slotName) section.hidden = id !== next;
      if (next !== null) {
        entry.titleEl.textContent = PANELS[next].title;
        entry.contextEl.textContent = "";
        entry.drag.restore();
      }
      entry.closeEl.setAttribute("aria-label", next === "compare" ? "Close Differences and leave Compare" : `Close ${next === null ? "panel" : PANELS[next].title}`);
      entry.closeEl.dataset.tooltip = next === "compare" ? "Leave Compare" : "Close panel";
    }
    const shown = shownIds();
    const key = shown.join(",");
    if (key === shownKey) return;
    shownKey = key;
    onChange(shown, [...openedOrder]);
  }

  function shownIds() {
    return /** @type {PanelId[]} */ ([...slots.values()].map((entry) => entry.active).filter((id) => id !== null));
  }

  /** Closes `id` (a tool panel the user opened); false when it was not open. */
  function closeOne(id, returnFocus = true) {
    if (!openedOrder.includes(id)) return false;
    openedOrder = openedOrder.filter((other) => other !== id);
    onClose(id, returnFocus);
    reconcile();
    return true;
  }

  return {
    /** @param {Exclude<PanelId, "compare">} id */
    open(id) {
      if (openedOrder.includes(id)) return;
      const partner = PARTNER[id];
      const replaced = partner && openedOrder.includes(partner) ? partner : null;
      if (replaced) openedOrder = openedOrder.filter((other) => other !== replaced);
      openedOrder.push(id);
      // The panel that makes room tells its owner (the drawer leaves its step selection); focus stays where the user is.
      if (replaced) onClose(replaced, false);
      reconcile();
    },
    /** Closes the newest tool panel (Escape peels them one by one); false when none is open. */
    close(returnFocus = true) {
      const id = openedOrder.at(-1);
      return id === undefined ? false : closeOne(id, returnFocus);
    },
    closeOne,
    /** Closes every tool panel (a project switch). */
    closeAll(returnFocus = false) {
      const ids = [...openedOrder];
      openedOrder = [];
      for (const id of ids) onClose(id, returnFocus);
      reconcile();
    },
    /** @param {Exclude<PanelId, "compare">} id */
    toggle(id) {
      if (openedOrder.includes(id)) closeOne(id, false);
      else this.open(id);
    },
    /** @param {boolean} on whether Compare is on (its Differences show while no tool panel is open) */
    setComparing(on) {
      if (comparing === on) return;
      comparing = on;
      reconcile();
    },
    /** What the title line's right-hand side of panel `id` says (the shown scope: "home, default"). @param {PanelId} id @param {string} text */
    setContext(id, text) {
      const entry = slots.get(SLOT[id]);
      if (entry && entry.active === id) entry.contextEl.textContent = text;
    },
    /** Whether the user has tool panel `id` open. @param {PanelId} id */
    isOpen: (id) => openedOrder.includes(/** @type {any} */ (id)),
    /** Whether panel `id` is on screen (Compare's Differences count). @param {PanelId} id */
    isShown: (id) => shownIds().includes(id),
    /** The panels on screen. */
    shownIds,
    /** The tool panels the user opened, oldest first. */
    openedIds: () => [...openedOrder],
    /** Every shell (the panes of the right column). */
    shellEls: () => [...slots.values()].map((entry) => entry.shell),
    contains: (node) => [...slots.values()].some((entry) => entry.shell.contains(node)),
  };
}
