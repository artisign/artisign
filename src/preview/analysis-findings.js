// CHR-1226 — the findings view (design `analysis-findings*`, tag note `chr-1223`): the filter card, the header and the list. Engine messages
// are shown word for word; server strings go in as text (`h`). The only write is acknowledging and reopening.

import { h, icon, fill } from "./usecases-dom.js";
import { openMenu, closeMenu } from "./usecases-menu.js";
import { relativeTime } from "./comment-canvas.js";
import { copyWithFeedback } from "./clipboard.js";
import { createRowList } from "./analysis-list.js";
import { openAcknowledgeDialog, severityTag } from "./analysis-dialog.js";
import { EMPTY_FILTERS, SEVERITIES, checkEntries, checkLabel, filterFindings, placeLabel, placeTarget, placesOf, sections, summary } from "./analysis-findings-data.js";

const SEARCH_MS = 150;
const UNDO_MS = 8000;
/** A section grouped by check shows this many rows before "Show all". */
const PREVIEW_ROWS = 2;

const CHECK_ICONS = {
  "mapping.missing_screen": "link_off",
  "flow.missing_edge": "conversion_path_off",
  "flow.dead_end": "block",
  "flow.unreachable": "web_asset_off",
  "screen.unused": "web_asset_off",
  "state.producer": "toggle_off",
  "coverage.dimension": "grid_on",
  "coverage.persona": "person_off",
  "cost.frequent_long_path": "timer",
  "cost.unknown_frequency": "timer",
  "journey.stage_without_use_case": "trip_origin",
  "journey.state_missing_on_path": "input",
};
const checkIcon = (id) => CHECK_ICONS[id] ?? (id.startsWith("journey.") ? "route" : id.startsWith("lifecycle.") ? "database" : "rule");
const PLACE_ICONS = { use_case: "list_alt", screen: "web_asset", node: "web_asset", stage: "route", journey: "route", data_object: "database", persona: "person", dimension: "grid_on", state: "toggle_off" };
const SEVERITY_MEANING = { inconsistency: "two parts of the plan contradict each other", gap: "something the plan needs is absent", hint: "worth a look, often intended" };
const SKIPPED_LINES = {
  no_screens: "Screens and click flows are not checked. This project has no screens yet.",
  no_flows: "Click flows are not checked. No screen has a flow yet.",
  no_journeys: "Journeys are not checked. There are none yet.",
};
const LEVEL_NAMES = { plan: "use cases", journeys: "journeys", screens: "screens", flows: "click flows" };

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const joinNames = (names) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

function emptyBlock(kind, title, text, ...rest) {
  return h("section", { class: "an-empty", dataset: { analysisEmpty: kind } }, h("h1", { class: "an-empty-title" }, title), h("p", { class: "an-empty-text" }, text), rest);
}

/**
 * What every Analysis view shows while the project has no use case. A block that is already shown stays the same node, so the
 * focus, a selection and "Copied" survive a live update; only a changed prompt is written into it.
 * @param {Element | null} shown
 * @param {{ projectName: string, project: string | null, hasScreens: boolean, onGo: (target: Record<string, any>) => void }} options
 */
export function noUseCases(shown, { projectName, project, hasScreens, onGo }) {
  const name = projectName || (project ?? "").split("/").filter(Boolean).at(-1) || "this project";
  const prompt = hasScreens ? `Write use cases for the screens in ${name}` : `Write use cases for ${name}`;
  if (shown) {
    const code = shown.querySelector("code");
    if (code.textContent !== prompt) code.textContent = prompt;
    return shown;
  }
  const label = h("span", { class: "icon", "aria-hidden": "true" }, "content_copy");
  const code = h("code", null, prompt);
  const copy = h("button", { type: "button", class: "chrome-icon-btn chrome-icon-btn--sm", "aria-label": "Copy the prompt", onClick: () => void copyWithFeedback(code.textContent, label, code) }, label);
  return emptyBlock(
    "no-use-cases",
    "Nothing to analyse yet",
    "The analysis compares use cases with each other and with your screens: what is missing, what contradicts, what nobody gets to. It needs at least one use case.",
    h("p", null, "Your AI tool can write them. Paste this into it:"),
    h("div", { class: "an-code" }, code, copy),
    h("div", { class: "an-empty-foot" }, h("span", null, "Or write the first one yourself."), h("button", { type: "button", class: "dialog-btn", onClick: () => onGo({ view: "usecases" }) }, "Open Use Cases")),
  );
}

/**
 * @param {{ project: () => string | null, api: Record<string, Function>, onGo: Function, canGo: Function, now: () => number, hasScreens: () => boolean, onFilters: (filters: Record<string, any>) => void, refresh: () => Promise<void> }} options
 */
export function createFindingsView({ project, api, onGo, canGo, now, hasScreens, onFilters, refresh, projectName = () => "" }) {
  let filters = { ...EMPTY_FILTERS };
  let state = { data: null, error: null, slow: false };
  const expanded = new Map(); // section key → shown in full, for the session
  const allPlaces = new Set(); // rows whose "n more" was opened
  const heights = new Map();
  const drafts = new Map(); // `project id` → typed reason, until the page is reloaded
  let showNeeded = false;
  let lists = [];
  let order = []; // the ids of the rows that can be reached, top to bottom
  let roving = null;
  let wanted = null; // the row of the `finding` filter, until it has taken the focus
  let searchTimer = null;
  let undoTimer = null;
  let dialog = null;
  const pending = new Set(); // ids with a reopen or remove under way

  // --- Skeleton: the search field and the card stay across renders, so focus and typing survive a live update ----------------

  const search = h("input", { type: "search", class: "chrome-field uc-search-input", placeholder: "Find a finding, use case, screen", "aria-label": "Find findings", autocomplete: "off", dataset: { filter: "q" } });
  const cardCount = h("span", { class: "an-card-count" });
  const grip = h("button", { type: "button", class: "float-grip", "aria-label": "Findings card handle. Use arrow keys to move.", title: "Drag to move" }, icon("drag_indicator"));
  const live = h("span", { class: "visually-hidden", role: "status" });
  const fold = h("button", { type: "button", class: "chrome-icon-btn chrome-icon-btn--sm an-card-fold", "aria-expanded": "false", "aria-label": "Show filters", onClick: () => {
    const open = card.dataset.open !== "true";
    card.dataset.open = String(open);
    fold.setAttribute("aria-expanded", String(open));
  } }, icon("tune"));
  const chips = h("div", { class: "uc-filters an-filters" });
  const result = h("div", { class: "an-result" });
  const resultText = h("span", { role: "status" });
  const checks = h("div", { class: "an-checks", role: "group", "aria-label": "Checks" });
  const card = h(
    "aside",
    { class: "float-card an-card", "aria-label": "Filter findings", dataset: { open: "false" } },
    h("div", { class: "float-card-head" }, grip, h("h2", { class: "float-card-title" }, "Findings"), cardCount, h("span", { class: "an-spacer" }), fold, live),
    h("div", { class: "float-card-body" }, h("div", { class: "uc-search" }, icon("search"), search), chips, result, checks),
  );
  const notice = h("div", { class: "an-notice", role: "alert", hidden: true });
  const content = h("div", { class: "an-content" });
  const column = h("div", { class: "an-column", role: "region", "aria-label": "Open findings", tabindex: "0" }, notice, content);
  const statusEl = h("div", { class: "an-status", role: "status", dataset: { analysisStatus: "" } });
  const el = h("div", { class: "an-findings" }, card, column, statusEl);

  // --- Filters ------------------------------------------------------------------------------------------------------------

  function change(next) {
    clearTimeout(searchTimer);
    filters = { ...filters, q: search.value, ...next }; // a search typed and not applied yet goes along
    delete filters.finding; // one finding stands alone: any change made here drops it
    if (!filters.useCase) delete filters.useCase;
    wanted = null;
    onFilters(copyFilters());
    draw();
  }
  const copyFilters = () => ({ ...filters, severity: [...filters.severity], check: [...filters.check] });
  const filtering = () => filters.q !== "" || filters.severity.length > 0 || filters.check.length > 0 || filters.group !== null || filters.persona !== null || filters.onJourney || Boolean(filters.useCase || filters.finding);

  function clearFilters() {
    search.value = "";
    expanded.clear();
    change({ ...EMPTY_FILTERS, useCase: undefined, acknowledged: filters.acknowledged });
  }

  search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => change({ q: search.value }), SEARCH_MS);
  });

  function clearButton() {
    return h("button", { type: "button", class: "uc-link-btn", dataset: { action: "clear-filters" }, onClick: clearFilters }, "Clear filters");
  }

  /** A chip that opens a menu; with a value it names it and offers to drop it. */
  function menuChip(name, label, value, items, onPick, onClear) {
    const main = h(
      "button",
      { type: "button", class: "uc-filter-chip-main", "aria-haspopup": "menu", "aria-expanded": "false", dataset: { filter: name }, onClick: () => openMenu({ anchor: main, label, items: items(), onPick, emptyText: "Nothing to pick." }) },
      h("span", { class: "an-chip-label" }, value ?? label),
      value === null ? icon("expand_more") : null,
    );
    if (value !== null) main.setAttribute("title", value); // a long value is cut off on screen
    const clear = value === null ? null : h("button", { type: "button", class: "uc-filter-clear", "aria-label": `Clear ${label.toLowerCase()} filter`, onClick: onClear }, icon("close"));
    return h("span", { class: "uc-filter-chip", dataset: { state: value === null ? "idle" : "active" } }, main, clear);
  }

  function toggleChip(name, label, on, onClick) {
    return h("button", { type: "button", class: "uc-filter-chip", "aria-pressed": String(on), dataset: { kind: "toggle", state: on ? "on" : "idle", filter: name }, onClick }, icon(on ? "check_box" : "check_box_outline_blank"), label);
  }

  /** A filter set from outside: it is only named and dropped here. */
  function fixedChip(name, label, onClear) {
    const main = h("span", { class: "uc-filter-chip-main", dataset: { filter: name } }, h("span", { class: "an-chip-label" }, label));
    main.setAttribute("title", label);
    return h(
      "span",
      { class: "uc-filter-chip", dataset: { state: "active" } },
      main,
      h("button", { type: "button", class: "uc-filter-clear", "aria-label": `Clear ${name.replace("-", " ")} filter`, onClick: onClear }, icon("close")),
    );
  }

  function drawChips(data, counts) {
    const groups = [...new Set(Object.values(data?.groups ?? {}))].sort();
    const personas = Object.entries(data?.titles ?? {})
      .filter(([ref]) => ref.startsWith("persona:"))
      .map(([ref, name]) => ({ value: ref.slice("persona:".length), label: name }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const severity = filters.severity;
    const severityValue = severity.length === 0 ? null : severity.length === 1 ? (SEVERITIES.find((s) => s.id === severity[0])?.label ?? severity[0]) : `Severity, ${severity.length}`;
    const kept = counts ? counts.acknowledged + counts.stale : 0;
    fill(
      chips,
      menuChip("severity", "Severity", severityValue, () => SEVERITIES.map((s) => ({ value: s.id, label: s.label, checked: severity.includes(s.id) })), (value) => change({ severity: severity.includes(value) ? severity.filter((s) => s !== value) : [...severity, value] }), () => change({ severity: [] })),
      menuChip("group", "Group", filters.group, () => groups.map((group) => ({ value: group, label: group, checked: filters.group === group })), (group) => change({ group }), () => change({ group: null })),
      menuChip("persona", "Persona", filters.persona === null ? null : (data?.titles?.[`persona:${filters.persona}`] ?? filters.persona), () => personas.map((p) => ({ ...p, checked: filters.persona === p.value })), (persona) => change({ persona }), () => change({ persona: null })),
      toggleChip("onJourney", "On a journey", filters.onJourney, () => change({ onJourney: !filters.onJourney })),
      toggleChip("acknowledged", `Acknowledged, ${kept}`, filters.acknowledged, () => change({ acknowledged: !filters.acknowledged })),
      filters.useCase ? fixedChip("use-case", `Use case: ${data?.titles?.[`use_case:${filters.useCase}`] ?? filters.useCase}`, () => change({ useCase: undefined })) : null,
      filters.finding ? fixedChip("finding", "One finding", () => change({})) : null,
    );
  }

  function drawChecks(data) {
    const entries = data ? checkEntries(data, filters) : [];
    const listed = new Set(entries.flatMap((entry) => entry.ids));
    // A selected check without a finding under the other filters stays, so it can be switched off.
    for (const id of filters.check) if (!listed.has(id)) entries.push({ label: checkLabel(id), ids: [id], count: 0 });
    fill(
      checks,
      entries.map((entry) => {
        const on = entry.ids.some((id) => filters.check.includes(id));
        const button = h(
          "button",
          { type: "button", class: "uc-persona-row an-check", "aria-pressed": String(on), dataset: { filter: "check" }, onClick: () => {
            const rest = filters.check.filter((id) => !entry.ids.includes(id));
            for (const id of entry.ids) expanded.delete(id);
            change({ check: on ? rest : [...rest, ...entry.ids] });
          } },
          icon(checkIcon(entry.ids[0])),
          h("span", { class: "uc-persona-row-name" }, entry.label),
          h("span", { class: "uc-persona-row-role" }, String(entry.count)),
        );
        button.setAttribute("title", entry.ids.join(", ")); // the design: the id is the row's title
        return button;
      }),
    );
    return entries.filter((entry) => entry.count > 0).length;
  }

  // --- Places and rows -----------------------------------------------------------------------------------------------------

  function placeChip(titles, { ref, kind, missing }) {
    const target = missing ? null : placeTarget(ref);
    const label = placeLabel(titles, ref);
    const contents = [icon(missing ? "link_off" : (PLACE_ICONS[kind] ?? "link")), h("span", { class: "an-ref-label" }, label)];
    if (target === null || !canGo(target)) return h("span", { class: missing ? "an-ref is-missing" : "an-ref", "aria-label": missing ? `${label}, does not exist` : null }, contents);
    return h("button", { type: "button", class: "an-ref", dataset: { place: ref }, onClick: () => onGo(target) }, contents);
  }

  function places(finding) {
    const all = allPlaces.has(finding.id);
    const { places: shownPlaces, more } = placesOf(finding, all ? Infinity : 4);
    return [
      shownPlaces.map((place) => placeChip(state.data.titles, place)),
      more > 0 ? h("button", { type: "button", class: "an-more", onClick: () => {
        allPlaces.add(finding.id);
        draw();
      } }, `${more} more`) : null,
    ];
  }

  const who = (entry) => {
    const ago = relativeTime(entry.at, now());
    const full = new Date(entry.at);
    return h("span", { class: "an-who", title: Number.isNaN(full.getTime()) ? null : full.toLocaleString("en-US") }, `${entry.by === "human" ? "Human" : entry.by}, ${/^\d+[mhd]$/.test(ago) ? `${ago} ago` : ago}`);
  };

  function rowShell(id, type, lead, main, action) {
    return h("li", { class: "an-row", tabindex: "-1", dataset: { finding: id, type } }, h("span", { class: "an-row-lead" }, lead), h("div", { class: "an-row-main" }, main), h("div", { class: "an-row-action" }, action));
  }

  function openRow(finding) {
    return rowShell(
      finding.id,
      "open",
      severityTag(finding.severity),
      [h("p", { class: "an-message" }, finding.message), h("div", { class: "an-refs" }, places(finding))],
      h("button", { type: "button", class: "dialog-btn dialog-btn--ghost an-act", dataset: { action: "acknowledge" }, onClick: () => acknowledge(finding.id) }, "Acknowledge"),
    );
  }

  function acknowledgedRow(finding) {
    const entry = finding.acknowledged;
    return rowShell(
      finding.id,
      "acknowledged",
      h("span", { class: "an-state" }, icon("done_all"), "Acknowledged"),
      [h("p", { class: "an-message" }, finding.message), h("p", { class: "an-quote" }, entry.reason), h("div", { class: "an-refs" }, places(finding), who(entry))],
      h("button", { type: "button", class: "dialog-btn dialog-btn--ghost an-act", dataset: { action: "reopen" }, onClick: () => void takeBack(finding.id, entry.reason) }, "Reopen"),
    );
  }

  function staleRow(entry) {
    return rowShell(
      entry.id,
      "stale",
      h("span", { class: "an-state is-stale" }, icon("history"), "Outdated"),
      [h("p", { class: "an-message an-id" }, entry.id), h("p", { class: "an-quote" }, entry.reason), h("div", { class: "an-refs" }, who(entry))],
      h("button", { type: "button", class: "dialog-btn dialog-btn--ghost an-act", dataset: { action: "remove" }, onClick: () => void takeBack(entry.id, entry.reason) }, "Remove"),
    );
  }

  function sectionEl({ key, title, meta, items, render, collapsible }) {
    const open = !collapsible || items.length <= PREVIEW_ROWS || (expanded.get(key) ?? filters.check.includes(key));
    const visible = open ? items : items.slice(0, PREVIEW_ROWS);
    const list = createRowList({ items: visible, render, keyOf: (item) => item.id, scroller: () => column, heights, keep: () => [roving], onDraw: () => setRoving(roving) });
    lists.push(list);
    order.push(...visible.map((item) => item.id));
    const toggle =
      collapsible && items.length > PREVIEW_ROWS
        ? h("button", { type: "button", class: "dialog-btn dialog-btn--ghost", "aria-expanded": String(open), dataset: { action: "show-all" }, onClick: () => {
          expanded.set(key, !open);
          draw();
        } }, open ? "Show fewer" : `Show all ${items.length}`)
        : null;
    return h(
      "section",
      { class: "an-section", dataset: { section: key } },
      h("div", { class: "an-section-head" }, h("h2", { class: "an-section-title" }, title), h("span", { class: "an-section-meta" }, meta), h("span", { class: "an-spacer" }), toggle),
      h("div", { class: "an-section-card" }, list.el),
    );
  }

  function openSections(found) {
    return sections(found).map((section) => {
      const grouped = section.severity !== undefined;
      const count = section.findings.length;
      const severity = grouped ? section.severity : section.key;
      const word = SEVERITIES.find((s) => s.id === severity);
      const meta = grouped
        ? `${plural(count, word?.label.toLowerCase() ?? severity, word?.plural.toLowerCase())}${section.onJourney > 0 ? `, ${section.onJourney} of them on a journey` : ""}`
        : `${count}, ${SEVERITY_MEANING[severity]}`;
      return sectionEl({ key: section.key, title: section.label, meta, items: section.findings, render: openRow, collapsible: grouped });
    });
  }

  /** The acknowledged and outdated ones, first: they are what the toggle asked for. */
  function keptSections(data) {
    const matching = new Set(filterFindings({ ...data, findings: data.findings.filter((f) => f.acknowledged).map(({ acknowledged: _, ...f }) => f) }, filters).map((f) => f.id));
    const acknowledged = data.findings.filter((f) => f.acknowledged && matching.has(f.id));
    const needle = filters.q.trim().toLowerCase();
    const onlySearch = filters.severity.length === 0 && filters.check.length === 0 && filters.group === null && filters.persona === null && !filters.onJourney && !filters.useCase && !filters.finding;
    const stale = onlySearch ? data.stale_acknowledgements.filter((a) => a.id.toLowerCase().includes(needle)) : [];
    return [
      stale.length > 0 ? sectionEl({ key: "outdated", title: "Outdated acknowledgements", meta: `${stale.length}, the finding no longer occurs`, items: stale, render: staleRow }) : null,
      acknowledged.length > 0 ? sectionEl({ key: "acknowledged", title: "Acknowledged", meta: `${acknowledged.length}, decided to leave as it is`, items: acknowledged, render: acknowledgedRow }) : null,
    ];
  }

  // --- Header and empty states -------------------------------------------------------------------------------------------

  function skippedLines(data) {
    const reasons = [...new Set(data.skipped.map((s) => s.reason))].filter((reason) => SKIPPED_LINES[reason] && !(reason === "no_flows" && data.skipped.some((s) => s.reason === "no_screens")));
    return reasons.map((reason) => h("p", { class: "an-line", dataset: reason === "no_screens" ? { analysisEmpty: "no-screens" } : {} }, icon(reason === "no_journeys" ? "route" : "web_asset_off"), SKIPPED_LINES[reason]));
  }

  function warningLine(data) {
    const files = data.warnings.filter((w) => w.kind === "invalid_file").map((w) => w.target);
    return files.length === 0 ? null : h("p", { class: "an-line is-warning" }, icon("warning"), `${plural(files.length, "file")} not loaded: ${files.join(", ")}`);
  }

  function uncheckedBlock(data) {
    const count = data.not_checkable.length;
    if (count === 0) return null;
    const button = h("button", { type: "button", class: "an-more", "aria-expanded": String(showNeeded), dataset: { action: "show-needed" }, onClick: () => {
      showNeeded = !showNeeded;
      draw();
    } }, showNeeded ? "Hide what is needed" : "Show what is needed");
    const line = h("p", { class: "an-line" }, icon("help"), `${plural(count, "place")} could not be checked, because data is missing.`, button);
    if (!showNeeded) return line;
    const groups = new Map();
    for (const { check, ref, data_needed } of data.not_checkable) {
      const key = JSON.stringify([check, data_needed]);
      const group = groups.get(key) ?? { check, needed: data_needed, refs: [] };
      group.refs.push(ref);
      groups.set(key, group);
    }
    return [
      line,
      h(
        "ul",
        { class: "an-needed" },
        [...groups.values()].map((group) =>
          h("li", null, h("strong", null, checkLabel(group.check)), h("span", null, group.needed), h("div", { class: "an-refs" }, group.refs.map((ref) => placeChip(data.titles, { ref, kind: ref.split(":")[0], missing: false })))),
        ),
      ),
    ];
  }

  function headerText(data, counts, found) {
    const basis = data.skipped.some((s) => s.reason === "no_screens") ? "Computed from the use cases and journeys." : "Computed from the project files.";
    if (!data) return "";
    const split = SEVERITIES.map((s) => {
      const n = found.filter((f) => f.severity === s.id).length;
      return n > 0 ? plural(n, s.label.toLowerCase(), s.plural.toLowerCase()) : null;
    }).filter(Boolean).join(", ");
    const persona = filters.persona !== null && filters.onJourney ? `, on ${data.titles[`persona:${filters.persona}`] ?? filters.persona}'s journey` : "";
    const head = filtering() ? `${counts.shown} of ${counts.open} open findings${persona}` : `${counts.open} open`;
    const kept = filters.acknowledged ? ` ${counts.acknowledged} acknowledged, ${plural(counts.stale, "acknowledgement")} ${counts.stale === 1 ? "is" : "are"} outdated.` : "";
    return `${head}${split ? `: ${split}` : ""}.${found.length > 50 ? " Grouped by check, worst first." : ""}${kept} ${basis}`;
  }

  function header(text, data) {
    return h("header", { class: "an-header" }, h("h1", { class: "an-title" }, "Findings"), text ? h("p", { class: "an-summary" }, text) : null, data ? [warningLine(data), skippedLines(data), uncheckedBlock(data)] : null);
  }

  function allClear(data, counts) {
    const skipped = new Set(data.skipped.map((s) => s.level));
    const ran = Object.keys(LEVEL_NAMES).filter((level) => !skipped.has(level)).map((level) => LEVEL_NAMES[level]);
    const kept = counts.acknowledged + counts.stale;
    return emptyBlock(
      "none",
      "No open findings",
      `${capital(joinNames(ran))} were checked and fit together. The checks run again after every change.`,
      warningLine(data),
      skippedLines(data),
      uncheckedBlock(data),
      kept > 0 ? h("div", { class: "an-empty-foot" }, h("span", null, `${plural(kept, "finding is", "findings are")} acknowledged.`), h("button", { type: "button", class: "dialog-btn", onClick: () => change({ acknowledged: true }) }, "Show acknowledged")) : null,
    );
  }

  // --- Draw --------------------------------------------------------------------------------------------------------------

  /** Where the keyboard is, as something that survives a redraw. */
  function focusMark() {
    const at = document.activeElement;
    if (!(at instanceof HTMLElement) || !el.contains(at) || at === search || at === column) return null;
    const row = at.closest("[data-finding]");
    const parts = [row ? `[data-finding="${CSS.escape(row.dataset.finding)}"]` : ""];
    if (at !== row) {
      if (at.dataset.action) parts.push(`[data-action="${at.dataset.action}"]`);
      else if (at.dataset.place) parts.push(`[data-place="${CSS.escape(at.dataset.place)}"]`);
      else if (at.dataset.filter) parts.push(`[data-filter="${at.dataset.filter}"]${at.title ? `[title="${CSS.escape(at.title)}"]` : ""}`);
      else return null;
    }
    const section = at.closest("[data-section]");
    const scope = !row && section ? `[data-section="${CSS.escape(section.dataset.section)}"] ` : "";
    return scope + parts.join(" ");
  }

  function setRoving(id) {
    const rows = [...content.querySelectorAll("[data-finding]")];
    const current = rows.find((row) => row.dataset.finding === id) ?? rows[0];
    roving = current?.dataset.finding ?? null;
    for (const row of rows) {
      row.tabIndex = row === current ? 0 : -1;
      for (const button of row.querySelectorAll("button")) button.tabIndex = row === current ? 0 : -1;
    }
  }

  function draw() {
    const { data, error, slow } = state;
    const mark = focusMark();
    const scroll = column.scrollTop;
    lists = [];
    order = [];
    const noCases = data?.skipped.some((s) => s.reason === "no_use_cases") ?? false;
    const counts = data && !noCases ? summary(data, filters) : null;
    const clear = counts !== null && counts.open === 0 && !filters.acknowledged && !filters.finding;
    const withCard = !(noCases || clear || (!data && error !== null));
    if (!withCard) card.remove();
    else if (!card.isConnected) el.prepend(card);
    el.dataset.card = withCard ? "shown" : "none";

    notice.hidden = !(data && error);
    fill(notice, data && error ? [icon("error"), h("span", null, error), retryButton("Retry")] : null);

    cardCount.textContent = counts ? String(counts.open) : "";
    drawChips(data, counts);
    const checkCount = drawChecks(data);
    resultText.textContent = counts ? (filtering() ? `${counts.shown} of ${counts.open} open findings` : `${plural(counts.open, "open finding")} in ${plural(checkCount, "check")}`) : "";
    fill(result, resultText, filtering() ? clearButton() : null);

    if (!data) {
      if (error !== null) fill(content, emptyBlock("error", "The analysis could not be loaded", error, h("div", { class: "an-empty-foot" }, retryButton("Try again"))));
      else fill(content, header("", null), slow ? [h("p", { class: "an-loading", role: "status" }, "Analysing the plan"), [1, 2, 3].map(() => h("div", { class: "an-placeholder", "aria-hidden": "true" }))] : null);
    } else if (noCases) {
      const shown = content.querySelector(':scope > [data-analysis-empty="no-use-cases"]');
      const block = noUseCases(shown, { projectName: projectName(), project: project(), hasScreens: hasScreens(), onGo });
      if (block !== shown) fill(content, block);
    }
    else if (clear) fill(content, allClear(data, counts));
    else {
      const found = filterFindings(data, filters);
      // The named finding shows when it is acknowledged, without the toggle.
      const named = Boolean(filters.finding) && data.findings.some((f) => f.id === filters.finding && f.acknowledged);
      fill(
        content,
        header(headerText(data, counts, found), data),
        filters.acknowledged || named ? keptSections(data) : null,
        openSections(found),
        found.length === 0 && !named && filtering() ? h("div", { class: "an-nomatch", dataset: { analysisEmpty: "no-match" } }, h("p", null, "No finding matches these filters"), clearButton()) : null,
      );
    }
    setRoving(roving);
    for (const list of lists) list.update();
    padScroll();
    column.scrollTop = scroll;
    if (mark) el.querySelector(mark)?.focus({ preventScroll: true });
    if (wanted && data) queueMicrotask(focusWanted); // the shell may still be showing the view
    if (dialog && data && !dialog.saving() && !data.findings.some((f) => f.id === dialog.id && !f.acknowledged)) dialog.gone();
  }

  function focusWanted() {
    if (wanted && focusRow(wanted) && document.activeElement?.closest("[data-finding]")) wanted = null;
  }

  function retryButton(label) {
    return h("button", { type: "button", class: "dialog-btn", dataset: { action: "retry" }, onClick: () => void refresh() }, label);
  }

  // --- Keyboard and scrolling ------------------------------------------------------------------------------------------

  /** What lies on the list (a pinned section head above, the status pill below) is no room for a focused row. */
  function padScroll() {
    const head = Math.max(0, ...[...content.querySelectorAll(".an-section-head")].map((el) => el.offsetHeight));
    const pill = statusEl.childElementCount > 0 ? column.getBoundingClientRect().bottom - statusEl.getBoundingClientRect().top : 0;
    column.style.scrollPaddingTop = head > 0 ? `${head + 4}px` : "";
    column.style.scrollPaddingBottom = pill > 0 ? `${pill + 4}px` : "";
  }

  const focusedRow = () => (content.contains(document.activeElement) ? document.activeElement.closest("[data-finding]") : null);

  // A head may get taller at another width.
  if (typeof ResizeObserver === "function") new ResizeObserver(padScroll).observe(content);
  // The browser leaves a row that Tab reaches where it is, as long as a part of it shows.
  column.addEventListener("keyup", (event) => {
    if (event.key === "Tab") focusedRow()?.scrollIntoView({ block: "nearest" });
  });

  function focusRow(id) {
    if (id === null || id === undefined) return false;
    roving = id;
    for (const list of lists) list.ensure(id);
    const row = content.querySelector(`[data-finding="${CSS.escape(id)}"]`);
    if (!row) return false;
    setRoving(id);
    row.focus();
    row.scrollIntoView({ block: "nearest" });
    return true;
  }

  content.addEventListener("focusin", (event) => {
    const row = event.target instanceof Element ? event.target.closest("[data-finding]") : null;
    if (row) setRoving(row.dataset.finding);
  });
  content.addEventListener("keydown", (event) => {
    const row = event.target instanceof Element ? event.target.closest("[data-finding]") : null;
    if (!row || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      focusRow(order[order.indexOf(row.dataset.finding) + (event.key === "ArrowDown" ? 1 : -1)]);
    } else if (event.key.toLowerCase() === "a" && row.dataset.type === "open") {
      event.preventDefault();
      event.stopPropagation();
      acknowledge(row.dataset.finding);
    }
  });
  let frame = false;
  column.addEventListener("scroll", () => {
    if (frame || !lists.some((list) => list.virtual)) return;
    frame = true;
    requestAnimationFrame(() => {
      frame = false;
      for (const list of lists) list.update();
    });
  });

  // --- Writes ------------------------------------------------------------------------------------------------------------

  function announce(text, undo) {
    clearTimeout(undoTimer);
    fill(statusEl, text ? h("span", null, text) : null, undo ? h("button", { type: "button", class: "dialog-btn", dataset: { action: "undo" }, onClick: undo }, "Undo") : null);
    padScroll();
    if (!text) return;
    focusedRow()?.scrollIntoView({ block: "nearest" });
    undoTimer = setTimeout(() => announce(""), UNDO_MS);
  }

  function acknowledge(id) {
    if (dialog) return;
    const finding = state.data?.findings.find((f) => f.id === id && !f.acknowledged);
    if (!finding) return;
    const root = project();
    const draftKey = JSON.stringify([root, id]);
    const at = order.indexOf(id);
    const next = order[at + 1] ?? order[at - 1] ?? null;
    dialog = openAcknowledgeDialog({
      finding,
      draft: drafts.get(draftKey) ?? "",
      onDraft: (text) => drafts.set(draftKey, text),
      submit: (reason) => api.acknowledgeFinding(root, id, reason),
      onClosed: async (saved) => {
        dialog = null;
        if (project() !== root) return;
        if (!saved) {
          focusRow(id);
          return;
        }
        drafts.delete(draftKey);
        await refresh();
        if (!focusRow(next)) column.focus();
        announce("Finding acknowledged.");
      },
    });
  }

  /** Reopen and Remove: the acknowledgement goes at once; Undo writes it back with its old reason. */
  async function takeBack(id, reason) {
    if (pending.has(id)) return;
    pending.add(id);
    const root = project();
    const res = await api.reopenFinding(root, id);
    pending.delete(id);
    if (project() !== root) return;
    if (!res.ok) {
      announce(res.message);
      return;
    }
    await refresh();
    announce("Acknowledgement removed.", async () => {
      announce("");
      const back = await api.acknowledgeFinding(root, id, reason);
      if (project() !== root) return;
      if (!back.ok) announce(back.message);
      else await refresh();
    });
  }

  return {
    part: "findings",
    el,
    card: { cardEl: card, gripEl: grip, liveEl: live, label: "Findings card" },
    count: (data) => (!data || data.skipped.some((s) => s.reason === "no_use_cases") ? null : data.findings.filter((f) => !f.acknowledged).length),
    failed: () => state.error !== null,
    filters: copyFilters,
    /** `/`: focus the search field. Returns whether there is one. */
    focusSearch() {
      if (!card.isConnected) return false;
      // Below 900 px the card is folded and shows the button that unfolds it.
      if (card.dataset.open !== "true" && getComputedStyle(fold).display !== "none") fold.click();
      search.focus();
      search.select();
      return true;
    },
    setFilters(next) {
      clearTimeout(searchTimer);
      filters = { ...EMPTY_FILTERS, ...next, severity: [...(next.severity ?? [])], check: [...(next.check ?? [])] };
      if (search.value !== filters.q) search.value = filters.q;
      wanted = filters.finding ?? null;
      draw();
    },
    /** A new answer, a failure (the last data stays) or the wait for the first one. */
    render(next) {
      state = next;
      draw();
    },
    hide() {
      closeMenu();
      dialog?.close();
    },
    reset() {
      clearTimeout(searchTimer);
      announce("");
      dialog?.close();
      filters = { ...EMPTY_FILTERS };
      search.value = "";
      expanded.clear();
      allPlaces.clear();
      heights.clear();
      showNeeded = false;
      roving = null;
      wanted = null;
      state = { data: null, error: null, slow: false };
      draw();
    },
  };
}
