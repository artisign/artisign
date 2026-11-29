// @vitest-environment jsdom
//
// The Coverage panel (CHR-1311): trait values as rows, flows as columns, one <tbody> per dimension; a case without variants, with gaps,
// fully covered, with an orphaned condition; the table's accessibility; the footer's handlers. The disabled tool states are in
// tool-states.test.js, the panel inside the app in usecases-coverage-app.dom.test.js.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderCoverage, coverageModel } from "./usecases-coverage.js";
import { makePool, baseBundle, variantBundle, rawUseCase } from "./usecases.test-helper.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
// The visible text: the icon ligatures (Material Symbols names) are not text.
const plain = (el) => {
  const copy = el.cloneNode(true);
  for (const icon of copy.querySelectorAll(".icon")) icon.remove();
  return copy.textContent.replace(/\s+/g, " ").trim();
};

let root;
let handlers;

function render(over = {}) {
  const base = over.base ?? baseBundle;
  renderCoverage(root, { bundle: base, base, source: rawUseCase, variantId: null, pool: makePool(), paused: null, handlers, ...over });
}

/** What the tool `suggest_use_case_variants` answers for the fixture pool: every value is used by some persona. */
const suggest = (uncovered) => ({
  coverage: [
    { dimension: "size", covered: ["small", "medium", "large"].filter((v) => !(uncovered.size ?? []).includes(v)), uncovered: uncovered.size ?? [] },
    { dimension: "actor", covered: ["human", "agent"].filter((v) => !(uncovered.actor ?? []).includes(v)), uncovered: uncovered.actor ?? [] },
  ],
});

const withVariants = (variants, extra = {}) => ({ ...baseBundle, variants, ...extra });

beforeEach(() => {
  root = document.createElement("section");
  document.body.replaceChildren(root);
  handlers = { onVariant: vi.fn(), onAddVariant: vi.fn(), onCopy: vi.fn(), onOpenPersonas: vi.fn() };
});

describe("a case without variants", () => {
  it("covers what Base's personas hold and calls the rest gaps, in the summary, the groups and the rows", () => {
    render({ base: withVariants([]) });
    // Base persona dana: size small, actor human. Pool values: size small, large, medium; actor human, agent.
    expect(plain($(".cov-summary"))).toContain("3 of 5 trait values have no variant");
    expect($$("tbody", root).map((b) => b.dataset.dimension)).toEqual(["size", "actor"]);
    expect($$("tbody .cov-group-status", root).map(plain)).toEqual(["2 gaps", "1 gap"]);
    expect($$("tr.is-gap th[scope=row]", root).map((th) => plain(th))).toEqual(["Large project gap", "Medium project gap", "Agent gap"]);
  });

  it("has a single flow column: Base, keyed B", () => {
    render({ base: withVariants([]) });
    expect($$("thead th[scope=col]", root).map(plain)).toEqual(["Trait value", "B"]);
    expect($$(".cov-flow", root).map((b) => plain($(".cov-flow-key", b)))).toEqual(["B"]);
    expect($(".cov-flow", root).getAttribute("aria-current")).toBe("true");
  });

  it("offers Add variant and the prompt to ask an agent", () => {
    render({ base: withVariants([]) });
    expect($(".cov-footer-text").textContent).toContain("draft variants for the 3 gaps");
    expect($(".cov-prompt code").textContent).toBe("Suggest variants for map-step");
  });
});

describe("a case with gaps", () => {
  const model = () => coverageModel({ base: baseBundle, pool: makePool(), suggest: suggest({ size: ["medium"] }) });

  it("lists the flows with their Applies when, Base first and then 1, 2 …", () => {
    render({ suggest: suggest({ size: ["medium"] }) });
    const flows = $$(".cov-flow", root);
    expect(flows.map((f) => plain($(".cov-flow-key", f)))).toEqual(["B", "1", "2"]);
    expect(plain($(".cov-flow-when", flows[0]))).toContain("Applies when no variant matches");
    expect(plain($(".cov-flow-name", flows[1]))).toBe("No human");
    expect(plain($(".cov-flow-when", flows[1]))).toContain("Actor type");
    expect(plain($(".cov-flow-when", flows[1]))).toContain("Agent");
    expect(plain($(".cov-flow-when", flows[2]))).toContain("Project size");
  });

  it("takes the gaps from suggest_use_case_variants, so the panel and the tool agree", () => {
    render({ suggest: suggest({ size: ["medium"] }) });
    expect(plain($(".cov-summary"))).toBe("1 of 5 trait values have no variant");
    expect($$("tr.is-gap th[scope=row] .cov-value-label", root).map(plain)).toEqual(["Medium project"]);
    expect(model().gaps).toBe(1);
  });

  it("marks a covered value with a dot, an uncovered one with a ring, and a variant without a condition with one spanning any", () => {
    render({ suggest: suggest({ size: ["medium"] }) });
    const size = $('tbody[data-dimension="size"]', root);
    const rows = $$("tr[data-value]", size);
    const marks = (tr) => $$(".uc-coverage-mark", tr).map((m) => m.dataset.mark);
    // columns: B, 1 (No human: only actor), 2 (Large project: only size)
    expect(marks(rows.find((r) => r.dataset.value === "small"))).toEqual(["covered", "any", "none"]); // B covers small; flow 1 is "any" (one cell spanning the group, on its first row); flow 2 names large only
    expect(marks(rows.find((r) => r.dataset.value === "large"))).toEqual(["none", "covered"]); // the spanning cell is not repeated
    const any = $$("td.cov-any", size);
    expect(any).toHaveLength(1);
    expect(any[0].getAttribute("rowspan")).toBe("3");
    expect(plain(any[0])).toBe("any");
  });

  it("an any column covers nothing by itself: a value only an any flow could match is still a gap", () => {
    render({ suggest: suggest({ size: ["medium"] }) });
    expect($('tr[data-value="medium"]', root).classList.contains("is-gap")).toBe(true);
  });

  it("clicking a flow switches the storyboard to it", () => {
    render({ suggest: suggest({}) });
    $$(".cov-flow", root)[1].click();
    expect(handlers.onVariant).toHaveBeenCalledWith("agent");
    $$(".cov-flow", root)[0].click();
    expect(handlers.onVariant).toHaveBeenLastCalledWith(null);
  });

  it("the selected variant is the current flow", () => {
    render({ bundle: variantBundle, variantId: "agent", suggest: suggest({}) });
    expect($$(".cov-flow", root).map((f) => f.getAttribute("aria-current"))).toEqual([null, "true", null]);
  });
});

describe("a fully covered case", () => {
  const covered = () => withVariants([{ id: "a", title: "Agents", when: { actor: ["agent"] } }, { id: "b", title: "Medium and large", when: { size: ["medium", "large"] } }]);

  it("says every trait value has a flow, and every group is covered", () => {
    render({ base: covered(), suggest: suggest({}) });
    expect(plain($(".cov-summary"))).toBe("Every trait value has a flow");
    expect($$(".cov-group-status", root).map(plain)).toEqual(["All covered", "All covered"]);
    expect($("tr.is-gap", root)).toBeNull();
  });

  it("keeps Add variant but drops the prompt line", () => {
    render({ base: covered(), suggest: suggest({}) });
    expect($("#cov-add", root)).not.toBeNull();
    expect($(".cov-prompt", root)).toBeNull();
  });
});

describe("an orphaned condition (Use-Cases-Spec §11)", () => {
  const warnings = [{ kind: "unknown_dimension", target: "use_case:map-step#agent", message: '"when" names unknown dimension "actor"' }];

  it("never says all covered, and names what is missing with the repair prompt", () => {
    const base = { ...baseBundle, warnings };
    const full = makePool();
    const dimensionsById = new Map(full.dimensionsById);
    dimensionsById.delete("actor");
    render({ base, bundle: base, pool: { ...full, dimensions: full.dimensions.filter((d) => d.id !== "actor"), dimensionsById }, suggest: { coverage: [{ dimension: "size", covered: ["small", "medium", "large"], uncovered: [] }] } });
    expect(root.textContent).not.toContain("All covered");
    expect(root.textContent).not.toContain("Every trait value has a flow");
    expect($(".cov-orphans").textContent).toContain("agent: actor");
    expect($(".cov-orphans code").textContent).toBe("Repair the missing references in map-step");
    expect($(".cov-group-status").textContent).toBe("No gaps");
  });

  it("a capped warning list (warning_count beyond what came back) never claims full coverage either", () => {
    const base = { ...baseBundle, warning_count: 12, warnings: [] };
    render({ base, bundle: base, suggest: suggest({}) });
    expect(root.textContent).not.toContain("All covered");
    expect($('[data-orphans="incomplete"]', root)).not.toBeNull();
  });
});

describe("accessibility", () => {
  it("is a real table: column headers with the full flow name in abbr, a rowgroup header per dimension, row headers per value", () => {
    render({ suggest: suggest({}) });
    const table = $("table", root);
    expect(table.getAttribute("aria-label")).toBe("Coverage of map-step by trait value");
    expect($$("thead th", table).every((th) => th.getAttribute("scope") === "col")).toBe(true);
    expect($$("thead th[abbr]", table).map((th) => th.getAttribute("abbr"))).toEqual(["Base", "No human", "Large project"]);
    expect($$("tbody", table)).toHaveLength(2);
    for (const body of $$("tbody", table)) {
      expect($$("tr:first-child th", body).map((th) => th.getAttribute("scope"))).toEqual(["rowgroup"]);
      expect($$("tr:not(:first-child) > th", body).every((th) => th.getAttribute("scope") === "row")).toBe(true);
    }
  });

  it("the marks have names that say flow and value; the Flows key is a labelled section", () => {
    render({ suggest: suggest({}) });
    const labels = $$(".uc-coverage-mark[role=img]", root).map((m) => m.getAttribute("aria-label"));
    expect(labels).toContain("Base covers Small project");
    expect(labels).toContain("Base does not cover Large project");
    expect($(".cov-flows", root).getAttribute("aria-labelledby")).toBe("cov-flows-title");
    expect($("#cov-flows-title", root)).not.toBeNull();
  });
});

describe("the footer and the empty state", () => {
  it("Add variant and the copy button call the controller", () => {
    render({ base: withVariants([]) });
    $("#cov-add", root).click();
    expect(handlers.onAddVariant).toHaveBeenCalled();
    $('[aria-label="Copy prompt"]', root).click();
    expect(handlers.onCopy).toHaveBeenCalledWith("Suggest variants for map-step");
  });

  it("a paused project keeps Add variant focusable but inert, with the reason", () => {
    render({ base: withVariants([]), paused: "Saving is paused" });
    const add = $("#cov-add", root);
    expect(add.getAttribute("aria-disabled")).toBe("true");
    add.click();
    expect(handlers.onAddVariant).not.toHaveBeenCalled();
  });

  it("without any trait value to cover it points to the Personas", () => {
    render({ base: withVariants([]), pool: makePool({ dimensions: [], dimensionsById: new Map(), personas: [] }) });
    expect(root.textContent).toContain("Add dimensions to the persona pool to see coverage.");
    expect($(".cov-summary", root)).toBeNull();
    $(".cov-link", root).click();
    expect(handlers.onOpenPersonas).toHaveBeenCalled();
  });
});
