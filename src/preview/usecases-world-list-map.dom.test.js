// @vitest-environment jsdom
//
// The world model in the list (constellation filter chip, count pills, "matched by a variant"). Neutral insurance fixtures.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createListPanel } from "./usecases-list.js";
import { EMPTY_FILTERS, buildQuery, flattenFlat } from "./usecases-data.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

describe("list", () => {
  let el;
  let handlers;
  let panel;
  beforeEach(() => {
    document.body.replaceChildren();
    el = document.createElement("div");
    document.body.append(el);
    handlers = { onQuery: vi.fn(), onFilterMenu: vi.fn(), onClearFilter: vi.fn(), onToggleHasVariants: vi.fn(), onSortMenu: vi.fn(), onOpenCase: vi.fn(), onToggleGroup: vi.fn(), onMore: vi.fn(), onActive: vi.fn(), onNeedMore: vi.fn() };
    panel = createListPanel(el, handlers);
  });
  const update = (items, filters = {}) =>
    panel.update({ filters: { ...EMPTY_FILTERS, ...filters }, sort: "title", total: items.length, counts: { use_cases: items.length }, rows: flattenFlat({ items, withHeaders: false, total: items.length, loading: false }), selectedId: null, activeKey: null, labels: { persona: "", constellation: filters.constellation ? "Single parent, one child" : "" }, loading: false, error: "", empty: false });

  it("has a Constellation chip after Persona that opens its menu", () => {
    update([]);
    const chips = $$(".uc-filter-chip");
    expect(chips[1].textContent).toContain("Constellation");
    $(".uc-filter-chip-main", chips[1]).click();
    expect(handlers.onFilterMenu).toHaveBeenCalledWith("constellation", expect.any(HTMLElement));
  });

  it("an active constellation filter says its name and clears", () => {
    update([], { constellation: "single-parent" });
    const chip = $$(".uc-filter-chip")[1];
    expect(chip.dataset.state).toBe("active");
    expect(chip.textContent).toContain("Constellation: Single parent, one child");
    $(".uc-filter-clear", chip).click();
    expect(handlers.onClearFilter).toHaveBeenCalledWith("constellation");
  });

  it("rows show branch and constellation counts as pills with a visually hidden word; a pill at 0 is omitted", () => {
    update([{ id: "a", title: "A", status: "ready", steps: 3, branches: 3, constellations: ["x", "y", "z"] }, { id: "b", title: "B", status: "draft", steps: 1, constellations: ["x"] }, { id: "c", title: "C", status: "draft", steps: 1 }]);
    const rows = $$(".uc-list-row");
    expect($$(".uc-count-pill", rows[0]).map((p) => p.textContent.replace(/^[a-z_]+/, "").trim())).toEqual(["3 branches", "3 constellations"]);
    expect($$(".uc-count-pill", rows[1]).map((p) => p.textContent.includes("constellation") && !p.textContent.includes("constellations"))).toEqual([true]);
    expect($$(".uc-count-pill", rows[2])).toHaveLength(0);
    expect($(".mcp-visually-hidden", rows[0])).not.toBeNull();
  });

  it("a case the constellation filter found only through a variant says so", () => {
    update([{ id: "a", title: "A", status: "draft", steps: 1, constellations: ["x"] }, { id: "b", title: "B", status: "draft", steps: 1, constellations: ["single-parent"] }], { constellation: "single-parent" });
    expect($$(".uc-list-via").map((n) => n.textContent)).toEqual(["matched by a variant"]);
    expect($$(".uc-list-row")[0].querySelector(".uc-list-via")).not.toBeNull();
  });

  it("the filter goes to list_use_cases as `constellation`", () => {
    expect(buildQuery({ ...EMPTY_FILTERS, constellation: "single-parent" })).toEqual({ constellation: "single-parent" });
    expect(buildQuery({ ...EMPTY_FILTERS })).toEqual({});
  });
});
