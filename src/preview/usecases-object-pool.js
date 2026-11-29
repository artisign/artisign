// Use Cases tab — the data objects pool in the pool shell (CHR-1314; design `usecases-data-objects`, components `uc-object-card`,
// `uc-case-header` pool-bare): the nav card ("Data objects", the find field, one row per object with its field count) and the main
// column (the header without a band, a two-column grid of object cards with a Field · Type · Example table each). The controller
// (usecases.js) owns the pool data and the dialog; this module owns what is drawn and the search text that belongs to it.

import { h, icon } from "./usecases-dom.js";
import { plural, formatCount, fieldTypeLabel, formatValue } from "./usecases-data.js";
import { createPoolNav, poolHeader, poolTabs, poolAction, poolCounts } from "./usecases-pool-shell.js";

/** What the find field searches: id, name, description and the field names. */
export function matchesObjectQuery(object, query) {
  const needle = query.trim().toLowerCase();
  return needle === "" || `${object.id} ${object.name} ${object.description ?? ""} ${(object.fields ?? []).map((f) => f.name).join(" ")}`.toLowerCase().includes(needle);
}

/** One row of a card's table: the field name (row header), the type with an enum's values under it, the example (long ones end in an ellipsis). */
function fieldRow(field) {
  const example = field.example === undefined ? "—" : formatValue(field.example);
  return h(
    "tr",
    null,
    h("th", { scope: "row", class: "uc-object-field" }, field.name),
    h("td", { class: "uc-object-type" }, fieldTypeLabel(field), field.type === "enum" && (field.values ?? []).length > 0 ? h("span", { class: "uc-object-values" }, field.values.join(", ")) : null),
    h("td", { class: "uc-object-example", title: example }, h("span", { class: "uc-object-example-text" }, example)),
  );
}

/** `uc-object-card`: icon, name and id, the pencil that opens the dialog, the description and the field table. */
function objectCard(object, onEdit) {
  const titleId = `uc-object-${object.id}-name`;
  return h(
    "article",
    { class: "uc-object-card", dataset: { object: object.id }, "aria-labelledby": titleId },
    h(
      "div",
      { class: "uc-object-head" },
      h("span", { class: "uc-object-icon" }, icon("data_object")),
      h("div", { class: "uc-object-id" }, h("h3", { class: "uc-object-name", id: titleId }, object.name), h("span", { class: "uc-object-code" }, object.id)),
      h("button", { type: "button", class: "float-icon-btn uc-io-pencil", "aria-label": `Edit ${object.name}`, title: "Edit data object", onClick: () => onEdit(object.id) }, icon("edit")),
    ),
    object.description ? h("p", { class: "uc-object-desc" }, object.description) : null,
    h(
      "table",
      { class: "uc-object-table", "aria-label": `Fields of ${object.name}` },
      h("thead", null, h("tr", null, h("th", { scope: "col" }, "Field"), h("th", { scope: "col" }, "Type"), h("th", { scope: "col" }, "Example"))),
      h("tbody", null, (object.fields ?? []).length === 0 ? h("tr", null, h("td", { colspan: "3", class: "uc-object-none" }, "No fields yet.")) : object.fields.map(fieldRow)),
    ),
  );
}

/**
 * @param {{ parent: HTMLElement, getPool: () => any, handlers: { onGo: (pool: string) => void, onNew: () => void, onEdit: (id: string) => void } }} args
 */
export function createObjectPool({ parent, getPool, handlers }) {
  let query = "";
  let redraw = () => {};
  const nav = createPoolNav({ parent, id: "uc-objects-nav", label: "Data objects", onAdd: () => handlers.onNew() });
  nav.setFind({ placeholder: "Find data objects, fields", label: "Find data objects" });
  nav.find.addEventListener("input", () => {
    query = nav.find.value;
    redraw();
  });

  /** The nav card: the count and `+`, the result line, one row per object. A pool that could not be read says so in the list. */
  function renderNav({ problem = false, paused = "" }) {
    const pool = getPool();
    nav.setHead({ count: pool.objects.length, addLabel: "New data object", paused });
    nav.resultEl.hidden = problem;
    if (problem) return nav.listEl.replaceChildren(h("p", { class: "uc-list-status" }, "Data objects could not be loaded."));
    const matches = pool.objects.filter((o) => matchesObjectQuery(o, query));
    nav.resultEl.textContent = query.trim() === "" ? plural(pool.objects.length, "data object") : `${formatCount(matches.length)} of ${plural(pool.objects.length, "data object")}`;
    nav.listEl.replaceChildren(
      matches.length === 0
        ? h("p", { class: "uc-list-status" }, pool.objects.length === 0 ? "No data objects yet." : "No data object matches.")
        : h("div", { class: "uc-pool-group-rows" }, matches.map((o) => h("button", { type: "button", class: "uc-persona-row uc-object-row", dataset: { object: o.id }, onClick: () => handlers.onEdit(o.id) }, icon("data_object", "uc-object-row-icon"), h("span", { class: "uc-persona-row-name" }, o.name), h("span", { class: "uc-persona-row-role" }, plural((o.fields ?? []).length, "field"))))),
    );
  }

  /** The main column: the bare header (sub-nav, New data object) and the grid of cards, or the one-line empty state. */
  function renderPage(el) {
    const pool = getPool();
    const matches = pool.objects.filter((o) => matchesObjectQuery(o, query));
    const header = poolHeader({
      title: "Data objects pool",
      tabs: poolTabs({ current: "objects", counts: poolCounts(pool), onGo: handlers.onGo }),
      sub: "What your use cases read and write. Inputs, outputs and step data point at these objects, and an entity or relationship type can too.",
      actions: [poolAction({ label: "New data object", iconName: "add_circle", variant: "confirm", onClick: () => handlers.onNew() })],
    });
    const body =
      matches.length > 0
        ? h("div", { class: "uc-object-grid" }, matches.map((o) => objectCard(o, handlers.onEdit)))
        : h(
            "div",
            { class: "uc-object-empty" },
            h("p", null, pool.objects.length === 0 ? "No data objects yet. Define one for each kind of data your flows touch." : "No data object matches."),
            pool.objects.length === 0 ? h("button", { type: "button", class: "dialog-btn dialog-btn--confirm uc-pool-action", onClick: () => handlers.onNew() }, icon("add_circle"), "New data object") : null,
          );
    el.replaceChildren(h("div", { class: "uc-pool-page" }, header, h("div", { class: "uc-pool-scroll" }, body)));
  }

  return {
    nav,
    setShown: (shown) => nav.setShown(shown),
    /** The controller's redraw (nav and page) for the search. */
    onRedraw(fn) {
      redraw = fn;
    },
    renderNav,
    renderPage,
    focusSearch: () => nav.focusSearch(),
  };
}
