// @vitest-environment jsdom
//
// The step drawer inside the whole app (CHR-1303): a click on a step card opens it in the right slot, Previous / Next walk the flow
// across a branch and the selected card follows, the keyboard (arrows, Escape), pin across cases, the Agent bar folding and unfolding,
// the slot shared with the Coverage panel, and the stale mapping's two writes.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import html from "./index.html?raw";
import { rawUseCase, personas, dimensions, objects, baseBundle } from "./usecases.test-helper.js";
import { installDialogStubs } from "./dialog-stub.test-helper.js";

const bodyHtml = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf('<script type="module"'));
const memory = new Map();
const storageStub = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => void memory.set(k, String(v)), removeItem: (k) => void memory.delete(k), get length() { return memory.size; }, key: (i) => [...memory.keys()][i] ?? null, clear: () => memory.clear() };

const flow = (id, extra = {}) => ({
  ...baseBundle.use_case,
  id,
  title: `Case ${id}`,
  variants: undefined,
  steps: [
    { id: `${id}-a`, actor: "dana", action: "Taps the step", target: { screen: "editor", node: "btn-map" }, data: [{ object: "mapping", before: { status: "draft" }, after: { status: "ready" } }] },
    { id: `${id}-b`, actor: "system", action: "Picks Pablo", target: { screen: "picker" } },
    { id: `${id}-c`, actor: "dana", action: "Dex gets a push" },
  ],
  branches: [{ id: "late", title: "Pablo is late", from: `${id}-b`, steps: [{ id: `${id}-late-1`, actor: "system", action: "Asks again", target: { screen: "picker" } }], rejoin: `${id}-c` }],
  ...extra,
});
const bundleFor = (id, extra) => ({ ...baseBundle, use_case: flow(id, extra), screens: [{ screen: "editor", exists: true, mappings: [{ step: `${id}-a`, scope: "element", node: { id: "btn-map", tag: "div", text: "14" } }] }, { screen: "picker", exists: true, mappings: [{ step: `${id}-b`, scope: "screen" }, { step: `${id}-late-1`, scope: "screen" }] }] });

let bundles;
let calls;

function stubDaemon() {
  vi.stubGlobal("localStorage", storageStub);
  Object.defineProperty(window, "localStorage", { configurable: true, value: storageStub });
  vi.stubGlobal("EventSource", class { close() {} });
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ path, body });
    const json = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => "" });
    if (path === "/api/projects") return json({ active: "/p", open: [{ root: "/p", name: "demo" }], recent: [] });
    if (path === "/api/screens") return json({ screens: [{ name: "editor", tags: [], notes: "" }] });
    if (path === "/api/board-state") return json({ filter: null, pinned: [], expanded: [] });
    if (path === "/api/mockups") return json({ mockups: [] });
    if (path === "/api/tags") return json({ tags: [] });
    if (path === "/api/flows") return json({ flows: [] });
    if (path === "/api/comments") return json({ comments: [] });
    if (path === "/api/tools/get_screen") return json({ nodes: [] });
    if (path.startsWith("/api/render/")) return { ok: true, status: 200, text: async () => "<main></main>" };
    if (path === "/api/tools/list_use_cases") {
      if (body?.screen) return json({ total: 0, use_cases: [] });
      const items = [...bundles.values()].map((b) => ({ id: b.use_case.id, title: b.use_case.title, group: b.use_case.group, status: b.use_case.status, steps: b.use_case.steps.length, variants: 0 }));
      return json({ total: items.length, use_cases: items, counts: { use_cases: items.length, personas: personas.length, dimensions: dimensions.length, data_objects: objects.length }, personas, dimensions, data_objects: objects });
    }
    if (path === "/api/tools/get_use_case") return json(bundles.get(body.id));
    if (path === "/api/use-case") return json({ use_case: { ...rawUseCase, id: body?.id ?? "one", steps: bundles.get(body?.id ?? "one")?.use_case.steps ?? [] } });
    if (path === "/api/tools/suggest_use_case_variants") return json({ coverage: [] });
    if (path === "/api/world") return json({ entities: [], relationship_types: [], constellations: [] });
    return json({});
  });
}

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const card = (id) => $(`[data-step="${id}"]`);
const selected = () => $$(".sb [data-step].is-selected").map((c) => c.dataset.step);
const pos = () => $("#sd-pos")?.textContent;
const openTab = async () => {
  $('[data-view="usecases"]').click();
  await flush();
};
const key = (name, target = document.activeElement ?? document.body) => target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
const coverageTool = () => $("#coverage-tool-toggle");

beforeEach(() => {
  memory.clear();
  vi.resetModules();
  history.replaceState(null, "", location.pathname); // the Use Cases route of an earlier test must not open the tab (CHR-1327)
  installDialogStubs();
  document.body.innerHTML = bodyHtml;
  calls = [];
  bundles = new Map([["one", bundleFor("one")], ["two", bundleFor("two")]]);
  stubDaemon();
});
afterEach(() => vi.unstubAllGlobals());

async function openDrawer(step = "one-a") {
  await import("./app.js");
  await flush();
  await openTab();
  card(step).click();
  await flush();
}

describe("opening", () => {
  it("a click on a step card opens the drawer in the right slot, selects the card and folds the Agent bar to its head", async () => {
    await openDrawer("one-b");
    expect($("#tool-panel").hidden).toBe(false);
    expect($("#tool-panel").dataset.panel).toBe("drawer");
    expect($("#step-drawer-panel").hidden).toBe(false);
    expect($("#coverage-panel").hidden).toBe(true);
    expect($("dialog#step-drawer").hasAttribute("open")).toBe(true);
    expect(pos()).toBe("Step 2 of 3");
    expect(selected()).toEqual(["one-b"]);
    expect($("#agent-bar").dataset.collapsed).toBe("true");
    expect($("#app").dataset.panel).toBe("drawer");
  });

  it("Enter on a focused card opens it too, and clicking the selected card again closes the drawer", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    card("one-a").focus();
    card("one-a").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await flush();
    expect(pos()).toBe("Step 1 of 3");
    card("one-a").click();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
    expect(selected()).toEqual([]);
  });

  it("the drawer draws the step's screen, sections and the Open screen button", async () => {
    await openDrawer("one-a");
    expect($("#step-drawer .sb-shot")).not.toBeNull();
    expect($("#sd-state-h").textContent).toBe("State when this step runs");
    expect($("#sd-change-h").textContent).toBe("Data change");
    expect($("#sd-io-h").textContent).toBe("Inputs and outputs of the case");
    expect($('#step-drawer [data-sd="open"]')).not.toBeNull();
  });
});

describe("Previous / Next", () => {
  it("walk the flow across the branch and the selected card follows", async () => {
    await openDrawer("one-a");
    const order = [];
    for (let i = 0; i < 5; i++) {
      order.push(selected()[0]);
      $('#step-drawer [data-sd="next"]').click();
      await flush();
    }
    expect(order.slice(0, 4)).toEqual(["one-a", "one-b", "one-late-1", "one-c"]);
    expect(selected()).toEqual(["one-c"]);
    expect($('#step-drawer [data-sd="next"]').disabled).toBe(true);
    $('#step-drawer [data-sd="prev"]').click();
    await flush();
    expect(selected()).toEqual(["one-late-1"]);
    expect(pos()).toBe("Branch 2A, step 1 of 1");
  });

  it("the arrow keys walk the flow from a card and from inside the drawer", async () => {
    await openDrawer("one-a");
    card("one-a").focus();
    key("ArrowRight");
    await flush();
    expect(selected()).toEqual(["one-b"]);
    $('#step-drawer [data-sd="pin"]').focus();
    key("ArrowRight");
    await flush();
    expect(selected()).toEqual(["one-late-1"]);
    key("ArrowLeft");
    await flush();
    expect(selected()).toEqual(["one-b"]);
  });

  it("an arrow key does nothing without a drawer", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    card("one-a").focus();
    key("ArrowRight");
    await flush();
    expect(selected()).toEqual([]);
    expect($("#tool-panel").hidden).toBe(true);
  });
});

describe("closing", () => {
  it("Escape closes the drawer, clears the selection and returns the focus to the step card", async () => {
    await openDrawer("one-b");
    $('#step-drawer [data-sd="next"]').focus();
    key("Escape", document);
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
    expect($("dialog#step-drawer").hasAttribute("open")).toBe(false);
    expect(selected()).toEqual([]);
    expect(document.activeElement).toBe(card("one-b"));
    expect($("#agent-bar").dataset.collapsed).toBe("false");
  });

  it("the close button does the same", async () => {
    await openDrawer("one-a");
    $('#step-drawer [data-sd="close"]').click();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
    expect(selected()).toEqual([]);
    expect(document.activeElement).toBe(card("one-a"));
  });

  it("unfolding the Agent bar closes the drawer and the bar opens", async () => {
    await openDrawer("one-a");
    expect($("#agent-bar").dataset.collapsed).toBe("true");
    $("#agent-bar-fold").click();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
    expect(selected()).toEqual([]);
    expect($("#agent-bar").dataset.collapsed).toBe("false");
  });

  it("leaving the tab closes it", async () => {
    await openDrawer("one-a");
    $('[data-view="screens"]').click();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
    expect($("dialog#step-drawer").hasAttribute("open")).toBe(false);
  });

  it("opening a pool closes it", async () => {
    await openDrawer("one-a");
    $("#uc-view-tab-personas").click();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
  });
});

describe("the slot shared with the Coverage panel", () => {
  it("opening Coverage closes the drawer and its selection; opening a step closes Coverage", async () => {
    await openDrawer("one-a");
    coverageTool().click();
    await flush();
    expect($("#tool-panel").dataset.panel).toBe("coverage");
    expect($("#step-drawer-panel").hidden).toBe(true);
    expect($("dialog#step-drawer").hasAttribute("open")).toBe(false);
    expect(selected()).toEqual([]);
    expect(coverageTool().getAttribute("aria-pressed")).toBe("true");
    card("one-c").click();
    await flush();
    expect($("#tool-panel").dataset.panel).toBe("drawer");
    expect($("#coverage-panel").hidden).toBe(true);
    expect(coverageTool().getAttribute("aria-pressed")).toBe("false");
    expect($("#agent-bar").dataset.collapsed).toBe("true");
  });
});

describe("list card unfolded (CHR-1363)", () => {
  it("a click on a step opens the drawer while the list card is unfolded; Previous / Next walk the flow", async () => {
    await import("./app.js");
    await flush();
    await openTab();
    $("#uc-list-button").click();
    await flush();
    expect($("#uc-list-card").dataset.collapsed).toBe("false");
    card("one-b").click();
    await flush();
    expect($("#step-drawer-panel").hidden).toBe(false);
    expect($("#tool-panel").dataset.panel).toBe("drawer");
    expect(pos()).toBe("Step 2 of 3");
    expect(selected()).toEqual(["one-b"]);
    $('#step-drawer [data-sd="next"]').click();
    await flush();
    expect(pos()).toBe("Branch 2A, step 1 of 1"); // Next walks into the branch after step 2
    expect(selected()).toEqual(["one-late-1"]);
    $('#step-drawer [data-sd="prev"]').click();
    await flush();
    expect(selected()).toEqual(["one-b"]);
    expect($("#uc-list-card").dataset.collapsed).toBe("false");
  });
});

describe("pin", () => {
  it("without a pin, another case closes the drawer (the unfolded list alone does not)", async () => {
    await openDrawer("one-b");
    $("#uc-list-button").click();
    await flush();
    expect($("#step-drawer-panel").hidden).toBe(false); // CHR-1363
    [...document.querySelectorAll("#uc-list-card .uc-list-row")].find((row) => row.textContent.includes("Case two")).click();
    await flush();
    expect($("#tool-panel").hidden).toBe(true);
  });

  it("with a pin, the drawer stays open across a case change and shows the first step of the other case", async () => {
    await openDrawer("one-b");
    $('#step-drawer [data-sd="pin"]').click();
    $("#uc-list-button").click();
    await flush();
    expect($("#step-drawer-panel").hidden).toBe(false); // the unfolded list does not close a pinned drawer
    [...document.querySelectorAll("#uc-list-card .uc-list-row")].find((row) => row.textContent.includes("Case two")).click();
    await flush();
    expect($("#tool-panel").dataset.panel).toBe("drawer");
    expect(pos()).toBe("Step 1 of 3");
    expect(selected()).toEqual(["two-a"]);
  });
});

describe("stale mappings", () => {
  const stale = () => ({ ...bundleFor("one"), screens: [{ screen: "editor", exists: true, mappings: [{ step: "one-a", scope: "element", stale: true, node: null }] }, { screen: "picker", exists: true, mappings: [] }] });

  it("Pick new target opens the case's editor on that step; Leave unmapped writes the unmapped step", async () => {
    bundles.set("one", stale());
    await openDrawer("one-a");
    expect($("#sd-attention-h").textContent).toBe("Mapping needs attention");
    $('#step-drawer [data-sd="unmap"]').click();
    await flush();
    const write = calls.find((c) => c.path === "/api/tools/set_use_cases");
    expect(write.body.use_cases[0].id).toBe("one");
    expect(write.body.use_cases[0].steps.find((s) => s.id === "one-a").target).toBeUndefined();
    $('#step-drawer [data-sd="pick"]').click();
    await flush();
    expect($("dialog.uc-dialog, dialog[open]:not(#step-drawer)")).not.toBeNull();
  });
});
