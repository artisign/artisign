// Use Cases tab — the pool warnings of the World pool (CHR-1313): what is off about an entity, a relationship type or a constellation of
// world.json, worked out from what the preview already holds. The tools judge the same things when they write (src/usecases/world.ts); the
// preview reads no warnings of the pool, so it applies the same rules to the stored lists. Warnings sit on the entry and are counted in the
// nav card; they never block anything.

import { participantWarning } from "./usecases-world-edit.js";
import { participantName } from "./usecases-forms-rows.js";
import { constellationMembers } from "./usecases-world-data.js";

const endsOf = (pool, world = pool.world) => ({ personasById: pool.personasById ?? new Map(), entitiesById: new Map((world?.entities ?? []).map((e) => [e.id, e])) });

/**
 * Warnings of one relationship row of a constellation (never blocking): an end that is no participant, an end that relates to itself, a type the pool lacks.
 * `message` is what the dialog's row says, `brief` the same without the advice (what the card and the nav row say).
 * @returns {{ path: "from" | "to" | "type", message: string, brief: string }[]}
 */
export function relationshipWarnings(row, pool, typesById, ends = endsOf(pool)) {
  const warnings = [];
  for (const side of ["from", "to"]) {
    const text = participantWarning(row[side], ends).replace("or pick another subject.", "or pick a participant from the list.");
    if (text) warnings.push({ path: side, message: text, brief: `${row[side]} is neither a persona nor an entity.` });
  }
  if (row.from !== "" && row.from === row.to) {
    const brief = `${participantName(pool, row.from)} ${typesById.get(row.type)?.label ?? row.type} ${participantName(pool, row.to)}: both ends of a relationship are the same participant.`;
    warnings.push({ path: "to", message: `${brief} Pick another participant for To, or remove the row.`, brief });
  }
  if (row.type !== "" && !typesById.has(row.type)) {
    const brief = `${row.type} is not a relationship type of the world.`;
    warnings.push({ path: "type", message: `${brief} Create it in World or pick another one.`, brief });
  }
  return warnings;
}

/** A trait the pool cannot place: a dimension that is gone, or a value the dimension no longer has. */
function traitProblems(traits, pool) {
  const problems = [];
  for (const [dimensionId, valueId] of Object.entries(traits ?? {})) {
    const dimension = pool.dimensionsById?.get(dimensionId);
    if (!dimension) problems.push(`${dimensionId} is not a dimension of the pool.`);
    else if (!dimension.values.some((v) => v.id === valueId)) problems.push(`${dimension.name} has no value ${valueId}.`);
  }
  return problems;
}

/** The warnings of one entity: its traits, a data object the pool lost (only while the pool has data objects at all), no constellation naming it. */
export function entityWarnings(entity, pool, named) {
  const warnings = traitProblems(entity.traits, pool);
  if (entity.object !== undefined && pool.objectsById?.size > 0 && !pool.objectsById.has(entity.object)) warnings.push(`Its data object ${entity.object} no longer exists.`);
  if (!named.has(entity.id)) warnings.push("Not part of any constellation. Add it to one, or delete it.");
  return warnings;
}

/** The warnings of one relationship type: a shared dimension that is gone, a data field that does not exist or cannot hold a relationship. */
export function relationshipTypeWarnings(type, pool) {
  const warnings = (type.same_traits ?? []).filter((id) => !pool.dimensionsById?.has(id)).map((id) => `Both ends share ${id}, which is not a dimension of the pool.`);
  if (type.field === undefined || !(pool.objectsById?.size > 0)) return warnings;
  const object = pool.objectsById.get(type.field.object);
  if (!object) return [...warnings, `Its data field names the data object ${type.field.object}, which no longer exists.`];
  const field = object.fields.find((f) => f.name === type.field.name);
  if (!field) return [...warnings, `${type.field.name} is not a field of ${object.name ?? object.id}.`];
  if (field.type !== "ref" && field.type !== "list") return [...warnings, `${object.id}.${field.name} is a ${field.type} field. A relationship maps to a ref or list field.`];
  return warnings;
}

/** The warnings of one constellation: its traits, every relationship row, and a trait that differs from a member's. */
export function constellationWarnings(constellation, pool, world, typesById = new Map(world.relationship_types.map((t) => [t.id, t])), ends = endsOf(pool, world)) {
  const warnings = traitProblems(constellation.traits, pool);
  const seen = new Set();
  const traitsOf = (id) => pool.personasById?.get(id)?.traits ?? world.entities.find((e) => e.id === id)?.traits;
  for (const row of constellation.relationships ?? []) {
    for (const w of relationshipWarnings(row, pool, typesById, ends)) warnings.push(w.brief);
    const key = `${row.from}|${row.type}|${row.to}`;
    if (seen.has(key)) warnings.push(`${participantName(pool, row.from)} ${typesById.get(row.type)?.label ?? row.type} ${participantName(pool, row.to)} appears twice.`);
    seen.add(key);
    for (const dimensionId of typesById.get(row.type)?.same_traits ?? []) {
      const a = traitsOf(row.from)?.[dimensionId];
      const b = traitsOf(row.to)?.[dimensionId];
      if (a !== undefined && b !== undefined && a !== b) warnings.push(`${participantName(pool, row.from)} and ${participantName(pool, row.to)} differ on ${pool.dimensionsById?.get(dimensionId)?.name ?? dimensionId}, which ${typesById.get(row.type).label} requires to agree.`);
    }
  }
  for (const member of constellationMembers(constellation)) {
    for (const [dimensionId, valueId] of Object.entries(constellation.traits ?? {})) {
      const value = traitsOf(member)?.[dimensionId];
      if (value !== undefined && value !== valueId) warnings.push(`${participantName(pool, member)} has ${pool.dimensionsById?.get(dimensionId)?.name ?? dimensionId} ${value}, the constellation ${valueId}.`);
    }
  }
  return warnings;
}

/**
 * Every entry's warnings: { entities, relationship_types, constellations } as Maps from id to a list of messages (an entry without a warning is not in its map).
 * @returns {{ entities: Map<string, string[]>, relationship_types: Map<string, string[]>, constellations: Map<string, string[]> }}
 */
export function worldWarnings(world, pool) {
  const collect = (list, judge) => new Map(list.map((entry) => [entry.id, judge(entry)]).filter(([, found]) => found.length > 0));
  const named = new Set(world.constellations.flatMap(constellationMembers));
  const typesById = new Map(world.relationship_types.map((t) => [t.id, t]));
  const ends = endsOf(pool, world);
  return {
    entities: collect(world.entities, (e) => entityWarnings(e, pool, named)),
    relationship_types: collect(world.relationship_types, (t) => relationshipTypeWarnings(t, pool)),
    constellations: collect(world.constellations, (c) => constellationWarnings(c, pool, world, typesById, ends)),
  };
}
