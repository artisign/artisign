import { describe, expect, it } from "vitest";
import { analyzeModel } from "../analysis/engine.ts";
import { buildModel } from "../analysis/model.ts";
import { lifecycle } from "../http/analysis-parts.ts";
import { analysisSnapshot, analysisStep } from "../tools/test-fixtures.ts";
import { objectRows, uncheckedSteps } from "./analysis-objects-data.js";
import { accepted, findingsData } from "./analysis.test-helper.js";

const snapshot = analysisSnapshot({
  dataObjects: [
    { id: "card", name: "Reader card" },
    { id: "note", name: "Borrowing slip" },
    { id: "loan", name: "Loan" },
    { id: "hold", name: "Account hold" },
    { id: "edition", name: "Edition" },
    { id: "shelf", name: "Bookshelf" },
    { id: "stamp", name: "Date stamp" },
    { id: "tag", name: "Book tag" },
    { id: "tag-list", name: "Index" },
  ],
  useCases: [
    { id: "borrow", group: "Circulation", reads: ["card"], creates: ["loan", "note", "hold"] },
    { id: "check", reads: ["card", "edition", "hold", "loan"] },
    { id: "list", reads: ["loan"] },
    { id: "renew", reads: ["loan"], creates: ["loan"] },
    { id: "return", steps: [analysisStep("close", { data: [{ object: "loan", before: { open: true } }] })] },
    {
      id: "inspect", reads: ["stamp", "tag"], steps: [analysisStep("check-stamp"), analysisStep("scan-tag")],
      variants: [{
        id: "desk", title: "At the desk", when: { location: ["desk"] },
        steps: [{ op: "append", step: analysisStep("apply-stamp") }],
      }],
    },
  ],
});
const model = buildModel(snapshot);
const result = analyzeModel(model);
const titles = Object.fromEntries([
  ...snapshot.useCases.map((c) => [`use_case:${c.id}`, c.title]),
  ...snapshot.dataObjects.map((o) => [`data_object:${o.id}`, o.name]),
]);
const groups = { borrow: "Circulation" };
const part = /** @type {{ data_objects: { unknown: string[] }[] }} */ (lifecycle({
  snapshot, model, result, revision: "r1", etag: '"r1"', acknowledgements: [], invalid: [],
}));
const data = { ...part, titles, groups };
const findings = findingsData(result.findings, { titles, groups, not_checkable: result.not_checkable });
const stamps = ["use_case:inspect#desk/apply-stamp", "use_case:inspect/check-stamp"];

describe("objectRows", () => {
  it("orders gaps before hints before other objects, breaking each tie by title", () => {
    const rows = objectRows(data, findings);
    expect(rows.map((r) => [r.id, r.title, r.finding?.severity ?? null])).toEqual([
      ["card", "Reader card", "gap"],
      ["hold", "Account hold", "hint"],
      ["note", "Borrowing slip", "hint"],
      ["tag", "Book tag", null],
      ["shelf", "Bookshelf", null],
      ["stamp", "Date stamp", null],
      // The input of one single case is no finding (ADR-019 C38.4).
      ["edition", "Edition", null],
      ["tag-list", "Index", null],
      ["loan", "Loan", null],
    ]);
  });

  it("keeps all cases for the popover, including a third reader and a case in two columns", () => {
    const loan = objectRows(data, findings).find((r) => r.id === "loan");
    expect(loan).toMatchObject({
      create: ["borrow"], read: ["check", "list", "renew"], update: ["renew"],
      delete: ["return"], unknown: [], finding: null,
    });
  });

  it("keeps distinct objects tied on severity and title", () => {
    const same = { ...titles, "data_object:hold": "Record", "data_object:edition": "Record" };
    const rows = objectRows({ ...data, titles: same }, findingsData(result.findings, { titles: same, groups }));
    expect(rows.filter((r) => r.title === "Record").map((r) => r.id).sort()).toEqual(["edition", "hold"]);
  });

  it("gives an object with a never-read and a never-deleted hint one of them, as the engine wrote it", () => {
    const slip = objectRows(data, findings).find((r) => r.id === "note");
    expect(slip).toMatchObject({ create: ["borrow"], read: [], update: [], delete: [], unknown: [] });
    const hints = result.findings.filter((f) => f.refs[0] === "data_object:note" && f.check.startsWith("lifecycle."));
    expect(hints.map((f) => [f.check, f.severity]).sort()).toEqual([
      ["lifecycle.data_object.never_deleted", "hint"],
      ["lifecycle.data_object.never_read", "hint"],
    ]);
    expect(hints).toContainEqual(slip.finding);
  });

  it.each([
    [["never_read"], "never_deleted", "hint"],
    [["never_deleted"], "never_read", "hint"],
    [["never_read", "never_deleted"], null, null],
  ])("selects the worst remaining open finding after acknowledging %j", (checks, check, severity) => {
    const ids = checks.map((name) => `lifecycle.data_object.${name}|data_object:note`);
    const marked = result.findings.map((f) => ids.includes(f.id) ? { ...f, acknowledged: accepted.acknowledged } : f);
    const rows = objectRows(data, findingsData(marked, { titles, groups }));
    const slip = rows.find((r) => r.id === "note");
    if (check === null) {
      expect(slip.finding).toBeNull();
      expect(rows.findIndex((r) => r.id === "note")).toBeGreaterThan(rows.findIndex((r) => r.id === "hold"));
    } else {
      const id = `lifecycle.data_object.${check}|data_object:note`;
      expect(slip.finding).toMatchObject({ id, severity, refs: ["data_object:note"] });
      expect(slip.finding).toEqual(result.findings.find((f) => f.id === id));
    }
  });

  it("ignores vocabulary findings and related objects, keeping the unknown step refs", () => {
    const rows = objectRows(data, findings);
    expect(rows.find((r) => r.id === "tag")).toMatchObject({
      finding: null, unknown: ["use_case:inspect/scan-tag"],
    });
    expect(rows.find((r) => r.id === "tag-list").finding).toBeNull();
    expect(rows.find((r) => r.id === "stamp")).toMatchObject({ finding: null, unknown: stamps });
    expect(rows.find((r) => r.id === "loan").finding).toBeNull();
  });

  it("does not compute a warning from empty operations when there are no findings", () => {
    const rows = objectRows(data, findingsData([], { titles, groups }));
    expect(rows.find((r) => r.id === "note").finding).toBeNull();
    expect(rows.map((r) => r.title)).toEqual([
      "Account hold", "Book tag", "Bookshelf", "Borrowing slip", "Date stamp",
      "Edition", "Index", "Loan", "Reader card",
    ]);
  });
});

describe("uncheckedSteps", () => {
  it("groups every unknown step under its object, including variant steps", () => {
    const unchecked = uncheckedSteps(data);
    expect(unchecked).toHaveLength(2);
    expect(unchecked).toEqual(expect.arrayContaining([
      { object: "stamp", steps: stamps },
      { object: "tag", steps: ["use_case:inspect/scan-tag"] },
    ]));
  });

  it("leaves out the section when all steps are known", () => {
    expect(uncheckedSteps({ ...data, data_objects: data.data_objects.filter((o) => !o.unknown.length) })).toEqual([]);
  });

  it("has no rows in either list without data objects", () => {
    const empty = { titles: {}, groups: {}, data_objects: [] };
    expect(objectRows(empty, findingsData([]))).toEqual([]);
    expect(uncheckedSteps(empty)).toEqual([]);
  });
});
