// @vitest-environment jsdom
//
// CHR-1333 — a Board view's coalesced relayout must not outlive its view: after the teardown, or once its page is gone (an environment torn down, a surface that left the document), a pending timer lays nothing out and arms nothing.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("./api.js", () => ({ fetchRender: vi.fn(async (screen) => ({ ok: true, html: `<div id="r">${screen}</div>` })) }));

import { createBoardView } from "./board-view.js";

let escapeCalls;

function setup() {
  document.body.innerHTML = '<div id="surface"><div id="canvas"><div id="inner"><div id="tiles"></div><svg id="edges"></svg></div></div></div>';
  const board = createBoardView({
    surfaceEl: document.getElementById("surface"),
    canvasEl: document.getElementById("canvas"),
    canvasInnerEl: document.getElementById("inner"),
    tilesEl: document.getElementById("tiles"),
    edgesEl: document.getElementById("edges"),
  });
  const unmount = board.mount();
  return { board, unmount, tiles: document.getElementById("tiles") };
}

/** Arms the coalescing timer the way a tile's load does. */
async function armRelayout(board, tiles) {
  await board.setScreens(["alpha", "beta"], [], "p");
  for (const iframe of tiles.querySelectorAll("iframe")) {
    iframe.contentDocument.body.innerHTML = '<div id="root"></div>';
    iframe.dispatchEvent(new Event("load"));
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  escapeCalls = 0;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  globalThis.CSS = { escape: (s) => { escapeCalls += 1; return s; } };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the Board's relayout timer and its teardown (CHR-1333)", () => {
  it("control: a pending relayout runs when the view lives", async () => {
    const { board, tiles } = setup();
    await armRelayout(board, tiles);
    const before = escapeCalls;
    vi.advanceTimersByTime(1000);
    expect(escapeCalls).toBeGreaterThan(before);
  });

  it("tearing the view down with a relayout pending runs nothing afterwards, even with CSS gone", async () => {
    const { board, unmount, tiles } = setup();
    await armRelayout(board, tiles);
    unmount();
    delete globalThis.CSS; // what the torn-down test environment looks like
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a torn-down view arms no new relayout", async () => {
    const { board, unmount, tiles } = setup();
    unmount();
    await armRelayout(board, tiles);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a timer whose surface left the document ends without laying out or re-arming", async () => {
    const { board, tiles } = setup();
    await armRelayout(board, tiles);
    const before = escapeCalls;
    document.body.innerHTML = "";
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    expect(escapeCalls).toBe(before);
  });

  it("a timer that fires once the environment has lost CSS (globals unstubbed while the app is still alive) ends without throwing", async () => {
    const { board, tiles } = setup();
    await armRelayout(board, tiles);
    const before = escapeCalls;
    delete globalThis.CSS;
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    expect(escapeCalls).toBe(before);
  });

  it("a timer whose window was closed (environment teardown) ends the same way", async () => {
    const { board, tiles } = setup();
    await armRelayout(board, tiles);
    const before = escapeCalls;
    Object.defineProperty(document.defaultView, "closed", { configurable: true, get: () => true });
    delete globalThis.CSS;
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    expect(escapeCalls).toBe(before);
  });
});
