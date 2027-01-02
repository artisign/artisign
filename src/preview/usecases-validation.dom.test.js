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

const steps = (id) => [
  { id: `${id}-a`, actor: "dana", action: "Takes a book", target: { screen: "editor" } },
  { id: `${id}-b`, actor: "system", action: "Notes the loan", target: { screen: "picker" } },
  { id: `${id}-c`, actor: "dana", action: "Brings it back" },
];
const branches = (id) => [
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
    const json = (value, status = 200) => ({
      ok: status === 200,
      status,
      statusText: "",
      headers: new Headers({ etag: '"v1"' }),
      json: async () => value,
      text: async () => "",
    });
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
    if (path === "/api/projects")
      return json({ active: "/p", open: [{ root: "/p", name: "demo" }], recent: [] });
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

beforeEach(() => {
  memory.clear();
  vi.resetModules();
  history.replaceState(null, "", location.pathname);
  installDialogStubs();
  document.body.innerHTML = bodyHtml;
  calls = [];
  sources = [];
  failing = new Set();
  hold = undefined;
  reset();
  stubPopovers();
  stubDaemon();
});
afterEach(() => {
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
    await openOne();
    const box = await drawer("one-c");
    expect(states(box)).toEqual(["stale"]);
    expect(text(box)).toContain("The step and the screen");
    expect(text(box)).toContain("were changed after this check.");
    expect(text(box)).toContain("It had passed.");
    expect(text(box)).toContain("Looked fine.");
    expect(text(box)).toContain("library-agent");
    expect(text(box)).not.toContain("Passed");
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
