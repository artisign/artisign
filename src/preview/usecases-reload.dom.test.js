// @vitest-environment jsdom
//
// The reload path of the use case controller (usecases.js): a write reloads nothing by itself (its own SSE event does,
// once, with pool and list in parallel), the invalid-files toast shows only when the set changes and never replaces a
// write's confirmation, the selected mapping step survives a reload, and a failed first reload of a group is not silent.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createUseCasesView } from "./usecases.js";
import { rawUseCase, personas, dimensions, objects, baseBundle } from "./usecases.test-helper.js";

let calls;
let invalid; // extra fields of the list answer (warnings, invalid_file_count)
let bundle; // what get_use_case answers
let failGroup;
let worldFail; // GET /api/world answers 422
let holdLists; // a promise the list_use_cases answers wait for, or null
let source;
let alphaCount; // how many cases the fake daemon holds in group alpha
let poolObjects; // the data objects the fake daemon holds

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const settle = async () => {
  await new Promise((r) => setTimeout(r, 300)); // the 120 ms reload debounce
  await flush();
};
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const toast = () => ($(".uc-toast").hidden ? "" : $(".uc-toast strong").textContent);
const count = (tool) => calls.filter((c) => c.tool === tool).length;
const staleBundle = () => ({ ...baseBundle, screens: [{ screen: "gone-screen", exists: false, mappings: [{ step: "notify", scope: "screen", stale: true }] }] });

function stubDaemon() {
  calls = [];
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ path, tool: path.startsWith("/api/tools/") ? path.slice(11) : null, body });
    const json = (value) => ({ ok: true, status: 200, json: async () => structuredClone(value), text: async () => "" });
    if (path === "/api/tools/list_use_cases") {
      if (holdLists) await holdLists;
      if (body.group && failGroup) return { ok: false, status: 500, json: async () => ({ code: "io_error", message: "disk on fire" }) };
      const all = Array.from({ length: alphaCount }, (_, i) => ({ id: i === 0 ? "map-step" : `map-step-${i}`, title: rawUseCase.title, group: "alpha", status: "ready", steps: 3 }));
      return json({ total: alphaCount, use_cases: body.group || body.limit !== 1 ? all.slice(0, body.limit ?? all.length) : [], counts: { use_cases: 1, personas: personas.length, dimensions: dimensions.length, data_objects: objects.length }, facets: { status: {}, group: { alpha: alphaCount }, tag: {}, persona: {} }, personas, dimensions, data_objects: poolObjects, ...invalid });
    }
    if (path === "/api/world" && worldFail) return { ok: false, status: 422, json: async () => ({ code: "invalid_state", message: "world.json is not valid" }) };
    if (path === "/api/tools/get_use_case") return json(bundle);
    if (path === "/api/tools/suggest_use_case_variants") return json({ suggestions: [] });
    if (path === "/api/use-case") return json({ use_case: source });
    if (path === "/api/tools/set_use_cases") {
      poolObjects.push(...(body.data_objects ?? []));
      return json({ warnings: [] });
    }
    return json({});
  });
}

async function openView() {
  document.body.innerHTML = `<div id="root"></div>`;
  const view = createUseCasesView({ rootEl: $("#root"), getProject: () => "/p", getProjectName: () => "demo", getScreens: () => [{ name: "editor" }], fetchRender: async () => ({ ok: true, html: "<main></main>" }), fetchScreenNodes: async () => ({ ok: true, nodes: [] }), openScreen: () => {} });
  await view.show();
  await flush();
  return view;
}
// The storyboard has no entry to the mapping view (the stale-mapping actions move to the step drawer, CHR-1303): the controller opens it directly.
const toMapping = async (view) => {
  view.showMapping(null);
  await flush();
};
const leaveUnmapped = () => $$(".uc-map-stale-actions button").find((b) => b.textContent === "Leave unmapped").click();
const selectedStep = () => $(".uc-map-step.is-selected")?.dataset.step ?? null;

beforeEach(() => {
  invalid = {};
  alphaCount = 1;
  worldFail = false;
  bundle = baseBundle;
  failGroup = false;
  holdLists = null;
  source = structuredClone(rawUseCase);
  poolObjects = [...objects];
  stubDaemon();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("one reload per write", () => {
  it("a write reloads nothing by itself; its SSE event reloads pool, list and detail once, pool and list in parallel", async () => {
    bundle = staleBundle();
    const view = await openView();
    await toMapping(view);
    calls.length = 0;
    leaveUnmapped();
    await settle();
    expect(count("set_use_cases")).toBe(1);
    expect(count("list_use_cases")).toBe(0);
    expect(count("get_use_case")).toBe(0);
    // The write's own event: hold the list answers back to see that pool and list are both in flight.
    let release;
    holdLists = new Promise((r) => (release = r));
    calls.length = 0;
    view.onChange();
    await new Promise((r) => setTimeout(r, 300));
    expect(count("list_use_cases")).toBe(2); // pool (include) and list, started together
    expect(count("get_use_case")).toBe(0); // the detail follows once they are in
    release();
    await settle();
    expect(count("list_use_cases")).toBe(3); // plus the one group the list has expanded
    expect(count("get_use_case")).toBe(1);
  });
});

describe("the invalid-files toast", () => {
  const warnings = [{ kind: "invalid_file", message: "usecases/cases/bad.json is not loaded" }];

  it("shows once for a set of invalid files and again only when the set changes", async () => {
    invalid = { warnings, invalid_file_count: 1 };
    const view = await openView();
    expect(toast()).toBe("Some use case files could not be loaded.");
    $(".uc-toast button").click();
    view.onChange();
    await settle();
    expect(toast()).toBe(""); // same set: not shown again
    invalid = { warnings: [...warnings, { kind: "invalid_file", message: "usecases/cases/worse.json is not loaded" }], invalid_file_count: 2 };
    view.onChange();
    await settle();
    expect(toast()).toBe("Some use case files could not be loaded.");
  });

  it("never replaces a save confirmation, and shows right after that is gone", async () => {
    bundle = staleBundle();
    const view = await openView();
    await toMapping(view);
    leaveUnmapped();
    await flush();
    expect(toast()).toBe("Step left unmapped.");
    invalid = { warnings, invalid_file_count: 1 };
    view.onChange();
    await settle();
    expect(toast()).toBe("Step left unmapped.");
    $(".uc-toast button").click(); // dismissing the confirmation releases the held-back report
    expect(toast()).toBe("Some use case files could not be loaded.");
  });

  it("a world that cannot be read never replaces a save confirmation either, and shows once that is gone", async () => {
    bundle = staleBundle();
    const view = await openView();
    await toMapping(view);
    leaveUnmapped();
    await flush();
    worldFail = true;
    view.onChange();
    await settle();
    expect(toast()).toBe("Step left unmapped.");
    $(".uc-toast button").click();
    expect(toast()).toBe("The world could not be read: world.json is not valid");
  });

  it("a held-back world error comes after the invalid-files report", async () => {
    bundle = staleBundle();
    const view = await openView();
    await toMapping(view);
    leaveUnmapped();
    await flush();
    invalid = { warnings, invalid_file_count: 1 };
    worldFail = true;
    view.onChange();
    await settle();
    expect(toast()).toBe("Step left unmapped.");
    $(".uc-toast button").click();
    expect(toast()).toBe("Some use case files could not be loaded.");
    $(".uc-toast button").click();
    expect(toast()).toBe("The world could not be read: world.json is not valid");
  });

  it("a confirmation that hides by itself releases the held-back report too", async () => {
    bundle = staleBundle();
    const view = await openView();
    await toMapping(view);
    leaveUnmapped();
    await flush();
    invalid = { warnings, invalid_file_count: 1 };
    view.onChange();
    await settle();
    expect(toast()).toBe("Step left unmapped."); // held back
    await new Promise((r) => setTimeout(r, 1800));
    expect(toast()).toBe("Some use case files could not be loaded.");
  });
});

describe("the selected mapping step", () => {
  it("survives a reload while it still exists and falls back to none when it is gone", async () => {
    const view = await openView();
    await toMapping(view);
    $(".uc-map-step[data-step='pick'] .uc-map-step-btn").click();
    expect(selectedStep()).toBe("pick");
    view.onChange();
    await settle();
    expect($(".uc-mapping")).not.toBeNull();
    expect(selectedStep()).toBe("pick");
    bundle = { ...baseBundle, use_case: { ...baseBundle.use_case, steps: baseBundle.use_case.steps.filter((s) => s.id !== "pick") } };
    view.onChange();
    await settle();
    expect($(".uc-mapping")).not.toBeNull();
    expect(selectedStep()).toBeNull();
  });

  it("a focused branch step survives a reload too, and falls back when its branch is gone", async () => {
    const branch = { id: "late", title: "Late", from: "tap", when: [{ subject: "system", property: "x", value: 1 }], steps: [{ id: "late-1", actor: "system", action: "Says it is late", target: { screen: "picker" } }] };
    bundle = { ...baseBundle, use_case: { ...baseBundle.use_case, branches: [branch] } };
    const view = await openView();
    await toMapping(view);
    $(".uc-map-step[data-step='late-1'] .uc-map-step-btn").click();
    expect(selectedStep()).toBe("late-1");
    view.onChange();
    await settle();
    expect(selectedStep()).toBe("late-1");
    bundle = baseBundle;
    view.onChange();
    await settle();
    expect(selectedStep()).toBeNull();
  });
});

describe("a failed reload of a group", () => {
  it("shows the error row with Retry instead of staying silent", async () => {
    const view = await openView();
    expect($$(".uc-list-title").map((n) => n.textContent)).toEqual([rawUseCase.title]);
    failGroup = true;
    view.onChange();
    await settle();
    expect($(".uc-error-text").textContent).toContain("disk on fire");
    failGroup = false;
    $(".uc-error-row button").click();
    await flush();
    expect($(".uc-error-row")).toBeNull();
    expect($$(".uc-list-title").map((n) => n.textContent)).toEqual([rawUseCase.title]);
  });

  it("drops the error row when the next reload succeeds", async () => {
    const view = await openView();
    failGroup = true;
    view.onChange();
    await settle();
    expect($(".uc-error-row")).not.toBeNull();
    failGroup = false;
    view.onChange();
    await settle();
    expect($(".uc-error-row")).toBeNull();
  });
});

describe("New data object inside the use case dialog", () => {
  it("offers the object just created in the dialog's select, without waiting for the SSE event", async () => {
    await openView();
    $("#sb-edit").click();
    await flush();
    const selectOptions = () => [...document.querySelector("dialog select[aria-label='Data object']").options].map((o) => o.textContent);
    expect(selectOptions()).not.toContain("Notification");
    $$("dialog button").find((b) => b.textContent.includes("New data object")).click();
    await flush();
    const dialogs = $$("dialog");
    const objectDialog = dialogs[dialogs.length - 1];
    const type = (el, value) => {
      el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    };
    type(objectDialog.querySelector("input[autofocus]"), "Notification");
    type(objectDialog.querySelector("input[aria-label='Field 1 name']"), "text");
    [...objectDialog.querySelectorAll(".uc-foot-actions button")].find((b) => b.textContent === "Create data object").click();
    await flush();
    expect(selectOptions()).toContain("Notification");
  });
});

describe("deleting a use case", () => {
  it("clears the selected row at once, and the reload that follows opens a use case only once", async () => {
    const view = await openView();
    expect($$(".uc-list-row.is-selected")).toHaveLength(1);
    $("[aria-label='More actions']").click();
    $$(".sb-menu-item").find((b) => b.textContent.includes("Delete use case")).click();
    await flush();
    $$("dialog button").find((b) => b.textContent === "Delete use case").click();
    await flush();
    expect($$(".uc-list-row.is-selected")).toHaveLength(0);
    calls.length = 0;
    view.onChange();
    await settle();
    expect(count("get_use_case")).toBe(1); // the landing auto-select only: no second load of the same detail
  });
});

describe("a reload keeps a group's rows without a single-row pager", () => {
  const moreLabels = () => $$(".uc-more-row").map((r) => r.textContent.trim());
  const rowsShown = () => $$(".uc-list-row").length;

  it("5 shown, a 6th arrives: all 6 show and there is no single-row pager", async () => {
    alphaCount = 5;
    const view = await openView();
    expect(rowsShown()).toBe(5);
    expect(moreLabels()).toEqual([]);
    alphaCount = 6;
    view.onChange();
    await settle();
    expect(rowsShown()).toBe(6);
    expect(moreLabels()).toEqual([]);
  });

  it("5 shown, 7 total after the reload: 5 rows and the pager says 2", async () => {
    alphaCount = 5;
    const view = await openView();
    expect(rowsShown()).toBe(5);
    alphaCount = 7;
    view.onChange();
    await settle();
    expect(rowsShown()).toBe(5);
    expect(moreLabels()).toEqual(["Show 2 more"]);
  });
});
