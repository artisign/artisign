// The "…" menu of a row (CHR-1521, design `workspace-view-row-menu`): a native `popover="auto"` with `role="menu"`, arrow keys,
// Esc back to "…". A disabled item stays visible and gives the reason where its count would be.

import { h, icon, fill } from "./usecases-dom.js";
import { handleListArrowKeys } from "./menu-keys.js";

/**
 * @typedef {{ id: string, icon: string, label: string, hint?: string, disabled?: boolean, run?: () => void } | "separator"} MenuItem
 * @param {HTMLElement} menuEl
 * @param {{ onClose?: () => void }} [options]
 */
export function createRowMenu(menuEl, { onClose = () => {} } = {}) {
  const native = typeof menuEl.showPopover === "function";
  const isOpen = () => (native ? menuEl.matches(":popover-open") : !menuEl.hidden);
  if (!native) menuEl.hidden = true;
  /** @type {{ key: string, trigger: () => HTMLElement | null } | null} */ let current = null;

  function close({ restore = false, silent = false } = {}) {
    if (!isOpen()) return;
    const trigger = current?.trigger;
    current = null;
    if (native) menuEl.hidePopover();
    else menuEl.hidden = true;
    if (!silent) onClose(); // before the focus goes back: what it renders may replace the trigger
    if (restore) trigger?.()?.focus();
  }

  /**
   * @param {{ key: string, label: string, items: MenuItem[], source: HTMLElement, trigger: () => HTMLElement | null }} opts `trigger` finds the "…" again after a re-render
   */
  function open({ key, label, items, source, trigger }) {
    if (isOpen()) {
      const same = current?.key === key;
      close({ silent: true });
      if (same) return onClose();
    }
    current = { key, trigger };
    menuEl.setAttribute("aria-label", label);
    fill(
      menuEl,
      items.map((item) => {
        if (item === "separator") return h("hr", { "aria-hidden": "true" });
        return h(
          "button",
          {
            type: "button",
            class: "ws-menu-item",
            role: "menuitem",
            id: `ws-menu-${item.id}`,
            disabled: item.disabled,
            onClick: () => {
              close();
              item.run?.();
            },
          },
          icon(item.icon),
          h("span", { class: "ws-menu-text" }, item.label),
          item.hint ? h("span", { class: "ws-menu-hint" }, item.hint) : null,
        );
      }),
    );
    if (native) menuEl.showPopover({ source });
    else menuEl.hidden = false;
    /** @type {HTMLElement | null} */ (menuEl.querySelector("button:not([disabled])"))?.focus();
  }

  menuEl.addEventListener("keydown", (evt) => {
    if (evt.key === "Escape") {
      evt.preventDefault();
      evt.stopPropagation();
      close({ restore: true });
      return;
    }
    if (evt.key === "Tab") {
      close({ restore: true });
      return;
    }
    handleListArrowKeys(evt, /** @type {HTMLElement[]} */ ([...menuEl.querySelectorAll("button:not([disabled])")]));
  });
  // The browser's own light dismiss closes the menu without asking `close`.
  menuEl.addEventListener("toggle", (evt) => {
    if (/** @type {ToggleEvent} */ (evt).newState === "closed" && !isOpen()) onClose();
  });
  if (!native) {
    document.addEventListener("pointerdown", (evt) => {
      if (!menuEl.hidden && !menuEl.contains(/** @type {Node} */ (evt.target))) close();
    });
  }

  return { open, close, isOpen, key: () => current?.key ?? null };
}
