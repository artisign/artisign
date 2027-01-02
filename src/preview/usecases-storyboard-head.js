// Use Cases tab — the head of the storyboard (design: uc-case-header, uc-brief-cell, the More menu and the world panel of
// usecases-storyboard / -more / -world): crumb, title, status, tags and the actions, the brief band (Who, When, Goal, World),
// and the world panel the World cell toggles. Read only: Edit, Copy id, Delete and Open in World are handlers of the controller.

import { h, icon, patchChildren, patchNode } from "./usecases-dom.js";
import { menuButton } from "./usecases-menu-button.js";
import { variantMenu } from "./usecases-variant-menu.js";
import { changeBadge } from "./usecases-storyboard-diff.js";
import { avatar, statusBadge } from "./usecases-parts.js";
import { actorKind, conditionList, timeChip, warnLine } from "./usecases-world-parts.js";
import { actorMissing, hiddenNote } from "./usecases-orphans.js";
import { participant, triggerObject, stateRows, warningLine } from "./usecases-world-data.js";
import { constellationCard, unknownConstellationCard, participantAvatar, stateSection } from "./usecases-world-view.js";
import { avatarOf, actorName, triggerText, plural, frequencyLabel } from "./usecases-data.js";
import { validationChip, severityMarks } from "./usecases-validation.js";

export const WORLD_PANEL_ID = "sb-world-panel";

// --- The More menu ----------------------------------------------------------------------------------------------

/** The More menu: a menu button (usecases-menu-button.js) with Copy id and Delete use case. @returns {DocumentFragment} */
export function moreMenu({ useCaseId, onCopyId, onDelete }) {
  const item = (label, iconName, extra) => h("button", { type: "button", class: `sb-menu-item${extra.danger ? " is-danger" : ""}`, ...extra.props }, icon(iconName), h("span", { class: "sb-menu-label" }, label), extra.hint ? h("span", { class: "sb-menu-hint", "aria-hidden": "true" }, extra.hint) : null);
  const menu = menuButton({
    triggerId: "sb-more-trigger",
    menuId: "sb-more-menu",
    triggerProps: { class: "chrome-icon-btn sb-more", "aria-label": "More actions", title: "More actions" },
    triggerChildren: icon("more_horiz"),
    panelClass: "sb-menu",
    itemsClass: "sb-menu-items",
    items: [item("Copy id", "content_copy", { hint: useCaseId, props: { onClick: () => run(onCopyId) } }), h("hr", { class: "sb-menu-sep" }), item("Delete use case", "delete", { danger: true, props: { onClick: () => run(onDelete) } })],
  });
  function run(action) {
    menu.close();
    action();
  }
  return menu.fragment;
}

// --- The header ---------------------------------------------------------------------------------------------------

/** "board / mapping": the case's group path, "No group" without one. */
function crumb(group) {
  const path = (group ?? "").split("/").filter(Boolean);
  return h("span", { class: "sb-crumb" }, icon("folder_open"), path.length === 0 ? h("span", { class: "uc-muted" }, "No group") : path.flatMap((segment, i) => [i > 0 ? h("span", { class: "sb-crumb-sep", "aria-hidden": "true" }, "/") : null, h("span", null, segment)]));
}

/** What the world panel holds: the case's constellations (known ones as cards, unknown ones dashed amber) and the warnings that sit on the case itself. */
export function worldFacts(ctx, w) {
  const useCase = ctx.bundle.use_case;
  const ids = useCase.constellations ?? [];
  const byId = new Map((ctx.bundle.constellations ?? []).map((c) => [c.id, c]));
  const known = ids.filter((id) => byId.has(id));
  const rows = stateRows({ state: useCase.state ?? [], variantSelected: false });
  const warnings = [...w.case, ...[...w.constellation.values()].flat(), ...[...w.state.values()].flat()];
  return { ids, byId, known, unknown: ids.length - known.length, rows, caseWarnings: w.case, count: warnings.length + (ids.length - known.length) };
}

const findingsButton = (counts, onClick) => h("button", { type: "button", class: "sb-findings", id: "sb-findings", dataset: { action: "open-findings" }, title: "Open the findings of this use case", onClick }, severityMarks(counts, { words: true }));

/** New marks on a header that stays: the state and the findings change in place, so focus, menus and the world panel are left alone. */
export function markHeader(root, { marks, handlers }) {
  const chips = root.querySelector(".sb-chips");
  if (!chips) return;
  const old = chips.querySelector(".an-validation");
  const chip = marks?.status ? validationChip(marks.status) : null;
  if (!chip) old?.remove();
  else if (old) patchNode(old, chip);
  else chips.firstElementChild.after(chip); // after the status badge
  const button = chips.querySelector("#sb-findings");
  if (!marks?.findings) button?.remove();
  else if (button) patchChildren(button, severityMarks(marks.findings, { words: true }));
  else (chips.querySelector(".an-validation") ?? chips.firstElementChild).after(findingsButton(marks.findings, handlers.onOpenFindings));
}

/**
 * @param {Record<string, any>} ctx the storyboard's context
 * @param {{ worldOpen: boolean, facts: ReturnType<typeof worldFacts>, onToggleWorld: () => void }} state
 */
export function buildHeader(ctx, w, { worldOpen, facts, onToggleWorld }) {
  const { bundle, handlers } = ctx;
  const useCase = bundle.use_case;
  const warningsText = facts.count > 0 ? `${plural(facts.count, "warning")}` : "";
  const head = h(
    "header",
    { class: "sb-head", id: "sb-head" },
    h(
      "div",
      { class: "sb-head-row" },
      crumb(useCase.group),
      h("span", { class: "sb-crumb-sep sb-crumb-sep-title", "aria-hidden": "true" }, "/"),
      h("h1", { class: "sb-title" }, useCase.title),
      h(
        "span",
        { class: "sb-chips" },
        statusBadge(useCase.status),
        ctx.marks?.status ? validationChip(ctx.marks.status) : null,
        ctx.marks?.findings ? findingsButton(ctx.marks.findings, handlers.onOpenFindings) : null,
        (useCase.tags ?? []).map((tag) => h("span", { class: "uc-chip" }, tag)),
        facts.count > 0 ? h("button", { type: "button", class: "sb-warn-chip", "aria-controls": WORLD_PANEL_ID, "aria-expanded": String(worldOpen), title: "Open the world panel", onClick: onToggleWorld }, icon("warning"), warningsText) : null,
      ),
      h(
        "span",
        { class: "sb-actions" },
        variantMenu(ctx),
        h("button", { type: "button", class: "chrome-btn", id: "sb-edit", onClick: handlers.onEdit, "aria-disabled": ctx.paused ? "true" : null, title: ctx.paused || null }, icon("edit"), "Edit"),
        moreMenu({ useCaseId: useCase.id, onCopyId: handlers.onCopyId, onDelete: handlers.onDelete }),
      ),
    ),
    h("div", { class: "sb-band" }, whoCell(ctx), whenCell(ctx, w), goalCell(ctx), worldCell(ctx, facts, { worldOpen, onToggleWorld })),
  );
  return head;
}

// --- The brief band -----------------------------------------------------------------------------------------------

/** `uc-brief-cell`; `extra.changed`: the variant overrides this part (blue edge and a Changed badge before any trailing icon). */
function cell(kind, iconName, label, body, extra = {}) {
  const props = { class: `sb-cell${extra.button ? " sb-cell-button" : ""}`, id: `sb-cell-${kind}`, dataset: { cell: kind, ...(extra.changed ? { change: "changed" } : {}) }, ...(extra.props ?? {}) };
  const badge = extra.changed ? [h("span", { class: "sb-cell-spacer" }), changeBadge("changed")] : null;
  // The World cell's own trailing part starts with the spacer: the badge goes right after it.
  const trailing = extra.trailing && badge ? [extra.trailing[0], badge[1], ...extra.trailing.slice(1)] : (extra.trailing ?? badge);
  return h(extra.button ? "button" : "section", extra.button ? { ...props, type: "button" } : props, h(extra.button ? "span" : "h3", { class: "sb-cell-label" }, icon(iconName), label, trailing), h(extra.button ? "span" : "div", { class: "sb-cell-body" }, body));
}

/** Who: every persona the case names or plays, with avatar and role. */
function whoCell(ctx) {
  const { pool, bundle } = ctx;
  const useCase = bundle.use_case;
  const actors = new Set((useCase.steps ?? []).map((s) => s.actor));
  const ids = [...new Set([...(useCase.personas ?? []), ...actors])].filter((id) => id !== "system");
  const body =
    ids.length === 0
      ? h("span", { class: "uc-muted" }, "No personas yet")
      : h(
          "span",
          { class: "sb-who" },
          ids.map((id) => {
            const persona = pool.personasById.get(id);
            const orphan = Boolean(ctx.orphans?.personas.has(id));
            return h(
              "span",
              { class: orphan ? "sb-person is-orphan" : "sb-person", dataset: { persona: id, ...(orphan ? { orphan: "persona" } : {}) } },
              avatar(avatarOf(id, pool.personasById), "sm", actorName(id, pool.personasById)),
              h("b", { class: "sb-person-name" }, actorName(id, pool.personasById)),
              persona ? actorKind(persona.kind) : null,
              persona?.role ? h("span", { class: "sb-person-role" }, persona.role) : null,
              orphan ? h("span", { class: "uc-orphan-note" }, icon("warning"), "Missing from the persona pool") : null,
            );
          }),
        );
  return cell("who", "group", "Who", body, { changed: ctx.diff?.overridden.has("who") });
}

/** When: the trigger line with its actor and `via`, or the state conditions and the date; the trigger's warnings sit under it. */
function whenCell(ctx, w) {
  const t = triggerObject(ctx.bundle.use_case.trigger);
  const text = triggerText(ctx.bundle.use_case.trigger);
  const kids = [];
  if (t.actor !== undefined) {
    const p = participant(t.actor, ctx);
    const missing = actorMissing(ctx, t.actor);
    kids.push(h("span", { class: missing ? "sb-trigger-actor is-orphan" : "sb-trigger-actor", dataset: missing ? { orphan: "actor" } : {} }, participantAvatar(p, "sm"), h("b", { class: "sb-person-name" }, p.name), p.kind === "persona" ? actorKind(p.persona?.kind) : null, missing ? [icon("warning"), hiddenNote("missing from the persona pool")] : null));
  } else if ((t.state ?? []).length > 0 || t.at !== undefined) {
    kids.push(h("span", { class: "sb-trigger-conds" }, conditionList(t.state ?? [], { warnings: (c) => w.triggerState.get(`${c.subject}.${c.property}`) }), t.at !== undefined ? timeChip(t.at) : null));
  }
  if (text) kids.push(h("span", { class: "sb-trigger-text" }, text));
  else if (kids.length === 0) kids.push(h("span", { class: "uc-muted" }, "—"));
  if (t.via !== undefined) kids.push(h("span", { class: "uc-chip sb-via" }, `via ${t.via}`));
  const { frequency } = ctx.bundle.use_case;
  if (frequency) kids.push(h("span", { class: "uc-chip sb-frequency" }, frequencyLabel(frequency)));
  const lines = [warningLine(w.trigger), ...[...w.triggerState.values()].flat().map((x) => x.message)].filter(Boolean);
  return cell("when", "bolt", "When", [h("span", { class: "sb-trigger" }, kids), lines.map((line) => warnLine(line))], { changed: ctx.diff?.overridden.has("when") });
}

function goalCell(ctx) {
  const goal = ctx.bundle.use_case.goal;
  return cell("goal", "flag", "Goal", goal || h("span", { class: "uc-muted" }, "—"), { changed: ctx.diff?.overridden.has("goal") });
}

/** World: the constellation summary; a button that toggles the world panel when the case has a world to show (constellations or a starting state). */
function worldCell(ctx, facts, { worldOpen, onToggleWorld }) {
  const { ids, byId, known, unknown, rows } = facts;
  const changed = ctx.diff?.overridden.has("world");
  if (ids.length === 0 && rows.length === 0) return cell("world", "public", "World", h("span", { class: "uc-muted" }, "No constellations"), { changed });
  const parts = [];
  if (ids.length === 1 && known.length === 1) parts.push(byId.get(known[0]).name);
  else if (ids.length > 0) parts.push(plural(ids.length, "constellation"));
  if (unknown > 0) parts.push(`${unknown} not in the pool`);
  if (ids.length === 0) parts.push(plural(rows.length, "starting value"));
  return cell("world", "public", "World", parts.join(", "), { changed, button: true, trailing: [h("span", { class: "sb-cell-spacer" }), icon(worldOpen ? "expand_less" : "expand_more")], props: { "aria-expanded": String(worldOpen), "aria-controls": WORLD_PANEL_ID, onClick: onToggleWorld } });
}

// --- The world panel ----------------------------------------------------------------------------------------------

/** The non-modal panel under the header: the World card(s), the Starting state, the world warnings and the constellations the pool does not know. */
export function buildWorldPanel(ctx, w, facts, { onClose }) {
  const { ids, byId, caseWarnings, rows } = facts;
  const { handlers } = ctx;
  const sub = ids.length > 0 ? `${plural(ids.length, "constellation")}, the case holds ${ids.length === 1 ? "in it" : "in any of them"}` : "No constellation, only a starting state";
  const state = stateSection(ctx, { rows, w, variantSelected: false });
  const panel = h(
    "section",
    { id: WORLD_PANEL_ID, class: "sb-world", role: "dialog", "aria-labelledby": "sb-world-title" },
    h(
      "div",
      { class: "sb-world-head" },
      h("h2", { class: "sb-world-title", id: "sb-world-title" }, "World"),
      h("span", { class: "sb-world-sub" }, sub),
      handlers.onOpenWorld ? h("button", { type: "button", class: "chrome-btn chrome-btn--ghost chrome-btn--compact", id: "sb-world-open", onClick: handlers.onOpenWorld }, "Open in World") : null,
      h("button", { type: "button", class: "chrome-icon-btn chrome-icon-btn--sm", id: "sb-world-close", "aria-label": "Close World", title: "Close", onClick: onClose }, icon("close")),
    ),
    caseWarnings.length > 0 ? h("div", { class: "uc-case-warnings" }, caseWarnings.map((x) => warnLine(x.message))) : null,
    ids.length > 0 ? h("div", { class: "sb-world-grid" }, ids.map((id) => (byId.has(id) ? constellationCard(ctx, byId.get(id), w) : unknownConstellationCard(id)))) : null,
    state,
  );
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
    }
  });
  return panel;
}
