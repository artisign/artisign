// @vitest-environment jsdom
//
// CHR-1246 — the journey map in the Analysis tab: both views, marks, persona filter, the change between the views, the stage
// and off-journey panels, keyboard, hidden lists, refetch and route. The api, the storage, the clock and the frames are
// injected. Hooks are the ones of the map's contract.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { makeNativePopover } from "./dialog-stub.test-helper.js";
import { createJourneyMap } from "./analysis-map.js";
import { circles, journeysResponse, large, line } from "./analysis-map.test-helper.js";
import { accepted } from "./analysis.test-helper.js";
import { fadeAt, mergedPositions, splitPositions } from "./analysis-map-layout.js";
import { offJourneyOf, stageMarks, stageName, visitMarks } from "./analysis-map-data.js";

const PROJECT = "/projects/library";
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const controlText = (el) => {
  const copy = el.cloneNode(true);
  for (const icon of $$(".icon", copy)) icon.remove();
  return text(copy);
};
const shown = (sel) => $$(sel).filter((el) => !el.closest("[hidden]"));
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const stage = (id) => $(`[data-map-stage="${id}"]`);
const visit = (ref) => $(`[data-map-visit="${ref}"]`);
const toggle = (persona) => $(`[data-map-persona="${persona}"]`);
const modeButton = (mode) => $(`[data-map-mode="${mode}"]`);
const action = (name, root = document) => $(`[data-action="${name}"]`, root);
const panel = () => $("#analysis-map-panel:not([hidden])");
const offPanel = () => $("#analysis-map-off:not([hidden])");
const section = (name, root) => $(`[data-section="${name}"]`, root);
const viewport = () => $("[data-map-viewport]");
const view = () => [viewport().dataset.zoom, viewport().dataset.panX, viewport().dataset.panY];
const at = (el) => ({ x: Number(el.dataset.x), y: Number(el.dataset.y) });
const places = () =>
  Object.fromEntries($$("[data-map-visit]").map((el) => [el.dataset.mapVisit, at(el)]));
const key = (el, name) => {
  const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  // A browser clicks a focused button on Enter.
  if (name === "Enter" && !event.defaultPrevented && el.tagName === "BUTTON") el.click();
  return event;
};
const zoomIn = () =>
  viewport().dispatchEvent(
    new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }),
  );
const drag = (dx, dy) => {
  const send = (type, x, y) =>
    viewport().dispatchEvent(
      new MouseEvent(type, {
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        bubbles: true,
      }),
    );
  send("pointerdown", 100, 100);
  send("pointermove", 100 + dx, 100 + dy);
  send("pointerup", 100 + dx, 100 + dy);
};

const finding = (id, check, severity, refs, message, rest = {}) => ({
  id,
  check,
  severity,
  refs,
  message,
  ...rest,
});
const HOSTILE = 'The ref "data_object:session" <b>is never provided</b>.';
const openFindings = [
  finding("f-gap", "use_case.input.unprovided", "gap", ["use_case:ask-volunteers"], HOSTILE),
  finding(
    "f-hint",
    "journey.stage.hint",
    "hint",
    ["stage:ask-volunteers"],
    'Stage "stage:ask-volunteers" waits with no timeout.',
  ),
  finding("f-old", "journey.stage.hint", "hint", ["stage:ask-volunteers"], "Already accepted.", {
    acknowledged: { reason: "fine" },
  }),
];
const titles = {
  "use_case:ask-volunteers": "Ask volunteers to host",
  "use_case:plan-sessions": "Plan the sessions",
  "data_object:session": "Reading session",
  "screen:host-list": "Host list",
};
const screenIds = ["host-list", "s2", "s3", "s4", "s5", "s6", "s7"];
const graph = {
  nodes: [
    ...Object.entries(titles).map(([ref, title]) => ({ ref, title })),
    ...screenIds.slice(1).map((id) => ({ ref: `screen:${id}`, title: id })),
  ],
  edges: [
    {
      from: "use_case:plan-sessions",
      to: "use_case:ask-volunteers",
      kind: "provides",
      objects: ["data_object:session"],
    },
    ...screenIds.map((id) => ({
      from: "use_case:ask-volunteers",
      to: `screen:${id}`,
      kind: "uses",
    })),
    { from: "use_case:plan-sessions", to: "screen:host-list", kind: "uses" },
    { from: "use_case:create-circle", to: "screen:host-list", kind: "uses" },
  ],
};

/** The library example with findings and validation. */
const library = (rest = {}) => {
  const data = circles({
    findings: { "stage:ask-volunteers": ["f-gap", "f-hint"] },
    validation: {
      "stage:ask-volunteers": { status: "partial", counts: { passed: 4, total: 6 } },
      "stage:register": { status: "stale", counts: { passed: 0, total: 2 } },
      "journey:organiser/ask": { status: "fail", counts: { passed: 1, total: 6 } },
    },
    cross_cutting: ["sign-in"],
    ...rest,
  });
  data.titles = { ...titles, ...data.titles };
  return data;
};

let root;
let api;
let prefs;
let time;
let frames;
let reduced;
let journeys;
let findings;
let project;
let calls;

const ok = (data, etag) => async () => ({ ok: true, data, etag });

function storage() {
  const values = new Map();
  return {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => void values.set(name, String(value)),
    removeItem: (name) => void values.delete(name),
  };
}

function frame(ms = 0) {
  time += ms;
  for (const callback of frames.splice(0)) callback(time);
}
function settle() {
  for (let i = 0; i < 50 && frames.length; i++) frame(500);
  expect(frames).toHaveLength(0);
}

function create() {
  root = document.createElement("section");
  document.body.replaceChildren(root);
  return createJourneyMap({
    rootEl: root,
    project: () => project,
    api,
    prefs,
    now: () => time,
    raf: (callback) => frames.push(callback),
    reducedMotion: () => reduced,
    ...calls,
  });
}

function prepare({ data = library(), found = openFindings } = {}) {
  journeys = data;
  findings = {
    findings: found,
    not_checkable: [],
    skipped: [],
    stale_acknowledgements: [],
    open_by_use_case: {},
    titles,
  };
  return create();
}

async function open(options) {
  const map = prepare(options);
  await map.show();
  await flush();
  settle();
  return map;
}

beforeEach(() => {
  time = 1000;
  frames = [];
  reduced = false;
  project = PROJECT;
  prefs = storage();
  calls = {
    onGo: vi.fn(),
    onRoute: vi.fn(),
    onAcknowledge: vi.fn(),
    agentNote: vi.fn(async () => null),
  };
  api = {
    fetchJourneys: vi.fn((_project, etag) => ok(journeys, etag ?? "j1")()),
    fetchAnalysis: vi.fn((_project, part) =>
      ok(part === "graph" ? graph : findings, `${part}-1`)(),
    ),
  };
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn(async () => {}) },
    configurable: true,
  });
});

const lastRoute = () => new URL(calls.onRoute.mock.calls.at(-1)[0].slice(1), "http://x");
const copied = () => navigator.clipboard.writeText.mock.calls.at(-1)[0];
const openStage = async (id) => {
  stage(id).click();
  await flush();
  settle();
};
const toSplit = () => {
  modeButton("split").click();
  settle();
};

/** Edges of the merged view as the server lays them out, one per persona. */
const mergedEdges = (data, hidden = []) =>
  data.layout.merged_edges
    .flatMap((e) =>
      e.personas
        .filter((p) => !hidden.includes(p))
        .map((p) => `${e.from}>${e.to} ${e.kind} ${p} ${e.return}`),
    )
    .sort();
const drawnEdges = () =>
  $$("[data-map-edge]")
    .map(
      (el) =>
        `${el.dataset.from}>${el.dataset.to} ${el.dataset.kind} ${el.dataset.persona} ${el.dataset.return === "true"}`,
    )
    .sort();
const drawnMeetings = () =>
  $$("[data-map-meeting]")
    .map((el) => `${el.dataset.from}>${el.dataset.to} ${el.dataset.kind}`)
    .sort();
const MERGED_MEETINGS = [
  "answer-late>read-answer answer",
  "answer-request>read-answer answer",
  "ask-volunteers>accept-invitation request",
  "invite-co-organiser>accept-invitation invitation",
];

describe("merged view", () => {
  it("draws one station per stage with an avatar per persona, at the server's columns", async () => {
    const data = library();
    await open({ data });
    const positions = mergedPositions(data).stations;
    expect(
      $$("[data-map-stage]")
        .map((el) => el.dataset.mapStage)
        .sort(),
    ).toEqual(Object.keys(positions).sort());
    for (const [id, position] of Object.entries(positions)) {
      expect(at(stage(id)).x, id).toBe(position.x);
      expect(
        $$("[data-map-avatar]", stage(id)).map((el) => el.dataset.mapAvatar),
        id,
      ).toEqual(position.personas);
    }
    expect($$("[data-map-visit]")).toHaveLength(0);
    expect(text(stage("plan-sessions"))).toContain("Plan the sessions");
  });

  it("draws every persona's lines with kind and return, and the joined meetings with their count", async () => {
    const data = library();
    await open({ data });
    expect(drawnEdges()).toEqual(mergedEdges(data));
    expect(drawnEdges()).toContain("read-answer>ask-volunteers loop organiser true");
    expect(drawnMeetings()).toEqual(MERGED_MEETINGS);
    expect(text(root)).toContain("2 requests");
    expect($("[data-map-joint]", stage("plan-sessions"))).not.toBeNull();
    expect($$("[data-map-joint]")).toHaveLength(1);
    expect(text(root)).toContain("no, ask someone else");
  });

  it("names every station with title, personas, validation and findings", async () => {
    const data = library();
    await open({ data });
    const byId = new Map(openFindings.filter((f) => !f.acknowledged).map((f) => [f.id, f]));
    const label = (id) => stage(id).getAttribute("aria-label");
    for (const id of ["ask-volunteers", "install", "plan-sessions"]) {
      expect(label(id), id).toBe(stageName(data, id, stageMarks(data, byId, id)));
    }
    expect(label("ask-volunteers")).toContain("Partly passed, 4 of 6 steps passed, 1 gap, 1 hint");
    expect(label("register")).toContain("Outdated");
    expect(label("register")).not.toContain("Passed,");
  });

  it("shows marks for validation, findings by severity and first value, and says where there is no use case", async () => {
    await open();
    const marks = (id) => $$("[data-map-mark]", stage(id)).map((el) => el.dataset.mapMark);
    expect(marks("ask-volunteers")).toEqual(["validation", "gap", "hint"]);
    expect(text($('[data-map-mark="gap"]', stage("ask-volunteers")))).toContain("1");
    expect(marks("session-covered")).toContain("first-value");
    expect(marks("install")).toEqual([]);
    expect(text(stage("answer-late"))).toContain("No use case");
    expect(text(stage("install"))).not.toContain("No use case");
  });

  it("shows no validation marks when nothing was ever validated", async () => {
    const open_ = { status: "open", counts: { passed: 0, total: 2 } };
    await open({
      data: library({ validation: { "stage:register": open_, "stage:install": open_ } }),
    });
    expect($$('[data-map-mark="validation"]')).toHaveLength(0);
    expect(root.innerHTML).not.toContain("Not validated");
  });
});

describe("split view", () => {
  it("draws one station per visit at its rank and no stage stations", async () => {
    const data = library();
    await open({ data });
    toSplit();
    const expected = splitPositions(data).visits;
    expect(
      $$("[data-map-visit]")
        .map((el) => el.dataset.mapVisit)
        .sort(),
    ).toEqual(Object.keys(expected).sort());
    for (const [ref, position] of Object.entries(expected))
      expect(at(visit(ref)).x, ref).toBe(position.x);
    expect($$("[data-map-stage]")).toHaveLength(0);
    expect(modeButton("split").getAttribute("aria-pressed")).toBe("true");
    expect(modeButton("merged").getAttribute("aria-pressed")).toBe("false");
  });

  it("draws the transitions between visits and the directed meetings", async () => {
    await open();
    toSplit();
    const edges = drawnEdges();
    expect(edges).toContain("journey:organiser/ask>journey:organiser/answer wait organiser false");
    expect(edges).toContain("journey:organiser/answer>journey:organiser/ask loop organiser true");
    expect(edges).toContain(
      "journey:organiser/late-answer>journey:organiser/covered merge organiser false",
    );
    expect(edges).toContain(
      "journey:volunteer/asked>journey:volunteer/register sequence volunteer false",
    );
    expect(edges.filter((e) => e.startsWith("journey:organiser/leave>"))).toEqual([]);
    const meetings = drawnMeetings();
    expect(meetings).toContain("journey:organiser/ask>journey:volunteer/asked request");
    expect(meetings).toContain("journey:organiser/ask>journey:late-volunteer/asked request");
    expect(meetings).toContain("journey:volunteer/yes>journey:organiser/answer answer");
  });

  it("heads every row with the persona and how the journey starts", async () => {
    await open();
    toSplit();
    const head = (persona) => text($(`[data-map-row="${persona}"]`));
    expect(head("organiser")).toContain("The organiser");
    expect(head("organiser")).toContain("Starts alone");
    expect(head("volunteer")).toContain("Starts by invitation");
    expect($$("[data-map-row]").map((el) => el.dataset.mapRow)).toEqual([
      "co-organiser",
      "late-volunteer",
      "organiser",
      "volunteer",
    ]);
  });

  it("marks a visit with its own validation and names it like the data says", async () => {
    const data = library();
    await open({ data });
    toSplit();
    const byId = new Map(openFindings.filter((f) => !f.acknowledged).map((f) => [f.id, f]));
    expect(visitMarks(data, byId, "journey:organiser/ask").validation.status).toBe("fail");
    expect(
      $$("[data-map-mark]", visit("journey:organiser/ask")).map((el) => el.dataset.mapMark),
    ).toEqual(["validation", "gap", "hint"]);
    expect(visit("journey:organiser/ask").getAttribute("aria-label")).toContain("Failed");
  });

  it("draws the large case: 20 stations merged and 25 split, six personas", async () => {
    await open({ data: large(), found: [] });
    expect($$("[data-map-stage]")).toHaveLength(20);
    expect($$("[data-map-persona]")).toHaveLength(6);
    expect($$("[data-map-avatar]", stage("s0"))).toHaveLength(6);
    toSplit();
    expect($$("[data-map-visit]")).toHaveLength(25);
    expect($$("[data-map-row]")).toHaveLength(6);
  });
});

describe("header and strip", () => {
  it("counts journeys and stages", async () => {
    await open();
    const summary = text($("[data-map-summary]"));
    expect(summary).toContain("4 journeys");
    expect(summary).toContain("13 stages");
    expect(shown('[data-action="show-all-personas"]')).toHaveLength(0);
  });

  it("keeps the strip with both counts, also when both are zero", async () => {
    await open({ data: library({ cross_cutting: [] }), found: [] });
    const strip = $("[data-map-strip]");
    expect(text($('[data-map-count="off-journey"]', strip))).toContain("0");
    expect(text($('[data-map-count="cross-cutting"]', strip))).toContain("0");
    expect(text(strip)).toContain("Every use case is on a journey");
  });

  it("counts what is on no journey, both kinds of screens together", async () => {
    const found = [
      finding("o1", "journey.off_journey.use_case", "gap", ["use_case:renew-card"], "m"),
      finding("o2", "journey.off_journey.screen", "hint", ["screen:fines"], "m"),
      finding("o3", "screen.unused", "hint", ["screen:old"], "m"),
    ];
    await open({ found });
    expect(text($('[data-map-count="off-journey"]'))).toContain("3");
    expect(text($('[data-map-count="cross-cutting"]'))).toContain("1");
    expect(text($("[data-map-strip]"))).not.toContain("Every use case is on a journey");
  });
});

describe("persona filter", () => {
  it("hides a persona's lines, leaves a slot in shared stations and dims its own stages", async () => {
    const data = library();
    await open({ data });
    const before = at(stage("delete-account"));
    toggle("late-volunteer").click();
    settle();
    expect(toggle("late-volunteer").getAttribute("aria-pressed")).toBe("false");
    expect(toggle("organiser").getAttribute("aria-pressed")).toBe("true");
    expect(drawnEdges()).toEqual(mergedEdges(data, ["late-volunteer"]));
    expect($('[data-map-avatar="late-volunteer"]', stage("register"))).toBeNull();
    expect($('[data-map-hidden-slot="late-volunteer"]', stage("register"))).not.toBeNull();
    for (const id of ["no-time", "answer-late"]) {
      expect(stage(id).dataset.dimmed, id).toBe("true");
      expect($$("[data-map-mark]", stage(id)), id).toHaveLength(0);
      expect(stage(id).hasAttribute("tabindex"), id).toBe(true);
    }
    expect(stage("register").dataset.dimmed).not.toBe("true");
    expect(at(stage("delete-account"))).toEqual(before);
    expect(drawnMeetings()).not.toContain("answer-late>read-answer answer");
    expect(text($("[data-map-summary]"))).toContain("3 of 4 journeys");
    expect(text($("[data-map-summary]"))).toContain("11 stages");
    expect(text(action("show-all-personas"))).toContain("Show all 4");
  });

  it("counts only visible meetings when they are joined", async () => {
    await open();
    toggle("late-volunteer").click();
    settle();
    expect(drawnMeetings()).toContain("ask-volunteers>accept-invitation request");
    expect(text(root)).not.toContain("2 requests");
  });

  it("applies to the split view too, and Show all brings everyone back", async () => {
    await open();
    toggle("volunteer").click();
    toSplit();
    expect(visit("journey:volunteer/yes")).toBeNull();
    expect(drawnMeetings().filter((m) => m.includes("journey:volunteer/"))).toEqual([]);
    action("show-all-personas").click();
    settle();
    expect(visit("journey:volunteer/yes")).not.toBeNull();
    expect(shown('[data-action="show-all-personas"]')).toHaveLength(0);
  });

  it("shows only one persona on Alt + click and never hides the last one", async () => {
    await open();
    toggle("volunteer").dispatchEvent(new MouseEvent("click", { altKey: true, bubbles: true }));
    settle();
    const pressed = () =>
      $$("[data-map-persona]")
        .filter((el) => el.getAttribute("aria-pressed") === "true")
        .map((el) => el.dataset.mapPersona);
    expect(pressed()).toEqual(["volunteer"]);
    expect(toggle("volunteer").getAttribute("aria-disabled")).toBe("true");
    expect(toggle("volunteer").title).toBe("At least one persona stays visible");
    expect(toggle("organiser").getAttribute("aria-disabled")).not.toBe("true");
    toggle("volunteer").click();
    settle();
    expect(pressed()).toEqual(["volunteer"]);
    expect(text($("[data-map-summary]"))).toContain("1 of 4 journeys");
  });

  it("fades the other personas' lines while a toggle is hovered", async () => {
    await open();
    toggle("volunteer").dispatchEvent(new MouseEvent("mouseenter"));
    const opacity = (persona) => [
      ...new Set($$(`[data-map-edge][data-persona="${persona}"]`).map((el) => el.style.opacity)),
    ];
    expect(opacity("organiser")).toEqual(["0.3"]);
    expect(opacity("volunteer")).not.toContain("0.3");
    toggle("volunteer").dispatchEvent(new MouseEvent("mouseleave"));
    expect(opacity("organiser")).not.toContain("0.3");
  });

  it("stays over hide and show, and does not carry to another project", async () => {
    const map = await open();
    toggle("volunteer").click();
    map.hide();
    await map.show();
    await flush();
    settle();
    expect(toggle("volunteer").getAttribute("aria-pressed")).toBe("false");
    project = "/projects/other";
    map.reset();
    await map.show();
    await flush();
    settle();
    expect(toggle("volunteer").getAttribute("aria-pressed")).toBe("true");
  });
});

describe("persona filter at the 720 px breakpoint", () => {
  const chip = () => shown('[data-action="personas"]')[0];
  const personas = ["co-organiser", "late-volunteer", "organiser", "volunteer"];
  const visibleToggles = () =>
    shown("[data-map-persona]").filter((el) => {
      const list = el.closest("[popover]");
      return !list || list.matches(":popover-open");
    });
  const ids = (buttons) => buttons.map((el) => el.dataset.mapPersona).sort();
  const listed = (id) => visibleToggles().find((el) => el.dataset.mapPersona === id);

  afterEach(() => vi.unstubAllGlobals());

  async function showAt(width) {
    const observers = new Set();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback) {
          this.callback = callback;
        }
        observe(target) {
          if (target === root) observers.add(this);
        }
        disconnect() {
          observers.delete(this);
        }
      },
    );
    const map = prepare();
    Object.defineProperty(root, "clientWidth", { get: () => width });
    await map.show();
    const resize = (next) => {
      width = next;
      for (const observer of [...observers]) {
        observer.callback([{ target: root, contentRect: { width } }], observer);
      }
      settle();
      for (const list of $$("[popover]", root)) {
        if (!list.showPopover) makeNativePopover(list);
      }
    };
    resize(width);
    return resize;
  }

  function expectChip(label) {
    expect(shown('[data-action="personas"]'), label).toHaveLength(1);
    expect(controlText(chip())).toBe(label);
  }

  function openList() {
    expect(chip(), "Personas chip at 719 px").toBeDefined();
    if (chip().getAttribute("aria-expanded") !== "true") chip().click();
    settle();
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(ids(visibleToggles())).toEqual(personas);
  }

  it.each(["merged", "split"])(
    "replaces the header toggles at 719 px in %s and restores them at 720 px",
    async (mode) => {
      const resize = await showAt(719);
      if (mode === "split") toSplit();
      expectChip("Personas, 4");
      expect(chip().getAttribute("aria-expanded")).toBe("false");
      expect(visibleToggles()).toHaveLength(0);
      resize(720);
      expect(shown('[data-action="personas"]')).toHaveLength(0);
      expect(ids(visibleToggles().filter((el) => el.closest("header")))).toEqual(personas);
    },
  );

  it("opens the list with Enter and returns focus to the chip on Escape from a toggle", async () => {
    await showAt(719);
    expectChip("Personas, 4");
    chip().focus();
    key(document.activeElement, "Enter");
    settle();
    expect(chip().getAttribute("aria-expanded")).toBe("true");
    expect(ids(visibleToggles())).toEqual(personas);
    for (const toggle of visibleToggles()) expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const button = visibleToggles()[0];
    button.focus();
    expect(document.activeElement).toBe(button);
    const escape = key(button, "Escape");
    const list = button.closest('[popover]:not([popover="manual"])');
    if (!escape.defaultPrevented && list?.matches(":popover-open")) list.hidePopover();
    settle();
    expect(visibleToggles()).toHaveLength(0);
    expect(chip().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(chip());
  });

  it("keeps the filtered lines and pressed states from header to list and back", async () => {
    const resize = await showAt(720);
    toggle("volunteer").click();
    settle();
    resize(719);
    expectChip("Personas, 3 of 4");
    openList();
    expect(listed("volunteer").getAttribute("aria-pressed")).toBe("false");
    const button = listed("late-volunteer");
    button.focus();
    key(button, "Enter");
    settle();
    expectChip("Personas, 2 of 4");
    const remaining = mergedEdges(journeys, ["volunteer", "late-volunteer"]);
    expect(drawnEdges()).toEqual(remaining);
    resize(720);
    expect(
      ids(visibleToggles().filter((el) => el.getAttribute("aria-pressed") === "true")),
    ).toEqual(["co-organiser", "organiser"]);
    expect(drawnEdges()).toEqual(remaining);
  });

  it("honours Alt + click in the list and keeps the last visible persona on", async () => {
    await showAt(719);
    openList();
    listed("volunteer").dispatchEvent(new MouseEvent("click", { altKey: true, bubbles: true }));
    settle();
    expectChip("Personas, 1 of 4");
    openList();
    expect(listed("volunteer").getAttribute("aria-disabled")).toBe("true");
    expect(listed("volunteer").title).toBe("At least one persona stays visible");
    expect(listed("organiser").getAttribute("aria-disabled")).not.toBe("true");
    listed("volunteer").click();
    settle();
    expectChip("Personas, 1 of 4");
    expect(drawnEdges()).toEqual(
      mergedEdges(
        journeys,
        personas.filter((id) => id !== "volunteer"),
      ),
    );
  });
});

describe("change between merged and split", () => {
  const data = library();
  const merged = mergedPositions(data).stations;
  const split = splitPositions(data).visits;
  const stageOfRef = Object.fromEntries(
    data.journeys.flatMap((j) => j.visits.map((v) => [`journey:${j.id}/${v.id}`, v.stage])),
  );
  const xMerged = (ref) => merged[stageOfRef[ref]].x;
  const between = (x, a, b) => x > Math.min(a, b) && x < Math.max(a, b);

  const start = async () => {
    const map = await open({ data });
    const stations = Object.fromEntries(
      $$("[data-map-stage]").map((el) => [el.dataset.mapStage, at(el)]),
    );
    modeButton("split").focus();
    modeButton("split").click();
    return { map, stations };
  };

  it("starts with the copies of a station on top of each other, moves every visit and ends in the split view", async () => {
    const { stations } = await start();
    frame(0);
    expect(Object.keys(places())).toHaveLength(Object.keys(split).length);
    for (const [ref, place] of Object.entries(places()))
      expect(place, ref).toEqual(stations[stageOfRef[ref]]);
    expect(modeButton("split").getAttribute("aria-pressed")).toBe("true");
    frame(200);
    const middle = places();
    for (const [ref, place] of Object.entries(middle)) {
      if (xMerged(ref) !== split[ref].x)
        expect(between(place.x, xMerged(ref), split[ref].x), ref).toBe(true);
    }
    expect(frames.length).toBeGreaterThan(0);
    frame(200);
    for (const [ref, place] of Object.entries(places())) expect(place.x, ref).toBe(split[ref].x);
    settle();
    expect(document.activeElement).toBe(modeButton("split"));
  });

  it("redraws the lines in every frame", async () => {
    await start();
    const lines = () =>
      $$("[data-map-edge]")
        .map((el) => el.outerHTML)
        .join("");
    frame(100);
    const first = lines();
    expect(first).not.toBe("");
    frame(100);
    expect(lines()).not.toBe(first);
  });

  it("fades labels, meetings and marks out in the first 120 ms and in again in the last", async () => {
    await start();
    let passed = 0;
    for (const ms of [0, 60, 120, 200, 280, 340]) {
      frame(ms - passed);
      passed = ms;
      const faded = $$("[data-map-fade]");
      expect(faded.length, `${ms} ms`).toBeGreaterThan(0);
      for (const el of faded)
        expect(Number(el.style.opacity || 1), `${ms} ms`).toBeCloseTo(fadeAt(ms), 5);
    }
    frame(60);
    settle();
    for (const el of $$("[data-map-fade]")) expect(Number(el.style.opacity || 1)).toBe(1);
  });

  it("goes back from where it is on a second click, again in 400 ms", async () => {
    const { stations } = await start();
    frame(0);
    frame(200);
    const middle = places();
    modeButton("merged").click();
    frame(0);
    expect(places()).toEqual(middle);
    frame(200);
    for (const [ref, place] of Object.entries(places())) {
      const target = stations[stageOfRef[ref]].x;
      if (middle[ref].x !== target) expect(between(place.x, middle[ref].x, target), ref).toBe(true);
    }
    frame(200);
    settle();
    expect($$("[data-map-visit]")).toHaveLength(0);
    for (const [id, place] of Object.entries(stations)) expect(at(stage(id)), id).toEqual(place);
  });

  const inputs = {
    "an arrow key": () => key($('[data-map-visit][tabindex="0"]'), "ArrowRight"),
    "a zoom": () => zoomIn(),
    "a drag": () => drag(40, 0),
    "a click on a station": () => visit("journey:organiser/plan").click(),
  };
  for (const [name, input] of Object.entries(inputs)) {
    it(`ends at once on ${name}`, async () => {
      await start();
      frame(0);
      frame(200);
      input();
      for (const [ref, place] of Object.entries(places())) expect(place.x, ref).toBe(split[ref].x);
      for (const el of $$("[data-map-fade]")) expect(Number(el.style.opacity || 1)).toBe(1);
    });
  }

  it("applies new data after the change", async () => {
    const { map } = await start();
    frame(0);
    frame(200);
    const renamed = library();
    renamed.stages.find((s) => s.id === "register").title = "Sign up";
    journeys = renamed;
    api.fetchJourneys.mockImplementationOnce(ok(renamed, "j2"));
    map.refresh();
    await flush();
    expect(text(visit("journey:organiser/register"))).not.toContain("Sign up");
    frame(200);
    settle();
    expect(text(visit("journey:organiser/register"))).toContain("Sign up");
  });

  it("switches at once with reduced motion", async () => {
    reduced = true;
    await open({ data });
    modeButton("split").click();
    for (const [ref, position] of Object.entries(split))
      expect(at(visit(ref)).x, ref).toBe(position.x);
    for (const el of $$("[data-map-fade]")) expect(Number(el.style.opacity || 1)).toBe(1);
    expect(frames).toHaveLength(0);
  });

  it("leaves no frames running after hide", async () => {
    const { map } = await start();
    frame(100);
    map.hide();
    frame(100);
    frame(100);
    expect(frames).toHaveLength(0);
  });

  it("keeps the selection and moves the tab stop to it", async () => {
    await open({ data });
    await openStage("plan-sessions");
    toSplit();
    expect(panel()).not.toBeNull();
    expect($$('[data-map-visit][tabindex="0"]').map((el) => el.dataset.mapVisit)).toEqual([
      "journey:organiser/plan",
    ]);
    modeButton("merged").click();
    settle();
    expect(panel().dataset.stage).toBe("plan-sessions");
    expect($$('[data-map-stage][tabindex="0"]').map((el) => el.dataset.mapStage)).toEqual([
      "plan-sessions",
    ]);
  });

  it("keeps the zoom", async () => {
    await open({ data });
    zoomIn();
    const zoom = viewport().dataset.zoom;
    toSplit();
    expect(viewport().dataset.zoom).toBe(zoom);
  });
});

describe("stage panel", () => {
  it("opens with the head facts, the connections and the findings word for word", async () => {
    await open();
    await openStage("ask-volunteers");
    const heading = $("[data-panel-heading]", panel());
    expect(document.activeElement).toBe(heading);
    expect(text(heading)).toContain("Ask volunteers to host");
    expect(text(panel())).toContain("The organiser");
    expect(text(panel())).toContain("Partly passed");
    expect(text(panel())).toContain("4 of 6 steps passed");
    const connections = section("connections", panel());
    expect(text(connections)).toContain("Reading session");
    expect(text(connections)).toContain("Plan the sessions");
    expect(text(connections)).toContain("Host list");
    expect(text(connections)).toContain("shared with 3 use cases");
    expect(text(connections)).toContain("2 more");
    expect(action("show-in-graph", panel())).not.toBeNull();
    const list = section("findings", panel());
    expect(text(list)).toContain(HOSTILE);
    expect(text(list)).toContain('Stage "stage:ask-volunteers" waits with no timeout.');
    expect(text(list)).not.toContain("Already accepted.");
    expect($("b", list)).toBeNull();
    expect(section("agent", panel())).toBeNull();
  });

  it("asks the shell to open the acknowledge dialog for a finding", async () => {
    await open();
    await openStage("ask-volunteers");
    action("acknowledge", $('[data-finding="f-gap"]', panel())).click();
    expect(calls.onAcknowledge.mock.calls).toEqual([["f-gap"]]);
  });

  it("says that a stage has no use case and offers a prompt", async () => {
    await open();
    await openStage("answer-late");
    expect(text(panel())).toContain("No use case yet");
    expect(section("use-case", panel())).toBeNull();
    expect(section("connections", panel())).toBeNull();
    action("copy-prompt", panel()).click();
    expect(copied()).toContain("answer-late");
  });

  it("opens at once, and offers Retry when the connections fail", async () => {
    await open();
    let answer;
    api.fetchAnalysis.mockImplementation((_project, part) =>
      part === "graph" ? new Promise((resolve) => (answer = resolve)) : ok(findings, "f")(),
    );
    const map = create();
    await map.show();
    await flush();
    settle();
    stage("ask-volunteers").click();
    expect(text(panel())).toContain("Ask volunteers to host");
    expect(text(panel())).toContain("4 of 6 steps passed");
    await flush();
    answer({ ok: false, status: 500, message: "boom" });
    await flush();
    const retry = action("retry", section("connections", panel()));
    api.fetchAnalysis.mockImplementation((_project, part) =>
      ok(part === "graph" ? graph : findings, "g")(),
    );
    retry.click();
    await flush();
    expect(text(section("connections", panel()))).toContain("Reading session");
  });

  it("walks with previous and next along the first visible persona", async () => {
    await open();
    await openStage("install");
    const previous = () => action("previous", panel());
    expect(
      previous() === null ||
        previous().disabled ||
        previous().getAttribute("aria-disabled") === "true",
    ).toBe(true);
    action("next", panel()).click();
    await flush();
    expect(panel().dataset.stage).toBe("register");
    action("previous", panel()).click();
    await flush();
    expect(panel().dataset.stage).toBe("install");
  });

  it("follows another persona when the first one is hidden", async () => {
    await open();
    toggle("organiser").click();
    await openStage("plan-sessions");
    action("previous", panel()).click();
    await flush();
    expect(panel().dataset.stage).toBe("register");
  });

  it("offers the branches of a fork as a menu", async () => {
    await open();
    await openStage("ask-volunteers");
    action("next", panel()).click();
    const choices = $$('[role="menu"] [data-map-next]');
    expect(choices.map((el) => el.dataset.mapNext)).toEqual([
      "journey:organiser/answer",
      "journey:organiser/late-answer",
    ]);
    expect(panel().dataset.stage).toBe("ask-volunteers");
    expect(text(choices[0])).toContain("first answer");
    choices[0].click();
    await flush();
    expect(panel().dataset.stage).toBe("read-answer");
  });

  it("closes with Escape and the close button and gives focus back to the station", async () => {
    await open();
    stage("register").focus();
    key(stage("register"), "Enter");
    await flush();
    expect(panel()).not.toBeNull();
    key(document.activeElement, "Escape");
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(stage("register"));
    await openStage("register");
    action("close-panel", panel()).click();
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(stage("register"));
  });

  it("selects by reference", async () => {
    const map = await open();
    map.select("stage:register");
    await flush();
    expect(panel().dataset.stage).toBe("register");
    map.select(null);
    expect(panel()).toBeNull();
  });
});

describe("off-journey panel", () => {
  const offFindings = [
    ...Array.from({ length: 6 }, (_, i) =>
      finding(`u${i}`, "journey.off_journey.use_case", "gap", [`use_case:extra-${i}`], `m${i}`),
    ),
    finding("s1", "journey.off_journey.screen", "hint", ["screen:fines"], "m"),
    finding("s2", "screen.unused", "hint", ["screen:old-shelf"], "m"),
  ];
  const openOff = async (found = offFindings) => {
    const map = await open({ found });
    action("show-off-journey").click();
    await flush();
    return map;
  };

  it("lists use cases to acknowledge, the two kinds of screens apart, and the cross-cutting ones", async () => {
    await openOff();
    const useCases = section("off-use-cases", offPanel());
    expect($$("[data-finding]", useCases)).toHaveLength(offJourneyOf(offFindings).useCases.length);
    action("acknowledge", $('[data-finding="u2"]', useCases)).click();
    expect(calls.onAcknowledge.mock.calls).toEqual([["u2"]]);
    const only = section("off-screens", offPanel());
    expect(text(only)).toContain("Only used off any journey");
    expect(text(only)).toContain("fines");
    expect(text(only)).not.toContain("old-shelf");
    const unused = section("unused-screens", offPanel());
    expect(text(unused)).toContain("No use case touches it");
    expect(text(unused)).toContain("old-shelf");
    expect(text(section("cross-cutting", offPanel()))).toContain("sign-in");
    expect($("[data-finding]", section("cross-cutting", offPanel()))).toBeNull();
  });

  it("names the first five ids in the prompt", async () => {
    await openOff();
    action("copy-prompt", offPanel()).click();
    for (let i = 0; i < 5; i++) expect(copied()).toContain(`extra-${i}`);
    expect(copied()).not.toContain("extra-5");
  });

  it("shows 20 entries of a long list and points to Findings", async () => {
    await openOff(
      Array.from({ length: 23 }, (_, i) =>
        finding(`u${i}`, "journey.off_journey.use_case", "gap", [`use_case:extra-${i}`], "m"),
      ),
    );
    expect($$("[data-finding]", offPanel())).toHaveLength(20);
    expect(text(offPanel())).toContain("Show all in Findings");
  });

  it("says so when nothing is left", async () => {
    const map = await openOff([]);
    if (!offPanel()) map.select(null);
    expect(text(offPanel())).toContain("Every use case is on a journey or cross-cutting");
    expect($("[data-finding]", offPanel())).toBeNull();
  });

  it("is never open together with the stage panel", async () => {
    await openOff();
    await openStage("register");
    expect(offPanel()).toBeNull();
    action("show-off-journey").click();
    expect(offPanel()).not.toBeNull();
    expect(panel()).toBeNull();
  });
});

describe("the persona of previous and next", () => {
  const line_ = (persona) => $(`[data-map-edge][data-persona="${persona}"]`);
  const pick = (persona) =>
    line_(persona).dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const previous = async () => {
    action("previous", panel()).click();
    await flush();
    return panel().dataset.stage;
  };

  it("is the one whose line was clicked, without opening the panel", async () => {
    await open();
    pick("co-organiser");
    await flush();
    expect(panel()).toBeNull();
    await openStage("plan-sessions");
    expect(await previous()).toBe("register");
  });

  it("is kept on another station it visits", async () => {
    await open();
    pick("co-organiser");
    await openStage("plan-sessions");
    await openStage("session-covered");
    expect(await previous()).toBe("plan-sessions");
  });

  it("gives way to the first visible one where it does not go", async () => {
    await open();
    pick("co-organiser");
    await openStage("ask-volunteers");
    expect(await previous()).toBe("plan-sessions");
  });

  it("is the persona of the visit in the split view", async () => {
    await open();
    pick("organiser");
    toSplit();
    visit("journey:co-organiser/plan").click();
    await flush();
    expect(await previous()).toBe("register");
  });
});

describe("the agent's note", () => {
  const note = {
    text: "Two requests <i>go out</i> at once.",
    by: "planner",
    at: "2027-01-01T10:00:00Z",
  };

  it("opens the thread for the stage's use case and drops the link on a stage without a comment", async () => {
    calls.agentNote = vi.fn(async (id) => (id === "view-session" ? note : null));
    const map = prepare();
    await map.show();
    // The stage and case have different ids. Follow each note request to its answer.
    stage("session-covered").click();
    await calls.agentNote.mock.results.at(-1).value;
    const link = action("open-thread", section("agent", panel()));
    expect(link, "Open the thread in the agent section").not.toBeNull();
    expect(controlText(link)).toBe("Open the thread");
    link.click();
    expect(calls.onGo.mock.calls).toEqual([[{ view: "usecases", useCase: "view-session" }]]);

    stage("register").click();
    await calls.agentNote.mock.results.at(-1).value;
    expect(panel().dataset.stage).toBe("register");
    expect(action("open-thread", panel())).toBeNull();
  });

  it("is shown as the agent's, as text", async () => {
    calls.agentNote = vi.fn(async () => note);
    await open();
    await openStage("ask-volunteers");
    expect(calls.agentNote).toHaveBeenLastCalledWith("ask-volunteers");
    const agent = section("agent", panel());
    expect(text(agent)).toContain("What the agent makes of it");
    expect(text(agent)).toContain(note.text);
    expect(text(agent)).toContain("planner");
    expect(agent.innerHTML).not.toContain("<i>go out");
  });

  const nothing = {
    "there is none": async () => null,
    "it fails": async () => Promise.reject(new Error("boom")),
  };
  for (const [name, result] of Object.entries(nothing)) {
    it(`is left out when ${name}`, async () => {
      calls.agentNote = vi.fn(result);
      await open();
      await openStage("ask-volunteers");
      expect(section("agent", panel())).toBeNull();
      expect(section("findings", panel())).not.toBeNull();
    });
  }

  it("is dropped when it arrives for a stage that is not open any more", async () => {
    let answer;
    calls.agentNote = vi.fn((id) =>
      id === "ask-volunteers"
        ? new Promise((resolve) => (answer = resolve))
        : Promise.resolve(null),
    );
    await open();
    await openStage("ask-volunteers");
    await openStage("register");
    answer(note);
    await flush();
    expect(section("agent", panel())).toBeNull();
  });
});

describe("a project without use cases", () => {
  it("says so like the shell, and not that journeys are missing", async () => {
    await open({ data: journeysResponse({ stages: [], journeys: [] }), found: [] });
    const empty = $('[data-analysis-empty="no-use-cases"]');
    expect(text(empty)).toContain("Nothing to analyse yet");
    expect(text(empty)).toContain("It needs at least one use case.");
    expect(text(empty)).toContain("Write use cases for");
    expect(text(empty)).toContain("library");
    expect($('[data-analysis-empty="no-journeys"]')).toBeNull();
    expect($("[data-map-strip]:not([hidden])")).toBeNull();
  });
});

describe("show in the graph", () => {
  it("targets the graph focused on the use case", async () => {
    await open();
    await openStage("ask-volunteers");
    action("show-in-graph", panel()).click();
    expect(calls.onGo.mock.calls).toEqual([
      [{ view: "analysis", section: "graph", focus: "use_case:ask-volunteers" }],
    ]);
  });
});

describe("keyboard", () => {
  const tabStops = (attr) => $$(`[${attr}][tabindex="0"]`);
  const column = (data, el) => mergedPositions(data).stations[el.dataset.mapStage].column;

  it("is one tab stop and moves by columns, Home and End", async () => {
    const data = library();
    await open({ data });
    expect(tabStops("data-map-stage")).toHaveLength(1);
    expect($$('[data-map-stage][tabindex="-1"]')).toHaveLength(12);
    key(tabStops("data-map-stage")[0], "End");
    expect(column(data, document.activeElement)).toBe(8);
    key(document.activeElement, "Home");
    expect(column(data, document.activeElement)).toBe(0);
    key(document.activeElement, "ArrowRight");
    expect(column(data, document.activeElement)).toBe(1);
    expect(tabStops("data-map-stage")).toEqual([document.activeElement]);
    key(document.activeElement, "ArrowLeft");
    expect(column(data, document.activeElement)).toBe(0);
  });

  it("moves between rows with up and down and opens with Enter", async () => {
    await open();
    stage("register").focus();
    stage("install").focus();
    key(stage("install"), "ArrowDown");
    expect(document.activeElement).toBe(stage("accept-invitation"));
    key(document.activeElement, "ArrowUp");
    expect(document.activeElement).toBe(stage("install"));
    key(document.activeElement, "Enter");
    await flush();
    expect(panel().dataset.stage).toBe("install");
  });

  it("is one tab stop in the split view and goes to the next row's nearest visit", async () => {
    await open();
    toSplit();
    expect(tabStops("data-map-visit")).toHaveLength(1);
    visit("journey:co-organiser/invited").focus();
    key(visit("journey:co-organiser/invited"), "ArrowDown");
    expect(document.activeElement).toBe(visit("journey:late-volunteer/asked"));
    key(document.activeElement, "ArrowRight");
    expect(document.activeElement).toBe(visit("journey:late-volunteer/register"));
  });
});

describe("hidden lists", () => {
  it("lists every persona's visits in order, the same in both views", async () => {
    const data = library();
    await open({ data });
    const titleOf = Object.fromEntries(data.stages.map((s) => [s.id, s.title]));
    const check = () => {
      for (const journey of data.journeys) {
        const list = $(`[data-map-list="${journey.id}"]`);
        expect(list.tagName).toBe("OL");
        const items = $$(":scope > li", list);
        expect(items).toHaveLength(journey.visits.length);
        journey.visits.forEach((v, i) => expect(text(items[i])).toContain(titleOf[v.stage]));
      }
    };
    check();
    const ask = text($$('[data-map-list="organiser"] > li')[5]);
    expect(ask).toContain("4 of 6 steps passed");
    expect(ask).toContain("1 gap");
    toSplit();
    check();
  });
});

describe("empty states", () => {
  const none = () =>
    journeysResponse({ stages: [], journeys: [], titles: { "use_case:register": "Register" } });

  it("without journeys offers a prompt that names the project, and nothing of the map", async () => {
    await open({ data: none() });
    const empty = $('[data-analysis-empty="no-journeys"]');
    expect(text(empty)).not.toContain("New journey");
    action("copy-prompt", empty).click();
    expect(copied()).toContain("library");
    expect($("[data-map-strip]:not([hidden])")).toBeNull();
    expect(shown('[data-action="fit"]')).toHaveLength(0);
    expect(shown('[data-action="show-findings"]')).toHaveLength(1);
  });

  it("leaves the findings button out when there is none", async () => {
    await open({ data: none(), found: [] });
    expect(shown('[data-action="show-findings"]')).toHaveLength(0);
  });

  it("shows the map by itself once the first journey is written", async () => {
    const map = await open({ data: none() });
    journeys = library();
    api.fetchJourneys.mockImplementationOnce(ok(journeys, "j2"));
    await map.refresh();
    await flush();
    settle();
    expect($('[data-analysis-empty="no-journeys"]')).toBeNull();
    expect($$("[data-map-stage]")).toHaveLength(13);
  });

  it("shows an error with Retry when the first load fails", async () => {
    journeys = library();
    findings = { findings: [], titles };
    api.fetchJourneys.mockImplementationOnce(async () => ({
      ok: false,
      status: 500,
      message: "boom",
    }));
    const map = create();
    await map.show();
    await flush();
    action("retry", $('[data-analysis-empty="error"]')).click();
    await flush();
    settle();
    expect($$("[data-map-stage]")).toHaveLength(13);
  });
});

describe("refetch", () => {
  const prepared = async () => {
    const map = await open();
    await openStage("register");
    zoomIn();
    drag(30, 20);
    settle();
    return map;
  };

  it("asks with the etag, and 304 changes nothing", async () => {
    const map = await prepared();
    const before = root.innerHTML;
    api.fetchJourneys.mockClear();
    api.fetchJourneys.mockImplementationOnce(async () => ({ ok: true, notModified: true }));
    api.fetchAnalysis.mockImplementation(async () => ({ ok: true, notModified: true }));
    await map.refresh();
    await flush();
    settle();
    expect(api.fetchJourneys).toHaveBeenCalledWith(PROJECT, "j1");
    expect(root.innerHTML).toBe(before);
  });

  it("draws new data and keeps selection, pan and zoom", async () => {
    const map = await prepared();
    const before = view();
    expect(before[0]).not.toBe("1");
    const renamed = library();
    renamed.stages.find((s) => s.id === "register").title = "Sign up";
    api.fetchJourneys.mockImplementationOnce(ok(renamed, "j2"));
    await map.refresh();
    await flush();
    settle();
    expect(text(stage("register"))).toContain("Sign up");
    expect(panel().dataset.stage).toBe("register");
    expect(view()).toEqual(before);
  });

  it("keeps the last map after an error", async () => {
    const map = await prepared();
    api.fetchJourneys.mockImplementationOnce(async () => ({
      ok: false,
      status: 500,
      message: "boom",
    }));
    await map.refresh();
    await flush();
    settle();
    expect($$("[data-map-stage]")).toHaveLength(13);
    expect(panel().dataset.stage).toBe("register");
  });
});

describe("strings from the server", () => {
  it("are text, never HTML", async () => {
    const evil = '<img src=x onerror="boom()">';
    const data = journeysResponse({
      titles: { "use_case:spare": "Spare" },
      stages: [
        { id: "a", title: evil },
        { id: "b", title: "B" },
      ],
      journeys: [
        {
          id: "p",
          visits: [
            { id: "a", stage: "a", start: "self", next: [{ to: "b", kind: "wait", label: evil }] },
            { id: "b", stage: "b", end: true },
          ],
        },
        line("q", ["a"], "handoff"),
      ],
    });
    data.titles["persona:p"] = evil;
    await open({ data, found: [] });
    await openStage("a");
    expect($("img", root)).toBeNull();
    expect(text(stage("a"))).toContain(evil);
    toSplit();
    expect($("img", root)).toBeNull();
    expect(text($('[data-map-row="p"]'))).toContain(evil);
  });
});

describe("mode and route", () => {
  it("keeps the mode per project in prefs", async () => {
    (await open()).setMode("split");
    const again = await open();
    expect(again.mode()).toBe("split");
    expect(modeButton("split").getAttribute("aria-pressed")).toBe("true");
    project = "/projects/other";
    expect((await open()).mode()).toBe("merged");
  });

  it("writes mode and selection into the route, and the route brings them back", async () => {
    await open();
    await openStage("register");
    expect(calls.onRoute.mock.calls.at(-1)[0]).toMatch(/^#\/analysis\?/);
    expect(lastRoute().searchParams.get("stage")).toBe("register");
    expect(lastRoute().searchParams.get("view")).toBeNull();
    modeButton("split").click();
    settle();
    visit("journey:volunteer/yes").click();
    await flush();
    const query = lastRoute().searchParams;
    expect(query.get("view")).toBe("split");
    expect(query.get("visit")).toBe("volunteer/yes");
    expect(query.get("stage")).toBeNull();

    prefs = storage();
    const other = await open();
    other.setMode(query.get("view"));
    other.select(`journey:${query.get("visit")}`);
    await flush();
    settle();
    expect(other.mode()).toBe("split");
    expect(panel().dataset.stage).toBe("answer-request");
    expect($$('[data-map-visit][tabindex="0"]').map((el) => el.dataset.mapVisit)).toEqual([
      "journey:volunteer/yes",
    ]);
  });

  it("goes back to the bare route when the panel closes in the merged view", async () => {
    await open();
    await openStage("register");
    action("close-panel", panel()).click();
    expect(calls.onRoute.mock.calls.at(-1)[0]).toBe("#/analysis");
  });
});

// CHR-1246 — live changes while the map is in use.
describe("an open stage during a live update", () => {
  const body = () => $(".jm-panel-body", panel());
  const ask = "ask-volunteers";
  const unchanged = { ok: true, notModified: true };

  async function selectFork() {
    const map = prepare({ data: circles(), found: [] });
    await map.show();
    stage(ask).click();
    await vi.advanceTimersByTimeAsync(0);
    api.fetchAnalysis.mockResolvedValue(unchanged);
    return map;
  }

  function rename(id, title) {
    const updated = circles({ revision: "r2" });
    updated.stages.find((s) => s.id === id).title = title;
    updated.titles[`stage:${id}`] = title;
    api.fetchJourneys.mockImplementationOnce(ok(updated, "j2"));
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the Next stages menu, its focused choice and scroll when another stage changes", async () => {
    const map = await selectFork();
    action("next", panel()).click();
    const choice = '[data-map-next="journey:organiser/late-answer"]';
    $(choice, panel()).focus();
    body().scrollTop = 73;
    rename("register", "Join the library");
    await map.refresh();
    expect(text(stage("register"))).toContain("Join the library");
    expect.soft(body().scrollTop).toBe(73);
    expect.soft(shown('#analysis-map-panel [role="menu"]')).toHaveLength(1);
    expect(document.activeElement.matches(choice)).toBe(true);
  });

  it("updates the selected stage's heading and restores the same control and scroll", async () => {
    const map = await selectFork();
    action("previous", panel()).focus();
    body().scrollTop = 61;
    rename(ask, "Find a host");
    await map.refresh();
    expect(text($("[data-panel-heading]", panel()))).toBe("Find a host");
    expect.soft(body().scrollTop).toBe(61);
    expect(document.activeElement === action("previous", panel())).toBe(true);
  });

  it("keeps the agent section visible while a new answer is pending", async () => {
    const note = { text: "Two hosts are available.", by: "Library", at: "2027-01-01T10:00:00Z" };
    calls.agentNote.mockResolvedValue(note);
    const map = await selectFork();
    expect(text(section("agent", panel()))).toContain(note.text);
    const pending = Promise.withResolvers();
    calls.agentNote.mockReturnValue(pending.promise);
    rename("register", "Join the library");
    await map.refresh();
    expect.soft(text(section("agent", panel()))).toContain(note.text);
    pending.resolve(note);
    await vi.advanceTimersByTimeAsync(0);
    expect($$('[data-section="agent"]', panel())).toHaveLength(1);
  });
});

describe("updates during a mode change", () => {
  const path = (ids) =>
    journeysResponse({
      stages: ids.map((id) => ({ id, use_case: id })),
      journeys: [line("reader", ids)],
    });

  it.each(["split", "merged"])(
    "waits for the last frame before drawing a new visit and edge in %s",
    async (to) => {
      const map = prepare({ data: path(["join", "read"]), found: [] });
      await map.show();
      if (to === "merged") toSplit();
      modeButton(to).click();
      frame(100);
      const updated = path(["join", "read", "return-book"]);
      api.fetchJourneys.mockImplementationOnce(ok(updated, "j2"));
      await map.refresh();
      // Cross the midpoint, where the labels and lines change to the destination view.
      expect(() => frame(100)).not.toThrow();
      frame(199);
      expect(visit("journey:reader/return-book")).toBeNull();
      expect(stage("return-book")).toBeNull();
      expect($('[data-map-edge][data-to$="return-book"]')).toBeNull();
      frame(1);
      const target = to === "merged" ? "return-book" : "journey:reader/return-book";
      expect(to === "merged" ? stage(target) : visit(target)).not.toBeNull();
      expect($(`[data-map-edge][data-to="${target}"]`)).not.toBeNull();
    },
  );

  it("keeps updated titles out of the fading-in stations until the final frame", async () => {
    const map = prepare({ data: circles(), found: [] });
    await map.show();
    modeButton("split").click();
    frame(100);
    const updated = circles();
    updated.stages.find((s) => s.id === "register").title = "Join the library";
    updated.titles["stage:register"] = "Join the library";
    api.fetchJourneys.mockImplementationOnce(ok(updated, "j2"));
    await map.refresh();
    frame(250);
    const label = () => text(visit("journey:organiser/register"));
    expect.soft(label()).toContain("Register");
    frame(50);
    expect(label()).toContain("Join the library");
  });

  it("returns from hiding mid-change with the same pan as a completed switch", async () => {
    async function start() {
      const map = prepare({ data: circles(), found: [] });
      Object.defineProperties(viewport(), {
        clientWidth: { value: 800 },
        clientHeight: { value: 500 },
      });
      await map.show();
      stage("session-covered").click();
      drag(-600, -80);
      modeButton("split").click();
      return map;
    }

    const reference = await start();
    frame(100);
    const partial = view();
    frame(300);
    const final = view();
    expect(partial).not.toEqual(final);
    reference.hide();

    prefs = storage();
    const map = await start();
    frame(100);
    map.hide();
    settle();
    await map.show();
    expect(visit("journey:organiser/covered")).not.toBeNull();
    expect(view()).toEqual(final);
  });
});

describe("current connections on opening a stage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["ask-volunteers", "register"])(
    "revalidates the graph with its tag on opening %s",
    async (id) => {
      const map = prepare({ data: circles(), found: [] });
      await map.show();
      stage("ask-volunteers").click();
      await vi.advanceTimersByTimeAsync(0);
      expect(text(section("connections", panel()))).toContain("Host list");
      action("close-panel", panel()).click();
      api.fetchAnalysis.mockClear();
      const current = {
        nodes: [
          { ref: `use_case:${id}`, title: journeys.titles[`use_case:${id}`] },
          { ref: "screen:calendar", title: "Circle calendar" },
        ],
        edges: [{ from: `use_case:${id}`, to: "screen:calendar", kind: "uses", count: 1 }],
      };
      api.fetchAnalysis.mockImplementation((_project, part) =>
        part === "graph" ? ok(current, "graph-2")() : ok(findings, "findings-1")(),
      );
      stage(id).click();
      await vi.advanceTimersByTimeAsync(0);
      expect.soft(api.fetchAnalysis).toHaveBeenCalledWith(PROJECT, "graph", "graph-1");
      expect(text(section("connections", panel()))).toContain("Circle calendar");
      expect(text(section("connections", panel()))).not.toContain("Host list");
    },
  );
});

describe("findings unavailable on the journey map", () => {
  const error = "Findings could not be loaded";
  const zero = "Every use case is on a journey";
  const strip = () => $("[data-map-strip]");

  const failure = { ok: false, status: 503, message: "Unavailable" };
  const prepareMap = () =>
    prepare({
      data: circles({ cross_cutting: ["sign-in"], titles: { "use_case:sign-in": "Sign in" } }),
      found: [accepted],
    });

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function unavailable() {
    const map = prepareMap();
    api.fetchAnalysis.mockResolvedValueOnce(failure);
    await map.show();
    expect(stage("register")).not.toBeNull();
  }

  it("withdraws a previously correct zero when findings fail on refresh", async () => {
    const map = prepareMap();
    await map.show();
    expect(text($('[data-map-count="off-journey"]'))).toContain("0");
    expect(text(strip())).toContain(zero);
    api.fetchJourneys.mockResolvedValueOnce({ ok: true, notModified: true });
    api.fetchAnalysis.mockResolvedValueOnce(failure);
    await map.refresh();
    expect(stage("register")).not.toBeNull();
    expect.soft(text(strip())).toContain(error);
    expect(text(strip())).not.toContain(zero);
  });

  it("warns in the strip without reporting zero, then shows zero after Try again succeeds", async () => {
    await unavailable();
    expect.soft(text(strip())).toContain(error);
    expect.soft(text(strip())).not.toContain(zero);
    expect.soft(text($('[data-map-count="off-journey"]'))).not.toContain("0");
    const retry = action("retry-findings");
    expect(retry).not.toBeNull();
    expect(controlText(retry)).toBe("Try again");
    api.fetchAnalysis.mockClear();
    retry.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.fetchAnalysis.mock.calls.some(([, part]) => part === "findings")).toBe(true);
    expect(text(strip())).not.toContain(error);
    expect(action("retry-findings")).toBeNull();
    expect(text($('[data-map-count="off-journey"]'))).toContain("0");
    expect(text(strip())).toContain(zero);
  });

  it.each(["merged", "split"])("also reports the error in the %s station marks", async (mode) => {
    await unavailable();
    if (mode === "split") toSplit();
    const station = mode === "merged" ? stage("register") : visit("journey:organiser/register");
    // The contract specifies the words, leaving the error mark's markup open.
    const words = [
      text(station),
      ...[station, ...$$("*", station)].flatMap((el) => [
        el.getAttribute("aria-label"),
        el.getAttribute("aria-description"),
        el.getAttribute("title"),
        ...(el.getAttribute("aria-describedby") ?? "")
          .split(/\s+/)
          .map((id) => text(document.getElementById(id))),
      ]),
    ];
    expect(words.join(" ")).toContain(error);
  });
});

describe("arrow keys between the strands of a single persona", () => {
  it.each([
    ["ArrowDown", "browse", "reserve"],
    ["ArrowUp", "reserve", "browse"],
  ])("%s reaches the other visit at the same rank", async (arrow, from, to) => {
    const data = journeysResponse({
      stages: ["join", "browse", "reserve"].map((id) => ({ id, use_case: id })),
      journeys: [
        {
          id: "reader",
          visits: [
            {
              id: "join",
              stage: "join",
              start: "self",
              next: [
                { to: "browse", kind: "alternative" },
                { to: "reserve", kind: "alternative" },
              ],
            },
            { id: "browse", stage: "browse", end: true },
            { id: "reserve", stage: "reserve", end: true },
          ],
        },
      ],
    });
    const map = prepare({ data, found: [] });
    await map.show();
    toSplit();
    visit(`journey:reader/${from}`).focus();
    key(document.activeElement, arrow);
    expect(document.activeElement.dataset.mapVisit).toBe(`journey:reader/${to}`);
    expect($$('[data-map-visit][tabindex="0"]')).toEqual([document.activeElement]);
  });
});

describe("words on the map", () => {
  // One visit with two ways on (the menu "Next stages"), one with a single way on, and a meeting with its own words.
  const worded = () =>
    journeysResponse({
      // A project without use cases shows its empty state, so every stage has one.
      stages: ["ask", "read", "wait", "done", "answer"].map((id) => ({ id, use_case: id })),
      journeys: [
        {
          id: "host",
          visits: [
            {
              id: "ask",
              stage: "ask",
              start: "self",
              next: [
                { to: "read", kind: "wait", label: "first answer" },
                { to: "wait", kind: "wait", label: "late answer" },
              ],
              meets: [
                { journey: "guest", visit: "answer", kind: "request", label: "ask for a host" },
              ],
            },
            {
              id: "read",
              stage: "read",
              next: [{ to: "done", kind: "sequence", label: "all settled" }],
            },
            { id: "wait", stage: "wait", next: [{ to: "done", kind: "merge" }] },
            { id: "done", stage: "done", end: true },
          ],
        },
        line("guest", ["answer"], "handoff"),
      ],
    });
  const WORDS = ["all settled", "ask for a host", "first answer", "late answer"];
  const words = () => $$("[data-map-label]");

  it.each(["merged", "split"])(
    "marks every word with its state and keeps it whole, %s view",
    async (mode) => {
      await open({ data: worded() });
      if (mode === "split") toSplit();

      expect(words().map(controlText).sort()).toEqual(WORDS);
      for (const label of words()) {
        expect(label.title).toBe(controlText(label));
        expect(["full", "short", "icon", "hidden"]).toContain(label.dataset.labelState);
      }
    },
  );

  // A word may be hidden when there is no room: it has to be readable elsewhere, whether it is drawn or not.
  it("names every word of a journey in its hidden list", async () => {
    await open({ data: worded() });
    const listed = text($('[data-map-list="host"]'));
    for (const word of WORDS) expect.soft(listed).toContain(word);
  });

  it.each([
    ["ask", ["first answer", "late answer", "ask for a host"]],
    ["read", ["all settled"]],
  ])("names the words that leave the stage %s in its panel", async (id, expected) => {
    await open({ data: worded() });
    await openStage(id);
    const next = action("next", panel());
    if (next.getAttribute("aria-haspopup") === "menu") next.click();
    for (const word of expected) expect.soft(text(panel())).toContain(word);
  });
});

/** Row heads end at x 238, the header at y 96, the panel starts at x 732 and the strip at y 690. */
const LAYOUT = [
  ["[data-map-viewport]", { left: 0, top: 0, width: 1200, height: 800 }],
  [".jm-header", { left: 16, top: 16, width: 1168, height: 80 }],
  [".jm-strip", { left: 16, top: 690, width: 1168, height: 40 }],
  [".jm-row-head", { left: 16, top: 300, width: 222, height: 48 }],
  [".jm-panel", { left: 732, top: 134, width: 452, height: 650 }],
  [".jm", { left: 0, top: 0, width: 1200, height: 800 }],
];
/** What a browser would measure: jsdom has no layout. */
function stubLayout() {
  const rect = (el) => {
    if (el.hidden) return { left: 0, top: 0, width: 0, height: 0 };
    const found = LAYOUT.find(([selector]) => el.matches(selector));
    return found ? found[1] : { left: 0, top: 0, width: 0, height: 0 };
  };
  const define = (proto, name, get) =>
    vi.spyOn(proto, name, "get").mockImplementation(function () {
      return get(rect(this));
    });
  for (const [name, of] of [
    ["offsetLeft", "left"],
    ["offsetTop", "top"],
    ["offsetWidth", "width"],
    ["offsetHeight", "height"],
  ]) {
    if (!Object.getOwnPropertyDescriptor(HTMLElement.prototype, name))
      Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => 0 });
    define(HTMLElement.prototype, name, (r) => r[of]);
  }
  define(Element.prototype, "clientWidth", (r) => r.width);
  define(Element.prototype, "clientHeight", (r) => r.height);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
    const { left, top, width, height } = rect(this);
    return { left, top, width, height, x: left, y: top, right: left + width, bottom: top + height };
  });
}
/** The centre of a station on the screen, and the room its title (108 px) and pill take beside it. */
function onScreen(el) {
  const zoom = Number(viewport().dataset.zoom);
  const x = Number(viewport().dataset.panX) + Number(el.dataset.x) * zoom;
  const y = Number(viewport().dataset.panY) + Number(el.dataset.y) * zoom;
  return { left: x - 54 * zoom, right: x + 54 * zoom, top: y - 40 * zoom, bottom: y + 20 * zoom };
}
function expectFree(el, { left = 238, right = 1200 } = {}) {
  const box = onScreen(el);
  const name = el.dataset.mapStage ?? el.dataset.mapVisit;
  expect.soft(box.left, `${name} right of the left edge`).toBeGreaterThanOrEqual(left - 0.5);
  expect.soft(box.right, `${name} before the panel`).toBeLessThanOrEqual(right + 0.5);
  expect.soft(box.top, `${name} below the header`).toBeGreaterThanOrEqual(96 - 0.5);
  expect.soft(box.bottom, `${name} above the strip`).toBeLessThanOrEqual(690 + 0.5);
}

describe("the free area of the map (31, 32)", () => {
  beforeEach(() => stubLayout());
  afterEach(() => vi.restoreAllMocks());

  it("fits every station of the split view beside the row heads and above the strip", async () => {
    await open({ data: large() });
    toSplit();
    action("fit").click();
    settle();
    const all = $$("[data-map-visit]");
    expect(all).toHaveLength(25);
    for (const el of all) expectFree(el);
  });

  it("fits before an open panel", async () => {
    await open({ data: large() });
    await openStage("s0");
    action("fit").click();
    settle();
    for (const el of $$("[data-map-stage]")) expectFree(el, { left: 0, right: 732 });
  });

  it.each([
    ["under the strip", 0, 2000, "journey:organiser/leave"],
    ["behind the row heads", -3000, 0, "journey:organiser/install"],
    ["behind the panel", 3000, 0, "journey:organiser/covered"],
  ])("brings a followed station out from %s", async (_where, dx, dy, ref) => {
    const map = await open();
    toSplit();
    drag(dx, dy);
    map.select(ref);
    await flush();
    settle();
    expect(panel()).not.toBeNull();
    expectFree(visit(ref), { right: 732 });
  });

  it("brings the station that an arrow key reaches above the strip", async () => {
    await open({ data: large() });
    toSplit();
    drag(0, 300);
    let from = $('[data-map-visit][tabindex="0"]');
    from.focus();
    for (let i = 0; i < 12; i++) {
      key(from, "ArrowDown");
      settle();
      from = document.activeElement;
    }
    expectFree(from);
  });
});

describe("the hook for a panel beside the map (30)", () => {
  const beside = () =>
    root.matches('[data-panel="open"]') || $('.jm[data-panel="open"]', root) !== null;
  beforeEach(() => stubLayout());
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["a stage panel", () => openStage("register"), () => action("close-panel", panel()).click()],
    [
      "the off-journey panel",
      async () => action("show-off-journey").click(),
      () => action("close-panel", offPanel()).click(),
    ],
  ])("is there exactly while %s is open", async (_name, openIt, close) => {
    await open();
    expect(beside()).toBe(false);
    await openIt();
    await flush();
    expect(beside()).toBe(true);
    close();
    expect(beside()).toBe(false);
  });
});

const selectedStation = () => $("[data-map-viewport] .is-selected");
/** Drags the map so that the centre of the station lies at this place on the screen. */
function putAt(el, x, y = 400) {
  const box = onScreen(el);
  const zoom = Number(viewport().dataset.zoom);
  drag(x - (box.left + box.right) / 2, y - (box.top + 40 * zoom));
}
const tick = async () => {
  await flush();
  settle();
};

describe("every way to open a stage keeps it visible (37)", () => {
  beforeEach(() => stubLayout());
  afterEach(() => vi.restoreAllMocks());

  it("on a station, a button, so Enter and Space too", async () => {
    await open();
    const el = stage("register");
    expect(el.tagName).toBe("BUTTON");
    putAt(el, 1000);
    el.click();
    await tick();
    expect(panel()).not.toBeNull();
    expectFree(stage("register"), { left: 0, right: 732 });
  });

  it("on a word of a connector", async () => {
    const without = "journey.transition_without_flow";
    await open({
      data: circles({ findings: { "journey:organiser/ask": ["t1"] } }),
      found: [finding("t1", without, "gap", ["journey:organiser/ask"], "no flow leads on")],
    });
    const label = () => $("button[data-map-label]");
    label().click();
    await tick();
    const id = selectedStation().dataset.mapStage;
    action("close-panel", panel()).click();
    putAt(stage(id), 1000);
    label().click();
    await tick();
    expectFree(stage(id), { left: 0, right: 732 });
  });

  it.each([
    ["next", "install", 700],
    ["previous", "register", 60],
  ])("on %s in the panel", async (name, id, x) => {
    await open();
    await openStage(id);
    putAt(stage(id), x);
    action(name, panel()).click();
    await tick();
    expect(selectedStation().dataset.mapStage).not.toBe(id);
    expectFree(selectedStation(), { left: 0, right: 732 });
  });

  it("on a choice of Next stages", async () => {
    await open({ data: circles(), found: [] });
    await openStage("ask-volunteers");
    putAt(stage("ask-volunteers"), 700);
    action("next", panel()).click();
    $('[role="menu"] [role="menuitem"]', panel()).click();
    await tick();
    expect(selectedStation().dataset.mapStage).not.toBe("ask-volunteers");
    expectFree(selectedStation(), { left: 0, right: 732 });
  });

  it("does not move the map for a station that lies free beside the panel already", async () => {
    await open();
    await openStage("register");
    action("close-panel", panel()).click();
    putAt(stage("register"), 400);
    const before = view();
    stage("register").click();
    await tick();
    expect(view()).toEqual(before);
  });
});

describe("the free area and the Agent bar (38)", () => {
  const BAR = { left: 940, top: 0, width: 260, height: 800 };
  beforeEach(() => {
    stubLayout();
    LAYOUT.push(["#agent-bar", BAR]);
  });
  afterEach(() => {
    LAYOUT.pop();
    vi.restoreAllMocks();
  });
  /** The shell's card, outside the map and over its right side. */
  function agentBar(collapsed = false) {
    const bar = document.body.appendChild(document.createElement("aside"));
    bar.id = "agent-bar";
    bar.dataset.collapsed = String(collapsed);
    return bar;
  }
  const fitNow = () => {
    action("fit").click();
    settle();
    return view();
  };
  /** One long row: Fit is limited by the width. */
  const splitLong = async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `n${i}`);
    const stages = ids.map((id) => ({ id, use_case: `case-${id}` }));
    await open({ data: journeysResponse({ stages, journeys: [line("p1", ids)] }), found: [] });
    toSplit();
  };

  it("fits every station beside the open Agent bar", async () => {
    await splitLong();
    agentBar();
    fitNow();
    for (const el of $$("[data-map-visit]")) expectFree(el, { right: 940 });
  });

  it("does not count a folded Agent bar", async () => {
    await splitLong();
    const alone = fitNow();
    const bar = agentBar(true);
    expect(fitNow()).toEqual(alone);
    bar.dataset.collapsed = "false";
    expect(fitNow()).not.toEqual(alone);
  });

  it("counts only the larger of the Agent bar and the panel", async () => {
    await open({ data: large() });
    await openStage("s0");
    const panelOnly = fitNow();
    agentBar();
    expect(fitNow()).toEqual(panelOnly);
    for (const el of $$("[data-map-stage]")) expectFree(el, { left: 0, right: 732 });
  });

  it("keeps the position when the bar is opened or folded", async () => {
    await splitLong();
    const bar = agentBar(true);
    drag(-40, 10);
    const before = view();
    for (const collapsed of ["false", "true"]) {
      bar.dataset.collapsed = collapsed;
      await tick();
      expect(view()).toEqual(before);
    }
  });

  it("brings the station that an arrow key reaches out from under the Agent bar", async () => {
    await open();
    agentBar();
    const from = $('[data-map-stage][tabindex="0"]');
    putAt(from, 870);
    from.focus();
    key(from, "ArrowRight");
    settle();
    expect(document.activeElement).not.toBe(from);
    expectFree(document.activeElement, { left: 0, right: 940 });
  });
});

describe("the focus never falls to the body (40)", () => {
  const plan = (journeys, ids = ["a", "b", "c", "d"]) =>
    journeysResponse({
      stages: ids.map((id) => ({ id, title: `Stage ${id}`, use_case: `case-${id}` })),
      journeys: journeys.map(([id, stages]) => line(id, stages)),
    });
  let revision = 1;
  async function write(map, data) {
    revision++;
    journeys = data;
    api.fetchJourneys.mockImplementation(ok(data, `j${revision}`));
    await map.refresh();
    await tick();
  }
  function expectMapRegion() {
    const active = document.activeElement;
    expect(active).not.toBe(document.body);
    expect(root.contains(active)).toBe(true);
    expect(active.querySelector("[data-map-stage], [data-map-visit]")).not.toBeNull();
  }

  describe.each([
    ["merged", (id) => stage(id), () => {}],
    ["split", (id) => visit(`journey:p1/${id}`), () => toSplit()],
  ])("%s view, the focused station is gone", (_mode, node, enter) => {
    const start = async (focused) => {
      const map = await open({
        data: plan([
          ["p1", ["a", "b", "c"]],
          ["p2", ["d"]],
        ]),
        found: [],
      });
      enter();
      node(focused).focus();
      return map;
    };

    it.each([
      ["b", ["a", "c"], "c"],
      ["c", ["a", "b"], "b"],
    ])("%s goes: the next visit of the journey, else the previous", async (gone, left, next) => {
      const map = await start(gone);
      await write(
        map,
        plan([
          ["p1", left],
          ["p2", ["d"]],
        ]),
      );
      expect(document.activeElement).toBe(node(next));
    });

    it("its whole journey goes: the map region", async () => {
      const map = await start("b");
      await write(map, plan([["p2", ["d"]]]));
      expectMapRegion();
    });
  });

  it("takes the selected station when the focused one is gone", async () => {
    const map = await open({ data: plan([["p1", ["a", "b", "c"]]]), found: [] });
    await openStage("a");
    stage("b").focus();
    await write(map, plan([["p1", ["a", "c"]]]));
    expect(document.activeElement).toBe(stage("a"));
  });

  it("closes the panel of a stage that is gone, drops it from the route and focuses the map", async () => {
    const map = await open({ data: plan([["p1", ["a", "b", "c"]]]), found: [] });
    await openStage("b");
    expect(lastRoute().searchParams.get("stage")).toBe("b");
    $("[data-panel-heading]", panel()).focus();
    await write(map, plan([["p1", ["a", "c"]]]));
    expect(panel()).toBeNull();
    expect(lastRoute().searchParams.has("stage")).toBe(false);
    expect(lastRoute().searchParams.has("visit")).toBe(false);
    expectMapRegion();
  });

  const three = [
    ["p1", ["a"]],
    ["p2", ["b"]],
    ["p3", ["c"]],
  ];
  it.each([
    [1, 2],
    [2, 1],
  ])("moves from persona toggle %i of a removed journey to toggle %i", async (gone, next) => {
    const map = await open({ data: plan(three), found: [] });
    const personas = $$("[data-map-persona]").map((el) => el.dataset.mapPersona);
    expect(personas).toHaveLength(3);
    toggle(personas[gone]).focus();
    await write(map, plan(three.filter(([id]) => id !== personas[gone])));
    expect(document.activeElement).toBe(toggle(personas[next]));
  });

  it.each([
    ["no-journeys", { "use_case:register": "Register" }],
    ["no-use-cases", {}],
  ])(
    "keeps Copy of the empty state %s, then takes the first control of the map",
    async (kind, titles) => {
      const empty = () => journeysResponse({ stages: [], journeys: [], titles });
      const map = await open({ data: empty(), found: [] });
      const state = () => $(`[data-analysis-empty="${kind}"]`);
      const block = state();
      const copy = action("copy-prompt", block);
      copy.focus();
      await write(map, empty());
      expect.soft(state()).toBe(block);
      expect.soft(document.activeElement).toBe(copy);
      await write(map, plan([["p1", ["a", "b"]]]));
      expect(state()).toBeNull();
      const controls = $$("button, a[href], input, [tabindex]", root).filter(
        (el) => !el.disabled && el.tabIndex >= 0 && !el.closest("[hidden]"),
      );
      expect(document.activeElement).toBe(controls[0]);
    },
  );
});

describe("the word button on a connection keeps its focus (42)", () => {
  const without = finding(
    "t1",
    "journey.transition_without_flow",
    "gap",
    ["journey:p1/a"],
    "no flow leads on",
  );
  const first = { to: "b", kind: "wait", label: "first answer" };
  const late = { to: "c", kind: "wait", label: "late answer" };
  /** From stage a, two waits lead on; both words are buttons while the finding is open. */
  const plan = ({ next = [first, late], title = "Stage b" } = {}) => {
    const stages = ["a", ...next.map((n) => n.to)].map((id) => ({
      id,
      title: id === "b" ? title : `Stage ${id}`,
      use_case: `case-${id}`,
    }));
    const visits = [
      { id: "a", stage: "a", start: "self", next },
      ...next.map((n) => ({ id: n.to, stage: n.to, end: true })),
    ];
    return journeysResponse({
      stages,
      journeys: [{ id: "p1", visits }],
      findings: { "journey:p1/a": ["t1"] },
    });
  };
  const word = (label) => $$("button[data-map-label]").find((el) => text(el).includes(label));
  async function write(map, data) {
    journeys = data;
    api.fetchJourneys.mockImplementation(ok(data, "j2"));
    await map.refresh();
    await tick();
  }

  describe.each([
    ["merged", () => {}],
    ["split", () => toSplit()],
  ])("%s view", (_mode, enter) => {
    const start = async () => {
      const map = await open({ data: plan(), found: [without] });
      enter();
      word("late answer").focus();
      expect(document.activeElement).toBe(word("late answer"));
      return map;
    };
    function expectMapRegion() {
      const active = document.activeElement;
      expect(active).not.toBe(document.body);
      expect(root.contains(active)).toBe(true);
      expect(active.querySelector("[data-map-stage], [data-map-visit]")).not.toBeNull();
    }

    it("on the button of the same transition after a redraw", async () => {
      const map = await start();
      await write(map, plan({ title: "Stage b, renamed" }));
      expect(word("late answer")).toBeDefined();
      expect(document.activeElement).toBe(word("late answer"));
    });

    it("on the map when the transition is gone", async () => {
      const map = await start();
      await write(map, plan({ next: [first] }));
      expect(word("late answer")).toBeUndefined();
      expectMapRegion();
    });

    it("on the map when the word is no button any more", async () => {
      const map = await start();
      findings = { ...findings, findings: [] };
      api.fetchAnalysis.mockImplementation((_project, part) =>
        ok(part === "graph" ? graph : findings, `${part}-2`)(),
      );
      await write(map, plan());
      expect(word("late answer")).toBeUndefined();
      expectMapRegion();
    });
  });
});

describe("live updates of the off-journey panel and the strip (33)", () => {
  const cases = (ids) =>
    ids.map((id) =>
      finding(id, "journey.off_journey.use_case", "gap", [`use_case:${id}`], `about ${id}`),
    );
  const screenFinding = finding("s1", "journey.off_journey.screen", "hint", ["screen:fines"], "m");
  const all = [...cases(["u1", "u2", "u3"]), screenFinding];
  let revision = 1;
  /** An agent changed a stage title, and the findings are what is given. */
  async function update(map, found = all) {
    const data = library();
    revision++;
    data.stages.find((s) => s.id === "register").title = `Sign up ${revision}`;
    journeys = data;
    findings = { ...findings, findings: found };
    api.fetchJourneys.mockImplementation(ok(data, `j${revision}`));
    api.fetchAnalysis.mockImplementation((_project, part) =>
      ok(part === "graph" ? graph : findings, `${part}-${revision}`)(),
    );
    await map.refresh();
    await flush();
    settle();
    expect(text(stage("register"))).toContain(`Sign up ${revision}`);
  }
  async function openOff(found = all) {
    const map = await open({ found });
    action("show-off-journey").click();
    await flush();
    return map;
  }
  const inList = (id) => action("acknowledge", $(`[data-finding="${id}"]`, offPanel()));
  const described = () => {
    const active = document.activeElement;
    return [
      active.tagName,
      active.dataset.action,
      active.closest("[data-finding]")?.dataset.finding,
      text(active),
    ];
  };

  it.each([
    ["Acknowledge", () => inList("u2")],
    ["a link", () => $("button", section("off-screens", offPanel()))],
    ["the prompt's Copy", () => action("copy-prompt", offPanel())],
  ])("keeps %s focused and the scroll position", async (_name, control) => {
    const map = await openOff();
    control().focus();
    const before = described();
    $(".jm-panel-body", offPanel()).scrollTop = 40;
    await update(map);
    expect(offPanel().contains(document.activeElement)).toBe(true);
    expect(described()).toEqual(before);
    expect($(".jm-panel-body", offPanel()).scrollTop).toBe(40);
  });

  it("gives the focus to the next one of the list when the focused one is gone", async () => {
    const map = await openOff();
    inList("u2").focus();
    await update(map, [...cases(["u1", "u3"]), screenFinding]);
    expect(document.activeElement).toBe(inList("u3"));
  });

  it("gives the focus to the heading when the list is gone", async () => {
    const map = await openOff([...cases(["u1"]), screenFinding]);
    inList("u1").focus();
    await update(map, [screenFinding]);
    expect(document.activeElement).toBe($("[data-panel-heading]", offPanel()));
  });

  it("gives the focus to the strip when the panel closes because the findings fail", async () => {
    const map = await openOff();
    inList("u2").focus();
    api.fetchJourneys.mockImplementation(ok(library(), "jx"));
    api.fetchAnalysis.mockImplementation(async () => ({ ok: false, status: 500, message: "boom" }));
    await map.refresh();
    await flush();
    settle();
    expect(offPanel()).toBeNull();
    expect($("[data-map-strip]").contains(document.activeElement)).toBe(true);
  });

  it.each([
    ["Show", () => action("show-off-journey")],
    ["a cross-cutting link", () => $('[data-map-count="cross-cutting"] button')],
  ])("keeps %s in the strip focused", async (_name, control) => {
    const map = await open({ found: all });
    control().focus();
    await update(map);
    expect(document.activeElement).toBe(control());
  });

  it("keeps Try again focused, and stays in the strip when it is gone", async () => {
    const map = prepare({ found: all });
    api.fetchAnalysis.mockImplementation(async () => ({ ok: false, status: 500, message: "boom" }));
    await map.show();
    await flush();
    settle();
    action("retry-findings").focus();
    api.fetchJourneys.mockImplementation(ok(library(), "j2"));
    await map.refresh();
    await flush();
    settle();
    expect(document.activeElement).toBe(action("retry-findings"));
    await update(map);
    expect(action("retry-findings")).toBeNull();
    expect($("[data-map-strip]").contains(document.activeElement)).toBe(true);
  });
});

/** Journeys with the same two stages, one per persona. */
const together = (ids, only = {}) =>
  journeysResponse({
    stages: ["install", "register"].map((id) => ({ id, use_case: id })),
    journeys: ids.map((id) => line(id, only[id] ?? ["install", "register"])),
  });
const pressed = () =>
  Object.fromEntries(
    $$("header [data-map-persona]").map((el) => [
      el.dataset.mapPersona,
      el.getAttribute("aria-pressed"),
    ]),
  );
const disabled = () =>
  $$("header [data-map-persona]")
    .filter((el) => el.getAttribute("aria-disabled") === "true")
    .map((el) => el.dataset.mapPersona);

describe("filter, selection and data (35)", () => {
  const selectedVisits = () => $$("[data-map-visit].is-selected").map((el) => el.dataset.mapVisit);
  const hide = (persona) => {
    toggle(persona).click();
    settle();
  };

  it("moves the selection to the first visible persona when switching to split", async () => {
    await open();
    await openStage("register");
    hide("organiser");
    toSplit();
    expect(panel().dataset.stage).toBe("register");
    expect(selectedVisits()).toEqual(["journey:co-organiser/register"]);
    expect(lastRoute().searchParams.get("visit")).toBe("co-organiser/register");
  });

  it("moves it at once in the split view, with Previous along that journey", async () => {
    await open();
    toSplit();
    visit("journey:organiser/register").click();
    await flush();
    hide("organiser");
    expect(panel()).not.toBeNull();
    expect(selectedVisits()).toEqual(["journey:co-organiser/register"]);
    expect(lastRoute().searchParams.get("visit")).toBe("co-organiser/register");
    action("previous", panel()).click();
    await flush();
    expect(panel().dataset.stage).toBe("accept-invitation");
  });

  it("keeps a stage nobody visible passes selected in the merged view, and closes it in split", async () => {
    await open();
    await openStage("create-circle");
    hide("organiser");
    expect(panel().dataset.stage).toBe("create-circle");
    expect(stage("create-circle").dataset.dimmed).toBe("true");
    toSplit();
    expect(panel()).toBeNull();
    expect(selectedVisits()).toEqual([]);
  });

  it("closes the panel in split when the last visible persona of the stage is hidden", async () => {
    await open();
    toSplit();
    visit("journey:organiser/create").click();
    await flush();
    hide("organiser");
    expect(panel()).toBeNull();
    expect(selectedVisits()).toEqual([]);
  });

  async function replace(map, data) {
    api.fetchJourneys.mockImplementation(ok(data, "j2"));
    await map.refresh();
    await flush();
    settle();
  }

  it("does not count a hidden persona whose journey is gone", async () => {
    const map = await open({ data: together(["a", "b", "c"]), found: [] });
    hide("c");
    await replace(map, together(["a", "b"]));
    expect(pressed()).toEqual({ a: "true", b: "true" });
    expect(disabled()).toEqual([]);
    hide("a");
    expect(pressed()).toEqual({ a: "false", b: "true" });
    expect(disabled()).toEqual(["b"]);
  });

  it("shows all again when the only visible persona loses its journey", async () => {
    const map = await open({ data: together(["a", "b", "c"]), found: [] });
    hide("b");
    hide("c");
    await replace(map, together(["b", "c"]));
    expect(pressed()).toEqual({ b: "true", c: "true" });
    expect(text($("[data-map-summary]"))).not.toContain("of 2 journeys");
    expect($$("[data-map-stage]").map((el) => el.dataset.dimmed)).not.toContain("true");
  });
});

describe("a failed refetch of the journeys (36)", () => {
  const failed = async () => ({ ok: false, status: 500, message: "boom" });
  const notice = () => $(".an-page-notice:not([hidden])", root);

  it.each([
    ["new data", () => ok(library(), "j3")()],
    ["nothing new", async () => ({ ok: true, notModified: true })],
  ])("keeps the map, says why, and takes it back on %s", async (_name, good) => {
    const map = await open();
    expect(notice()).toBeNull();
    api.fetchJourneys.mockImplementationOnce(failed);
    await map.refresh();
    await flush();
    settle();
    expect($$("[data-map-stage]")).toHaveLength(13);
    expect(notice().getAttribute("role")).toBe("alert");
    expect(text(notice())).toContain("boom");
    api.fetchJourneys.mockImplementationOnce(good);
    await map.refresh();
    await flush();
    settle();
    expect(notice()).toBeNull();
  });
});
