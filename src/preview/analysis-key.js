// CHR-1246 — "Key to the marks": one popover for all Analysis views, opened by the last tool of the tool bar. Words and
// icons are the ones the views use; the groups for lines and stages show only where there is a map.

import { h, fill, icon } from "./usecases-dom.js";
import { SEVERITIES } from "./analysis-findings-data.js";
import { STAGE_MARKS, STATUS_LABELS } from "./analysis-map-data.js";
import { validationChip } from "./analysis-map-panel.js";

/** Whether a native popover is open (false where the browser has no Popover API). @param {HTMLElement} el */
export function isPopoverOpen(el) {
  try {
    return el.matches(":popover-open");
  } catch {
    return false;
  }
}

/** Room between the popover, the tool and the edges of the window. */
const GAP = 8;

function content() {
  const row = (sample, text) => h("li", null, sample, h("span", null, text));
  const group = (id, title, items) =>
    h("div", { dataset: { keyGroup: id } }, h("h3", { class: "jm-section-title" }, title), h("ul", null, items));
  const line = (kind) => h("span", { class: `an-key-line is-${kind}`, "aria-hidden": "true" });
  return [
    group("lines", "Lines", [
      row(line("solid"), "Goes on"),
      row(line("wait"), "Waits for something outside"),
      row(line("back"), "Goes back"),
      row(line("meet"), "Two personas meet"),
    ]),
    group("stages", "Stages", [
      row(h("span", { class: "an-key-dot", "aria-hidden": "true" }), "Has a use case"),
      row(h("span", { class: "an-key-dot is-gap", "aria-hidden": "true" }), "Has no use case"),
      row(icon(STAGE_MARKS.firstValue.icon), `${STAGE_MARKS.firstValue.label} for the persona`),
      row(icon(STAGE_MARKS.joint.icon), STAGE_MARKS.joint.label),
    ]),
    group(
      "findings",
      "Open findings",
      SEVERITIES.map((s) => h("li", null, h("span", { class: "an-severity", dataset: { severity: s.id } }, icon(s.icon), s.label))),
    ),
    group(
      "validation",
      "Checked in the running app",
      Object.keys(STATUS_LABELS).map((status) => h("li", null, validationChip({ status }))),
    ),
  ];
}

/**
 * @param {{ popoverEl: HTMLElement, barEl: HTMLElement }} args the popover and the tool bar it stands beside
 */
export function createAnalysisKey({ popoverEl, barEl }) {
  fill(popoverEl, content());
  const toolEl = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        type: "button",
        id: "analysis-key-toggle",
        class: "tool-btn",
        "aria-label": "Key to the marks",
        "aria-expanded": "false",
        "aria-controls": popoverEl.id,
        popovertarget: popoverEl.id,
      },
      icon("legend_toggle"),
    )
  );
  const sepEl = h("span", { class: "tool-sep", role: "separator" });
  /** Takes the tool out of the bar again. */
  let remove = null;

  /** Beside the tool; above it when the bar lies docked at the bottom. */
  function place() {
    const at = toolEl.getBoundingClientRect();
    const view = popoverEl.ownerDocument.defaultView;
    const docked = barEl.dataset.orientation === "horizontal";
    const clamp = (value, room) => Math.max(GAP, Math.min(value, room - GAP));
    const beside = at.right + GAP * 2;
    // The width first: a narrow window wraps the groups, which changes what is measured next.
    popoverEl.style.maxWidth = `${view.innerWidth - (docked ? GAP : beside) - GAP}px`;
    const size = popoverEl.getBoundingClientRect();
    popoverEl.style.left = `${clamp(docked ? at.left : beside, view.innerWidth - size.width)}px`;
    const top = docked ? at.top - size.height - GAP : at.top - GAP * 4;
    popoverEl.style.top = `${clamp(top, view.innerHeight - size.height)}px`;
  }

  popoverEl.addEventListener("toggle", () => {
    const open = isPopoverOpen(popoverEl);
    toolEl.setAttribute("aria-expanded", String(open));
    if (open) place();
    else if (toolEl.isConnected) toolEl.focus(); // not when the tab was left
  });

  return {
    /** The tool is in the bar while the Analysis tab is open; leaving closes the popover. */
    setOpenTab(onAnalysis, toolBar) {
      if (onAnalysis) {
        remove ??= toolBar.addTool(toolEl, sepEl);
        return;
      }
      remove?.();
      remove = null;
      if (isPopoverOpen(popoverEl)) popoverEl.hidePopover();
    },
    /** The Analysis view that is shown; only the map has lines and stages. */
    setView(id) {
      for (const group of popoverEl.querySelectorAll('[data-key-group="lines"], [data-key-group="stages"]'))
        /** @type {HTMLElement} */ (group).hidden = id !== "journey";
      if (isPopoverOpen(popoverEl)) place();
    },
  };
}
