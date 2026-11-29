// Use Cases tab — the shell the three pools share (CHR-1312; design `usecases-personas`, decision `chr1301-pool-family`): the nav card on
// the left, the pool sub-nav and header of the main column. Personas is the first pool to use it; World and Data objects plug into the
// same three pieces (CHR-1313, CHR-1314) and bring their own rows and content. Text always goes in through `h`, never as markup.

import { h, icon } from "./usecases-dom.js";
import { formatCount } from "./usecases-data.js";

/** The pools in the order of the sub-nav and the tool bar. */
export const POOLS = [
  { id: "personas", label: "Personas" },
  { id: "world", label: "World" },
  { id: "objects", label: "Data objects" },
];

/** What the sub-nav counts: personas, world parts (entities, relationship types, constellations), data objects. */
export function poolCounts(pool) {
  const world = pool.world ?? {};
  return {
    personas: pool.personas?.length ?? 0,
    world: (world.entities?.length ?? 0) + (world.relationship_types?.length ?? 0) + (world.constellations?.length ?? 0),
    objects: pool.objects?.length ?? 0,
  };
}

/**
 * `uc-pool-tabs`: the sub-nav of a pool header. A `<nav aria-label="Pools">` of links, the current one `aria-current="page"`; it mirrors the pool
 * tools of the tool bar (the controller makes both change the same section).
 * @param {{ current: "personas" | "world" | "objects", counts: Record<string, number>, onGo: (pool: string) => void }} args
 */
export function poolTabs({ current, counts, onGo }) {
  return h(
    "nav",
    { class: "uc-pool-tabs", "aria-label": "Pools" },
    POOLS.map((pool) =>
      h(
        "a",
        {
          class: "uc-pool-tab",
          href: `#usecases-${pool.id}`,
          "aria-current": pool.id === current ? "page" : null,
          dataset: { pool: pool.id },
          onClick: (event) => {
            event.preventDefault();
            if (pool.id !== current) onGo(pool.id);
          },
        },
        pool.label,
        h("span", { class: "uc-pool-tab-count" }, formatCount(counts[pool.id] ?? 0)),
      ),
    ),
  );
}

/**
 * `uc-case-header` (`pool` with a dimension band, `pool-bare` without): the page title (visually hidden: the current tab names the page),
 * the sub-nav, the actions, a quiet sub line and the band.
 * @param {{ title: string, tabs: HTMLElement, sub?: string, actions?: any[], band?: any[] | null }} args `band: null` is the bare header
 */
export function poolHeader({ title, tabs, sub, actions = [], band = null }) {
  return h(
    "header",
    { class: "uc-pool-header", dataset: { variant: band ? "pool" : "pool-bare" } },
    h("div", { class: "uc-pool-header-row" }, h("h1", { class: "uc-pool-title" }, title), tabs, h("span", { class: "uc-pool-spacer" }), h("div", { class: "uc-pool-actions" }, actions)),
    sub ? h("p", { class: "uc-pool-sub" }, sub) : null,
    band ? h("div", { class: "uc-pool-band" }, band) : null,
  );
}

/** A header action (design `btn`): `ghost`, default or `confirm`. */
export function poolAction({ label, iconName, variant = "", onClick, disabled = false, title }) {
  return h("button", { type: "button", class: `dialog-btn${variant ? ` dialog-btn--${variant}` : ""} uc-pool-action`, onClick, disabled, title }, iconName ? icon(iconName) : null, label);
}

/** `section-head` of the nav card: a title, the count, and the amber warning count when entries of the section carry warnings. */
export function navSectionHead({ id, title, count, warnings = 0 }) {
  return h(
    "div",
    { class: "uc-pool-section-head", id },
    h("span", { class: "uc-pool-section-title" }, title),
    h("span", { class: "uc-pool-section-meta" }, warnings > 0 ? h("span", { class: "uc-pool-warn-count", title: `${formatCount(warnings)} with warnings` }, icon("warning"), formatCount(warnings), h("span", { class: "visually-hidden" }, warnings === 1 ? " warning" : " warnings")) : null, formatCount(count)),
  );
}

/**
 * The nav card of a pool (design `nav-card`): title, count and a `+`, the find field, the result line and the list. It floats like the
 * Screens card; the controller shows it while its pool is the section on view.
 * @param {{ parent: HTMLElement, id: string, label: string, onAdd: () => void }} args
 */
export function createPoolNav({ parent, id, label, onAdd }) {
  const countEl = h("span", { class: "uc-pool-nav-count" });
  const addButton = h("button", { type: "button", class: "float-icon-btn", id: `${id}-add`, "data-nav-add": "", onClick: () => onAdd() }, icon("add"));
  const find = h("input", { type: "search", class: "uc-pool-find-input", id: `${id}-find`, autocomplete: "off" });
  const findRow = h("label", { class: "uc-pool-find" }, icon("search"), find);
  const resultEl = h("div", { class: "uc-pool-result", role: "status" });
  const listEl = h("div", { class: "uc-pool-nav-list" });
  const titleEl = h("h2", { class: "float-card-title" }, label);
  const el = h("aside", { class: "float-card uc-pool-nav", id, "aria-label": label, hidden: true }, h("div", { class: "float-card-head" }, titleEl, countEl, h("span", { class: "uc-pool-spacer" }), addButton), h("div", { class: "float-card-body" }, h("div", { class: "uc-pool-find-row" }, findRow), resultEl, listEl));
  parent.append(el);
  return {
    el,
    find,
    resultEl,
    listEl,
    setShown(shown) {
      el.hidden = !shown;
    },
    /** The head: the count and what the `+` creates; `paused` (a reason) keeps the button focusable but refuses it, saying why. */
    setHead({ count, addLabel, paused = "" }) {
      countEl.textContent = formatCount(count);
      addButton.setAttribute("aria-label", addLabel);
      addButton.setAttribute("aria-disabled", paused ? "true" : "false");
      addButton.dataset.tooltip = paused || addLabel;
    },
    setFind({ placeholder, label: findLabel }) {
      find.placeholder = placeholder;
      find.setAttribute("aria-label", findLabel);
    },
    focusSearch() {
      find.focus();
    },
  };
}
