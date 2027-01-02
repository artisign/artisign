import { describe, expect, it } from "vitest";
import { analyzeModel } from "../analysis/engine.ts";
import { buildModel } from "../analysis/model.ts";
import { coverage } from "../http/analysis-parts.ts";
import { analysisSnapshot, numberedIds } from "../tools/test-fixtures.ts";
import { coverageTable, nobodyNamed, onlyGaps } from "./analysis-coverage-data.js";
import { accepted, findingsData } from "./analysis.test-helper.js";

const snapshot = analysisSnapshot({
  useCases: [
    { id: "borrow", title: "Take a book home", group: "Circulation/Desk", personas: ["reader"] },
    { id: "reserve", title: "Hold a copy", group: "Circulation/Online/Holds", personas: ["reader"] },
    { id: "join", title: "Join a circle", group: "Reading circles", personas: ["reader"], constellations: ["branch"] },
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
    { id: "membership", values: [{ id: "adult", label: "Adult" }, { id: "child", label: "Child" }] },
    { id: "format", values: [{ id: "audio", label: "Audiobook" }] },
    { id: "size", scope: "constellations", values: [{ id: "small", label: "Small" }, { id: "large", label: "Large" }] },
    { id: "venue", scope: "constellations", values: [{ id: "library", label: "Library" }] },
  ],
});
const model = buildModel(snapshot);
const result = analyzeModel(model);
const part = /** @type {{ dimensions: object[], personas: object[] }} */ (coverage({
  snapshot, model, result, revision: "r1", etag: '"r1"', acknowledgements: [], invalid: [],
}));
const data = {
  ...part,
  groups: Object.fromEntries(snapshot.useCases.filter((c) => c.group).map((c) => [c.id, c.group])),
  titles: Object.fromEntries([
    ...snapshot.useCases.map((c) => [`use_case:${c.id}`, c.title]),
    ...snapshot.personas.map((p) => [`persona:${p.id}`, p.name]),
    ...snapshot.dimensions.flatMap((d) => d.values.map((v) => [`dimension:${d.id}/${v.id}`, v.label])),
  ]),
};
const { titles, groups } = data;
const findings = findingsData(result.findings, { titles, groups });
/** @param {ReturnType<typeof coverageTable>} table @param {string} ref */
const row = (table, ref) => table.sections.flatMap((s) => s.rows).find((r) => r.ref === ref);

describe("coverageTable", () => {
  it("starts with closed top-level groups by name, including cases with no group last", () => {
    const { columns } = coverageTable(data, findings);
    expect(columns).toMatchObject([
      { kind: "group", label: "Circulation", group: "Circulation" },
      { kind: "group", label: "Reading circles", group: "Reading circles" },
      { kind: "group", label: "No group", group: "" },
    ]);
  });

  it("heads a dimension with its own name, and with a readable id only when there is none", () => {
    const named = { ...data, titles: { ...titles, "dimension:size": "Size of the branch" } };
    const labels = Object.fromEntries(coverageTable(named, findings).sections.map((s) => [s.key, s.label]));
    expect(labels).toMatchObject({ "dimension:size": "Size of the branch", "dimension:venue": "Venue" });
  });

  it("keeps each open group followed by its cases in title order, with distinct cell keys", () => {
    const table = coverageTable(data, findings, { open: ["Reading circles", "Circulation"] });
    expect(table.columns.map((c) => [c.kind, c.label, c.group])).toEqual([
      ["group", "Circulation", "Circulation"],
      ["case", "Hold a copy", "Circulation"],
      ["case", "Take a book home", "Circulation"],
      ["group", "Reading circles", "Reading circles"],
      ["case", "Join a circle", "Reading circles"],
      ["group", "No group", ""],
    ]);
    const keys = table.columns.map((c) => c.key);
    expect(new Set(keys).size).toBe(6);
    const reader = row(table, "persona:reader");
    const cells = keys.map((key) => reader.cells[key]);
    expect(cells.map((c) => c.count)).toEqual([2, 1, 1, 1, 1, 0]);
    expect(cells.map((c) => [...c.use_cases].sort())).toEqual([
      ["borrow", "reserve"], ["reserve"], ["borrow"], ["join"], ["join"], [],
    ]);
    expect(Array.isArray(reader.coveredBy) ? reader.coveredBy.length : reader.coveredBy).toBe(3);
    expect(reader.coveredBy).toEqual(row(coverageTable(data, findings), "persona:reader").coveredBy);
  });

  it("keeps cases with the same title distinct without imposing a tie-breaker", () => {
    const same = { ...titles, "use_case:borrow": "Get a book", "use_case:reserve": "Get a book" };
    const table = coverageTable({ ...data, titles: same }, findingsData(result.findings, { titles: same, groups }),
      { open: ["Circulation"] });
    const cases = table.columns.filter((c) => c.kind === "case");
    expect(cases.map((c) => c.label)).toEqual(["Get a book", "Get a book"]);
    const { cells } = row(table, "persona:reader");
    expect(cases.flatMap((c) => cells[c.key].use_cases).sort()).toEqual(["borrow", "reserve"]);
  });

  it("counts explicit coverage in server dimension order, even for a dimension reached only by any", () => {
    const { sections } = coverageTable({ ...data, dimensions: [...data.dimensions].reverse() }, findings);
    expect(sections).toMatchObject([
      { key: "personas", label: "Personas", covered: 2, total: 4 },
      { key: "dimension:venue", scope: "constellations", covered: 1, total: 1 },
      { key: "dimension:size", scope: "constellations", covered: 1, total: 2 },
      { key: "dimension:membership", scope: "personas", covered: 1, total: 2 },
      { key: "dimension:format", scope: "personas", covered: 0, total: 1 },
    ]);
    for (const section of sections) {
      expect(section.label).toEqual(expect.any(String));
      expect(section.rows).toHaveLength(section.total);
    }
  });

  it.each([
    ["membership", "size", "personas", { constellations: ["branch"] }],
    ["size", "membership", "constellations", { personas: ["reader"] }],
  ])("keeps the reason for unchecked %s separate from %s, even under Only gaps", (unchecked, checked, pool, participants) => {
    const plan = analysisSnapshot({
      useCases: [{ id: "borrow", ...participants }],
      personas: snapshot.personas,
      constellations: snapshot.constellations,
      dimensions: snapshot.dimensions.filter((d) => [unchecked, checked].includes(d.id)),
    });
    const model = buildModel(plan);
    const result = analyzeModel(model);
    const part = coverage({ snapshot: plan, model, result, revision: "r1", etag: '"r1"', acknowledgements: [], invalid: [] });
    const table = coverageTable(
      { ...part, titles, groups },
      findingsData(result.findings, { titles, groups, not_checkable: result.not_checkable }),
    );
    const gaps = onlyGaps(table);
    for (const { sections } of [table, gaps]) {
      const section = (id) => sections.find((s) => s.key === `dimension:${id}`);
      expect(section(unchecked).notCheckable).toBe(`${pool} on use cases`);
      expect(section(checked).notCheckable).toBeFalsy();
      expect(section(checked)).toMatchObject({ covered: 1, total: 2 });
    }
    expect(gaps.sections.find((s) => s.key === `dimension:${unchecked}`).rows).toEqual([]);
    expect(gaps.sections.find((s) => s.key === `dimension:${checked}`).rows).toHaveLength(1);
  });

  it("distinguishes any from explicit coverage and from no participation in each column", () => {
    const table = coverageTable(data, findings, { open: ["Circulation"] });
    const [group, reserve, borrow, circles, none] = table.columns.map((c) => c.key);
    const adult = row(table, "dimension:membership/adult").cells;
    const audio = row(table, "dimension:format/audio").cells;
    const large = row(table, "dimension:size/large").cells;
    expect(adult[group].count).toBe(2);
    expect([...adult[group].use_cases].sort()).toEqual(["borrow", "reserve"]);
    expect(adult[reserve].use_cases).toEqual(["reserve"]);
    expect(adult[borrow].use_cases).toEqual(["borrow"]);
    expect(large[circles]).toMatchObject({ count: 0, use_cases: [] });
    for (const key of [group, reserve, borrow, circles, none]) {
      expect(audio[key]).toHaveProperty("any");
      expect(audio[key].any).not.toEqual(large[key].any);
    }
    expect(adult[none].any).toEqual(audio[none].any);
    expect(adult[group].any).toEqual(large[group].any);
  });

  it.each([
    ["persona:reader", "Sam", null],
    ["persona:child", "Young reader", "gap"],
    ["persona:host", "Circle host", "hint"],
    ["dimension:membership/adult", "Adult", null],
    ["dimension:membership/child", "Child", "hint"],
    ["dimension:format/audio", "Audiobook", "hint"],
    ["dimension:size/large", "Large", "gap"],
  ])("labels %s and takes its state from the open finding", (ref, label, state) => {
    const item = row(coverageTable(data, findings), ref);
    expect(item).toMatchObject({ ref, label, state });
    if (ref === "persona:host") expect(item.generated).toBe(true);
  });

  it("does not infer state from empty cells or a related ref when the persona gap is acknowledged", () => {
    const marked = findings.findings.map((f) => f.id === "coverage.persona|persona:child"
      ? { ...f, acknowledged: accepted.acknowledged } : f);
    const table = coverageTable(data, findingsData(marked, { titles, groups }));
    expect(row(table, "persona:child").state).toBeNull();
    expect(row(table, "dimension:membership/child").state).toBe("hint");
    expect(row(coverageTable(data, findingsData([], { titles, groups })), "persona:host").state).toBeNull();
  });

  it("keeps all 1,000 cases in group cells with the groups closed", () => {
    const ids = numberedIds("read", 1000);
    const large = {
      titles: { "persona:reader": "Sam", ...Object.fromEntries(ids.map((id) => [`use_case:${id}`, id])) },
      groups: Object.fromEntries(ids.map((id, i) => [id, i < 600 ? "Circulation" : "Reading circles"])),
      personas: [{ id: "reader", generated: false, use_cases: ids }], dimensions: [],
    };
    const table = coverageTable(large, findingsData([], { titles: large.titles, groups: large.groups }));
    expect(table.columns.map((c) => c.kind)).toEqual(["group", "group"]);
    const { cells } = row(table, "persona:reader");
    expect(table.columns.map((c) => cells[c.key].count)).toEqual([600, 400]);
    expect(table.columns.flatMap((c) => cells[c.key].use_cases).sort()).toEqual(ids);
  });
});

it("onlyGaps keeps hints and gaps and retains even a fully covered section", () => {
  const table = coverageTable(data, findings);
  const filtered = onlyGaps(table);
  expect(filtered.sections.map((s) => [s.key, s.rows.map((r) => r.ref).sort()])).toEqual([
    ["personas", ["persona:child", "persona:host"]],
    ["dimension:format", ["dimension:format/audio"]],
    ["dimension:membership", ["dimension:membership/child"]],
    ["dimension:size", ["dimension:size/large"]],
    ["dimension:venue", []],
  ]);
  expect(table.sections[0].rows).toHaveLength(4);
});

it.each([
  [[], true],
  [[{ id: "host", generated: true, use_cases: [] }], true],
  [data.personas, false],
])("nobodyNamed for %j", (personas, expected) => {
  expect(nobodyNamed({ ...data, personas })).toBe(expected);
});
