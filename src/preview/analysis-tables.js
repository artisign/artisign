// CHR-1226 — Coverage, Data objects and Cost (designs `analysis-coverage`, `analysis-data-objects`, `analysis-cost`, tag note
// `chr-1223`). Each view takes `part=<its part>` and `part=findings` and computes no finding of its own.

import { h, icon, fill } from "./usecases-dom.js";
import { costRows, factorText, journeyRows, sortCostRows } from "./analysis-cost-data.js";
import { coverageTable, nobodyNamed, onlyGaps } from "./analysis-coverage-data.js";
import { objectRows, uncheckedSteps } from "./analysis-objects-data.js";
import {
  VIRTUAL_ABOVE, basis, caseTarget, createPopover, createRowWindow, focusByKey, keepFocus, onlyGapsButton, openFinding, pageHeader, placeChip, plural,
  severityIcon, severityTag, spacerRow, warningLine,
} from "./analysis-view-parts.js";

/** @typedef {{ el: HTMLElement, onGo: (target: Record<string, any>) => void, onFilter: (filters: Record<string, any>) => void, labels?: { project?: string } }} ViewOptions */

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** The frame every table view shares: its page, the popover and the redraw that keeps focus. */
function createPage(el, name) {
  const root = h("div", { class: `an-page an-page--${name}` });
  el.append(root);
  const popover = createPopover(root);
  let frame = 0;
  let observer = null;
  const later = (draw) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(draw);
  };
  /** Redraws a long table when it is scrolled, and when the room for it changes. */
  const onScroll = (scroller, draw) => {
    scroller.addEventListener("scroll", () => {
      popover.close(false);
      later(() => {
        const had = scroller.contains(scroller.ownerDocument.activeElement);
        draw();
        // The focused row has left the window: the scroller takes the focus, so the arrow keys go on scrolling.
        if (!had || scroller.contains(scroller.ownerDocument.activeElement)) return;
        scroller.tabIndex = -1;
        scroller.focus({ preventScroll: true });
      });
    });
    if (typeof ResizeObserver === "undefined") return;
    observer = new ResizeObserver(() => later(draw));
    observer.observe(root);
  };
  /**
   * A row reached by keyboard stands whole below the pinned head and beside the pinned columns. Only for focus that a key
   * moved: a redraw that gives the focus back must not pull the table away from where it was scrolled to.
   */
  function reveals(scroller) {
    const reveal = (target) => {
      const row = target.closest("tbody > tr");
      const head = row.closest("table").querySelector("thead th");
      const pinned = getComputedStyle(head).position === "sticky" ? head.offsetHeight : 0;
      const name = row.querySelector(":scope > th");
      const covered = row.querySelector(":scope > .an-covered");
      const beside = (cell) => (cell && getComputedStyle(cell).position === "sticky" ? cell.offsetWidth : 0);
      scroller.style.scrollPaddingTop = `${pinned}px`;
      scroller.style.scrollPaddingLeft = `${beside(name)}px`;
      scroller.style.scrollPaddingRight = `${beside(covered)}px`;
      if (row.offsetHeight <= scroller.clientHeight - pinned) row.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      // A pinned column is in view wherever the table stands.
      if (!covered?.contains(target) || !beside(covered)) target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    };
    const focused = () => {
      const active = root.ownerDocument.activeElement;
      return scroller.contains(active) && active.closest("tbody > tr") ? active : null;
    };
    root.addEventListener("keydown", (event) => {
      if (event.key !== "Tab" && !ARROWS[event.key]) return;
      const before = root.ownerDocument.activeElement;
      requestAnimationFrame(() => {
        const target = focused();
        if (!target || target === before) return;
        reveal(target);
        // A long table draws itself again after that scroll, and rows of other heights move the focused one.
        const key = target.dataset.focus;
        const settle = (frames) =>
          requestAnimationFrame(() => {
            if (frames > 1) return settle(frames - 1);
            const now = focused();
            if (now && now.dataset.focus === key) reveal(now);
          });
        settle(3);
      });
    }, true); // before a view's own arrow handling moves the focus
  }
  function destroy() {
    observer?.disconnect();
    cancelAnimationFrame(frame);
    popover.close(false);
    root.remove();
  }
  return { root, popover, onScroll, later, reveals, destroy };
}

/* ---- Coverage ---------------------------------------------------------------------------------------------------------- */

const COVERAGE_ROW = 36;
const ARROWS = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };

/** @param {ViewOptions} options */
export function createCoverageView({ el, onGo, onFilter }) {
  const page = createPage(el, "coverage");
  const head = h("div", { class: "an-page-top" });
  const scroller = h("div", { class: "an-table-card an-matrix", dataset: { scroll: "" } });
  page.root.append(head, scroller);
  const open = new Set();
  const opened = new Map(); // section key → shown, when the reader said so
  let gapsOnly = false;
  let data = null;
  let findings = null;
  let roving = null; // [row ref or "head", column key]
  let rows = []; // the refs of the rows that can be reached, top to bottom
  let columnKeys = [];
  let keys = []; // every line of the table, by row ref or section key
  let drawn = { start: 0, end: 0 };
  let total = 0;
  const rowWindow = createRowWindow(scroller, COVERAGE_ROW);
  page.reveals(scroller);

  page.onScroll(scroller, () => {
    if (data && total > VIRTUAL_ABOVE) keepFocus(page.root, drawTable);
  });

  const title = (id) => data.titles[`use_case:${id}`] ?? id;

  function findingOf(ref) {
    return openFinding(findings, (f) => f.refs[0] === ref);
  }

  function groupSizes() {
    const sizes = new Map();
    for (const ref of Object.keys(data.titles)) {
      if (!ref.startsWith("use_case:")) continue;
      const group = (data.groups[ref.slice("use_case:".length)] ?? "").split("/")[0];
      sizes.set(group, (sizes.get(group) ?? 0) + 1);
    }
    return sizes;
  }

  function summary(table) {
    if (nobodyNamed(data)) return "Not checkable: no use case names a persona.";
    const personas = table.sections[0].rows.filter((r) => r.coveredBy === 0).length;
    const values = table.sections.slice(1).filter((s) => !s.notCheckable).flatMap((s) => s.rows).filter((r) => r.coveredBy === 0);
    const unnamed = values.filter((r) => Object.values(r.cells).some((c) => c.any > 0)).length;
    const none = values.length - unnamed;
    const parts = [
      personas && `${plural(personas, "persona")} ${personas === 1 ? "has" : "have"} no use case`,
      none && `${plural(none, "value")} ${none === 1 ? "has" : "have"} no use case`,
      unnamed && `${unnamed} ${unnamed === 1 ? "is" : "are"} never named`,
    ].filter(Boolean);
    return `Which use cases run with which persona and which value.${parts.length ? ` ${parts.join(", ")}.` : ""}`;
  }

  function cellsOpen(column, cell, ref, label) {
    return h(
      "button",
      {
        type: "button",
        class: "an-cell an-cell--count",
        tabindex: "-1",
        "aria-label": `${label}, ${column.label}: ${plural(cell.count, "use case")}`,
        dataset: { action: "open-cell", focus: `open|${ref}|${column.key}` },
        onClick: (event) => {
          page.popover.open(
            event.currentTarget,
            `${label}, ${column.label}`,
            cell.use_cases.map((id) => placeChip(`use_case:${id}`, title(id), () => onGo(caseTarget(`use_case:${id}`)), undefined, "popover")),
          );
        },
      },
      String(cell.count),
    );
  }

  function coveredCell(row, unchecked) {
    const any = Object.entries(row.cells).reduce((sum, [key, c]) => sum + (key.startsWith("group:") ? c.any : 0), 0);
    const finding = row.state ? findingOf(row.ref) : null;
    const toFinding = (content) =>
      h(
        "button",
        { type: "button", class: `an-link an-link--${finding.severity}`, tabindex: "-1", dataset: { focus: `finding|${row.ref}` }, onClick: () => onFilter({ finding: finding.id }) },
        content,
      );
    if (row.state === "gap" && finding) return toFinding([severityIcon("gap"), row.coveredBy ? String(row.coveredBy) : "Nobody"]);
    const count = row.coveredBy > 0 ? String(row.coveredBy) : any > 0 ? `${any} any` : unchecked ? "Not checkable" : "Nobody";
    if (row.state !== "hint" || !finding) return count;
    // A generated persona without a case is a hint, not a gap: no "Nobody" beside it.
    return count === "Nobody" && row.generated ? toFinding(severityTag("hint")) : [toFinding(severityTag("hint")), " ", count];
  }

  function rowEl(row, columns, unchecked) {
    return h(
      "tr",
      { class: row.state === "gap" ? "an-matrix-row is-gap" : "an-matrix-row", dataset: { row: row.ref } },
      h("th", { scope: "row" }, row.label),
      columns.map((column) => {
        const cell = row.cells[column.key];
        const content = cell.count
          ? cellsOpen(column, cell, row.ref, row.label)
          : cell.any
            ? h("span", { class: "an-cell an-cell--any" }, `${cell.any} any`)
            : h("span", { class: "an-cell an-cell--none" }, h("span", { class: "visually-hidden" }, "none"));
        return h("td", { class: "an-matrix-cell", tabindex: "-1", dataset: { cell: column.key, focus: `cell|${row.ref}|${column.key}` } }, content);
      }),
      h("td", { class: "an-matrix-cell an-covered", tabindex: "-1", dataset: { covered: "", focus: `cell|${row.ref}|covered` } }, coveredCell(row, unchecked)),
    );
  }

  function headEl(columns) {
    const sizes = groupSizes();
    return h(
      "thead",
      null,
      h(
        "tr",
        null,
        h("th", { scope: "col", class: "an-matrix-corner" }, "Use cases by group"),
        columns.map((column) => {
          if (column.kind === "case") return h("th", { scope: "col", class: "an-matrix-case", dataset: { column: column.key } }, column.label);
          const isOpen = open.has(column.group);
          return h(
            "th",
            { scope: "col", class: isOpen ? "an-matrix-group is-open" : "an-matrix-group", dataset: { column: column.key } },
            h(
              "button",
              {
                type: "button",
                class: "an-group-toggle",
                tabindex: "-1",
                "aria-expanded": String(isOpen),
                dataset: { action: "toggle-group", focus: `cell|head|${column.key}` },
                onClick: () => {
                  if (!open.delete(column.group)) open.add(column.group);
                  roving = ["head", column.key];
                  keepFocus(page.root, draw);
                },
              },
              icon(isOpen ? "expand_more" : "chevron_right"),
              h("span", null, `${column.label}, ${sizes.get(column.group) ?? 0}`),
            ),
          );
        }),
        h("th", { scope: "col", class: "an-covered" }, "Covered by"),
      ),
    );
  }

  function sectionHead(section, span, isOpen, collapsible) {
    const covered = section.covered === section.total ? `${section.total}, all covered` : `${section.covered} of ${section.total} covered`;
    const meta = !section.scope
      ? covered
      : section.notCheckable
        ? `${section.scope}, Not checkable: ${section.notCheckable}`
        : `${section.scope}, ${section.covered === section.total ? "all covered" : `${section.covered} of ${section.total} covered`}`;
    const label = [h("strong", null, section.label), " ", h("span", { class: "an-section-meta" }, meta)];
    return h(
      "tr",
      { class: "an-matrix-section", dataset: { section: section.key } },
      h(
        "th",
        { colspan: String(span), scope: "colgroup" },
        collapsible
          ? h(
              "button",
              {
                type: "button",
                class: "an-section-toggle",
                "aria-expanded": String(isOpen),
                dataset: { action: "toggle-section", focus: `section|${section.key}` },
                onClick: () => {
                  opened.set(section.key, !isOpen);
                  keepFocus(page.root, draw);
                },
              },
              icon(isOpen ? "expand_more" : "chevron_right"),
              label,
            )
          : h("span", { class: "an-section-label" }, label),
      ),
    );
  }

  function drawTable() {
    let table = coverageTable(data, findings, { open: [...open] });
    columnKeys = table.columns.map((c) => c.key);
    const many = table.sections.length - 1 > 8;
    if (gapsOnly) table = onlyGaps(table);
    const lines = [];
    for (const section of table.sections) {
      const collapsible = many && section.key !== "personas";
      const isOpen = !collapsible || (opened.get(section.key) ?? false);
      lines.push({ section, isOpen, collapsible });
      if (isOpen) for (const row of section.rows) lines.push({ row, unchecked: Boolean(section.notCheckable) });
    }
    rows = lines.filter((l) => l.row).map((l) => l.row.ref);
    keys = lines.map((l) => (l.row ? l.row.ref : l.section.key));
    const span = table.columns.length + 2;
    total = lines.length;
    const slice = rowWindow.slice(lines.length);
    drawn = slice;
    fill(
      scroller,
      h(
        "table",
        { class: table.columns.length > 12 ? "an-grid is-wide" : "an-grid", role: "grid", "aria-label": "Coverage" },
        headEl(table.columns),
        h(
          "tbody",
          { dataset: { long: "" } },
          spacerRow(slice.before, span),
          lines.slice(slice.start, slice.end).map((line) => (line.row ? rowEl(line.row, table.columns, line.unchecked) : sectionHead(line.section, span, line.isOpen, line.collapsible))),
          spacerRow(slice.after, span),
        ),
      ),
    );
    applyRoving();
    if (total > VIRTUAL_ABOVE && rowWindow.measure()) page.later(() => keepFocus(page.root, drawTable));
  }

  function gridCell([row, column]) {
    return [...scroller.querySelectorAll("[data-focus]")].find((e) => e.dataset.focus === `cell|${row}|${column}`) ?? null;
  }

  function applyRoving() {
    let target = roving && gridCell(roving);
    if (!target) {
      const first = rows[0] ?? "head";
      roving = [first, columnKeys[0]];
      target = gridCell(roving) ?? scroller.querySelector("td[data-cell]");
    }
    if (target) target.tabIndex = 0;
  }

  function move(from, [down, right]) {
    const columns = from[0] === "head" ? columnKeys.filter((k) => k.startsWith("group:")) : [...columnKeys, "covered"];
    const lines = ["head", ...rows];
    const r = Math.max(0, Math.min(lines.length - 1, lines.indexOf(from[0]) + down));
    const row = lines[r];
    let column = columns[Math.max(0, Math.min(columns.length - 1, columns.indexOf(from[1]) + right))];
    // Only groups have a head cell.
    if (row === "head" && !column.startsWith("group:")) column = columnKeys.filter((k) => k.startsWith("group:")).at(-1);
    return [row, column];
  }

  /** The cell that holds the focus: itself, or the one around a button in it. */
  const cellOf = (target) => target.closest?.('[data-focus^="cell|"]') ?? null;

  scroller.addEventListener("keydown", (event) => {
    const current = cellOf(event.target);
    if (!current) return;
    const from = current.dataset.focus.split("|").slice(1);
    const at = [from[0], from.slice(1).join("|")];
    if (event.key === "Enter" && at[0] !== "head") {
      if (event.target !== current) return;
      const button = event.target.querySelector("button");
      if (!button) return;
      event.preventDefault();
      button.click();
      return;
    }
    if (!ARROWS[event.key]) return;
    event.preventDefault();
    const next = move(at, ARROWS[event.key]);
    let target = gridCell(next);
    if (!target && next[0] !== "head") {
      // Outside the drawn window of a long table: scroll there and draw it.
      scroller.scrollTop = Math.max(0, scroller.scrollTop + (ARROWS[event.key][0] || 1) * (drawn.end - drawn.start) * (rowWindow.height() / 2));
      drawTable();
      target = gridCell(next);
    }
    if (!target) return;
    for (const other of scroller.querySelectorAll('[tabindex="0"]')) other.tabIndex = -1;
    target.tabIndex = 0;
    roving = next;
    target.focus();
    target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  });
  scroller.addEventListener("focusin", (event) => {
    const current = cellOf(event.target);
    if (!current) return;
    for (const other of scroller.querySelectorAll('[tabindex="0"]')) other.tabIndex = -1;
    current.tabIndex = 0;
    const [, row, ...column] = current.dataset.focus.split("|");
    roving = [row, column.join("|")];
  });

  function draw() {
    const table = coverageTable(data, findings);
    fill(
      head,
      pageHeader(
        "Coverage",
        summary(table),
        onlyGapsButton(gapsOnly, () => {
          gapsOnly = !gapsOnly;
          keepFocus(page.root, draw);
        }),
        basis("Computed"),
      ),
      warningLine(findings),
    );
    drawTable();
  }

  /** Opens and scrolls to a persona, a dimension or one of its values, and focuses it. False when there is no such place. */
  function reveal({ persona, dimension, value }) {
    const section = persona ? "personas" : `dimension:${dimension}`;
    const ref = persona ? `persona:${persona}` : value ? `${section}/${value}` : null;
    const found = coverageTable(data, findings).sections.find((s) => s.key === section);
    if (!found || (ref && !found.rows.some((r) => r.ref === ref))) return false;
    if (gapsOnly && ref && !found.rows.some((r) => r.ref === ref && r.state)) gapsOnly = false;
    opened.set(section, true);
    draw();
    const index = keys.indexOf(ref ?? section);
    if (total > VIRTUAL_ABOVE) {
      rowWindow.reveal(index);
      drawTable();
    }
    let target;
    if (ref) {
      roving = [ref, columnKeys[0]];
      target = gridCell(roving);
    } else {
      const line = [...scroller.querySelectorAll("[data-section]")].find((e) => e.dataset.section === section);
      target = line?.querySelector("button, .an-section-label");
      if (target && target.tagName !== "BUTTON") target.tabIndex = -1;
    }
    if (!target) return false;
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "center", inline: "nearest" });
    return true;
  }

  return {
    render(nextData, nextFindings, target) {
      data = nextData;
      findings = nextFindings;
      page.popover.survive(() => keepFocus(page.root, draw));
      return target ? reveal(target) : false;
    },
    destroy: page.destroy,
  };
}

/* ---- Data objects ------------------------------------------------------------------------------------------------------ */

const OBJECT_ROW = 64;
const CELL_CASES = 2;
const LIFECYCLE = [
  ["create", "Created by"],
  ["read", "Read by"],
  ["update", "Changed by"],
  ["delete", "Deleted by"],
];

/** @param {ViewOptions} options */
export function createObjectsView({ el, onGo, onFilter, labels = {} }) {
  const page = createPage(el, "objects");
  const scroller = h("div", { class: "an-page-scroll", dataset: { scroll: "" } });
  page.root.append(scroller);
  let gapsOnly = false;
  let data = null;
  let findings = null;

  const rowWindow = createRowWindow(scroller, OBJECT_ROW);
  page.reveals(scroller);

  page.onScroll(scroller, () => {
    if (data && data.data_objects.length > VIRTUAL_ABOVE) keepFocus(page.root, draw);
  });

  const caseTitle = (id) => data.titles[`use_case:${id}`] ?? id;
  const caseChip = (id, where) => placeChip(`use_case:${id}`, caseTitle(id), () => onGo(caseTarget(`use_case:${id}`)), undefined, where);

  function cell(row, name, label) {
    const ids = row[name];
    const rest = ids.length - CELL_CASES;
    return h(
      "td",
      { class: "an-object-cell", dataset: { cell: name, label } },
      ids.length === 0
        ? h("span", { class: "an-nobody" }, "Nobody")
        : h(
            "span",
            { class: "an-refs" },
            ids.slice(0, CELL_CASES).map((id) => caseChip(id, `${row.id}|${name}`)),
            rest > 0 &&
              h(
                "button",
                {
                  type: "button",
                  class: "an-more",
                  dataset: { action: "show-more", focus: `more|${row.id}|${name}` },
                  onClick: (event) => page.popover.open(event.currentTarget, `${row.title}, ${label.toLowerCase()}`, ids.map((id) => caseChip(id, "popover"))),
                },
                `${rest} more`,
              ),
          ),
    );
  }

  function rowEl(row) {
    const { finding } = row;
    return h(
      "tr",
      { class: finding && finding.severity !== "hint" ? "an-matrix-row is-gap" : "an-matrix-row", dataset: { row: `data_object:${row.id}` } },
      h(
        "th",
        { scope: "row" },
        h(
          "button",
          { type: "button", class: "an-name", dataset: { focus: `name|${row.id}` }, onClick: () => onGo({ view: "usecases", section: "data-objects", object: row.id }) },
          row.title,
        ),
        finding &&
          h(
            "button",
            { type: "button", class: `an-link an-link--${finding.severity}`, dataset: { focus: `finding|${row.id}` }, onClick: () => onFilter({ finding: finding.id }) },
            finding.severity === "hint" ? severityTag("hint") : severityIcon(finding.severity),
            h("span", null, finding.message),
          ),
      ),
      LIFECYCLE.map(([name, label]) => cell(row, name, label)),
    );
  }

  function sectionHead(title, meta) {
    return h("div", { class: "an-section-head" }, h("h2", { class: "an-section-title" }, title), h("span", { class: "an-section-meta" }, meta));
  }

  function unchecked() {
    const found = uncheckedSteps(data);
    const refs = found.flatMap(({ object, steps }) => steps.map((ref) => ({ object, ref })));
    if (!refs.length) return null;
    return h(
      "section",
      { class: "an-section", dataset: { section: "unchecked" } },
      sectionHead(
        "Could not be checked",
        `${plural(refs.length, "step names", "steps name")} a data object, but not what happens to it. ${refs.length === 1 ? "It needs" : "They need"} data before and after.`,
      ),
      h(
        "div",
        { class: "an-refs" },
        refs.map(({ object, ref }) => {
          const target = caseTarget(ref);
          const label = `${caseTitle(target.useCase)}, ${target.step}: ${data.titles[`data_object:${object}`] ?? object}`;
          return placeChip(ref, label, () => onGo(target), undefined, `unchecked|${object}`);
        }),
      ),
    );
  }

  function draw() {
    const all = objectRows(data, findings);
    if (!all.length) {
      fill(
        scroller,
        pageHeader("Data objects", "Who creates, reads, changes and deletes what the use cases work with.", basis("Computed")),
        h(
          "div",
          { class: "an-empty", dataset: { analysisEmpty: "no-data-objects" } },
          h("h2", { class: "an-empty-title" }, "No data objects yet"),
          h("p", { class: "an-prompt" }, `Add data objects to the use cases in ${labels.project ?? "this project"}`),
        ),
      );
      return;
    }
    const gaps = all.filter((r) => r.finding && r.finding.severity !== "hint").length;
    const rows = gapsOnly ? all.filter((r) => r.finding) : all;
    const cases = new Set(Object.keys(data.titles).filter((ref) => ref.startsWith("use_case:")));
    for (const object of data.data_objects) for (const [name] of LIFECYCLE) for (const id of object[name]) cases.add(`use_case:${id}`);
    const slice = rowWindow.slice(rows.length);
    fill(
      scroller,
      pageHeader(
        "Data objects",
        `Who creates, reads, changes and deletes what the use cases work with. ${gaps ? `${gaps} of ${all.length} ${gaps === 1 ? "has" : "have"} a gap.` : ""}`,
        onlyGapsButton(gapsOnly, () => {
          gapsOnly = !gapsOnly;
          keepFocus(page.root, draw);
        }),
        basis("Computed"),
      ),
      warningLine(findings),
      h(
        "section",
        { class: "an-section" },
        sectionHead("Life cycle", `${plural(all.length, "data object")}, ${plural(cases.size, "use case")}`),
        h(
          "div",
          { class: "an-table-card" },
          h(
            "table",
            { class: "an-table an-objects", "aria-label": "Life cycle of the data objects" },
            h("thead", null, h("tr", null, h("th", { scope: "col" }, "Data object"), LIFECYCLE.map(([, label]) => h("th", { scope: "col" }, label)))),
            h("tbody", { dataset: { long: "" } }, spacerRow(slice.before, 5), rows.slice(slice.start, slice.end).map(rowEl), spacerRow(slice.after, 5)),
          ),
        ),
      ),
      unchecked(),
    );
    if (rows.length > VIRTUAL_ABOVE && rowWindow.measure()) page.later(() => keepFocus(page.root, draw));
  }

  /** Scrolls to a data object and focuses it. False when there is none. */
  function reveal({ object }) {
    const row = objectRows(data, findings).find((r) => r.id === object);
    if (!row) return false;
    if (gapsOnly && !row.finding) {
      gapsOnly = false;
      draw();
    }
    const shown = objectRows(data, findings).filter((r) => !gapsOnly || r.finding);
    if (shown.length > VIRTUAL_ABOVE) {
      rowWindow.reveal(shown.findIndex((r) => r.id === object));
      draw();
    }
    const name = [...scroller.querySelectorAll("[data-focus]")].find((e) => e.dataset.focus === `name|${object}`);
    if (!name) return false;
    name.focus({ preventScroll: true });
    name.scrollIntoView?.({ block: "center", inline: "nearest" });
    return true;
  }

  return {
    render(nextData, nextFindings, target) {
      data = nextData;
      findings = nextFindings;
      page.popover.survive(() => keepFocus(page.root, draw));
      return target ? reveal(target) : false;
    },
    destroy: page.destroy,
  };
}

/* ---- Cost -------------------------------------------------------------------------------------------------------------- */

const COST_ROW = 40;
const FIRST_ROWS = 6;
const SORT_NAMES = { user_steps: "user steps", entry_depth: "screens away", frequency: "how often", weighted_cost: "user steps per year" };

/** @param {ViewOptions} options */
export function createCostView({ el, onGo, onFilter, canGo = () => true }) {
  const page = createPage(el, "cost");
  const scroller = h("div", { class: "an-page-scroll", dataset: { scroll: "" } });
  page.root.append(scroller);
  let sort = null; // { column, direction }, null = the order of the data
  let all = false;
  let data = null;
  let findings = null;

  const rowWindow = createRowWindow(scroller, COST_ROW);
  page.reveals(scroller);

  page.onScroll(scroller, () => {
    if (data && all && data.metrics.use_cases.length > VIRTUAL_ABOVE) keepFocus(page.root, draw);
  });

  function sortedRows() {
    const { rows, hasFrequency } = costRows(data, findings);
    const active = sort && (hasFrequency || sort.column !== "weighted_cost") ? sort : { column: hasFrequency ? "weighted_cost" : "user_steps", direction: "descending" };
    // How often sorts by what it counts, not by its name.
    const ranked = rows.map((row) => ({ ...row, rank: row.frequency === null ? null : (data.factors[row.frequency] ?? null) }));
    const column = active.column === "frequency" ? "rank" : active.column;
    const inOrder = !sort && hasFrequency;
    return { rows: inOrder ? ranked : sortCostRows(ranked, column, active.direction), hasFrequency, active };
  }

  function sortHead(column, label, active, kind) {
    const sorted = active.column === column;
    return h(
      "th",
      { scope: "col", class: "an-sort-head", "aria-sort": sorted ? active.direction : null, dataset: { column } },
      h(
        "button",
        {
          type: "button",
          class: "an-sort",
          "aria-description": "Sortable",
          dataset: { action: "sort", focus: `sort|${column}` },
          onClick: () => {
            sort = { column, direction: sorted && active.direction === "descending" ? "ascending" : "descending" };
            keepFocus(page.root, draw);
          },
        },
        label,
        sorted && icon(active.direction === "ascending" ? "arrow_upward" : "arrow_downward"),
      ),
      kind && basis(kind),
    );
  }

  function depthCell(row) {
    const td = h("td", { dataset: { cell: "entry_depth", label: "Screens away" } });
    if (row.entry_depth !== null) td.textContent = String(row.entry_depth);
    else {
      td.textContent = "Unknown";
      td.setAttribute("title", row.entry_depth_reason);
    }
    return td;
  }

  function rowEl(row, hasFrequency) {
    const finding = row.over ? openFinding(findings, (f) => f.check === "cost.frequent_long_path" && f.refs[0] === `use_case:${row.id}`) : null;
    const over = `Over ${data.limits.frequent_steps}`;
    return h(
      "tr",
      { class: "an-matrix-row", dataset: { row: `use_case:${row.id}` } },
      h("th", { scope: "row" }, placeChip(`use_case:${row.id}`, row.title, () => onGo(caseTarget(`use_case:${row.id}`)))),
      h("td", { dataset: { cell: "frequency", label: "How often" } }, row.frequency === null ? "No frequency" : capital(row.frequency)),
      h(
        "td",
        { dataset: { cell: "user_steps", label: "User steps" } },
        String(row.user_steps),
        row.over &&
          (finding
            ? h(
                "button",
                { type: "button", class: "an-link an-link--hint", dataset: { focus: `over|${row.id}` }, onClick: () => onFilter({ finding: finding.id }) },
                severityIcon("hint"),
                over,
              )
            : h("span", { class: "an-over" }, over)),
      ),
      depthCell(row),
      hasFrequency &&
        h(
          "td",
          { class: "an-weighted", dataset: { cell: "weighted_cost", label: "User steps per year" } },
          row.weighted_cost === null
            ? null
            : [h("strong", null, String(row.weighted_cost)), h("span", { class: "an-bar", "aria-hidden": "true" }, h("span", { class: "an-bar-fill", style: { width: `${Math.round(row.bar * 100)}%` } }))],
        ),
    );
  }

  function casesSection() {
    const { rows, hasFrequency, active } = sortedRows();
    const shown = all || rows.length <= FIRST_ROWS ? rows : rows.slice(0, FIRST_ROWS);
    const slice = rowWindow.slice(shown.length);
    const order = !sort && hasFrequency ? "most steps per year first" : `sorted by ${SORT_NAMES[active.column]}`;
    const span = hasFrequency ? 5 : 4;
    return h(
      "section",
      { class: "an-section" },
      h("div", { class: "an-section-head" }, h("h2", { class: "an-section-title" }, "Use cases"), h("span", { class: "an-section-meta" }, `${rows.length}, ${order}`)),
      h(
        "div",
        { class: "an-table-card" },
        h(
          "table",
          { class: "an-table an-costs", "aria-label": "Cost of the use cases" },
          h(
            "thead",
            null,
            h(
              "tr",
              null,
              h("th", { scope: "col" }, "Use case"),
              sortHead("frequency", "How often", active),
              sortHead("user_steps", "User steps", active, "Proxy"),
              sortHead("entry_depth", "Screens away", active, "Proxy"),
              hasFrequency && sortHead("weighted_cost", "User steps per year", active, "Estimate"),
            ),
          ),
          h("tbody", { dataset: { long: "" } }, spacerRow(slice.before, span), shown.slice(slice.start, slice.end).map((r) => rowEl(r, hasFrequency)), spacerRow(slice.after, span)),
        ),
        shown.length < rows.length &&
          h(
            "button",
            {
              type: "button",
              class: "an-more an-show-more",
              dataset: { action: "show-more", focus: "show-more" },
              onClick: () => {
                all = true;
                keepFocus(page.root, draw);
                focusByKey(page.root, `place|use_case:${rows[FIRST_ROWS].id}`);
              },
            },
            `Show ${rows.length - shown.length} more`,
          ),
      ),
    );
  }

  /** The journey's place on the map; while there is no map, only its name. */
  function journeyName(row) {
    const target = { view: "analysis", section: "journey", journey: row.id };
    if (!canGo(target)) return row.title;
    return h("button", { type: "button", class: "an-name", dataset: { focus: `journey|${row.id}` }, onClick: () => onGo(target) }, row.title);
  }

  function journeysSection() {
    const rows = journeyRows(data);
    if (!rows.length) return null;
    const columns = ["Persona", "Stages", "Steps to first value", "Loop", "Per round"];
    return h(
      "section",
      { class: "an-section" },
      h(
        "div",
        { class: "an-section-head" },
        h("h2", { class: "an-section-title" }, "Journeys"),
        h("span", { class: "an-section-meta" }, `${rows.length}, steps until the persona gets the first real benefit`),
      ),
      h(
        "div",
        { class: "an-table-card" },
        h(
          "table",
          { class: "an-table an-journeys", "aria-label": "Cost of the journeys" },
          h(
            "thead",
            null,
            h("tr", null, columns.map((label) => h("th", { scope: "col" }, label, (label === "Steps to first value" || label === "Per round") && basis("Proxy")))),
          ),
          h(
            "tbody",
            null,
            rows.map((row) =>
              h(
                "tr",
                { class: "an-matrix-row", dataset: { row: `journey:${row.id}` } },
                h("th", { scope: "row" }, journeyName(row)),
                h("td", { dataset: { label: "Stages" } }, String(row.stages.length)),
                h("td", { dataset: { label: "Steps to first value" } }, row.steps_to_first_value === null ? "No first value marked" : String(row.steps_to_first_value)),
                h(
                  "td",
                  { dataset: { label: "Loop" } },
                  row.loops.length ? h("ul", { class: "an-loops" }, row.loops.map((loop) => h("li", null, `${loop.from}, back to ${loop.to}`))) : "None",
                ),
                h("td", { dataset: { label: "Per round" } }, row.loops.map((loop) => h("div", null, String(loop.user_steps)))),
              ),
            ),
          ),
        ),
      ),
    );
  }

  function draw() {
    const factors = factorText(data.factors);
    fill(
      scroller,
      pageHeader("Cost", "How much work the plan asks of people. Steps are counted in the plan, not measured in the app."),
      warningLine(findings),
      casesSection(),
      journeysSection(),
      factors && h("p", { class: "an-footnote" }, `Per year: ${factors}. Good for comparing use cases, not for planning time.`),
    );
    if (all && data.metrics.use_cases.length > VIRTUAL_ABOVE && rowWindow.measure()) page.later(() => keepFocus(page.root, draw));
  }

  return {
    render(nextData, nextFindings) {
      data = nextData;
      findings = nextFindings;
      page.popover.close(false);
      keepFocus(page.root, draw);
    },
    destroy: page.destroy,
  };
}
