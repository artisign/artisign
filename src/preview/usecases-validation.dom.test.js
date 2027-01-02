// @vitest-environment jsdom
//
// CHR-1621 — validation state and open findings in the Use Cases tab, inside the whole app: list marks and filters, header,
// flow sentence, step chips, the drawer's section, live updates and failing requests. The daemon is a stub of its responses.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { personas, dimensions, objects, baseBundle } from "./usecases.test-helper.js";
import { installDialogStubs } from "./dialog-stub.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const memory = new Map();
const storageStub = {
  getItem: (k) => memory.get(k) ?? null,
  setItem: (k, v) => void memory.set(k, String(v)),
  removeItem: (k) => void memory.delete(k),
  get length() {
    return memory.size;
  },
  key: (i) => [...memory.keys()][i] ?? null,
  clear: () => memory.clear(),
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};

/** One prefix for every case gives two cases the same step ids, as real plans have. */
let stepPrefix;
let caseExtra = {};
const steps = (caseId, id = stepPrefix ?? caseId) => [
  { id: `${id}-a`, actor: "dana", action: "Takes a book", target: { screen: "editor" } },
  { id: `${id}-b`, actor: "system", action: "Notes the loan", target: { screen: "picker" } },
  { id: `${id}-c`, actor: "dana", action: "Brings it back" },
];
const branches = (caseId, id = stepPrefix ?? caseId) => [
  {
    id: "late",
    title: "The book is late",
    from: `${id}-b`,
    steps: [
      { id: `${id}-late-1`, actor: "system", action: "Asks again", target: { screen: "picker" } },
    ],
    rejoin: `${id}-c`,
  },
];
const bundleFor = (id) => ({
  ...baseBundle,
  use_case: {
    ...baseBundle.use_case,
    id,
    title: summaries.find((c) => c.id === id).title,
    group: undefined,
    steps: steps(id),
    branches: branches(id),
    ...caseExtra,
  },
  screens: [
    { screen: "editor", exists: true, mappings: [] },
    { screen: "picker", exists: true, mappings: [] },
  ],
});

const record = (result, extra = {}) => ({
  result,
  by: "library-agent",
  at: "2026-11-18T12:00:00Z",
  ...extra,
});
const NOTE = "The loan was not saved.\nSecond line with <img src=x onerror=boom()>.";
const oneValidation = () => ({
  status: "fail",
  counts: { passed: 1, total: 4 },
  steps: {
    "use_case:one/one-a": { status: "pass", last: record("pass", { app_version: "2.4.0" }) },
    "use_case:one/one-b": {
      status: "fail",
      last: record("fail", { note: NOTE, capture: "cap_1f3a9c", app_version: "2.4.1" }),
    },
    "use_case:one/one-c": {
      status: "stale",
      stale: ["step", "screen"],
      last: record("pass", { note: "Looked fine." }),
    },
    "use_case:one/one-late-1": { status: "open" },
  },
  warnings: [],
});
const finding = (id, severity, refs, rest = {}) => ({
  id,
  check: "state.producer",
  severity,
  refs,
  related: [],
  message: id,
  ...rest,
});

let summaries;
let summaryValidation;
let caseValidation;
let findings;
let calls;
let sources;
let failing;
let hold;
let gates;
let projects;

function reset() {
  summaries = [
    { id: "one", title: "Take a book home", status: "ready" },
    { id: "two", title: "Hold a copy", status: "draft" },
    { id: "three", title: "Extend a loan", status: "ready" },
  ];
  summaryValidation = {
    one: { status: "fail", counts: { passed: 1, total: 4 } },
    two: { status: "partial", counts: { passed: 1, total: 2 } },
    three: { status: "open", counts: { passed: 0, total: 3 } },
  };
  caseValidation = { one: oneValidation() };
  findings = [
    finding("f1", "gap", ["use_case:one"]),
    finding("f2", "gap", ["screen:picker"], { related: ["use_case:one/one-b"] }),
    finding("f3", "hint", ["use_case:one"]),
    finding("f4", "inconsistency", ["use_case:one"]),
    finding("f5", "hint", ["use_case:three"]),
    finding("f6", "gap", ["use_case:two"], { acknowledged: { reason: "fine" } }),
  ];
}

const emptyCase = (id) => ({
  status: "open",
  counts: { passed: 0, total: 4 },
  steps: Object.fromEntries(
    [...steps(id), ...branches(id)[0].steps].map((s) => [
      `use_case:${id}/${s.id}`,
      { status: "open" },
    ]),
  ),
  warnings: [],
});

/** jsdom has no Popover API: an open flag per element that `:popover-open` reads. */
function stubPopovers() {
  const open = new WeakSet();
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (selector) {
    return selector === ":popover-open" ? open.has(this) : matches.call(this, selector);
  });
  HTMLElement.prototype.showPopover = function () {
    open.add(this);
    this.dispatchEvent(new Event("toggle"));
  };
  HTMLElement.prototype.hidePopover = function () {
    open.delete(this);
    this.dispatchEvent(new Event("toggle"));
  };
}

function stubDaemon() {
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  vi.stubGlobal(
    "EventSource",
    class {
      constructor() {
        sources.push(this);
      }
      close() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (input, init) => {
    const url = new URL(String(input), "http://daemon");
    const path = url.pathname;
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ path, body, query: url.searchParams, headers: new Headers(init?.headers) });
    const json = (value, status = 200, sent = JSON.stringify(value)) => ({
      ok: status === 200,
      status,
      statusText: "",
      headers: new Headers({ etag: '"v1"' }),
      json: async () => JSON.parse(sent),
      text: async () => "",
    });
    for (const held of gates) if (held.when(path, url, body)) await held.promise;
    if (failing.has(path)) return json({ code: "internal", message: "boom" }, 500);
    if (path === "/api/validation") {
      const id = url.searchParams.get("use_case");
      return json(
        id ? (caseValidation[id] ?? emptyCase(id)) : { use_cases: summaryValidation, warnings: [] },
      );
    }
    if (path === "/api/analysis")
      return json({
        revision: "r1",
        warnings: [],
        findings,
        titles: {},
        groups: {},
        skipped: [],
        not_checkable: [],
        stale_acknowledgements: [],
        open_by_use_case: {},
      });
    if (path === "/api/journeys")
      return json({ revision: "r1", journeys: [], stages: [], personas: [], warnings: [] });
    if (path === "/api/projects") return json(projects);
    if (path === "/api/screens")
      return json({
        screens: [
          { name: "editor", tags: [], notes: "" },
          { name: "picker", tags: [], notes: "" },
        ],
      });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/mockups") return json({ mockups: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") return json({ comments: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path.startsWith("/api/render/")) return json({});
    if (path === "/api/tools/list_use_cases") {
      if (body?.screen) return json({ total: 0, use_cases: [] });
      const matching = summaries.filter((c) => !body?.status || c.status === body.status);
      const from = Number(body?.cursor ?? 0);
      const to = from + (body?.limit ?? 50);
      if (hold?.when(body)) await hold.promise;
      return json({
        total: matching.length,
        use_cases: matching.slice(from, to).map((c) => ({ ...c, steps: 3, variants: 0 })),
        ...(to < matching.length ? { next_cursor: String(to) } : {}),
        // A truncated group facet keeps the list flat, so every row is a case.
        facets: {},
        facets_truncated: ["group"],
        counts: {
          use_cases: summaries.length,
          personas: personas.length,
          dimensions: dimensions.length,
          data_objects: objects.length,
        },
        personas,
        dimensions,
        data_objects: objects,
      });
    }
    if (path === "/api/tools/get_use_case") return json(bundleFor(body.id));
    if (path === "/api/use-case") return json({ use_case: bundleFor("one").use_case });
    if (path === "/api/tools/suggest_use_case_variants") return json({ coverage: [] });
    if (path === "/api/world")
      return json({ entities: [], relationship_types: [], constellations: [] });
    return json({});
  });
}

// Every test loads the app again and the app of the test before stays alive. Its timers must not: one that runs out
// later (an agent's badge) would draw into the next test's page.
const timers = new Set();

beforeEach(() => {
  memory.clear();
  vi.resetModules();
  const schedule = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation((...args) => {
    const id = schedule(...args);
    timers.add(id);
    return id;
  });
  history.replaceState(null, "", location.pathname);
  installDialogStubs();
  document.body.innerHTML = bodyHtml;
  calls = [];
  sources = [];
  failing = new Set();
  hold = undefined;
  gates = [];
  projects = { active: "/p", open: [{ root: "/p", name: "demo" }], recent: [] };
  stepPrefix = undefined;
  caseExtra = {};
  reset();
  stubPopovers();
  stubDaemon();
});
afterEach(() => {
  for (const id of timers) clearTimeout(id);
  timers.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open() {
  await import("./app.js");
  await flush();
  $('[data-view="usecases"]').click();
  await flush();
  $("#uc-list-button")?.click();
  await flush();
}

const rows = () => $$('#uc-list-card [role="treeitem"]');
const row = (title) => rows().find((r) => text(r).includes(title));
const titlesShown = () => summaries.map((c) => c.title).filter((title) => row(title));
const states = (root) => $$("[data-validation]", root).map((el) => el.dataset.validation);
const severities = (root) =>
  $$("[data-severity-count]", root).map((el) => el.dataset.severityCount);
const filterControl = (name) => $(`[data-filter="${name}"]`);
const pickState = async (state) => {
  const item = () => $(`[role="menu"] [data-value="${state}"]`);
  if (!item()) filterControl("validation").click();
  await flush();
  item().click();
  await flush();
};
const emit = async (kind, name) => {
  sources.at(-1).onmessage({ data: JSON.stringify({ type: "change", kind, name }) });
  await new Promise((r) => setTimeout(r, 400));
  await flush();
};
const requests = (path) => calls.filter((c) => c.path === path);
/** Keeps matching requests unanswered until the returned function is called. */
function gate(when) {
  let release;
  gates.push({ when, promise: new Promise((resolve) => (release = resolve)) });
  return async () => {
    release();
    await flush();
  };
}
const openCaseOne = async () => {
  await open();
  row("Take a book home").click();
  await flush();
};
/** What an agent records while someone reads the case: step b now passes. */
function passStepB() {
  const data = oneValidation();
  data.status = "partial";
  data.counts = { passed: 2, total: 4 };
  data.steps["use_case:one/one-b"] = { status: "pass", last: record("pass") };
  caseValidation.one = data;
  summaryValidation.one = { status: "partial", counts: { passed: 2, total: 4 } };
  findings = findings.filter((f) => f.id !== "f4");
}
const card = (id) => $(`[data-step="${id}"]`);
const section = () => $('#step-drawer [data-section="validation"]');
const drawer = async (id) => {
  card(id).click();
  await flush();
  return section();
};

describe("list", () => {
  it("shows the state and the two worst severities on a 50 px row, and names all of them", async () => {
    await open();
    const one = row("Take a book home");
    expect(states(one)).toEqual(["fail"]);
    expect(severities(one)).toEqual(["inconsistency", "gap"]);
    expect(text($('[data-severity-count="gap"]', one))).toContain("2");
    expect(one.style.height).toBe("50px");
    expect(row("Hold a copy").style.height).toBe("50px");
    expect(text(one)).not.toContain("Ready");
    const name = one.getAttribute("aria-label").toLowerCase();
    for (const part of ["take a book home", "failed", "1 inconsistency", "2 gaps", "1 hint"])
      expect(name).toContain(part);
  });

  it("keeps Draft beside the chip, says Not validated on a ready case and leaves acknowledged findings out", async () => {
    await open();
    const two = row("Hold a copy");
    expect(text(two)).toContain("Draft");
    expect(states(two)).toEqual(["partial"]);
    expect(severities(two)).toEqual([]);
    const three = row("Extend a loan");
    expect(states(three)).toEqual(["open"]);
    expect(text(three)).toContain("Not validated");
    expect(severities(three)).toEqual(["hint"]);
  });

  it("looks as before in a project without results", async () => {
    for (const id of Object.keys(summaryValidation))
      summaryValidation[id] = { status: "open", counts: { passed: 0, total: 1 } };
    caseValidation = {};
    findings = [];
    await open();
    expect($$("[data-validation]")).toHaveLength(0);
    expect($$("[data-severity-count]")).toHaveLength(0);
    expect(filterControl("validation")).toBeNull();
    expect($("[data-validation-summary]")).toBeNull();
    expect(text(row("Take a book home"))).toContain("Ready");
    expect(text(row("Hold a copy"))).toContain("Draft");
    // Only the Use Cases tab: the key of the Analysis tab lists every validation word.
    for (const pane of [$("#usecases-view"), $("#uc-list-card")])
      expect(text(pane)).not.toContain("Not validated");
  });

  it("shows findings and their filter in a project nobody has validated yet", async () => {
    for (const id of Object.keys(summaryValidation))
      summaryValidation[id] = { status: "open", counts: { passed: 0, total: 1 } };
    caseValidation = {};
    await open();
    expect($$("[data-validation]")).toHaveLength(0);
    expect(filterControl("validation")).toBeNull();
    const one = row("Take a book home");
    expect(severities(one)).toEqual(["inconsistency", "gap"]);
    expect(one.getAttribute("aria-label").toLowerCase()).toContain("1 inconsistency");
    expect(text(one)).toContain("Ready");
    filterControl("has-findings").click();
    await flush();
    expect(rows().length).toBeLessThan(3);
    expect(row("Take a book home")).toBeDefined();
    expect(row("Hold a copy")).toBeUndefined();
  });

  it("marks arrive without the list waiting for them", async () => {
    failing.add("/api/validation");
    failing.add("/api/analysis");
    await open();
    expect(titlesShown()).toHaveLength(3);
    expect($$("[data-validation]")).toHaveLength(0);
    expect($$("[data-severity-count]")).toHaveLength(0);
  });

  it.each([
    ["/api/validation", 0, 3],
    ["/api/analysis", 3, 0],
  ])("leaves out only the marks of a failed %s", async (path, validationMarks, countMarks) => {
    failing.add(path);
    await open();
    expect(rows().flatMap(states)).toHaveLength(validationMarks);
    expect(rows().flatMap(severities)).toHaveLength(countMarks);
    expect(document.body.textContent).not.toContain("boom");
  });
});

describe("filters", () => {
  /** 230 cases, three pages of 100; a failed one with a finding and one without sit on the last page. */
  function many() {
    summaries = Array.from({ length: 230 }, (_, i) => ({
      id: `c${i}`,
      title: `Case number ${String(i).padStart(3, "0")}.`,
      status: "ready",
    }));
    summaryValidation = Object.fromEntries(
      summaries.map((c) => [c.id, { status: "pass", counts: { passed: 1, total: 1 } }]),
    );
    for (const id of ["c150", "c210", "c220"])
      summaryValidation[id] = { status: "fail", counts: { passed: 0, total: 1 } };
    summaryValidation.c5 = { status: "blocked", counts: { passed: 0, total: 1 } };
    findings = [finding("f", "gap", ["use_case:c220"]), finding("g", "hint", ["use_case:c7"])];
    caseValidation = {};
  }
  const shown = () =>
    rows()
      .map((r) => text(r).match(/Case number (\d+)\./)?.[1])
      .filter(Boolean);
  const pages = () =>
    requests("/api/tools/list_use_cases")
      .filter((c) => c.body?.limit === 100)
      .map((c) => c.body.cursor ?? "0");

  it("offers the states with their counts", async () => {
    many();
    await open();
    filterControl("validation").click();
    await flush();
    expect(text($('[role="menu"] [data-value="fail"]'))).toMatch(/Failed\D*3/);
    expect(text($('[role="menu"] [data-value="blocked"]'))).toMatch(/Blocked\D*1/);
    expect($$('[role="menu"] [data-value]').map((el) => el.dataset.value)).toEqual([
      "fail",
      "blocked",
      "stale",
      "partial",
      "pass",
      "open",
    ]);
  });

  it("reads every page, one after the other, and shows the matching cases of any of the states", async () => {
    many();
    await open();
    calls.length = 0;
    await pickState("fail");
    expect(pages()).toEqual(["0", "100", "200"]);
    expect(
      requests("/api/tools/list_use_cases").every(
        (c) => !("validation" in (c.body ?? {})) && !("has_findings" in (c.body ?? {})),
      ),
    ).toBe(true);
    expect(shown()).toEqual(["150", "210", "220"]);
    await pickState("blocked");
    expect(shown()).toEqual(["005", "150", "210", "220"]);
  });

  it("combines with Has findings by and", async () => {
    many();
    await open();
    filterControl("has-findings").click();
    await flush();
    expect(filterControl("has-findings").getAttribute("aria-pressed")).toBe("true");
    expect(shown()).toEqual(["007", "220"]);
    await pickState("fail");
    expect(shown()).toEqual(["220"]);
  });

  it("drops an older run when the filter changes", async () => {
    many();
    await open();
    let release;
    hold = {
      when: (body) => body?.cursor === "100",
      promise: new Promise((resolve) => (release = resolve)),
    };
    calls.length = 0;
    filterControl("has-findings").click();
    await flush();
    expect(pages()).toEqual(["0", "100"]);
    filterControl("has-findings").click();
    await flush();
    release();
    await flush();
    expect(pages()).not.toContain("200");
    expect(filterControl("has-findings").getAttribute("aria-pressed")).toBe("false");
    expect(shown()).toContain("000");
  });

  it("shows the list's error row when a page fails", async () => {
    many();
    await open();
    failing.add("/api/tools/list_use_cases");
    filterControl("has-findings").click();
    await flush();
    expect(document.body.textContent).toContain("boom");
  });
});

describe("storyboard", () => {
  const openOne = async () => {
    await open();
    row("Take a book home").click();
    await flush();
  };

  it("heads the case with its state, the findings and the flow sentence", async () => {
    await openOne();
    expect(states($("#sb-head"))).toEqual(["fail"]);
    expect(requests("/api/validation").some((c) => c.query.get("use_case") === "one")).toBe(true);
    expect(text($("[data-validation-summary]"))).toBe(
      "In the app: 1 passed, 1 failed, 1 outdated, 1 not validated",
    );
    const findingsChip = $('[data-action="open-findings"]');
    expect(text(findingsChip)).toMatch(/\d/);
    findingsChip.click();
    await flush();
    expect(location.hash).toMatch(/^#\/analysis\/findings\?.*one/);
  });

  it("puts a state chip on every step card, branch steps too", async () => {
    await openOne();
    for (const [id, state] of [
      ["one-a", "pass"],
      ["one-b", "fail"],
      ["one-c", "stale"],
      ["one-late-1", "open"],
    ]) {
      expect(states(card(id)), id).toEqual([state]);
    }
    expect(text(card("one-c"))).toContain("Outdated");
    expect(text(card("one-c"))).not.toContain("Passed");
    expect(card("one-b").getAttribute("aria-label").toLowerCase()).toContain("failed");
  });

  it("leaves chips and sentence out for a case without any result", async () => {
    await open();
    row("Extend a loan").click();
    await flush();
    expect($$("[data-step] [data-validation]")).toHaveLength(0);
    expect($("[data-validation-summary]")).toBeNull();
    expect(states($("#sb-head"))).toEqual(["open"]);
  });

  it("asks for the variant's steps when a variant is chosen", async () => {
    await openOne();
    const variantSteps = {
      "use_case:one#agent/one-a": { status: "blocked", last: record("blocked") },
    };
    caseValidation.one = {
      ...oneValidation(),
      steps: { ...oneValidation().steps, ...variantSteps },
    };
    await emit("usecases", "validations/one");
    $("#sb-variant-trigger").click();
    await flush();
    $$('#sb-variant-menu [role="menuitemradio"]')
      .find((el) => text(el).includes("No human"))
      .click();
    await flush();
    expect(states(card("one-a"))).toEqual(["blocked"]);
  });
});

describe("drawer section Checked in the app", () => {
  const openOne = async () => {
    await open();
    row("Take a book home").click();
    await flush();
  };

  it("is first and shows who, which version, the whole note as text and the capture without a link", async () => {
    await openOne();
    const box = await drawer("one-b");
    expect($("#step-drawer [data-section]")).toBe(box);
    expect(states(box)).toEqual(["fail"]);
    expect(text(box)).toContain("library-agent");
    expect(text(box)).toContain("2.4.1");
    expect(text(box)).toContain("Capture cap_1f3a9c");
    expect($("a", box)).toBeNull();
    expect($("img", box)).toBeNull();
    expect(box.textContent).toContain("Second line with <img src=x onerror=boom()>.");
    expect(box.textContent.includes("saved.\nSecond") || $("br", box) !== null).toBe(true);
    expect($$("button", box)).toHaveLength(0);
  });

  it("leaves missing fields out", async () => {
    caseValidation.one.steps["use_case:one/one-a"] = { status: "pass", last: record("pass") };
    await openOne();
    const box = await drawer("one-a");
    expect(states(box)).toEqual(["pass"]);
    expect(text(box)).toContain("library-agent");
    expect(text(box)).not.toMatch(/Capture|undefined|null|version/i);
  });

  it.each([
    ["blocked", "Blocked"],
    ["partial", "Partly passed"],
  ])("shows the %s state with its note", async (status, word) => {
    caseValidation.one.steps["use_case:one/one-a"] = {
      status,
      last: record(status, { note: "No network in the reading room." }),
    };
    await openOne();
    const box = await drawer("one-a");
    expect(states(box)).toEqual([status]);
    expect(text(box)).toContain(word);
    expect(text(box)).toContain("No network in the reading room.");
  });

  it("says that a step was not checked yet", async () => {
    await openOne();
    const box = await drawer("one-late-1");
    expect(text(box)).toContain("Not checked in the app yet.");
  });

  it("says what changed after an outdated check and gives the old result in words", async () => {
    caseValidation.one.steps["use_case:one/one-b"] = {
      status: "stale",
      stale: ["step", "screen"],
      last: record("pass", { note: "Looked fine." }),
    };
    await openOne();
    const box = await drawer("one-b");
    expect(states(box)).toEqual(["stale"]);
    expect(text(box)).toContain("The step and the screen picker were changed after this check.");
    expect(text(box)).toContain("It had passed.");
    expect(text(box)).toContain("Looked fine.");
    expect(text(box)).toContain("library-agent");
    expect(text(box)).not.toContain("Passed");
  });
});

describe.each([[["step", "screen"]], [["screen"]]])(
  "a step that lost its target, outdated by %j (R3)",
  (stale) => {
    it("says that the step was changed, never a screen called undefined", async () => {
      caseValidation.one.steps["use_case:one/one-c"] = {
        status: "stale",
        stale,
        last: record("pass"),
      };
      await openCaseOne();
      const box = await drawer("one-c");
      expect(text(box)).toContain("The step was changed after this check.");
      expect(text(box)).not.toContain("undefined");
    });
  },
);

describe("marks that arrive while the tab is hidden (R1)", () => {
  it.each(["screens", "analysis", "design-system"])(
    "are on the open case after coming back from %s",
    async (away) => {
      await openCaseOne();
      $(`[data-view="${away}"]`).click();
      await flush();
      passStepB();
      await emit("flows", "editor");
      $('[data-view="usecases"]').click();
      await flush();
      expect(states(row("Take a book home"))).toEqual(["partial"]);
      expect(states($("#sb-head"))).toEqual(["partial"]);
      expect(severities($("#sb-head"))).toEqual(["gap", "hint"]);
      expect(states(card("one-b"))).toEqual(["pass"]);
      expect(text($("[data-validation-summary]"))).toBe(
        "In the app: 2 passed, 1 outdated, 1 not validated",
      );
      expect(states(await drawer("one-b"))).toEqual(["pass"]);
    },
  );
});

describe("a jump from Analysis that answers late (R2)", () => {
  const caseTwo = () => ({
    status: "partial",
    counts: { passed: 1, total: 4 },
    steps: {
      ...emptyCase("two").steps,
      "use_case:two/s-a": { status: "pass", last: record("pass") },
    },
    warnings: [],
  });
  const caseReads = () =>
    requests("/api/validation")
      .map((c) => c.query.get("use_case"))
      .filter(Boolean);

  async function jumpToOne() {
    stepPrefix = "s";
    caseValidation = { one: emptyCase("one"), two: caseTwo() };
    findings = [finding("f", "gap", ["use_case:one/s-b"])];
    history.replaceState(null, "", "#/analysis/findings");
    await import("./app.js");
    await flush();
    $('[data-place="use_case:one/s-b"]').click();
    await flush();
  }

  it.each([
    ["the case", (path, url, body) => path === "/api/tools/get_use_case" && body.id === "one"],
    [
      "its results",
      (path, url) => path === "/api/validation" && url.searchParams.get("use_case") === "one",
    ],
  ])("leaves the case opened since alone when %s arrives", async (_what, when) => {
    const release = gate(when);
    await jumpToOne();
    $("#uc-list-button")?.click();
    await flush();
    row("Hold a copy").click();
    await flush();
    expect($("[data-case]").dataset.case).toBe("two");
    await release();
    expect($("[data-case]").dataset.case).toBe("two");
    expect($('[data-step][aria-current="step"]')).toBeNull();
    expect($("#step-drawer")?.open ?? false).toBe(false);
    expect(states($("#sb-head"))).toEqual(["partial"]);
    expect(states(card("s-a"))).toEqual(["pass"]);
    calls.length = 0;
    await emit("flows", "editor");
    expect(caseReads()).toEqual(["two"]);
    expect(states($("#sb-head"))).toEqual(["partial"]);
  });
});

describe("the validation menu by keyboard (R4)", () => {
  it.each([
    ["ArrowDown", "partial"],
    ["ArrowUp", "blocked"],
  ])("goes on with %s from the item it toggled", async (key, next) => {
    await open();
    filterControl("validation").click();
    await flush();
    const press = async (name) => {
      document.activeElement.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
      );
      await flush();
    };
    await press("ArrowDown");
    await press("ArrowDown");
    expect(document.activeElement.dataset.value).toBe("stale");
    // Enter and Space on a button arrive as a click.
    document.activeElement.click();
    await flush();
    expect(document.activeElement.dataset.value).toBe("stale");
    await press(key);
    expect(document.activeElement.dataset.value).toBe(next);
  });
});

describe("a refresh that fails (R5)", () => {
  it.each(["/api/validation", "/api/analysis"])(
    "keeps what is shown when %s fails",
    async (path) => {
      await openCaseOne();
      const shown = () => ({
        row: [states(row("Take a book home")), severities(row("Take a book home"))],
        head: [states($("#sb-head")), severities($("#sb-head"))],
        card: states(card("one-b")),
        sentence: text($("[data-validation-summary]")),
      });
      const before = shown();
      failing.add(path);
      await emit("flows", "editor");
      expect(requests(path).length).toBeGreaterThan(1);
      expect(shown()).toEqual(before);
      expect(document.body.textContent).not.toContain("boom");
    },
  );
});

describe("marks that arrive during a list run (R6)", () => {
  /** 230 cases, three pages; c7 is no draft, so only a run without the status filter holds it. */
  function cases() {
    summaries = Array.from({ length: 230 }, (_, i) => ({
      id: `c${i}`,
      title: `Case number ${String(i).padStart(3, "0")}.`,
      status: i === 7 || i === 8 ? "ready" : "draft",
    }));
    summaryValidation = Object.fromEntries(
      summaries.map((c) => [c.id, { status: "pass", counts: { passed: 1, total: 1 } }]),
    );
    for (const id of ["c8", "c150"])
      summaryValidation[id] = { status: "fail", counts: { passed: 0, total: 1 } };
    findings = [];
    caseValidation = {};
  }
  const failCase = (id) =>
    (summaryValidation[id] = { status: "fail", counts: { passed: 0, total: 1 } });
  const shown = () =>
    rows()
      .map((r) => text(r).match(/Case number (\d+)\./)?.[1])
      .filter(Boolean);
  const onlyDrafts = async () => {
    $$(".uc-filter-chip-main")
      .find((el) => text(el).includes("Status"))
      .click();
    await flush();
    $('[role="menu"] [data-value="draft"]').click();
    await flush();
  };
  const secondPage = (path, url, body) =>
    path === "/api/tools/list_use_cases" && body.cursor === "100";

  it("does not call a run that is still reading its pages empty", async () => {
    cases();
    await open();
    const release = gate(secondPage);
    await pickState("fail");
    failCase("c7");
    await emit("flows", "editor");
    expect(document.body.textContent).not.toContain("No use case matches");
    await release();
    expect(shown()).toEqual(["007", "008", "150"]);
  });

  it("does not filter the cases of the run before", async () => {
    cases();
    await open();
    await pickState("fail");
    expect(shown()).toEqual(["008", "150"]);
    const release = gate(secondPage);
    await onlyDrafts();
    failCase("c7");
    failCase("c9");
    await emit("flows", "editor");
    expect(shown()).not.toContain("007");
    expect(shown()).not.toContain("009");
    await release();
    expect(shown()).toEqual(["009", "150"]);
  });

  it.each([
    ["first", (path, url, body) => path === "/api/tools/list_use_cases" && body.limit === 100],
    ["second", secondPage],
  ])("does not filter older or partial cases after a failed %s page", async (_page, when) => {
    cases();
    await open();
    await pickState("fail");
    const release = gate(when);
    await onlyDrafts();
    failing.add("/api/tools/list_use_cases");
    await release();
    failCase("c7");
    failCase("c9");
    await emit("flows", "editor");
    expect(shown()).not.toContain("007");
    expect(shown()).not.toContain("009");
    expect(document.body.textContent).toContain("boom");
  });
});

describe("marks that arrive while the case is in use (R7)", () => {
  async function arrive() {
    passStepB();
    await emit("flows", "editor");
  }
  const press = async (el, key) => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await flush();
  };
  function expectCurrent() {
    expect(states($("#sb-head"))).toEqual(["partial"]);
    expect(states(card("one-b"))).toEqual(["pass"]);
  }

  it.each([
    ["the variant menu", "#sb-variant-trigger", "#sb-variant-menu"],
    ["the More menu", "#sb-more-trigger", "#sb-more-menu"],
  ])("leaves %s open with the focus in it", async (_name, trigger, menu) => {
    await openCaseOne();
    $(trigger).focus();
    await press($(trigger), "Enter");
    $(trigger).click();
    await flush();
    const item = document.activeElement;
    expect($(menu).contains(item)).toBe(true);
    const words = text(item);
    await arrive();
    expect($(menu).dataset.open).toBe("true");
    expect($(menu).contains(document.activeElement)).toBe(true);
    expect(text(document.activeElement)).toBe(words);
    await press(document.activeElement, "Escape");
    expect($(menu).dataset.open).toBe("false");
    expect(document.activeElement.id).toBe(trigger.slice(1));
    expectCurrent();
  });

  it("keeps the focus on Edit", async () => {
    await openCaseOne();
    $("#sb-edit").focus();
    await arrive();
    expect(document.activeElement.id).toBe("sb-edit");
    expectCurrent();
  });

  it.each(["sb-world-close", "sb-world-open"])(
    "keeps the world panel open and the focus on %s",
    async (id) => {
      caseExtra = { constellations: ["reading-circle"] };
      await openCaseOne();
      $("#sb-cell-world").click();
      await flush();
      expect($("#sb-world-panel").hidden).toBe(false);
      $(`#${id}`).focus();
      await arrive();
      expect($("#sb-world-panel").hidden).toBe(false);
      expect(document.activeElement.id).toBe(id);
      expectCurrent();
    },
  );

  it.each(["one-b", "one-late-1"])("keeps the focus on the step card %s", async (id) => {
    await openCaseOne();
    card(id).focus();
    await arrive();
    expect(document.activeElement.dataset.step).toBe(id);
    expectCurrent();
  });

  it.each([".sb-title", '[data-step="one-a"] .sb-action'])(
    "keeps the text selected in %s",
    async (selector) => {
      await openCaseOne();
      window.getSelection().selectAllChildren($(selector));
      const selected = window.getSelection().toString();
      expect(selected).not.toBe("");
      await arrive();
      expect(window.getSelection().toString()).toBe(selected);
      expectCurrent();
    },
  );
});

describe("a change event for the open case", () => {
  /** The case is open with its variant menu, entered by keyboard. */
  async function openWithMenu() {
    await openCaseOne();
    const trigger = $("#sb-variant-trigger");
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    trigger.click();
    await flush();
    calls.length = 0;
  }

  it("reads only the marks when a result was recorded, and leaves the menu as it is", async () => {
    await openWithMenu();
    const item = document.activeElement;
    passStepB();
    await emit("usecases", "validations/one");
    expect(requests("/api/tools/get_use_case")).toHaveLength(0);
    expect(requests("/api/tools/list_use_cases")).toHaveLength(0);
    expect(requests("/api/validation").map((c) => c.query.get("use_case"))).toContain("one");
    expect($("#sb-variant-menu").dataset.open).toBe("true");
    expect(document.activeElement).toBe(item);
    expect(states(card("one-b"))).toEqual(["pass"]);
    expect(states(row("Take a book home"))).toEqual(["partial"]);
  });

  it("loads the case again when the case itself changed", async () => {
    await openWithMenu();
    await emit("usecases", "cases/one");
    expect(requests("/api/tools/get_use_case").map((c) => c.body.id)).toContain("one");
  });
});

describe("a mark filter without the response it needs (R5)", () => {
  /**
   * The one way there: the validation menu is still open when another project takes over (its own was closed elsewhere), and
   * a state picked in it filters a project whose validation was not read yet.
   */
  async function filterTheNextProject() {
    await open();
    filterControl("validation").click();
    await flush();
    projects = { active: "/q", open: [{ root: "/q", name: "next" }], recent: [] };
    sources.at(-1).onmessage({ data: JSON.stringify({ type: "project-closed", root: "/p" }) });
    await flush();
    $('[role="menu"] [data-value="fail"]').click();
    await flush();
  }
  const ofNext = (path, url) =>
    path === "/api/validation" &&
    url.searchParams.get("project") === "/q" &&
    !url.searchParams.has("use_case");
  const noMatch = () => document.body.textContent.includes("No use case matches");

  it("shows that the list is loading until the response is there", async () => {
    const release = gate(ofNext);
    await filterTheNextProject();
    expect($("#uc-list-card .uc-loading-row")).not.toBeNull();
    expect(titlesShown()).toEqual([]);
    expect(noMatch()).toBe(false);
    await release();
    expect($("#uc-list-card .uc-loading-row")).toBeNull();
    expect(titlesShown()).toEqual(["Take a book home"]);
  });

  it("shows the error row when the first read fails, and Retry reads the response again", async () => {
    await open();
    failing.add("/api/validation");
    filterControl("validation").click();
    await flush();
    projects = { active: "/q", open: [{ root: "/q", name: "next" }], recent: [] };
    sources.at(-1).onmessage({ data: JSON.stringify({ type: "project-closed", root: "/p" }) });
    await flush();
    $('[role="menu"] [data-value="fail"]').click();
    await flush();
    expect($("#uc-list-card .uc-error-row")).not.toBeNull();
    expect(titlesShown()).toEqual([]);
    expect(noMatch()).toBe(false);
    failing.clear();
    calls.length = 0;
    $("#uc-list-card .uc-error-row button").click();
    await flush();
    expect(requests("/api/validation").map((c) => c.query.get("project"))).toEqual(["/q"]);
    expect($("#uc-list-card .uc-error-row")).toBeNull();
    expect(titlesShown()).toEqual(["Take a book home"]);
  });
});

/** Something for the marks to change: a row, a filter count, the header and a card. */
async function marksArrive() {
  passStepB();
  await emit("flows", "editor");
}
const filterButtons = () =>
  $$("#uc-list-card .uc-filter-chip-main, #uc-list-card .uc-filter-chip[data-kind='toggle']");
const filterButton = (label) => filterButtons().find((el) => text(el).includes(label));
const FILTERS = [
  "Persona",
  "Constellation",
  "Status",
  "Validation",
  "Tag",
  "Screen",
  "Has variants",
  "Has findings",
];
const escape = async () => {
  document.activeElement.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  await flush();
};
/** No result and no finding anywhere yet. */
function nothingRecorded() {
  for (const id of Object.keys(summaryValidation))
    summaryValidation[id] = { status: "open", counts: { passed: 0, total: 1 } };
  caseValidation = {};
  findings = [];
}

describe("marks arrive in the list (R8)", () => {
  it("keeps every filter button and row, and changes only their chips", async () => {
    await open();
    const buttons = filterButtons();
    const before = rows();
    expect(buttons).toHaveLength(FILTERS.length);
    await marksArrive();
    expect(states(row("Take a book home"))).toEqual(["partial"]);
    filterButtons().forEach((el, i) => expect(el, FILTERS[i]).toBe(buttons[i]));
    rows().forEach((el, i) => expect(el, text(el)).toBe(before[i]));
    expect(rows()).toHaveLength(before.length);
  });

  it.each(FILTERS)("keeps the focus on the filter %s", async (label) => {
    await open();
    const button = filterButton(label);
    button.focus();
    await marksArrive();
    expect(document.activeElement).toBe(button);
    expect(button.isConnected).toBe(true);
  });

  it("leaves the Persona menu open, and Escape returns to its button", async () => {
    await open();
    const button = filterButton("Persona");
    button.focus();
    button.click();
    await flush();
    const menu = $(".uc-menu");
    const item = document.activeElement;
    expect(menu.contains(item)).toBe(true);
    await marksArrive();
    expect(menu.isConnected).toBe(true);
    expect(document.activeElement).toBe(item);
    await escape();
    expect(menu.isConnected).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it("opens the case when marks arrive between press and release on its row", async () => {
    await open();
    const pressed = row("Take a book home");
    pressed.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await marksArrive();
    // A browser clicks only when the row that was pressed is still there at the release.
    expect(pressed.isConnected).toBe(true);
    pressed.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    pressed.click();
    await flush();
    expect($("[data-case]").dataset.case).toBe("one");
  });

  it("keeps the focus on Has findings when it is toggled by keyboard", async () => {
    await open();
    for (const on of ["true", "false"]) {
      const button = filterControl("has-findings");
      button.focus();
      // Space on a button arrives as a click.
      button.click();
      await flush();
      expect(filterControl("has-findings").getAttribute("aria-pressed")).toBe(on);
      expect(document.activeElement).toBe(filterControl("has-findings"));
    }
  });

  it("adds the filters of the first result ever without touching the others", async () => {
    const recorded = { summaries: { ...summaryValidation }, findings };
    nothingRecorded();
    await open();
    const buttons = filterButtons();
    expect(filterButton("Validation")).toBeUndefined();
    expect(filterButton("Has findings")).toBeUndefined();
    const persona = filterButton("Persona");
    persona.focus();
    Object.assign(summaryValidation, recorded.summaries);
    findings = recorded.findings;
    await emit("flows", "editor");
    expect(filterButton("Validation")).toBeDefined();
    expect(filterButton("Has findings")).toBeDefined();
    for (const button of buttons) expect(filterButtons(), text(button)).toContain(button);
    expect(document.activeElement).toBe(persona);
  });

  it("draws nothing when no shown mark changed", async () => {
    await open();
    let mutations = 0;
    const observer = new MutationObserver((records) => (mutations += records.length));
    observer.observe($("#uc-list-card"), { childList: true, subtree: true, attributes: true });
    // Another step passed: the counts move, the state on the row does not.
    summaryValidation.one = { status: "fail", counts: { passed: 2, total: 4 } };
    await emit("flows", "editor");
    observer.disconnect();
    expect(mutations).toBe(0);
  });
});

describe("the open drawer while marks arrive (R9)", () => {
  async function openDrawer() {
    await openCaseOne();
    await drawer("one-b");
    await flush();
    return {
      title: $("#step-drawer .sd-action"),
      frame: $("#step-drawer .sd-media"),
      picture: $("#step-drawer .sd-media").firstElementChild,
      section: section(),
      note: $("#step-drawer .sd-note"),
    };
  }
  const select = (el) => {
    window.getSelection().selectAllChildren(el);
    return window.getSelection().toString();
  };
  const renders = () => calls.filter((c) => c.path.startsWith("/api/render/")).length;
  function expectSamePicture({ title, frame, picture }) {
    expect($("#step-drawer .sd-action")).toBe(title);
    expect($("#step-drawer .sd-media")).toBe(frame);
    expect(frame.firstElementChild).toBe(picture);
  }

  it.each([
    [".sd-note", "note"],
    [".sd-action", "title"],
  ])(
    "is not touched by a result for another step, text selected in %s",
    async (_selector, part) => {
      const before = await openDrawer();
      const selected = select(before[part]);
      const drawn = renders();
      const data = oneValidation();
      data.steps["use_case:one/one-a"] = { status: "fail", last: record("fail") };
      caseValidation.one = data;
      findings = findings.filter((f) => f.id !== "f5");
      await emit("usecases", "validations/one");
      expect(states(card("one-a"))).toEqual(["fail"]);
      expectSamePicture(before);
      expect(section()).toBe(before.section);
      expect($("#step-drawer .sd-note")).toBe(before.note);
      expect(window.getSelection().toString()).toBe(selected);
      expect(renders()).toBe(drawn);
    },
  );

  it("replaces only its own section for a result of this step", async () => {
    const before = await openDrawer();
    const focused = $('#step-drawer [data-sd="next"]');
    focused.focus();
    const selected = select(before.title);
    const scroll = $("#step-drawer .sd-scroll");
    scroll.scrollTop = 40;
    const drawn = renders();
    await marksArrive();
    expect(states(section())).toEqual(["pass"]);
    expectSamePicture(before);
    expect(window.getSelection().toString()).toBe(selected);
    expect(document.activeElement).toBe(focused);
    expect($("#step-drawer .sd-scroll")).toBe(scroll);
    expect(scroll.scrollTop).toBe(40);
    expect(renders()).toBe(drawn);
  });
});

describe("a flow nobody has checked in a case with results (R10)", () => {
  const ids = ["one-a", "one-b", "one-c", "one-late-1"];
  const cards = () => Object.fromEntries(ids.map((id) => [id, states(card(id))]));
  const open4 = () => Object.fromEntries(ids.map((id) => [id, ["open"]]));

  it("says Not validated on every card of such a variant, and counts them", async () => {
    await openCaseOne();
    $("#sb-variant-trigger").click();
    await flush();
    $$('#sb-variant-menu [role="menuitemradio"]')
      .find((el) => text(el).includes("No human"))
      .click();
    await flush();
    expect(cards()).toEqual(open4());
    expect(text(card("one-b"))).toContain("Not validated");
    expect(text($("[data-validation-summary]"))).toBe("In the app: 4 not validated");
    expect(states($("#sb-head"))).toEqual(["fail"]);
  });

  it("does the same on the base flow when only a variant was checked", async () => {
    caseValidation.one = {
      ...emptyCase("one"),
      status: "fail",
      steps: {
        ...emptyCase("one").steps,
        "use_case:one#agent/one-a": { status: "fail", last: record("fail") },
      },
    };
    await openCaseOne();
    expect(cards()).toEqual(open4());
    expect(text($("[data-validation-summary]"))).toBe("In the app: 4 not validated");
  });
});

/** An agent records a result: for step b (with it the counts of the case) or only for the branch step. */
const ARRIVALS = {
  "this step": () => passStepB(),
  "another step": () => {
    const data = oneValidation();
    data.counts = { passed: 2, total: 4 };
    data.steps["use_case:one/one-late-1"] = { status: "pass", last: record("pass") };
    caseValidation.one = data;
    summaryValidation.one = { status: "fail", counts: data.counts };
  },
};
async function arrival(kind) {
  ARRIVALS[kind]();
  await emit("flows", "editor");
}
const findingsChip = () => $('[data-action="open-findings"]');
const chipOf = (id) => $("[data-validation]", card(id));
/** What a press can start on. */
const pressable = () => {
  const button = findingsChip();
  return [
    ...$$("[data-step]"),
    ...$$("[data-step] [data-validation]"),
    ...$$("[data-step] [data-validation] *"),
    $("#sb-head [data-validation]"),
    button,
    ...$$("*", button),
    $("[data-validation-summary]"),
  ];
};

describe("a press across an arrival in the storyboard (R11)", () => {
  it.each(Object.keys(ARRIVALS))(
    "keeps cards, chips, the header and the findings button when a result for %s arrives",
    async (kind) => {
      await openCaseOne();
      const before = pressable();
      await arrival(kind);
      expect(states(card(kind === "this step" ? "one-b" : "one-late-1"))).toEqual(["pass"]);
      const gone = before.filter((el) => !el.isConnected);
      // A finding that is resolved takes its own count along, nothing else goes.
      const kept = gone.filter((el) => !el.closest('[data-severity-count="inconsistency"]'));
      expect(kept.map((el) => el.outerHTML)).toEqual([]);
    },
  );

  it("changes the number of the findings button in place", async () => {
    await openCaseOne();
    const before = pressable();
    const words = text(findingsChip());
    findings = [...findings, finding("f7", "gap", ["use_case:one"])];
    await emit("flows", "editor");
    expect(text(findingsChip())).not.toBe(words);
    expect(before.filter((el) => !el.isConnected).map((el) => el.outerHTML)).toEqual([]);
  });

  const pressAcross = async (pressed, kind) => {
    pressed.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await arrival(kind);
    // A browser clicks only when what was pressed is still there at the release.
    expect(pressed.isConnected).toBe(true);
    pressed.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    pressed.click();
    await flush();
  };

  it.each([
    ["one-a", "this step"],
    ["one-a", "another step"],
    ["one-b", "this step"],
    ["one-b", "another step"],
  ])(
    "opens step %s on its chip when a result for %s arrives during the press",
    async (id, kind) => {
      await openCaseOne();
      await pressAcross(chipOf(id), kind);
      expect(section()).not.toBeNull();
    },
  );

  it.each(Object.keys(ARRIVALS))(
    "opens Analysis on the words of the findings button when a result for %s arrives during the press",
    async (kind) => {
      await openCaseOne();
      const words = $$("*", findingsChip()).findLast((el) => text(el) !== "") ?? findingsChip();
      await pressAcross(words, kind);
      expect(location.hash).toMatch(/^#\/analysis\/findings\?.*one/);
    },
  );
});

describe("the avatar of an agent on a list row (R12)", () => {
  const agent = { id: "b1", name: "ux", client: "Claude Code" };
  let tick = 0;
  const call = async (target, over = {}) => {
    sources.at(-1).onmessage({
      data: JSON.stringify({
        type: "activity",
        tool: "get_use_case",
        kind: "read",
        target,
        nodes: [],
        ok: true,
        at: Date.now() + tick++,
        agent,
        ...over,
      }),
    });
    await flush();
  };
  const onTwo = (over) => call({ kind: "use_case", name: "two" }, over);
  const entry = () => $(".agent-entry", row("Hold a copy"));
  const scroll = async () => {
    $('#uc-list-card [role="tree"]').dispatchEvent(new Event("scroll"));
    await flush();
  };
  const describedBy = (id) => $$(`[aria-describedby~="${id}"]`);
  function expectOne(first) {
    expect(entry()).toBe(first);
    expect($$("#uc-list-card .agent-entry")).toEqual([first]);
    const id = `${first.id}-desc`;
    expect($$(`[id="${id}"]`)).toHaveLength(1);
    expect($$('[id^="agent-entry-"][id$="-desc"]')).toHaveLength(1);
    const hosts = describedBy(id);
    expect(hosts).toHaveLength(1);
    expect(hosts[0].closest('[role="treeitem"]')).toBe(row("Hold a copy"));
  }

  it("stays one element with one description through arrivals and scrolls", async () => {
    await open();
    await onTwo();
    const first = entry();
    expect(first).not.toBeNull();
    for (const passed of [1, 2, 3, 4]) {
      summaryValidation.two = {
        status: passed % 2 ? "fail" : "partial",
        counts: { passed, total: 5 },
      };
      summaryValidation.three = {
        status: passed % 2 ? "fail" : "open",
        counts: { passed, total: 5 },
      };
      await emit("flows", "editor");
      expectOne(first);
      await scroll();
      expectOne(first);
    }
  });

  it("names the current text after the agent starts writing", async () => {
    await open();
    await onTwo();
    const first = entry();
    await scroll();
    await onTwo({ tool: "set_use_cases", kind: "write" });
    await scroll();
    expectOne(first);
    expect(document.getElementById(`${first.id}-desc`).textContent).toMatch(/^ux is writing/);
  });

  it.each([
    [
      "the agent leaves for a screen",
      () => call({ kind: "screen", name: "editor" }, { tool: "get_screen" }),
    ],
    [
      "a result takes the row out of the filtered list",
      async () => {
        summaryValidation.two = { status: "pass", counts: { passed: 2, total: 2 } };
        await emit("flows", "editor");
        await vi.waitFor(() => expect(row("Hold a copy")).toBeUndefined(), { timeout: 5000 });
      },
    ],
  ])("takes its description along when %s", async (_name, leave) => {
    await open();
    await pickState("partial");
    await onTwo();
    const id = `${entry().id}-desc`;
    await scroll();
    await leave();
    await scroll();
    expect($$(`[id="${id}"]`)).toHaveLength(0);
    expect(describedBy(id)).toHaveLength(0);
    expect($$("#uc-list-card .agent-entry")).toHaveLength(0);
  });
});

describe("live updates", () => {
  it("shows a new result without moving focus, selection or the drawer", async () => {
    await open();
    row("Take a book home").click();
    await flush();
    await drawer("one-b");
    const focused = $('#step-drawer [data-sd="next"]');
    focused.focus();
    caseValidation.one.steps["use_case:one/one-b"] = { status: "pass", last: record("pass") };
    summaryValidation.one = { status: "partial", counts: { passed: 2, total: 4 } };
    calls.length = 0;
    await emit("usecases", "validations/one");
    expect(states(card("one-b"))).toEqual(["pass"]);
    expect(states(section())).toEqual(["pass"]);
    expect(states(row("Take a book home"))).toEqual(["partial"]);
    expect(document.activeElement.dataset.sd).toBe("next");
    expect(card("one-b").classList.contains("is-selected")).toBe(true);
    const summary = requests("/api/validation").find((c) => !c.query.get("use_case"));
    expect(summary.headers.get("if-none-match")).toBe('"v1"');
  });

  it.each(["usecases", "flows", "screen", "design-system"])(
    "refetches the findings on a %s change",
    async (kind) => {
      await open();
      findings = findings.filter((f) => f.id !== "f4");
      await emit(kind, "editor");
      expect(severities(row("Take a book home"))).toEqual(["gap", "hint"]);
    },
  );
});
