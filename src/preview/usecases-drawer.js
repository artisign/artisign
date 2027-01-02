// Use Cases tab — the step drawer (CHR-1303, design chr-1301: usecases-storyboard-drawer, -long-flow-drawer, -stale; components
// `uc-step-drawer`, `uc-drawer-section`). A non-modal <dialog> opened with show(), drawn into the right slot's section
// (`#step-drawer-panel`, tool-panels.js id `drawer`): "Step N of M" with pin / expand / close, the actor, the action, the step's screen
// as a large live render, its target chips with Open screen, then the sections (mapping attention, branches at this step, the state when
// the step runs, the data change, the inputs and outputs of the case) and Previous / Next at the foot. Read only: the controller owns
// the writes (Pick new target, Leave unmapped) and the selection.
//
// The render carries the element marker (CHR-1306): the ring of an element target, in the design's `large` size here.

import { h, icon, fill, patchNode } from "./usecases-dom.js";
import { targetChip } from "./usecases-parts.js";
import { changeBadge, badgeKind } from "./usecases-storyboard-diff.js";
import { participantAvatar } from "./usecases-world-view.js";
import { participant, lanesAtStep, numberBranches, KIND_ICONS, conditionValueText } from "./usecases-world-data.js";
import { mappingFor, stepScope, formatValue, ioChangedKeys } from "./usecases-data.js";
import { mappingNote } from "./usecases-world-parts.js";
import { createShotLoader, noShot, SHOT_SIZES } from "./usecases-shot.js";
import { validationChip } from "./usecases-validation.js";
import { staleText, lastResultText } from "./usecases-validation-data.js";
import { timeAgo } from "./workspace-list.js";
import { flowOrder, positionText, neighbours, stateAtStep, dataChanges } from "./usecases-drawer-data.js";

/** The widest the expanded drawer gets, and the room it leaves left of it (tool bar and margins), in CSS px. Mirrored in usecases-drawer.css. */
const EXPANDED_MAX = 1000;
const EXPANDED_ROOM = 100;
const PADDING_X = 40;

/** The role / kind line under the actor's name. */
function actorLine(p) {
  if (p.kind === "system") return "The app";
  if (p.kind === "persona") return [p.persona?.role, KIND_ICONS[p.persona?.kind]?.label].filter(Boolean).join(" · ");
  if (p.kind === "entity") return p.type || "Entity";
  return "Not in the world";
}

/** How many example fields an Inputs / Outputs row names before "+N more". */
const IO_CHIPS = 4;

/**
 * @param {{
 *   host: HTMLElement,
 *   fetchRender: (screen: string, project: string) => Promise<any>,
 *   handlers: {
 *     onClose: () => void,
 *     onStep: (stepId: string) => void,
 *     onOpenScreen: (screen: string, node: string | null) => void,
 *     onPickTarget: (stepId: string) => void,
 *     onUnmap: (stepId: string) => void,
 *   },
 * }} options `host` is the section the drawer lives in.
 */
export function createStepDrawer({ host, fetchRender, handlers }) {
  const dialog = /** @type {HTMLDialogElement} */ (h("dialog", { class: "sd", id: "step-drawer", "aria-labelledby": "sd-action" }));
  host.append(dialog);
  let pinned = false;
  let expanded = false;
  let loader = null;
  let last = null; // the arguments of the last show(), for a redraw when pin / expand change

  const isOpen = () => dialog.hasAttribute("open");

  function shotDims() {
    if (!expanded) return SHOT_SIZES.drawer;
    const width = Math.max(SHOT_SIZES.drawer.width, Math.min(EXPANDED_MAX, window.innerWidth - EXPANDED_ROOM) - PADDING_X);
    return { width, height: Math.min(Math.round((width * SHOT_SIZES.drawer.height) / SHOT_SIZES.drawer.width), Math.round(window.innerHeight * 0.55)) };
  }

  const control = (key, iconName, label, props = {}) => h("button", { type: "button", class: "chrome-icon-btn chrome-icon-btn--sm", dataset: { sd: key }, "aria-label": label, title: label, ...props }, icon(iconName));

  function section(id, title, ...content) {
    return h("section", { class: "sd-section", id: `sd-${id}`, "aria-labelledby": `sd-${id}-h` }, h("h3", { class: "sd-section-title", id: `sd-${id}-h` }, title), h("div", { class: "sd-section-body" }, content));
  }
  const none = (text) => h("p", { class: "sd-none" }, text);
  const chip = (text, hit = false) => h("span", { class: hit ? "sb-hit" : "uc-chip sd-chip" }, text);

  // --- Sections ------------------------------------------------------------------------------------------------

  /** Stale or unstable mapping: the design's warning with the two writes of the old mapping view. */
  function attention(ctx, step, found) {
    const scope = stepScope(step, found?.mapping);
    const unstable = Boolean(found?.mapping?.unstable) && scope !== "stale";
    if (scope !== "stale" && !unstable) return null;
    let text;
    if (unstable) text = mappingNote(step, found.mapping, found.screen)?.textContent ?? "";
    else if (found?.screen.exists === false) text = `The screen ${step.target.screen} is not in this project. Pick a new target, or leave the step unmapped.`;
    else text = `The element ${step.target.node} is no longer on ${step.target.screen}. Pick a new target, or leave the step unmapped.`;
    return section(
      "attention",
      "Mapping needs attention",
      h("p", { class: "sd-warn" }, text),
      h(
        "div",
        { class: "sd-actions" },
        h("button", { type: "button", class: "chrome-btn chrome-btn--primary", dataset: { sd: "pick" }, onClick: () => handlers.onPickTarget(step.id) }, icon("ads_click"), "Pick new target"),
        h("button", { type: "button", class: "chrome-btn chrome-btn--ghost", dataset: { sd: "unmap" }, onClick: () => handlers.onUnmap(step.id) }, icon("link_off"), "Leave unmapped"),
      ),
    );
  }

  /** The branches that fork at this step or rejoin it, and the branch this step is in. */
  function branches(ctx, item) {
    const useCase = ctx.bundle.use_case;
    const numbered = numberBranches(useCase);
    const row = (entry, text) => h("p", { class: "sd-branch", dataset: { branch: entry.branch.id } }, h("span", { class: "sb-branch-chip" }, icon("call_split"), entry.label), h("span", { class: "sd-branch-title" }, entry.branch.title), h("span", { class: "sd-tertiary" }, text));
    const rows = [];
    if (item.branch) rows.push(row(item.branch, "this step is in this branch"));
    else {
      for (const entry of lanesAtStep(numbered, item.step.id)) rows.push(row(entry, "forks here"));
      for (const entry of numbered.filter((e) => e.branch.rejoin === item.step.id)) rows.push(row(entry, "rejoins here"));
    }
    if (item.branch && item.branch.branch.rejoin !== undefined) {
      const lane = item.branch.branch.steps ?? [];
      const target = (useCase.steps ?? []).findIndex((s) => s.id === item.branch.branch.rejoin);
      if (lane[lane.length - 1]?.id === item.step.id && target >= 0) rows.push(h("p", { class: "sd-tertiary" }, `Then continues at step ${target + 1}.`));
    }
    return section("branches", "Branches at this step", rows.length > 0 ? rows : none("No branch forks or rejoins here."));
  }

  /** "State when this step runs": the starting state plus what earlier steps set, each value with the step that set it. */
  function state(ctx, step) {
    const useCase = ctx.bundle.use_case;
    const { start, objects, path } = stateAtStep(useCase, step.id);
    const rows = [];
    for (const entry of start) {
      const p = participant(entry.subject, ctx);
      rows.push(h("div", { class: "sd-row", dataset: { kind: "start" } }, icon("flag", "sd-row-icon"), h("span", { class: "sd-row-name" }, p.name), chip(`${entry.property}: ${conditionValueText(entry.value)}`), h("span", { class: "sd-tertiary" }, "at the start")));
    }
    for (const { object, fields } of objects) {
      const name = ctx.pool.objectsById.get(object)?.name ?? object;
      rows.push(
        h(
          "div",
          { class: "sd-row", dataset: { kind: "object", object } },
          icon("database", "sd-row-icon"),
          h("span", { class: "sd-row-name" }, name),
          fields.map((f) => h("span", { class: "sd-set" }, chip(`${f.key}: ${formatValue(f.value)}`, true), h("span", { class: "sd-tertiary" }, `set in step ${f.number}`))),
        ),
      );
    }
    return section("state", "State when this step runs", path ? h("p", { class: "sd-tertiary sd-path" }, path) : null, rows.length > 0 ? rows : none("Nothing is set before this step."));
  }

  /** "Data change": this step's data as before → after. */
  function change(ctx, step) {
    const changes = dataChanges(step);
    if (changes.length === 0) return section("change", "Data change", none("None in this step."));
    return section(
      "change",
      "Data change",
      changes.map(({ object, fields }) =>
        h(
          "div",
          { class: "sd-change", dataset: { object } },
          h("span", { class: "sd-row" }, icon("database", "sd-row-icon"), h("span", { class: "sd-row-name" }, ctx.pool.objectsById.get(object)?.name ?? object)),
          fields.map((f) => h("span", { class: "sd-field", dataset: { key: f.key } }, h("span", { class: "sd-field-key" }, f.key), h("span", { class: "sb-pill", dataset: { side: "before" } }, f.had ? formatValue(f.before) : "—"), icon("arrow_forward", "sd-arrow"), h("span", { class: "sb-pill", dataset: { side: "after" } }, formatValue(f.after)))),
        ),
      ),
    );
  }

  /** "Inputs and outputs of the case": the example values a coding agent can test against. */
  function io(ctx) {
    const useCase = ctx.bundle.use_case;
    const inputs = useCase.inputs ?? [];
    const outputs = useCase.outputs ?? [];
    if (inputs.length === 0 && outputs.length === 0) return null;
    const row = (item, kind) => {
      const name = ctx.pool.objectsById.get(item.object)?.name ?? item.object;
      const side = kind === "input" ? (item.source ? `from ${item.source}` : "") : item.target ? `to ${item.target}` : "";
      const entries = Object.entries(item.example ?? {});
      const hit = kind === "output" ? ioChangedKeys(item, inputs) : new Set();
      return h(
        "div",
        { class: "sd-io", dataset: { kind, object: item.object } },
        h("span", { class: "sd-row" }, icon(kind === "input" ? "login" : "logout", "sd-row-icon"), h("span", { class: "sd-row-name" }, name), side ? h("span", { class: "sd-tertiary" }, side) : null),
        h("span", { class: "sd-chips" }, entries.slice(0, IO_CHIPS).map(([key, value]) => chip(`${key}: ${formatValue(value)}`, hit.has(key))), entries.length > IO_CHIPS ? h("span", { class: "sd-tertiary" }, `+${entries.length - IO_CHIPS} more`) : null),
      );
    };
    return section("io", "Inputs and outputs of the case", inputs.map((i) => row(i, "input")), outputs.map((o) => row(o, "output")));
  }

  /** "Checked in the app": the last recorded result of this step. Its texts go in as text; `capture` is no link. */
  /** What the "Checked in the app" section is drawn from. */
  const resultOf = (ctx, stepId) => JSON.stringify(ctx.marks?.steps ? (ctx.marks.steps[stepId] ?? {}) : null);
  let drawnResult = "";

  /** New marks: only a changed result of the step on show redraws, and only its own section; the rest of the drawer stays. */
  function mark(ctx) {
    if (!isOpen() || !last || resultOf(ctx, last.stepId) === drawnResult) return;
    const item = flowOrder(ctx.bundle.use_case).find((x) => x.step.id === last.stepId);
    if (!item) return;
    last = { ctx, stepId: last.stepId };
    drawnResult = resultOf(ctx, last.stepId);
    const old = dialog.querySelector('[data-section="validation"]');
    const next = checked(ctx, item.step);
    if (!next) old?.remove();
    else if (old) patchNode(old, next); // the note that did not change stays, with what is selected in it
    else dialog.querySelector(".sd-body")?.prepend(next);
  }

  function checked(ctx, step) {
    if (!ctx.marks?.steps) return null;
    const { status = "open", stale, last } = ctx.marks.steps[step.id] ?? {};
    const box = (...content) => {
      const el = section("validation", "Checked in the app", content);
      el.dataset.section = "validation";
      return el;
    };
    if (status === "open" || !last) return box(none("Not checked in the app yet."));
    const who = [`by ${last.by}`, timeAgo(last.at, Date.now()), last.app_version ? `app version ${last.app_version}` : null].filter(Boolean).join(", ");
    const head =
      status === "stale"
        ? [
            h("p", { class: "sd-check" }, validationChip(status), h("span", null, staleText(stale ?? ["step"], step.target?.screen))),
            h("p", { class: "sd-tertiary" }, [lastResultText(last.result), `${who.charAt(0).toUpperCase()}${who.slice(1)}`].filter(Boolean).join(" ")),
          ]
        : h("p", { class: "sd-check" }, validationChip(status), h("span", { class: "sd-tertiary" }, who));
    return box(head, last.note ? h("p", { class: "sd-note" }, last.note) : null, last.capture ? h("p", { class: "sd-tertiary" }, h("code", { class: "sd-capture" }, `Capture ${last.capture}`)) : null);
  }

  // --- The drawer ----------------------------------------------------------------------------------------------

  function media(ctx, step, found, scope) {
    const dims = shotDims();
    if (!step.target) {
      const empty = noShot(step, ctx.pool.objectsById, { size: "card" });
      empty.style.width = `${dims.width}px`;
      empty.style.height = `${dims.height}px`;
      empty.dataset.size = "drawer";
      return empty;
    }
    return loader.build({ screen: step.target.screen, node: step.target.node, scope, unstable: Boolean(found?.mapping?.unstable), exists: found?.screen.exists !== false, size: "drawer", dims, label: `${step.target.screen}${step.target.node ? `, ${step.target.node}` : ""}` });
  }

  /** Target chips: the screen, the element (or "Whole screen") and Open screen. */
  function target(ctx, step, found, scope) {
    if (!step.target) return h("span", { class: "sd-tertiary" }, "Not mapped to a screen");
    const missingScreen = found?.screen.exists === false;
    const screenChip = targetChip(missingScreen ? "stale" : "screen", step.target.screen);
    const node = step.target.node;
    const scopeChip = node ? h("span", { class: "uc-target sd-element", dataset: { scope: scope === "stale" ? "stale" : "element" } }, h("span", { class: "uc-target-badge" }, icon(scope === "stale" ? "link_off" : "ads_click"), scope === "stale" ? "Stale" : "Element"), h("span", { class: "uc-target-label" }, h("span", { class: "uc-target-node" }, node))) : h("span", { class: "uc-scope-chip", id: "sd-scope" }, "Whole screen");
    return [screenChip, scopeChip, h("span", { class: "sd-spacer" }), h("button", { type: "button", class: "chrome-btn chrome-btn--primary", dataset: { sd: "open" }, disabled: missingScreen, onClick: () => handlers.onOpenScreen(step.target.screen, node ?? null) }, "Open screen")];
  }

  /**
   * Draws the drawer for one step and opens it (show()). A redraw of the same drawer keeps the keyboard where it was.
   * @param {Record<string, any>} ctx the controller's detail context plus `project`
   * @param {string} stepId
   */
  function show(ctx, stepId) {
    const useCase = ctx.bundle.use_case;
    const order = flowOrder(useCase);
    const item = order.find((x) => x.step.id === stepId);
    if (!item) return hide();
    last = { ctx, stepId };
    drawnResult = resultOf(ctx, stepId);
    const step = item.step;
    const kept = dialog.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement).dataset?.sd : null;
    const scrolled = dialog.dataset.step === stepId ? (dialog.querySelector(".sd-scroll")?.scrollTop ?? 0) : 0; // a redraw of the same step keeps its place
    loader?.dispose();
    loader = createShotLoader({ project: ctx.project, fetchRender });

    const found = mappingFor(ctx.bundle, step.id);
    const scope = stepScope(step, found?.mapping);
    const p = participant(step.actor, ctx);
    const { prev, next } = neighbours(order, stepId);
    dialog.dataset.step = stepId;
    dialog.dataset.expanded = String(expanded);
    dialog.dataset.pinned = String(pinned);
    fill(
      dialog,
      h(
        "div",
        { class: "sd-head" },
        h("span", { class: "sd-pos", id: "sd-pos", "aria-live": "polite" }, positionText(item, useCase)),
        control("pin", "push_pin", "Keep the drawer open across use cases", { "aria-pressed": String(pinned) }),
        control("expand", expanded ? "close_fullscreen" : "open_in_full", expanded ? "Back to the side panel width" : "Open full width", { "aria-pressed": String(expanded) }),
        control("close", "close", "Close step details"),
      ),
      // Everything between the head and Previous / Next scrolls together: a short window never hides a section, the foot stays.
      h(
        "div",
        { class: "sd-scroll" },
        h("div", { class: "sd-actor" }, participantAvatar(p, "lg"), h("span", { class: "sd-actor-text" }, h("b", null, p.name), h("span", { class: "sd-tertiary" }, actorLine(p) + (step.via ? ` · via ${step.via}` : ""))), ctx.variantId && ctx.bundle.variant?.id === ctx.variantId && badgeKind(step.change) ? [h("span", { class: "sb-spacer" }), changeBadge(badgeKind(step.change))] : null),
        h("h2", { class: "sd-action", id: "sd-action" }, step.action),
        h("div", { class: "sd-media" }, media(ctx, step, found, scope)),
        h("div", { class: "sd-target" }, target(ctx, step, found, scope)),
        h("div", { class: "sd-rule" }),
        h("div", { class: "sd-body" }, checked(ctx, step), attention(ctx, step, found), branches(ctx, item), state(ctx, step), change(ctx, step), io(ctx)),
      ),
      h(
        "div",
        { class: "sd-nav" },
        h("button", { type: "button", class: "chrome-btn", dataset: { sd: "prev" }, disabled: prev === null, onClick: () => prev && handlers.onStep(prev) }, icon("chevron_left"), "Previous"),
        h("button", { type: "button", class: "chrome-btn", dataset: { sd: "next" }, disabled: next === null, onClick: () => next && handlers.onStep(next) }, "Next", icon("chevron_right")),
      ),
    );
    dialog.querySelector('[data-sd="close"]').addEventListener("click", () => handlers.onClose());
    dialog.querySelector('[data-sd="pin"]').addEventListener("click", () => {
      pinned = !pinned;
      if (last) show(last.ctx, last.stepId);
      dialog.querySelector('[data-sd="pin"]')?.focus();
    });
    dialog.querySelector('[data-sd="expand"]').addEventListener("click", () => {
      expanded = !expanded;
      if (last) show(last.ctx, last.stepId);
      dialog.querySelector('[data-sd="expand"]')?.focus();
    });
    if (!isOpen()) dialog.show(); // non-modal: the canvas stays usable and Escape belongs to the shell
    if (scrolled) dialog.querySelector(".sd-scroll").scrollTop = scrolled;
    if (kept) {
      const same = /** @type {HTMLButtonElement | null} */ (dialog.querySelector(`[data-sd="${kept}"]`));
      // A Previous / Next that just ran out of steps hands the focus to its sibling.
      const target = same && !same.disabled ? same : kept === "next" ? dialog.querySelector('[data-sd="prev"]:not(:disabled)') : kept === "prev" ? dialog.querySelector('[data-sd="next"]:not(:disabled)') : null;
      /** @type {HTMLElement | null} */ (target)?.focus({ preventScroll: true });
    }
  }

  function hide() {
    loader?.dispose();
    loader = null;
    last = null;
    if (isOpen()) dialog.close();
    dialog.replaceChildren();
  }

  return {
    show,
    mark,
    hide,
    isOpen,
    pinned: () => pinned,
    expanded: () => expanded,
    dialog,
  };
}
