// @vitest-environment jsdom
//
// The data objects pool in the pool shell (CHR-1314): the nav card (search, a row opens the dialog), the cards with their Field · Type ·
// Example tables, the empty state, and the object dialog end to end against a stateful fake daemon — create, edit and delete an object
// (the refusal and "Delete anyway"), an enum field. Every write goes through the fixed wrappers of usecases-api.js (ADR-010).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createUseCasesView } from "./usecases.js";
import { personas, dimensions } from "./usecases.test-helper.js";

let calls;
let store;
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
const footerButton = (label) => $$("dialog .uc-foot-actions button").find((b) => b.textContent === label);
const writes = () => calls.filter((c) => c.tool === "set_use_cases");
const LONG = "/Users/sol/coffee-finder/design/with/a/very/long/path/that/never/fits/in/a/card";

const baseObjects = () => [
  { id: "project", name: "Project", description: "A folder with screens.", fields: [{ name: "name", type: "string", example: "coffee-finder" }, { name: "root", type: "string", example: LONG }, { name: "kind", type: "enum", values: ["state", "overlay", "step"], example: "state" }, { name: "owner", type: "ref", ref: "person" }] },
  { id: "person", name: "Person", fields: [{ name: "email", type: "string", example: "sol@example.com" }] },
  { id: "empty-one", name: "Empty one", fields: [] },
];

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
      return json({ total: 0, use_cases: [], counts: { use_cases: 0, personas: personas.length, dimensions: dimensions.length, data_objects: store.objects.length }, facets: { status: {}, group: {}, tag: {}, persona: {} }, personas, dimensions, data_objects: store.objects });
    }
    if (path === "/api/world") return json({ entities: [], relationship_types: [], constellations: [] });
    if (path === "/api/tools/set_use_cases") {
      for (const object of body.data_objects ?? []) store.objects = [...store.objects.filter((o) => o.id !== object.id), object];
      return json({ warnings: [] });
    }
    if (path === "/api/tools/delete_entity") {
      if (store.refusal && !body.force) return { ok: false, status: 409, json: async () => ({ code: "conflict", message: store.refusal }) };
      store.objects = store.objects.filter((o) => o.id !== body.name);
      return json({ warnings: [] });
    }
    return json({});
  });
}

async function openPool() {
  document.body.innerHTML = `<div id="root"></div>`;
  view = createUseCasesView({ rootEl: $("#root"), getProject: () => "/p", getProjectName: () => "demo", getScreens: () => [], fetchRender: async () => ({ ok: true, html: "" }), fetchScreenNodes: async () => ({ ok: true, nodes: [] }), openScreen: () => {} });
  await view.show();
  await flush();
  view.setSection("objects");
  await flush();
}

beforeEach(() => {
  store = { objects: baseObjects() };
  stubDaemon();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("page", () => {
  it("shows the Data objects view under a bare header with a visible h1 and New data object; the view switch has it selected", async () => {
    await openPool();
    expect($$("#uc-view-switch [aria-selected=true]").map((t) => t.dataset.view)).toEqual(["objects"]);
    expect($('nav[aria-label="Pools"]')).toBeNull(); // CHR-1327: the in-panel tab bar is gone
    expect($("h1.uc-pool-title").textContent).toBe("Data objects");
    expect($(".uc-pool-header").dataset.variant).toBe("pool-bare");
    expect($(".uc-pool-band")).toBeNull();
    expect($(".uc-root").dataset.shell).toBe("pool");
    expect($$(".uc-pool-actions button").map((b) => b.textContent)).toEqual(["add_circleNew data object"]);
    expect($("#uc-objects-nav").hidden).toBe(false);
    expect($("#uc-personas-nav").hidden).toBe(true);
  });
});

describe("nav card", () => {
  it("lists every object with its field count and opens the object dialog from a row", async () => {
    await openPool();
    const card = $("#uc-objects-nav");
    expect($(".float-card-title", card).textContent).toBe("Data objects");
    expect($(".uc-pool-nav-count", card).textContent).toBe("3");
    expect($("[data-nav-add]", card).getAttribute("aria-label")).toBe("New data object");
    expect($(".uc-pool-result", card).textContent).toBe("3 data objects");
    expect($$(".uc-object-row", card).map((row) => `${$(".uc-persona-row-name", row).textContent}|${$(".uc-persona-row-role", row).textContent}`)).toEqual(["Project|4 fields", "Person|1 field", "Empty one|0 fields"]);
    $('.uc-object-row[data-object="person"]', card).click();
    await flush();
    expect($("dialog.float-dialog h1").textContent).toBe("Edit data object");
    expect($("dialog input.uc-mono").value).toBe("person");
  });

  it("searches ids, names, descriptions and field names; the cards follow, and nothing matching says so", async () => {
    await openPool();
    const find = $(".uc-pool-find-input", $("#uc-objects-nav"));
    type(find, "email");
    expect($$(".uc-object-row").map((r) => r.dataset.object)).toEqual(["person"]);
    expect($("#uc-objects-nav .uc-pool-result").textContent).toBe("1 of 3 data objects");
    expect($$(".uc-object-card").map((c) => c.dataset.object)).toEqual(["person"]);
    type(find, "folder");
    expect($$(".uc-object-card").map((c) => c.dataset.object)).toEqual(["project"]);
    type(find, "nothing-like-this");
    expect($("#uc-objects-nav .uc-pool-nav-list").textContent).toBe("No data object matches.");
    expect($(".uc-object-empty").textContent).toBe("No data object matches.");
    type(find, "");
    expect($$(".uc-object-card").length).toBe(3);
  });

  it("the + adds an object", async () => {
    await openPool();
    $("#uc-objects-nav [data-nav-add]").click();
    await flush();
    expect($("dialog h1").textContent).toBe("New data object");
  });
});

describe("object cards", () => {
  it("are a grid of cards with a Field · Type · Example table; the pencil edits", async () => {
    await openPool();
    expect($(".uc-object-grid")).not.toBeNull();
    const card = $('.uc-object-card[data-object="project"]');
    expect($(".uc-object-name", card).textContent).toBe("Project");
    expect($(".uc-object-code", card).textContent).toBe("project");
    expect($(".uc-object-desc", card).textContent).toBe("A folder with screens.");
    expect($$("thead th", card).map((th) => th.textContent)).toEqual(["Field", "Type", "Example"]);
    expect($$("tbody tr", card).map((tr) => $$("th, td", tr).map((c) => c.textContent))).toEqual([
      ["name", "string", "coffee-finder"],
      ["root", "string", LONG],
      ["kind", "enumstate, overlay, step", "state"],
      ["owner", "ref → person", "—"],
    ]);
    $(".uc-io-pencil", card).click();
    await flush();
    expect($("dialog h1").textContent).toBe("Edit data object");
    expect($("dialog input[autofocus]").value).toBe("Project");
  });

  it("keeps a long example whole in the DOM for the ellipsis (full value as the tooltip), puts enum values under the type, and says No fields yet", async () => {
    await openPool();
    const root = $('.uc-object-card[data-object="project"] tr:nth-child(2) .uc-object-example');
    expect($(".uc-object-example-text", root).textContent).toBe(LONG);
    expect(root.dataset.tooltip).toBe(LONG);
    const enumType = $('.uc-object-card[data-object="project"] tr:nth-child(3) .uc-object-type');
    expect($(".uc-object-values", enumType).textContent).toBe("state, overlay, step");
    expect($('.uc-object-card[data-object="empty-one"] tbody').textContent).toBe("No fields yet.");
  });
});

describe("empty pool", () => {
  it("is one line plus New data object", async () => {
    store.objects = [];
    await openPool();
    expect($(".uc-object-empty p").textContent).toBe("No data objects yet. Define one for each kind of data your flows touch.");
    expect($("#uc-objects-nav .uc-pool-nav-list").textContent).toBe("No data objects yet.");
    const add = $(".uc-object-empty button");
    expect(add.textContent).toBe("add_circleNew data object");
    add.click();
    await flush();
    expect($("dialog h1").textContent).toBe("New data object");
  });
});

describe("object dialog", () => {
  it("is a float dialog with the id fixed in edit mode, the field header and a count in the status line", async () => {
    await openPool();
    $('.uc-object-card[data-object="project"] .uc-io-pencil').click();
    await flush();
    const dialog = $("dialog");
    expect(dialog.classList.contains("float-dialog")).toBe(true);
    expect($(".float-dialog-sub", dialog).textContent).toBe("A record your use cases read or write, with typed fields and example values.");
    expect($$("input.uc-mono", dialog).find((i) => i.value === "project").readOnly).toBe(true);
    expect($$(".uc-field-head span", dialog).map((s) => s.textContent).filter(Boolean)).toEqual(["Name", "Type", "Values or target", "Example"]);
    expect($$(".uc-field-row[role=group]", dialog).length).toBe(4);
    expect($(".uc-foot-msg", dialog).textContent).toBe("4 fields");
  });

  it("creates an object: id derived from the name, written through set_use_cases { data_objects }", async () => {
    await openPool();
    $(".uc-pool-actions button").click();
    await flush();
    type($("dialog input[autofocus]"), "Library card");
    const row = $(".uc-field-row[role=group]");
    type($("input[aria-label='Field 1 name']", row), "number");
    type($("select[aria-label='Field 1 type']", row), "number");
    type($("input[aria-label='Field 1 example']", row), "42");
    footerButton("Create data object").click();
    await flush();
    expect(writes()).toHaveLength(1);
    expect(writes()[0].body).toEqual({ data_objects: [{ id: "library-card", name: "Library card", fields: [{ name: "number", type: "number", example: 42 }] }] });
    expect($("dialog")).toBeNull();
  });

  it("edits an object: the stored id stays, + Field adds a row, remove drops one", async () => {
    await openPool();
    $('.uc-object-card[data-object="person"] .uc-io-pencil').click();
    await flush();
    $(".uc-field-add").click();
    type($("input[aria-label='Field 2 name']"), "phone");
    type($("input[aria-label='Field 2 example']"), "555-0100");
    expect($(".uc-foot-msg").textContent).toBe("2 fields");
    $("button[aria-label='Remove field 1']").click();
    expect($(".uc-foot-msg").textContent).toBe("1 field");
    footerButton("Save data object").click();
    await flush();
    expect(writes()[0].body.data_objects[0]).toEqual({ id: "person", name: "Person", fields: [{ name: "phone", type: "string", example: "555-0100" }] });
  });

  it("an enum field takes comma separated values and offers them as the example", async () => {
    await openPool();
    $(".uc-pool-actions button").click();
    await flush();
    type($("dialog input[autofocus]"), "Ticket");
    const row = $(".uc-field-row[role=group]");
    type($("input[aria-label='Field 1 name']", row), "status");
    expect($("input[aria-label='Field 1 values']", row)).toBeNull();
    type($("select[aria-label='Field 1 type']", row), "enum");
    type($("input[aria-label='Field 1 values']", row), "open, resolved");
    const example = $("select[aria-label='Field 1 example']", row);
    expect($$("option", example).map((o) => o.value)).toEqual(["", "open", "resolved"]);
    type(example, "resolved");
    footerButton("Create data object").click();
    await flush();
    expect(writes()[0].body.data_objects[0]).toEqual({ id: "ticket", name: "Ticket", fields: [{ name: "status", type: "enum", values: ["open", "resolved"], example: "resolved" }] });
  });

  it("a ref field picks a data object as its target", async () => {
    await openPool();
    $('.uc-object-card[data-object="person"] .uc-io-pencil').click();
    await flush();
    $(".uc-field-add").click();
    type($("input[aria-label='Field 2 name']"), "boss");
    type($("select[aria-label='Field 2 type']"), "ref");
    expect($$("select[aria-label='Field 2 ref'] option").map((o) => o.value)).toEqual(["", "project", "person", "empty-one"]);
    type($("select[aria-label='Field 2 ref']"), "person");
    footerButton("Save data object").click();
    await flush();
    expect(writes()[0].body.data_objects[0].fields[1]).toEqual({ name: "boss", type: "ref", ref: "person" });
  });

  it("an empty name blocks Save and says why", async () => {
    await openPool();
    $(".uc-pool-actions button").click();
    await flush();
    expect(footerButton("Create data object").disabled).toBe(true);
    type($("dialog input[autofocus]"), "  ");
    expect($(".uc-foot-msg").textContent).toBe("A name is required.");
    expect(writes()).toHaveLength(0);
  });

  it("deletes after an inline confirmation through delete_entity { data_object }", async () => {
    await openPool();
    $('.uc-object-card[data-object="person"] .uc-io-pencil').click();
    await flush();
    footerButton("Delete").click();
    expect($(".uc-foot-msg").textContent).toContain("Delete Person?");
    expect($("dialog")).not.toBeNull(); // nothing is gone until the second click
    expect(calls.filter((c) => c.tool === "delete_entity")).toHaveLength(0);
    footerButton("Delete Person").click();
    await flush();
    expect(calls.filter((c) => c.tool === "delete_entity").map((c) => c.body)).toEqual([{ kind: "data_object", name: "person" }]);
    expect($("dialog")).toBeNull();
  });

  it("a refused delete lists what refers to it and offers Delete anyway, which repeats it with force", async () => {
    store.refusal = "Cannot delete data object person: referenced by 1 use case (borrow).";
    await openPool();
    $('.uc-object-card[data-object="person"] .uc-io-pencil').click();
    await flush();
    footerButton("Delete").click();
    footerButton("Delete Person").click();
    await flush();
    expect($("dialog")).not.toBeNull();
    expect($(".uc-foot-msg").textContent).toContain("Delete anyway");
    expect($$("dialog .uc-foot-actions button").map((b) => b.textContent)).toEqual(["Keep it", "Delete anyway"]);
    expect(store.objects.some((o) => o.id === "person")).toBe(true);
    footerButton("Delete anyway").click();
    await flush();
    expect(calls.filter((c) => c.tool === "delete_entity").map((c) => c.body)).toEqual([{ kind: "data_object", name: "person" }, { kind: "data_object", name: "person", force: true }]);
    expect($("dialog")).toBeNull();
    expect(store.objects.some((o) => o.id === "person")).toBe(false);
  });
});
