// Use Cases tab — what the World pool's main column draws (CHR-1313; design `usecases-world`, `usecases-world-empty`): the constellation
// cards (`uc-constellation-card` pool / pool-generated / pool-warning), the entity and relationship type tables (`uc-pool-section` table,
// `uc-pool-row`) and the empty guide. Text always goes in through `h`. Every control that opens an editor carries `data-opens`, so a paused
// save (a world that could not be read) can mark them all in one pass.

import { h, icon } from "./usecases-dom.js";
import { avatar } from "./usecases-parts.js";
import { avatarOf, initials, plural } from "./usecases-data.js";
import { constellationMembers } from "./usecases-world-data.js";
import { entityAvatar } from "./usecases-world-parts.js";
import { hiddenNote } from "./usecases-orphans.js";
import { traitPill } from "./usecases-pool-shell.js";

const none = () => h("span", { class: "uc-muted" }, "None");

/** A pool's traits as chips: the dimension's name and the value's label; a dimension or value the pool lost shows as stored, amber. */
export function traitChips(traits, pool) {
  const entries = Object.entries(traits ?? {});
  if (entries.length === 0) return null;
  return entries.map(([dimensionId, valueId]) => {
    const dimension = pool.dimensionsById.get(dimensionId);
    const value = dimension?.values.find((v) => v.id === valueId);
    return value ? traitPill(dimension.name, value.label) : traitPill(dimension?.name ?? dimensionId, valueId, "warning");
  });
}

/** The face of a participant (a persona's round avatar, an entity's square one, an unknown id's marked one) and its name. */
export function memberOf(id, { world, pool }) {
  const persona = pool.personasById.get(id);
  if (persona) return { id, name: persona.name, art: avatar(avatarOf(id, pool.personasById), "sm", persona.name) };
  const entity = world.entities.find((e) => e.id === id);
  if (entity) return { id, name: entity.name, art: entityAvatar({ text: entity.avatar?.emoji || initials(entity.name) }, "sm", entity.name) };
  return { id, name: id, unknown: true, art: h("span", { class: "uc-avatar", dataset: { size: "sm", kind: "unknown", orphan: "participant" }, title: `${id} is neither a persona nor an entity` }, initials(id), hiddenNote("neither a persona nor an entity")) };
}

/** At most four faces, then one `+N` pill (CHR-1362, design `uc-avatar more-sm`); the members it hides are in its title. */
const MEMBER_FACES = 4;

/** `uc-constellation-card` (`pool`, `pool-generated`, `pool-warning`): name, id, traits, the members' faces with the counts, the warnings; the name opens the dialog. */
export function constellationCard(constellation, { world, pool, warnings, onEdit }) {
  const ids = constellationMembers(constellation);
  const members = ids.map((id) => memberOf(id, { world, pool }));
  const relationships = constellation.relationships ?? [];
  const chips = traitChips(constellation.traits, pool);
  return h(
    "article",
    { class: `uc-pool-card uc-cstc${constellation.generated ? " is-generated" : ""}${warnings.length > 0 ? " has-warning" : ""}`, dataset: { constellation: constellation.id } },
    h(
      "div",
      { class: "uc-pool-card-head" },
      h("span", { class: "uc-cstc-icon" }, icon("hub")),
      h("div", { class: "uc-pool-card-id" }, h("h3", { class: "uc-pool-card-name" }, h("button", { type: "button", class: "uc-persona-open", dataset: { opens: "" }, "aria-label": `Edit constellation ${constellation.name}`, onClick: () => onEdit(constellation.id) }, constellation.name)), h("span", { class: "uc-pool-card-role uc-mono" }, constellation.id)),
    ),
    h("div", { class: "uc-pool-traits" }, chips ?? traitPill("", "No traits, fits any dimension value", "any")),
    h(
      "div",
      { class: "uc-cstc-members" },
      h("span", { class: "uc-cstc-faces" }, members.slice(0, MEMBER_FACES).map((m) => m.art), members.length > MEMBER_FACES ? h("span", { class: "uc-cstc-more", title: members.slice(MEMBER_FACES).map((m) => m.name).join(", ") }, `+${members.length - MEMBER_FACES}`) : null),
      h("span", { class: "uc-cstc-summary" }, relationships.length === 0 ? "No relationships yet. Add who takes part." : `${plural(members.length, "member")}, ${plural(relationships.length, "relationship")}`),
    ),
    warnings.length > 0 ? h("p", { class: "uc-pool-card-warning", role: "note" }, icon("warning"), warnings.join(" ")) : null,
    h("div", { class: "uc-pool-card-usage" }, icon("stacks"), h("span", { class: "uc-pool-card-usage-text", dataset: { usage: constellation.id } }, " "), constellation.generated ? h("span", { class: "uc-pool-generated", title: "Generated from dimensions" }, icon("auto_awesome"), "Generated") : null),
  );
}

/** What the usage line of a card says for a count read by `list_use_cases { constellation }`; nothing while the read is open or failed. */
export const usageText = (count) => (count === null || count === undefined ? " " : count === 0 ? "Not used in any use case yet" : `In ${plural(count, "use case")}`);

/** One data object cell of an entity: the id, or the amber mark when the pool no longer has it (said only while the pool has data objects at all). */
function objectCell(entity, pool) {
  if (entity.object === undefined) return none();
  if (pool.objectsById?.size > 0 && !pool.objectsById.has(entity.object)) {
    return h("span", { class: "uc-orphan-note", dataset: { orphan: "entity_object" }, title: "This data object no longer exists" }, entity.object, icon("warning"), hiddenNote("this data object no longer exists"));
  }
  return entity.object;
}

/**
 * A real table: `th scope="col"` for the columns, a row header per entry, and a warning as a second row across the columns (`colspan`).
 * @param {{ label: string, columns: string[], rows: { id: string, cells: any[], warnings: string[], header: any }[] }} args
 */
function poolTable({ label, columns, rows }) {
  const body = rows.flatMap((row) => {
    const warnId = row.warnings.length > 0 ? `uc-ps-warn-${label.replaceAll(" ", "-").toLowerCase()}-${row.id}` : null;
    const main = h("tr", { class: `uc-pool-row${warnId ? " has-warning" : ""}`, dataset: { id: row.id } }, h("th", { scope: "row" }, row.header(warnId)), row.cells.map((cell, i) => h("td", { class: i === row.mono ? "uc-mono" : null, title: i === row.mono && typeof cell === "string" ? cell : null, dataset: i === row.cells.length - 1 ? { label: columns[columns.length - 1] } : null }, cell)));
    return warnId ? [main, h("tr", { class: "uc-pool-row is-warning-row", dataset: { warningFor: row.id } }, h("td", { colspan: String(columns.length), id: warnId }, icon("warning"), row.warnings.join(" ")))] : [main];
  });
  return h("div", { class: "uc-ps-table", role: "region", "aria-label": label, tabindex: "0" }, h("table", null, h("thead", null, h("tr", null, columns.map((c) => h("th", { scope: "col" }, c)))), h("tbody", null, body)));
}

const openName = (text, label, warnId, onClick) => h("button", { type: "button", class: "uc-link-row uc-ps-open", dataset: { opens: "" }, "aria-label": `Edit ${label} ${text}`, "aria-describedby": warnId, onClick }, text);

/** The Entities table: name (with its icon), type, id, traits, data object. */
export function entityTable(entities, { pool, warnings, onEdit }) {
  const rows = entities.map((e) => ({
    id: e.id,
    mono: 1,
    warnings: warnings.get(e.id) ?? [],
    header: (warnId) => h("span", { class: "uc-subject" }, entityAvatar({ text: e.avatar?.emoji || initials(e.name) }, "sm", e.name), openName(e.name, "entity", warnId, () => onEdit(e.id))),
    cells: [e.type ?? none(), e.id, h("span", { class: "uc-pool-traits" }, traitChips(e.traits, pool) ?? none()), h("span", { class: "uc-mono" }, objectCell(e, pool))],
  }));
  return poolTable({ label: "Entities", columns: ["Name", "Type", "ID", "Traits", "Data object"], rows });
}

/** The Relationship types table: label, inverse label (as stored, never derived), id, both ends share, data field. */
export function relationshipTypeTable(types, { pool, warnings, onEdit }) {
  const rows = types.map((t) => ({
    id: t.id,
    mono: 1,
    warnings: warnings.get(t.id) ?? [],
    header: (warnId) => openName(t.label, "relationship type", warnId, () => onEdit(t.id)),
    cells: [t.inverse_label ?? none(), t.id, (t.same_traits ?? []).length > 0 ? h("span", { class: "uc-pool-traits" }, t.same_traits.map((id) => traitPill("", pool.dimensionsById.get(id)?.name ?? id))) : none(), h("span", { class: "uc-mono" }, t.field ? `${t.field.object}.${t.field.name}` : none())],
  }));
  return poolTable({ label: "Relationship types", columns: ["Label", "Inverse label", "ID", "Both ends share", "Data field"], rows });
}

/** `uc-pool-section`: the heading with what it holds, the actions at its end, the body. */
export function poolSection({ id, title, meta, actions = [], body }) {
  return h("section", { class: "uc-ps", id, "aria-labelledby": `${id}-h` }, h("div", { class: "uc-ps-bar" }, h("h2", { class: "uc-ps-title", id: `${id}-h` }, title), h("span", { class: "uc-ps-meta" }, meta), h("span", { class: "uc-pool-spacer" }), h("span", { class: "uc-ps-actions" }, actions)), h("div", { class: "uc-ps-body" }, body));
}

/** The guide of an empty world (also the missing `world.json`, Use-Cases-Spec §11): the three steps in dependency order and the four create buttons. */
export function worldGuide({ onNewEntity, onNewRelationshipType, onNewConstellation, onGenerate }) {
  const button = (label, iconName, onClick, variant = "") => h("button", { type: "button", class: `dialog-btn${variant ? ` dialog-btn--${variant}` : ""}`, dataset: { opens: "" }, onClick }, icon(iconName), label);
  const step = (n, title, text, ...actions) => h("li", { class: "uc-guide-step" }, h("span", { class: "uc-guide-num", "aria-hidden": "true" }, String(n)), h("span", { class: "uc-guide-copy" }, h("b", null, title), h("span", null, text)), h("span", { class: "uc-guide-actions" }, actions));
  return h(
    "section",
    { class: "uc-world-guide", "aria-labelledby": "uc-world-guide-title" },
    h("div", { class: "uc-world-guide-head" }, h("span", { class: "uc-world-guide-icon" }, icon("public")), h("span", { class: "uc-world-guide-copy" }, h("h2", { id: "uc-world-guide-title" }, "Describe the world your use cases start in"), h("p", null, "The world is optional. Add it when a case depends on what exists before its first step: which project a designer works on, which AI tool the agent runs in. Use cases keep working without it."))),
    h(
      "ol",
      { class: "uc-world-guide-steps" },
      step(1, "Add entities", "The things that are not actors, such as a design project or an AI tool.", button("New entity", "add", onNewEntity)),
      step(2, "Name relationships", "How participants relate to each other, such as owns or designs.", button("New relationship type", "add", onNewRelationshipType)),
      step(3, "Group them into constellations", "Put personas and entities together by hand, or generate one per value of the dimensions that describe constellations.", button("Generate", "auto_awesome", onGenerate, "ghost"), button("New constellation", "add_circle", onNewConstellation, "confirm")),
    ),
  );
}
