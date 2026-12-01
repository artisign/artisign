// CHR-1345 — where an agent's avatar hangs in the open mockup, in the Use Cases view and in the Design System view (design
// `agent-presence-mockups`, `agent-presence-usecases`, `agent-presence-design-system`; tag note `chr-1340`, "Placement").
// The resolvers read the DOM the view shows right now and answer one placement per agent (plus the outline of the element it
// works on while its badge shows), or null when the element is not there — the caller then lets the call fall through to the
// entry point (agent-entries.js `entryAnchor(..., { inViewShown: false })`), so an agent never has no place. Every placement is
// in the layer's own pixels: the avatar keeps 20 px at any zoom, the outline follows the element's on-screen box.

import { createPresenceLayer } from "./agent-presence.js";
import { boxIn, mockupPoint, cardPoint, inlinePoint } from "./agent-anchors.js";

const OUTLINE_PAD = 4;
/** A token row (design `presence-ds-token`): the avatar sits just above the row, a little left of it, and its outline hugs the row. */
const TOKEN_OUTLINE_PAD = 2;
const TOKEN_DX = -4;
const TOKEN_DY = -25;

/** @param {string} value an id or name inside a double-quoted attribute selector */
const quote = (value) => value.replace(/["\\]/g, "\\$&");

/** The box of what a line holds, text included: a flex item stretches over its whole row, the persona's name and role end well before that. @param {Element} el @returns {{ left: number, top: number, width: number, height: number }} */
function contentBox(el) {
  const range = el.ownerDocument.createRange();
  range.selectNodeContents(el);
  const box = range.getBoundingClientRect?.();
  return box && (box.width > 0 || box.height > 0) ? box : el.getBoundingClientRect();
}

/** What the outline of an element says: a write is dashed violet, a read solid teal, and only while the badge shows (a failed call or a resting agent has none). */
function outlineOf(view, key, rect, origin, pad = OUTLINE_PAD) {
  if (view.variant !== "reading" && view.variant !== "writing") return null;
  const box = boxIn(rect, origin);
  return { key, kind: view.variant === "writing" ? "write" : "read", left: box.left - pad, top: box.top - pad, width: box.width + 2 * pad, height: box.height + 2 * pad };
}

/**
 * @typedef {{ view: object, surface: string, anchorId: string, x: number, y: number, align?: "start" | "end", where: string, noFlag?: boolean }} Placement
 * @typedef {{ placement: Placement, outline: ReturnType<typeof outlineOf> }} Anchor
 */

/**
 * The open mockup: the node inside its variant's column, else the variant frame's top edge (a write of the whole variant, a call without a node, a document that is still loading).
 * @param {{ event: { target: { name: string, variant?: string } } } & object} view
 * @param {{ columns: { variantId: string, letter: string, iframe: HTMLIFrameElement }[], origin: { left: number, top: number }, resolveNode: (key: string, doc: Document) => { id: string | null } }} deps `resolveNode`: the node the event stands for (agent-anchors.js `resolveEventNode`, with the node it was at while the re-render is on its way)
 * @returns {Anchor | null}
 */
export function resolveMockupAnchor(view, { columns, origin, resolveNode }) {
  const target = view.event.target;
  const column = target.variant ? columns.find((c) => c.variantId === target.variant) : columns[0]; // a call about the whole mockup: its first variant
  if (!column || !column.iframe.isConnected) return null;
  const doc = column.iframe.contentDocument;
  const frame = column.iframe.getBoundingClientRect();
  const nodeId = doc ? resolveNode(`mockup|${target.name}#${column.variantId}`, doc).id : null;
  const nodeRect = nodeId ? (doc.getElementById(nodeId)?.getBoundingClientRect() ?? null) : null;
  const point = mockupPoint(frame, column.iframe.offsetWidth, nodeRect, origin);
  const name = `variant ${column.letter} of ${target.name}`;
  let outline = null;
  if (nodeRect) {
    const scale = column.iframe.offsetWidth > 0 ? frame.width / column.iframe.offsetWidth : 1;
    outline = outlineOf(view, `mockup:${target.name}#${column.variantId}#${nodeId}`, { left: frame.left + nodeRect.left * scale, top: frame.top + nodeRect.top * scale, width: nodeRect.width * scale, height: nodeRect.height * scale }, origin, 2);
  }
  return { placement: { view, surface: `mockup:${target.name}`, anchorId: `${column.variantId}#${nodeId ?? ""}`, where: nodeId ? `${nodeId} in ${name}` : name, ...point }, outline };
}

/**
 * The Use Cases view. A use case call that names one step (CHR-1347) hangs at that step's card, outlined, when the open case shows it; otherwise (and for a call on the use cases in general) at the open case's header; a persona or data object at its line in the open case or on its card in the pool page.
 * @param {{ event: { target: { kind: string, name: string } | null } } & object} view
 * @param {{ root: HTMLElement, section: "cases" | "personas" | "world" | "objects", origin: { left: number, top: number } }} deps
 * @returns {Anchor | null}
 */
export function resolveUseCasesAnchor(view, { root, section, origin }) {
  const target = view.event.target;
  const kind = target?.kind;
  const find = (selector) => root.querySelector(selector);
  if (section === "cases" && (!target || kind === "use_case")) {
    const head = find("#sb-head");
    if (!head) return null;
    const stepCard = target?.step ? find(`[data-step="${quote(target.step)}"]`) : null;
    if (stepCard) {
      const rect = stepCard.getBoundingClientRect();
      return { placement: { view, surface: "usecases", anchorId: `step:${target.name}/${target.step}`, where: `step ${target.step} of use case ${target.name}`, ...cardPoint(rect, origin) }, outline: outlineOf(view, `usecases:step:${target.name}/${target.step}`, rect, origin) };
    }
    const rect = head.getBoundingClientRect();
    const id = target?.name ?? "";
    return { placement: { view, surface: "usecases", anchorId: `case:${id}`, where: id ? `use case ${id}` : "the open use case", ...cardPoint(rect, origin) }, outline: outlineOf(view, `usecases:case:${id}`, rect, origin) };
  }
  if (kind === "persona" || kind === "data_object") {
    const persona = kind === "persona";
    const attr = persona ? "data-persona" : "data-object";
    const id = quote(target.name);
    const where = `the ${persona ? "persona" : "data object"} ${target.name}`;
    const anchorId = `${kind}:${target.name}`;
    let el = null;
    let card = false;
    if (section === "cases") el = find(persona ? `#sb-head .sb-person[${attr}="${id}"]` : `.sb-produces[${attr}="${id}"]`);
    else if (section === (persona ? "personas" : "objects")) {
      el = find(`.${persona ? "uc-persona-card" : "uc-object-card"}[${attr}="${id}"]`);
      card = el !== null;
      el ??= find(`.uc-persona-row[${attr}="${id}"]`);
    }
    if (!el) return null;
    // A Produces entry is a wrapping row of its name and value chips: the avatar follows its last part, never covers a chip.
    const rect = card ? el.getBoundingClientRect() : el.matches(".sb-produces") ? (el.lastElementChild ?? el).getBoundingClientRect() : contentBox(el);
    return { placement: { view, surface: "usecases", anchorId, where, noFlag: true, ...(card ? cardPoint(rect, origin) : inlinePoint(rect, origin)) }, outline: null };
  }
  return null;
}

/**
 * The Design System view: a component or pattern after the name of its entry, a call on one token (CHR-1347) above its row, outlined; a call on the tokens as a whole (a replace, several paths, a read of the design system) or on a token the view does not list at the top edge of the Tokens card.
 * @param {{ event: { target: { kind: string, name: string } | null } } & object} view
 * @param {{ root: HTMLElement, origin: { left: number, top: number } }} deps
 * @returns {Anchor | null}
 */
export function resolveDesignSystemAnchor(view, { root, origin }) {
  const target = view.event.target;
  if (target?.kind === "component" || target?.kind === "pattern") {
    const block = [...root.querySelectorAll(".ds-component")].find((el) => /** @type {HTMLElement} */ (el).dataset.componentName === target.name);
    if (!block) return null;
    const rect = block.getBoundingClientRect();
    return { placement: { view, surface: "design-system", anchorId: `${target.kind}:${target.name}`, where: `the ${target.kind} ${target.name}`, ...inlinePoint(contentBox(block.querySelector("h3") ?? block), origin) }, outline: outlineOf(view, `design-system:${target.kind}:${target.name}`, rect, origin) };
  }
  if (target && target.kind !== "token") return null;
  const card = root.querySelector('.ds-section[data-section="tokens"]');
  if (!card) return null;
  const row = target ? [...card.querySelectorAll(".ds-swatch")].find((el) => /** @type {HTMLElement} */ (el).dataset.token === target.name) : null;
  if (row) {
    const rect = row.getBoundingClientRect();
    const box = boxIn(rect, origin);
    return { placement: { view, surface: "design-system", anchorId: `token:${target.name}`, where: `the token ${target.name}`, x: box.left + TOKEN_DX, y: box.top + TOKEN_DY, align: "start" }, outline: outlineOf(view, `design-system:token:${target.name}`, rect, origin, TOKEN_OUTLINE_PAD) };
  }
  return { placement: { view, surface: "design-system", anchorId: "tokens", where: "the design system tokens", ...cardPoint(card.getBoundingClientRect(), origin) }, outline: null };
}

/**
 * The agent layer of one view: a clip box over the view (it never shows an avatar outside it), the outlines under the avatars, the avatars on top.
 * @param {{ clipEl: HTMLElement, layerEl: HTMLElement, outlinesEl: HTMLElement, onFrame?: boolean }} args `layerEl` is the zero-size origin of the avatars (agent-presence.js), `outlinesEl` the one of the outlines; `onFrame`: the view shows a user's document, which never themes
 */
export function createViewPresence({ clipEl, layerEl, outlinesEl, onFrame = false }) {
  const presence = createPresenceLayer(layerEl, { onFrame });
  /** @type {Map<string, HTMLElement>} */
  const outlines = new Map();

  function drawOutlines(wanted) {
    const keys = new Set(wanted.map((o) => o.key));
    for (const [key, el] of outlines) {
      if (keys.has(key)) continue;
      el.remove();
      outlines.delete(key);
    }
    for (const outline of wanted) {
      let el = outlines.get(outline.key);
      if (!el) {
        el = document.createElement("div");
        el.className = "agent-outline";
        el.setAttribute("aria-hidden", "true");
        outlinesEl.append(el);
        outlines.set(outline.key, el);
      }
      el.dataset.kind = outline.kind;
      el.style.translate = `${Math.round(outline.left)}px ${Math.round(outline.top)}px`;
      el.style.width = `${Math.round(outline.width)}px`;
      el.style.height = `${Math.round(outline.height)}px`;
    }
  }

  return {
    /** Draws `spots` (agent-registry.js `buildSpots`) and `outlines`; an empty list leaves the layer in place so a later avatar can fade in. */
    render(spots, wantedOutlines) {
      clipEl.hidden = false;
      presence.render(spots);
      drawOutlines(wantedOutlines);
    },
    /** The view is not open: nothing shows, nothing is left behind. */
    hide() {
      presence.clear();
      drawOutlines([]);
      clipEl.hidden = true;
    },
    /** Shows the layer's box (it measures nothing while hidden) and returns it: the origin every placement of this layer is measured from. @returns {DOMRect} */
    open() {
      clipEl.hidden = false;
      return clipEl.getBoundingClientRect();
    },
  };
}
