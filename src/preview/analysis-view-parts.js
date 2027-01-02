// CHR-1226 — what the Analysis views share: the header card, chips, the popover, focus across a redraw and the window of a
// long table. Server strings go in as text (`h`), never as markup.

import { h, icon } from "./usecases-dom.js";

const SEVERITY = {
  inconsistency: { icon: "error", label: "Inconsistency" },
  gap: { icon: "warning", label: "Gap" },
  hint: { icon: "lightbulb", label: "Hint" },
};

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const severityIcon = (severity) => icon(SEVERITY[severity].icon);

export function severityTag(severity, text = SEVERITY[severity].label) {
  return h("span", { class: "an-severity", dataset: { severity } }, severityIcon(severity), text);
}

export const basis = (kind) => h("span", { class: "an-basis", dataset: { basis: kind.toLowerCase() } }, kind);

/** The files the analysis had to leave out, as the line under a header. */
export function warningLine(findings) {
  const files = (findings.warnings ?? []).filter((w) => w.kind === "invalid_file").map((w) => w.target);
  return files.length === 0 ? null : h("p", { class: "an-line is-warning" }, severityIcon("gap"), `${plural(files.length, "file")} not loaded: ${files.join(", ")}`);
}

/** The header card of a view: title, one sentence, and what stands on the right. */
export function pageHeader(title, sentence, ...tools) {
  return h(
    "header",
    { class: "an-header an-page-header" },
    h("div", { class: "an-page-heading" }, h("h1", { class: "an-title" }, title), h("p", { class: "an-summary" }, sentence)),
    h("div", { class: "an-page-tools" }, tools),
  );
}

export function onlyGapsButton(pressed, onClick) {
  return h(
    "button",
    { type: "button", class: "an-toggle", "aria-pressed": String(pressed), dataset: { action: "only-gaps", focus: "only-gaps" }, onClick },
    icon(pressed ? "check_box" : "check_box_outline_blank"),
    "Only gaps",
  );
}

/** A chip that leads to a place. `where` tells apart chips to the same place, so that a redraw focuses the same one. */
export function placeChip(ref, label, onClick, iconName = "list_alt", where = "") {
  return h(
    "button",
    { type: "button", class: "an-ref", dataset: { place: ref, focus: where ? `place|${where}|${ref}` : `place|${ref}` }, onClick },
    icon(iconName),
    h("span", { class: "an-ref-label" }, label),
  );
}

/** One click to a use case or one of its steps (`use_case:<id>[#<variant>][/<step>]`). */
export function caseTarget(ref) {
  const [head, step] = ref.slice(ref.indexOf(":") + 1).split("/");
  const [useCase, variant] = head.split("#");
  return { view: "usecases", useCase, ...(variant ? { variant } : {}), ...(step ? { step } : {}) };
}

/** The worst open finding that `matches`, or null. */
export function openFinding(findings, matches) {
  const rank = { inconsistency: 0, gap: 1, hint: 2 };
  let found = null;
  for (const finding of findings.findings) {
    if (finding.acknowledged || !matches(finding)) continue;
    if (!found || rank[finding.severity] < rank[found.severity]) found = finding;
  }
  return found;
}

/**
 * One popover at a time inside `root`. Escape, a press outside and following a link close it.
 * @param {HTMLElement} root
 */
export function createPopover(root) {
  let el = null;
  let anchorKey = null;
  const outside = (event) => {
    if (el && !el.contains(event.target)) close(false);
  };

  function close(refocus = true) {
    if (!el) return;
    el.remove();
    el = null;
    root.ownerDocument.removeEventListener("pointerdown", outside, true);
    if (refocus) focusByKey(root, anchorKey);
  }

  /** @param {HTMLElement} anchor @param {string} title @param {any} content */
  function open(anchor, title, content) {
    close(false);
    anchorKey = anchor.dataset.focus ?? null;
    el = h(
      "div",
      { class: "an-popover", popover: "manual", role: "dialog", "aria-label": title, tabindex: "-1", dataset: { popover: "" } },
      h("p", { class: "an-popover-title" }, title),
      h("div", { class: "an-popover-body" }, content),
    );
    el.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    });
    el.addEventListener("click", (event) => {
      if (event.target.closest("[data-place]")) close(false);
    });
    root.append(el);
    el.showPopover?.();
    const at = anchor.getBoundingClientRect();
    const view = root.ownerDocument.defaultView;
    const size = el.getBoundingClientRect();
    const below = at.bottom + 4;
    el.style.left = `${Math.max(8, Math.min(at.left, view.innerWidth - size.width - 8))}px`;
    el.style.top = `${below + size.height > view.innerHeight - 8 ? Math.max(8, at.top - size.height - 4) : below}px`;
    (el.querySelector("button") ?? el).focus();
    root.ownerDocument.addEventListener("pointerdown", outside, true);
  }

  /**
   * Redraws under an open popover. While its anchor is still there it stays open with the new content and the focus on the
   * same entry (else the first); when the anchor is gone it closes and the view's heading takes the focus.
   * @param {() => void} draw
   */
  function survive(draw) {
    if (!el) return draw();
    const active = root.ownerDocument.activeElement;
    const inside = el.contains(active);
    const onItself = active === el;
    const elsewhere = !inside && active !== root.ownerDocument.body ? active : null;
    const key = active && root.contains(active) ? active.dataset.focus : null;
    const anchor = anchorKey;
    const scrolled = el.scrollTop;
    close(false);
    draw();
    const found = [...root.querySelectorAll("[data-focus]")].find((e) => e.dataset.focus === anchor);
    if (found) {
      found.click();
      if (onItself) el.focus({ preventScroll: true });
      else if (inside) focusByKey(el, key);
      else if (elsewhere?.isConnected) elsewhere.focus({ preventScroll: true });
      else focusByKey(root, key);
      el.scrollTop = scrolled;
      return;
    }
    if (elsewhere?.isConnected) return;
    const heading = root.querySelector("h1");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  return { open, close, survive };
}

/** @param {HTMLElement} root @param {string | null | undefined} key */
export function focusByKey(root, key) {
  if (!key) return;
  for (const el of root.querySelectorAll("[data-focus]")) {
    if (el.dataset.focus === key) return el.focus({ preventScroll: true });
  }
}

/** Runs `draw` and gives the keyboard focus back to what had it. */
export function keepFocus(root, draw) {
  const active = root.ownerDocument.activeElement;
  const key = active && root.contains(active) ? active.dataset.focus : null;
  draw();
  if (key && root.ownerDocument.activeElement?.dataset.focus !== key) focusByKey(root, key);
}

export const VIRTUAL_ABOVE = 100;
const OVERSCAN = 10;
const MIN_WINDOW = 40;

/**
 * The rows of a long table that are drawn: all up to 100, above that a window around what is scrolled into view. It follows the
 * measured height of the rows and where the body (`tbody[data-long]`) starts inside the scroller, so no strip stays empty.
 * @param {HTMLElement} scroller
 * @param {number} estimate the row height before a row has been drawn
 */
export function createRowWindow(scroller, estimate) {
  let height = estimate;
  const body = () => scroller.querySelector("tbody[data-long]");
  return {
    height: () => height,
    /** Scrolls so that the row at `index` of a long table lies in the drawn window. */
    reveal(index) {
      const tbody = body();
      const offset = tbody ? tbody.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop : 0;
      scroller.scrollTop = Math.max(0, offset + index * height - scroller.clientHeight / 2);
    },
    /** @param {number} count */
    slice(count) {
      if (count <= VIRTUAL_ABOVE) return { start: 0, end: count, before: 0, after: 0 };
      const tbody = body();
      const offset = tbody ? tbody.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop : 0;
      // The window's height, not the scroller's: a table card is only as high as what is in it.
      const viewport = Math.max(scroller.clientHeight, scroller.ownerDocument.defaultView.innerHeight);
      const size = Math.max(MIN_WINDOW, Math.ceil(viewport / Math.min(height, estimate)) + 2 * OVERSCAN);
      const first = Math.floor((scroller.scrollTop - offset) / height) - OVERSCAN;
      const start = Math.max(0, Math.min(first, count - size));
      const end = Math.min(count, start + size);
      return { start, end, before: start * height, after: (count - end) * height };
    },
    /** Takes the height of the drawn rows; true when it differs from what the window was computed with. */
    measure() {
      const rows = [...(body()?.querySelectorAll(":scope > tr:not(.an-spacer-row)") ?? [])];
      const average = rows.reduce((sum, row) => sum + row.offsetHeight, 0) / (rows.length || 1);
      if (!average || Math.abs(average - height) <= 2) return false;
      height = average;
      return true;
    },
  };
}

/** The empty row that stands for the rows that are not drawn. */
export const spacerRow = (height, columns) =>
  height > 0 ? h("tr", { class: "an-spacer-row", "aria-hidden": "true" }, h("td", { colspan: String(columns), style: { height: `${height}px` } })) : null;
