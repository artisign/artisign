// @vitest-environment jsdom
// CHR-1623 — through app.js: a hidden tab that had to give its /events connection back to other tabs is, on return,
// as it was, with the changes made on disk meanwhile. Each case runs for such a tab and for a drop, which keeps it today.
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import html from "./index.html?raw";
import { findingsData, flow, project, stage, unused } from "./analysis.test-helper.js";
import { installDialogStubs } from "./dialog-stub.test-helper.js";
import { fakeOrigin } from "./events-pages.test-helper.js";
import { baseBundle } from "./usecases.test-helper.js";

const body = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const findingRows = () => $$("#analysis-view [data-finding]").map((el) => el.dataset.finding);
const caseRow = (title) =>
  $$('#uc-list-card [role="treeitem"]').find((el) => el.textContent.includes(title));
const screenRow = (name) => $(`#screen-list li[data-screen="${name}"]`);
const screenCurrent = (name) =>
  screenRow(name).querySelector("button[aria-current]").getAttribute("aria-current");

const ROOT_NEXT = "/work/town-library";
/** What `/api/projects` answers, how often it was asked, and how it fails. */
let projects, projectReads, projectsFail;
let sources, visibility, findings, cases, screens, listeners, documentListeners;
/** The app's own connections; the other tabs' are for another project. */
const own = () => sources.filter((source) => !source.url.includes("other-library"));
const live = () => own().filter((source) => !source.closed);

function stubDaemon() {
  vi.stubGlobal(
    "EventSource",
    class {
      constructor(url) {
        this.url = url;
        this.closed = false;
        sources.push(this);
      }
      close() {
        this.closed = true;
      }
    },
  );
  const shared = fakeOrigin().forPage("tab");
  vi.stubGlobal("BroadcastChannel", shared.BroadcastChannel);
  Object.defineProperty(navigator, "locks", { value: shared.locks, configurable: true });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (input, init) => {
    const { pathname } = new URL(input, location.href);
    const sent = init?.body ? JSON.parse(init.body) : null;
    const json = (value, headers) => Response.json(value, { headers });
    if (pathname === "/api/projects") {
      projectReads++;
      if (projectsFail === "the network") throw new TypeError("Failed to fetch");
      if (projectsFail) return new Response("no", { status: 500 });
      return json(projects);
    }
    if (pathname === "/api/analysis") return json(findings, { etag: `"${findings.revision}"` });
    if (pathname === "/api/screens")
      return json({ screens: screens.map((name) => ({ name, tags: [], notes: "" })) });
    if (pathname === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (pathname === "/api/mockups") return json({ mockups: [] });
    if (pathname === "/api/tags") return json({ tags: [] });
    if (pathname === "/api/flows") return json({ flows: [] });
    if (pathname === "/api/comments") return json({ comments: [] });
    if (pathname === "/api/tools/list_use_cases") {
      const matching = cases.filter((c) => !sent?.status || c.status === sent.status);
      return json({
        total: matching.length,
        use_cases: matching.map((c) => ({ ...c, steps: 3, variants: 0 })),
        facets: {},
        facets_truncated: ["group"],
        counts: { use_cases: cases.length, personas: 0, dimensions: 0, data_objects: 0 },
        personas: [],
        dimensions: [],
        data_objects: [],
      });
    }
    if (pathname === "/api/tools/get_use_case") {
      const found = cases.find((c) => c.id === sent.id);
      return json({
        ...baseBundle,
        use_case: { ...baseBundle.use_case, id: found.id, title: found.title },
      });
    }
    if (pathname === "/api/world")
      return json({ entities: [], relationship_types: [], constellations: [] });
    return json({});
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  document.body.innerHTML = body;
  const memory = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => void memory.set(key, String(value)),
    removeItem: (key) => void memory.delete(key),
    get length() {
      return memory.size;
    },
    key: (i) => [...memory.keys()][i] ?? null,
    clear: () => memory.clear(),
  });
  visibility = "visible";
  projects = { active: project, recent: [], open: [{ root: project, name: "reading-circles" }] };
  projectReads = 0;
  projectsFail = null;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.spyOn(document, "hidden", "get").mockImplementation(() => visibility === "hidden");
  sources = [];
  findings = findingsData([flow, stage, unused("index")], { revision: "r1" });
  cases = [
    { id: "borrow", title: "Take a book home", status: "ready" },
    { id: "reserve", title: "Hold a copy", status: "draft" },
  ];
  screens = ["catalog", "desk"];
  installDialogStubs();
  listeners = vi.spyOn(window, "addEventListener");
  documentListeners = vi.spyOn(document, "addEventListener");
  stubDaemon();
});

afterEach(() => {
  for (const [type, handler, options] of listeners.mock.calls)
    window.removeEventListener(type, handler, options);
  for (const [type, handler, options] of documentListeners.mock.calls)
    document.removeEventListener(type, handler, options);
  history.replaceState(null, "", location.pathname);
  delete navigator.locks;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function boot(hash = "") {
  history.replaceState(null, "", location.pathname + hash);
  await import("./app.js");
  await tick();
  own().at(-1).onopen();
  await tick(500);
}

async function click(el) {
  expect(el, "the control").not.toBeNull();
  expect(el, "the control").toBeDefined();
  el.click();
  await tick(500);
}

const setVisibility = async (state, ms = 0) => {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  await tick(ms);
};

/** Four more tabs of the same browser connect: with the app's that is one more than may stay while some are hidden. */
async function openOtherTabs() {
  const others = [];
  for (let i = 0; i < 4; i++) {
    vi.resetModules();
    const { connectEvents } = await import("./sse.js");
    others.push(connectEvents({ project: "/other-library", onChange: () => {} }));
    await tick(100);
  }
  return () => others.forEach((other) => other.close());
}

/** The two ways to miss a change: the tab was hidden (and gave its connection back), or the connection dropped. */
const ABSENCES = {
  "a hidden tab": async (change) => {
    await setVisibility("hidden", 1000);
    const closeOtherTabs = await openOtherTabs();
    expect.soft(live(), "released").toHaveLength(0);
    change();
    await setVisibility("visible");
    expect.soft(live(), "connected again").toHaveLength(1);
    live().at(-1)?.onopen();
    await tick(1000);
    closeOtherTabs();
  },
  "a drop": async (change) => {
    own().at(-1).onerror();
    change();
    own().at(-1).onopen();
    await tick(1000);
  },
};

const newFinding = {
  ...stage,
  id: "journey.stage_without_use_case|stage:read-answer",
  refs: ["stage:read-answer"],
  message: "A stage added on disk",
};
const addFinding = () => {
  findings = findingsData([flow, stage, unused("index"), newFinding], { revision: "r2" });
};

describe.each(Object.keys(ABSENCES))("after %s, as before it and up to date (L7)", (absence) => {
  const away = ABSENCES[absence];

  it("keeps the filter in Analysis", async () => {
    await boot("#/analysis/findings");
    await click($('[data-filter="severity"]'));
    await click($('.chrome-menu [data-value="gap"]'));
    expect(findingRows()).not.toContain(unused("index").id);
    const before = location.hash;
    await away(addFinding);
    expect(findingRows()).toContain(newFinding.id);
    expect(findingRows()).not.toContain(unused("index").id);
    expect(location.hash).toBe(before);
  });

  it("keeps an open dialog with the typed text", async () => {
    await boot("#/analysis/findings");
    await click($(`[data-finding="${flow.id}"] [data-action="acknowledge"]`));
    const field = $("#analysis-ack-reason");
    field.value = "The desk is reached by the stairs";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.focus();
    await away(addFinding);
    expect($("#analysis-ack-dialog").open).toBe(true);
    expect($("#analysis-ack-reason")).toBe(field);
    expect(field.value).toBe("The desk is reached by the stairs");
    expect(document.activeElement).toBe(field);
    expect(findingRows()).toContain(newFinding.id);
  });

  it("keeps the filter and the open case in Use Cases", async () => {
    await boot();
    await click($('[data-view="usecases"]'));
    await click(
      $$("#uc-list-card .uc-filter-chip-main").find((el) => el.textContent.startsWith("Status")),
    );
    await click($('[role="menu"] [data-value="ready"]'));
    await click(caseRow("Take a book home"));
    expect(caseRow("Hold a copy")).toBeUndefined();
    await away(() => {
      cases = [...cases, { id: "join", title: "Join a reading circle", status: "ready" }];
    });
    expect(caseRow("Join a reading circle")).toBeDefined();
    expect(caseRow("Hold a copy")).toBeUndefined();
    expect(caseRow("Take a book home").getAttribute("aria-selected")).toBe("true");
    expect($("[data-case]").dataset.case).toBe("borrow");
  });

  it("keeps the selected screen", async () => {
    await boot();
    await click(screenRow("desk").querySelector("button"));
    expect(screenCurrent("desk")).toBe("true");
    await away(() => {
      screens = [...screens, "loans"];
    });
    expect(screenRow("loans")).not.toBeNull();
    expect(screenCurrent("desk")).toBe("true");
  });
});

describe("the Live chip while a tab is hidden and back (L5)", () => {
  it("never says Offline", async () => {
    await boot("#/analysis/findings");
    const said = new Set();
    const read = () => {
      for (const id of ["connection", "topbar-connection"]) {
        const chip = $(`#${id}`);
        said.add(`${chip.dataset.state} ${$(`#${id}-label`).textContent}`);
      }
    };
    const observer = new MutationObserver(read);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    read();
    await ABSENCES["a hidden tab"](addFinding);
    await setVisibility("hidden", 5000);
    await setVisibility("visible", 1000);
    observer.disconnect();
    expect([...said]).toEqual(["live Live"]);
  });

  it("says Offline for a drop while visible", async () => {
    await boot("#/analysis/findings");
    own().at(-1).onerror();
    expect($("#connection-label").textContent).toBe("Offline");
  });
});

describe("a change made while the tab was hidden (L3)", () => {
  it("is shown after the return, over one connection", async () => {
    await boot("#/analysis/findings");
    await ABSENCES["a hidden tab"](addFinding);
    expect(findingRows()).toContain(newFinding.id);
    expect(live()).toHaveLength(1);
  });
});

describe("the projects are read again after the return (L10)", () => {
  const other = { root: ROOT_NEXT, name: "town-library" };
  const chip = () => `${$("#connection").dataset.state} ${$("#connection-label").textContent}`;

  /** The tab is released, `meanwhile` happens, the tab returns. */
  async function releasedWhile(meanwhile) {
    await setVisibility("hidden", 1000);
    const closeOtherTabs = await openOtherTabs();
    expect(live(), "released").toHaveLength(0);
    meanwhile();
    projectReads = 0;
    await setVisibility("visible");
    return closeOtherTabs;
  }

  it("moves to the active project when its own was closed meanwhile, and is not Offline", async () => {
    await boot();
    const closeOtherTabs = await releasedWhile(() => {
      projects = { active: ROOT_NEXT, recent: [project], open: [other] };
    });
    // The daemon refuses the closed project's stream: if the tab still waits for it, it says so.
    for (const source of live()) if (!source.url.includes("town-library")) source.onerror?.();
    await tick(1000);
    expect($("#project-button-name").textContent).toBe("town-library");
    expect(live().map((source) => source.url)).toEqual([
      `/events?project=${encodeURIComponent(ROOT_NEXT)}`,
    ]);
    live()[0].onopen();
    await tick(1000);
    expect(chip()).toBe("live Live");
    closeOtherTabs();
  });

  it("moves to a project opened meanwhile when it had none", async () => {
    projects = { active: null, recent: [], open: [] };
    await boot();
    const closeOtherTabs = await releasedWhile(() => {
      projects = { active: ROOT_NEXT, recent: [], open: [other] };
    });
    await tick(1000);
    expect($("#project-button-name").textContent).toBe("town-library");
    closeOtherTabs();
  });

  it("lists a project opened and closed meanwhile among the recent ones", async () => {
    projects = { active: null, recent: [], open: [] };
    await boot();
    const closeOtherTabs = await releasedWhile(() => {
      projects = { active: null, recent: [ROOT_NEXT], open: [] };
    });
    live().at(-1).onopen();
    await tick(1000);
    expect($("#empty-recent-list").textContent).toContain(ROOT_NEXT);
    closeOtherTabs();
  });

  it("stays on its project when another one was opened meanwhile", async () => {
    await boot();
    const closeOtherTabs = await releasedWhile(() => {
      projects = { ...projects, active: ROOT_NEXT, open: [...projects.open, other] };
    });
    live().at(-1).onopen();
    await tick(1000);
    expect(projectReads, "read again").toBeGreaterThan(0);
    expect($("#project-button-name").textContent).toBe("reading-circles");
    expect(live()).toHaveLength(1);
    closeOtherTabs();
  });

  it.each(["the network", "the daemon"])(
    "throws nothing when %s fails the request",
    async (failing) => {
      const thrown = [];
      const collect = (reason) => thrown.push(reason);
      process.on("unhandledRejection", collect);
      vi.spyOn(console, "error").mockImplementation(() => {});
      await boot();
      const closeOtherTabs = await releasedWhile(() => {
        projectsFail = failing;
      });
      live().at(-1).onopen();
      await tick(1000);
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 0)); // rejections are reported after the microtasks
      process.off("unhandledRejection", collect);
      expect(projectReads, "read again").toBeGreaterThan(0);
      expect(thrown).toEqual([]);
      expect($("#project-button-name").textContent).toBe("reading-circles");
      expect(chip()).toBe("live Live");
      closeOtherTabs();
    },
  );
});
