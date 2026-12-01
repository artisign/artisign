// @vitest-environment jsdom
//
// CHR-1342 — the avatar and the layer that draws it: the components' markup, and the movement rules (glide inside a surface, fade pair between surfaces, only the fade under reduced motion).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createAvatar, createFlag, createPresenceLayer, GLIDE_MS, FADE_MS } from "./agent-presence.js";
import { buildSpots } from "./agent-registry.js";

const view = (name, over = {}) => ({ key: `name:${name}`, name, initial: name[0].toUpperCase(), slot: 1, order: 0, variant: "present", idle: false, event: { at: 1000 }, ...over });
const spot = (name, anchorId, x, y, over = {}) =>
  buildSpots([{ view: view(name, over.view), surface: over.surface ?? "canvas:home", anchorId, x, y, where: "home", align: over.align, noFlag: over.noFlag }])[0];
let layerEl;
let reduced;
const layer = () => createPresenceLayer(layerEl, { onFrame: true, reducedMotion: () => reduced });
const groups = () => [...layerEl.children];

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="layer"></div>';
  layerEl = document.getElementById("layer");
  reduced = false;
});
afterEach(() => vi.useRealTimers());

describe("createAvatar / createFlag", () => {
  it("a coloured circle with the initial, the colour from the slot, hidden from the accessibility tree", () => {
    const el = createAvatar({ initial: "U", slot: 2 });
    expect(el.querySelector(".agent-avatar-initial").textContent).toBe("U");
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(el.style.getPropertyValue("--agent-color")).toBe("var(--chrome-agent-2)");
    expect(el.style.getPropertyValue("--agent-on")).toBe("var(--chrome-agent-2-on)");
    expect(el.dataset.variant).toBeUndefined();
  });

  it("wraps a slot beyond five round", () => {
    expect(createAvatar({ initial: "U", slot: 6 }).style.getPropertyValue("--agent-color")).toBe("var(--chrome-agent-1)");
  });

  it("badges: an eye for reading, a pencil for writing, a red ! for a failed call, none otherwise", () => {
    const badge = (variant) => createAvatar({ initial: "U", slot: 1, variant }).querySelector(".agent-avatar-badge");
    expect(badge("reading").textContent).toBe("visibility");
    expect(badge("writing").textContent).toBe("edit");
    expect(badge("failed").textContent).toBe("!");
    expect(badge("present")).toBeNull();
    expect(badge("away")).toBeNull();
    expect(createAvatar({ initial: "U", slot: 1, variant: "writing" }).dataset.variant).toBe("writing");
  });

  it("the +n avatar carries no agent colour", () => {
    const el = createAvatar({ initial: "+2", slot: 1, variant: "more" });
    expect(el.querySelector(".agent-avatar-initial").textContent).toBe("+2");
    expect(el.dataset.variant).toBe("more");
    expect(el.style.getPropertyValue("--agent-color")).toBe("");
  });

  it("the flag carries the agent colour; the stack flag is neutral", () => {
    const flag = createFlag({ name: "ux", slot: 3 });
    expect(flag.textContent).toBe("ux");
    expect(flag.style.getPropertyValue("--agent-color")).toBe("var(--chrome-agent-3)");
    const stack = createFlag({ name: "ux and 2 more", stack: true });
    expect(stack.dataset.variant).toBe("stack");
    expect(stack.style.getPropertyValue("--agent-color")).toBe("");
  });
});

describe("the layer: content", () => {
  it("marks a layer over a user's screen, so it keeps the light look in dark chrome", () => {
    layer();
    expect(layerEl.classList.contains("agent-layer")).toBe(true);
    expect(layerEl.classList.contains("agent-layer-frame")).toBe(true);
  });

  it("draws a lone agent as avatar and flag with one sentence for assistive technology, at the spot", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 40, 60, { view: { variant: "writing" } })]);
    const [group] = groups();
    expect(group.getAttribute("role")).toBe("img");
    expect(group.getAttribute("aria-label")).toBe("ux is writing home");
    expect(group.style.translate).toBe("40px 60px");
    expect(group.querySelectorAll(".agent-avatar")).toHaveLength(1);
    expect(group.querySelector(".agent-avatar").dataset.variant).toBe("writing");
    expect(group.querySelector(".agent-flag").textContent).toBe("ux");
  });

  it("draws the avatars alone, without the name flag, for a spot with noFlag (CHR-1345: a persona's or data object's line)", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 0, 0, { noFlag: true })]);
    expect(groups()[0].querySelector(".agent-flag")).toBeNull();
    expect(groups()[0].querySelectorAll(".agent-avatar")).toHaveLength(1);
    expect(groups()[0].getAttribute("aria-label")).toBe("ux is at home");
  });

  it("a stack: +n first, then up to three avatars oldest to newest, only the newest with its badge, one stack flag", () => {
    const l = layer();
    const placements = ["a", "b", "c", "d", "e"].map((name, i) => ({ view: view(name, { variant: "reading", event: { at: 1000 + i } }), surface: "canvas:home", anchorId: "home#btn", x: 5, y: 5, where: "home" }));
    l.render(buildSpots(placements));
    expect(groups()).toHaveLength(1);
    const parts = [...groups()[0].children];
    expect(parts.map((p) => p.querySelector(".agent-avatar-initial")?.textContent ?? p.textContent)).toEqual(["+2", "C", "D", "E", "e and 4 more"]);
    expect(parts.slice(1, 4).map((p) => p.dataset.variant ?? "none")).toEqual(["none", "none", "reading"]);
    expect(parts[4].dataset.variant).toBe("stack");
    expect(groups()[0].getAttribute("aria-label")).toBe("5 agents on home: e reading, d reading, c reading and 2 more");
  });

  it("redraws a group's content only when it changed", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 0, 0)]);
    const avatar = groups()[0].querySelector(".agent-avatar");
    l.render([spot("ux", "home#btn", 0, 0)]);
    expect(groups()[0].querySelector(".agent-avatar")).toBe(avatar);
    l.render([spot("ux", "home#btn", 0, 0, { view: { variant: "reading" } })]);
    expect(groups()[0].querySelector(".agent-avatar")).not.toBe(avatar);
  });
});

describe("the layer: movement", () => {
  it("a new avatar starts transparent and fades in", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 0, 0)]);
    expect(groups()[0].dataset.fade).toBeUndefined(); // the attribute that held it at 0 is gone: the opacity transition runs
  });

  it("a move to another anchor of the same surface glides: the position changes at once, with the glide on", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 10, 10)]);
    l.render([spot("ux", "home#card", 200, 100)]);
    const group = groups()[0];
    expect(groups()).toHaveLength(1);
    expect(group.dataset.glide).toBe("on");
    expect(group.dataset.fade).toBeUndefined();
    expect(group.style.translate).toBe("200px 100px");
    vi.advanceTimersByTime(GLIDE_MS + 60);
    expect(group.dataset.glide).toBeUndefined();
  });

  it("a layout change under the same anchor (zoom, scroll, a re-render) moves it at once, without a glide", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 10, 10)]);
    l.render([spot("ux", "home#btn", 12, 14)]);
    expect(groups()[0].dataset.glide).toBeUndefined();
    expect(groups()[0].style.translate).toBe("12px 14px");
  });

  it("a re-render at the same anchor during a glide retargets it and keeps the glide running", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 10, 10)]);
    l.render([spot("ux", "home#card", 200, 100)]); // glide starts...
    vi.advanceTimersByTime(100);
    l.render([spot("ux", "home#card", 220, 110)]); // ...a re-render or another agent's call syncs it
    const group = groups()[0];
    expect(group.dataset.glide).toBe("on");
    expect(group.style.translate).toBe("220px 110px");
    vi.advanceTimersByTime(GLIDE_MS);
    expect(group.dataset.glide).toBeUndefined();
  });

  it("a move to another surface fades out where it was, then in where it lands", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 10, 10)]);
    l.render([spot("ux", "checkout#btn", 300, 300, { surface: "canvas:checkout" })]);
    const group = groups()[0];
    expect(group.dataset.fade).toBe("out");
    expect(group.style.translate).toBe("10px 10px");
    expect(group.dataset.glide).toBeUndefined();
    vi.advanceTimersByTime(FADE_MS);
    expect(group.style.translate).toBe("300px 300px");
    expect(group.dataset.fade).toBeUndefined();
  });

  it("a call during the fade out lands at the newest place", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 10, 10)]);
    l.render([spot("ux", "checkout#a", 300, 300, { surface: "canvas:checkout" })]);
    vi.advanceTimersByTime(FADE_MS / 2);
    l.render([spot("ux", "checkout#b", 400, 50, { surface: "canvas:checkout" })]);
    vi.advanceTimersByTime(FADE_MS);
    expect(groups()[0].style.translate).toBe("400px 50px");
    expect(groups()[0].dataset.fade).toBeUndefined();
  });

  it("reduced motion: never a glide, every move is the fade pair", () => {
    reduced = true;
    const l = layer();
    l.render([spot("ux", "home#btn", 10, 10)]);
    l.render([spot("ux", "home#card", 200, 100)]);
    const group = groups()[0];
    expect(group.dataset.glide).toBeUndefined();
    expect(group.dataset.fade).toBe("out");
    expect(group.style.translate).toBe("10px 10px");
    vi.advanceTimersByTime(FADE_MS);
    expect(group.style.translate).toBe("200px 100px");
    expect(group.dataset.fade).toBeUndefined();
  });

  it("an agent that is no longer listed fades out and is removed; one that comes back in time stays", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 10, 10)]);
    l.render([]);
    expect(groups()[0].dataset.fade).toBe("out");
    vi.advanceTimersByTime(FADE_MS);
    expect(groups()).toHaveLength(0);
    l.render([spot("ux", "home#btn", 10, 10)]);
    l.render([]);
    vi.advanceTimersByTime(FADE_MS / 2);
    l.render([spot("ux", "home#btn", 10, 10)]);
    vi.advanceTimersByTime(FADE_MS * 2);
    expect(groups()).toHaveLength(1);
    expect(groups()[0].dataset.fade).toBeUndefined();
  });

  it("two agents are two groups that move independently", () => {
    const l = layer();
    l.render([spot("ux", "home#a", 1, 1), spot("pm", "home#b", 2, 2)]);
    expect(groups().map((g) => g.getAttribute("aria-label"))).toEqual(["ux is at home", "pm is at home"]);
    l.render([spot("ux", "home#c", 9, 9), spot("pm", "home#b", 2, 2)]);
    expect(groups().map((g) => g.style.translate)).toEqual(["9px 9px", "2px 2px"]);
  });

  it("clear takes everything off at once", () => {
    const l = layer();
    l.render([spot("ux", "home#btn", 1, 1)]);
    l.clear();
    expect(groups()).toHaveLength(0);
  });
});
