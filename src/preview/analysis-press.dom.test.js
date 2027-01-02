// @vitest-environment jsdom
// CHR-1246 — a press is never lost (journey map contract, point 39): from pointerdown inside the Analysis tab until its
// click is handled, new data waits; then only the latest is drawn. Built once in the shell, so every view is driven
// through it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildModel } from "../analysis/model.ts";
import { graph } from "../http/analysis-parts.ts";
import { analysisSnapshot, numberedIds } from "../tools/test-fixtures.ts";
import { createAnalysisView } from "./analysis.js";
import { analysisFromRoute } from "./analysis-route.js";
import { circles } from "./analysis-map.test-helper.js";
import { findingsData, flow, project, stage } from "./analysis.test-helper.js";
import { installDialogStubs } from "./dialog-stub.test-helper.js";

const $ = (selector, within = root) => within.querySelector(selector);
const settle = () => vi.advanceTimersByTimeAsync(50);

let root, view, onGo, revision, names, findings, journeys, comments;
/** An answer named here is on its way until its promise resolves. */
let onItsWay;

const snapshot = analysisSnapshot({
  useCases: [
    { id: "join", title: "Enter a reading circle", creates: ["membership"] },
    { id: "borrow", title: "Take a book home", reads: ["membership"] },
  ],
});

/** Every part as the daemon would send it now, with the names of this revision. */
function part(name) {
  if (name === "findings") {
    const answer = stage.message === names.finding ? stage : { ...stage, message: names.finding };
    return {
      ...findings,
      findings: [flow, answer],
      titles: { ...findings.titles, ...names.titles },
      revision,
    };
  }
  const titles = { ...findings.titles, "use_case:borrow": "Take a book home", ...names.titles };
  const common = { revision, titles, groups: {}, warnings: [] };
  const cases = ["borrow", "join", ...numberedIds("read", 5)];
  if (name === "coverage")
    return {
      ...common,
      personas: [{ id: "reader", generated: false, use_cases: ["join"] }],
      dimensions: [],
    };
  if (name === "lifecycle")
    return {
      ...common,
      data_objects: [{ id: "loan", create: cases, read: [], update: [], delete: [], unknown: [] }],
    };
  if (name === "cost")
    return {
      ...common,
      metrics: {
        use_cases: ["borrow", "join"].map((id, i) => ({
          id,
          user_steps: 2 + i,
          entry_depth: 2 - i,
          weighted_cost: null,
        })),
        families: [],
        journeys: [],
      },
      frequency: {},
      limits: { frequent_steps: 5 },
      factors: {},
    };
  const drawn = graph({ snapshot, model: buildModel(snapshot) });
  return {
    ...drawn,
    ...common,
    nodes: drawn.nodes.map((n) => ({ ...n, title: titles[n.ref] ?? n.title })),
  };
}

function mapData() {
  const data = circles({ findings: { "stage:answer-late": [stage.id] } });
  data.revision = revision;
  for (const [ref, title] of Object.entries(names.titles)) {
    if (!ref.startsWith("stage:")) continue;
    data.stages.find((s) => `stage:${s.id}` === ref).title = title;
    data.titles[ref] = title;
  }
  return data;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("requestAnimationFrame", (cb) => setTimeout(cb, 0));
  Element.prototype.scrollIntoView = () => {};
  installDialogStubs();
  root = document.createElement("div");
  document.body.replaceChildren(root);
  revision = "r1";
  names = { titles: {}, finding: stage.message };
  findings = findingsData([flow, stage], { revision });
  journeys = mapData;
  comments = [];
  onItsWay = {};
  vi.stubGlobal("fetch", async (input) => {
    const { pathname, searchParams } = new URL(input, location.href);
    if (pathname === "/api/journeys") {
      await onItsWay.journeys;
      return Response.json(journeys());
    }
    if (pathname === "/api/comments") {
      await onItsWay.comments;
      return Response.json({ comments });
    }
    if (pathname === "/api/analysis") {
      await onItsWay[searchParams.get("part")];
      return Response.json(part(searchParams.get("part")));
    }
    return Response.json({ personas: [], use_cases: [] });
  });
  const stored = new Map();
  onGo = vi.fn();
  view = createAnalysisView({
    rootEl: root,
    project: () => project,
    api: {
      fetchAnalysis: async (_root, name, tag) => {
        await onItsWay[name];
        return tag === `"${revision}"`
          ? { ok: true, notModified: true }
          : { ok: true, data: structuredClone(part(name)), etag: `"${revision}"` };
      },
    },
    onGo,
    onRoute: () => {},
    prefs: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
    },
  });
});

afterEach(() => {
  view.hide();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openView(hash) {
  const route = analysisFromRoute(hash);
  view.setView(route.view, route.filters);
  await view.show();
  await settle();
}

const pointer = (el, type, x = 100, y = 100) =>
  el.dispatchEvent(
    new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y,
    }),
  );

/** An agent writes: the next read has another revision and these names. */
function write(next, change) {
  revision = next;
  Object.assign(names.titles, change.titles);
  if (change.finding) names.finding = change.finding;
  void view.refresh();
}

const shows = (words) => document.body.textContent.includes(words);

/** pointerdown, an arrival, the release and its click — as a browser sends them when what was pressed is still there. */
async function pressAcross(pressed, change, words) {
  expect(pressed, "the control").not.toBeNull();
  pointer(pressed, "pointerdown");
  write("r2", change);
  await settle();
  expect(shows(words), "the new data waits").toBe(false);
  expect(pressed.isConnected, "what is pressed stays").toBe(true);
  pointer(pressed, "pointerup");
  pressed.click();
  await settle();
}

const popover = () => $("[data-popover]:not([hidden])", document.body);
const dialog = () => $("#analysis-ack-dialog[open]", document.body);
const NEW = "Renamed by an agent";
const rename = (ref) => ({ titles: { [ref]: NEW } });

describe("a press is never lost, view by view (39)", () => {
  it.each([
    [
      "Findings, Acknowledge on a finding",
      "#/analysis/findings",
      () => $(`[data-finding="${flow.id}"] [data-action="acknowledge"]`),
      { finding: NEW },
      () => expect(dialog()).not.toBeNull(),
    ],
    [
      "Findings, a place chip",
      "#/analysis/findings",
      () => $(`[data-finding="${flow.id}"] [data-place="use_case:join#guest/select"]`),
      { finding: NEW },
      () =>
        expect(onGo).toHaveBeenCalledWith({
          view: "usecases",
          useCase: "join",
          variant: "guest",
          step: "select",
        }),
    ],
    [
      "Coverage, a cell",
      "#/analysis/coverage",
      () => $('[data-row="persona:reader"] [data-action="open-cell"]'),
      rename("persona:reader"),
      () => expect(popover()).not.toBeNull(),
    ],
    [
      "Data objects, n more",
      "#/analysis/data-objects",
      () => $('[data-row="data_object:loan"] [data-action="show-more"]'),
      rename("data_object:loan"),
      () => expect(popover()).not.toBeNull(),
    ],
    [
      "Cost, a sort head",
      "#/analysis/cost",
      () => $('th[data-column="entry_depth"] [data-action="sort"]'),
      rename("use_case:borrow"),
      () => expect($('th[data-column="entry_depth"]').getAttribute("aria-sort")).not.toBeNull(),
    ],
    [
      "Graph, a node",
      "#/analysis/graph?focus=use_case%3Ajoin",
      () => $('[data-graph-node="use_case:borrow"]'),
      rename("use_case:borrow"),
      () => expect($('[data-graph-node="use_case:borrow"]').dataset.role).toBe("focus"),
    ],
  ])("%s", async (_name, hash, control, change, done) => {
    await openView(hash);
    await pressAcross(control(), change, NEW);
    done();
    expect(shows(NEW), "drawn after the click").toBe(true);
  });

  it("Graph, a search result", async () => {
    await openView("#/analysis/graph?focus=use_case%3Ajoin");
    const search = $("[data-graph-search]");
    search.focus();
    search.value = "book";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await pressAcross($('[data-search-result="use_case:borrow"]'), rename("use_case:borrow"), NEW);
    expect($('[data-graph-node="use_case:borrow"]').dataset.role).toBe("focus");
    expect(shows(NEW)).toBe(true);
  });

  it("an entry in an open popover", async () => {
    await openView("#/analysis/coverage");
    $('[data-row="persona:reader"] [data-action="open-cell"]').click();
    await settle();
    await pressAcross($('[data-place="use_case:join"]', popover()), rename("use_case:join"), NEW);
    expect(onGo).toHaveBeenCalledWith({ view: "usecases", useCase: "join" });
  });
});

const station = (id) => $(`[data-map-stage="${id}"]`);
const panel = () => $("#analysis-map-panel:not([hidden])", document.body);
const inPanel = (name) => $(`[data-action="${name}"]`, panel());
const OTHER = "stage:session-covered";
async function openStage(id) {
  station(id).click();
  await settle();
}

describe("a press on the journey map is never lost (39)", () => {
  beforeEach(() => openView("#/analysis"));

  it("on a station", async () => {
    await pressAcross(station("register"), rename(OTHER), NEW);
    expect(panel()).not.toBeNull();
    expect(station("register").classList.contains("is-selected")).toBe(true);
    expect(shows(NEW)).toBe(true);
  });

  it("on a persona toggle, pressed on what is inside it", async () => {
    const toggle = $("[data-map-persona]");
    const persona = toggle.dataset.mapPersona;
    await pressAcross(toggle.lastElementChild ?? toggle, rename(OTHER), NEW);
    expect($(`[data-map-persona="${persona}"]`).getAttribute("aria-pressed")).toBe("false");
    expect(shows(NEW)).toBe(true);
  });

  it("on Show in the strip", async () => {
    await pressAcross($('[data-action="show-off-journey"]'), rename(OTHER), NEW);
    expect($("#analysis-map-off:not([hidden])", document.body)).not.toBeNull();
    expect(shows(NEW)).toBe(true);
  });

  it("on Acknowledge in the stage panel", async () => {
    await openStage("answer-late");
    await pressAcross(inPanel("acknowledge"), rename(OTHER), NEW);
    expect(dialog()).not.toBeNull();
    expect(shows(NEW)).toBe(true);
  });

  it("on Next in the stage panel", async () => {
    await openStage("install");
    const heading = () => $("[data-panel-heading]", panel()).textContent;
    const before = heading();
    await pressAcross(inPanel("next"), rename(OTHER), NEW);
    expect(heading()).not.toBe(before);
    expect(shows(NEW)).toBe(true);
  });

  it("on Close in the stage panel", async () => {
    await openStage("register");
    await pressAcross(inPanel("close-panel"), rename(OTHER), NEW);
    expect(panel()).toBeNull();
    expect(shows(NEW)).toBe(true);
  });

  it("while the map is dragged", async () => {
    const viewport = $("[data-map-viewport]");
    const before = viewport.dataset.panX;
    const kept = station("register");
    pointer(viewport, "pointerdown");
    pointer(viewport, "pointermove", 140, 130);
    write("r2", rename(OTHER));
    await settle();
    expect(shows(NEW), "the new data waits").toBe(false);
    expect(kept.isConnected).toBe(true);
    pointer(viewport, "pointermove", 180, 160);
    pointer(viewport, "pointerup", 180, 160);
    await settle();
    expect(viewport.dataset.panX).not.toBe(before);
    expect(shows(NEW)).toBe(true);
  });

  it.each([
    ["the pointer is cancelled", (pressed) => pointer(pressed, "pointercancel")],
    ["it is released outside the tab", () => pointer(document.body, "pointerup")],
    [
      "the pointer is lost and a key is pressed",
      () =>
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true })),
    ],
  ])("waits until %s, then draws", async (_name, end) => {
    const pressed = station("register");
    pointer(pressed, "pointerdown");
    write("r2", rename(OTHER));
    await settle();
    expect(shows(NEW), "the new data waits").toBe(false);
    end(pressed);
    await settle();
    expect(shows(NEW)).toBe(true);
    expect(panel()).toBeNull();
  });

  it("draws only the latest of two arrivals during one press", async () => {
    const pressed = station("register");
    let early = false;
    const observer = new MutationObserver(() => (early ||= shows("The first rename")));
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    pointer(pressed, "pointerdown");
    write("r2", { titles: { [OTHER]: "The first rename" } });
    await settle();
    write("r3", rename(OTHER));
    await settle();
    expect(shows(NEW), "the new data waits").toBe(false);
    pointer(pressed, "pointerup");
    pressed.click();
    await settle();
    observer.disconnect();
    expect(early, "the first answer is never drawn").toBe(false);
    expect(shows(NEW)).toBe(true);
    expect(panel()).not.toBeNull();
  });
});

const keyboard = (el, type, key = " ", rest = {}) =>
  el.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...rest }));

/** Space goes down on the focused control and an agent writes: a button acts only when Space goes up. */
async function holdSpace(control, change) {
  expect(control, "the control").not.toBeNull();
  control.focus();
  keyboard(control, "keydown");
  write("r2", change);
  await settle();
  expect(shows(NEW), "the new data waits").toBe(false);
  expect(control.isConnected, "what is pressed stays").toBe(true);
}

/** As a browser releases Space on a button: keyup, then the click. */
async function releaseSpace(control) {
  keyboard(control, "keyup");
  control.click();
  await settle();
}

describe("a press of Space is never lost either (41)", () => {
  it.each([
    [
      "a station",
      "#/analysis",
      () => station("register"),
      rename(OTHER),
      () => expect(panel()).not.toBeNull(),
    ],
    [
      "Acknowledge in Findings",
      "#/analysis/findings",
      () => $(`[data-finding="${flow.id}"] [data-action="acknowledge"]`),
      { finding: NEW },
      () => expect(dialog()).not.toBeNull(),
    ],
    [
      "a cell in Coverage",
      "#/analysis/coverage",
      () => $('[data-row="persona:reader"] [data-action="open-cell"]'),
      rename("persona:reader"),
      () => expect(popover()).not.toBeNull(),
    ],
  ])(
    "on %s: new data waits for the click, then is drawn",
    async (_name, hash, control, change, done) => {
      await openView(hash);
      const pressed = control();
      await holdSpace(pressed, change);
      await releaseSpace(pressed);
      done();
      expect(shows(NEW), "drawn right after").toBe(true);
    },
  );

  it("holds nothing in a text field", async () => {
    await openView("#/analysis/graph?focus=use_case%3Ajoin");
    const search = $("[data-graph-search]");
    search.focus();
    keyboard(search, "keydown");
    write("r2", rename("use_case:borrow"));
    await settle();
    expect(shows(NEW)).toBe(true);
  });

  it.each([
    ["the control loses the focus", (pressed) => pressed.blur()],
    ["another key is pressed", (pressed) => keyboard(pressed, "keydown", "Tab")],
    ["Space goes up without a click", (pressed) => keyboard(pressed, "keyup")],
  ])("ends when %s", async (_name, end) => {
    await openView("#/analysis");
    const pressed = station("register");
    await holdSpace(pressed, rename(OTHER));
    end(pressed);
    await settle();
    expect(shows(NEW)).toBe(true);
    expect(panel()).toBeNull();
  });

  it("is one press while the key repeats, and over with its release", async () => {
    await openView("#/analysis");
    const pressed = station("register");
    await holdSpace(pressed, rename(OTHER));
    for (let i = 0; i < 3; i++) {
      keyboard(pressed, "keydown", " ", { repeat: true });
      await settle();
    }
    expect(shows(NEW), "a repeat is not another key").toBe(false);
    await releaseSpace(pressed);
    expect(panel()).not.toBeNull();
    expect(shows(NEW)).toBe(true);
    write("r3", { titles: { [OTHER]: "Renamed once more" } });
    await settle();
    expect(shows("Renamed once more")).toBe(true);
  });
});

describe("a press is over only when no press is held (43)", () => {
  beforeEach(() => openView("#/analysis"));

  /** Space goes down on the control, the pointer does `then`, the 20 ms of a released press pass, and only then an agent writes. */
  async function spaceThen(control, then) {
    control.focus();
    keyboard(control, "keydown");
    then(control);
    await settle();
    write("r2", rename(OTHER));
    await settle();
    expect(shows(NEW), "Space is still held").toBe(false);
    expect(control.isConnected).toBe(true);
    await releaseSpace(control);
    expect(panel(), "the click of Space").not.toBeNull();
    expect(shows(NEW)).toBe(true);
  }

  it("is a Space press still after one pointer move without a button", async () => {
    await spaceThen(station("register"), (control) =>
      control.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, buttons: 0 })),
    );
  });

  it.each(["pointerup", "pointercancel"])(
    "is a Space press still after %s of a pointer press it began in",
    async (type) => {
      const control = station("register");
      pointer(control, "pointerdown");
      await spaceThen(control, () => pointer(control, type));
    },
  );

  const section = (name) => $(`[data-section="${name}"]`, panel());
  /** Reads `name` is on its way from here on, until `arrive()`. */
  function delay(name) {
    let arrive;
    onItsWay[name] = new Promise((resolve) => (arrive = resolve));
    return arrive;
  }

  // Each answer is already on its way when the pointer press begins. The press is lost, and Space going down ends it and
  // begins the next one at once.
  it.each([
    [
      "a view the shell reads",
      async () => {
        await openView("#/analysis/findings");
        const arrive = delay("findings");
        write("r2", { finding: NEW });
        return {
          control: $(`[data-finding="${flow.id}"] [data-action="acknowledge"]`),
          arrive,
          drawn: () => shows(NEW),
        };
      },
    ],
    [
      "the map's journeys",
      async () => {
        const arrive = delay("journeys");
        write("r2", rename(OTHER));
        return { control: station("register"), arrive, drawn: () => shows(NEW) };
      },
    ],
    [
      "the connections of the stage panel",
      async () => {
        const arrive = delay("graph");
        await openStage("register");
        const before = section("connections");
        return {
          control: inPanel("close-panel"),
          arrive,
          drawn: () => section("connections") !== before,
        };
      },
    ],
    [
      "the agent's note in the stage panel",
      async () => {
        comments = [
          {
            id: "c1",
            author: "agent",
            text: "Worth a second look",
            node_id: "use_case:register",
            ts: "2026-01-01T00:00:00Z",
          },
        ];
        const arrive = delay("comments");
        await openStage("register");
        return {
          control: inPanel("close-panel"),
          arrive,
          drawn: () => section("agent") !== null,
        };
      },
    ],
  ])("draws nothing between a lost pointer press and the Space press: %s", async (_name, start) => {
    const { control, arrive, drawn } = await start();
    await settle();
    pointer(control, "pointerdown");
    arrive();
    await settle();
    expect(drawn(), "the answer waits for the pointer").toBe(false);
    control.focus();
    keyboard(control, "keydown");
    await settle();
    expect(drawn(), "a press is still held").toBe(false);
    expect(control.isConnected).toBe(true);
    keyboard(control, "keyup");
    await settle();
    expect(drawn(), "drawn once no press is held").toBe(true);
  });
});
