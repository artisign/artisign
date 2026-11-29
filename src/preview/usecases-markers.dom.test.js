// @vitest-environment jsdom
//
// Element markers on the shots (CHR-1306, design uc-element-ring): an element step gets the ring over its node, a screen step
// none, a missing element or an unstable mapping the warning variant, and several element steps on one screen each get their
// own marker on their own shot. jsdom has no layout, so the render's document is a stand-in that answers getElementById with boxes.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createShotLoader } from "./usecases-shot.js";

const flush = () => new Promise((r) => setTimeout(r, 0));
let loader;

beforeEach(() => {
  document.body.innerHTML = "";
  loader = createShotLoader({ project: "/p", fetchRender: vi.fn(async () => ({ ok: true, html: "<main></main>" })) });
});

/** Builds a shot, lets its render "load" and gives it a render document whose elements sit at `boxes`. */
async function shotWith(spec, boxes = {}, size = { width: 800, height: 1200 }) {
  const figure = loader.build({ exists: true, ...spec });
  document.body.append(figure);
  await flush();
  const iframe = figure.querySelector("iframe");
  const doc = {
    documentElement: { scrollWidth: size.width, scrollHeight: size.height },
    getElementById: (id) => (boxes[id] ? { ownerDocument: { defaultView: window, documentElement: {} }, parentElement: null, getBoundingClientRect: () => ({ ...boxes[id], right: boxes[id].left + boxes[id].width, bottom: boxes[id].top + boxes[id].height }) } : null),
  };
  Object.defineProperty(iframe, "contentDocument", { value: doc });
  iframe.dispatchEvent(new Event("load"));
  return figure;
}

describe("element markers", () => {
  it("an element step gets the ring over its node, in the render's own pixels", async () => {
    const shot = await shotWith({ screen: "shop", node: "buy", scope: "element" }, { buy: { left: 40, top: 300, width: 100, height: 40 } });
    const ring = shot.querySelector(".sb-ring");
    expect(ring.hidden).toBe(false);
    expect(ring.dataset.stale).toBe("false");
    expect(ring.dataset.missing).toBeUndefined();
    expect(ring.style.left).toBe("40px");
    expect(ring.style.top).toBe("300px");
    expect(ring.style.width).toBe("100px");
    expect(ring.style.height).toBe("40px");
    expect(ring.querySelector(".sb-ring-dot")).not.toBeNull();
    expect(ring.getAttribute("aria-label")).toBe("buy");
  });

  it("the ring is scaled with the render, so it keeps its place at any card or drawer size", async () => {
    const card = await shotWith({ screen: "shop", node: "buy", scope: "element" }, { buy: { left: 40, top: 300, width: 100, height: 40 } });
    const drawer = await shotWith({ screen: "shop", node: "buy", scope: "element", size: "drawer", dims: { width: 408, height: 230 } }, { buy: { left: 40, top: 300, width: 100, height: 40 } });
    for (const [shot, scale] of [[card, 139 / 1200], [drawer, 230 / 1200]]) {
      const stage = shot.querySelector(".sb-shot-stage");
      expect(stage.contains(shot.querySelector(".sb-ring"))).toBe(true);
      expect(stage.style.transform).toContain(`scale(${scale})`);
      expect(parseFloat(stage.style.getPropertyValue("--inv"))).toBeCloseTo(1 / scale, 5);
    }
  });

  it("a screen step gets no marker", async () => {
    const shot = await shotWith({ screen: "cart", scope: "screen" });
    expect(shot.querySelector(".sb-ring")).toBeNull();
  });

  it("an element that is missing from the render gets the warning pip instead of a ring", async () => {
    const shot = await shotWith({ screen: "shop", node: "coupon", scope: "element" }, {});
    const ring = shot.querySelector(".sb-ring");
    expect(ring.hidden).toBe(false);
    expect(ring.dataset.missing).toBe("true");
    expect(ring.dataset.stale).toBe("true");
    expect(ring.style.left).toBe("");
    expect(ring.style.width).toBe("");
  });

  it("a stale mapping whose element is gone says so; an unstable mapping gets the warning ring on its element", async () => {
    const stale = await shotWith({ screen: "shop", node: "coupon", scope: "stale" }, {});
    expect(stale.querySelector(".sb-ring").dataset.missing).toBe("true");
    expect(stale.querySelector(".sb-ring").getAttribute("aria-label")).toBe("coupon (not found)");
    const unstable = await shotWith({ screen: "shop", node: "n-3", scope: "element", unstable: true }, { "n-3": { left: 0, top: 0, width: 50, height: 20 } });
    const ring = unstable.querySelector(".sb-ring");
    expect(ring.dataset.stale).toBe("true");
    expect(ring.dataset.missing).toBeUndefined();
    expect(ring.style.width).toBe("50px");
    expect(ring.getAttribute("aria-label")).toBe("n-3 (generated id)");
  });

  it("two element steps on one screen each get their own marker on their own shot", async () => {
    const boxes = { buy: { left: 40, top: 300, width: 100, height: 40 }, total: { left: 0, top: 1000, width: 800, height: 50 } };
    const [one, two] = [await shotWith({ screen: "shop", node: "buy", scope: "element" }, boxes), await shotWith({ screen: "shop", node: "total", scope: "element" }, boxes)];
    expect(document.querySelectorAll(".sb-ring")).toHaveLength(2);
    expect(one.querySelectorAll(".sb-ring")).toHaveLength(1);
    expect(two.querySelectorAll(".sb-ring")).toHaveLength(1);
    expect(one.querySelector(".sb-ring").style.top).toBe("300px");
    expect(two.querySelector(".sb-ring").style.top).toBe("1000px");
  });

  it("a later fit (zoom, reload of the case) puts the ring back where the node is", async () => {
    const boxes = { buy: { left: 40, top: 300, width: 100, height: 40 } };
    const shot = await shotWith({ screen: "shop", node: "buy", scope: "element" }, boxes);
    boxes.buy = { left: 10, top: 20, width: 30, height: 40 };
    const iframe = shot.querySelector("iframe");
    iframe.contentDocument.documentElement.scrollHeight = 1300; // the next fitting pass sees a changed height and fits again
    iframe.dispatchEvent(new Event("load"));
    expect(shot.querySelector(".sb-ring").style.left).toBe("10px");
  });
});
