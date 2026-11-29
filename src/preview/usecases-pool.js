// Use Cases tab — the data objects: the left list and the main page (data-object cards). The persona pool moved into the pool shell
// (usecases-persona-pool.js, CHR-1312).

import { h, icon } from "./usecases-dom.js";
import { plural, fieldTypeLabel, formatValue } from "./usecases-data.js";

// --- Data objects --------------------------------------------------------------------------------------------------

export function renderObjectList(el, { pool, query, selectedId, handlers }) {
  const needle = query.trim().toLowerCase();
  const objects = pool.objects.filter((o) => needle === "" || `${o.id} ${o.name} ${o.description ?? ""} ${o.fields.map((f) => f.name).join(" ")}`.toLowerCase().includes(needle));
  el.replaceChildren(
    objects.length === 0
      ? h("p", { class: "uc-list-status" }, pool.objects.length === 0 ? "No data objects yet." : "No data object matches.")
      : h("div", { class: "uc-plist-group" }, objects.map((o) => h("button", { type: "button", class: `uc-plist-row${o.id === selectedId ? " is-selected" : ""}`, onClick: () => handlers.onSelect(o.id) }, icon("data_object", "uc-plist-icon"), h("span", { class: "uc-plist-name" }, o.name), h("span", { class: "uc-plist-role" }, plural(o.fields.length, "field"))))),
  );
}

export function renderObjectPage(el, { pool, query, selectedId, handlers }) {
  const needle = query.trim().toLowerCase();
  const objects = pool.objects.filter((o) => needle === "" || `${o.id} ${o.name} ${o.description ?? ""} ${o.fields.map((f) => f.name).join(" ")}`.toLowerCase().includes(needle));
  const cards = objects.map((object) =>
    h(
      "article",
      { class: `uc-io-card uc-object-card${object.id === selectedId ? " is-selected" : ""}`, dataset: { object: object.id } },
      h("div", { class: "uc-io-head" }, h("span", { class: "uc-io-name" }, object.name), h("span", { class: "uc-io-id" }, object.id), h("button", { type: "button", class: "chrome-icon-btn chrome-icon-btn--sm uc-io-pencil", "aria-label": `Edit ${object.name}`, title: "Edit data object", onClick: () => handlers.onEdit(object.id) }, icon("edit"))),
      object.description ? h("p", { class: "uc-object-desc" }, object.description) : null,
      h(
        "table",
        { class: "uc-table" },
        h("thead", null, h("tr", null, h("th", null, "Field"), h("th", null, "Type"), h("th", null, "Example"))),
        h("tbody", null, object.fields.length === 0 ? h("tr", null, h("td", { colspan: "3", class: "uc-muted" }, "No fields yet.")) : object.fields.map((field) => h("tr", null, h("td", { class: "uc-mono" }, field.name), h("td", { class: "uc-muted uc-mono" }, fieldTypeLabel(field)), h("td", { class: "uc-mono" }, field.example === undefined ? "—" : formatValue(field.example))))),
      ),
    ),
  );
  el.replaceChildren(
    h(
      "div",
      { class: "uc-page" },
      h("header", { class: "uc-page-head" }, h("div", null, h("h1", { class: "uc-page-title" }, "Data objects"), h("p", { class: "uc-page-lede" }, "Reusable shapes of the data your use cases read and write. Inputs, outputs and before/after cards refer to them by id.")), h("div", { class: "uc-actions" }, h("button", { type: "button", class: "chrome-btn chrome-btn--primary", onClick: () => handlers.onNew() }, icon("add"), "New data object"))),
      cards.length === 0 ? h("p", { class: "uc-muted" }, pool.objects.length === 0 ? "No data objects yet. Define one for each kind of data your flows touch." : "No data object matches.") : h("div", { class: "uc-object-grid" }, cards),
    ),
  );
}
