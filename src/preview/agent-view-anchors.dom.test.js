// @vitest-environment jsdom
//
// CHR-1345 — what the resolvers read off the DOM of the open mockup, the Use Cases view and the Design System view, and how a view's layer draws it. jsdom has no layout: the elements get the rects the real browser would give them.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { resolveMockupAnchor, resolveUseCasesAnchor, resolveDesignSystemAnchor, createViewPresence } from "./agent-view-anchors.js";
import { buildSpots } from "./agent-registry.js";

const origin = { left: 10, top: 20 };
const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
const at = (el, r, content = r) => {
  el.getBoundingClientRect = () => r;
  el.contentRect = content; // what a Range over its contents measures
  return el;
};
/** jsdom has no Range geometry: a Range reports the `contentRect` of the node it selected. */
function stubRanges(doc) {
  doc.createRange = () => {
    let node;
    return { selectNodeContents: (n) => (node = n), getBoundingClientRect: () => node.contentRect };
  };
}
const view = (target, over = {}) => ({ key: "name:ux", name: "ux", initial: "U", slot: 1, order: 0, variant: "writing", idle: false, event: { tool: "patch_html", kind: "write", target, nodes: [], at: 1000 }, ...over });
const $ = (sel) => document.querySelector(sel);

afterEach(() => vi.useRealTimers());

describe("resolveMockupAnchor", () => {
  let columns;
  beforeEach(() => {
    document.body.innerHTML = "<div id='host'></div>";
    const column = (variantId, letter, left) => {
      const iframe = document.createElement("iframe");
      document.body.append(iframe);
      at(iframe, rect(left, 120, 180, 120)); // a 360 px wide variant at 50 %
      Object.defineProperty(iframe, "offsetWidth", { value: 360 });
      iframe.contentDocument.body.innerHTML = '<div id="card"></div>';
      at(iframe.contentDocument.getElementById("card"), rect(40, 60, 100, 40));
      return { variantId, letter, iframe };
    };
    columns = [column("a", "A", 110), column("b", "B", 310)];
  });
  const deps = (id) => ({ columns, origin, resolveNode: (surface, doc) => ({ id: doc.getElementById(id) ? id : null }) });

  it("hangs at the node inside the named variant's column, with an outline of the node's on-screen box", () => {
    const anchor = resolveMockupAnchor(view({ kind: "mockup", name: "orders", variant: "b" }), deps("card"));
    expect(anchor.placement).toMatchObject({ surface: "mockup:orders", anchorId: "b#card", where: "card in variant B of orders", x: 300 + 20 - 5, y: 100 + 30 - 26, align: "start" });
    expect(anchor.outline).toEqual({ key: "mockup:orders#b#card", kind: "write", left: 300 + 20 - 2, top: 100 + 30 - 2, width: 50 + 4, height: 20 + 4 });
  });

  it("a call without a node sits on the variant frame's top edge, without an outline", () => {
    const anchor = resolveMockupAnchor(view({ kind: "mockup", name: "orders", variant: "a" }), deps("none"));
    expect(anchor.placement).toMatchObject({ anchorId: "a#", where: "variant A of orders", x: 100 + 180 - 8, align: "end" });
    expect(anchor.outline).toBeNull();
  });

  it("a call about the whole mockup (no variant) hangs on its first variant", () => {
    expect(resolveMockupAnchor(view({ kind: "mockup", name: "orders" }), deps("none")).placement.anchorId).toBe("a#");
  });

  it("a read is a solid teal outline; a failed call or a resting agent has none", () => {
    expect(resolveMockupAnchor(view({ kind: "mockup", name: "orders", variant: "a" }, { variant: "reading" }), deps("card")).outline.kind).toBe("read");
    expect(resolveMockupAnchor(view({ kind: "mockup", name: "orders", variant: "a" }, { variant: "failed" }), deps("card")).outline).toBeNull();
  });

  it("is null for a variant the mockup does not have, or a frame that left the document", () => {
    expect(resolveMockupAnchor(view({ kind: "mockup", name: "orders", variant: "zz" }), deps("card"))).toBeNull();
    columns[0].iframe.remove();
    expect(resolveMockupAnchor(view({ kind: "mockup", name: "orders", variant: "a" }), deps("card"))).toBeNull();
  });
});

describe("resolveUseCasesAnchor", () => {
  beforeEach(() => {
    document.body.innerHTML = `<div id="root">
      <div class="sb-step" data-step="s2"></div>
      <header id="sb-head"><span class="sb-person" data-persona="member"><i></i><b>Mara</b></span></header>
      <div class="sb-produces" data-object="loan"><span class="sb-produces-name">Loan</span><span class="sb-hit">status: open</span></div>
      <div class="uc-persona-card" data-persona="member"></div><button class="uc-persona-row" data-persona="leo"></button>
      <div class="uc-object-card" data-object="loan"></div>
    </div>`;
    at($("#sb-head"), rect(110, 220, 1000, 150));
    at($(".sb-step"), rect(360, 400, 260, 280));
    stubRanges(document);
    at($(".sb-person"), rect(110, 300, 400, 16), rect(110, 300, 90, 16)); // stretched over its whole row, the text ends well before
    at($(".sb-produces"), rect(210, 500, 300, 40));
    at($(".sb-hit"), rect(300, 520, 110, 16)); // the chips wrapped under the name: the last one ends the entry
    at($(".uc-persona-card"), rect(110, 400, 260, 140));
    at($(".uc-persona-row"), rect(110, 600, 200, 20));
    at($(".uc-object-card"), rect(410, 400, 260, 140));
  });
  const run = (target, section = "cases", over = {}) => resolveUseCasesAnchor(view(target, over), { root: $("#root"), section, origin });

  it("a use case, or a call on the use cases in general, hangs at the open case's header with an outline", () => {
    const anchor = run({ kind: "use_case", name: "borrow" });
    expect(anchor.placement).toMatchObject({ surface: "usecases", anchorId: "case:borrow", where: "use case borrow", x: 100 + 12, y: 200 - 15, align: "start" });
    expect(anchor.placement.noFlag).toBeUndefined();
    expect(anchor.outline).toEqual({ key: "usecases:case:borrow", kind: "write", left: 100 - 4, top: 200 - 4, width: 1008, height: 158 });
    expect(run(null).placement.where).toBe("the open use case");
  });

  it("a use case call naming a step hangs at that step's card with an outline; a step the case does not show falls back to the header", () => {
    const anchor = run({ kind: "use_case", name: "borrow", step: "s2" });
    expect(anchor.placement).toMatchObject({ anchorId: "step:borrow/s2", where: "step s2 of use case borrow", x: 350 + 12, y: 380 - 15, align: "start" });
    expect(anchor.outline).toEqual({ key: "usecases:step:borrow/s2", kind: "write", left: 346, top: 376, width: 268, height: 288 });
    expect(run({ kind: "use_case", name: "borrow", step: "gone" }).placement.anchorId).toBe("case:borrow");
    expect(run({ kind: "use_case", name: "borrow", step: 's"2' }).placement.anchorId).toBe("case:borrow");
  });

  it("a persona hangs after its line in the Who cell (the text's end, not the stretched row's), with no name flag", () => {
    const anchor = run({ kind: "persona", name: "member" });
    expect(anchor.placement).toMatchObject({ anchorId: "persona:member", where: "the persona member", x: 100 + 90 + 4, y: 280 + (16 - 20) / 2, noFlag: true });
    expect(anchor.outline).toBeNull();
  });

  it("a data object hangs after the last part of its Produces entry (its name and chips), never over a chip", () => {
    expect(run({ kind: "data_object", name: "loan" }).placement).toMatchObject({ anchorId: "data_object:loan", x: 290 + 110 + 4, y: 500 + (16 - 20) / 2, noFlag: true });
  });

  it("on a pool page it hangs on the card's top edge, else on the row", () => {
    expect(run({ kind: "persona", name: "member" }, "personas").placement).toMatchObject({ x: 100 + 12, y: 380 - 15 });
    expect(run({ kind: "persona", name: "leo" }, "personas").placement.x).toBe(100 + 200 + 4);
    expect(run({ kind: "data_object", name: "loan" }, "objects").placement).toMatchObject({ x: 400 + 12, y: 380 - 15 });
  });

  it("is null where the element is not on screen: another section, a persona the case does not show, no header", () => {
    expect(run({ kind: "persona", name: "ghost" })).toBeNull();
    expect(run({ kind: "data_object", name: "loan" }, "personas")).toBeNull();
    expect(run({ kind: "use_case", name: "x" }, "personas")).toBeNull();
    $("#sb-head").remove();
    expect(run({ kind: "use_case", name: "x" })).toBeNull();
  });

  it("quotes an id into the selector", () => {
    expect(run({ kind: "persona", name: 'a"b' })).toBeNull();
  });
});

describe("resolveDesignSystemAnchor", () => {
  beforeEach(() => {
    document.body.innerHTML = `<div id="root">
      <section class="ds-section" data-section="tokens"><div class="ds-swatch" data-token="color.accent"></div><div class="ds-swatch" data-token="color.text"></div></section>
      <section class="ds-section"><div class="ds-component" data-component-name="dialog"><h3>dialog</h3></div></section>
    </div>`;
    at($(".ds-section"), rect(110, 120, 900, 400));
    at($(".ds-component"), rect(120, 640, 880, 200));
    at($('[data-token="color.accent"]'), rect(120, 300, 150, 24));
    stubRanges(document);
    at($("h3"), rect(120, 640, 880, 18), rect(120, 640, 36, 18)); // a block heading, its text 36 px wide
  });
  const run = (target, over) => resolveDesignSystemAnchor(view(target, over), { root: $("#root"), origin });

  it("a component or pattern hangs after its entry's name, with an outline round the entry", () => {
    const anchor = run({ kind: "component", name: "dialog" });
    expect(anchor.placement).toMatchObject({ surface: "design-system", anchorId: "component:dialog", where: "the component dialog", x: 110 + 36 + 4, y: 620 + (18 - 20) / 2 });
    expect(anchor.outline).toMatchObject({ kind: "write", left: 106, top: 616, width: 888, height: 208 });
  });

  it("a call on the tokens (no target) hangs on the Tokens card's top edge", () => {
    expect(run(null).placement).toMatchObject({ anchorId: "tokens", where: "the design system tokens", x: 100 + 12, y: 100 - 15 });
    expect(run(null).outline).toBeNull();
  });

  it("a call on one token hangs above its row with an outline round it; a token the view does not list falls back to the Tokens card", () => {
    const anchor = run({ kind: "token", name: "color.accent" }, { variant: "reading" });
    expect(anchor.placement).toMatchObject({ anchorId: "token:color.accent", where: "the token color.accent", x: 110 - 4, y: 280 - 25, align: "start" });
    expect(anchor.outline).toEqual({ key: "design-system:token:color.accent", kind: "read", left: 108, top: 278, width: 154, height: 28 });
    expect(run({ kind: "token", name: "color.ghost" }).placement.anchorId).toBe("tokens");
  });

  it("is null for an entry the view does not list, a target of another kind, no Tokens card", () => {
    expect(run({ kind: "component", name: "ghost" })).toBeNull();
    expect(run({ kind: "screen", name: "home" })).toBeNull();
    $('[data-section="tokens"]').remove();
    expect(run(null)).toBeNull();
  });
});

describe("createViewPresence", () => {
  let clip, layer, outlines;
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="clip" hidden><div id="outlines"></div><div id="layer"></div></div>';
    clip = $("#clip");
    layer = $("#layer");
    outlines = $("#outlines");
  });
  const spots = () => buildSpots([{ view: view(null), surface: "usecases", anchorId: "a", x: 12, y: 34, where: "x" }]);

  it("opens its clip box to measure, draws the avatars and the outlines, and takes both away when the view closes", () => {
    const presence = createViewPresence({ clipEl: clip, layerEl: layer, outlinesEl: outlines });
    presence.open();
    expect(clip.hidden).toBe(false);
    presence.render(spots(), [{ key: "o", kind: "write", left: 5, top: 6, width: 70, height: 20 }]);
    expect(layer.querySelectorAll(".agent-presence")).toHaveLength(1);
    const [outline] = outlines.children;
    expect(outline).toMatchObject({ className: "agent-outline" });
    expect(outline.dataset.kind).toBe("write");
    expect(outline.style.translate).toBe("5px 6px");
    expect(outline.style.width).toBe("70px");
    expect(outline.getAttribute("aria-hidden")).toBe("true");
    presence.render(spots(), [{ key: "o", kind: "read", left: 9, top: 6, width: 70, height: 20 }]);
    expect(outlines.children).toHaveLength(1);
    expect(outlines.children[0].dataset.kind).toBe("read");
    presence.render(spots(), []);
    expect(outlines.children).toHaveLength(0);
    presence.hide();
    expect(layer.children).toHaveLength(0);
    expect(clip.hidden).toBe(true);
  });

  it("marks a layer over a user's document (the mockup columns) so it keeps the light look", () => {
    createViewPresence({ clipEl: clip, layerEl: layer, outlinesEl: outlines, onFrame: true });
    expect(layer.classList.contains("agent-layer-frame")).toBe(true);
  });
});
