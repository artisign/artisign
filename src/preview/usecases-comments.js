// CHR-1328 — comments on the cards of the four Use Cases views (use case, Personas, World, Data objects). The thread, popover, pins, pane and
// actions are the Screens ones (comment-canvas.js, comments-panel.js): this module only says what a card is.
//
//   - which element is a card, and the anchor ref it carries (ADR-013): `use_case:<id>`, `use_case:<id>/<step>`, `use_case:<id>/branch:<b>`,
//     `use_case:<id>/field:outcome`, `persona:<id>`, `dimension:<id>`, `constellation:<id>`, `entity:<id>`, `relationship_type:<id>`, `data_object:<id>`;
//   - the readable name of a card for the pane and the popover ("Step 2 · System", "Entity · shop");
//   - which of the project's use-case threads belong to the view on screen;
//   - the pointer in comment mode (hover outline, a click starts a thread) and the re-measuring of pins when the canvas pans, zooms or redraws.
//
// Everything is an overlay in the parent document (the comment layer inside #usecases-view); nothing is written into a card.

import { createCommentCanvas } from "./comment-canvas.js";
import { createCardHost } from "./comment-hosts.js";

/** Below this zoom the cards show one count dot instead of their pins (design usecases-comments-zoomed-out). */
export const DOTS_BELOW = 0.6;

const KIND_WORDS = { persona: "Persona", dimension: "Dimension", constellation: "Constellation", entity: "Entity", relationship_type: "Relationship", data_object: "Data object" };

/**
 * Splits an anchor ref.
 * @param {string} ref
 * @returns {{ item: string, type: string, id: string, part: "header" | "card" | "outcome" | "branch" | "step", sub?: string } | null}
 */
export function parseAnchor(ref) {
  const slash = ref.indexOf("/");
  const item = slash === -1 ? ref : ref.slice(0, slash);
  const rest = slash === -1 ? null : ref.slice(slash + 1);
  const colon = item.indexOf(":");
  if (colon <= 0 || colon === item.length - 1) return null;
  const type = item.slice(0, colon);
  const id = item.slice(colon + 1);
  if (rest === null) return { item, type, id, part: type === "use_case" ? "header" : "card" };
  if (type !== "use_case" || rest === "") return null;
  if (rest === "field:outcome") return { item, type, id, part: "outcome" };
  if (rest.startsWith("branch:")) return { item, type, id, part: "branch", sub: rest.slice("branch:".length) };
  return { item, type, id, part: "step", sub: rest };
}

/** The item a card anchor belongs to (what `POST /api/comments` takes as `item`). @param {string} anchor */
export const itemOf = (anchor) => parseAnchor(anchor)?.item ?? anchor;

const SECTION_TYPES = {
  cases: ["use_case"],
  personas: ["persona", "dimension"],
  world: ["constellation", "entity", "relationship_type", "dimension"],
  objects: ["data_object"],
};

/**
 * Whether a use-case thread belongs to the view on screen. The Use cases view shows the threads of the open case; the pools show their own kinds.
 * A dimension is both a Personas and a World card (the constellation-scoped one shows in both): it belongs where its cell is drawn, a detached one in both.
 * @param {{ item?: string, node_id: string | null, detached: boolean }} thread
 * @param {{ section: "cases" | "personas" | "world" | "objects", caseId: string | null, hasCard: (anchor: string) => boolean }} view
 * @returns {boolean}
 */
export function threadInScope(thread, { section, caseId, hasCard }) {
  const parsed = parseAnchor(thread.item ?? thread.node_id ?? "");
  if (!parsed || !SECTION_TYPES[section].includes(parsed.type)) return false;
  if (section === "cases") return caseId !== null && parsed.id === caseId;
  if (parsed.type === "dimension" && !thread.detached) return hasCard(parsed.item);
  return true;
}

// --- The cards ------------------------------------------------------------------------------------------------------------

const STEP = "[data-step]";
const BRANCH = ".sb-lane[data-branch]";
const OUTCOME = ".sb-outcome";
const HEADER = ".sb-head";
const PERSONA = ".uc-persona-card[data-persona]";
// The World band's "Persona dimensions" cell stands for several dimensions and has no id of its own: it is not a card.
const DIMENSION = ".uc-dimension-cell[data-dimension]:not([aria-labelledby=uc-dim-persona-scope])";
const CONSTELLATION = ".uc-cstc[data-constellation]";
const ROW = ".uc-ps-table tr.uc-pool-row[data-id]";
const OBJECT = ".uc-object-card[data-object]";
const CARDS = [STEP, BRANCH, OUTCOME, HEADER, PERSONA, DIMENSION, CONSTELLATION, ROW, OBJECT].join(", ");

/** The shown case's id, read from the storyboard on screen. @param {ParentNode} root */
const caseIdOf = (root) => root.querySelector(".sb[data-case]")?.getAttribute("data-case") ?? null;

/**
 * The card a pointer is over, and its anchor ref; null over anything that is not a card.
 * @param {Element | null} target
 * @param {ParentNode} root the Use Cases view
 * @returns {{ el: Element, id: string } | null}
 */
export function cardAt(target, root) {
  const el = target && typeof target.closest === "function" ? target.closest(CARDS) : null;
  if (!el || !root.contains(el)) return null;
  const caseId = caseIdOf(root);
  const html = /** @type {HTMLElement} */ (el);
  if (el.matches(STEP)) return caseId === null ? null : { el, id: `use_case:${caseId}/${html.dataset.step}` };
  if (el.matches(BRANCH)) return caseId === null ? null : { el, id: `use_case:${caseId}/branch:${html.dataset.branch}` };
  if (el.matches(OUTCOME)) return caseId === null ? null : { el, id: `use_case:${caseId}/field:outcome` };
  if (el.matches(HEADER)) return caseId === null ? null : { el, id: `use_case:${caseId}` };
  if (el.matches(PERSONA)) return { el, id: `persona:${html.dataset.persona}` };
  if (el.matches(DIMENSION)) return { el, id: `dimension:${html.dataset.dimension}` };
  if (el.matches(CONSTELLATION)) return { el, id: `constellation:${html.dataset.constellation}` };
  if (el.matches(OBJECT)) return { el, id: `data_object:${html.dataset.object}` };
  const table = el.closest(".uc-ps-table")?.getAttribute("aria-label");
  const type = table === "Entities" ? "entity" : table === "Relationship types" ? "relationship_type" : null;
  return type === null ? null : { el, id: `${type}:${html.dataset.id}` };
}

/** The card of an anchor on screen, or null. @param {string} anchor @param {ParentNode} root */
export function findCard(anchor, root) {
  const parsed = parseAnchor(anchor);
  if (!parsed) return null;
  const q = (selector, attr, value) => [...root.querySelectorAll(selector)].find((el) => el.getAttribute(attr) === value) ?? null;
  switch (parsed.type) {
    case "use_case": {
      if (caseIdOf(root) !== parsed.id) return null;
      if (parsed.part === "header") return root.querySelector(HEADER);
      if (parsed.part === "outcome") return root.querySelector(OUTCOME);
      if (parsed.part === "branch") return q(BRANCH, "data-branch", parsed.sub ?? "");
      return q(STEP, "data-step", parsed.sub ?? "");
    }
    case "persona":
      return q(PERSONA, "data-persona", parsed.id);
    case "dimension":
      return q(DIMENSION, "data-dimension", parsed.id);
    case "constellation":
      return q(CONSTELLATION, "data-constellation", parsed.id);
    case "data_object":
      return q(OBJECT, "data-object", parsed.id);
    default: {
      const label = parsed.type === "entity" ? "Entities" : "Relationship types";
      const table = [...root.querySelectorAll(".uc-ps-table")].find((t) => t.getAttribute("aria-label") === label);
      return table ? ([...table.querySelectorAll("tr.uc-pool-row[data-id]")].find((tr) => tr.getAttribute("data-id") === parsed.id) ?? null) : null;
    }
  }
}

/** The first text node of an element (a name followed by hidden notes and icons). @param {Element | null | undefined} el */
const ownText = (el) => [...(el?.childNodes ?? [])].find((n) => n.nodeType === 3)?.textContent?.trim() ?? "";

/**
 * The readable name of a card: "Case header", "Step 2 · System", "Outcome", "Branch 1A", "Persona · Dana", "Dimension · Project size", "Entity · shop", "Relationship · reviews", "Data object · Screen". Read from the card when it is on screen, else from the id.
 * @param {string} anchor
 * @param {ParentNode} root
 * @returns {string}
 */
export function cardLabel(anchor, root) {
  const parsed = parseAnchor(anchor);
  if (!parsed) return anchor;
  const el = findCard(anchor, root);
  if (parsed.type === "use_case") {
    if (parsed.part === "header") return "Case header";
    if (parsed.part === "outcome") return "Outcome";
    if (parsed.part === "branch") return `Branch ${/** @type {HTMLElement | null} */ (el)?.dataset.label ?? parsed.sub}`;
    const number = /** @type {HTMLElement | null} */ (el)?.dataset.number;
    const actor = ownText(el?.querySelector(".sb-actor"));
    return number ? `Step ${number}${actor ? ` · ${actor}` : ""}` : `Step · ${parsed.sub}`;
  }
  const word = KIND_WORDS[parsed.type] ?? parsed.type;
  const name = !el
    ? ""
    : parsed.type === "persona" || parsed.type === "constellation"
      ? (el.querySelector(".uc-persona-open")?.textContent ?? "")
      : parsed.type === "dimension"
        ? (el.querySelector(".uc-dim-title")?.textContent ?? "")
        : parsed.type === "data_object"
          ? (el.querySelector(".uc-object-name")?.textContent ?? "")
          : (el.querySelector(".uc-ps-open")?.textContent ?? "");
  return `${word} · ${name.trim() || parsed.id}`;
}

// --- The controller -------------------------------------------------------------------------------------------------------

/**
 * @typedef {{ comments: any[], threads: any[] }} Threads
 * @param {{
 *   rootEl: HTMLElement,
 *   layerEl: HTMLElement,
 *   bannerEl: HTMLElement,
 *   section: () => "cases" | "personas" | "world" | "objects",
 *   scale: () => number,
 *   freeRight?: () => number | null,
 *   freeTop?: () => number | null,
 *   focusCard: (el: Element) => void,
 *   actions: import("./comment-canvas.js").CanvasActions,
 *   onActiveChange?: () => void,
 *   onChange?: () => void,
 *   fallbackFocus?: (threadId: string | null) => HTMLElement | null,
 *   prefs?: { showResolved: boolean },
 * }} deps `rootEl`: the Use Cases view; `layerEl`/`bannerEl`: the overlay and comment mode's banner; `section`, `scale`: what is on screen and how far it is zoomed; `freeRight`/`freeTop`: where the right column starts and where the free canvas starts below the top chrome; `focusCard`: pans (and zooms) the canvas to a card; `onChange`: the scope's threads changed (the pane redraws)
 */
export function createUseCaseComments({ rootEl, layerEl, bannerEl, section, scale, freeRight, freeTop, focusCard, actions, onActiveChange, onChange, fallbackFocus }) {
  let modeOn = false;
  /** @type {Threads} everything the project has on use-case cards */
  let all = { comments: [], threads: [] };
  /** @type {Threads} what the view on screen shows */
  let shown = { comments: [], threads: [] };
  let scope = /** @type {string | null} */ (null);
  let lastFocused = /** @type {string | null} */ (null);
  let frameQueued = false;

  const host = createCardHost({
    layerEl,
    stageEl: rootEl,
    findCard: (anchor) => findCard(anchor, rootEl),
    labelOf: (anchor) => cardLabel(anchor, rootEl),
    headerEl: () => rootEl.querySelector(".sb-head, .uc-pool-header"),
    dots: () => scale() < DOTS_BELOW,
    freeRight,
    freeTop,
  });

  const canvas = createCommentCanvas({
    host,
    bannerEl,
    fallbackFocus,
    onActiveChange: () => {
      // Selecting a thread (a pin, a row, a dot) brings its card into view; the popover and pins then follow the new layout.
      const id = canvas.activeThread();
      if (id !== null && id !== lastFocused) {
        const thread = shown.threads.find((t) => t.id === id);
        const el = thread ? cardOrHeader(thread) : null;
        if (el) {
          focusCard(el);
          canvas.layout();
        }
      }
      lastFocused = id;
      syncPicking();
      onActiveChange?.();
    },
    actions,
  });

  /** The element a thread's pin hangs off: its card, or — detached — the header the pin hangs off, so it is on screen when the thread opens. */
  const cardOrHeader = (thread) => (thread.detached ? rootEl.querySelector(".sb-head, .uc-pool-header") : findCard(thread.node_id, rootEl));

  /** Comment mode and a pending re-anchor pick both hand the pointer to the cards (a card's screen shot takes none). */
  function syncPicking() {
    rootEl.toggleAttribute("data-comment-mode", modeOn || canvas.picking());
  }

  /** The view on screen: its scope key (what the popover is tied to), or null while nothing commentable shows. */
  function currentScope() {
    const s = section();
    if (s === "cases") {
      const id = caseIdOf(rootEl);
      return id === null ? null : `usecases:cases:${id}`;
    }
    return rootEl.querySelector(".uc-pool-page") ? `usecases:${s}` : null;
  }

  /** Re-filters the project's threads for the view on screen and hands them to the canvas when they changed; otherwise only re-measures. */
  function sync() {
    const next = currentScope();
    const s = section();
    const filtered = next === null ? [] : all.threads.filter((t) => threadInScope(t, { section: s, caseId: caseIdOf(rootEl), hasCard: (anchor) => findCard(anchor, rootEl) !== null }));
    const ids = new Set(filtered.map((t) => t.id));
    const comments = all.comments.filter((c) => ids.has(c.id) || ids.has(c.parent_id));
    const same = next === scope && sameJson(filtered, shown.threads) && sameJson(comments, shown.comments);
    if (same) {
      canvas.layout();
      return;
    }
    const changedScope = next !== scope;
    scope = next;
    shown = { comments, threads: filtered };
    canvas.setData({ scope: next, comments, threads: filtered });
    if (changedScope) lastFocused = null;
    onChange?.();
  }

  function schedule() {
    if (frameQueued) return;
    frameQueued = true;
    const run = () => {
      frameQueued = false;
      sync();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else queueMicrotask(run);
  }

  // The canvas pans and zooms by moving styles on the blocks, a redraw replaces cards: both are seen here and the pins follow. The overlay's own changes are not.
  const ignored = (node) => layerEl.contains(node) || bannerEl.contains(node);
  if (typeof MutationObserver === "function") {
    new MutationObserver((records) => {
      if (records.some((r) => !ignored(r.target))) schedule();
    }).observe(rootEl, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "hidden", "data-size"] });
  }
  if (typeof ResizeObserver === "function") new ResizeObserver(() => schedule()).observe(rootEl);
  rootEl.addEventListener("scroll", () => schedule(), { capture: true, passive: true }); // a table that scrolls sideways moves its rows' pins

  // Comment mode's pointer: the hover outline, and a press on a card starts (or, while re-anchoring, moves) a thread. A press on anything that is no card does what it always did.
  const outside = (target) => !(target instanceof Element) || layerEl.contains(target) || bannerEl.contains(target);
  rootEl.addEventListener(
    "pointermove",
    (evt) => {
      if ((!modeOn && !canvas.picking()) || outside(evt.target)) return;
      const hit = cardAt(/** @type {Element} */ (evt.target), rootEl);
      canvas.hover(null, hit);
    },
    true,
  );
  rootEl.addEventListener("pointerleave", () => canvas.hover(null, null));
  rootEl.addEventListener(
    "click",
    (evt) => {
      if ((!modeOn && !canvas.picking()) || outside(evt.target)) return;
      const hit = cardAt(/** @type {Element} */ (evt.target), rootEl);
      if (!hit) return;
      evt.preventDefault();
      evt.stopPropagation();
      canvas.pick(null, hit);
    },
    true,
  );

  return {
    canvas,
    /** The project's use-case threads (GET /api/comments?scope=usecases); the view on screen takes its share. @param {Threads} data */
    setData(data) {
      all = data;
      sync();
    },
    /** Comment mode on or off (the Comment tool, C). @param {boolean} on */
    setMode(on) {
      modeOn = on;
      canvas.setMode(on);
      syncPicking();
    },
    /** The view changed or redrew: re-filter and re-measure now. */
    refresh: sync,
    /** The threads the pane lists. */
    shown: () => shown,
    /** Opens a thread from the pane: its card comes into view first, then the popover. @param {string} id */
    openThread(id) {
      const thread = shown.threads.find((t) => t.id === id);
      if (!thread) return;
      if (canvas.activeThread() === id) {
        const el = cardOrHeader(thread);
        if (el) {
          focusCard(el);
          canvas.layout();
        }
        return;
      }
      canvas.openThread(id);
    },
    labelOf: (anchor) => cardLabel(anchor, rootEl),
    /** Shows or hides the layer with the view. @param {boolean} hidden */
    setHidden(hidden) {
      canvas.setLayerHidden(hidden);
    },
  };
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
