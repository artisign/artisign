// Use Cases tab — the left panel of the use-case list: search, filter chips, result line with sort, and the virtual tree.
// Only the rows in (or near) the viewport exist as DOM; the flat row array comes from usecases-data.js (flattenTree /
// flattenFlat). Group counts come from the facets, rows from paged queries — the panel never holds thousands of nodes.

import { h, icon, patchChildren } from "./usecases-dom.js";
import { filterChip, countPill } from "./usecases-parts.js";
import { statusDot } from "./usecases-parts.js";
import { validationChip, severityMarks } from "./usecases-validation.js";
import { VALIDATION_LABELS, SEVERITY_ORDER, severityText, projectValidates } from "./usecases-validation-data.js";
import { rowTops, visibleWindow, treeKeyNav, ROW_HEIGHT, SORTS, STATUS_LABELS, formatCount, plural, hasActiveFilters } from "./usecases-data.js";

const FALLBACK_VIEWPORT = 600;
const SEARCH_DEBOUNCE_MS = 250;

function rowDomId(key) {
  return `uc-row-${key.replace(/[^a-zA-Z0-9-]/g, "_")}`;
}

/**
 * @param {HTMLElement} el the panel's container (filled once)
 * @param {{
 *   onQuery: (text: string) => void,
 *   onFilterMenu: (kind: string, anchor: HTMLElement) => void,
 *   onClearFilter: (kind: string) => void,
 *   onToggleHasVariants: () => void,
 *   onToggleHasFindings: () => void,
 *   onSortMenu: (anchor: HTMLElement) => void,
 *   onOpenCase: (id: string) => void,
 *   onToggleGroup: (path: string) => void,
 *   onMore: (path: string | null) => void,
 *   onActive: (key: string | null) => void,
 *   onNeedMore: () => void, // scrolled near the end of a flat list
 *   onRetry: (path: string | null) => void, // the page request failed: try again (nothing retries by itself)
 * }} handlers
 */
export function createListPanel(el, handlers) {
  let model = null;
  let layout = { tops: [], total: 0 };
  let timer = null;

  const search = h("input", { type: "search", class: "chrome-field uc-search-input", placeholder: "Find title, trigger, steps", "aria-label": "Search use cases", autocomplete: "off" });
  const filters = h("div", { class: "uc-filters" });
  const result = h("div", { class: "uc-result" });
  const spacer = h("div", { class: "uc-tree-spacer" });
  const windowEl = h("div", { class: "uc-tree-window" });
  const tree = h("div", { class: "uc-tree", role: "tree", tabindex: "0", "aria-label": "Use cases" }, spacer, windowEl);
  const status = h("p", { class: "uc-list-status", role: "status", hidden: true });

  el.append(
    h("div", { class: "uc-search" }, icon("search"), search),
    filters,
    result,
    status,
    tree,
  );

  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => handlers.onQuery(search.value), SEARCH_DEBOUNCE_MS);
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && search.value !== "") {
      search.value = "";
      clearTimeout(timer);
      handlers.onQuery("");
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      tree.focus();
    }
  });
  // The card that holds the list has no height while it is folded: the window is drawn again once it has one.
  if (typeof ResizeObserver === "function") new ResizeObserver(() => drawWindow()).observe(tree);
  tree.addEventListener("scroll", () => {
    drawWindow();
    maybeNeedMore();
  });
  tree.addEventListener("keydown", (event) => {
    if (!model || !["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", " "].includes(event.key)) return;
    event.preventDefault();
    const next = treeKeyNav(model.rows, model.activeKey, event.key);
    if (next.activeKey !== model.activeKey) {
      model.activeKey = next.activeKey;
      handlers.onActive(next.activeKey);
      scrollToKey(next.activeKey);
      drawWindow();
    }
    const action = next.action;
    if (action?.type === "toggle") handlers.onToggleGroup(action.path);
    else if (action?.type === "open") handlers.onOpenCase(action.id);
    else if (action?.type === "more") handlers.onMore(action.path);
  });

  function viewportHeight() {
    return tree.clientHeight || FALLBACK_VIEWPORT;
  }

  function maybeNeedMore() {
    if (!model?.rows.some((row) => row.kind === "more" && row.path === null)) return;
    if (tree.scrollTop + viewportHeight() > layout.total - ROW_HEIGHT.case * 6) handlers.onNeedMore();
  }

  function scrollToKey(key) {
    const index = model?.rows.findIndex((row) => row.key === key) ?? -1;
    if (index < 0) return;
    const top = layout.tops[index];
    const height = ROW_HEIGHT[model.rows[index].kind];
    if (top < tree.scrollTop) tree.scrollTop = top;
    else if (top + height > tree.scrollTop + viewportHeight()) tree.scrollTop = top + height - viewportHeight();
  }

  function rowEl(row, index) {
    const pad = 8 + row.depth * 14;
    const common = { role: "treeitem", id: rowDomId(row.key), dataset: { key: row.key }, "aria-level": String(row.depth + 1), "aria-setsize": null, style: { top: `${layout.tops[index]}px`, height: `${ROW_HEIGHT[row.kind]}px`, "padding-left": `${pad}px` } };
    const active = model.activeKey === row.key;
    if (row.kind === "group" || row.kind === "ungrouped") {
      return h(
        "div",
        { ...common, class: `uc-group-row${active ? " is-active" : ""}`, "aria-expanded": row.open ? "true" : "false", onClick: () => { handlers.onActive(row.key); handlers.onToggleGroup(row.path); } },
        icon(row.open ? "expand_more" : "chevron_right", "uc-group-chevron"),
        icon(row.open ? "folder_open" : "folder", "uc-group-folder"),
        h("span", { class: "uc-group-name" }, row.name),
        h("span", { class: "uc-group-count" }, formatCount(row.count)),
      );
    }
    if (row.kind === "case") {
      const u = row.u;
      const selected = model.selectedId === u.id;
      // A case a constellation filter matched only through one of its variants says so instead of counting it as its own.
      const viaVariant = Boolean(model.filters.constellation) && !(u.constellations ?? []).includes(model.filters.constellation);
      const marks = rowMarks(u);
      const meta = [
        ...marks.state,
        ...severityMarks(marks.findings, { limit: 2 }),
        u.branches ? countPill("call_split", u.branches, "branches", "branch") : null,
        u.constellations?.length ? countPill("hub", u.constellations.length, "constellations", "constellation") : null,
        ...(u.variants ? [h("span", { "aria-hidden": "true" }, "·"), h("span", null, plural(u.variants, "variant"))] : []),
        ...(viaVariant ? [h("span", { class: "uc-list-via" }, "matched by a variant")] : []),
      ];
      return h(
        "div",
        { ...common, class: `uc-list-row${selected ? " is-selected" : ""}${active ? " is-active" : ""}`, "aria-selected": selected ? "true" : "false", "aria-label": marks.name, onClick: () => { handlers.onActive(row.key); handlers.onOpenCase(u.id); } },
        h("div", { class: "uc-list-title", title: u.title }, u.title),
        h("div", { class: "uc-list-meta" }, meta),
      );
    }
    if (row.kind === "more") {
      return h("div", { ...common, class: `uc-more-row${active ? " is-active" : ""}`, onClick: () => { handlers.onActive(row.key); handlers.onMore(row.path); } }, h("span", { class: "uc-more-link" }, `Show ${formatCount(row.remaining)} more`));
    }
    if (row.kind === "error") {
      return h("div", { ...common, class: "uc-error-row", role: "none" }, h("span", { class: "uc-error-text" }, `Could not load more: ${row.message}`), h("button", { type: "button", class: "uc-link-btn", onClick: () => handlers.onRetry(row.path ?? null) }, "Retry"));
    }
    if (row.kind === "loading") return h("div", { ...common, class: "uc-loading-row", role: "none" }, "Loading…");
    return h("div", { ...common, class: "uc-header-row", role: "none" }, row.name);
  }

  /** The start of a row's second line and, when it carries marks, the row's accessible name with all of them. */
  function rowMarks(u) {
    const validation = model.marks?.validation;
    const findings = model.marks?.findings?.get(u.id);
    const status = STATUS_LABELS[u.status] ?? u.status;
    const state = projectValidates(validation) ? (validation[u.id]?.status ?? "open") : null;
    const draft = u.status === "draft";
    let lead = [statusDot(u.status), h("span", null, status)];
    // A project that validates: the chip stands in for "Ready"; a draft keeps its word, and its chip once it has results.
    if (state !== null) lead = draft ? [h("span", null, status), state === "open" ? null : validationChip(state)] : [validationChip(state)];
    const words = [
      u.title,
      draft ? "draft" : null,
      state !== null && !(draft && state === "open") ? VALIDATION_LABELS[state].toLowerCase() : null,
      ...SEVERITY_ORDER.filter((s) => findings?.[s] > 0).map((s) => severityText(s, findings[s])),
    ].filter(Boolean);
    return { state: lead, findings, name: state !== null || findings ? words.join(", ") : null };
  }

  /** Writes only what differs: marks that change nothing shown draw nothing. */
  function put(node, name, value) {
    if (node[name] !== value) node[name] = value;
  }

  function drawWindow() {
    if (!model) return;
    const { start, end } = visibleWindow(layout.tops, tree.scrollTop, viewportHeight());
    const focused = windowEl.contains(document.activeElement);
    patchChildren(windowEl, model.rows.slice(start, end).map((row, i) => rowEl(row, start + i)), (node) => node.dataset?.key);
    if (focused && !windowEl.contains(document.activeElement)) tree.focus(); // its row is gone
    const active = model.activeKey && model.rows.some((row) => row.key === model.activeKey) ? rowDomId(model.activeKey) : null;
    if (!active) tree.removeAttribute("aria-activedescendant");
    else if (tree.getAttribute("aria-activedescendant") !== active) tree.setAttribute("aria-activedescendant", active);
    put(windowEl.dataset, "rendered", String(end - start));
    handlers.onDrawn?.(); // CHR-1343
  }

  function drawFilters() {
    const f = model.filters;
    const label = (name, value) => (value ? `${name}: ${value}` : name);
    put(filters, "hidden", Boolean(model.empty));
    put(result, "hidden", Boolean(model.empty));
    const chips = Object.entries({
      persona: filterChip({ label: label("Persona", model.labels.persona), active: Boolean(f.persona), onClick: (e) => handlers.onFilterMenu("persona", e.currentTarget), onClear: () => handlers.onClearFilter("persona") }),
      constellation: filterChip({ label: label("Constellation", model.labels.constellation), active: Boolean(f.constellation), onClick: (e) => handlers.onFilterMenu("constellation", e.currentTarget), onClear: () => handlers.onClearFilter("constellation") }),
      status: filterChip({ label: label("Status", f.status && (STATUS_LABELS[f.status] ?? f.status)), active: Boolean(f.status), onClick: (e) => handlers.onFilterMenu("status", e.currentTarget), onClear: () => handlers.onClearFilter("status") }),
      validation: validationFilter(f),
      tag: filterChip({ label: label("Tag", f.tag), active: Boolean(f.tag), onClick: (e) => handlers.onFilterMenu("tag", e.currentTarget), onClear: () => handlers.onClearFilter("tag") }),
      screen: filterChip({ label: label("Screen", f.screen), active: Boolean(f.screen), onClick: (e) => handlers.onFilterMenu("screen", e.currentTarget), onClear: () => handlers.onClearFilter("screen") }),
      variants: filterChip({ label: "Has variants", toggle: true, active: f.hasVariants, onClick: handlers.onToggleHasVariants }),
      findings: findingsFilter(f),
    })
      .filter(([, chip]) => chip)
      .map(([name, chip]) => ((chip.dataset.chip = name), chip));
    patchChildren(filters, chips, (node) => node.dataset?.chip);
    const filtered = hasActiveFilters(f);
    const sortLabel = SORTS.find((s) => s.id === model.sort)?.label ?? model.sort;
    const total = model.counts?.use_cases ?? model.total;
    patchChildren(result, [
      h("span", { class: "uc-result-text", role: "status" }, filtered ? `${formatCount(model.total)} of ${plural(total, "use case")}` : plural(model.total, "use case")),
      h("button", { type: "button", class: "uc-sort", "aria-haspopup": "menu", "aria-expanded": "false", onClick: (e) => handlers.onSortMenu(e.currentTarget) }, icon("sort"), sortLabel, icon("expand_more")),
    ]);
  }

  /** Only a project with a result has the validation filter. */
  function validationFilter(f) {
    if (f.validation.length === 0 && !projectValidates(model.marks?.validation)) return null;
    const value = f.validation.length > 1 ? String(f.validation.length) : VALIDATION_LABELS[f.validation[0]];
    const chip = filterChip({ label: value ? `Validation: ${value}` : "Validation", active: f.validation.length > 0, onClick: (e) => handlers.onFilterMenu("validation", e.currentTarget), onClear: () => handlers.onClearFilter("validation") });
    chip.querySelector(".uc-filter-chip-main").dataset.filter = "validation";
    return chip;
  }

  /** There is nothing to filter for while no case has an open finding. */
  function findingsFilter(f) {
    if (!f.hasFindings && !model.marks?.findings?.size) return null;
    const chip = filterChip({ label: "Has findings", toggle: true, active: f.hasFindings, onClick: handlers.onToggleHasFindings });
    chip.dataset.filter = "has-findings";
    return chip;
  }

  return {
    /** Re-renders from a fresh model (filters, result line, rows). Keeps the scroll position and the search text. */
    update(next) {
      // The active row left the list while the keys were in it: the one that takes its place is next.
      const at = model && document.activeElement === tree ? model.rows.findIndex((row) => row.key === model.activeKey) : -1;
      if (at >= 0 && next.rows.length > 0 && !next.rows.some((row) => row.key === next.activeKey)) {
        next.activeKey = next.rows[Math.min(at, next.rows.length - 1)].key;
        handlers.onActive(next.activeKey);
      }
      model = next;
      layout = rowTops(model.rows);
      put(spacer.style, "height", `${layout.total}px`);
      if (document.activeElement !== search && search.value !== model.filters.query) search.value = model.filters.query;
      drawFilters();
      put(status, "hidden", !(model.error || (model.rows.length === 0 && !model.loading)) && !model.empty);
      put(status, "textContent", model.error ? model.error : model.empty ? model.emptyText : model.rows.length === 0 && !model.loading ? (hasActiveFilters(model.filters) ? "No use case matches these filters." : "No use cases yet.") : "");
      drawWindow();
      maybeNeedMore();
    },
    scrollToKey,
    focusSearch() {
      search.focus();
      search.select();
    },
    /** Rows currently in the DOM — what the scale proof reads. */
    renderedRows: () => windowEl.childElementCount,
    totalRows: () => model?.rows.length ?? 0,
  };
}
