// CHR-1345 — where an agent's avatar hangs in the open mockup, in the Use Cases view and in the Design System view (design
// `agent-presence-mockups`, `agent-presence-usecases`, `agent-presence-design-system`; tag note `chr-1340`, "Placement").
// The resolvers read the DOM the view shows right now and answer one placement per agent (plus the outline of the element it
// works on while its badge shows), or null when the element is not there — the caller then lets the call fall through to the
// entry point (agent-entries.js `entryAnchor(..., { inViewShown: false })`), so an agent never has no place. Every placement is
// in the layer's own pixels: the avatar keeps 20 px at any zoom, the outline follows the element's on-screen box.

import { createPresenceLayer } from "./agent-presence.js";
import { boxIn, mockupPoint, cardPoint, inlinePoint } from "./agent-anchors.js";
import { parsePaneRef, useCaseSubject } from "./activity.js";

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

/** The element a pane of the open case is (the first of them for Produces) and the box it occupies, null when the storyboard does not show it. `inputs` has no pane of its own: it is the header line. @param {HTMLElement} root @param {string} pane @returns {{ el: Element, rect: { left: number, top: number, width: number, height: number } } | null} */
function paneBox(root, pane) {
  const colon = pane.indexOf(":");
  const kind = colon === -1 ? pane : pane.slice(0, colon);
  const id = colon === -1 ? "" : pane.slice(colon + 1);
  const selector = {
    header: "#sb-head .sb-head-row",
    inputs: "#sb-head .sb-head-row",
    who: '#sb-head [data-cell="who"]',
    when: '#sb-head [data-cell="when"]',
    goal: '#sb-head [data-cell="goal"]',
    world: '#sb-head [data-cell="world"]',
    outcome: ".sb-outcome",
    outputs: ".sb-produces",
    step: `[data-step="${quote(id)}"]`,
    branch: `[data-branch="${quote(id)}"]`,
  }[kind];
  if (!selector) return null;
  const el = root.querySelector(selector) ?? (kind === "outputs" ? root.querySelector(".sb-outcome") : null);
  if (!el) return null;
  if (kind !== "outputs") return { el, rect: el.getBoundingClientRect() };
  // The Produces entries as one block (an outcome without any: the outcome card).
  const rects = [...root.querySelectorAll(".sb-produces")].map((entry) => entry.getBoundingClientRect());
  if (rects.length === 0) return { el, rect: el.getBoundingClientRect() };
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  return { el, rect: { left, top, width: Math.max(...rects.map((r) => r.right)) - left, height: Math.max(...rects.map((r) => r.bottom)) - top } };
}

/**
 * The Use Cases view. A write names the panes it changed (`nodes`, src/mcp/use-case-panes.ts): the avatar sits at the first of them on the open case and every one is outlined, like the nodes of a screen write. Without a pane (a read, a call on the use cases in general) a use case hangs at the open case's header; a persona or data object at its line in the open case or on its card in the pool page.
 * @param {{ event: { tool?: string, nodes?: string[], target: { kind: string, name: string } | null } } & object} view
 * @param {{ root: HTMLElement, section: "cases" | "personas" | "world" | "objects", origin: { left: number, top: number }, openCaseId?: string | null }} deps `openCaseId` and `openVariantId`: the case and the variant on screen, the ones whose panes can be drawn (a ref without `#<variant>` is the base flow's)
 * @returns {Anchor | null}
 */
export function resolveUseCasesAnchor(view, { root, section, origin, openCaseId = null, openVariantId = null }) {
  const subject = useCaseSubject(view.event);
  const kind = subject?.kind;
  const find = (selector) => root.querySelector(selector);
  if (section === "cases" && openCaseId !== null) {
    /** @type {{ ref: string, rect: { left: number, top: number, width: number, height: number } }[]} */
    const panes = [];
    const seen = new Set();
    for (const ref of view.event.nodes ?? []) {
      const parsed = parsePaneRef(ref);
      if (parsed?.kind !== "use_case" || parsed.name !== openCaseId || parsed.pane === null || (parsed.variant ?? null) !== openVariantId) continue;
      const box = paneBox(root, parsed.pane);
      if (!box || seen.has(box.el)) continue; // two panes that are one element (the inputs and the header line) are drawn once
      seen.add(box.el);
      panes.push({ ref, rect: box.rect });
    }
    if (panes.length > 0) {
      const first = panes[0];
      const pane = parsePaneRef(first.ref)?.pane ?? "header";
      const label = pane === "header" ? `use case ${openCaseId}` : `${pane.replace(":", " ")} of use case ${openCaseId}`;
      const outlines = panes.map(({ ref, rect }) => outlineOf(view, `usecases:pane:${ref}`, rect, origin));
      return { placement: { view, surface: "usecases", anchorId: `pane:${first.ref}`, where: label, ...cardPoint(first.rect, origin) }, outline: outlines[0], more: outlines.slice(1).filter(Boolean) };
    }
  }
  if (section === "cases" && (!subject || kind === "use_case")) {
    const head = find("#sb-head");
    if (!head) return null;
    const rect = head.getBoundingClientRect();
    const id = subject?.name ?? "";
    return { placement: { view, surface: "usecases", anchorId: `case:${id}`, where: id ? `use case ${id}` : "the open use case", ...cardPoint(rect, origin) }, outline: outlineOf(view, `usecases:case:${id}`, rect, origin) };
  }
  if (subject && (kind === "persona" || kind === "data_object")) {
    const persona = kind === "persona";
    const attr = persona ? "data-persona" : "data-object";
    const id = quote(subject.name);
    const where = `the ${persona ? "persona" : "data object"} ${subject.name}`;
    const anchorId = `${kind}:${subject.name}`;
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
