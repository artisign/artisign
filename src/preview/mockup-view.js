// Mockup view (CHR-1357): one frame per variant in one top-aligned row on the free canvas (the same pane the Screens canvas pans and zooms — see mockup-zoom.js), each rendered live at its own size in a sandboxed, measure-and-grow-to-fit iframe fetched via `fetchRenderFor` — see iframe-fit.js (shared with design-system.js's renderVariantCell).

import { createFittingIframe } from "./iframe-fit.js";
import { icon } from "./icons.js";
import { setMarkdown } from "./markdown.js";

/**
 * @param {HTMLElement} container
 * @param {{ name: string, title?: string, description?: string, variants: { id: string, title: string, description?: string }[] }} mockup
 * @param {{
 *   fetchRenderFor: (variantId: string) => Promise<{ ok: true, html: string } | { ok: false, message: string }>,
 *   onColumnMeasured?: (variantId: string, settled: boolean) => void,
 *   onFrameLoad?: (variantId: string, iframe: HTMLIFrameElement) => void,
 *   onSelect?: (variantId: string) => void,
 * }} deps `onColumnMeasured` fires once per column, each time its iframe's
 *   FINAL size (width and height, via createFittingIframe's `onFitted`) is
 *   known — the caller (app.js) uses it to re-lay the row out on the canvas as frames
 *   arrive asynchronously. Must not fire any earlier: at `load`,
 *   before iframe-fit.js's own rAF has set the real height, every frame
 *   still reports its CSS-default placeholder height. `onFrameLoad` fires
 *   on every load of a column's iframe (the comment layer attaches to the
 *   fresh document there). `onSelect` fires when the human presses a frame's label (the frame's own document is wired by the caller in `onFrameLoad`).
 * @returns {{ variantId: string, letter: string, iframe: HTMLIFrameElement, countsEl: HTMLElement, columnEl: HTMLElement }[]} the columns, in order
 */
export function renderMockupView(container, mockup, { fetchRenderFor, onColumnMeasured, onFrameLoad, onSelect }) {
  container.innerHTML = "";

  const header = document.createElement("div");
  // Visually hidden: the design shows only the columns on the canvas — the open mockup is named by the card's selected row and each column's label.
  header.className = "mockup-view-header visually-hidden";
  const title = document.createElement("h1");
  title.textContent = mockup.title ?? mockup.name;
  header.appendChild(title);
  if (mockup.description) {
    const description = document.createElement("div");
    description.className = "mockup-view-description md";
    setMarkdown(description, mockup.description);
    header.appendChild(description);
  }
  container.appendChild(header);

  if (mockup.variants.length === 0) {
    const empty = document.createElement("p");
    empty.className = "mockup-view-empty";
    empty.textContent = "No variants yet.";
    container.appendChild(empty);
    return [];
  }

  // The wrap is the holder the canvas positions and scales (applyMockupCanvas in mockup-zoom.js, like #screen-holder); the row inside it sizes to its own unscaled content.
  const columnsWrap = document.createElement("div");
  columnsWrap.className = "mockup-columns-wrap";
  const columns = document.createElement("div");
  columns.className = "mockup-columns";
  const rendered = mockup.variants.map((variant, index) => {
    const column = renderColumn(variant, index, mockup.title ?? mockup.name, fetchRenderFor, onColumnMeasured, onFrameLoad, onSelect);
    columns.appendChild(column.el);
    return column.handle;
  });
  columnsWrap.appendChild(columns);
  container.appendChild(columnsWrap);
  return rendered;
}

/**
 * Marks one column as the selected variant (the teal ring around its frame, `aria-current` on its group); `null` marks none.
 * @param {{ variantId: string, columnEl: HTMLElement }[]} columns
 * @param {string | null} variantId
 */
export function markSelectedColumn(columns, variantId) {
  for (const column of columns) {
    const on = column.variantId === variantId;
    column.columnEl.classList.toggle("is-selected", on);
    if (on) column.columnEl.setAttribute("aria-current", "true");
    else column.columnEl.removeAttribute("aria-current");
  }
}

/** A column's letter: A, B, C … — the number once the alphabet runs out. @param {number} index */
export function variantLetter(index) {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

/**
 * The count chips in a column header: open, detached, and resolved (only
 * while Show resolved is on). Each is a button that opens the first thread of
 * its kind; the one holding the open thread is aria-expanded.
 * @param {HTMLElement} countsEl
 * @param {{ open: number, detached: number, resolved: number }} counts
 * @param {{ showResolved: boolean, activeKind: "open" | "detached" | "resolved" | null, onOpen: (kind: "open" | "detached" | "resolved") => void }} opts
 */
export function renderColumnChips(countsEl, counts, { showResolved, activeKind, onOpen }) {
  countsEl.replaceChildren();
  const specs = [
    ["open", counts.open, "chat_bubble", "open comment"],
    ["detached", counts.detached, "warning", "detached comment"],
    ...(showResolved ? [["resolved", counts.resolved, "check", "resolved comment"]] : []),
  ];
  for (const [kind, count, glyph, noun] of specs) {
    if (!count) continue;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "comment-count-chip";
    chip.dataset.kind = kind;
    chip.setAttribute("aria-label", `${count} ${noun}${count === 1 ? "" : "s"}`);
    chip.setAttribute("aria-expanded", String(activeKind === kind));
    const icon = document.createElement("span");
    icon.className = "icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = glyph;
    chip.append(icon, String(count));
    chip.addEventListener("click", () => onOpen(/** @type {"open" | "detached" | "resolved"} */ (kind)));
    countsEl.appendChild(chip);
  }
}

/**
 * @param {{ id: string, title: string, description?: string }} variant
 * @param {number} index array position — array order is frame order, per
 *   ADR-003 — rendered as the variant's letter.
 * @param {string} mockupTitle the column group's accessible name is "<mockup title>: <variant title>"
 * @param {(variantId: string) => Promise<{ ok: true, html: string } | { ok: false, message: string }>} fetchRenderFor
 * @param {(() => void) | undefined} onColumnMeasured
 * @param {((variantId: string, iframe: HTMLIFrameElement) => void) | undefined} onFrameLoad
 * @param {((variantId: string) => void) | undefined} onSelect
 */
function renderColumn(variant, index, mockupTitle, fetchRenderFor, onColumnMeasured, onFrameLoad, onSelect) {
  const column = document.createElement("div");
  column.className = "mockup-column";
  column.setAttribute("role", "group");
  column.setAttribute("aria-label", `${mockupTitle}: ${variant.title || variant.id}`);

  // The label is chrome text, kept at native size under the canvas zoom and hung above the frame (.mockup-column-head).
  const head = document.createElement("div");
  head.className = "mockup-column-head";
  head.addEventListener("click", (evt) => {
    if (!(evt.target instanceof Element) || evt.target.closest("button")) return; // the count chips open threads, they do not select
    onSelect?.(variant.id);
  });
  column.appendChild(head);

  // The frame label (design `frame-label`): the mockup icon, the variant's letter and "<mockup title>: <variant title>", with the count chips next to it. The variant's description is its tooltip.
  const row = document.createElement("div");
  row.className = "mockup-column-label";
  if (variant.description) row.dataset.tooltip = variant.description;
  head.appendChild(row);

  const letter = variantLetter(index);
  const nameEl = document.createElement("span");
  nameEl.className = "frame-label-name";
  nameEl.textContent = letter;
  const detailEl = document.createElement("span");
  detailEl.className = "frame-label-detail mockup-column-text";
  detailEl.textContent = `${mockupTitle}: ${variant.title || variant.id}`;
  row.append(icon("view_column", "frame-label-icon"), nameEl, detailEl);

  const countsEl = document.createElement("div");
  countsEl.className = "mockup-column-counts";
  row.appendChild(countsEl);

  const errorEl = document.createElement("p");
  errorEl.className = "mockup-column-error";
  errorEl.hidden = true;
  column.appendChild(errorEl);

  // onFitted fires once BOTH dimensions are final (see iframe-fit.js) — only then is the row's size trustworthy.
  // `settled` is true once the variant's markup is in: the empty frame's own first load is no measurement.
  const iframe = createFittingIframe(() => onColumnMeasured?.(variant.id, iframe.hasAttribute("srcdoc")));
  iframe.className = "mockup-column-frame";
  iframe.addEventListener("load", () => onFrameLoad?.(variant.id, iframe));
  column.appendChild(iframe);

  fetchRenderFor(variant.id).then((result) => {
    if (result.ok) {
      iframe.srcdoc = result.html;
    } else {
      errorEl.textContent = result.message;
      errorEl.hidden = false;
      onColumnMeasured?.(variant.id, true); // a failed variant has no frame to wait for
    }
  });

  return { el: column, handle: { variantId: variant.id, letter, iframe, countsEl, columnEl: column } };
}
