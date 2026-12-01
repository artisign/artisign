// @vitest-environment jsdom
//
// The persona pool in the pool shell (CHR-1312): the sub-nav, the nav card (search, the two groups, warning counts), the header band and the
// grid, and the three dialogs end to end against a stateful fake daemon — create, edit and delete a persona (the refusal and "Delete anyway"),
// add a dimension, generate as a dry run and then write. Every write goes through the fixed wrappers of usecases-api.js.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createUseCasesView } from "./usecases.js";
import { personas as basePersonas, dimensions as baseDimensions, objects } from "./usecases.test-helper.js";

let calls;
let store; // the fake daemon's pool
let view;

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const type = (el, value) => {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
};
/** The text of a control without its icon ligature ("add" + "Dimension" reads "Dimension"). */
const labelOf = (el) => {
  const copy = el.cloneNode(true);
  for (const mark of copy.querySelectorAll(".icon")) mark.replaceWith("");
  return copy.textContent.trim();
};
const byText = (selector, text, root = document) => $$(selector, root).find((el) => labelOf(el) === text);
const footerButton = (label) => $$("dialog .uc-foot-actions button").find((b) => b.textContent === label);
const writes = () => calls.filter((c) => c.tool === "set_use_cases");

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
    const json = (value) => ({ ok: true, status: 200, json: async () => value, text: async () => "" });
    if (path === "/api/tools/list_use_cases") {
      return json({ total: 0, use_cases: [], counts: { use_cases: 0, personas: store.personas.length, dimensions: store.dimensions.length, data_objects: objects.length }, facets: { status: {}, group: {}, tag: {}, persona: { dana: 4 } }, personas: store.personas, dimensions: store.dimensions, data_objects: objects });
    }
    if (path === "/api/world") return json({ entities: [], relationship_types: [], constellations: store.constellations ?? [] });
    if (path === "/api/tools/set_use_cases") {
      for (const persona of body.personas ?? []) store.personas = [...store.personas.filter((p) => p.id !== persona.id), persona];
      for (const dimension of body.dimensions ?? []) store.dimensions = [...store.dimensions.filter((d) => d.id !== dimension.id), dimension];
      return json({ warnings: [] });
    }
    if (path === "/api/tools/delete_entity") {
      if (store.refusal && !body.force) return { ok: false, status: 409, json: async () => ({ code: "conflict", message: store.refusal }) };
      store.personas = store.personas.filter((p) => p.id !== body.name);
      return json({ warnings: [] });
    }
    if (path === "/api/tools/generate_personas") {
      return json(body.dry_run ? { dry_run: true, strategy: "pairwise", total: 6, skipped_covered: 4, would_create: 2, personas: [{ id: "g1", name: "Agent · Small", traits: { size: "small", actor: "agent" } }, { id: "g2", name: "Human · Large", traits: { size: "large", actor: "human" } }] } : { created: 2, ids: ["g1", "g2"] });
    }
    return json({});
  });
}

async function openPool(section = "personas") {
  document.body.innerHTML = `<div id="root"></div>`;
  view = createUseCasesView({ rootEl: $("#root"), getProject: () => "/p", getProjectName: () => "demo", getScreens: () => [], fetchRender: async () => ({ ok: true, html: "" }), fetchScreenNodes: async () => ({ ok: true, nodes: [] }), openScreen: () => {} });
  await view.show();
  await flush();
  view.setSection(section);
  await flush();
}

beforeEach(() => {
  store = { personas: structuredClone(basePersonas), dimensions: structuredClone(baseDimensions) };
  stubDaemon();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("view switch (CHR-1327)", () => {
  it("has no in-panel tab bar any more; the switch counts the three pools and has the current one selected, the h1 is the page name", async () => {
    await openPool();
    expect($('nav[aria-label="Pools"]')).toBeNull();
    expect($$("#uc-view-switch [role=tab]").map((t) => t.getAttribute("aria-label"))).toEqual(["Use cases, 0", "Personas, 3", "World, 0", "Data objects, 2"]);
    expect($$("#uc-view-switch [aria-selected=true]").map((t) => t.dataset.view)).toEqual(["personas"]);
    expect($("h1.uc-pool-title").textContent).toBe("Personas");
    expect($(".uc-root").dataset.shell).toBe("pool");
  });

  it("a tab opens that view; the current one does nothing", async () => {
    await openPool();
    $("#uc-view-tab-personas").click();
    expect(view.section()).toBe("personas");
    $("#uc-view-tab-world").click();
    expect(view.section()).toBe("world");
    expect($("#uc-personas-nav").hidden).toBe(true); // the persona nav card leaves with its pool
    expect($(".uc-root").dataset.shell).toBe("pool"); // World is a pool of the same shell
  });

  it("counts the world as entities, relationship types and constellations", async () => {
    store.constellations = [{ id: "c", name: "C", traits: {}, relationships: [] }];
    await openPool();
    expect($("#uc-view-tab-world .uc-view-tab-count").textContent).toBe("1");
  });
});

describe("nav card", () => {
  it("is titled Personas with the count, a New persona button and the two groups with their counts", async () => {
    await openPool();
    const card = $("#uc-personas-nav");
    expect(card.hidden).toBe(false);
    expect($(".float-card-title", card).textContent).toBe("Personas");
    expect($(".uc-pool-nav-count", card).textContent).toBe("3");
    expect($("[data-nav-add]", card).getAttribute("aria-label")).toBe("New persona");
    expect($(".uc-pool-result", card).textContent).toBe("3 personas, 2 dimensions");
    expect($$(".uc-pool-section-head", card).map((el) => el.textContent)).toEqual(["Written by people2", "Generated from dimensions1"]);
    expect($$(".uc-persona-row", card).map((row) => `${$(".uc-persona-row-name", row).textContent}|${$(".uc-persona-row-role", row).textContent}`)).toEqual(["Dana|Designer", "Dex|Designer", "Medium project|Generated"]);
  });

  it("gives each nav row the full name and tag as its tooltip, so the ellipsized row can be read in full (CHR-1325)", async () => {
    await openPool();
    expect($('.uc-persona-row[data-persona="dana"]').getAttribute("data-tooltip")).toBe("Dana, Designer");
    expect($$(".uc-persona-row").every((row) => row.getAttribute("data-tooltip")?.startsWith($(".uc-persona-row-name", row).textContent))).toBe(true);
  });

  it("searches names, goals and traits; the result line counts the hits and the groups follow", async () => {
    await openPool();
    const find = $(".uc-pool-find-input");
    type(find, "glance"); // Dana's goal
    expect($$(".uc-persona-row").map((r) => r.dataset.persona)).toEqual(["dana"]);
    expect($(".uc-pool-result").textContent).toBe("1 of 3 personas");
    expect($$(".uc-pool-section-head").map((el) => el.textContent)).toEqual(["Written by people1"]);
    expect($(".uc-pool-grid-meta").textContent).toContain("1 match");
    expect($(".uc-pool-new-tile")).toBeNull(); // no New tile while searching
    type(find, "nobody-like-this");
    expect($(".uc-pool-nav-list").textContent).toBe("No persona matches.");
    type(find, "");
    expect($$(".uc-persona-row")).toHaveLength(3);
  });

  it("counts the personas with a warning in their group, and rings the card", async () => {
    store.personas[0] = { ...store.personas[0], traits: { size: "enormous", actor: "human" } };
    await openPool();
    expect($(".uc-pool-section-head .uc-pool-warn-count").textContent).toContain("1");
    expect($('.uc-persona-row[data-persona="dana"]').classList.contains("has-warning")).toBe(true);
    const card = $('.uc-persona-card[data-persona="dana"]');
    expect(card.classList.contains("has-warning")).toBe(true);
    expect($(".uc-pool-card-warning", card).textContent).toContain("Project size has no value enormous.");
    expect($('.uc-persona-card[data-persona="dex"]').classList.contains("has-warning")).toBe(false);
  });

  it("pages a long list: 500 generated personas show 60 rows and Show more", async () => {
    store.personas = Array.from({ length: 500 }, (_, i) => ({ id: `g${i}`, name: `G${i}`, traits: {}, generated: true }));
    await openPool();
    expect($$(".uc-persona-row")).toHaveLength(60);
    expect($(".uc-pool-more").textContent).toBe("Show 440 more");
    expect($$(".uc-persona-card")).toHaveLength(24);
    expect($(".uc-show-more").textContent).toBe("Show 48 more of 476");
  });
});

describe("header and grid", () => {
  it("has Dimension (ghost), Generate and New persona (confirm) as its actions", async () => {
    await openPool();
    const actions = $$(".uc-pool-actions button");
    expect(actions.map(labelOf)).toEqual(["Dimension", "Generate", "New persona"]);
    expect(actions[0].classList.contains("dialog-btn--ghost")).toBe(true);
    expect(actions[2].classList.contains("dialog-btn--confirm")).toBe(true);
  });

  it("has one cell per persona-scoped dimension with counts and who leaves it open; the other scope is a dashed cell with a link to World", async () => {
    store.dimensions = [...store.dimensions, { id: "household", name: "Household", scope: "constellations", values: [{ id: "single", label: "Single" }, { id: "couple", label: "Couple" }] }];
    await openPool();
    const size = $('[data-dimension="size"]');
    expect($$(".uc-value-chip-sm", size).map((c) => c.textContent)).toEqual(["Small project1", "Large project1", "Medium project1"]);
    expect($(".uc-dim-note", $('[data-dimension="actor"]')).textContent).toBe("1 persona leaves it open.");
    const other = $('[data-dimension="household"]');
    expect(other.classList.contains("is-other-scope")).toBe(true);
    expect($$(".uc-value-chip-sm", other).map((c) => c.textContent)).toEqual(["Single", "Couple"]);
    byText("button", "World", other).click();
    expect(view.section()).toBe("world");
  });

  it("flags a value no persona has as a dashed gap chip", async () => {
    store.personas = store.personas.slice(0, 2);
    await openPool();
    const gap = $(".uc-value-chip-sm.is-gap");
    expect(gap.textContent).toContain("Medium project0");
    expect(gap.textContent).toContain("no persona has this value");
  });

  it("draws written cards, then generated ones, then the dashed New persona tile; a card shows kind, traits (any for an open one), goals and usage", async () => {
    store.personas[0] = { ...store.personas[0], kind: "human" };
    await openPool();
    const grid = $(".uc-persona-grid");
    expect([...grid.children].map((el) => el.dataset.persona ?? "new")).toEqual(["dana", "dex", "gen-medium", "new"]);
    const dana = $('.uc-persona-card[data-persona="dana"]');
    expect($(".uc-kind", dana).getAttribute("aria-label")).toBe("Human");
    expect($$(".uc-pool-trait", dana).map((t) => t.textContent)).toEqual(["Project sizeSmall project", "Actor typeHuman"]);
    expect($(".uc-pool-card-role", dana).textContent).toBe("Designer · dana");
    expect($(".uc-pool-card-goals", dana).textContent).toBe("All steps at a glance");
    expect($(".uc-pool-card-usage", dana).textContent).toContain("In 4 use cases");
    const generated = $('.uc-persona-card[data-persona="gen-medium"]');
    expect(generated.classList.contains("is-generated")).toBe(true);
    expect($(".uc-pool-generated", generated).textContent).toContain("Generated");
    expect($$(".uc-pool-trait.is-any", generated).map((t) => t.textContent)).toEqual(["Actor typeany"]);
    expect($(".uc-pool-card-goals", generated).textContent).toContain("No goals yet. Ask your agent");
    expect($(".uc-persona-open", dana).getAttribute("aria-label")).toBe("Edit Dana");
  });

  it("a persona without any trait says it fits any dimension value", async () => {
    store.personas = [{ id: "registry", name: "Registry", traits: {} }];
    await openPool();
    expect($(".uc-pool-trait.is-any").textContent).toBe("No traits, fits any dimension value");
  });
});

describe("persona dialogs", () => {
  it("creates a persona from the header: a float dialog labelled by its title, the write goes through set_use_cases", async () => {
    await openPool();
    byText(".uc-pool-actions button", "New persona").click();
    await flush();
    const dialog = $("dialog.float-dialog");
    expect(dialog.getAttribute("closedby")).toBe("any");
    expect(dialog.getAttribute("aria-labelledby")).toBe($("h1", dialog).id);
    expect($("h1", dialog).textContent).toBe("New persona");
    expect($(".uc-foot-msg", dialog).textContent).toBe("Joins Written by people");
    type($("input[autofocus]", dialog), "Priya");
    footerButton("Create persona").click();
    await flush();
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body.personas[0]).toMatchObject({ id: "priya", name: "Priya", kind: "human" });
    expect($(".uc-toast:not([hidden])").textContent).toContain("Persona saved.");
    expect($("dialog")).toBeNull();
  });

  it("a click on the backdrop closes a clean dialog; a dirty one asks before it discards (Escape does the same)", async () => {
    await openPool();
    const backdrop = (dialog) => dialog.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: -10, clientY: -10 }));
    $("[data-nav-add]").click();
    await flush();
    $("dialog.float-dialog h1").click(); // a click inside the dialog never dismisses
    expect($("dialog.float-dialog")).not.toBeNull();
    backdrop($("dialog.float-dialog"));
    await flush();
    expect($("dialog.float-dialog")).toBeNull();
    $("[data-nav-add]").click();
    await flush();
    type($("dialog.float-dialog input[autofocus]"), "Priya");
    backdrop($("dialog.float-dialog"));
    await flush();
    expect($("dialog.float-dialog")).not.toBeNull();
    expect($("dialog .uc-foot-msg").textContent).toBe("You have unsaved changes. Discard them?");
    footerButton("Discard").click();
    await flush();
    expect($("dialog.float-dialog")).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it("the nav card's + and the New persona tile open the same dialog", async () => {
    await openPool();
    $("[data-nav-add]").click();
    await flush();
    expect($("dialog h1").textContent).toBe("New persona");
    footerButton("Cancel").click();
    await flush();
    $(".uc-pool-new-tile").click();
    await flush();
    expect($("dialog h1").textContent).toBe("New persona");
  });

  it("edits a persona from its nav row and from its card; Cancel writes nothing", async () => {
    await openPool();
    $('.uc-persona-row[data-persona="dex"]').click();
    await flush();
    expect($("dialog h1").textContent).toBe("Edit persona");
    expect($("dialog input[autofocus]").value).toBe("Dex");
    footerButton("Cancel").click();
    await flush();
    $('.uc-persona-card[data-persona="dana"] .uc-persona-open').click();
    await flush();
    expect($("dialog input[autofocus]").value).toBe("Dana");
    type($("dialog input[autofocus]"), "Dana B");
    footerButton("Save persona").click();
    await flush();
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body.personas[0]).toMatchObject({ id: "dana", name: "Dana B" });
  });

  it("keeps every field: avatar and colours, name, role with its datalist, kind, id, description, a trait select per persona dimension with Any, goals", async () => {
    store.dimensions = [...store.dimensions, { id: "household", name: "Household", scope: "constellations", values: [{ id: "single", label: "Single" }] }];
    await openPool();
    $('.uc-persona-row[data-persona="dana"]').click();
    await flush();
    const dialog = $("dialog");
    expect($('button[aria-label="Choose an emoji"]', dialog)).not.toBeNull();
    expect($$('[role="radiogroup"][aria-label="Avatar colour"] [role="radio"]', dialog).length).toBeGreaterThan(3);
    expect($$("label", dialog).map((l) => l.textContent.replace(/ · .*/, ""))).toEqual(expect.arrayContaining(["Name", "Role", "Kind", "ID", "Description", "Goals", "Project size", "Actor type"]));
    expect($("input[list]", dialog).list.querySelectorAll("option")).toHaveLength(1); // roles already in the pool: Designer
    expect($("select[aria-label=Kind]", dialog)).not.toBeNull();
    const traitSelects = $$(".uc-trait-grid select", dialog);
    expect(traitSelects.map((s) => s.getAttribute("aria-label"))).toEqual(["Project size", "Actor type"]); // Household describes constellations: not offered
    expect([...traitSelects[0].options].map((o) => o.textContent)).toEqual(["Any", "Small project", "Large project", "Medium project"]);
    expect($(".uc-traits-note", dialog).textContent).toContain("Household describes constellations, so you set it in World.");
    expect($("input.uc-mono", dialog).readOnly).toBe(true);
    expect($$("textarea", dialog)).toHaveLength(2);
    expect(byText("button", "Delete", dialog)).toBeTruthy();
  });

  it("a stored trait on a constellation dimension is a read-only row that Save keeps; no select is offered for it, nor for one the persona has no value for", async () => {
    store.dimensions = [
      ...store.dimensions,
      { id: "household", name: "Household", scope: "constellations", values: [{ id: "single", label: "Single" }, { id: "couple", label: "Couple" }] },
      { id: "channel", name: "Channel", scope: "constellations", values: [{ id: "web", label: "Web" }] },
    ];
    store.personas[0] = { ...store.personas[0], traits: { ...store.personas[0].traits, household: "single" } };
    await openPool();
    $('.uc-persona-row[data-persona="dana"]').click();
    await flush();
    const dialog = $("dialog.float-dialog");
    const selects = $$(".uc-trait-grid select", dialog).map((s) => s.getAttribute("aria-label"));
    expect(selects).toEqual(["Project size", "Actor type"]); // no select for Household, none for Channel
    const row = $(".uc-trait-row.is-readonly", dialog);
    expect(row.textContent).toContain("Household");
    expect(row.textContent).toContain("constellations");
    expect(row.textContent).toContain("Single");
    expect($("select, input", row)).toBeNull();
    expect($$(".uc-trait-grid", dialog)[0].textContent).not.toContain("Channel");
    type($("input[autofocus]", dialog), "Dana B");
    footerButton("Save persona").click();
    await flush();
    expect(writes()[0].body.personas[0].traits).toEqual({ size: "small", actor: "human", household: "single" });
  });

  it("the World link of the traits note closes the dialog and opens World", async () => {
    store.dimensions = [...store.dimensions, { id: "household", name: "Household", scope: "constellations", values: [{ id: "single", label: "Single" }] }];
    await openPool();
    $("[data-nav-add]").click();
    await flush();
    byText(".uc-traits-note button", "World").click();
    await flush();
    expect($("dialog")).toBeNull();
    expect(view.section()).toBe("world");
  });

  it("a delete with references is refused with the sentence and 'Delete anyway' repeats it with force", async () => {
    store.refusal = 'persona "dana" is still referenced by 1 use case(s): borrow-book — remove these references first (set_use_cases), or pass force: true to delete anyway';
    await openPool();
    $('.uc-persona-row[data-persona="dana"]').click();
    await flush();
    footerButton("Delete").click();
    footerButton("Delete Dana").click();
    await flush();
    const deletes = () => calls.filter((c) => c.tool === "delete_entity");
    expect(deletes().map((c) => c.body)).toEqual([{ kind: "persona", name: "dana" }]); // the first call never sends force
    expect($("dialog .uc-foot-msg").textContent).toContain("Dana is still used by 1 use case: Borrow book.");
    expect($("dialog .uc-foot-msg").dataset.tone).toBe("warning");
    footerButton("Delete anyway").click();
    await flush();
    expect(deletes().map((c) => c.body)).toEqual([{ kind: "persona", name: "dana" }, { kind: "persona", name: "dana", force: true }]);
    expect($("dialog")).toBeNull();
    expect($(".uc-toast:not([hidden])").textContent).toContain("Persona deleted.");
  });

  it("a delete nobody references goes through at once after the confirmation line", async () => {
    await openPool();
    $('.uc-persona-row[data-persona="dex"]').click();
    await flush();
    footerButton("Delete").click();
    footerButton("Delete Dex").click();
    await flush();
    expect(calls.filter((c) => c.tool === "delete_entity").map((c) => c.body)).toEqual([{ kind: "persona", name: "dex" }]);
    expect($("dialog")).toBeNull();
  });
});

describe("dimension dialog", () => {
  it("adds a dimension from the header: Label, ID, Describes, values; the write is a dimension upsert", async () => {
    await openPool();
    byText(".uc-pool-actions button", "Dimension").click();
    await flush();
    const dialog = $("dialog.float-dialog");
    expect($("h1", dialog).textContent).toBe("New dimension");
    expect($$("label", dialog).map((l) => l.textContent)).toEqual(expect.arrayContaining(["Label", "ID", "Description", "Describes"]));
    type($("input[autofocus]", dialog), "Work schedule");
    const values = $$(".uc-value-row input", dialog);
    type(values[0], "Office hours");
    type(values[1], "Shifts");
    footerButton("Create dimension").click();
    await flush();
    expect(writes()[0].body).toEqual({ dimensions: [{ id: "work-schedule", name: "Work schedule", values: [{ id: "office-hours", label: "Office hours" }, { id: "shifts", label: "Shifts" }] }] });
    expect($("dialog")).toBeNull();
  });

  it("opens from a band cell with the stored dimension and says how many personas use it", async () => {
    await openPool();
    $('[data-dimension="size"] .uc-dim-edit').click();
    await flush();
    expect($("dialog h1").textContent).toBe("Edit dimension");
    expect($("dialog .uc-foot-msg").textContent).toBe("Used by 3 personas.");
    expect(footerButton("Delete")).toBeTruthy();
  });
});

describe("generate dialog", () => {
  it("previews as a dry run first and writes nothing until Create", async () => {
    await openPool();
    byText(".uc-pool-actions button", "Generate").click();
    await flush();
    const dialog = $("dialog.float-dialog");
    expect($("h1", dialog).textContent).toBe("Generate from dimensions");
    expect($(".uc-foot-msg", dialog).textContent).toBe("Nothing is written until you create");
    expect(footerButton("Create personas").disabled).toBe(true);
    byText("button", "Preview", dialog).click();
    await flush();
    const generates = () => calls.filter((c) => c.tool === "generate_personas");
    expect(generates().map((c) => c.body)).toEqual([{ strategy: "pairwise", limit: 100, dry_run: true }]);
    expect($(".uc-preview-summary", dialog).textContent).toContain("2 would be created");
    expect($$(".uc-preview-list li", dialog)).toHaveLength(2);
    expect(byText("button", "Preview again", dialog)).toBeTruthy();
    expect(store.personas).toHaveLength(3); // nothing written yet
    footerButton("Create 2 personas").click();
    await flush();
    expect(generates().map((c) => c.body)).toEqual([{ strategy: "pairwise", limit: 100, dry_run: true }, { strategy: "pairwise", limit: 100 }]);
    expect($(".uc-toast:not([hidden])").textContent).toContain("2 personas generated.");
    expect($("dialog")).toBeNull();
  });

  it("is off while no persona dimension exists", async () => {
    store.dimensions = [];
    await openPool();
    expect(byText(".uc-pool-actions button", "Generate").disabled).toBe(true);
  });
});

describe("saving paused", () => {
  it("the nav card's + and the header actions say why and open nothing", async () => {
    const reason = "Saving is paused until usecases/personas.json is fixed.";
    const original = globalThis.fetch;
    vi.stubGlobal("fetch", async (url, init) => {
      const res = await original(url, init);
      if (String(url).startsWith("/api/tools/list_use_cases")) {
        const data = await res.json();
        return { ok: true, status: 200, json: async () => ({ ...data, warnings: [{ kind: "invalid_file", target: "persona:x", message: "usecases/personas.json personas[0] (x) is not loaded: name: Invalid input" }] }) };
      }
      return res;
    });
    await openPool();
    for (const control of [$("[data-nav-add]"), byText(".uc-pool-actions button", "New persona"), $(".uc-persona-row"), $(".uc-persona-open")]) {
      expect(control.getAttribute("aria-disabled")).toBe("true");
      expect(control.dataset.tooltip).toBe(reason);
      control.click();
    }
    await flush();
    expect($("dialog")).toBeNull();
  });
});
