// @vitest-environment jsdom
//
// The data objects pool: object cards with field, type and example, the left list and the empty states. (The persona pool has its own
// tests: usecases-persona-pool.dom.test.js.)
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderObjectList, renderObjectPage } from "./usecases-pool.js";
import { makePool, dimensions } from "./usecases.test-helper.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("data objects", () => {
  it("lists object cards with field, type (ref → target) and example, and edits from the card", () => {
    const el = document.createElement("div");
    const handlers = { onNew: vi.fn(), onEdit: vi.fn(), onSelect: vi.fn() };
    const pool = makePool({ objects: [{ id: "mapping", name: "Mapping", description: "A day", fields: [{ name: "status", type: "enum", example: "ready" }, { name: "owner", type: "ref", ref: "owner" }] }] });
    renderObjectPage(el, { pool, query: "", selectedId: null, handlers });
    const card = $(".uc-object-card", el);
    expect(card.textContent).toContain("Mapping");
    expect(card.textContent).toContain("ref → owner");
    expect($$("tbody tr", card).map((r) => r.lastChild.textContent)).toEqual(["ready", "—"]);
    $(".uc-io-pencil", card).click();
    expect(handlers.onEdit).toHaveBeenCalledWith("mapping");
    $$(".uc-actions button", el)[0].click();
    expect(handlers.onNew).toHaveBeenCalled();
    renderObjectList(el, { pool, query: "", selectedId: "mapping", handlers });
    expect($(".uc-plist-row.is-selected", el).textContent).toContain("2 fields");
  });

  it("says so when there are none, and when a search matches nothing", () => {
    const el = document.createElement("div");
    const handlers = { onNew: vi.fn(), onEdit: vi.fn(), onSelect: vi.fn() };
    renderObjectPage(el, { pool: makePool({ objects: [] }), query: "", selectedId: null, handlers });
    expect(el.textContent).toContain("No data objects yet");
    renderObjectPage(el, { pool: makePool(), query: "nothing-like-this", selectedId: null, handlers });
    expect(el.textContent).toContain("No data object matches.");
    expect(dimensions.length).toBeGreaterThan(0);
  });
});
