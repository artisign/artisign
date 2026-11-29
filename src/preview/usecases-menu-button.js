// Use Cases tab — the menu-button pattern of the design's build rules (chr-1301), shared by the More menu and the variant menu.
// The trigger is a command invoker (`commandfor` + `command="toggle-popover"`; `popovertarget` where only popover exists), the panel a
// `popover="auto"` right after it holding a nested `<div focusgroup="menu nomemory">` (no explicit `role="menu"`: the focusgroup infers
// roles), the items are buttons, a separator is an `<hr>`. Browsers without focusgroup get roles and arrow keys from script; browsers
// without popover get a plain toggle.

import { h } from "./usecases-dom.js";

const NATIVE_POPOVER = typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;
const NATIVE_FOCUSGROUP = typeof HTMLElement !== "undefined" && "focusGroup" in HTMLElement.prototype;
/** Invoker commands (`commandfor`) are newer than popover: Firefox 125-143 and Safari 17-26.1 have the popover only and need `popovertarget`. */
const INVOKER_COMMANDS = typeof HTMLButtonElement !== "undefined" && "commandForElement" in HTMLButtonElement.prototype;
const ANCHORED = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("position-area", "block-end");
// One outside-click listener per menu for the fallback toggle: a redraw of the storyboard replaces the previous one.
const outsideListeners = new Map();

/**
 * @param {{
 *   triggerId: string, menuId: string,
 *   triggerProps?: Record<string, any>, triggerChildren: any,
 *   panelClass: string, itemsClass: string,
 *   items: any[],
 *   initialFocus?: (buttons: HTMLElement[]) => HTMLElement | undefined,
 * }} options `initialFocus`: the item the keyboard enters the menu on (default the first)
 * @returns {{ fragment: DocumentFragment, trigger: HTMLElement, panel: HTMLElement, close: () => void }}
 */
export function menuButton({ triggerId, menuId, triggerProps = {}, triggerChildren, panelClass, itemsClass, items: children, initialFocus = (buttons) => buttons[0] }) {
  const trigger = h("button", { type: "button", id: triggerId, "aria-haspopup": "menu", "aria-expanded": "false", ...(INVOKER_COMMANDS || !NATIVE_POPOVER ? { commandfor: menuId, command: "toggle-popover" } : { popovertarget: menuId }), ...triggerProps }, triggerChildren);
  const items = h("div", { class: itemsClass, focusgroup: "menu nomemory", "aria-labelledby": triggerId }, children);
  const panel = h("div", { id: menuId, class: panelClass, popover: "auto", dataset: { open: "false" } }, items);

  const buttons = () => [...items.querySelectorAll("button")].filter((b) => b.getAttribute("aria-disabled") !== "true");
  let enterOnOpen = false;

  function isOpen() {
    return NATIVE_POPOVER ? panel.matches(":popover-open") : panel.dataset.open === "true";
  }
  function close() {
    if (NATIVE_POPOVER) panel.hidePopover?.();
    else setOpen(false);
  }
  function setOpen(open) {
    panel.dataset.open = String(open);
    trigger.setAttribute("aria-expanded", String(open));
    if (open && !ANCHORED) place();
    if (open && enterOnOpen) initialFocus(buttons())?.focus();
    if (!open && enterOnOpen) trigger.focus();
    enterOnOpen = false;
  }
  /** Without CSS anchor positioning the popover would sit centred in the viewport: it goes under its trigger instead. */
  function place() {
    const box = trigger.getBoundingClientRect();
    panel.style.position = "fixed";
    panel.style.inset = "auto";
    panel.style.margin = "0";
    panel.style.top = `${Math.round(box.bottom + 6)}px`;
    panel.style.left = `${Math.max(8, Math.round(box.right - panel.offsetWidth))}px`;
  }

  if (NATIVE_POPOVER) {
    // aria-expanded follows the popover itself; focus moves in `toggle` (the `command` event fires before the menu is open).
    panel.addEventListener("toggle", (event) => setOpen(event.newState === "open"));
  } else {
    trigger.addEventListener("click", () => setOpen(!isOpen()));
    const outside = (event) => {
      if (isOpen() && !panel.contains(event.target) && !trigger.contains(event.target)) setOpen(false);
    };
    outsideListeners.get(menuId)?.();
    document.addEventListener("pointerdown", outside);
    outsideListeners.set(menuId, () => document.removeEventListener("pointerdown", outside));
    panel.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        enterOnOpen = true;
        setOpen(false);
      }
    });
  }
  trigger.addEventListener("pointerdown", () => {
    enterOnOpen = false; // a pointer open keeps focus on the trigger; only the keyboard enters the menu
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      enterOnOpen = true;
      if (isOpen()) initialFocus(buttons())?.focus();
      else trigger.click();
    } else if (event.key === "Enter" || event.key === " ") enterOnOpen = true;
  });

  if (!NATIVE_FOCUSGROUP) {
    // Fallback for browsers without focusgroup: roles and Up / Down / Home / End by hand.
    items.setAttribute("role", "menu");
    for (const button of items.querySelectorAll("button")) if (!button.hasAttribute("role")) button.setAttribute("role", "menuitem");
    items.addEventListener("keydown", (event) => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const list = buttons();
      const at = list.indexOf(document.activeElement);
      if (at < 0) return;
      event.preventDefault();
      list[event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 : (at + (event.key === "ArrowUp" ? -1 : 1) + list.length) % list.length].focus();
    });
  }

  const fragment = document.createDocumentFragment();
  fragment.append(trigger, panel); // the panel right after its trigger: no implicit aria-details
  return { fragment, trigger, panel, close };
}
