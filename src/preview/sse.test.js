// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { connectEvents } from "./sse.js";

/** Minimal fake standing in for the browser's EventSource. */
class FakeEventSource {
  constructor(url) {
    this.url = url;
    this.closed = false;
    FakeEventSource.instances.push(this);
    FakeEventSource.most = Math.max(FakeEventSource.most, FakeEventSource.live().length);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.();
  }
  error() {
    this.onerror?.();
  }
  emit(data) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}
FakeEventSource.instances = [];
FakeEventSource.most = 0;
FakeEventSource.live = () => FakeEventSource.instances.filter((source) => !source.closed);

// A connection may listen on the page. Rows that leave theirs open must not answer the next row's events.
const listening = [];
const originals = [document, window].map((target) => [target, target.addEventListener]);
beforeEach(() => {
  for (const [target, add] of originals) {
    target.addEventListener = (type, handler, options) => {
      listening.push([target, type, handler, options]);
      add.call(target, type, handler, options);
    };
  }
});
afterEach(() => {
  for (const [target, add] of originals) target.addEventListener = add;
  for (const [target, type, handler, options] of listening.splice(0)) target.removeEventListener(type, handler, options);
});

describe("connectEvents", () => {
  const realEventSource = globalThis.EventSource;

  beforeEach(() => {
    FakeEventSource.instances = [];
    globalThis.EventSource = FakeEventSource;
  });

  afterEach(() => {
    globalThis.EventSource = realEventSource;
  });

  it("dispatches parsed change events to onChange", () => {
    const onChange = vi.fn();
    connectEvents({ onChange });
    const [source] = FakeEventSource.instances;

    source.emit({ type: "change", kind: "screen", name: "home" });

    expect(onChange).toHaveBeenCalledWith({ type: "change", kind: "screen", name: "home" });
  });

  it("dispatches parsed lifecycle events to onLifecycle, not onChange", () => {
    const onChange = vi.fn();
    const onLifecycle = vi.fn();
    connectEvents({ onChange, onLifecycle });
    const [source] = FakeEventSource.instances;

    source.emit({ type: "project-opened", root: "/tmp/a" });
    source.emit({ type: "project-switched", root: "/tmp/b" });
    source.emit({ type: "project-closed", root: "/tmp/c" });

    expect(onLifecycle).toHaveBeenNthCalledWith(1, { type: "project-opened", root: "/tmp/a" });
    expect(onLifecycle).toHaveBeenNthCalledWith(2, { type: "project-switched", root: "/tmp/b" });
    expect(onLifecycle).toHaveBeenNthCalledWith(3, { type: "project-closed", root: "/tmp/c" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("dispatches the daemon-wide agents snapshot to onAgents only (CHR-1453, ADR-016 §6)", () => {
    const onChange = vi.fn();
    const onLifecycle = vi.fn();
    const onAgents = vi.fn();
    connectEvents({ onChange, onLifecycle, onAgents });
    const [source] = FakeEventSource.instances;
    const agents = [{ agent: { id: "b1", name: "Dex" }, last_at: 1, tool: "write_html", kind: "write", ok: true, project: null, repo: "library-app", branch: "main" }];

    source.emit({ type: "agents", agents });

    expect(onAgents).toHaveBeenCalledWith({ type: "agents", agents });
    expect(onChange).not.toHaveBeenCalled();
    expect(onLifecycle).not.toHaveBeenCalled();
  });

  it("ignores an agents event when nobody listens", () => {
    connectEvents({ onChange: vi.fn() });
    expect(() => FakeEventSource.instances[0].emit({ type: "agents", agents: [] })).not.toThrow();
  });

  it("dispatches parsed board_state events to onBoardState, not onChange or onLifecycle (CHR-624)", () => {
    const onChange = vi.fn();
    const onLifecycle = vi.fn();
    const onBoardState = vi.fn();
    connectEvents({ onChange, onLifecycle, onBoardState });
    const [source] = FakeEventSource.instances;

    source.emit({ type: "board_state", filter: "dialog", pinned: ["app-shell"], source: "human" });

    expect(onBoardState).toHaveBeenCalledWith({ type: "board_state", filter: "dialog", pinned: ["app-shell"], source: "human" });
    expect(onChange).not.toHaveBeenCalled();
    expect(onLifecycle).not.toHaveBeenCalled();
  });

  it("does not throw when a board_state event arrives with no onBoardState handler", () => {
    connectEvents({ onChange: vi.fn() });
    const [source] = FakeEventSource.instances;
    expect(() => source.emit({ type: "board_state", filter: null, pinned: [], source: "agent" })).not.toThrow();
  });

  it("ignores unparseable message payloads instead of throwing", () => {
    const onChange = vi.fn();
    connectEvents({ onChange });
    const [source] = FakeEventSource.instances;

    expect(() => source.onmessage({ data: "not json" })).not.toThrow();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("calls onOpen with isReconnect=false on the first open", () => {
    const onOpen = vi.fn();
    connectEvents({ onChange: () => {}, onOpen });
    FakeEventSource.instances[0].open();

    expect(onOpen).toHaveBeenCalledWith(false);
  });

  it("calls onOpen with isReconnect=true on every subsequent open, so the caller can resync missed changes", () => {
    const onOpen = vi.fn();
    connectEvents({ onChange: () => {}, onOpen });
    const [source] = FakeEventSource.instances;

    source.open();
    source.error();
    source.open();

    expect(onOpen).toHaveBeenNthCalledWith(1, false);
    expect(onOpen).toHaveBeenNthCalledWith(2, true);
  });

  it("calls onDisconnect on error", () => {
    const onDisconnect = vi.fn();
    connectEvents({ onChange: () => {}, onDisconnect });
    FakeEventSource.instances[0].error();

    expect(onDisconnect).toHaveBeenCalled();
  });

  it("includes ?project= in the URL when a project is given, and omits it otherwise", () => {
    connectEvents({ onChange: () => {} });
    connectEvents({ project: "/tmp/a b", onChange: () => {} });

    expect(FakeEventSource.instances[0].url).toBe("/events");
    expect(FakeEventSource.instances[1].url).toBe(`/events?project=${encodeURIComponent("/tmp/a b")}`);
  });
});

describe("connectEvents in a hidden tab (CHR-1623)", () => {
  const realEventSource = globalThis.EventSource;
  const opened = [];
  let visibility;

  const live = () => FakeEventSource.live();
  const only = () => {
    expect(live()).toHaveLength(1);
    return live()[0];
  };
  const setVisibility = (state) => {
    visibility = state;
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  };
  const hide = () => setVisibility("hidden");
  const show = () => setVisibility("visible");
  const page = (type, persisted) => {
    const event = new Event(type);
    Object.defineProperty(event, "persisted", { value: persisted });
    window.dispatchEvent(event);
  };
  const release = async () => {
    hide();
    await vi.advanceTimersByTimeAsync(5000);
    expect(live()).toHaveLength(0);
  };
  function connect(handlers = {}) {
    const connection = connectEvents({ project: "/library", onChange: () => {}, ...handlers });
    opened.push(connection);
    return connection;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.instances = [];
    FakeEventSource.most = 0;
    globalThis.EventSource = FakeEventSource;
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    vi.spyOn(document, "hidden", "get").mockImplementation(() => visibility === "hidden");
  });

  afterEach(() => {
    for (const connection of opened.splice(0)) connection.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.EventSource = realEventSource;
  });

  it("releases the connection after 5 s hidden, not before", async () => {
    connect();
    only().open();
    hide();
    await vi.advanceTimersByTimeAsync(4999);
    expect(live()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(live()).toHaveLength(0);
  });

  it("does nothing when the tab is visible again before that, and counts anew the next time", async () => {
    connect();
    const first = only();
    hide();
    await vi.advanceTimersByTimeAsync(4000);
    show();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(only()).toBe(first);
    hide();
    await vi.advanceTimersByTimeAsync(4999);
    expect(only()).toBe(first);
    await vi.advanceTimersByTimeAsync(1);
    expect(live()).toHaveLength(0);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("connects a tab opened in the background and releases it 5 s later", async () => {
    visibility = "hidden";
    connect();
    only().open();
    await vi.advanceTimersByTimeAsync(4999);
    expect(live()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(live()).toHaveLength(0);
  });

  it.each([
    ["had been open", true],
    ["had never been open", false],
  ])("connects at once on return; the connection %s: onOpen(%s)", async (_name, wasOpen) => {
    const onOpen = vi.fn();
    const onChange = vi.fn();
    connect({ onOpen, onChange });
    const first = only();
    if (wasOpen) first.open();
    await release();
    onOpen.mockClear();
    show();
    const next = only();
    expect(next).not.toBe(first);
    expect(next.url).toBe(first.url);
    next.open();
    expect(onOpen.mock.calls).toEqual([[wasOpen]]);
    next.error();
    next.open();
    expect(onOpen.mock.calls).toEqual([[wasOpen], [true]]);
    next.emit({ type: "change", kind: "screen", name: "catalog" });
    expect(onChange).toHaveBeenCalledWith({ type: "change", kind: "screen", name: "catalog" });
  });

  it.each([true, false])("closes at once on pagehide (persisted: %s)", (persisted) => {
    connect();
    only().open();
    page("pagehide", persisted);
    expect(live()).toHaveLength(0);
  });

  it("connects again on pageshow from the back/forward cache, and resyncs", () => {
    const onOpen = vi.fn();
    connect({ onOpen });
    only().open();
    page("pagehide", true);
    onOpen.mockClear();
    page("pageshow", true);
    only().open();
    expect(onOpen.mock.calls).toEqual([[true]]);
  });

  it("does nothing on a pageshow that is not from the cache", () => {
    connect();
    page("pageshow", false);
    expect(FakeEventSource.instances).toHaveLength(1);
    page("pagehide", true);
    page("pageshow", false);
    expect(live()).toHaveLength(0);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("never reports a release as a drop", async () => {
    const onDisconnect = vi.fn();
    connect({ onDisconnect });
    only().open();
    await release();
    show();
    only().open();
    page("pagehide", true);
    page("pageshow", true);
    only().open();
    expect(onDisconnect).not.toHaveBeenCalled();
  });

  it("treats a drop while visible as before", () => {
    const onDisconnect = vi.fn();
    const onOpen = vi.fn();
    connect({ onDisconnect, onOpen });
    const source = only();
    source.open();
    source.error();
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(only()).toBe(source);
    source.open();
    expect(onOpen.mock.calls).toEqual([[false], [true]]);
    expect(FakeEventSource.instances).toHaveLength(1);
  });

  it("holds one connection at most through every order of hiding, leaving and returning", async () => {
    connect();
    await release();
    // Leaving into the back/forward cache and coming back, in the browser's order.
    show();
    page("pagehide", true);
    hide();
    await vi.advanceTimersByTimeAsync(6000);
    show();
    page("pageshow", true);
    expect(live()).toHaveLength(1);
    show();
    page("pageshow", true);
    hide();
    show();
    hide();
    await vi.advanceTimersByTimeAsync(5000);
    expect(live()).toHaveLength(0);
    show();
    expect(live()).toHaveLength(1);
    expect(FakeEventSource.most).toBe(1);
  });

  it("starts over for a new project while released, and releases that one too if still hidden", async () => {
    const first = connect();
    await release();
    first.close();
    connectAndTrack();
    function connectAndTrack() {
      opened.push(connectEvents({ project: "/town-library", onChange: () => {} }));
    }
    expect(only().url).toBe(`/events?project=${encodeURIComponent("/town-library")}`);
    await vi.advanceTimersByTimeAsync(5000);
    expect(live()).toHaveLength(0);
    show();
    expect(only().url).toBe(`/events?project=${encodeURIComponent("/town-library")}`);
    expect(FakeEventSource.most).toBe(1);
  });

  it.each([
    ["while visible", async () => {}],
    ["while the 5 s run", async () => hide()],
    ["after a release", release],
  ])("ends everything on close() %s: connection, timer and listeners", async (_name, before) => {
    const targets = [document, window];
    const added = targets.map((target) => vi.spyOn(target, "addEventListener"));
    const removed = targets.map((target) => vi.spyOn(target, "removeEventListener"));
    const connection = connect();
    await before();
    connection.close();
    expect(live()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    targets.forEach((_target, i) => {
      for (const [type, handler] of added[i].mock.calls) {
        expect(removed[i].mock.calls.some(([t, h]) => t === type && h === handler), `${type} removed`).toBe(true);
      }
    });
    const count = FakeEventSource.instances.length;
    show();
    hide();
    await vi.advanceTimersByTimeAsync(6000);
    show();
    page("pagehide", true);
    page("pageshow", true);
    expect(FakeEventSource.instances).toHaveLength(count);
  });
});
