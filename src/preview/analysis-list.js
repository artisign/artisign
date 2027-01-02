// CHR-1226 — a list of rows of unknown height that draws only what is near the viewport, from VIRTUAL_FROM rows on. The rows the keyboard
// is on stay drawn even when scrolled away, so focus is never lost.

import { h } from "./usecases-dom.js";

export const VIRTUAL_FROM = 200;
const ESTIMATE = 72;
const OVERSCAN = 600;
const FALLBACK_HEIGHT = 900; // before the scroller is laid out

/**
 * @param {{ items: any[], render: (item: any, index: number) => HTMLElement, keyOf: (item: any) => string, scroller: () => HTMLElement, heights: Map<string, number>, keep: () => (string | null)[], onDraw?: () => void }} args
 */
export function createRowList({ items, render, keyOf, scroller, heights, keep, onDraw }) {
  const el = h("ul", { class: "an-rows" });
  const virtual = items.length >= VIRTUAL_FROM;
  const heightOf = (i) => heights.get(keyOf(items[i])) ?? ESTIMATE;
  let offsets = [0];
  let drawn = "";

  function measure() {
    offsets = [0];
    for (let i = 0; i < items.length; i++) offsets.push(offsets[i] + heightOf(i));
  }

  function draw(force = false) {
    if (!virtual) {
      if (force) el.replaceChildren(...items.map(render));
      return;
    }
    measure();
    const box = scroller();
    const from = box.getBoundingClientRect().top - el.getBoundingClientRect().top - OVERSCAN;
    const to = from + (box.clientHeight || FALLBACK_HEIGHT) + 2 * OVERSCAN;
    const wanted = new Set();
    for (let i = 0; i < items.length; i++) if (offsets[i + 1] >= from && offsets[i] <= to) wanted.add(i);
    const kept = new Set(keep());
    items.forEach((item, i) => {
      if (kept.has(keyOf(item))) wanted.add(i);
    });
    const indexes = [...wanted].sort((a, b) => a - b);
    const signature = indexes.join(",");
    if (!force && signature === drawn) return;
    drawn = signature;
    const focused = el.contains(document.activeElement) ? document.activeElement : null;
    const old = new Map([...el.children].map((row) => [row.dataset.index, row]));
    const children = [];
    let end = 0;
    const gap = (height) => h("li", { class: "an-gap", "aria-hidden": "true", style: { height: `${height}px` } });
    for (const i of indexes) {
      if (i > end) children.push(gap(offsets[i] - offsets[end]));
      const row = (!force && old.get(String(i))) || render(items[i], i);
      row.dataset.index = String(i);
      row.setAttribute("aria-setsize", String(items.length));
      row.setAttribute("aria-posinset", String(i + 1));
      children.push(row);
      end = i + 1;
    }
    if (end < items.length) children.push(gap(offsets[items.length] - offsets[end]));
    el.replaceChildren(...children);
    if (focused?.isConnected) focused.focus({ preventScroll: true });
    onDraw?.();
  }

  /** Remembers the real heights of the drawn rows. */
  function remember() {
    if (!virtual) return;
    for (const row of el.querySelectorAll("li[data-index]")) {
      const height = row.offsetHeight;
      if (height > 0) heights.set(keyOf(items[Number(row.dataset.index)]), height);
    }
  }

  draw(true);
  return {
    el,
    virtual,
    update() {
      remember();
      draw();
    },
    /** Draws the row of this key, wherever it is. */
    ensure(key) {
      if (virtual && items.some((item) => keyOf(item) === key)) draw();
    },
  };
}
