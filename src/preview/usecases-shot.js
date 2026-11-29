// Use Cases tab — the screen shot of a storyboard card (design component uc-shot, build rule: "the build renders the real mapped
// screen, scaled into the card"): the same fetch path and the same sandboxed fitting iframe as the mapping view, the screen HTML
// never touched. The render is scaled to fit the card's box; an element target gets the ring (uc-element-ring) over the node's
// box, drawn with the inspector's own overlay routine inside the scaled stage. Renders load lazily: an observer starts the fetch
// when the card approaches the viewport (without IntersectionObserver every render starts at once).

import { h, icon, fill } from "./usecases-dom.js";
import { createFittingIframe } from "./iframe-fit.js";
import { updateInspectOverlay } from "./inspector.js";
import { changedKeys, formatValue } from "./usecases-data.js";

/**
 * Scrolls the scroll containers inside the render (never the page around the iframe, never the markup) so `el` is in view: a
 * mapped element can sit in a sheet's scroll area below the fold. Only inner scroll offsets change.
 */
export function revealInScrollParents(el) {
  const view = el.ownerDocument.defaultView;
  for (let parent = el.parentElement; parent && parent !== el.ownerDocument.documentElement; parent = parent.parentElement) {
    if (parent.scrollHeight <= parent.clientHeight + 1) continue;
    const overflow = view.getComputedStyle(parent).overflowY;
    if (overflow === "visible") continue; // overflow:hidden boxes still scroll by script, which is all a static render needs
    const box = parent.getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    if (rect.bottom > box.bottom) parent.scrollTop += rect.bottom - box.bottom + 12;
    else if (rect.top < box.top) parent.scrollTop -= box.top - rect.top + 12;
  }
}

/** The box of a shot in CSS px: the design tokens size.uc-shot-w/h (card) and size.uc-shot-mini-w/h (a branch lane's step). */
export const SHOT_SIZES = { card: { width: 222, height: 139 }, mini: { width: 130, height: 81 }, drawer: { width: 408, height: 230 } };

/** `uc-no-shot` (default variant): the dashed placeholder of a step without a screen, with its data change when it has one. */
export function noShot(step, objectsById, { size = "card" } = {}) {
  const dims = SHOT_SIZES[size];
  const change = dataChange(step, objectsById);
  const props = { class: "sb-no-shot", dataset: { kind: "none", size, change: change ? "true" : "false" }, style: { width: `${dims.width}px`, height: `${dims.height}px` } };
  const card = size === "card";
  if (!change) return h("div", props, h("span", { class: "sb-no-shot-label" }, icon("link_off"), "No screen"), card ? h("span", { class: "sb-no-shot-detail" }, "no data change") : null);
  return h(
    "div",
    props,
    h("span", { class: "sb-no-shot-label" }, icon("database"), card ? `No screen, changes ${change.object}` : "No screen"),
    card
      ? h(
          "span",
          { class: "sb-no-shot-change" },
          h("span", { class: "sb-pill", dataset: { side: "before" } }, change.before),
          icon("arrow_forward"),
          h("span", { class: "sb-pill", dataset: { side: "after" } }, change.after),
          change.more > 0 ? h("span", { class: "sb-no-shot-more" }, `+${change.more} more`) : null,
        )
      : null,
  );
}

/** The first changed field of a step's data: `key: before` → `key: after`, and how many more fields changed. `null` without a data change. */
export function dataChange(step, objectsById) {
  for (const entry of step.data ?? []) {
    const keys = [...changedKeys(entry.before, entry.after)];
    if (keys.length === 0) continue;
    const [key] = keys;
    const had = entry.before && Object.hasOwn(entry.before, key);
    return {
      object: objectsById?.get?.(entry.object)?.name ?? entry.object,
      before: had ? `${key}: ${formatValue(entry.before[key])}` : `${key}: —`,
      after: `${key}: ${formatValue(entry.after[key])}`,
      more: keys.length - 1,
    };
  }
  return null;
}

/** The "Screen not found" state of a step whose screen is not in the project: the plain `uc-no-shot` with the screen name, never a broken render. */
function missingShot(screen, size, dims = SHOT_SIZES[size]) {
  return h("div", { class: "sb-no-shot", dataset: { kind: "missing", size }, style: { width: `${dims.width}px`, height: `${dims.height}px` } }, h("span", { class: "sb-no-shot-label" }, icon("link_off"), "Screen not found"), size !== "mini" ? h("span", { class: "sb-no-shot-detail sb-mono" }, screen) : null);
}

/**
 * @param {{ project: string, fetchRender: (screen: string, project: string) => Promise<{ ok: true, html: string } | { ok: false, message: string }> }} options
 */
export function createShotLoader({ project, fetchRender }) {
  let alive = true;
  /** @type {Map<Element, () => void>} */
  const waiting = new Map();
  const observer =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              observer.unobserve(entry.target);
              waiting.get(entry.target)?.();
              waiting.delete(entry.target);
            }
          },
          { rootMargin: "240px" },
        )
      : null;

  /**
   * @param {{ screen: string, node?: string, scope: "element" | "screen" | "stale", unstable?: boolean, exists: boolean, size?: "card" | "mini" | "drawer", label?: string, dims?: { width: number, height: number } }} spec `dims` overrides the size's box (the expanded drawer)
   * @returns {HTMLElement}
   */
  function build({ screen, node, scope, unstable = false, exists, size = "card", label, dims = SHOT_SIZES[size] }) {
    if (!exists) return missingShot(screen, size, dims);
    const figure = h("figure", { class: "sb-shot", dataset: { size, screen, scope, state: "idle" }, style: { width: `${dims.width}px`, height: `${dims.height}px` } });
    const stage = h("div", { class: "sb-shot-stage" });
    const iframe = createFittingIframe(() => fit());
    iframe.title = `${screen} (live render)`;
    iframe.tabIndex = -1;
    stage.append(iframe);
    // The ring sits in the stage, so it is drawn in the render's own pixels and scaled with it (--inv keeps its lines one device px wide).
    // A stale mapping or a generated (unstable) node id gets the design's amber dashed variant instead of the ring.
    const warn = scope === "stale" || unstable;
    const ring = node ? h("span", { class: "sb-ring", role: "img", "aria-label": scope === "stale" ? `${node} (not found)` : unstable ? `${node} (generated id)` : node, dataset: { stale: warn ? "true" : "false" }, hidden: true }, h("span", { class: "sb-ring-dot" })) : null;
    if (ring) stage.append(ring);
    figure.append(stage, h("figcaption", { class: "uc-visually-hidden" }, label ?? screen));

    function fit() {
      const naturalWidth = parseFloat(iframe.style.width) || dims.width;
      const naturalHeight = parseFloat(iframe.style.height) || dims.height;
      // The whole screen stays visible: scaled to the smaller side, centred in the box.
      const scale = Math.min(dims.width / naturalWidth, dims.height / naturalHeight);
      stage.style.width = `${naturalWidth}px`;
      stage.style.height = `${naturalHeight}px`;
      stage.style.transform = `translate(${((dims.width - naturalWidth * scale) / 2).toFixed(2)}px, ${((dims.height - naturalHeight * scale) / 2).toFixed(2)}px) scale(${scale})`;
      stage.style.setProperty("--inv", String(1 / scale));
      if (!iframe.srcdoc || !ring) return;
      const doc = iframe.contentDocument;
      const el = doc?.getElementById(node);
      if (el) revealInScrollParents(el);
      updateInspectOverlay(ring, doc, node);
      if (ring.hidden) {
        // The element is not in the render: a warning pip in the corner instead of a ring.
        ring.dataset.stale = "true";
        ring.dataset.missing = "true";
        for (const side of ["left", "top", "width", "height"]) ring.style[side] = "";
        ring.hidden = false;
      } else {
        // Found again (the render grew or changed after an earlier fit): back to the ring, the warning variant only where the mapping asks for it.
        delete ring.dataset.missing;
        ring.dataset.stale = warn ? "true" : "false";
      }
    }

    function load() {
      if (!alive || figure.dataset.state !== "idle") return;
      figure.dataset.state = "loading";
      Promise.resolve(fetchRender(screen, project))
        .then((result) => (result.ok ? result.html : Promise.reject(new Error(result.message))))
        .then((html) => {
          if (!alive) return;
          iframe.srcdoc = html;
          figure.dataset.state = "ready";
        })
        .catch((error) => {
          if (!alive) return;
          figure.dataset.state = "error";
          fill(figure, h("span", { class: "sb-no-shot-label" }, icon("error"), "Could not render"), size !== "mini" ? h("span", { class: "sb-no-shot-detail" }, String(error?.message ?? error)) : null);
        });
    }

    if (observer) {
      waiting.set(figure, load);
      observer.observe(figure);
    } else load();
    return figure;
  }

  return {
    build,
    /** Stops every pending fetch and observation: the storyboard was replaced. */
    dispose() {
      alive = false;
      observer?.disconnect();
      waiting.clear();
    },
  };
}
