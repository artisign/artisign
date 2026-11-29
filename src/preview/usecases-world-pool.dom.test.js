// @vitest-environment jsdom
//
// The World pool in the pool shell (CHR-1313): the nav card, the header band, the three sections (cards and real tables), the empty
// guide, and the three dialogs end to end against a stateful fake daemon — create, edit and delete each kind (the refusal and
// "Delete anyway"), add a dimension from World, generate constellations as a dry run. Every write goes through the fixed wrappers of
// usecases-api.js; the pool is read through GET /api/world. Neutral library fixtures.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createUseCasesView } from "./usecases.js";
import { worldWarnings } from "./usecases-world-warnings.js";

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
const deletes = () => calls.filter((c) => c.tool === "delete_entity");

const dimensions = [
  { id: "household", name: "Household", scope: "constellations", values: [{ id: "two-parents", label: "Two parents" }, { id: "single-parent", label: "Single parent" }, { id: "blended", label: "Blended family" }] },
  { id: "channel", name: "Channel", scope: "personas", values: [{ id: "app", label: "App" }, { id: "letter", label: "Letter" }] },
];
const personas = [
  { id: "maria", name: "Maria", kind: "human", role: "Member", avatar: { emoji: "👩", color: "#4F7CAC" }, traits: { channel: "app" } },
  { id: "jon", name: "Jon", kind: "human", avatar: { emoji: "👨", color: "#6E8B3D" }, traits: {} },
];
const objects = [{ id: "policy", name: "Policy", fields: [{ name: "holder", type: "ref" }, { name: "premium", type: "number" }] }];
const sampleWorld = () => ({
  entities: [
    { id: "leo", name: "Leo", type: "Child", avatar: { emoji: "🧒" }, traits: { household: "two-parents" }, object: "policy" },
    { id: "library-card", name: "Library card", type: "Card", traits: {} },
    { id: "archive", name: "Archive", type: "Card", traits: {}, object: "gone" }, // named by no constellation, and its data object is gone
  ],
  relationship_types: [
    { id: "parent-of", label: "is parent of", inverse_label: "is child of", same_traits: ["household"], field: { object: "policy", name: "holder" } },
    { id: "holds", label: "holds", field: { object: "policy", name: "premium" } }, // a number field cannot hold a relationship
  ],
  constellations: [
    { id: "two-parents", name: "Two parents, one child", traits: { household: "two-parents" }, relationships: [{ from: "maria", type: "parent-of", to: "leo" }, { from: "jon", type: "parent-of", to: "leo", note: "Weekends" }] },
    { id: "twice", name: "Maria twice", traits: {}, relationships: [{ from: "maria", type: "holds", to: "maria" }, { from: "ghost", type: "holds", to: "library-card" }] },
    { id: "gen-single", name: "Household · Single parent", traits: { household: "single-parent" }, generated: true, relationships: [] },
  ],
});

const KINDS = { entity: "entities", relationship_type: "relationship_types", constellation: "constellations" };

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
      const total = body?.constellation ? (store.usage?.[body.constellation] ?? 2) : body?.entity ? 2 : 0;
      return json({ total, use_cases: [], counts: { use_cases: 0, personas: store.personas.length, dimensions: store.dimensions.length, data_objects: objects.length }, facets: { status: {}, group: {}, tag: {}, persona: {} }, personas: store.personas, dimensions: store.dimensions, data_objects: objects });
    }
    if (path === "/api/world") return json(store.world);
    if (path === "/api/tools/set_use_cases") {
      for (const key of Object.values(KINDS)) for (const entry of body[key] ?? []) store.world[key] = [...store.world[key].filter((x) => x.id !== entry.id), entry];
      for (const dimension of body.dimensions ?? []) store.dimensions = [...store.dimensions.filter((d) => d.id !== dimension.id), dimension];
      return json({ warnings: [] });
    }
    if (path === "/api/tools/delete_entity") {
      if (store.refusal && !body.force) return { ok: false, status: 409, json: async () => ({ code: "conflict", message: store.refusal(body) }) };
      const key = KINDS[body.kind];
      store.world[key] = store.world[key].filter((x) => x.id !== body.name);
      return json({ warnings: [] });
    }
    if (path === "/api/tools/generate_personas") {
      return json(body.dry_run ? { dry_run: true, strategy: "pairwise", total: 3, skipped_covered: 1, would_create: 2, constellations: [{ id: "gen-blended", name: "Household · Blended family", traits: { household: "blended" } }, { id: "gen-two", name: "Household · Two parents", traits: { household: "two-parents" } }] } : { created: 2, ids: ["gen-blended", "gen-two"] });
    }
    return json({});
  });
}

/** What the SSE event after a write does: the pool and the page are read again. */
const reload = async () => {
  view.onChange();
  await new Promise((r) => setTimeout(r, 200));
  await flush();
};

async function openWorld() {
  document.body.innerHTML = `<div id="root"></div>`;
  view = createUseCasesView({ rootEl: $("#root"), getProject: () => "/p", getProjectName: () => "demo", getScreens: () => [], fetchRender: async () => ({ ok: true, html: "" }), fetchScreenNodes: async () => ({ ok: true, nodes: [] }), openScreen: () => {} });
  await view.show();
  await flush();
  view.setSection("world");
  await flush();
}

beforeEach(() => {
  store = { personas: structuredClone(personas), dimensions: structuredClone(dimensions), world: sampleWorld() };
  stubDaemon();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("empty state", () => {
  const guide = () => $$(".uc-world-guide-steps li");

  it("an empty world.json shows the guide with the three steps in dependency order and the four create buttons", async () => {
    store.world = { entities: [], relationship_types: [], constellations: [] };
    await openWorld();
    expect($("#uc-world-guide-title").textContent).toBe("Describe the world your use cases start in");
    expect(guide().map((li) => $("b", li).textContent)).toEqual(["Add entities", "Name relationships", "Group them into constellations"]);
    expect($$(".uc-world-guide-steps button").map(labelOf)).toEqual(["New entity", "New relationship type", "Generate", "New constellation"]);
    expect($(".uc-ps")).toBeNull(); // no tables, no card grid
    expect($(".uc-pool-actions")?.children.length ?? 0).toBe(0); // the header offers nothing the guide does not
    expect($$("#uc-world-nav .uc-pool-section-head").map((el) => el.textContent)).toEqual(["Constellations0", "Entities0", "Relationship types0"]);
    expect($("#uc-world-nav").textContent).toContain("The world works without a data model");
  });

  it("a missing world.json reads the same as an empty one (the route answers empty lists)", async () => {
    store.world = { entities: [], relationship_types: [], constellations: [] }; // GET /api/world answers this without a file (Use-Cases-Spec §11)
    await openWorld();
    expect(calls.some((c) => c.path === "/api/world")).toBe(true);
    expect(guide()).toHaveLength(3);
  });

  it("each button opens its dialog", async () => {
    store.world = { entities: [], relationship_types: [], constellations: [] };
    await openWorld();
    const titles = [];
    for (const label of ["New entity", "New relationship type", "New constellation", "Generate"]) {
      byText(".uc-world-guide-steps button", label).click();
      await flush();
      titles.push($("dialog h1").textContent);
      footerButton(label === "Generate" ? "Close" : "Cancel").click();
      await flush();
    }
    expect(titles).toEqual(["New entity", "New relationship type", "New constellation", "Generate from dimensions"]);
  });
});

describe("nav card", () => {
  it("is titled World with every entry counted, the three sections with their counts and warning counts", async () => {
    await openWorld();
    const card = $("#uc-world-nav");
    expect(card.hidden).toBe(false);
    expect($(".float-card-title", card).textContent).toBe("World");
    expect($(".uc-pool-nav-count", card).textContent).toBe("8");
    expect($("[data-nav-add]", card).getAttribute("aria-label")).toBe("New constellation");
    expect($(".uc-pool-result", card).textContent).toBe("8 entries, 3 warnings");
    // the icon's name, the warning count, its hidden word, then the count of the section
    expect($$(".uc-pool-section-head", card).map((el) => el.textContent)).toEqual(["Constellationswarning1 warning3", "Entitieswarning1 warning3", "Relationship typeswarning1 warning2"]);
  });

  it("a row opens its dialog", async () => {
    await openWorld();
    $('#uc-world-nav .uc-persona-row[data-entity="leo"]').click();
    await flush();
    expect($("dialog h1").textContent).toBe("Edit entity");
    footerButton("Cancel").click();
    await flush();
    $('#uc-world-nav .uc-persona-row[data-type="parent-of"]').click();
    await flush();
    expect($("dialog h1").textContent).toBe("Edit relationship type");
    footerButton("Cancel").click();
    await flush();
    $('#uc-world-nav .uc-persona-row[data-constellation="two-parents"]').click();
    await flush();
    expect($("dialog h1").textContent).toBe("Edit constellation");
  });

  it("a row with a warning carries the amber mark and says so; searching narrows nav and page together", async () => {
    await openWorld();
    const row = $('#uc-world-nav .uc-persona-row[data-entity="archive"]');
    expect(row.classList.contains("has-warning")).toBe(true);
    expect($(".visually-hidden", row).textContent).toBe("Has a warning");
    type($("#uc-world-nav .uc-pool-find-input"), "weekend-not-here");
    expect($("#uc-world-nav .uc-pool-nav-list").textContent).toBe("No entry matches.");
    type($("#uc-world-nav .uc-pool-find-input"), "leo");
    expect($$("#uc-world-nav .uc-persona-row").map((r) => r.dataset.entity)).toEqual(["leo"]);
    expect($$("#uc-world-entities tbody tr[data-id]").map((r) => r.dataset.id)).toEqual(["leo"]);
    expect($("#uc-world-nav .uc-pool-result").textContent).toBe("1 of 8 entries");
    expect($(".uc-cstc-new")).toBeNull(); // no New tile while searching
  });
});

describe("header", () => {
  it("shows the constellation dimensions with how many constellations leave one open, and one dashed cell for the persona dimensions", async () => {
    await openWorld();
    const cells = $$(".uc-pool-band .uc-dimension-cell");
    expect(cells).toHaveLength(2);
    expect($(".uc-dim-title", cells[0]).textContent).toBe("Household");
    expect($$(".uc-value-chip-sm", cells[0]).map((c) => c.textContent.replace(/\s+/g, ""))).toEqual(["Twoparents1", "Singleparent1", "Blendedfamily0,noconstellationhasthisvalue"]);
    expect($(".uc-value-chip-sm.is-gap", cells[0]).textContent).toContain("Blended family");
    expect($(".uc-dim-note", cells[0]).textContent).toBe("1 constellation leaves it open.");
    expect(cells[1].classList.contains("is-other-scope")).toBe(true);
    expect($(".uc-dim-title", cells[1]).textContent).toBe("Persona dimensions");
    expect($$(".uc-value-chip-sm", cells[1]).map((c) => c.textContent)).toEqual(["Channel"]);
  });

  it("the cell of the persona dimensions links to Personas", async () => {
    await openWorld();
    byText(".uc-pool-band .uc-link-btn", "Personas").click();
    await flush();
    expect(view.section()).toBe("personas");
  });

  it("offers Dimension (ghost), Generate and New constellation (confirm), in that order", async () => {
    await openWorld();
    const buttons = $$(".uc-pool-actions button");
    expect(buttons.map(labelOf)).toEqual(["Dimension", "Generate", "New constellation"]);
    expect(buttons[0].classList.contains("dialog-btn--ghost")).toBe(true);
    expect(buttons[2].classList.contains("dialog-btn--confirm")).toBe(true);
  });

  it("Generate is off while no dimension describes constellations", async () => {
    store.dimensions = [dimensions[1]];
    await openWorld();
    const generate = byText(".uc-pool-actions button", "Generate");
    expect(generate.disabled).toBe(true);
    expect(generate.dataset.tooltip).toBe("Add a constellation dimension first");
    expect($(".uc-dim-empty").textContent).toContain("No constellation dimensions yet");
  });
});

describe("dimension dialog from World", () => {
  it("opens on Constellations, saves a dimension and returns to World", async () => {
    await openWorld();
    byText(".uc-pool-actions button", "Dimension").click();
    await flush();
    expect($("dialog h1").textContent).toBe("New dimension");
    expect($$("dialog .uc-segmented [aria-checked=true]").map((b) => b.textContent)).toEqual(["Constellations"]);
    const [name] = $$("dialog input[type=text]");
    type(name, "Region");
    const values = $$("dialog .uc-value-row input[type=text]");
    type(values[0], "North");
    type(values[1], "South");
    footerButton("Create dimension").click();
    await flush();
    const write = writes().at(-1).body;
    expect(write.dimensions[0]).toMatchObject({ id: "region", name: "Region", scope: "constellations" });
    expect(view.section()).toBe("world");
    expect($("dialog")).toBeNull();
    await reload();
    expect($$(".uc-pool-band .uc-dim-title").map((t) => t.textContent)).toContain("Region");
  });

  it("the pencil of a cell edits that dimension", async () => {
    await openWorld();
    $('.uc-dimension-cell[data-dimension="household"] .uc-dim-edit').click();
    await flush();
    expect($("dialog h1").textContent).toBe("Edit dimension");
    expect($("dialog input[type=text]").value).toBe("Household");
  });
});

describe("sections", () => {
  it("are three headed sections: Constellations as a card grid with a dashed New tile, Entities and Relationship types as tables", async () => {
    await openWorld();
    expect($$(".uc-ps-title").map((h) => h.textContent)).toEqual(["Constellations", "Entities", "Relationship types"]);
    expect($$(".uc-cstc").map((c) => c.dataset.constellation)).toEqual(["two-parents", "twice", "gen-single"]);
    expect($(".uc-cstc-grid .uc-pool-new-tile").textContent).toContain("New constellation");
    expect($$("#uc-world-entities table, #uc-world-relationship-types table")).toHaveLength(2);
    expect($$(".uc-ps-actions button").map(labelOf)).toEqual(["New entity", "New relationship type"]); // the New buttons sit in their section heads
  });

  it("the entity table keeps name, type, id, traits and data object, with a row header per row", async () => {
    await openWorld();
    const table = $("#uc-world-entities table");
    expect($$("thead th", table).map((th) => `${th.textContent}:${th.getAttribute("scope")}`)).toEqual(["Name:col", "Type:col", "ID:col", "Traits:col", "Data object:col"]);
    const leo = $("tr[data-id=leo]", table);
    expect($("th", leo).getAttribute("scope")).toBe("row");
    expect($$("td", leo).map((td) => td.textContent.replace(/\s+/g, " ").trim())).toEqual(["Child", "leo", "HouseholdTwo parents", "policy"]);
    expect($$("tbody th[scope=row]", table).length).toBe($$("tbody tr[data-id]", table).length);
  });

  it("the relationship type table keeps label, inverse label, id, both ends share and data field; an unset inverse label stays None, never derived", async () => {
    await openWorld();
    const table = $("#uc-world-relationship-types table");
    expect($$("thead th", table).map((th) => th.textContent)).toEqual(["Label", "Inverse label", "ID", "Both ends share", "Data field"]);
    expect($$("td", $("tr[data-id=parent-of]", table)).map((td) => td.textContent.replace(/\s+/g, " ").trim())).toEqual(["is child of", "parent-of", "Household", "policy.holder"]);
    expect($$("td", $("tr[data-id=holds]", table))[0].textContent).toBe("None");
  });

  it("a warning row is a second row across the columns, tied to its entry", async () => {
    await openWorld();
    const table = $("#uc-world-entities table");
    const row = $("tr[data-id=archive]", table);
    expect(row.classList.contains("has-warning")).toBe(true);
    const warning = row.nextElementSibling;
    expect(warning.dataset.warningFor).toBe("archive");
    expect($("td", warning).getAttribute("colspan")).toBe("5");
    expect(warning.textContent).toContain("Not part of any constellation. Add it to one, or delete it.");
    expect(warning.textContent).toContain("Its data object gone no longer exists.");
    expect($(".uc-ps-open", row).getAttribute("aria-describedby")).toBe($("td", warning).id);
    // an entry without a warning has no second row
    expect($("tr[data-id=leo]", table).nextElementSibling.dataset.id).toBe("library-card");
    const types = $("#uc-world-relationship-types table");
    expect($("tr[data-id=holds]", types).nextElementSibling.textContent).toContain("policy.premium is a number field. A relationship maps to a ref or list field.");
  });

  it("a warning card rings the constellation and says what is off; a generated one is dashed and marked", async () => {
    await openWorld();
    const card = $('.uc-cstc[data-constellation="twice"]');
    expect(card.classList.contains("has-warning")).toBe(true);
    expect($(".uc-pool-card-warning", card).textContent).toContain("Maria holds Maria: both ends of a relationship are the same participant.");
    expect($(".uc-pool-card-warning", card).textContent).toContain("ghost is neither a persona nor an entity.");
    expect($('.uc-cstc[data-constellation="two-parents"]').classList.contains("has-warning")).toBe(false);
    const generated = $('.uc-cstc[data-constellation="gen-single"]');
    expect(generated.classList.contains("is-generated")).toBe(true);
    expect($(".uc-pool-generated", generated).textContent).toContain("Generated");
    expect($(".uc-cstc-summary", generated).textContent).toBe("No relationships yet. Add who takes part.");
  });

  it("cards show traits, members and counts; an unknown participant keeps its orphan mark", async () => {
    await openWorld();
    const card = $('.uc-cstc[data-constellation="two-parents"]');
    expect($(".uc-pool-traits", card).textContent).toBe("HouseholdTwo parents");
    expect($(".uc-cstc-summary", card).textContent).toBe("3 members, 2 relationships");
    expect($$(".uc-cstc-faces .uc-avatar", card)).toHaveLength(3);
    const twice = $('.uc-cstc[data-constellation="twice"]');
    const unknown = $('[data-orphan="participant"]', twice);
    expect(unknown.dataset.kind).toBe("unknown");
    expect($(".uc-visually-hidden", unknown).textContent).toContain("neither a persona nor an entity");
    expect($(".uc-pool-traits", twice).textContent).toBe("No traits, fits any dimension value");
  });

  it("each card says in how many use cases its constellation is named, read once per card", async () => {
    store.usage = { "two-parents": 1, twice: 0 };
    await openWorld();
    const text = (id) => $(`.uc-cstc[data-constellation="${id}"] .uc-pool-card-usage-text`).textContent;
    expect(text("two-parents")).toBe("In 1 use case");
    expect(text("twice")).toBe("Not used in any use case yet");
    expect(text("gen-single")).toBe("In 2 use cases");
    const reads = () => calls.filter((c) => c.tool === "list_use_cases" && c.body.constellation).length;
    expect(reads()).toBe(3);
    type($("#uc-world-nav .uc-pool-find-input"), "maria"); // a redraw asks nothing again
    await flush();
    expect(reads()).toBe(3);
  });

  it("an entity whose data object is gone keeps the orphan mark in its row", async () => {
    await openWorld();
    expect($('tr[data-id=archive] [data-orphan="entity_object"]').textContent).toContain("gone");
  });
});

describe("worldWarnings", () => {
  const pool = (world = store.world) => ({ world, personasById: new Map(store.personas.map((p) => [p.id, p])), dimensionsById: new Map(store.dimensions.map((d) => [d.id, d])), objectsById: new Map(objects.map((o) => [o.id, o])) });

  it("judges entities, relationship types and constellations like the tools do", () => {
    const warnings = worldWarnings(store.world, pool());
    expect([...warnings.entities.keys()]).toEqual(["archive"]);
    expect([...warnings.relationship_types.keys()]).toEqual(["holds"]);
    expect([...warnings.constellations.keys()]).toEqual(["twice"]);
  });

  it("a data object is only missing while the pool has data objects at all", () => {
    const none = { ...pool(), objectsById: new Map() };
    const lonely = { ...store.world, entities: [{ id: "x", name: "X", object: "gone", traits: {} }], constellations: [{ id: "c", name: "C", traits: {}, relationships: [{ from: "x", type: "holds", to: "maria" }] }] };
    const warnings = worldWarnings(lonely, { ...none, world: lonely });
    expect(warnings.entities.size).toBe(0);
  });

  it("flags a trait value the dimension no longer has, and members that differ on a shared dimension", () => {
    const world = { entities: [{ id: "a", name: "A", traits: { household: "blended" } }], relationship_types: [{ id: "next-to", label: "is next to", same_traits: ["household"] }], constellations: [{ id: "c", name: "C", traits: { household: "gone" }, relationships: [{ from: "a", type: "next-to", to: "b" }] }, { id: "d", name: "D", traits: {}, relationships: [{ from: "a", type: "next-to", to: "b" }] }] };
    world.entities.push({ id: "b", name: "B", traits: { household: "two-parents" } });
    const warnings = worldWarnings(world, pool(world));
    expect(warnings.constellations.get("c")).toContain("Household has no value gone.");
    expect(warnings.constellations.get("d")[0]).toContain("A and B differ on Household");
  });
});

describe("entity dialog", () => {
  it("creates an entity through set_use_cases { entities } with the Stitch float dialog", async () => {
    await openWorld();
    byText(".uc-ps-actions button", "New entity").click();
    await flush();
    const dialog = $("dialog");
    expect(dialog.classList.contains("float-dialog")).toBe(true);
    expect($$(".uc-label", dialog).map((l) => l.textContent)).toEqual(["Icon", "Name", "Type", "ID", "Description", "Data object"]);
    type($("input[autofocus]", dialog), "Reading room");
    type($$("input[list]", dialog)[0], "Room");
    footerButton("Create entity").click();
    await flush();
    expect(writes().at(-1).body).toEqual({ entities: [{ id: "reading-room", name: "Reading room", type: "Room" }] });
    expect($(".uc-toast").textContent).toContain("Entity saved.");
    await reload();
    expect($('#uc-world-entities tr[data-id="reading-room"]')).not.toBeNull();
  });

  it("offers the types already in the pool and only the constellation dimensions as traits", async () => {
    await openWorld();
    byText(".uc-ps-actions button", "New entity").click();
    await flush();
    expect($$("datalist option").map((o) => o.value)).toEqual(["Child", "Card"]);
    expect($$(".uc-trait-grid .uc-trait-label").map((l) => l.textContent)).toEqual(["Household"]);
  });

  it("edits an entity: the fields come from the stored entity, the footer says where it is used, the id is fixed", async () => {
    await openWorld();
    $("#uc-world-entities tr[data-id=leo] .uc-link-row").click();
    await flush();
    expect($("dialog h1").textContent).toBe("Edit entity");
    expect($("dialog input[autofocus]").value).toBe("Leo");
    expect($("dialog input.uc-mono").readOnly).toBe(true);
    expect($(".uc-foot-msg").textContent).toContain("In 1 constellation");
    type($("dialog input[autofocus]"), "Leo K.");
    footerButton("Save entity").click();
    await flush();
    expect(writes().at(-1).body.entities[0]).toMatchObject({ id: "leo", name: "Leo K.", type: "Child", object: "policy" });
  });

  it("deletes: the first answer names the entity kind; a refusal lists what uses it and Delete anyway repeats it with force", async () => {
    store.refusal = (body) => `entity "${body.name}" is still referenced by 2 use cases: borrow-book, return-book`;
    await openWorld();
    $("#uc-world-entities tr[data-id=library-card] .uc-link-row").click();
    await flush();
    footerButton("Delete").click();
    await flush();
    footerButton("Delete Library card").click();
    await flush();
    expect(deletes().at(-1).body).toEqual({ kind: "entity", name: "library-card" });
    expect($(".uc-foot-msg").textContent).toContain("is still used by 2 use cases: Borrow book, Return book.");
    footerButton("Keep it").click();
    await flush();
    footerButton("Delete").click();
    await flush();
    footerButton("Delete Library card").click();
    await flush();
    footerButton("Delete anyway").click();
    await flush();
    expect(deletes().at(-1).body).toEqual({ kind: "entity", name: "library-card", force: true });
    expect($("dialog")).toBeNull();
    await reload();
    expect($("#uc-world-entities tr[data-id=library-card]")).toBeNull();
  });
});

describe("relationship type dialog", () => {
  it("creates a type with label, inverse label, id and the Reads as preview; the inverse label is never derived", async () => {
    await openWorld();
    byText(".uc-ps-actions button", "New relationship type").click();
    await flush();
    const dialog = $("dialog");
    const [label, inverse] = $$("input[type=text]", dialog);
    type(label, "borrows");
    expect($("input.uc-mono", dialog).value).toBe("borrows");
    expect(inverse.value).toBe(""); // not derived from the label
    expect($(".uc-reads", dialog).textContent).toContain("Maria—borrows");
    expect($$(".uc-reads-line", dialog)).toHaveLength(1); // no inverse line without an inverse label
    type(inverse, "is borrowed by");
    expect($$(".uc-reads-line", dialog)).toHaveLength(2);
    footerButton("Create relationship type").click();
    await flush();
    expect(writes().at(-1).body).toEqual({ relationship_types: [{ id: "borrows", label: "borrows", inverse_label: "is borrowed by" }] });
    await reload();
    expect($('#uc-world-relationship-types tr[data-id="borrows"]')).not.toBeNull();
  });

  it("edits one and deletes it with a forced delete after the refusal", async () => {
    store.refusal = (body) => `relationship_type "${body.name}" is still referenced by 1 constellation: two-parents`;
    await openWorld();
    $("#uc-world-relationship-types tr[data-id=parent-of] .uc-link-row").click();
    await flush();
    expect($("dialog h1").textContent).toBe("Edit relationship type");
    expect($(".uc-foot-msg").textContent).toBe("Used in 1 constellation");
    expect($$("dialog .uc-share-row input")[0].checked).toBe(true);
    footerButton("Delete").click();
    await flush();
    footerButton("Delete is parent of").click();
    await flush();
    expect(deletes().at(-1).body).toEqual({ kind: "relationship_type", name: "parent-of" });
    footerButton("Delete anyway").click();
    await flush();
    expect(deletes().at(-1).body).toEqual({ kind: "relationship_type", name: "parent-of", force: true });
    await reload();
    expect($("#uc-world-relationship-types tr[data-id=parent-of]")).toBeNull();
  });

  it("saves an edit that changes the label and keeps the stored inverse label", async () => {
    await openWorld();
    $("#uc-world-relationship-types tr[data-id=parent-of] .uc-link-row").click();
    await flush();
    type($$("dialog input[type=text]")[0], "is a parent of");
    footerButton("Save relationship type").click();
    await flush();
    expect(writes().at(-1).body.relationship_types[0]).toMatchObject({ id: "parent-of", label: "is a parent of", inverse_label: "is child of", same_traits: ["household"] });
  });
});

describe("constellation dialog", () => {
  it("creates a constellation with relationship rows and a note, and shows its read-only members", async () => {
    await openWorld();
    byText(".uc-pool-actions button", "New constellation").click();
    await flush();
    const dialog = $("dialog");
    expect(dialog.classList.contains("is-wide")).toBe(true);
    type($("input[autofocus]", dialog), "Single parent, one child");
    byText(".uc-rel-rows .uc-link-btn", "Add relationship").click();
    await flush();
    const row = $(".uc-rel-row", dialog);
    const [from, relation, to] = $$("select", row);
    type(from, "maria");
    type(relation, "parent-of");
    type(to, "leo");
    type($("input[type=text]", row), "Primary caregiver");
    expect($$(".uc-rel-members .uc-participant-name", dialog).map((n) => n.textContent)).toEqual(["Maria", "Leo"]);
    expect($(".uc-rel-members").textContent).toContain("read-only");
    expect($$(".uc-rel-members input, .uc-rel-members select")).toHaveLength(0);
    footerButton("Create constellation").click();
    await flush();
    expect(writes().at(-1).body).toEqual({ constellations: [{ id: "single-parent-one-child", name: "Single parent, one child", relationships: [{ from: "maria", type: "parent-of", to: "leo", note: "Primary caregiver" }] }] });
    await reload();
    expect($('.uc-cstc[data-constellation="single-parent-one-child"]')).not.toBeNull();
  });

  it("a row with a problem turns its select amber and says why, the footer counts the warnings and Save stays possible", async () => {
    await openWorld();
    $('.uc-cstc[data-constellation="twice"] .uc-persona-open').click();
    await flush();
    const rows = $$(".uc-rel-row");
    const [first, second] = rows;
    expect($$("select", first)[2].classList.contains("is-warning")).toBe(true); // To is Maria again
    expect($(".uc-field-warn", first).hidden).toBe(false);
    expect($(".uc-field-warn", first).textContent).toBe("Maria holds Maria: both ends of a relationship are the same participant. Pick another participant for To, or remove the row.");
    expect(first.getAttribute("aria-describedby")).toBe($(".uc-field-warn", first).id);
    expect($$("select", second)[0].classList.contains("is-warning")).toBe(true); // ghost is no participant
    expect($(".uc-foot-msg").textContent).toBe("2 warnings · you can save anyway");
    expect(footerButton("Save constellation").disabled).toBe(false);
    type($$("select", first)[2], "library-card");
    expect($$("select", first)[2].classList.contains("is-warning")).toBe(false);
    expect($(".uc-foot-msg").textContent).toBe("1 warning · you can save anyway");
  });

  it("edits one (traits, notes survive) and deletes it with a forced delete after the refusal", async () => {
    store.refusal = (body) => `constellation "${body.name}" is still referenced by 1 use case: borrow-book`;
    await openWorld();
    $('.uc-cstc[data-constellation="two-parents"] .uc-persona-open').click();
    await flush();
    expect($("dialog h1").textContent).toBe("Edit constellation");
    expect($("dialog .uc-trait-grid select").value).toBe("two-parents");
    expect($(".uc-foot-msg").textContent).toBe("Used by 2 use cases"); // a read of the list, the usage line of the footer
    type($("dialog input[autofocus]"), "Two parents");
    footerButton("Save constellation").click();
    await flush();
    const saved = writes().at(-1).body.constellations[0];
    expect(saved).toMatchObject({ id: "two-parents", name: "Two parents", traits: { household: "two-parents" } });
    expect(saved.relationships[1]).toEqual({ from: "jon", type: "parent-of", to: "leo", note: "Weekends" });
    $('.uc-cstc[data-constellation="gen-single"] .uc-persona-open').click();
    await flush();
    footerButton("Delete").click();
    await flush();
    footerButton("Delete Household · Single parent").click();
    await flush();
    expect(deletes().at(-1).body).toEqual({ kind: "constellation", name: "gen-single" });
    footerButton("Delete anyway").click();
    await flush();
    expect(deletes().at(-1).body).toEqual({ kind: "constellation", name: "gen-single", force: true });
    await reload();
    expect($('.uc-cstc[data-constellation="gen-single"]')).toBeNull();
  });
});

describe("generate constellations", () => {
  it("opens on Constellations with the strategy, the dimensions and the limit, and a dry run writes nothing", async () => {
    await openWorld();
    byText(".uc-pool-actions button", "Generate").click();
    await flush();
    expect($("dialog h1").textContent).toBe("Generate from dimensions");
    expect($$("dialog .uc-segmented [aria-checked=true]").map((b) => b.textContent)).toEqual(["Constellations", "Pairwise (recommended)"]);
    expect($$("dialog .uc-gen-dims input").map((i) => i.checked)).toEqual([true]); // only the constellation dimension
    expect(footerButton("Create constellations").disabled).toBe(true); // dry run first
    byText("dialog button", "Preview").click();
    await flush();
    const dry = calls.find((c) => c.tool === "generate_personas");
    expect(dry.body).toEqual({ strategy: "pairwise", target: "constellations", limit: 100, dry_run: true });
    expect($(".uc-preview").textContent).toContain("Household · Blended family");
    expect(calls.some((c) => c.tool === "generate_personas" && !c.body.dry_run)).toBe(false);
    expect(footerButton("Create 2 constellations").disabled).toBe(false);
    footerButton("Create 2 constellations").click();
    await flush();
    const real = calls.filter((c) => c.tool === "generate_personas").at(-1);
    expect(real.body).toMatchObject({ target: "constellations" });
    expect(real.body.dry_run).toBeUndefined();
    expect($(".uc-toast").textContent).toContain("2 constellations generated.");
  });
});

describe("usage lines of the cards read only what is in view", () => {
  let observers;
  beforeEach(() => {
    observers = [];
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback) { this.callback = callback; this.targets = new Set(); observers.push(this); }
      observe(el) { this.targets.add(el); }
      disconnect() { this.targets.clear(); }
    });
  });
  const reads = () => calls.filter((c) => c.tool === "list_use_cases" && c.body.constellation);
  const see = (ids, isIntersecting = true) => {
    const observer = observers.at(-1);
    const entries = [...observer.targets].filter((el) => ids.includes(el.dataset.constellation)).map((target) => ({ target, isIntersecting }));
    observer.callback(entries);
  };

  it("reads nothing for cards that are off screen, and a count stays when its card leaves and comes back", async () => {
    await openWorld();
    expect(reads()).toHaveLength(0);
    see(["two-parents"]);
    await flush();
    expect(reads().map((c) => c.body.constellation)).toEqual(["two-parents"]);
    see(["two-parents"], false);
    see(["two-parents"]);
    await flush();
    expect(reads()).toHaveLength(1);
    expect($('.uc-cstc[data-constellation="two-parents"] .uc-pool-card-usage-text').textContent).toBe("In 2 use cases");
    expect($('.uc-cstc[data-constellation="twice"] .uc-pool-card-usage-text').textContent.trim()).toBe("");
  });

  it("never has more than four reads in flight", async () => {
    store.world.constellations = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, name: `C${i}`, traits: {}, relationships: [] }));
    const base = globalThis.fetch;
    let inFlight = 0;
    let peak = 0;
    vi.stubGlobal("fetch", async (url, init) => {
      if (String(url).includes("list_use_cases") && JSON.parse(init.body).constellation) {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 10));
        inFlight--;
      }
      return base(url, init);
    });
    await openWorld();
    see(store.world.constellations.map((c) => c.id));
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 15));
    expect(peak).toBeLessThanOrEqual(4);
    expect(reads()).toHaveLength(12);
  });

  it("a reload of the world drops the old counts and asks again only for the cards then in view", async () => {
    await openWorld();
    see(["two-parents", "twice"]);
    await flush();
    expect(reads()).toHaveLength(2);
    await reload();
    expect(reads()).toHaveLength(2); // the new page asks nothing until a card is seen
    see(["twice"]);
    await flush();
    expect(reads().map((c) => c.body.constellation)).toEqual(["two-parents", "twice", "twice"]);
  });
});

describe("paging", () => {
  it("shows constellation cards in pages and grows by Show more", async () => {
    store.world.constellations = Array.from({ length: 60 }, (_, i) => ({ id: `gen-${i}`, name: `Generated ${i}`, traits: {}, generated: true, relationships: [] }));
    await openWorld();
    expect($$(".uc-cstc")).toHaveLength(24);
    expect($(".uc-ps .uc-show-more").textContent).toBe("Show 36 more of 36");
    $(".uc-ps .uc-show-more").click();
    expect($$(".uc-cstc")).toHaveLength(60);
    expect($("#uc-world-nav .uc-pool-more")).not.toBeNull(); // the nav list pages as well
  });
});
