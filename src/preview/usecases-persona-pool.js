// Use Cases tab — the persona pool in the pool shell (CHR-1312; design `usecases-personas`): the nav card ("Personas", the find field, the
// two groups), the header with the dimension band and the three-column grid of persona cards. Personas may number in the thousands
// (generate_personas), so cards and nav rows are shown in growing pages ("Show more"), never all at once. The controller (usecases.js) owns
// the pool data and the dialogs; this module owns what is drawn and the search text and paging that belong to it.

import { h, icon } from "./usecases-dom.js";
import { avatar } from "./usecases-parts.js";
import { avatarOf, matchesPersonaQuery, traitCounts, plural, formatCount } from "./usecases-data.js";
import { actorKind } from "./usecases-world-parts.js";
import { createPoolNav, navSectionHead, poolHeader, poolTabs, poolAction, poolCounts } from "./usecases-pool-shell.js";

export const CARD_PAGE = 24;
export const LIST_PAGE = 60;

const scopeOf = (dimension) => dimension.scope ?? "personas";

/** What is off about a persona's stored traits: a dimension or value that is gone, or a dimension of the other scope. Warnings never block a save. */
export function personaWarnings(persona, pool) {
  const warnings = [];
  for (const [dimensionId, valueId] of Object.entries(persona.traits ?? {})) {
    const dimension = pool.dimensionsById.get(dimensionId);
    if (!dimension) warnings.push(`${dimensionId} is not a dimension of the pool.`);
    else if (scopeOf(dimension) !== "personas") warnings.push(`${dimension.name} describes constellations, not personas.`);
    else if (!dimension.values.some((v) => v.id === valueId)) warnings.push(`${dimension.name} has no value ${valueId}.`);
  }
  return warnings;
}

function usageLine(persona, usage) {
  if (!usage) return "";
  const n = usage.get(persona.id);
  if (n === undefined) return usage.complete ? "Not used in any use case yet" : "";
  return `In ${plural(n, "use case")}`;
}

function traitChip(dimensionName, value, variant = "") {
  return h("span", { class: `uc-pool-trait${variant ? ` is-${variant}` : ""}` }, dimensionName ? h("span", { class: "uc-pool-trait-dim" }, dimensionName) : null, h("span", null, value));
}

/** `uc-persona-card` (`generated`): kind icon after the name, traits (`any` for an open dimension), goals, the usage count; a warning rings the card. */
function personaCard(persona, pool, usage, onEdit) {
  const dimensions = pool.dimensions.filter((d) => scopeOf(d) === "personas");
  const traits = persona.traits ?? {};
  const stored = dimensions.filter((d) => traits[d.id] !== undefined && d.values.some((v) => v.id === traits[d.id]));
  const chips = [];
  if (Object.keys(traits).length === 0) chips.push(traitChip("", "No traits, fits any dimension value", "any"));
  else {
    for (const d of dimensions) chips.push(stored.includes(d) ? traitChip(d.name, d.values.find((v) => v.id === traits[d.id]).label) : traits[d.id] !== undefined ? traitChip(d.name, traits[d.id], "warning") : traitChip(d.name, "any", "any"));
    // A trait the pool cannot place (a dimension that is gone, or one of the other scope) shows as it is stored.
    for (const [dimensionId, valueId] of Object.entries(traits)) if (!dimensions.some((d) => d.id === dimensionId)) chips.push(traitChip(pool.dimensionsById.get(dimensionId)?.name ?? dimensionId, valueId, "warning"));
  }
  const warnings = personaWarnings(persona, pool);
  const goals = (persona.goals ?? []).length > 0 ? persona.goals.join(" · ") : persona.description && !persona.generated ? persona.description : null;
  return h(
    "article",
    { class: `uc-pool-card uc-persona-card${persona.generated ? " is-generated" : ""}${warnings.length > 0 ? " has-warning" : ""}`, dataset: { persona: persona.id } },
    h(
      "div",
      { class: "uc-pool-card-head" },
      avatar(avatarOf(persona.id, pool.personasById), "lg"),
      h(
        "div",
        { class: "uc-pool-card-id" },
        h("h3", { class: "uc-pool-card-name" }, h("button", { type: "button", class: "uc-persona-open", "aria-label": `Edit ${persona.name}`, onClick: () => onEdit(persona.id) }, persona.name), actorKind(persona.kind)),
        h("span", { class: "uc-pool-card-role" }, persona.generated ? persona.id : [persona.role, persona.id].filter(Boolean).join(" · ")),
      ),
    ),
    h("div", { class: "uc-pool-traits" }, chips),
    h("p", { class: "uc-pool-card-goals" }, goals ?? (persona.generated ? "No goals yet. Ask your agent to fill them in, or edit by hand." : "No goals yet.")),
    warnings.length > 0 ? h("p", { class: "uc-pool-card-warning", role: "note" }, icon("warning"), warnings.join(" ")) : null,
    h("div", { class: "uc-pool-card-usage" }, icon("stacks"), h("span", { class: "uc-pool-card-usage-text" }, usageLine(persona, usage) || " "), persona.generated ? h("span", { class: "uc-pool-generated", title: "Generated from dimensions" }, icon("auto_awesome"), "Generated") : null),
  );
}

/** `uc-dimension-cell`: name and edit, the values with their counts, the personas that leave it open; a dimension of the other scope is the dashed `other-scope` cell. */
function dimensionCell(dimension, pool, counts, handlers) {
  const nameId = `uc-dim-${dimension.id}-name`;
  const other = scopeOf(dimension) !== "personas";
  const edit = h("button", { type: "button", class: "uc-dim-name uc-dim-edit", "aria-label": `Edit dimension ${dimension.name}`, title: "Edit dimension", onClick: () => handlers.onEditDimension(dimension.id) }, icon("edit"));
  const head = h("div", { class: "uc-dim-head" }, icon(other ? "public" : "tune", "uc-dim-icon"), h("h3", { class: "uc-dim-title", id: nameId }, dimension.name), edit);
  if (other) {
    return h(
      "section",
      { class: "uc-dimension-cell is-other-scope", "aria-labelledby": nameId, dataset: { dimension: dimension.id } },
      head,
      h("div", { class: "uc-dim-values" }, dimension.values.map((v) => h("span", { class: "uc-value-chip-sm" }, h("span", null, v.label)))),
      h("p", { class: "uc-dim-note" }, "Describes constellations, so personas do not carry it. Set it in ", h("button", { type: "button", class: "uc-link-btn", onClick: () => handlers.onGo("world") }, "World"), "."),
    );
  }
  const open = pool.personas.filter((p) => !(dimension.id in (p.traits ?? {})));
  return h(
    "section",
    { class: "uc-dimension-cell", "aria-labelledby": nameId, dataset: { dimension: dimension.id } },
    head,
    h(
      "div",
      { class: "uc-dim-values" },
      dimension.values.map((value) => {
        const n = counts[dimension.id]?.[value.id] ?? 0;
        return h("span", { class: n === 0 ? "uc-value-chip-sm is-gap" : "uc-value-chip-sm", title: n === 0 ? "No persona has this value" : null }, h("span", null, value.label), h("span", { class: "uc-value-count" }, String(n)), n === 0 ? h("span", { class: "visually-hidden" }, ", no persona has this value") : null);
      }),
    ),
    open.length > 0 && pool.personas.length > 0 ? h("p", { class: "uc-dim-note" }, `${plural(open.length, "persona")} ${open.length === 1 ? "leaves" : "leave"} it open.`) : null,
  );
}

/**
 * @param {{ parent: HTMLElement, getPool: () => any, handlers: { onGo: (pool: string) => void, onNew: () => void, onEdit: (id: string) => void, onGenerate: () => void, onEditDimension: (id: string | null) => void } }} args
 */
export function createPersonaPool({ parent, getPool, handlers }) {
  let query = "";
  let cardLimit = CARD_PAGE;
  let listLimit = LIST_PAGE;
  let redraw = () => {};
  const nav = createPoolNav({ parent, id: "uc-personas-nav", label: "Personas", onAdd: () => handlers.onNew() });
  nav.setFind({ placeholder: "Find personas, goals, traits", label: "Find personas" });
  nav.find.addEventListener("input", () => {
    query = nav.find.value;
    cardLimit = CARD_PAGE;
    listLimit = LIST_PAGE;
    redraw();
  });

  /** The nav card: the count and `+`, the result line, the two groups. A pool that could not be read says so in the list. */
  function renderNav({ problem = false, paused = "" }) {
    const pool = getPool();
    nav.setHead({ count: pool.personas.length, addLabel: "New persona", paused });
    nav.resultEl.hidden = problem;
    if (problem) return nav.listEl.replaceChildren(h("p", { class: "uc-list-status" }, "Personas could not be loaded."));
    const dimensions = pool.dimensions.filter((d) => scopeOf(d) === "personas");
    const matches = pool.personas.filter((p) => matchesPersonaQuery(p, query));
    nav.resultEl.textContent = query.trim() === "" ? `${plural(pool.personas.length, "persona")}, ${plural(dimensions.length, "dimension")}` : `${formatCount(matches.length)} of ${plural(pool.personas.length, "persona")}`;
    const budget = { left: listLimit };
    const group = (id, title, list) => {
      if (list.length === 0) return null;
      const shown = list.slice(0, Math.max(0, budget.left));
      budget.left -= shown.length;
      const headId = `uc-personas-nav-${id}`;
      return h(
        "div",
        { class: "uc-pool-group" },
        navSectionHead({ id: headId, title, count: list.length, warnings: list.filter((p) => personaWarnings(p, pool).length > 0).length }),
        h(
          "div",
          { class: "uc-pool-group-rows", role: "group", "aria-labelledby": headId },
          shown.map((p) => h("button", { type: "button", class: `uc-persona-row${personaWarnings(p, pool).length > 0 ? " has-warning" : ""}`, dataset: { persona: p.id }, onClick: () => handlers.onEdit(p.id) }, avatar(avatarOf(p.id, pool.personasById), "sm"), h("span", { class: "uc-persona-row-name" }, p.name), h("span", { class: "uc-persona-row-role" }, p.generated ? "Generated" : (p.role ?? "")))),
        ),
        shown.length < list.length ? h("button", { type: "button", class: "uc-link-btn uc-pool-more", onClick: () => { listLimit += LIST_PAGE * 2; redraw(); } }, `Show ${formatCount(list.length - shown.length)} more`) : null,
      );
    };
    nav.listEl.replaceChildren(
      ...[
        group("written", "Written by people", matches.filter((p) => !p.generated)),
        group("generated", "Generated from dimensions", matches.filter((p) => p.generated)),
        matches.length === 0 ? h("p", { class: "uc-list-status" }, pool.personas.length === 0 ? "No personas yet." : "No persona matches.") : null,
      ].filter(Boolean),
    );
  }

  /** The main column: the header (sub-nav, actions, the band of persona-scoped dimensions) and the pool grid. */
  function renderPage(el, { usage }) {
    const pool = getPool();
    const counts = traitCounts(pool.dimensions, pool.personas);
    const matches = pool.personas.filter((p) => matchesPersonaQuery(p, query));
    const shown = matches.slice(0, cardLimit);
    const generatedCount = pool.personas.filter((p) => p.generated).length;
    const dimensions = [...pool.dimensions.filter((d) => scopeOf(d) === "personas"), ...pool.dimensions.filter((d) => scopeOf(d) !== "personas")];
    const personaDimensions = pool.dimensions.filter((d) => scopeOf(d) === "personas");
    const header = poolHeader({
      title: "Persona pool",
      tabs: poolTabs({ current: "personas", counts: poolCounts(pool), onGo: handlers.onGo }),
      sub: "Who uses the product: people, agents, services and organizations",
      actions: [
        poolAction({ label: "Dimension", iconName: "add", variant: "ghost", onClick: () => handlers.onEditDimension(null) }),
        poolAction({ label: "Generate", iconName: "auto_awesome", onClick: () => handlers.onGenerate(), disabled: personaDimensions.length === 0, title: personaDimensions.length === 0 ? "Add a persona dimension first" : null }),
        poolAction({ label: "New persona", iconName: "person_add", variant: "confirm", onClick: () => handlers.onNew() }),
      ],
      band: dimensions.length === 0 ? [h("p", { class: "uc-dim-empty" }, "No dimensions yet. Add one (for example Project size or Actor type) to describe how your users differ.")] : dimensions.map((d) => dimensionCell(d, pool, counts, handlers)),
    });
    el.replaceChildren(
      h(
        "div",
        { class: "uc-pool-page" },
        header,
        h(
          "div",
          { class: "uc-pool-scroll" },
          h("div", { class: "uc-pool-grid-head" }, h("h2", { class: "uc-pool-grid-title" }, "Pool"), h("span", { class: "uc-pool-grid-meta" }, `${formatCount(pool.personas.length - generatedCount)} written by people, ${formatCount(generatedCount)} generated from dimensions${query.trim() ? ` · ${formatCount(matches.length)} match` : ""}`)),
          h(
            "div",
            { class: "uc-pool-grid uc-persona-grid" },
            shown.map((p) => personaCard(p, pool, usage, handlers.onEdit)),
            query.trim() === "" ? h("button", { type: "button", class: "uc-pool-new-tile uc-persona-new", onClick: () => handlers.onNew() }, icon("person_add"), "New persona") : null,
          ),
          shown.length < matches.length ? h("button", { type: "button", class: "dialog-btn uc-pool-more-btn uc-show-more", onClick: () => { cardLimit += CARD_PAGE * 2; redraw(); } }, `Show ${formatCount(Math.min(CARD_PAGE * 2, matches.length - shown.length))} more of ${formatCount(matches.length - shown.length)}`) : null,
        ),
      ),
    );
  }

  return {
    nav,
    setShown: (shown) => nav.setShown(shown),
    /** The controller's redraw (nav and page) for the search and the paging buttons. */
    onRedraw(fn) {
      redraw = fn;
    },
    renderNav,
    renderPage,
    focusSearch: () => nav.focusSearch(),
  };
}
