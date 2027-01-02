// Use Cases tab — the storyboard (design chr-1301: usecases-storyboard, -world, -more). A case opens as a header with its brief
// band, then the flow left to right as step cards with the mapped screen live in each card, branch lanes under their fork step,
// and the outcome card closing the main flow. Clicking a card (or Enter on it) selects it, clicking the selected card again clears it;
// the drawer for the selected step is usecases-drawer.js (CHR-1303, the controller joins the two). Read only: the controller owns
// every tool call (usecases-api.js, ADR-010).
//
// Layout: one CSS grid. The main steps sit in one row (a column each, the outcome card in the last), the branch lanes of a fork in a
// row of their own under it, starting at the fork step's column. The DOM order is the reading order (a fork's lanes follow their
// step, a branch without `from` comes first); the rows are placed explicitly. Later forks take the upper rows, so the dashed
// connector from a fork card never crosses the lanes of another fork.

import { h, icon, fill, patchNode } from "./usecases-dom.js";
import { targetChip } from "./usecases-parts.js";
import { branchEndChip, warnLine, mappingNote, conditionList } from "./usecases-world-parts.js";
import { actorMissing, orphansOf, hiddenNote } from "./usecases-orphans.js";
import { constellationMembers, participant, numberBranches, lanesAtStep, branchStepNumber, branchEnd, warningsByTarget } from "./usecases-world-data.js";
import { participantAvatar, whenLine } from "./usecases-world-view.js";
import { mappingFor, stepScope, formatValue, plural } from "./usecases-data.js";
import { createShotLoader, noShot } from "./usecases-shot.js";
import { buildHeader, markHeader, buildWorldPanel, worldFacts, WORLD_PANEL_ID } from "./usecases-storyboard-head.js";
import { diffOf, diffSummary, changeBadge, badgeKind, changeWords, branchChange, branchEmptied, ghostStep, ghostLane } from "./usecases-storyboard-diff.js";
import { createFlowZoom } from "./usecases-storyboard-zoom.js";
import { validationChip } from "./usecases-validation.js";
import { VALIDATION_LABELS } from "./usecases-validation-data.js";

/**
 * @param {{
 *   root: HTMLElement,
 *   surfaceEl?: HTMLElement,
 *   fetchRender: (screen: string, project: string) => Promise<any>,
 *   handlers?: { onSelect?: (stepId: string | null) => void },
 *   onZoomChange?: () => void,
 * }} options `surfaceEl` is the canvas the use case lies on (the whole Use Cases view; pan and wheel listen there), `root` by default. `onZoomChange` fires when the flow's zoom state, or whether there is a flow to zoom, changes (the shell's zoom pill follows it).
 */
export function createStoryboard({ root, surfaceEl = root, fetchRender, handlers = {}, onZoomChange }) {
  let loader = null;
  let flowZoom = null; // the zoom of the flow on screen (usecases-storyboard-zoom.js), null without one
  let manualZoom = null; // what the human chose for this case + variant: survives a reload and a resize, not another case
  let panned = { x: 0, y: 0 }; // where the human left the block on the canvas (CHR-1319): the same life as the zoom
  let selected = null; // the selected step id: survives a reload of the same case while the step still exists
  let worldOpen = false;
  let shownKey = null; // use case + variant on screen: another one starts without selection and with the world panel closed
  let renderBundle = null; // renders are fetched once per bundle; a reload (a new bundle) fetches them again
  let renders = new Map();
  let board = null; // the board on screen

  const cachedRender = (screen, project) => {
    if (!renders.has(screen)) renders.set(screen, Promise.resolve(fetchRender(screen, project)));
    return renders.get(screen);
  };

  const cards = () => (board ? [...board.querySelectorAll("[data-step]")] : []);

  /**
   * CHR-1322: text that overflows its card scrolls inside it (uc-step-card `scroll`). It is marked while it does (the CSS draws the fade and the thin scrollbar) and reachable by Tab with a name; keyboard arrows scroll it. The wheel never does: it zooms the canvas (CHR-1375).
   */
  function syncScrollers() {
    if (!board) return;
    for (const el of board.querySelectorAll(".sb-action, .sb-outcome-text")) {
      const scrolls = el.scrollHeight > el.clientHeight + 1;
      if (scrolls) {
        const step = el.closest("[data-step]");
        el.dataset.scroll = "true";
        el.tabIndex = 0;
        el.setAttribute("role", "region");
        el.setAttribute("aria-label", step ? `Step ${step.dataset.number} text` : "Outcome text");
      } else if (el.dataset.scroll) {
        delete el.dataset.scroll;
        el.removeAttribute("tabindex");
        el.removeAttribute("role");
        el.removeAttribute("aria-label");
      }
    }
  }

  /**
   * Selects a step (null clears): marks its card and, with `reveal`, pans it into view. `notify: false` is for the owner that
   * already knows (the drawer closed).
   * @param {string | null} stepId
   */
  function select(stepId, { notify = true, reveal = false } = {}) {
    selected = stepId;
    for (const card of cards()) {
      const on = card.dataset.step === stepId;
      card.classList.toggle("is-selected", on);
      if (on) card.setAttribute("aria-current", "step");
      else card.removeAttribute("aria-current");
      if (on && reveal) flowZoom?.reveal(card);
    }
    if (notify) handlers.onSelect?.(stepId);
  }

  /** The marks of the case on screen changed: they change in place, nothing else is drawn again. @param {Record<string, any>} ctx the detail context of the controller */
  function mark(ctx) {
    if (!board) return;
    markHeader(board, ctx);
    markSentence(board, ctx.marks?.sentence);
    for (const card of cards()) markCard(card, stepState(ctx, { id: card.dataset.step }));
    syncScrollers();
    flowZoom?.refit(); // a chip can change a card's height
  }

  /** @param {Record<string, any>} ctx the detail context of the controller plus `project`; `keepOpen`: a pinned drawer follows to the first step of another case */
  function show(ctx) {
    const { bundle, base, variantId } = ctx;
    const useCase = bundle.use_case;
    const key = `${useCase.id}#${variantId ?? ""}`;
    const focusedStep = root.contains(document.activeElement) ? document.activeElement?.closest?.("[data-step]")?.dataset.step : null;
    const findingsFocus = root.contains(document.activeElement) && document.activeElement?.id === "sb-findings";
    const variantFocus = root.contains(document.activeElement) && Boolean(document.activeElement?.closest?.("#sb-variant-trigger, #sb-variant-menu")); // picking a variant redraws the header: focus stays on its pill
    const follow = key !== shownKey && ctx.keepOpen === true ? selected : null; // a pinned drawer stays open: on the same step when the other flow has it, else on the first
    if (key !== shownKey) {
      selected = null;
      worldOpen = false;
      manualZoom = null;
      panned = { x: 0, y: 0 };
      shownKey = key;
    }
    flowZoom?.destroy();
    flowZoom = null;
    if (bundle !== renderBundle) {
      renders = new Map();
      renderBundle = bundle;
    }
    loader?.dispose();
    loader = createShotLoader({ project: ctx.project, fetchRender: cachedRender });

    // Warnings of the case: the bundle's own, plus the base's and every variant's (what the case names but the pools lack).
    const w = warningsByTarget(bundle.warnings, useCase.id, variantId);
    const seen = new Set();
    const caseWarnings = [...(base.warnings ?? []), ...(bundle.warnings ?? [])].filter((x) => !seen.has(`${x.kind}|${x.target}|${x.message}`) && seen.add(`${x.kind}|${x.target}|${x.message}`));
    const baseCase = base.use_case;
    ctx.orphans = orphansOf(caseWarnings, baseCase.id, [...new Set([...(baseCase.constellations ?? []), ...(useCase.constellations ?? []), ...(ctx.source?.variants ?? []).flatMap((v) => v.constellations ?? [])])], [...new Set([...(bundle.constellations ?? []), ...(base.constellations ?? [])].flatMap(constellationMembers))]);
    ctx.diff = diffOf(ctx); // null for the base flow: nothing below draws a diff mark then
    const facts = worldFacts(ctx, w);

    const flow = buildFlow(ctx, w, loader);
    const stepIds = new Set(flow.stepIds);
    if (follow !== null) selected = stepIds.has(follow) ? follow : (flow.stepIds[0] ?? null);
    if (selected !== null && !stepIds.has(selected)) selected = null;

    const head = h("div", { class: "sb-head-wrap" });
    const panel = buildWorldPanel(ctx, w, facts, { onClose: () => setWorld(false, { restoreFocus: true }) });
    panel.hidden = true;
    panel.tabIndex = -1;
    const draw = () => {
      head.replaceChildren(buildHeader(ctx, w, { worldOpen, facts, onToggleWorld: () => setWorld(!worldOpen) }), panel);
      panel.hidden = !worldOpen;
    };
    function setWorld(open, { restoreFocus = false } = {}) {
      worldOpen = open;
      for (const trigger of head.querySelectorAll(`[aria-controls="${WORLD_PANEL_ID}"]`)) trigger.setAttribute("aria-expanded", String(open));
      const chevron = head.querySelector("#sb-cell-world .icon:last-child");
      if (chevron) chevron.textContent = open ? "expand_less" : "expand_more";
      head.querySelector("#sb-cell-world")?.classList.toggle("is-open", open);
      panel.hidden = !open;
      if (open) panel.focus({ preventScroll: true });
      else if (restoreFocus) head.querySelector("#sb-cell-world")?.focus();
    }
    draw();
    if (worldOpen) head.querySelector("#sb-cell-world")?.classList.add("is-open");

    const next = h("section", { class: "sb", dataset: { case: useCase.id }, "aria-label": `Use case ${useCase.id}` }, head, flow.el);
    const toggle = (stepId) => select(stepId === selected ? null : stepId);
    next.addEventListener("click", (event) => {
      const card = event.target.closest?.("[data-step]");
      if (card && next.contains(card)) toggle(card.dataset.step);
    });
    next.addEventListener("focusin", (event) => {
      const card = event.target.closest?.("[data-step], .sb-outcome"); // a card (or the text inside it, the outcome card too) reached by the keyboard comes into view: the canvas does not scroll, the block pans
      if (card && next.contains(card) && event.target.matches(":focus-visible")) flowZoom?.reveal(card);
    });
    next.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.target.matches?.("[data-step]")) {
        event.preventDefault();
        toggle(event.target.dataset.step);
      }
    });

    board = next;
    fill(root, board);
    if (selected !== null) {
      const card = cards().find((el) => el.dataset.step === selected);
      card?.classList.add("is-selected");
      card?.setAttribute("aria-current", "step");
    }
    const scrollEl = board.querySelector(".sb-flow-scroll");
    if (scrollEl) {
      flowZoom = createFlowZoom({ surfaceEl, blockEl: board, scrollEl, listEl: scrollEl.querySelector(".sb-flow"), manual: manualZoom, pan: panned, onChange: (next) => ((manualZoom = next.manual), syncScrollers(), onZoomChange?.()), onPanChange: (next) => (panned = next) });
      flowZoom.refit();
    }
    titleChips(board);
    syncScrollers();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => board === next && syncScrollers()); // once more after the first paint (fonts, shots)
    onZoomChange?.();
    if (focusedStep) cards().find((card) => card.dataset.step === focusedStep)?.focus({ preventScroll: true });
    else if (findingsFocus) board.querySelector("#sb-findings")?.focus({ preventScroll: true });
    else if (variantFocus) board.querySelector("#sb-variant-trigger")?.focus({ preventScroll: true });
  }

  return {
    show,
    mark,
    select,
    /** Pans the selected card into the free area (the drawer took room from the canvas). */
    reveal() {
      const card = selected !== null ? cards().find((el) => el.dataset.step === selected) : null;
      if (card) flowZoom?.reveal(card);
    },
    /** Brings a card to the middle of the free area (a comment's card, CHR-1328). @param {Element} el */
    focusOn(el) {
      flowZoom?.focusOn(el);
    },
    /** Moves the focus to a step's card (the drawer closed). @param {string | null} stepId */
    focusStep(stepId) {
      if (stepId !== null) cards().find((card) => card.dataset.step === stepId)?.focus({ preventScroll: true });
    },
    /** Selected step id, or null. */
    get selected() {
      return selected;
    },
    /** The flow's zoom for the shell's zoom pill: null while no flow is on screen. */
    zoom: {
      state: () => (flowZoom && root.querySelector(".sb-flow") ? flowZoom.state() : null),
      set: (zoom) => flowZoom?.set(zoom),
    },
    hide() {
      loader?.dispose();
      loader = null;
      flowZoom?.destroy();
      flowZoom = null;
      board = null;
      root.replaceChildren();
      onZoomChange?.();
    },
  };
}

/** A chip that ellipsizes shows its full text on hover (CHR-1322): the target chip's screen and node, a condition's key, operator and value. */
function titleChips(board) {
  for (const chip of board.querySelectorAll(".uc-target")) chip.title = chip.querySelector(".uc-target-label")?.textContent ?? "";
  for (const chip of board.querySelectorAll(".uc-cond")) chip.title = chip.getAttribute("aria-label") ?? "";
}

// --- The flow -----------------------------------------------------------------------------------------------------

/** The step ids of a flow in reading order, for tests and the controller. */
function buildFlow(ctx, w, loader) {
  const { bundle } = ctx;
  const useCase = bundle.use_case;
  const steps = useCase.steps ?? [];
  const numbered = numberBranches(useCase);
  const stepIds = [];
  const screens = new Set();
  let missing = 0;
  for (const step of [...steps, ...numbered.flatMap((e) => e.branch.steps ?? [])]) {
    if (!step.target) continue;
    if (!screens.has(step.target.screen) && mappingFor(bundle, step.id)?.screen.exists === false) missing++;
    screens.add(step.target.screen);
  }
  const screenText = missing > 0 ? `${plural(screens.size, "screen")} (${missing} missing)` : plural(screens.size, "screen");
  const meta = [plural(steps.length, "step"), numbered.length > 0 ? plural(numbered.length, "branch", "branches") : null, screenText].filter(Boolean).join(", ");
  const diff = ctx.diff;
  const sentence = ctx.marks?.sentence;
  const head = h("div", { class: "sb-flow-head" }, h("h2", { class: "sb-flow-title" }, "Flow"), h("span", { class: "sb-flow-meta" }, sentence ? `${meta}.` : meta), sentence ? sentenceEl(sentence) : null, diff ? diffSummary(ctx) : null);
  if (steps.length === 0 && numbered.length === 0 && !diff) return { el: h("section", { class: "sb-flow-section" }, head, h("p", { class: "uc-muted sb-flow-empty" }, "No steps yet.")), stepIds };

  // The columns of the main flow in reading order: a step, or the ghost of a step the variant removes (it keeps its place).
  const columns = [];
  const columnOf = new Map(); // step id (a ghost's too) -> its grid column
  const addGhosts = (afterId) => {
    for (const step of diff?.ghosts.get(afterId) ?? []) {
      columns.push({ ghost: step });
      columnOf.set(step.id, columns.length);
    }
  };
  addGhosts(null);
  steps.forEach((step) => {
    columns.push({ step });
    columnOf.set(step.id, columns.length);
    addGhosts(step.id);
  });
  // A removed branch hangs where its base fork was; a fork that is gone from the flow puts it at the start.
  const ghostLanesAt = (anchor) => (diff?.removedBranches ?? []).filter((b) => (b.from !== undefined && columnOf.has(b.from) ? b.from : null) === anchor);
  const pre = lanesAtStep(numbered, null);
  const preGhosts = ghostLanesAt(null);
  const forks = columns.map((column, index) => ({ column, index, lanes: column.step ? lanesAtStep(numbered, column.step.id) : [], ghosts: ghostLanesAt((column.step ?? column.ghost).id) })).filter((f) => f.lanes.length + f.ghosts.length > 0);
  const mainRow = pre.length + preGhosts.length > 0 ? 2 : 1;
  const list = h("ol", { class: "sb-flow", style: { "--sb-steps": String(steps.length) } });
  if (columns.some((c) => c.ghost)) list.style.gridTemplateColumns = `${columns.map((c) => (c.ghost ? "var(--sb-ghost)" : "var(--sb-card)")).join(" ")} var(--sb-outcome)`;
  const place = (el, column, row) => {
    el.style.gridColumn = String(column);
    el.style.gridRow = String(row);
    return el;
  };
  const laneGroup = (entries, ghostBranches, column, row, kind, note) => {
    const baseNumbered = ghostBranches.length > 0 ? numberBranches(ctx.base.use_case) : [];
    const ghostLanes = ghostBranches.map((b) => ghostLane(ctx, b, baseNumbered.find((e) => e.branch.id === b.id)?.label ?? b.id, h("div", { class: "uc-lane-when" }, h("span", { class: "uc-muted" }, "When"), conditionList(b.when ?? [], { struck: true }))));
    const group = h("li", { class: "sb-fork", dataset: { fork: kind } }, note ? h("p", { class: "sb-fork-note" }, icon("call_split"), note) : null, h("div", { class: "sb-lanes" }, entries.map((entry) => lane(ctx, entry, w, loader)), ghostLanes));
    return place(group, column, row);
  };

  const branchCount = pre.length + preGhosts.length;
  if (branchCount > 0) list.append(laneGroup(pre, preGhosts, 1, 1, "start", `${plural(branchCount, "branch", "branches")} start${branchCount === 1 ? "s" : ""} before the first step`));
  let number = 0;
  columns.forEach((column, index) => {
    if (column.ghost) list.append(place(h("li", { class: "sb-step-item sb-ghost-item" }, ghostStep(ctx, column.ghost)), index + 1, mainRow));
    else {
      const { step } = column;
      const forking = lanesAtStep(numbered, step.id);
      const rejoining = numbered.filter((e) => e.branch.rejoin === step.id);
      list.append(place(h("li", { class: "sb-step-item" }, mainCard(ctx, step, ++number, { forking, rejoining }, w, loader)), index + 1, mainRow));
    }
    // Later forks take the upper rows: the dashed connector of a fork then never crosses the lanes of an earlier one.
    const at = forks.findIndex((f) => f.index === index);
    if (at >= 0) {
      const row = mainRow + forks.length - at;
      list.append(laneGroup(forks[at].lanes, forks[at].ghosts, index + 1, row, "step"));
      // The connector passes the rows of the later forks above this one.
      if (row > mainRow + 1) {
        const drop = h("li", { class: "sb-drop", "aria-hidden": "true" });
        drop.style.gridColumn = String(index + 1);
        drop.style.gridRow = `${mainRow + 1} / ${row}`;
        list.append(drop);
      }
    }
  });
  list.append(place(h("li", { class: "sb-outcome-item" }, outcomeCard(ctx)), columns.length + 1, mainRow));
  // every step card, main and lane, in reading order (the DOM order)
  stepIds.push(...[...list.querySelectorAll("[data-step]")].map((el) => el.dataset.step));
  return { el: h("section", { class: "sb-flow-section" }, head, h("div", { class: "sb-flow-scroll" }, h("div", { class: "sb-flow-zoom" }, list))), stepIds };
}

/** The validation state a card shows: null while the case has no result at all. */
const stepState = (ctx, step) => (ctx.marks?.chips ? (ctx.marks.steps?.[step.id]?.status ?? "open") : null);
const stateWords = (state) => (state ? `, ${VALIDATION_LABELS[state].toLowerCase()}` : "");

/** The "In the app: ..." sentence after the flow's counts. */
function markSentence(board, sentence) {
  const meta = board.querySelector(".sb-flow-meta");
  if (!meta) return;
  const counts = meta.textContent.replace(/\.$/, "");
  patchNode(meta.firstChild, document.createTextNode(sentence ? `${counts}.` : counts));
  const shown = board.querySelector("[data-validation-summary]");
  if (!sentence) shown?.remove();
  else if (shown) patchNode(shown, sentenceEl(sentence));
  else meta.after(sentenceEl(sentence));
}

const sentenceEl = (sentence) => h("span", { class: "sb-flow-meta", dataset: { validationSummary: "" } }, sentence);

/** A step card's chip and the state word of its accessible name. */
function markCard(card, state) {
  const old = card.querySelector(".an-validation");
  const name = card.getAttribute("aria-label");
  const tail = `${stateWords(old?.dataset.validation)}: ${card.dataset.tooltip}`;
  const named = `${name.slice(0, -tail.length)}${stateWords(state)}: ${card.dataset.tooltip}`;
  if (named !== name) card.setAttribute("aria-label", named);
  const chip = state ? validationChip(state) : null;
  if (!chip) return old?.remove();
  if (old) return patchNode(old, chip);
  const foot = card.querySelector(".sb-foot");
  if (foot) return foot.prepend(chip);
  const home = card.querySelector(".sb-lane-step-text") ?? card;
  const note = home.querySelector(".sb-orphan-note");
  if (note) note.before(chip);
  else home.append(chip);
}

/** One card of the main flow (design uc-step-card). */
function mainCard(ctx, step, number, { forking, rejoining }, w, loader) {
  const { bundle, pool } = ctx;
  const p = participant(step.actor, ctx);
  const found = mappingFor(bundle, step.id);
  const scope = stepScope(step, found?.mapping);
  const missingActor = actorMissing(ctx, step.actor);
  const warnings = stepWarnings(ctx, step, w);
  const media = step.target ? loader.build({ screen: step.target.screen, node: step.target.node, scope, unstable: Boolean(found?.mapping?.unstable), exists: found?.screen.exists !== false, label: `${step.target.screen}${step.target.node ? `, ${step.target.node}` : ""}` }) : noShot(step, pool.objectsById);
  const note = mappingNote(step, found?.mapping, found?.screen);
  const lostObjects = missingObjects(ctx, step);
  const attention = scope === "stale" || warnings.length > 0 || Boolean(note) || missingActor || lostObjects.length > 0;
  const change = ctx.diff ? step.change : undefined; // the base flow carries no diff marks
  const state = stepState(ctx, step);
  return h(
    "article",
    { class: "sb-step", tabindex: "0", dataset: { step: step.id, number: String(number), scope, change: change ?? "", attention: attention ? "true" : "false" }, "aria-label": `Step ${number}, ${p.name}${changeWords(change)}${stateWords(state)}: ${step.action}`, title: step.action },
    h(
      "div",
      { class: "sb-step-head" },
      h("span", { class: "sb-n" }, String(number)),
      participantAvatar(p, "md"),
      h("b", { class: missingActor ? "sb-actor is-orphan" : "sb-actor", dataset: missingActor ? { orphan: "actor" } : {} }, p.name, missingActor ? [icon("warning"), hiddenNote("missing from the persona pool")] : null),
      step.via ? h("span", { class: "uc-chip sb-via" }, `via ${step.via}`) : null,
      h("span", { class: "sb-spacer" }),
      badgeKind(change) ? changeBadge(badgeKind(change)) : null,
      attention ? attentionMark(scope, found, step, warnings, [missingActor ? `${step.actor} is missing from the persona pool.` : null, ...lostObjects.map((id) => `Data object ${id} is missing from the pool.`)].filter(Boolean)) : null,
    ),
    h("p", { class: "sb-action" }, step.action),
    h("div", { class: "sb-media" }, media),
    h(
      "div",
      { class: "sb-foot" },
      state ? validationChip(state) : null,
      step.target ? targetChip(scope, step.target.screen, step.target.node) : null,
      objectMark(lostObjects),
      forking.length > 0 ? h("span", { class: "sb-fork-hint" }, icon("call_split"), `${plural(forking.length, "branch", "branches")} fork${forking.length === 1 ? "s" : ""} here`) : null,
      rejoining.map((e) => h("span", { class: "sb-rejoin-hint" }, icon("u_turn_left"), `${e.label} rejoins`)),
    ),
  );
}

/** The warnings that belong to a step, minus the ones its own marks already say in human words (the mapping state, a missing actor). */
function stepWarnings(ctx, step, w) {
  const stepObjects = new Set((step.data ?? []).map((d) => d.object));
  return (w.step.get(step.id) ?? []).filter((x) => !x.kind.startsWith("mapping_") && !(x.kind === "unknown_persona" && actorMissing(ctx, step.actor) && x.message.includes(`"${step.actor}"`)) && !(x.kind === "unknown_data_object" && [...stepObjects].some((id) => ctx.orphans?.dataObjects.has(id) && x.message.includes(`"${id}"`))));
}

/** The data objects a step's before/after names that the pool no longer has (the case's `unknown_data_object` warnings). */
function missingObjects(ctx, step) {
  return [...new Set((step.data ?? []).map((d) => d.object))].filter((id) => ctx.orphans?.dataObjects.has(id));
}

/** The visible orphan mark of a missing data object, with its text. */
function objectMark(ids) {
  return ids.length === 0 ? null : h("span", { class: "sb-orphan-note", dataset: { orphan: "data_object" } }, icon("warning"), `Data object ${ids.map((id) => `"${id}"`).join(", ")} is missing from the pool`);
}

/** The warning icon of a card: the mapping that needs attention (stale screen or element, generated node id) or a world warning of the step. */
function attentionMark(scope, found, step, warnings, extra = []) {
  const texts = [...extra];
  const note = mappingNote(step, found?.mapping, found?.screen);
  if (note) texts.push(note.textContent);
  for (const x of warnings) texts.push(x.message);
  const text = texts.join(" ") || "Mapping needs attention";
  return h("span", { class: "sb-attention", role: "img", "aria-label": text, title: text }, icon("warning"));
}

// --- Branch lanes -------------------------------------------------------------------------------------------------

/** One lane (design uc-lane): letter, title, condition chips, the steps as cards, and where the branch goes on. */
function lane(ctx, entry, w, loader) {
  const { bundle } = ctx;
  const steps = bundle.use_case.steps ?? [];
  const { branch } = entry;
  const end = branchEnd(branch, steps);
  const branchSteps = branch.steps ?? [];
  const ghosts = ctx.diff?.branchGhosts.get(branch.id);
  const wide = branchSteps.length === 1 && !ghosts;
  const warnings = w.branch.get(branch.id) ?? [];
  const change = ctx.diff ? branchChange(ctx, branch) : null;
  const emptied = Boolean(ctx.diff) && branchEmptied(ctx, branch);
  // The steps in order, with the ghosts of the steps the variant removed where they were.
  const cards = [];
  const addGhosts = (afterId) => cards.push(...(ghosts?.get(afterId) ?? []).map((step) => ghostStep(ctx, step, emptied)));
  addGhosts(null);
  branchSteps.forEach((step, i) => {
    cards.push(laneStep(ctx, entry, step, i + 1, w, loader, wide));
    addGhosts(step.id);
  });
  return h(
    "section",
    { class: "sb-lane", dataset: { branch: branch.id, label: entry.label, change: change ?? "", ...(emptied ? { emptied: "true" } : {}) }, "aria-label": `Branch ${entry.label}, ${branch.title}${changeWords(change)}` },
    h(
      "div",
      { class: "sb-lane-info" },
      h("div", { class: "sb-lane-head" }, h("span", { class: "sb-branch-chip" }, icon("call_split"), entry.label), h("h3", { class: "sb-lane-title" }, branch.title), badgeKind(change) ? [h("span", { class: "sb-spacer" }), changeBadge(badgeKind(change))] : null),
      whenLine(branch, w, null),
      // An emptied lane says what to do instead of the validator's raw branch_empty line; without a ghost row to show it says why it is empty.
      emptied ? warnLine(cards.length > 0 ? "No steps left in this variant. Remove the branch too, or keep a step." : "The variant removes every step of this branch.", null, "sb-lane-note") : null,
      warnings.filter((x) => !(emptied && x.kind === "branch_empty")).map((x) => warnLine(x.message)),
    ),
    cards.length > 0 ? h("div", { class: "sb-lane-steps" }, cards) : emptied ? null : h("p", { class: "uc-muted sb-lane-empty" }, "No steps yet."),
    h("div", { class: "sb-lane-end" }, branchEndChip(end.kind, end.text), wide && branchSteps[0].target ? laneTarget(ctx, branchSteps[0]) : null),
  );
}

function laneTarget(ctx, step) {
  const found = mappingFor(ctx.bundle, step.id);
  return h("span", { class: "sb-lane-target" }, targetChip(stepScope(step, found?.mapping), step.target.screen, step.target.node));
}

/** One step of a lane (design uc-lane-step; `wide`: the lane's only step, shot beside its text). */
function laneStep(ctx, entry, step, position, w, loader, wide) {
  const { bundle, pool } = ctx;
  const p = participant(step.actor, ctx);
  const found = mappingFor(bundle, step.id);
  const scope = stepScope(step, found?.mapping);
  const warnings = stepWarnings(ctx, step, w);
  const note = mappingNote(step, found?.mapping, found?.screen);
  const missingActor = actorMissing(ctx, step.actor);
  const lostObjects = missingObjects(ctx, step);
  const attention = scope === "stale" || warnings.length > 0 || Boolean(note) || missingActor || lostObjects.length > 0;
  const number = branchStepNumber(entry.label, position);
  const change = ctx.diff ? step.change : undefined;
  const media = step.target ? loader.build({ screen: step.target.screen, node: step.target.node, scope, unstable: Boolean(found?.mapping?.unstable), exists: found?.screen.exists !== false, size: "mini", label: `${step.target.screen}${step.target.node ? `, ${step.target.node}` : ""}` }) : noShot(step, pool.objectsById, { size: "mini" });
  const head = h("div", { class: "sb-step-head" }, h("span", { class: "sb-n is-branch" }, String(position)), participantAvatar(p, "sm"), h("b", { class: missingActor ? "sb-actor is-orphan" : "sb-actor", dataset: missingActor ? { orphan: "actor" } : {} }, p.name, missingActor ? [icon("warning"), hiddenNote("missing from the persona pool")] : null), wide && step.via ? h("span", { class: "uc-chip sb-via" }, `via ${step.via}`) : null, h("span", { class: "sb-spacer" }), badgeKind(change) ? changeBadge(badgeKind(change)) : null, attention ? attentionMark(scope, found, step, warnings, [missingActor ? `${step.actor} is missing from the persona pool.` : null, ...lostObjects.map((id) => `Data object ${id} is missing from the pool.`)].filter(Boolean)) : null);
  const action = h("p", { class: "sb-action" }, step.action);
  const state = stepState(ctx, step);
  const marks = [state ? validationChip(state) : null, missingActor ? h("span", { class: "sb-orphan-note", dataset: { orphan: "actor" } }, icon("warning"), "Missing from the persona pool") : null, objectMark(lostObjects)];
  return h(
    "article",
    { class: `sb-lane-step${wide ? " is-wide" : ""}`, tabindex: "0", dataset: { step: step.id, number, scope, change: change ?? "", attention: attention ? "true" : "false" }, "aria-label": `Step ${number}, ${p.name}${changeWords(change)}${stateWords(state)}: ${step.action}`, title: step.action },
    wide ? [h("div", { class: "sb-media" }, media), h("div", { class: "sb-lane-step-text" }, head, action, marks)] : [head, action, h("div", { class: "sb-media" }, media), marks],
  );
}

// --- The outcome --------------------------------------------------------------------------------------------------

/** `uc-outcome-card`: what the case ends in and what it produces (the outputs' example values). */
function outcomeCard(ctx) {
  const { bundle, pool } = ctx;
  const useCase = bundle.use_case;
  const produces = (useCase.outputs ?? []).map((output) => {
    const entries = Object.entries(output.example ?? {});
    return { id: output.object, name: pool.objectsById.get(output.object)?.name ?? output.object, chips: entries.slice(0, 3).map(([key, value]) => `${key}: ${formatValue(value)}`), more: Math.max(0, entries.length - 3) };
  });
  return h(
    "section",
    { class: "sb-outcome", "aria-labelledby": "sb-outcome-title" },
    h("h3", { class: "sb-outcome-title", id: "sb-outcome-title" }, icon("check_circle"), "Outcome"),
    h("p", { class: "sb-outcome-text" }, useCase.outcome || h("span", { class: "uc-muted" }, "No outcome stated")),
    produces.length > 0
      ? [
          h("div", { class: "sb-outcome-rule" }),
          h("div", { class: "sb-outcome-label" }, "Produces"),
          produces.map((item) => h("div", { class: "sb-produces", dataset: { object: item.id } }, h("span", { class: "sb-produces-name" }, icon("output"), item.name), item.chips.map((chip) => h("span", { class: "sb-hit" }, chip)), item.more > 0 ? h("span", { class: "uc-muted" }, `+${item.more} more`) : null)),
        ]
      : null,
  );
}
