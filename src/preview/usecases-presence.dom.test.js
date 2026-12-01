// @vitest-environment jsdom
//
// CHR-1343 — what the Use Cases controller tells the agent avatars (`presence()`) and when it says the avatars may need to move (`onPresenceChange`).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createUseCasesView } from "./usecases.js";
import { installDialogStubs } from "./dialog-stub.test-helper.js";
import { rawUseCase, personas, dimensions, objects, baseBundle } from "./usecases.test-helper.js";

const flush = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel) => document.querySelector(sel);

beforeEach(() => {
  installDialogStubs?.();
  vi.stubGlobal("requestAnimationFrame", (cb) => cb());
  vi.stubGlobal("CSS", { escape: (s) => s });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const body = init?.body ? JSON.parse(init.body) : null;
    const json = (value) => ({ ok: true, status: 200, json: async () => structuredClone(value), text: async () => "" });
    if (path === "/api/tools/list_use_cases") {
      const all = [{ id: "map-step", title: rawUseCase.title, group: "alpha", status: "ready", steps: 3 }];
      return json({ total: 1, use_cases: body.group || body.limit !== 1 ? all : [], counts: { use_cases: 1, personas: personas.length, dimensions: dimensions.length, data_objects: objects.length }, facets: { status: {}, group: { alpha: 1 }, tag: {}, persona: {} }, personas, dimensions, data_objects: objects });
    }
    if (path === "/api/tools/get_use_case") return json(baseBundle);
    if (path === "/api/tools/suggest_use_case_variants") return json({ suggestions: [] });
    if (path === "/api/use-case") return json({ use_case: rawUseCase });
    return json({});
  });
});

async function openView(onPresenceChange) {
  document.body.innerHTML = `<div id="root"></div>`;
  const view = createUseCasesView({
    rootEl: $("#root"),
    getProject: () => "/p",
    getProjectName: () => "demo",
    getScreens: () => [{ name: "editor" }],
    fetchRender: async () => ({ ok: true, html: "<main></main>" }),
    fetchScreenNodes: async () => ({ ok: true, nodes: [] }),
    openScreen: () => {},
    onPresenceChange,
  });
  await view.show();
  await flush();
  return view;
}

describe("presence()", () => {
  it("before any case is chosen it is the section and what the list shows (a project with one case opens it by itself)", async () => {
    const view = await openView();
    const presence = view.presence();
    expect(presence.section).toBe("cases");
    expect(presence.openCaseId).toBe("map-step");
    expect(presence.caseShows("persona", "nobody")).toBe(false);
  });

  it("with a case open: its id, the list folded to the button, the personas and data objects it shows", async () => {
    const view = await openView();
    await view.showCase("map-step");
    await flush();
    const presence = view.presence();
    expect(presence).toMatchObject({ section: "cases", openCaseId: "map-step", listFolded: true });
    expect(presence.caseShows("persona", "dana")).toBe(true); // a persona of the case and the actor of its steps
    expect(presence.caseShows("persona", "dex")).toBe(false);
    expect(presence.caseShows("data_object", "mapping")).toBe(true); // an output and the data of a step
    expect(presence.caseShows("data_object", "owner")).toBe(false);
  });

  it("knows whether a case has a row in the unfolded list", async () => {
    const view = await openView();
    await flush();
    expect(view.presence().hasCaseRow("map-step")).toBe(true);
    expect(view.presence().hasCaseRow("nope")).toBe(false);
  });

  it("the section follows the view switch", async () => {
    const view = await openView();
    view.setSection("personas", { focus: false });
    expect(view.presence().section).toBe("personas");
  });
});

describe("onPresenceChange", () => {
  it("is called when the section changes, the list folds and the rows are drawn", async () => {
    const changed = vi.fn();
    const view = await openView(changed);
    expect(changed).toHaveBeenCalled(); // the list rows were drawn
    changed.mockClear();
    view.setSection("objects", { focus: false });
    expect(changed).toHaveBeenCalled();
    changed.mockClear();
    view.setSection("cases", { focus: false });
    await view.showCase("map-step");
    await flush();
    expect(changed).toHaveBeenCalled(); // the case opened and the list folded
  });
});
