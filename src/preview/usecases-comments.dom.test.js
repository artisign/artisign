// @vitest-environment jsdom
//
// CHR-1328 — comments on the cards of the four Use Cases views: which element is a card and what it is called, and the controller on top of the
// shared comment canvas (pins on the cards, count dots far out, comment mode starting a thread, a detached thread on the header). jsdom has no
// layout, so the cards' boxes are stubbed. The storyboard is the real one; the pool cards are minimal markup with the real classes (the browser
// check of the PR runs against the real pools).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createStoryboard } from "./usecases-storyboard.js";
import { makePool, baseBundle, rawUseCase } from "./usecases.test-helper.js";
import { installDialogStubs } from "./dialog-stub.test-helper.js";
import { createCardHost } from "./comment-hosts.js";
import { cardAt, findCard, cardLabel, createUseCaseComments } from "./usecases-comments.js";

installDialogStubs();

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const bundle = {
  ...baseBundle,
  use_case: {
    ...baseBundle.use_case,
    id: "loan",
    steps: [
      { id: "ask", actor: "dana", action: "Asks for a book", target: { screen: "editor" } },
      { id: "confirm", actor: "system", action: "Confirms the loan", target: { screen: "editor" } },
    ],
    outcome: "The book is on loan",
    branches: [{ id: "late", title: "Returned late", from: "confirm", steps: [{ id: "fine", actor: "system", action: "Charges a fine", target: { screen: "editor" } }] }],
  },
};

let rootEl;
let layerEl;
let bannerEl;
let rects;

/** The pool pages' cards, with the classes and data attributes the real pools set. */
const POOLS = `
  <div class="uc-pool-page"><header class="uc-pool-header"><h1>Personas</h1></header>
    <section class="uc-dimension-cell" data-dimension="channel" aria-labelledby="d1"><h3 class="uc-dim-title" id="d1">Channel</h3></section>
    <section class="uc-dimension-cell is-other-scope" data-dimension="personas" aria-labelledby="uc-dim-persona-scope"><h3 class="uc-dim-title" id="uc-dim-persona-scope">Persona dimensions</h3></section>
    <article class="uc-pool-card uc-persona-card" data-persona="ana"><h3 class="uc-pool-card-name"><button class="uc-persona-open">Ana</button></h3></article>
    <article class="uc-pool-card uc-cstc" data-constellation="branch"><h3><button class="uc-persona-open">Small branch</button></h3></article>
    <article class="uc-object-card" data-object="book"><h3 class="uc-object-name">Book</h3></article>
    <div class="uc-ps-table" aria-label="Entities"><table><tbody><tr class="uc-pool-row" data-id="library"><th><button class="uc-ps-open">Library</button></th></tr><tr class="uc-pool-row is-warning-row" data-warning-for="library"><td>warn</td></tr></tbody></table></div>
    <div class="uc-ps-table" aria-label="Relationship types"><table><tbody><tr class="uc-pool-row" data-id="borrows"><th><button class="uc-ps-open">borrows</button></th></tr></tbody></table></div>
  </div>`;

beforeEach(() => {
  document.body.innerHTML = '<div id="root"><div id="layer" hidden></div><div id="banner" hidden></div></div>';
  rootEl = document.getElementById("root");
  layerEl = document.getElementById("layer");
  bannerEl = document.getElementById("banner");
  rects = new Map();
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.getBoundingClientRect = function () {
    const r = this === layerEl ? { left: 0, top: 0, width: 1000, height: 800 } : (rects.get(this) ?? { left: 0, top: 0, width: 0, height: 0 });
    return { ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height };
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function showCase() {
  const content = document.createElement("div");
  rootEl.append(content);
  const sb = createStoryboard({ root: content, fetchRender: async () => ({ ok: true, html: "<main></main>" }) });
  sb.show({ project: "/p", bundle, base: bundle, source: rawUseCase, variantId: null, pool: makePool(), paused: null, handlers: {} });
  return content;
}

describe("the cards of the use case", () => {
  beforeEach(showCase);

  it("every card carries its anchor ref (ADR-013)", () => {
    const at = (selector) => cardAt($(selector, rootEl), rootEl)?.id;
    expect(at(".sb-head")).toBe("use_case:loan");
    expect(at('[data-step="confirm"]')).toBe("use_case:loan/confirm");
    expect(at('[data-step="fine"]')).toBe("use_case:loan/fine"); // a step inside a branch is a step, not the branch
    expect(at(".sb-lane[data-branch]")).toBe("use_case:loan/branch:late");
    expect(at(".sb-outcome")).toBe("use_case:loan/field:outcome");
    expect(cardAt($('[data-step="confirm"] .sb-actor', rootEl), rootEl)?.id).toBe("use_case:loan/confirm"); // text inside a card is the card
    expect(cardAt($(".sb-flow", rootEl), rootEl)).toBeNull();
  });

  it("finds a card from its anchor, and is named the way the pane and the popover say it", () => {
    expect(findCard("use_case:loan/confirm", rootEl)).toBe($('[data-step="confirm"]', rootEl));
    expect(findCard("use_case:other/confirm", rootEl)).toBeNull(); // another case is not on screen
    expect(findCard("use_case:loan/removed", rootEl)).toBeNull();
    expect(cardLabel("use_case:loan", rootEl)).toBe("Case header");
    expect(cardLabel("use_case:loan/field:outcome", rootEl)).toBe("Outcome");
    expect(cardLabel("use_case:loan/confirm", rootEl)).toMatch(/^Step 2 · \S/);
    expect(cardLabel("use_case:loan/fine", rootEl)).toMatch(/^Step \d+[A-Z]\.1 · \S/);
    expect(cardLabel("use_case:loan/branch:late", rootEl)).toMatch(/^Branch \d+[A-Z]$/);
  });

  it("a card that is not on screen is named from its id", () => {
    expect(cardLabel("use_case:loan/removed", rootEl)).toBe("Step · removed");
    expect(cardLabel("persona:gone", rootEl)).toBe("Persona · gone");
  });
});

describe("the cards of the pools", () => {
  beforeEach(() => {
    rootEl.insertAdjacentHTML("beforeend", POOLS);
  });

  it("anchors and names persona, dimension, constellation, entity, relationship type and data object cards", () => {
    const at = (selector) => cardAt($(selector, rootEl), rootEl)?.id;
    expect(at(".uc-persona-card")).toBe("persona:ana");
    expect(at('.uc-dimension-cell[data-dimension="channel"]')).toBe("dimension:channel");
    expect(at(".uc-cstc")).toBe("constellation:branch");
    expect(at(".uc-object-card")).toBe("data_object:book");
    expect(at('.uc-ps-table[aria-label="Entities"] tr[data-id]')).toBe("entity:library");
    expect(at('.uc-ps-table[aria-label="Relationship types"] tr[data-id]')).toBe("relationship_type:borrows");
    expect(cardLabel("persona:ana", rootEl)).toBe("Persona · Ana");
    expect(cardLabel("dimension:channel", rootEl)).toBe("Dimension · Channel");
    expect(cardLabel("constellation:branch", rootEl)).toBe("Constellation · Small branch");
    expect(cardLabel("entity:library", rootEl)).toBe("Entity · Library");
    expect(cardLabel("relationship_type:borrows", rootEl)).toBe("Relationship · borrows");
    expect(cardLabel("data_object:book", rootEl)).toBe("Data object · Book");
  });

  it("the summary cell and a warning row are no cards", () => {
    expect(cardAt($("#uc-dim-persona-scope", rootEl), rootEl)).toBeNull();
    expect(cardAt($("tr[data-warning-for]", rootEl), rootEl)).toBeNull();
    expect(cardAt($(".uc-pool-header h1", rootEl), rootEl)).toBeNull();
  });
});

describe("the controller", () => {
  let actions;
  let scale;
  let focusCard;
  let comments;
  let section;

  const thread = (id, anchor, extra = {}) => ({ id, item: anchor.split("/")[0], node_id: anchor, author: "human", status: "open", detached: false, reply_count: 0, ...extra });
  const record = (id, text, extra = {}) => ({ id, item: "persona:ana", node_id: "persona:ana", text, author: "human", parent_id: null, resolved: false, ts: "2026-12-01T10:00:00.000Z", ...extra });

  beforeEach(() => {
    rootEl.insertAdjacentHTML("beforeend", POOLS);
    rects.set($(".uc-pool-header", rootEl), { left: 100, top: 20, width: 600, height: 80 });
    rects.set($(".uc-persona-card", rootEl), { left: 100, top: 200, width: 300, height: 150 });
    rects.set($('.uc-ps-table[aria-label="Entities"]', rootEl), { left: 50, top: 400, width: 700, height: 100 });
    rects.set($('tr[data-id="library"]', rootEl), { left: 50, top: 420, width: 700, height: 40 });
    scale = 1;
    section = "personas";
    focusCard = vi.fn();
    actions = { setMode: vi.fn(), create: vi.fn(async () => ({ ok: true })), reply: vi.fn(), resolve: vi.fn(), reopen: vi.fn(), remove: vi.fn(), reanchor: vi.fn(async () => ({ ok: true })) };
    comments = createUseCaseComments({ rootEl, layerEl, bannerEl, section: () => section, scale: () => scale, focusCard, actions });
    layerEl.hidden = false;
  });

  const feed = (threads, records) => comments.setData({ threads, comments: records });

  it("puts a pin on the card's top-right corner", () => {
    feed([thread("t1", "persona:ana")], [record("t1", "Too generic")]);
    const [card] = $$(".comment-pin", layerEl);
    expect([card.style.left, card.style.top]).toEqual(["388px", "188px"]); // right - 12, top - 12
    expect(card.getAttribute("aria-label")).toBe("Comment 1 on Persona · Ana");
  });

  it("a table row takes its pin inside the row's trailing end, centred in it", () => {
    section = "world";
    feed([thread("t2", "entity:library")], [record("t2", "Rename?", { item: "entity:library", node_id: "entity:library" })]);
    const [row] = $$(".comment-pin", layerEl);
    expect([row.style.left, row.style.top]).toEqual(["718px", "428px"]); // 20px inside the row's end, centred in it
    expect(row.getAttribute("aria-label")).toBe("Comment 1 on Entity · Library");
  });

  it("a second thread on the same card lines up leftward, 28px apart", () => {
    feed([thread("t1", "persona:ana"), thread("t2", "persona:ana")], [record("t1", "a"), record("t2", "b")]);
    const [a, b] = $$(".comment-pin", layerEl);
    expect(Number.parseFloat(a.style.left) - Number.parseFloat(b.style.left)).toBe(28);
  });

  it("shows only the threads of the view on screen", () => {
    feed([thread("t1", "persona:ana"), thread("t2", "entity:library"), thread("t3", "use_case:loan")], [record("t1", "a"), record("t2", "b"), record("t3", "c")]);
    expect(comments.shown().threads.map((t) => t.id)).toEqual(["t1"]);
  });

  it("far out (below 60 %) a card shows one count dot instead of its pins; a press opens its first thread and brings the card into view", () => {
    scale = 0.5;
    feed([thread("t1", "persona:ana"), thread("t2", "persona:ana")], [record("t1", "a"), record("t2", "b")]);
    expect($$(".comment-pin", layerEl)).toHaveLength(0);
    const dots = $$(".comment-pin-dot", layerEl);
    expect(dots).toHaveLength(1);
    expect(dots[0].textContent).toBe("2");
    expect(dots[0].getAttribute("aria-label")).toBe("2 open comments on Persona · Ana");
    dots[0].click();
    expect(comments.canvas.activeThread()).toBe("t1");
    expect(focusCard).toHaveBeenCalledWith($(".uc-persona-card", rootEl));
  });

  it("opening a thread from the pane brings its card into view and opens the popover with the card's name", () => {
    feed([thread("t1", "persona:ana")], [record("t1", "Too generic")]);
    comments.openThread("t1");
    expect(focusCard).toHaveBeenCalledTimes(1);
    expect($(".comment-popover", layerEl).hasAttribute("open")).toBe(true);
    expect($(".comment-popover-node", layerEl).textContent).toBe("Persona · Ana");
    expect($(".comment-target-outline", layerEl).dataset.variant).toBe("card");
  });

  it("comment mode: hovering a card outlines it with its name, a click starts a thread on that card, and the send posts item + anchor", async () => {
    comments.setMode(true);
    expect(rootEl.hasAttribute("data-comment-mode")).toBe(true);
    expect(bannerEl.textContent).toContain("click a card to start a thread");
    const card = $(".uc-persona-card", rootEl);
    $(".uc-persona-open", card).dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
    const hover = $(".comment-hover-outline", layerEl);
    expect([hover.hidden, hover.dataset.label, hover.dataset.variant]).toEqual([false, "Persona · Ana", "card"]);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    $(".uc-persona-open", card).dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true); // the card's own handler does not run in comment mode
    expect(comments.canvas.isOpen()).toBe(true);
    expect($(".comment-popover-node", layerEl).textContent).toBe("Persona · Ana");
    const input = $(".comment-popover-input", layerEl);
    input.value = "Too generic";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    $(".comment-popover-composer", layerEl).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(actions.create).toHaveBeenCalledWith("persona:ana", "Too generic", null);
  });

  it("a press that is no card does what it always did, also in comment mode", () => {
    comments.setMode(true);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    $(".uc-pool-header h1", rootEl).dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(comments.canvas.isOpen()).toBe(false);
  });

  it("a detached thread hangs off the header's top-left with its raw anchor struck through and 'Pick card'; picking a card re-anchors it", async () => {
    feed([thread("d1", "persona:old", { detached: true })], [record("d1", "Deleted", { item: "persona:old", node_id: "persona:old" })]);
    const pin = $(".comment-pin", layerEl);
    expect(pin.dataset.state).toBe("detached");
    expect([pin.style.left, pin.style.top]).toEqual(["88px", "8px"]); // the pool header's top-left, pin centred on it
    comments.openThread("d1");
    expect(focusCard).toHaveBeenCalledWith($(".uc-pool-header", rootEl)); // its pin hangs off the header: that comes into view
    const chip = $(".comment-popover-node", layerEl);
    expect([chip.textContent, chip.classList.contains("is-detached")]).toEqual(["persona:old", true]);
    expect($(".comment-popover-alert", layerEl).textContent).toContain("Move the thread to the card that replaced it");
    const pick = $$(".comment-popover-alert button", layerEl).find((b) => b.textContent === "Pick card");
    pick.click();
    expect(bannerEl.textContent).toContain("Click the card to move #1 to");
    comments.setMode(true);
    const card = $(".uc-persona-card", rootEl);
    card.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
    card.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    expect(actions.reanchor).toHaveBeenCalledWith("d1", "persona:ana", null);
  });

  it("Pick card works with comment mode OFF: the pointer goes to the cards while the pick waits, and the screen shots give way", async () => {
    feed([thread("d1", "persona:old", { detached: true })], [record("d1", "Deleted", { item: "persona:old", node_id: "persona:old" })]);
    comments.openThread("d1");
    expect(rootEl.hasAttribute("data-comment-mode")).toBe(false);
    $$(".comment-popover-alert button", layerEl).find((b) => b.textContent === "Pick card").click();
    expect(rootEl.hasAttribute("data-comment-mode")).toBe(true); // the iframe rule applies while picking
    const card = $(".uc-persona-card", rootEl);
    card.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
    expect($(".comment-hover-outline", layerEl).hidden).toBe(false);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    card.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await Promise.resolve();
    expect(actions.reanchor).toHaveBeenCalledWith("d1", "persona:ana", null);
    expect(rootEl.hasAttribute("data-comment-mode")).toBe(false);
  });

  it("a click on a card with comment mode off and nothing to pick is left alone", () => {
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    $(".uc-persona-card", rootEl).dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });

  it("the popover's free area starts below the top chrome and ends left of the right column", () => {
    const host = createCardHost({ layerEl, stageEl: rootEl, findCard: () => null, labelOf: (a) => a, headerEl: () => null, dots: () => false, freeRight: () => 900, freeTop: () => 130 });
    expect(host.view()).toEqual({ left: 0, top: 130, right: 892, bottom: 800 });
    expect(createCardHost({ layerEl, stageEl: rootEl, findCard: () => null, labelOf: (a) => a, headerEl: () => null, dots: () => false }).view()).toEqual({ left: 0, top: 0, right: 1000, bottom: 800 });
  });

  it("an agent-opened thread carries its author on the pin", () => {
    feed([thread("a1", "persona:ana", { author: "agent", agent: "ux-agent" })], [record("a1", "Is Ana a reviewer?", { author: "agent", agent: "ux-agent" })]);
    expect($(".comment-pin", layerEl).dataset.kind).toBe("agent");
  });
});
