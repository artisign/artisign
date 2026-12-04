// @vitest-environment jsdom
//
// CHR-1357 — the Mockups tab draws its variants on the free canvas (the Screens canvas's pan/zoom/fit code), end to end through app.js: the row is placed by the canvas, Fit only on a mockup's first open, zoom remembered per mockup, a press on a frame label selects the variant.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));

const MOCKUPS = [
  { name: "cart", title: "Cart options", variants: [{ id: "a", title: "Sticky total" }, { id: "b", title: "Summary sheet" }] },
  { name: "nav", title: "Navigation", variants: [{ id: "x", title: "Tabs" }] },
];

const memoryStorage = new Map();
const storageStub = {
  getItem: (k) => memoryStorage.get(k) ?? null,
  setItem: (k, v) => void memoryStorage.set(k, String(v)),
  removeItem: (k) => void memoryStorage.delete(k),
  get length() { return memoryStorage.size; },
  key: (i) => [...memoryStorage.keys()][i] ?? null,
  clear: () => memoryStorage.clear(),
};

let restoreLayout = () => {};
/** Holds back the renders of a mockup (by name) until its promise resolves. @type {Map<string, Promise<void>>} */
let renderGates = new Map();
let threadData;
let posts;
let commentQueries;

function stubDaemon() {
  threadData = { comments: [], threads: [] };
  posts = [];
  commentQueries = [];
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  vi.stubGlobal("EventSource", class { close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("fetch", async (url, init) => {
    const [path, query = ""] = String(url).split("?");
    if (path === "/api/comments" && init?.method === "POST") {
      posts.push(JSON.parse(init.body));
      return { ok: true, status: 201, json: async () => ({}), text: async () => "" };
    }
    const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => "" });
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "p" }], recent: [] });
    if (path === "/api/screens") return json({ screens: [{ name: "one", tags: [], notes: "" }] });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/mockups") return json({ mockups: MOCKUPS });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") {
      commentQueries.push(query);
      return json(threadData);
    }
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path.startsWith("/api/render/")) {
      for (const [name, gate] of renderGates) if (path.includes(name)) await gate;
    }
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => `<div id="root">${path}</div>` };
    return json({});
  });
}

HTMLDialogElement.prototype.show ??= function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); };

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);

// jsdom lays nothing out: the pane is 1000 x 800 and the row of frames 4000 x 300, so Fit is 25 %.
async function boot() {
  const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return this.classList.contains("mockup-columns") ? 4000 : 0; } });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return this.classList.contains("mockup-columns") ? 300 : 0; } });
  restoreLayout = () => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidth);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
  };
  Object.defineProperty($("#mockup-view"), "clientWidth", { configurable: true, value: 1000 });
  Object.defineProperty($("#mockup-view"), "clientHeight", { configurable: true, value: 800 });
  localStorage.setItem("artisign.last-screen:/p", "mockup:cart");
  await import("./app.js");
  await flush();
}

beforeEach(() => {
  memoryStorage.clear();
  vi.resetModules();
  document.body.innerHTML = bodyHtml;
  stubDaemon();
});
let documentListeners = [];
const nativeAddEventListener = document.addEventListener.bind(document);
beforeEach(() => {
  documentListeners = [];
  document.addEventListener = (type, fn, opts) => {
    documentListeners.push([type, fn, opts]);
    nativeAddEventListener(type, fn, opts);
  };
});
afterEach(() => {
  renderGates = new Map();
  restoreLayout();
  for (const [type, fn, opts] of documentListeners) document.removeEventListener(type, fn, opts);
  document.addEventListener = nativeAddEventListener;
  vi.unstubAllGlobals();
});


const holder = () => $(".mockup-columns-wrap");
const zoomOf = () => Number(holder().style.getPropertyValue("--zoom"));
const open = async (name) => {
  $(`.mockup-item[data-mockup-name="${name}"]`).click();
  await flush();
};

describe("the Mockups canvas", () => {
  it("places the row of frames with the canvas (a positioned, scaled holder) and fits it on the first open", async () => {
    await boot();
    expect(holder().style.transform).toBe("scale(0.25)");
    expect(zoomOf()).toBe(0.25);
    expect(holder().style.width).toBe("4000px");
    expect(holder().style.left).not.toBe("");
    expect(getComputedStyle($("#mockup-view")).overflow).not.toBe("hidden");
  });

  it("remembers zoom per mockup: Fit only on a mockup's first open, a switch back restores the view", async () => {
    await boot();
    $('[data-zoom="1"]').click();
    expect(zoomOf()).toBe(1);
    await open("nav");
    expect(zoomOf()).toBe(0.25); // never opened before: Fit, not the zoom of the other mockup
    await open("cart");
    expect(zoomOf()).toBe(1); // opened before: its own zoom
  });

  it("applies Fit on request and remembers that view too", async () => {
    await boot();
    $('[data-zoom="1"]').click();
    $('[data-zoom="fit"]').click();
    expect(zoomOf()).toBe(0.25);
    await open("nav");
    await open("cart");
    expect(zoomOf()).toBe(0.25);
  });

  it("wheel zoom and the drag pan go through the Screens canvas's input: Ctrl + wheel zooms the row", async () => {
    await boot();
    $("#mockup-view").dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: -100, deltaMode: 0, bubbles: true, cancelable: true, clientX: 500, clientY: 300 }));
    expect(zoomOf()).toBeGreaterThan(0.25);
  });

  it("a press on a frame's label selects its variant (ring and tree row); the count chips do not", async () => {
    await boot();
    const [first, second] = [...document.querySelectorAll(".mockup-column")];
    expect(first.classList.contains("is-selected")).toBe(true);
    second.querySelector(".mockup-column-label").click();
    expect(second.classList.contains("is-selected")).toBe(true);
    expect(first.classList.contains("is-selected")).toBe(false);
    expect(document.querySelector('.mockup-variant-item[aria-current="true"]')?.textContent).toContain("Summary sheet");
  });

  /** The pane's scroll as a plain value that records what the app writes to it, and a way to scroll it as the human would. */
  function stubScroll() {
    const el = $("#mockup-view");
    let left = 0;
    const writes = [];
    Object.defineProperty(el, "scrollLeft", { configurable: true, get: () => left, set: (v) => {
        left = v;
        writes.push(v);
      },
    });
    return { writes, scrollTo: (v) => { left = v; el.dispatchEvent(new Event("scroll")); } };
  }

  it("pans after a window resize at a fixed zoom (the insets snapshot is gone, nothing re-fits)", async () => {
    await boot();
    document.querySelector('[data-zoom="1"]').click();
    const errors = [];
    const onError = (e) => errors.push(e.error ?? e.message);
    window.addEventListener("error", onError);
    window.dispatchEvent(new Event("resize"));
    const top = holder().style.top;
    $("#mockup-view").dispatchEvent(new WheelEvent("wheel", { deltaX: 0, deltaY: 7.5, deltaMode: 0, bubbles: true, cancelable: true, clientX: 500, clientY: 300 }));
    window.removeEventListener("error", onError);
    expect(errors).toEqual([]);
    expect(holder().style.top).not.toBe(top); // the row fits vertically: the wheel moved it by the pan offset
  });

  it("keeps the remembered scroll when the render of a mockup left behind reports back late", async () => {
    await boot();
    document.querySelector('[data-zoom="1"]').click();
    await open("nav");
    document.querySelector('[data-zoom="1"]').click();
    const scroll = stubScroll();
    scroll.scrollTo(200); // the human scrolled "nav"
    let releaseCart;
    let releaseNav;
    renderGates.set("cart", new Promise((r) => (releaseCart = r)));
    await open("cart"); // its renders are held back ...
    renderGates.set("nav", new Promise((r) => (releaseNav = r)));
    await open("nav"); // ... and the human is back on "nav" before they arrive, its own renders held too
    releaseCart(); // "cart" answers now: a stale render, two variants reporting done
    await flush();
    scroll.writes.length = 0;
    releaseNav();
    await flush();
    const frame = document.querySelector(".mockup-column-frame");
    Object.defineProperty(frame.contentDocument.documentElement, "scrollHeight", { configurable: true, value: 120 }); // the rendered variant has a size
    frame.dispatchEvent(new Event("load")); // "nav"'s only frame measures
    expect(scroll.writes).toContain(200); // the restore was still waiting for it
  });

  it("keeps the scroll when the open mockup is selected again", async () => {
    await boot();
    document.querySelector('[data-zoom="1"]').click();
    const scroll = stubScroll();
    scroll.scrollTo(200);
    scroll.writes.length = 0;
    await open("cart"); // the row of the open mockup: its re-render empties the pane
    expect(scroll.writes).toContain(200);
  });
});
