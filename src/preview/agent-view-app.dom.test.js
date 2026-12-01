// @vitest-environment jsdom
//
// CHR-1345 end to end through app.js (real index.html, stubbed daemon): an agent that works on the open mockup, in the Use Cases view or in the Design System view hangs at the element it touches, inside that view; one that works on something the view does not show hangs on the entry that leads there (CHR-1343); one place per agent, and nothing moves the view. Geometry is all zero in jsdom: the arithmetic is tested in agent-anchors.test.js and agent-view-anchors.dom.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { IDLE_AFTER_MS } from "./agent-bar.js";
import { FADE_MS } from "./agent-presence.js";
import { rawUseCase, personas, dimensions, objects, baseBundle, variantBundle } from "./usecases.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const MOCKUPS = [
  { name: "orders", title: "Orders", tags: [], variants: [{ id: "a", title: "Table" }, { id: "b", title: "Cards" }] },
  { name: "nav", title: "Nav", tags: [], variants: [{ id: "a", title: "A" }] },
];
let sources;
let useCaseReads;

const memoryStorage = new Map();
const storageStub = {
  getItem: (k) => memoryStorage.get(k) ?? null,
  setItem: (k, v) => void memoryStorage.set(k, String(v)),
  removeItem: (k) => void memoryStorage.delete(k),
  get length() { return memoryStorage.size; },
  key: (i) => [...memoryStorage.keys()][i] ?? null,
  clear: () => memoryStorage.clear(),
};

function stubDaemon() {
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  sources = [];
  useCaseReads = [];
  vi.stubGlobal("EventSource", class { constructor() { sources.push(this); } close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (v) => v });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const body = init?.body ? JSON.parse(init.body) : null;
    const json = (value) => ({ ok: true, status: 200, json: async () => structuredClone(value), text: async () => "" });
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "p" }], recent: [] });
    if (path === "/api/screens") return json({ screens: [{ name: "a", tags: [], notes: "" }] });
    if (path === "/api/mockups") return json({ mockups: MOCKUPS });
    if (path === "/api/design-system") return json({ token_values: [{ path: "color.accent", value: "#2f4be0" }], component_definitions: [{ name: "dialog", variants: [{ name: "default", rendered_html: "<div></div>" }] }], pattern_definitions: [] });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") return json({ comments: [], threads: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path === "/api/tools/list_use_cases") {
      const all = [{ id: "map-step", title: rawUseCase.title, group: "alpha", status: "ready", steps: 3 }];
      return json({ total: 1, use_cases: body.group || body.limit !== 1 ? all : [], counts: { use_cases: 1, personas: personas.length, dimensions: dimensions.length, data_objects: objects.length }, facets: { status: {}, group: { alpha: 1 }, tag: {}, persona: {} }, personas, dimensions, data_objects: objects });
    }
    if (path === "/api/tools/get_use_case") {
      useCaseReads.push(body);
      return json(body.variant ? variantBundle : baseBundle);
    }
    if (path === "/api/tools/suggest_use_case_variants") return json({ suggestions: [] });
    if (path === "/api/use-case") return json({ use_case: rawUseCase });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => '<div id="root"><p id="card">A</p></div>' };
    return json({});
  });
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const emit = (event) => sources.at(-1).onmessage({ data: JSON.stringify(event) });
let tick = 0;
const UX = { id: "b1", name: "ux", client: "Claude Code" };
const BUILDER = { id: "b2", name: "builder", client: "Claude Code" };
const PM = { id: "b3", name: "pm", client: "Claude Code" };
const call = (agent, tool, kind, target, nodes = [], over = {}) => emit({ type: "activity", tool, kind, target, nodes, ok: true, at: Date.now() + tick++, ...(agent ? { agent } : {}), ...over });
const mockupCall = (agent, variant, nodes = [], tool = "patch_html", over = {}) => call(agent, tool, "write", { kind: "mockup", name: "orders", variant }, nodes, over);
const inLayer = (layer) => $$(`#${layer} .agent-presence`).filter((g) => g.dataset.fade !== "out");
const labels = (groups) => groups.map((g) => g.getAttribute("aria-label"));
const entries = () => $$(".agent-entry").map((e) => [e.dataset.mode, e.parentElement, $(`#${e.id}-desc`).textContent]);
const tab = (view) => $(`.view-tab[data-view="${view}"]`);

function loadFrame() {
  const frame = $("#screen-frame");
  frame.contentDocument.body.innerHTML = '<div id="root"><p id="btn-a">A</p></div>';
  frame.dispatchEvent(new Event("load"));
}
async function boot() {
  localStorage.setItem("artisign.last-screen:/p", "a");
  await import("./app.js");
  await flush();
  loadFrame();
  await flush();
}
async function openMockup() {
  await boot();
  $("#nav-tab-mockups").click();
  await flush();
  $('button[data-mockup-name="orders"]').click();
  await flush();
  for (const frame of $$(".mockup-column-frame")) {
    frame.contentDocument.body.innerHTML = '<div id="root"><p id="card">A</p></div>';
    frame.dispatchEvent(new Event("load"));
  }
  await flush();
}
async function openDesignSystem() {
  await boot();
  tab("design-system").click();
  await flush();
}
async function openUseCase() {
  await boot();
  tab("usecases").click();
  await flush();
  await flush();
}

let documentListeners = [];
// An app of an earlier test keeps its timers (an avatar's badge running out re-draws the entries); they belong to a document that is gone, so they are cleared with the test.
let timers = [];
const nativeSetTimeout = globalThis.setTimeout;
const nativeAddEventListener = document.addEventListener.bind(document);
beforeEach(() => {
  memoryStorage.clear();
  vi.resetModules();
  history.replaceState(null, "", location.pathname);
  document.body.innerHTML = bodyHtml;
  documentListeners = [];
  document.addEventListener = (type, fn, opts) => {
    documentListeners.push([type, fn, opts]);
    nativeAddEventListener(type, fn, opts);
  };
  timers = [];
  vi.stubGlobal("setTimeout", (fn, ms, ...args) => {
    const id = nativeSetTimeout(fn, ms, ...args);
    if (ms > 0) timers.push(id);
    return id;
  });
  stubDaemon();
});
afterEach(() => {
  for (const id of timers) clearTimeout(id);
  for (const [type, fn, opts] of documentListeners) document.removeEventListener(type, fn, opts);
  document.addEventListener = nativeAddEventListener;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the open mockup", () => {
  it("an agent that touches a node of a variant hangs at it inside that variant's column, with the node's outline, and nowhere else", async () => {
    await openMockup();
    mockupCall(UX, "b", ["mockup:orders#b.card"]);
    const [group] = inLayer("mockup-agent-layer");
    expect(group.getAttribute("aria-label")).toBe("ux is writing card in variant B of orders");
    expect(group.querySelector(".agent-flag").textContent).toBe("ux");
    expect($("#mockup-agent-clip").hidden).toBe(false);
    expect($$("#mockup-agent-outlines .agent-outline").map((o) => o.dataset.kind)).toEqual(["write"]);
    expect(entries()).toHaveLength(0);
    expect(inLayer("agent-layer")).toHaveLength(0); // not on the screen canvas
  });

  it("a write of the whole variant sits on the variant frame's top edge", async () => {
    await openMockup();
    mockupCall(UX, "a", [], "write_mockup");
    expect(labels(inLayer("mockup-agent-layer"))).toEqual(["ux is writing variant A of orders"]);
    expect($$("#mockup-agent-outlines .agent-outline")).toHaveLength(0);
  });

  it("two agents on one node are one stack; a third place of the same agent replaces its old one", async () => {
    await openMockup();
    mockupCall(UX, "b", ["mockup:orders#b.card"]);
    call(BUILDER, "get_node", "read", { kind: "mockup", name: "orders", variant: "b" }, ["mockup:orders#b.card"]);
    expect(labels(inLayer("mockup-agent-layer"))).toEqual(["2 agents on card in variant B of orders: builder reading and ux writing"]);
    mockupCall(UX, "a", [], "write_mockup");
    expect(labels(inLayer("mockup-agent-layer")).sort()).toEqual(["builder is reading card in variant B of orders", "ux is writing variant A of orders"]);
  });

  it("another mockup hangs on its list row, a variant the mockup does not have on the mockup's row: the entry point leads there", async () => {
    await openMockup();
    call(BUILDER, "get_mockup", "read", { kind: "mockup", name: "nav" });
    mockupCall(UX, "zz", [], "write_mockup");
    expect(inLayer("mockup-agent-layer")).toHaveLength(0);
    const rows = entries().map(([mode, host, label]) => [mode, host.querySelector("[data-mockup-name]")?.dataset.mockupName, label]);
    expect(rows.sort((x, y) => x[1].localeCompare(y[1]))).toEqual([
      ["row", "nav", "builder is reading mockup nav"],
      ["row", "orders", "ux is writing mockup orders"],
    ]);
  });

  it("leaving the view takes the avatars off; the agent is under the Screens tab", async () => {
    await openMockup();
    mockupCall(UX, "b", ["mockup:orders#b.card"]);
    tab("design-system").click();
    await flush();
    expect(inLayer("mockup-agent-layer")).toHaveLength(0);
    expect($("#mockup-agent-clip").hidden).toBe(true);
    expect(entries().map(([mode, host]) => [mode, host])).toEqual([["under", tab("screens").querySelector(".view-tab-label")]]);
  });

  it("an idle agent leaves the column", async () => {
    await openMockup();
    mockupCall(UX, "b", ["mockup:orders#b.card"], "patch_html", { at: Date.now() - IDLE_AFTER_MS + 250 });
    expect(inLayer("mockup-agent-layer")).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 250 + FADE_MS + 120));
    expect($$("#mockup-agent-layer .agent-presence")).toHaveLength(0);
    expect($$("#mockup-agent-outlines .agent-outline")).toHaveLength(0);
  });
});

describe("the Design System view", () => {
  it("a component hangs at its entry with its outline; a call on the tokens on the Tokens card's top edge", async () => {
    await openDesignSystem();
    call(UX, "patch_html", "write", { kind: "component", name: "dialog", variant: "default" }, ["component:dialog#default.root"]);
    call(BUILDER, "get_design_system", "read", null);
    expect(labels(inLayer("design-system-agent-layer")).sort()).toEqual(["builder is reading the design system tokens", "ux is writing the component dialog"]);
    expect($$("#design-system-agent-outlines .agent-outline").map((o) => o.dataset.kind)).toEqual(["write"]);
    expect(entries()).toHaveLength(0);
  });

  it("an entry the view does not list falls through to the Design System tab", async () => {
    await openDesignSystem();
    call(UX, "get_node", "read", { kind: "component", name: "ghost" });
    expect(inLayer("design-system-agent-layer")).toHaveLength(0);
    expect(entries().map(([mode, host]) => [mode, host])).toEqual([["under", tab("design-system").querySelector(".view-tab-label")]]);
  });

  it("the other views carry no avatar of it; coming back draws it again", async () => {
    await openDesignSystem();
    call(UX, "get_node", "read", { kind: "component", name: "dialog" });
    tab("screens").click();
    await flush();
    expect(inLayer("design-system-agent-layer")).toHaveLength(0);
    expect($("#design-system-agent-clip").hidden).toBe(true);
    tab("design-system").click();
    await flush();
    expect(labels(inLayer("design-system-agent-layer"))).toEqual(["ux is reading the component dialog"]);
  });
});

describe("the Use Cases view", () => {
  it("a use case hangs at the open case's header with an outline (the events name no step), a persona and a data object after their lines without a name flag", async () => {
    await openUseCase();
    expect($("#sb-head")).not.toBeNull();
    call(UX, "get_use_case", "read", { kind: "use_case", name: "map-step" });
    call(BUILDER, "list_use_cases", "read", { kind: "persona", name: "dana" });
    call(PM, "set_use_cases", "write", { kind: "data_object", name: "mapping" });
    const groups = inLayer("usecases-agent-layer");
    expect(labels(groups).sort()).toEqual(["builder is reading the persona dana", "pm is writing the data object mapping", "ux is reading use case map-step"]);
    expect(groups.map((g) => g.querySelector(".agent-flag") !== null).sort()).toEqual([false, false, true]);
    expect($$("#usecases-agent-outlines .agent-outline").map((o) => o.dataset.kind)).toEqual(["read"]);
    expect(entries()).toHaveLength(0);
  });

  it("a persona the open case does not show hangs under its sub-view tab, not in the view", async () => {
    await openUseCase();
    call(UX, "get_use_case", "read", { kind: "persona", name: "nobody" });
    expect(inLayer("usecases-agent-layer")).toHaveLength(0);
    expect(entries().map(([mode, host]) => [mode, host.id])).toEqual([["under", "uc-view-tab-personas"]]);
  });

  it("a persona the case shows but whose line is not drawn falls through to its sub-view tab", async () => {
    await openUseCase();
    $$(".sb-person").forEach((el) => el.remove());
    call(UX, "get_use_case", "read", { kind: "persona", name: "dana" });
    expect(inLayer("usecases-agent-layer")).toHaveLength(0);
    expect(entries().map(([mode, host]) => [mode, host.id])).toEqual([["under", "uc-view-tab-personas"]]);
  });

  it("on the Personas page a persona hangs on its card", async () => {
    await openUseCase();
    $("#uc-view-tab-personas").click();
    await flush();
    call(UX, "get_use_case", "read", { kind: "persona", name: "dana" });
    expect(labels(inLayer("usecases-agent-layer"))).toEqual(["ux is reading the persona dana"]);
    expect(entries()).toHaveLength(0);
  });
});

describe("the panes of the open use case (CHR-1349)", () => {
  it("a write that names panes outlines each and puts one avatar at the first, on the pane itself", async () => {
    await openUseCase();
    call(UX, "set_use_cases", "write", { kind: "use_case", name: "map-step" }, ["use_case:map-step.step:pick", "use_case:map-step.goal", "use_case:map-step.step:tap"]);
    expect(labels(inLayer("usecases-agent-layer"))).toEqual(["ux is writing step pick of use case map-step"]);
    expect($$("#usecases-agent-outlines .agent-outline").map((o) => o.dataset.kind)).toEqual(["write", "write", "write"]);
    expect(entries()).toHaveLength(0);
  });

  it("a write of several items sits on the open case's panes; the ones the view does not show are left out", async () => {
    await openUseCase();
    call(UX, "set_use_cases", "write", null, ["use_case:map-step.who", "use_case:map-step.inputs", "use_case:map-step.outputs", "use_case:map-step.step:ghost", "use_case:other.header", "persona:dana"]);
    expect(labels(inLayer("usecases-agent-layer"))).toEqual(["ux is writing who of use case map-step"]);
    expect($$("#usecases-agent-outlines .agent-outline")).toHaveLength(3); // Who, the header line (inputs) and Produces
  });

  it("a read of the case sits on the case header, as does a call on the use cases in general; generate_personas has a place now", async () => {
    await openUseCase();
    call(UX, "get_use_case", "read", { kind: "use_case", name: "map-step" });
    call(BUILDER, "generate_personas", "write", null);
    expect(labels(inLayer("usecases-agent-layer")).sort()).toEqual(["builder is writing the open use case", "ux is reading use case map-step"].sort());
  });

  it("a broad call on a pool page hangs under the Use Cases tab; an unnamed agent is placed like a named one", async () => {
    await openUseCase();
    $("#uc-view-tab-personas").click();
    await flush();
    call(null, "list_use_cases", "read", null);
    call(UX, "generate_personas", "write", null);
    expect(inLayer("usecases-agent-layer")).toHaveLength(0);
    expect(entries().map(([mode, host]) => [mode, host])).toEqual([["under", tab("usecases").querySelector(".view-tab-label")]]);
    expect(entries()[0][2]).toMatch(/2 agents/);
  });
});

describe("follow in the Use Cases view (CHR-1349)", () => {
  const follow = async () => {
    $("#follow-switch").click();
    await flush();
  };
  const view = () => $(".view-tab[aria-pressed=true]").dataset.view;

  it("a use case opens in the Use Cases view, with its variant", async () => {
    await boot();
    await follow();
    expect(view()).toBe("screens");
    call(UX, "get_use_case", "read", { kind: "use_case", name: "map-step", variant: "agent" });
    await flush();
    await flush();
    expect(view()).toBe("usecases");
    expect($("#sb-head")).not.toBeNull();
    expect(useCaseReads.some((body) => body.id === "map-step" && body.variant === "agent")).toBe(true);
  });

  it("a persona or data object opens its pool page", async () => {
    await boot();
    await follow();
    call(UX, "set_use_cases", "write", { kind: "persona", name: "dana" });
    await flush();
    await flush();
    expect(view()).toBe("usecases");
    expect($(".uc-view-tab[aria-selected=true]").dataset.view).toBe("personas");
    await new Promise((r) => setTimeout(r, 350)); // the throttle window
    call(UX, "set_use_cases", "write", { kind: "data_object", name: "mapping" });
    await flush();
    expect($(".uc-view-tab[aria-selected=true]").dataset.view).toBe("objects");
  });

  it("a call on the use cases in general shows the view; a human navigation pauses follow", async () => {
    await boot();
    await follow();
    call(UX, "list_use_cases", "read", null);
    await flush();
    await flush();
    expect(view()).toBe("usecases");
    tab("screens").click();
    await flush();
    expect($("#agent-follow-paused-row").hidden).toBe(false);
    await new Promise((r) => setTimeout(r, 350));
    call(UX, "generate_personas", "write", null);
    await flush();
    expect(view()).toBe("screens");
  });

  it("does nothing while follow is off", async () => {
    await boot();
    call(UX, "get_use_case", "read", { kind: "use_case", name: "map-step" });
    await flush();
    expect(view()).toBe("screens");
  });

  it("a removal never navigates", async () => {
    await boot();
    await follow();
    call(UX, "delete_entity", "write", { kind: "use_case", name: "map-step" });
    await flush();
    expect(view()).toBe("screens");
  });
});

describe("variants in pane refs (CHR-1349 review)", () => {
  it("a pane of another variant is not outlined on the base flow: the call falls back to the case header", async () => {
    await openUseCase();
    call(UX, "set_use_cases", "write", { kind: "use_case", name: "map-step" }, ["use_case:map-step#agent.step:pick", "use_case:map-step#agent.goal"]);
    expect(labels(inLayer("usecases-agent-layer"))).toEqual(["ux is writing use case map-step"]);
    expect($$("#usecases-agent-outlines .agent-outline")).toHaveLength(1); // the header, not the two panes
    call(UX, "set_use_cases", "write", { kind: "use_case", name: "map-step" }, ["use_case:map-step.step:pick"]);
    expect(labels(inLayer("usecases-agent-layer"))).toEqual(["ux is writing step pick of use case map-step"]);
  });

  // Waits for a condition instead of a fixed time: a slow runner takes as long as it takes.
  const until = async (check) => {
    for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(check()).toBe(true);
  };
  const sayings = () => labels(inLayer("usecases-agent-layer"));
  const write = (...nodes) => call(UX, "set_use_cases", "write", { kind: "use_case", name: "map-step" }, nodes);

  async function followToVariant() {
    await boot();
    $("#follow-switch").click();
    await flush();
    write("use_case:map-step#agent.step:pick");
    await until(() => sayings().join() === "ux is writing step pick of use case map-step");
    expect(useCaseReads.some((body) => body.id === "map-step" && body.variant === "agent")).toBe(true);
  }

  it("follow opens the variant its panes name and outlines the step there; another step of it stays on the variant", async () => {
    await followToVariant();
    const reads = useCaseReads.length;
    write("use_case:map-step#agent.step:time");
    await until(() => sayings().join() === "ux is writing step time of use case map-step");
    expect(useCaseReads.length).toBe(reads); // already on that variant: no reload
  });

  it("a base pane is not the variant's: with the variant open (follow off) it falls back to the case header", async () => {
    await followToVariant();
    $("#follow-switch").click(); // off: nothing navigates, only the avatar is placed
    await flush();
    write("use_case:map-step.step:tap");
    await until(() => sayings().join() === "ux is writing use case map-step");
  });
});
