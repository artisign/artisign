// Use Cases tab — the world model parts the storyboard shares (ADR-011): the constellation card, the starting-state table and the
// When line of a branch lane. Built from get_use_case bundles; warnings sit at their targets, never block, and Artisign never picks a branch.

import { h, icon } from "./usecases-dom.js";
import { avatar, diffBadge, traitChip } from "./usecases-parts.js";
import { conditionChip, conditionList, entityAvatar, participantChip, relationRow, warnLine } from "./usecases-world-parts.js";
import { participant, constellationMembers, relationLabel, stateSummary, warningLine, conditionParts, conditionValueText } from "./usecases-world-data.js";

const dimensionOf = (ctx, id) => (ctx.bundle.dimensions ?? []).find((d) => d.id === id) ?? ctx.pool.dimensionsById.get(id);

/** A participant's avatar at a size: round colour for a persona, square for an entity, the chip icon for the system. */
export function participantAvatar(p, size = "md") {
  if (p.kind === "entity") return entityAvatar(p.avatar, size, p.name);
  return avatar(p.avatar, size, p.name);
}

/** The constellation traits as `uc-trait-chip`s: "Household | Two parents". */
function traitChips(ctx, traits) {
  return Object.entries(traits ?? {}).map(([dimension, value]) => {
    const dim = dimensionOf(ctx, dimension);
    return traitChip(dim?.name ?? dimension, dim?.values.find((v) => v.id === value)?.label ?? value);
  });
}

// --- World -----------------------------------------------------------------------------------------------------

export function constellationCard(ctx, constellation, w) {
  const members = constellationMembers(constellation);
  const rels = (constellation.relationships ?? []).map((r) => {
    const from = participant(r.from, ctx);
    const to = participant(r.to, ctx);
    return relationRow({
      from: from.name,
      label: relationLabel(r.type, ctx.bundle),
      to: to.name,
      note: r.note,
      fromOrphan: from.kind === "unknown" || Boolean(ctx.orphans?.participants.has(r.from)),
      toOrphan: to.kind === "unknown" || Boolean(ctx.orphans?.participants.has(r.to)),
      typeOrphan: Boolean(ctx.orphans?.relationshipTypes.has(r.type)),
    });
  });
  return h(
    "article",
    { class: "uc-cst", dataset: { constellation: constellation.id } },
    h("header", { class: "uc-cst-head" }, h("h3", { class: "uc-cst-name" }, constellation.name), (traitsOf(constellation)).length > 0 ? h("span", { class: "uc-cst-traits" }, traitChips(ctx, constellation.traits)) : null),
    rels.length > 0 ? h("ul", { class: "uc-cst-rels", "aria-label": `Relationships in ${constellation.name}` }, rels) : h("p", { class: "uc-muted uc-cst-empty" }, "No relationships yet."),
    h("div", { class: "uc-cst-members" }, h("span", { class: "uc-muted" }, "Members"), members.map((id) => participantChip(participant(id, ctx), { missingObject: ctx.orphans?.entityObjects.get(id) ?? null }))),
    w.constellation.get(constellation.id)?.length ? h("div", { class: "uc-cst-warn" }, w.constellation.get(constellation.id).map((x) => warnLine(x.message))) : null,
  );
}

const traitsOf = (c) => Object.keys(c.traits ?? {});

export function unknownConstellationCard(id) {
  return h("article", { class: "uc-cst is-unknown", dataset: { constellation: id, orphan: "constellation" } }, h("span", { class: "uc-mono" }, id), warnLine("Not in the world pool. Create the constellation in World or remove it from this case."));
}

// --- Starting state -----------------------------------------------------------------------------------------------

function subjectCell(ctx, id, change, flagged, plain) {
  const p = participant(id, ctx);
  // The variant table draws names only (the design keeps the avatars to the base table).
  if (plain && p.kind !== "unknown") return h("span", { class: "uc-subject" }, change === "removed" ? h("s", null, p.name) : p.name);
  // An unknown id is a mono id; it carries the warning mark only where the warning itself is shown (a variant repeats no base warning).
  if (p.kind === "unknown") return h("span", { class: flagged ? "uc-subject is-unknown" : "uc-subject" }, flagged ? icon("warning") : null, h("span", { class: "uc-mono" }, id));
  const body = h("span", { class: "uc-subject" }, participantAvatar(p, "sm"), change === "removed" ? h("s", null, p.name) : p.name);
  return body;
}

/** The Starting state table (`uc-state-table`); with a variant an "Against base" column and its row markers. */
export function stateSection(ctx, { rows, w, variantSelected }) {
  if (rows.length === 0) return null;
  const summary = variantSelected ? stateSummary(rows) : "Values at the start of the case. artisign stores them, it never evaluates them.";
  const head = ["Subject", "Property", "Value", variantSelected ? "Against base" : null].filter(Boolean);
  const body = rows.map(({ entry, change, was }) => {
    const key = `${entry.subject}.${entry.property}`;
    const warnings = w.state.get(key) ?? [];
    const unknown = participant(entry.subject, ctx).kind === "unknown" && warnings.length > 0;
    // An unknown subject says it in the design's neutral words; other warnings keep the tool's message.
    const message = unknown ? `${entry.subject} is neither a persona nor an entity. Add it to the world or correct the id.` : warningLine(warnings);
    const value =
      change === "removed"
        ? h("span", null, "Unset · base was ", h("s", { class: "uc-mono" }, conditionValueText(entry.value)))
        : h("span", { class: "uc-mono" }, was ? [conditionValueText(entry.value), " ", h("s", { class: "uc-old" }, conditionValueText(was.value))] : conditionValueText(entry.value));
    const struck = (text) => (change === "removed" ? h("s", null, text) : text);
    return h(
      "tr",
      { class: unknown || warnings.length > 0 ? "has-warning" : "", dataset: { change: change ?? "", key } },
      h("th", { scope: "row" }, subjectCell(ctx, entry.subject, change, unknown, variantSelected)),
      h("td", { class: "uc-mono" }, struck(entry.property)),
      h("td", null, value, message ? h("span", { class: "uc-state-warn" }, message) : null),
      variantSelected ? h("td", { class: "uc-state-diff" }, change === "changed" ? diffBadge("changed") : change === "added" ? diffBadge("added") : change === "removed" ? diffBadge("removed") : diffBadge("base")) : null,
    );
  });
  return h(
    "section",
    { class: "uc-section", "aria-labelledby": "uc-state-h" },
    h("div", { class: "uc-h2-row" }, h("h2", { class: "uc-h2", id: "uc-state-h" }, "Starting state", h("span", { class: "uc-h2-meta" }, summary))),
    h("div", { class: "uc-state-wrap", role: "region", "aria-labelledby": "uc-state-h", tabindex: "0" }, h("table", { class: "uc-state", dataset: { variant: variantSelected ? "true" : "false" } }, h("thead", null, h("tr", null, head.map((text) => h("th", { scope: "col" }, text)))), h("tbody", null, body))),
    variantSelected ? h("p", { class: "uc-muted uc-state-note" }, "Warnings the base already has show on Base only.") : null,
  );
}

// --- Branch lanes -------------------------------------------------------------------------------------------------

/** The When line: conditions joined by "and"; a condition with a warning at its chip is underlined, with the message under the line. */
export function whenLine(branch, w, was) {
  const stateWarn = (c) => w.branchState.get(`${branch.id}/${c.subject}.${c.property}`);
  const messages = (branch.when ?? []).flatMap((c) => (stateWarn(c) ?? []).map((x) => x.message));
  const dropped = was ?? [];
  const sameKeyOnly = dropped.length === 1 && (branch.when ?? []).some((c) => c.subject === dropped[0].subject && c.property === dropped[0].property);
  return h(
    "div",
    { class: "uc-lane-when" },
    h("span", { class: "uc-muted" }, "When"),
    conditionList(branch.when ?? [], { warnings: stateWarn }),
    dropped.length > 0 ? (sameKeyOnly ? h("span", { class: "uc-lane-base" }, "base ", h("s", null, conditionParts(dropped[0]).value)) : h("span", { class: "uc-lane-base" }, "Base: ", dropped.map((c, i) => [i > 0 ? " and " : null, conditionChip(c, { struck: true })]))) : null,
    messages.map((m) => warnLine(m)),
  );
}
