// @vitest-environment jsdom
//
// CHR-1226 — Coverage, Data objects and Cost in the DOM. The data is the server's own (analysis-parts.ts over a library's
// snapshot); hooks are the ones of the views contract.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeModel, analyzeSnapshot } from "../analysis/engine.ts";
import { buildModel } from "../analysis/model.ts";
import { cost, coverage, lifecycle } from "../http/analysis-parts.ts";
import {
  analysisEdge,
  analysisSnapshot,
  analysisStep,
  numberedIds,
} from "../tools/test-fixtures.ts";
import { costRows, factorText } from "./analysis-cost-data.js";
import { coverageTable } from "./analysis-coverage-data.js";
import { placeTarget } from "./analysis-findings-data.js";
import { objectRows } from "./analysis-objects-data.js";
import { findingsData } from "./analysis.test-helper.js";
import { createCostView, createCoverageView, createObjectsView } from "./analysis-tables.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const text = (el) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const row = (ref) => $(`[data-row="${ref}"]`);
const rowRefs = (root = document) => $$("[data-row]", root).map((el) => el.dataset.row);
const action = (name, root = document) => $(`[data-action="${name}"]`, root);
const popover = () => $("[data-popover]:not([hidden])");
const places = (root) => $$("[data-place]", root).map((el) => el.dataset.place);
const key = (el, name) =>
  el.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));

let el;
let handlers;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("CSS", { escape: (s) => s });
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  Element.prototype.scrollIntoView = vi.fn();
  el = document.createElement("div");
  document.body.replaceChildren(el);
  handlers = { onGo: vi.fn(), onFilter: vi.fn() };
});

function mount(create, data, findings, labels) {
  const view = create({ el, ...handlers, ...(labels ? { labels } : {}) });
  view.render(data, findings);
  return view;
}

function expectPlace(view, data, findings, ref) {
  Element.prototype.scrollIntoView.mockClear();
  view.render(data, findings, placeTarget(ref));
  expect(row(ref), ref).not.toBeNull();
  expect(document.activeElement.closest("[data-row]")?.dataset.row).toBe(ref);
  const scrolled = Element.prototype.scrollIntoView.mock.contexts;
  expect(scrolled.some((target) => row(ref).contains(target))).toBe(true);
}

function expectClosedPopover() {
  expect(popover()).toBeNull();
  const focused = document.activeElement;
  expect(focused).not.toBe(document.body);
  expect(el.contains(focused)).toBe(true);
  expect(focused.matches("h1, h2, [role=heading]") || focused.contains($("table", el))).toBe(true);
}

function titled(snapshot) {
  return Object.fromEntries([
    ...snapshot.useCases.map((c) => [`use_case:${c.id}`, c.title]),
    ...snapshot.personas.map((p) => [`persona:${p.id}`, p.name]),
    ...snapshot.dataObjects.map((o) => [`data_object:${o.id}`, o.name]),
    ...snapshot.dimensions.flatMap((d) =>
      d.values.map((v) => [`dimension:${d.id}/${v.id}`, v.label]),
    ),
  ]);
}

function coverageFixture(spec) {
  const snapshot = analysisSnapshot(spec);
  const model = buildModel(snapshot);
  const titles = titled(snapshot);
  const groups = Object.fromEntries(
    snapshot.useCases.filter((c) => c.group).map((c) => [c.id, c.group]),
  );
  const data = { ...coverage({ snapshot, model }), titles, groups };
  const { findings, not_checkable } = analyzeModel(model);
  return { data, findings: findingsData(findings, { titles, groups, not_checkable }) };
}

const library = {
  useCases: [
    { id: "borrow", title: "Take a book home", group: "Circulation/Desk", personas: ["reader"] },
    {
      id: "reserve",
      title: "Hold a copy",
      group: "Circulation/Online/Holds",
      personas: ["reader"],
    },
    {
      id: "join",
      title: "Join a circle",
      group: "Reading circles",
      personas: ["reader"],
      constellations: ["branch"],
    },
    { id: "browse", title: "Browse books", personas: ["visitor"] },
    { id: "ask", title: "Ask for help", personas: ["visitor"] },
  ],
  personas: [
    { id: "reader", name: "Sam", traits: { membership: "adult" } },
    { id: "visitor", name: "Visitor" },
    { id: "child", name: "Young reader", traits: { membership: "child" } },
    { id: "host", name: "Circle host", generated: true },
  ],
  constellations: [
    { id: "branch", traits: { size: "small", venue: "library" } },
    { id: "central", traits: { size: "large", venue: "library" } },
  ],
  dimensions: [
    {
      id: "membership",
      values: [
        { id: "adult", label: "Adult" },
        { id: "child", label: "Child" },
      ],
    },
    { id: "format", values: [{ id: "audio", label: "Audiobook" }] },
    {
      id: "size",
      scope: "constellations",
      values: [
        { id: "small", label: "Small" },
        { id: "large", label: "Large" },
      ],
    },
    { id: "venue", scope: "constellations", values: [{ id: "library", label: "Library" }] },
  ],
};

describe("coverage", () => {
  const { data, findings } = coverageFixture(library);
  const columnsOf = (open) => coverageTable(data, findings, { open }).columns.map((c) => c.key);
  const drawnColumns = () => $$("[data-column]").map((c) => c.dataset.column);
  const cell = (ref, column) => $(`[data-cell="${column}"]`, row(ref));
  const groupColumn = (name) =>
    coverageTable(data, findings).columns.find((c) => c.group === name).key;
  const toggleGroup = (name) =>
    action("toggle-group", $(`[data-column="${groupColumn(name)}"]`)).click();

  it("opens a persona after an unknown place without leaving Coverage in an error state", () => {
    const view = mount(createCoverageView, data, findings);
    view.render(data, findings, placeTarget("persona:former-reader"));
    expect(row("persona:visitor")).not.toBeNull();
    expect($('[data-analysis-empty="error"]')).toBeNull();
    expectPlace(view, data, findings, "persona:visitor");
  });

  it("opens a closed dimension and scrolls to the requested value", () => {
    const extra = numberedIds("format", 5).map((id) => ({
      id,
      values: [{ id: "child", label: "Child" }],
    }));
    const many = coverageFixture({ ...library, dimensions: [...library.dimensions, ...extra] });
    const view = mount(createCoverageView, many.data, many.findings);
    expect(row("dimension:membership/child")).toBeNull();
    expectPlace(view, many.data, many.findings, "dimension:membership/child");
  });

  it.each([
    ["ArrowRight", 0, 1, 0],
    ["ArrowLeft", 1, 0, 0],
    ["ArrowUp", 0, 0, -1],
    ["ArrowDown", 0, 0, 1],
  ])("moves by cell with %s from the number button after Escape", (arrow, from, to, delta) => {
    mount(createCoverageView, data, findings);
    const columns = columnsOf([]);
    const refs = rowRefs();
    const here = "persona:reader";
    const open = action("open-cell", cell(here, columns[from]));
    open.focus();
    open.click();
    key(document.activeElement, "Escape");
    expect(popover()).toBeNull();
    key(document.activeElement, arrow);
    const next = cell(refs[refs.indexOf(here) + delta], columns[to]);
    expect(document.activeElement).toBe(next);
    expect($$('table [tabindex="0"]')).toEqual([next]);
  });

  it("moves left from the clicked finding button in the last cell", () => {
    mount(createCoverageView, data, findings);
    const gap = $("button", row("persona:child"));
    gap.focus();
    gap.click();
    expect(handlers.onFilter).toHaveBeenCalledWith({ finding: "coverage.persona|persona:child" });
    key(gap, "ArrowLeft");
    expect(document.activeElement).toBe(cell("persona:child", columnsOf([]).at(-1)));
  });

  it("keeps scroll and the focused case in the Coverage popover as the cases change", () => {
    const view = mount(createCoverageView, data, findings);
    action("open-cell", cell("persona:reader", "group:Circulation")).click();
    const link = () => $('[data-place="use_case:reserve"]', popover());
    link().focus();
    popover().scrollTop = 42;
    const next = coverageFixture({
      ...library,
      useCases: [
        { id: "reserve", title: "Reserve a copy", group: "Circulation", personas: ["reader"] },
        { id: "renew", title: "Extend a loan", group: "Circulation", personas: ["reader"] },
      ],
    });
    view.render(next.data, next.findings);
    expect(popover()).not.toBeNull();
    expect(places(popover()).sort()).toEqual(["use_case:renew", "use_case:reserve"]);
    expect(text(link())).toContain("Reserve a copy");
    expect(document.activeElement).toBe(link());
    expect.soft(popover().scrollTop).toBe(42);
    key(link(), "Escape");
    expect(popover()).toBeNull();
  });

  it("closes a vanished cell's popover and moves focus to Coverage", () => {
    const view = mount(createCoverageView, data, findings);
    action("open-cell", cell("persona:reader", "group:Circulation")).click();
    $('[data-place="use_case:borrow"]', popover()).focus();
    const next = coverageFixture({
      ...library,
      useCases: library.useCases.filter((c) => !c.group?.startsWith("Circulation/")),
    });
    view.render(next.data, next.findings);
    expectClosedPopover();
  });

  it("names the unchecked dimension and leaves its values out of the uncovered count", () => {
    const plan = coverageFixture({
      ...library,
      useCases: [{ id: "borrow", personas: ["reader"] }],
      dimensions: library.dimensions.filter((d) => ["membership", "size"].includes(d.id)),
    });
    mount(createCoverageView, plan.data, plan.findings);
    const head = $('[data-section="dimension:size"]');
    expect(text(head)).toContain("Not checkable");
    expect(text(head)).toContain("constellations on use cases");
    for (const id of ["small", "large"]) {
      expect(text(row(`dimension:size/${id}`))).not.toContain("Nobody");
    }
    expect(text(row("dimension:membership/child"))).toContain("Nobody");
    // The membership gap is the only one. Neither size belongs in the summary.
    expect(text(el)).not.toMatch(/\b[23] values have no use case\b/);
  });

  it("is a table with personas first, one section per dimension and closed groups as columns", () => {
    mount(createCoverageView, data, findings);
    expect($("table", el)).not.toBeNull();
    expect($$('th[scope="col"]').length).toBeGreaterThanOrEqual(3);
    expect($('th[scope="row"]', row("persona:reader"))).not.toBeNull();
    expect(drawnColumns()).toEqual(columnsOf([]));
    expect($$("[data-section]").map((s) => s.dataset.section)).toEqual(
      coverageTable(data, findings).sections.map((s) => s.key),
    );
    expect(text($('[data-section="personas"]'))).toMatch(/Personas.*2\D+4/);
    expect(text($('[data-section="dimension:size"]'))).toMatch(/constellations/i);
    expect(text(row("dimension:membership/adult"))).toContain("Adult");
    for (const name of ["Circulation", "Reading circles", "No group"])
      expect(text(el)).toContain(name);
    expect(text(cell("persona:reader", groupColumn("Circulation")))).toContain("2");
    expect(text(cell("dimension:format/audio", groupColumn("Circulation")))).toContain("any");
  });

  it("says Nobody on a gap row, and without the colour of a gap for a generated persona", () => {
    mount(createCoverageView, data, findings);
    expect(text(row("persona:child"))).toContain("Nobody");
    const host = row("persona:host");
    expect(text(host)).toContain("Nobody");
    expect(host.classList.contains("is-gap")).toBe(false);
    expect(host.querySelector('.an-link, [data-focus^="finding|"]')).toBeNull();
    expect(host.outerHTML).not.toMatch(/hint|an-link--gap/i);
    expect(text(row("persona:reader"))).not.toContain("Nobody");
    // The generated persona still counts: nobody has a use case for it.
    expect(text(el)).toContain("2 personas have no use case");
  });

  it("keeps an open popover from pulling the focus back during an update", () => {
    const view = mount(createCoverageView, data, findings);
    action("open-cell", cell("persona:reader", groupColumn("Circulation"))).click();
    const outside = document.body.appendChild(document.createElement("input"));
    outside.focus();
    view.render(structuredClone(data), structuredClone(findings));
    expect(popover()).not.toBeNull();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it("leads from a gap to its finding", () => {
    mount(createCoverageView, data, findings);
    [...row("persona:child").querySelectorAll("button, a")]
      .find((b) => text(b).includes("Nobody"))
      .click();
    const gap = findings.findings.find(
      (f) => f.check === "coverage.persona" && f.refs[0] === "persona:child",
    );
    expect(handlers.onFilter.mock.calls).toEqual([[{ finding: gap.id }]]);
  });

  it("opens and closes groups into their cases, several at a time", () => {
    mount(createCoverageView, data, findings);
    toggleGroup("Circulation");
    expect(drawnColumns()).toEqual(columnsOf(["Circulation"]));
    expect(text(el)).toContain("Hold a copy");
    toggleGroup("Reading circles");
    expect(drawnColumns()).toEqual(columnsOf(["Circulation", "Reading circles"]));
    toggleGroup("Circulation");
    expect(drawnColumns()).toEqual(columnsOf(["Reading circles"]));
  });

  it("shows the cases of a number in a popover that leads to them, and Escape closes it", () => {
    mount(createCoverageView, data, findings);
    const open = action("open-cell", cell("persona:reader", groupColumn("Circulation")));
    open.focus();
    open.click();
    expect(places(popover()).sort()).toEqual(["use_case:borrow", "use_case:reserve"]);
    expect(text(popover())).toContain("Take a book home");
    $('[data-place="use_case:borrow"]', popover()).click();
    expect(handlers.onGo).toHaveBeenLastCalledWith({ view: "usecases", useCase: "borrow" });
    open.click();
    key(popover(), "Escape");
    expect(popover()).toBeNull();
    expect(
      action("open-cell", cell("dimension:size/large", groupColumn("Reading circles"))),
    ).toBeNull();
  });

  it("keeps only rows with a finding, with every section head", () => {
    mount(createCoverageView, data, findings);
    action("only-gaps").click();
    expect(action("only-gaps").getAttribute("aria-pressed")).toBe("true");
    expect(rowRefs().sort()).toEqual([
      "dimension:format/audio",
      "dimension:membership/child",
      "dimension:size/large",
      "persona:child",
    ]);
    expect($$("[data-section]")).toHaveLength(5);
    action("only-gaps").click();
    expect(rowRefs()).toContain("persona:reader");
  });

  it("is one tab stop, moves by cell with the arrows and opens with Enter", () => {
    mount(createCoverageView, data, findings);
    const table = $("table", el);
    const stops = () => $$('[tabindex="0"]', table);
    expect(stops()).toHaveLength(1);
    const [first, second] = columnsOf([]);
    const start = cell("persona:reader", first);
    start.focus();
    key(start, "ArrowRight");
    expect(document.activeElement).toBe(cell("persona:reader", second));
    expect(stops()).toEqual([document.activeElement]);
    key(document.activeElement, "ArrowLeft");
    expect(document.activeElement).toBe(start);
    const order = rowRefs();
    key(start, "ArrowDown");
    expect(document.activeElement).toBe(cell(order[order.indexOf("persona:reader") + 1], first));
    key(document.activeElement, "ArrowUp");
    key(document.activeElement, "Enter");
    expect(popover()).not.toBeNull();
  });

  it("keeps open groups, the filter, focus and scroll when new data is rendered", () => {
    const view = mount(createCoverageView, data, findings);
    toggleGroup("Circulation");
    action("only-gaps").click();
    const scroller = $("[data-scroll]", el);
    scroller.scrollTop = 40;
    const column = columnsOf(["Circulation"])[1];
    cell("persona:child", column).focus();
    view.render(structuredClone(data), structuredClone(findings));
    expect(drawnColumns()).toEqual(columnsOf(["Circulation"]));
    expect(action("only-gaps").getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(cell("persona:child", column));
    expect($("[data-scroll]", el)).toBe(scroller);
    expect(scroller.scrollTop).toBe(40);
  });

  it("says that nobody is named when no case names a persona", () => {
    const none = coverageFixture({
      ...library,
      useCases: [{ id: "borrow", title: "Take a book home" }],
    });
    mount(createCoverageView, none.data, none.findings);
    expect(text(el)).toContain("Not checkable: no use case names a persona");
  });

  it("draws only part of more than 100 rows", () => {
    const personas = numberedIds("reader", 150).map((id) => ({ id, name: id }));
    const big = coverageFixture({
      useCases: [{ id: "borrow", personas: [personas[0].id] }],
      personas,
    });
    mount(createCoverageView, big.data, big.findings);
    expect(rowRefs().length).toBeGreaterThan(0);
    expect(rowRefs().length).toBeLessThan(150);
  });

  it("starts with the sections closed when there are more than 8 dimensions", () => {
    const dimensions = numberedIds("dim", 9).map((id) => ({
      id,
      values: [{ id: "one", label: "One" }],
    }));
    const many = coverageFixture({ useCases: [{ id: "borrow" }], dimensions });
    mount(createCoverageView, many.data, many.findings);
    const key9 = `dimension:${dimensions[0].id}`;
    expect(row(`${key9}/one`)).toBeNull();
    action("toggle-section", $(`[data-section="${key9}"]`)).click();
    expect(row(`${key9}/one`)).not.toBeNull();
  });

  it("writes server strings as text", () => {
    const evil = '<img src=x onerror="boom()">';
    const hostile = coverageFixture({
      useCases: [{ id: "borrow", title: evil, group: evil, personas: ["reader"] }],
      personas: [{ id: "reader", name: evil }],
    });
    mount(createCoverageView, hostile.data, hostile.findings);
    expect(text(row("persona:reader"))).toContain(evil);
    expect($("img", el)).toBeNull();
  });
});

function objectsFixture(spec) {
  const snapshot = analysisSnapshot(spec);
  const model = buildModel(snapshot);
  const result = analyzeModel(model);
  const titles = titled(snapshot);
  const data = { ...lifecycle({ model }), titles, groups: {} };
  return {
    data,
    findings: findingsData(result.findings, {
      titles,
      groups: {},
      not_checkable: result.not_checkable,
    }),
  };
}

const slips = {
  dataObjects: [
    { id: "card", name: "Reader card" },
    { id: "note", name: "Borrowing slip" },
    { id: "loan", name: "Loan" },
    { id: "hold", name: "Account hold" },
    { id: "edition", name: "Edition" },
    { id: "stamp", name: "Date stamp" },
    { id: "tag", name: "Book tag" },
  ],
  useCases: [
    { id: "borrow", reads: ["card"], creates: ["loan", "note", "hold"] },
    { id: "check", reads: ["card", "edition", "hold", "loan"] },
    { id: "list", reads: ["loan"] },
    { id: "renew", reads: ["loan"], creates: ["loan"] },
    {
      id: "return",
      steps: [analysisStep("close", { data: [{ object: "loan", before: { open: true } }] })],
    },
    {
      id: "inspect",
      reads: ["stamp", "tag"],
      steps: [analysisStep("check-stamp"), analysisStep("scan-tag")],
    },
  ],
};

describe("data objects", () => {
  const { data, findings } = objectsFixture(slips);
  const ref = (id) => `data_object:${id}`;
  const cell = (id, name) => $(`[data-cell="${name}"]`, row(ref(id)));

  it("opens Data objects even for an unknown object and focuses a known object exactly", () => {
    const view = mount(createObjectsView, data, findings);
    view.render(data, findings, placeTarget("data_object:former-card"));
    expect(row(ref("loan"))).not.toBeNull();
    expect($('[data-analysis-empty="error"]')).toBeNull();
    expectPlace(view, data, findings, ref("loan"));
  });

  it.each(["read", "update"])(
    "restores a repeated case link in the same row and %s cell",
    (operation) => {
      const plan = objectsFixture({
        useCases: [{ id: "renew", reads: ["card", "loan"], creates: ["loan"] }],
      });
      const view = mount(createObjectsView, plan.data, plan.findings);
      const link = () => $('[data-place="use_case:renew"]', cell("loan", operation));
      link().focus();
      view.render(structuredClone(plan.data), structuredClone(plan.findings));
      expect(document.activeElement.closest("[data-row]")?.dataset.row).toBe(ref("loan"));
      expect(document.activeElement.closest("[data-cell]")?.dataset.cell).toBe(operation);
      expect(document.activeElement).toBe(link());
    },
  );

  it("does not give a different object focus when the same case survives on another row", () => {
    const view = mount(createObjectsView, data, findings);
    $('[data-place="use_case:check"]', cell("loan", "read")).focus();
    const next = { ...data, data_objects: data.data_objects.filter(({ id }) => id !== "loan") };
    view.render(next, findings);
    expect(places(cell("hold", "read"))).toContain("use_case:check");
    expect(document.activeElement.closest("[data-row]")?.dataset.row).toBeUndefined();
  });

  it("updates the list behind more without losing scroll or moving focus to the table", () => {
    const view = mount(createObjectsView, data, findings);
    action("show-more", cell("loan", "read")).click();
    const link = () => $('[data-place="use_case:list"]', popover());
    link().focus();
    popover().scrollTop = 48;
    const next = objectsFixture({
      ...slips,
      useCases: [...slips.useCases, { id: "archive", title: "Archive loans", reads: ["loan"] }],
    });
    view.render(next.data, next.findings);
    expect(popover()).not.toBeNull();
    expect(places(popover()).sort()).toEqual([
      "use_case:archive",
      "use_case:check",
      "use_case:list",
      "use_case:renew",
    ]);
    expect(text(popover())).toContain("Archive loans");
    expect(document.activeElement).toBe(link());
    expect(popover().scrollTop).toBe(48);
  });

  it("closes the popover and focuses Data objects when its row disappears", () => {
    const view = mount(createObjectsView, data, findings);
    action("show-more", cell("loan", "read")).click();
    $('[data-place="use_case:check"]', popover()).focus();
    const next = { ...data, data_objects: data.data_objects.filter(({ id }) => id !== "loan") };
    view.render(next, findings);
    expectClosedPopover();
  });

  it("is a table in the order of the rows, with the engine's message word for word", () => {
    mount(createObjectsView, data, findings);
    expect($("table", el)).not.toBeNull();
    const expected = objectRows(data, findings);
    expect(rowRefs()).toEqual(expected.map((r) => ref(r.id)));
    for (const { id, finding } of expected.filter((r) => r.finding)) {
      expect(text(row(ref(id))), id).toContain(finding.message);
    }
    expect(text(row(ref("loan")))).toContain("Loan");
  });

  it("says Nobody without a warning and shows at most 2 cases per cell", () => {
    mount(createObjectsView, data, findings);
    expect(text(cell("edition", "delete"))).toBe("Nobody");
    expect(places(cell("loan", "read"))).toEqual(["use_case:check", "use_case:list"]);
    const more = action("show-more", cell("loan", "read"));
    expect(text(more)).toContain("1 more");
    more.click();
    expect(places(popover())).toEqual(["use_case:check", "use_case:list", "use_case:renew"]);
    $('[data-place="use_case:renew"]', popover()).click();
    expect(handlers.onGo).toHaveBeenLastCalledWith({ view: "usecases", useCase: "renew" });
  });

  it("leads from the message to the finding and from the name to the object", () => {
    mount(createObjectsView, data, findings);
    const { id, message } = objectRows(data, findings).find((r) => r.id === "note").finding;
    [...row(ref("note")).querySelectorAll("button, a")]
      .find((b) => text(b).includes(message))
      .click();
    expect(handlers.onFilter.mock.calls).toEqual([[{ finding: id }]]);
    $("th button, th a", row(ref("note"))).click();
    expect(handlers.onGo.mock.calls).toEqual([
      [{ view: "usecases", section: "data-objects", object: "note" }],
    ]);
  });

  it("names what could not be checked, and leaves the section out when there is nothing", () => {
    const view = mount(createObjectsView, data, findings);
    const unchecked = $('[data-section="unchecked"]');
    expect(places(unchecked)).toEqual(
      expect.arrayContaining(["use_case:inspect/check-stamp", "use_case:inspect/scan-tag"]),
    );
    $('[data-place="use_case:inspect/scan-tag"]', unchecked).click();
    expect(handlers.onGo).toHaveBeenLastCalledWith({
      view: "usecases",
      useCase: "inspect",
      step: "scan-tag",
    });
    view.render(
      { ...data, data_objects: data.data_objects.map((o) => ({ ...o, unknown: [] })) },
      findings,
    );
    expect($('[data-section="unchecked"]')).toBeNull();
  });

  it("keeps only rows with an open finding, also over new data", () => {
    const view = mount(createObjectsView, data, findings);
    action("only-gaps").click();
    const expected = objectRows(data, findings)
      .filter((r) => r.finding)
      .map((r) => ref(r.id));
    expect(rowRefs()).toEqual(expected);
    const scroller = $("[data-scroll]", el);
    scroller.scrollTop = 30;
    const focused = $("th button, th a", row(ref("note")));
    focused.focus();
    view.render(structuredClone(data), structuredClone(findings));
    expect(rowRefs()).toEqual(expected);
    expect(document.activeElement).toBe($("th button, th a", row(ref("note"))));
    expect($("[data-scroll]", el)).toBe(scroller);
    expect(scroller.scrollTop).toBe(30);
  });

  it("draws only part of more than 100 objects", () => {
    const dataObjects = numberedIds("slip", 150).map((id) => ({ id, name: id }));
    const big = objectsFixture({
      dataObjects,
      useCases: [{ id: "borrow", reads: dataObjects.map((o) => o.id) }],
    });
    mount(createObjectsView, big.data, big.findings);
    expect(rowRefs().length).toBeGreaterThan(0);
    expect(rowRefs().length).toBeLessThan(150);
  });

  it("offers a prompt when the use cases name no data object", () => {
    mount(createObjectsView, { data_objects: [], titles: {}, groups: {} }, findingsData([]), {
      project: "reading-circles",
    });
    const empty = $('[data-analysis-empty="no-data-objects"]');
    expect(text(empty)).toContain("No data objects yet");
    expect(text(empty)).toContain("Add data objects to the use cases in reading-circles");
    expect($("table", el)).toBeNull();
  });

  it("writes server strings as text", () => {
    const evil = '<img src=x onerror="boom()">';
    const hostile = objectsFixture({
      dataObjects: [{ id: "note", name: evil }],
      useCases: [{ id: "borrow", title: evil, creates: ["note"] }],
    });
    mount(createObjectsView, hostile.data, hostile.findings);
    expect(text(row(ref("note")))).toContain(evil);
    expect($("img", el)).toBeNull();
  });
});

function reading(id, count, frequency, screen) {
  const steps = numberedIds("select", count).map((step, i) =>
    analysisStep(step, { actor: "reader", ...(i === 0 && screen ? { target: { screen } } : {}) }),
  );
  return { id, title: `Title ${id}`, frequency, steps: [...steps, analysisStep("save")] };
}

function costFixture(useCases, extra = {}) {
  const snapshot = analysisSnapshot({
    useCases,
    personas: [{ id: "reader", name: "Sam" }],
    screens: [{ name: "home", flow_role: "start" }, { name: "list" }, { name: "desk" }],
    ...extra,
  });
  const result = analyzeSnapshot(snapshot);
  const titles = Object.fromEntries([
    ...snapshot.useCases.map((c) => [`use_case:${c.id}`, c.title]),
    ...snapshot.personas.map((p) => [`persona:${p.id}`, p.name]),
  ]);
  return {
    data: { ...cost({ snapshot, result }), titles, groups: {} },
    findings: findingsData(result.findings, { titles, not_checkable: result.not_checkable }),
  };
}

describe("cost", () => {
  const journeys = {
    personas: [
      { id: "reader", name: "Sam" },
      { id: "guest", name: "Guest reader" },
    ],
    stages: [
      { id: "sign-up", use_case: "join" },
      { id: "meeting", use_case: "ask", first_value: true },
    ],
    journeys: [
      {
        id: "reader",
        visits: [
          { id: "enter", stage: "sign-up", start: "self" },
          {
            id: "attend",
            stage: "meeting",
            end: true,
            next: [
              { kind: "loop", to: "enter" },
              { kind: "loop", to: "attend" },
            ],
          },
        ],
      },
      { id: "guest", visits: [{ id: "enter", stage: "sign-up", start: "self", end: true }] },
    ],
  };
  const cases = [
    reading("ask", 10),
    reading("borrow", 2, "monthly", "home"),
    reading("join", 8, "weekly", "desk"),
    reading("return", 1, "weekly"),
    reading("save", 0, "daily"),
  ];
  const { data, findings } = costFixture(cases, journeys);
  const ref = (id) => `use_case:${id}`;
  const cell = (id, name) => $(`[data-cell="${name}"]`, row(ref(id)));
  const head = (column) => $(`th[data-column="${column}"]`);
  const caseRows = () => rowRefs().filter((r) => r.startsWith("use_case:"));
  const sortBy = (column) => action("sort", head(column)).click();

  it.each([
    ["No start screen is marked", { name: "home" }],
    ["Cannot be reached", { name: "home", flow_role: "start" }],
  ])(
    'distinguishes "No screen in this case" from "%s" when all distances are unknown',
    (reason, home) => {
      const plan = costFixture([reading("ask", 1), reading("join", 1, "weekly", "desk")], {
        screens: [home, { name: "list" }, { name: "desk" }],
        edges: [analysisEdge("home", "list")],
      });
      mount(createCostView, plan.data, plan.findings);
      for (const [id, expected] of [
        ["join", reason],
        ["ask", "No screen in this case"],
      ]) {
        const depth = cell(id, "entry_depth");
        expect(text(depth)).toBe("Unknown");
        expect.soft(depth.title || $("[title]", depth)?.title, id).toBe(expected);
      }
    },
  );

  it("draws the rows sorted by steps a year, each column with its basis", () => {
    mount(createCostView, data, findings);
    expect($$("table", el)).toHaveLength(2);
    expect(caseRows()).toEqual(costRows(data).rows.map((r) => ref(r.id)));
    expect(text(row(ref("join")))).toContain("Title join");
    expect(text(head("user_steps"))).toContain("Proxy");
    expect(text(head("entry_depth"))).toContain("Proxy");
    expect(text(head("weighted_cost"))).toContain("Estimate");
    expect(head("weighted_cost").getAttribute("aria-sort")).toBe("descending");
    expect(text(cell("ask", "frequency"))).toContain("No frequency");
    expect(text(el)).toContain(factorText(data.factors));
  });

  it("reads an unknown distance as Unknown, with the reason", () => {
    mount(createCostView, data, findings);
    const unknown = cell("join", "entry_depth");
    expect(text(unknown)).toBe("Unknown");
    const title = unknown.title || $("[title]", unknown)?.title;
    expect(["No start screen is marked", "Cannot be reached"]).toContain(title);
    expect(text(cell("borrow", "entry_depth"))).toContain("0");
  });

  it("marks frequent long cases only, and leads to the hint", () => {
    mount(createCostView, data, findings);
    expect(text(row(ref("join")))).toContain("Over 7");
    expect(text(row(ref("ask")))).not.toContain("Over 7");
    expect(text(row(ref("return")))).not.toContain("Over 7");
    [...row(ref("join")).querySelectorAll("button, a")]
      .find((b) => text(b).includes("Over 7"))
      .click();
    const hint = findings.findings.find(
      (f) => f.check === "cost.frequent_long_path" && f.refs[0] === "use_case:join",
    );
    expect(handlers.onFilter.mock.calls).toEqual([[{ finding: hint.id }]]);
    expect(handlers.onGo).not.toHaveBeenCalled();
  });

  it("sorts by a column and back, unknown values last, with aria-sort", () => {
    mount(createCostView, data, findings);
    for (const column of ["user_steps", "weighted_cost"]) {
      const seen = [];
      for (let i = 0; i < 2; i++) {
        sortBy(column);
        const direction = head(column).getAttribute("aria-sort");
        expect(["ascending", "descending"]).toContain(direction);
        seen.push(direction);
        const values = caseRows().map(
          (r) => costRows(data).rows.find((c) => ref(c.id) === r)[column],
        );
        const known = values.filter((v) => v !== null);
        expect(known).toEqual(
          [...known].sort((a, b) => (direction === "ascending" ? a - b : b - a)),
        );
        expect(values.slice(0, known.length)).toEqual(known);
      }
      expect(new Set(seen).size).toBe(2);
    }
    expect(head("user_steps").getAttribute("aria-sort") ?? "none").toBe("none");
  });

  it("drops the estimate when no case has a frequency", () => {
    const plain = costFixture([reading("ask", 1), reading("join", 4)]);
    mount(createCostView, plain.data, plain.findings);
    expect(head("weighted_cost")).toBeNull();
    expect(head("user_steps").getAttribute("aria-sort")).toBe("descending");
    expect(caseRows()).toEqual([ref("join"), ref("ask")]);
  });

  it("lists the journeys with their first value and loops, and opens one on the map", () => {
    mount(createCostView, data, findings);
    expect(text(row("journey:guest"))).toContain("No first value marked");
    expect(text(row("journey:reader"))).toContain("Sam");
    expect($$("li", row("journey:reader"))).toHaveLength(2);
    ($("th button, th a", row("journey:reader")) ?? row("journey:reader")).click();
    expect(handlers.onGo.mock.calls.at(-1)[0]).toMatchObject({
      view: "analysis",
      section: "journey",
      journey: "reader",
    });
  });

  const many = (count) =>
    costFixture(numberedIds("read", count).map((id) => reading(id, 1, "daily")));

  it("shows 6 rows first and the whole list after show more, also over new data", () => {
    const { data, findings } = many(16);
    const view = mount(createCostView, data, findings);
    expect(caseRows()).toHaveLength(6);
    expect(text(action("show-more"))).toContain("Show 10 more");
    action("show-more").click();
    expect(caseRows()).toHaveLength(16);
    const scroller = $("[data-scroll]", el);
    scroller.scrollTop = 25;
    action("sort", head("user_steps")).focus();
    view.render(structuredClone(data), structuredClone(findings));
    expect(caseRows()).toHaveLength(16);
    expect(document.activeElement).toBe(action("sort", head("user_steps")));
    expect($("[data-scroll]", el)).toBe(scroller);
    expect(scroller.scrollTop).toBe(25);
  });

  it("has no show more for a short list, and draws only part of more than 100", () => {
    mount(createCostView, data, findings);
    expect(action("show-more")).toBeNull();
    el.replaceChildren();
    const big = many(150);
    mount(createCostView, big.data, big.findings);
    action("show-more").click();
    expect(caseRows().length).toBeGreaterThan(6);
    expect(caseRows().length).toBeLessThan(150);
  });

  it("writes server strings as text", () => {
    const evil = '<img src=x onerror="boom()">';
    const hostile = costFixture([{ ...reading("ask", 1), title: evil }]);
    mount(createCostView, hostile.data, hostile.findings);
    expect(text(row(ref("ask")))).toContain(evil);
    expect($("img", el)).toBeNull();
  });
});

describe("keyboard focus while a long table is scrolled", () => {
  const ids = numberedIds("reader", 150);
  const long = {
    coverage: () => {
      const personas = ids.map((id) => ({ id, name: id }));
      return coverageFixture({ useCases: [{ id: "borrow", personas: [ids[0]] }], personas });
    },
    objects: () =>
      objectsFixture({ useCases: [{ id: "borrow", creates: numberedIds("note", 150) }] }),
    cost: () => costFixture(numberedIds("read", 150).map((id) => reading(id, 1, "daily"))),
  };
  const tables = [
    ["Coverage", long.coverage, createCoverageView, 36, "persona:"],
    ["Data objects", long.objects, createObjectsView, 64, ""],
    ["Cost", long.cost, createCostView, 40, "use_case:"],
  ];

  // jsdom lays nothing out: the body of the table moves up by what is scrolled, as in a browser.
  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
      const body = this.matches("tbody[data-long]");
      return new DOMRect(0, body ? -this.closest("[data-scroll]").scrollTop : 0, 0, 0);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  /** The table of 150 rows, and the first thing in its 21st row that takes the focus. */
  function open(fixture, create, prefix) {
    const { data, findings } = fixture();
    mount(create, data, findings);
    action("show-more")?.click();
    const rows = $$("[data-row]").filter((r) => r.dataset.row.startsWith(prefix));
    return { first: rows[0].dataset.row, focused: $("[data-focus]", rows[20]) };
  }

  async function scrollToRow(index, height) {
    const scroller = $("[data-scroll]", el);
    scroller.scrollTop = index * height;
    scroller.dispatchEvent(new Event("scroll"));
    await new Promise((drawn) => requestAnimationFrame(drawn));
    return scroller;
  }

  describe.each(tables)("%s", (_name, fixture, create, height, prefix) => {
    it("keeps the focus in the table when the focused row is no longer drawn", async () => {
      const { focused } = open(fixture, create, prefix);
      focused.focus();
      const scroller = await scrollToRow(100, height);

      expect(focused.isConnected).toBe(false);
      expect(document.activeElement).toBe(scroller);
      // The arrow keys are left to the browser, which scrolls the focused scroller.
      const arrow = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      document.activeElement.dispatchEvent(arrow);
      expect(arrow.defaultPrevented).toBe(false);
    });

    it("leaves the focus on a row that stays drawn", async () => {
      const { first, focused } = open(fixture, create, prefix);
      focused.focus();
      const key = focused.dataset.focus;
      const scroller = await scrollToRow(25, height);

      expect(row(first), "the window has moved").toBeNull();
      expect(document.activeElement).not.toBe(scroller);
      expect(document.activeElement.dataset.focus).toBe(key);
    });

    it("never takes a focus from outside the table", async () => {
      open(fixture, create, prefix);
      const outside = document.body.appendChild(document.createElement("button"));
      outside.focus();
      await scrollToRow(100, height);

      expect(document.activeElement).toBe(outside);
    });
  });
});
