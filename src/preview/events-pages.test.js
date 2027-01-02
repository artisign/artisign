// CHR-1623 — the pages of one origin share its connections: a hidden page gives its /events connection back only when
// more than 4 would hold one (live connection contract, L2 to L6). Every page here is its own instance of sse.js with its
// own document, window and EventSource; they share only Web Locks and BroadcastChannel.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeOrigin } from "./events-pages.test-helper.js";

let load;
beforeAll(async () => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./sse.js", import.meta.url))],
    bundle: true,
    write: false,
    format: "cjs",
  });
  const names = [
    "document",
    "window",
    "navigator",
    "BroadcastChannel",
    "EventSource",
    "globalThis",
    "self",
  ];
  const evaluate = new Function(
    ...names,
    "addEventListener",
    "removeEventListener",
    "module",
    bundle.outputFiles[0].text,
  );
  load = (scope) => {
    const module = { exports: {} };
    const global = new Proxy(globalThis, {
      get: (real, key) => (key in scope ? scope[key] : Reflect.get(real, key)),
    });
    evaluate(
      scope.document,
      scope.window,
      scope.navigator,
      scope.BroadcastChannel,
      scope.EventSource,
      global,
      global,
      scope.window.addEventListener.bind(scope.window),
      scope.window.removeEventListener.bind(scope.window),
      module,
    );
    return module.exports;
  };
});

let origin, pages;

beforeEach(() => {
  vi.useFakeTimers();
  origin = fakeOrigin();
  pages = [];
});
afterEach(() => {
  for (const page of pages) page.connection.close();
  vi.useRealTimers();
});

/** Messages and locks between the pages have arrived. */
const settle = () => vi.advanceTimersByTimeAsync(50);

/** Opens one more page. `lacks` names the API this browser does not have. */
async function openPage({ state = "visible", lacks } = {}) {
  const id = `page-${pages.length + 1}`;
  const sources = [];
  const log = [];
  const handlers = {
    onOpen: vi.fn(),
    onDisconnect: vi.fn(),
    onActivity: vi.fn(),
    onChange: vi.fn(),
    onResume: vi.fn(),
  };
  const page = { sources, log, handlers, most: 0 };

  class EventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      sources.push(this);
      log.push("connect");
      page.most = Math.max(page.most, page.live().length);
    }
    close() {
      this.closed = true;
    }
    open() {
      this.onopen?.();
    }
    emit(data) {
      this.onmessage?.({ data: JSON.stringify(data) });
    }
  }

  const shared = origin.forPage(id, () => log.push("announce"));
  const document = new EventTarget();
  Object.defineProperties(document, {
    visibilityState: { get: () => state },
    hidden: { get: () => state === "hidden" },
  });
  const window = new EventTarget();
  const navigator = lacks === "Web Locks" ? {} : { locks: shared.locks };
  const BroadcastChannel = lacks === "BroadcastChannel" ? undefined : shared.BroadcastChannel;
  Object.assign(
    window,
    { document, navigator, EventSource },
    BroadcastChannel && { BroadcastChannel },
  );
  const { connectEvents } = load({ document, window, navigator, BroadcastChannel, EventSource });

  const turn = async (next) => {
    state = next;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1000); // so that no two pages are hidden for equally long
  };
  const leave = async (type, persisted) => {
    const event = new Event(type);
    Object.defineProperty(event, "persisted", { value: persisted });
    window.dispatchEvent(event);
    await settle();
  };
  Object.assign(page, {
    live: () => sources.filter((source) => !source.closed),
    hide: () => turn("hidden"),
    show: () => turn("visible"),
    pagehide: () => leave("pagehide", true),
    pageshow: () => leave("pageshow", true),
    crash: shared.crash,
    delayMessages: shared.delayMessages,
    connect: (project = "/library") => {
      page.connection = connectEvents({ project, ...handlers });
    },
  });
  page.connect();
  pages.push(page);
  await vi.advanceTimersByTimeAsync(1000);
  page.live()[0]?.open();
  return page;
}

async function openPages(count, options) {
  const opened = [];
  for (let i = 0; i < count; i++) opened.push(await openPage(options));
  return opened;
}

/** 1 for every page that holds a connection, in the order the pages were opened. */
const holding = () => pages.map((page) => page.live().length).join("");

describe("up to 4 pages nobody releases (L2)", () => {
  it("keeps 4 hidden pages connected for an hour", async () => {
    const four = await openPages(4);
    for (const page of four) await page.hide();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(holding()).toBe("1111");
    expect(four.map((page) => page.sources.length)).toEqual([1, 1, 1, 1]);
  });

  it("delivers an activity event to a page that is hidden and not released", async () => {
    const [page] = await openPages(4);
    await page.hide();
    await vi.advanceTimersByTimeAsync(3_600_000);
    const event = {
      type: "activity",
      tool: "write_html",
      kind: "write",
      target: null,
      nodes: [],
      ok: true,
      at: 1,
    };
    page.live()[0].emit(event);
    expect(page.handlers.onActivity).toHaveBeenCalledWith(event);
  });
});

describe("the fifth page (L2)", () => {
  /** Four pages, hidden in another order than they were opened: second, fourth, first, third. */
  async function fourHidden() {
    const four = await openPages(4);
    for (const i of [1, 3, 0, 2]) await four[i].hide();
    await vi.advanceTimersByTimeAsync(60_000);
    return four;
  }

  it("makes exactly the longest hidden one release, the sixth the next", async () => {
    await fourHidden();
    await openPage();
    expect(holding()).toBe("10111");
    await openPage();
    expect(holding()).toBe("101011");
  });

  it("keeps the longest hidden page first in line through a project change in it", async () => {
    const four = await fourHidden();
    four[1].connection.close();
    four[1].connect("/town-library");
    await vi.advanceTimersByTimeAsync(60_000);
    await openPage();
    expect(holding()).toBe("10111");
  });

  it("is not released by its own announcement when it starts hidden", async () => {
    await fourHidden();
    await openPage({ state: "hidden" });
    expect(holding()).toBe("10111");
  });

  it("keeps its connection when it starts hidden and all others are visible", async () => {
    await openPages(4);
    await openPage({ state: "hidden" });
    expect(holding()).toBe("11111");
  });

  it("releases no visible page, with 6 of them", async () => {
    await openPages(6);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(holding()).toBe("111111");
  });

  it("releases only hidden pages, and nothing more once all others are visible", async () => {
    const [first, second] = await openPages(4);
    await first.hide();
    await second.hide();
    await openPage();
    expect(holding()).toBe("01111");
    await openPage();
    expect(holding()).toBe("001111");
    await openPage();
    expect(holding()).toBe("0011111");
  });

  it("releases a page at once when it becomes hidden while more than 4 hold a connection (6 visible)", async () => {
    const six = await openPages(6);
    await six[2].hide();
    expect(holding()).toBe("110111");
  });

  it("releases the next one that becomes hidden too, and with 4 left the third keeps its connection", async () => {
    const six = await openPages(6);
    await six[2].hide();
    await six[4].hide();
    expect(holding()).toBe("110101");
    await six[0].hide();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(holding()).toBe("110101");
  });

  it("releases the longest hidden one, not the page that just became hidden", async () => {
    const four = await openPages(4);
    await openPage({ state: "hidden" });
    await four[1].hide();
    expect(holding()).toBe("11110");
  });

  it.each([
    ["when it starts", async () => openPage()],
    [
      "when it is shown again",
      async () => {
        const page = await openPage();
        await page.hide();
        for (const other of await openPages(4)) await other.hide();
        expect(page.live()).toHaveLength(0);
        page.log.length = 0;
        await page.show();
        return page;
      },
    ],
    [
      "for another project",
      async () => {
        const page = await openPage();
        page.connection.close();
        page.log.length = 0;
        page.connect("/town-library");
        await settle();
        return page;
      },
    ],
  ])("announces a connection before it opens it: %s", async (_name, start) => {
    const page = await start();
    expect(page.log[0]).toBe("announce");
    expect(page.log).toContain("connect");
  });
});

describe("a released page (L3, L5, L6)", () => {
  /** The first of five pages, hidden longer than the others and therefore released. */
  async function released({ opened = true } = {}) {
    const page = await openPage();
    if (!opened) {
      page.connection.close();
      page.sources.length = 0;
      page.connect();
      await settle();
      page.handlers.onOpen.mockClear();
    }
    await page.hide();
    for (const other of await openPages(4)) await other.hide();
    expect(page.live()).toHaveLength(0);
    return page;
  }

  it.each([
    ["had been open", true],
    ["had never been open", false],
  ])("connects on return; the connection %s: onOpen(true)", async (_name, opened) => {
    const page = await released({ opened });
    page.handlers.onOpen.mockClear();
    await page.show();
    expect(page.live()).toHaveLength(1);
    expect(page.live()[0].url).toBe("/events?project=%2Flibrary");
    page.live()[0].open();
    expect(page.handlers.onOpen.mock.calls).toEqual([[true]]);
    page.live()[0].emit({ type: "change", kind: "screen", name: "catalog" });
    expect(page.handlers.onChange).toHaveBeenCalled();
  });

  it("reconnects with onOpen(true) from the back/forward cache, also when it had never been open (L9)", async () => {
    const page = await openPage();
    page.connection.close();
    page.connect();
    page.handlers.onOpen.mockClear();
    await page.pagehide();
    await page.pageshow();
    page.live()[0].open();
    expect(page.handlers.onOpen.mock.calls).toEqual([[true]]);
  });

  it("takes the place of the page that is now the longest hidden", async () => {
    const page = await released();
    await page.show();
    expect(holding()).toBe("10111");
  });

  it("is never a drop", async () => {
    const page = await released();
    await page.show();
    for (const each of pages) expect(each.handlers.onDisconnect).not.toHaveBeenCalled();
  });

  it("starts over for a new project while hidden, and another page releases for it", async () => {
    const page = await released();
    page.connection.close();
    page.connect("/town-library");
    await settle();
    expect(page.live().map((source) => source.url)).toEqual(["/events?project=%2Ftown-library"]);
    expect(holding()).toBe("10111");
  });

  it("never holds two connections", async () => {
    const page = await released();
    await page.show();
    await page.pagehide();
    await page.hide();
    await page.show();
    await page.pageshow();
    await page.show();
    await page.pageshow();
    expect(page.live()).toHaveLength(1);
    expect(page.most).toBe(1);
  });
});

describe("onResume: once per return after a release (L10)", () => {
  const resumed = (page) => page.handlers.onResume.mock.calls.length;

  it("is not called on the first connect, nor after a drop that repairs itself", async () => {
    const page = await openPage();
    const [source] = page.live();
    source.onerror();
    source.open();
    await page.hide();
    await page.show();
    await page.pageshow();
    expect(page.handlers.onOpen.mock.calls).toEqual([[false], [true]]);
    expect(resumed(page)).toBe(0);
  });

  it("is called once for every time a released page connects again", async () => {
    const page = await openPage();
    for (const round of [1, 2]) {
      await page.hide();
      const others = await openPages(4);
      expect(page.live()).toHaveLength(0);
      expect(resumed(page), "not while released").toBe(round - 1);
      await page.show();
      page.live()[0].open();
      for (const other of others) other.connection.close();
      await page.hide();
      await page.show();
      expect(resumed(page)).toBe(round);
    }
  });

  it("is called once for a return from the back/forward cache", async () => {
    const page = await openPage();
    await page.pagehide();
    expect(resumed(page)).toBe(0);
    await page.pageshow();
    page.live()[0].open();
    await page.pageshow();
    expect(resumed(page)).toBe(1);
  });

  it("is optional", async () => {
    const page = await openPage();
    page.connection.close();
    page.handlers.onResume = undefined;
    page.connect();
    await page.pagehide();
    await page.pageshow();
    expect(page.live()).toHaveLength(1);
  });
});

describe("a page that becomes visible is counted again (L11)", () => {
  it("makes the next longest hidden release when the chosen one is shown before it has counted", async () => {
    const four = await openPages(4);
    for (const i of [1, 3, 0, 2]) await four[i].hide();
    const arrive = four[1].delayMessages();
    await openPage();
    expect(holding(), "the chosen one has not heard of the fifth yet").toBe("11111");
    await four[1].show();
    arrive();
    await settle();
    expect(holding()).toBe("11101");
  });
});

describe("a page that is gone no longer counts (L2, L4)", () => {
  it.each([
    ["closed its connection", async (page) => page.connection.close()],
    ["was left (pagehide)", (page) => page.pagehide()],
    ["crashed", async (page) => page.crash()],
  ])("one that %s", async (_name, go) => {
    const four = await openPages(4);
    for (const page of four) await page.hide();
    await go(four[3]);
    await settle();
    const fifth = await openPage();
    expect([four[0], four[1], four[2], fifth].map((page) => page.live().length)).toEqual([
      1, 1, 1, 1,
    ]);
  });

  it("counts again once it is back from the back/forward cache", async () => {
    const four = await openPages(4);
    for (const page of four) await page.hide();
    await four[3].pagehide();
    await openPage();
    await four[3].pageshow();
    expect(holding()).toBe("01111");
  });
});

describe("where the browser cannot count pages, none is released (L2)", () => {
  it.each(["Web Locks", "BroadcastChannel"])("without %s", async (lacks) => {
    const eight = await openPages(8, { lacks });
    for (const page of eight) await page.hide();
    await vi.advanceTimersByTimeAsync(3_600_000);
    await openPage({ lacks });
    expect(holding()).toBe("111111111");
  });
});
