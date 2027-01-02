import { describe, expect, it } from "vitest";
import {
  analysisSnapshot,
  analysisStep,
  findingsOf,
  notCheckableOf,
  type CaseSpec,
  type SnapshotSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot } from "./engine.js";

const analyze = (useCases: CaseSpec[], spec: SnapshotSpec = {}) =>
  analyzeSnapshot(analysisSnapshot({ ...spec, useCases }));

describe("state.producer", () => {
  // The entity id equals its object, so the subject and the object give the same state ref.
  const entities = [
    { id: "copy", object: "copy" },
    { id: "copy-dune", object: "copy" },
  ];
  const need = (subject = "copy", property = "reserved") => ({ subject, property, value: true });
  const requiring: CaseSpec = { id: "a", state: [need()] };
  const run = (useCases: CaseSpec[]) =>
    findingsOf(analyze(useCases, { entities }), "state.producer");
  const producer = (extra: Record<string, unknown>): CaseSpec => ({ id: "p", ...extra });
  const dataAfter = (object: string, after: Record<string, unknown>) =>
    producer({ steps: [analysisStep("write", { data: [{ object, after }] })] });

  it("hints at a required property nothing produces", () => {
    const found = run([{ id: "b", state: [need()] }, requiring]);
    expect(found).toMatchObject([
      {
        id: "state.producer|state:copy.reserved",
        severity: "hint",
        refs: ["state:copy.reserved"],
        related: ["use_case:a", "use_case:b"],
      },
    ]);
    expect(found[0]!.message).toContain("copy.reserved");
  });

  it.each([
    ["trigger.state", { trigger: { text: "Reserved", state: [need()] } }],
    [
      "a branch when",
      {
        branches: [{ id: "taken", title: "Taken", when: [need()], steps: [analysisStep("wait")] }],
      },
    ],
    [
      "a variant state",
      { variants: [{ id: "kid", title: "Kid", when: { age: ["child"] }, state: [need()] }] },
    ],
  ])("requires keys from %s", (_where, extra) => {
    expect(run([{ id: "a", ...extra }]).map((f) => f.id)).toEqual([
      "state.producer|state:copy.reserved",
    ]);
  });

  it("reports a requirement of base and variant once", () => {
    const found = run([
      { ...requiring, variants: [{ id: "kid", title: "Kid", when: { age: ["child"] } }] },
    ]);
    expect(found).toMatchObject([
      { id: "state.producer|state:copy.reserved", related: ["use_case:a"] },
    ]);
  });

  it.each([
    ["step data after", dataAfter("copy", { reserved: true })],
    ["an output example", producer({ outputs: [{ object: "copy", example: { reserved: true } }] })],
  ])("is quiet when %s produces the property", (_how, made) => {
    expect(run([requiring, made])).toEqual([]);
  });

  it("matches the object behind the entity subject", () => {
    expect(
      run([{ id: "a", state: [need("copy-dune")] }, dataAfter("copy", { reserved: true })]),
    ).toEqual([]);
  });

  it("compares properties by normalised tokens", () => {
    expect(
      run([
        { id: "a", state: [need("copy", "isReserved")] },
        dataAfter("copy", { is_reserved: true }),
      ]),
    ).toEqual([]);
  });

  it.each([
    [
      "only before holds it",
      producer({
        steps: [analysisStep("write", { data: [{ object: "copy", before: { reserved: true } }] })],
      }),
    ],
    [
      "only an input holds it",
      producer({ inputs: [{ object: "copy", example: { reserved: true } }] }),
    ],
    ["another object produces it", dataAfter("loan", { reserved: true })],
  ])("still reports when %s", (_how, other) => {
    expect(run([requiring, other])).toHaveLength(1);
  });

  it.each(["system", "reader"])(
    "is not checkable for a subject without an object: %s",
    (subject) => {
      const result = analyze([{ id: "a", state: [need(subject, "network_down")] }], {
        personas: [{ id: "reader" }],
      });
      expect(findingsOf(result, "state.producer")).toEqual([]);
      expect(notCheckableOf(result, "state.producer")).toMatchObject([
        { data_needed: `an entity with "object" for "${subject}"` },
      ]);
    },
  );

  it("lets any object produce a property of a subject without an object", () => {
    const result = analyze([
      { id: "a", state: [need("system")] },
      dataAfter("loan", { reserved: true }),
    ]);
    expect(findingsOf(result, "state.producer")).toEqual([]);
    expect(notCheckableOf(result, "state.producer")).toEqual([]);
  });
});

describe("vocabulary.near_duplicate", () => {
  const CHECK = "vocabulary.near_duplicate";
  const pairs = (ids: string[]) =>
    findingsOf(
      analyze([{ id: "a" }], { dataObjects: ids.map((id) => ({ id, name: id })) }),
      CHECK,
    ).map((f) => f.refs);

  it("hints at two data objects that differ by a plural", () => {
    const result = analyze([{ id: "a" }], {
      dataObjects: [
        { id: "open-days", name: "B" },
        { id: "open-day", name: "A" },
      ],
    });
    const found = findingsOf(result, CHECK);
    expect(found).toMatchObject([
      {
        id: `${CHECK}|data_object:open-day|data_object:open-days`,
        severity: "hint",
        refs: ["data_object:open-day", "data_object:open-days"],
        related: [],
      },
    ]);
    expect(found[0]!.message).toContain("open-days");
  });

  it("compares ids that are only used, including case differences", () => {
    const result = analyze([{ id: "a", reads: ["openDay", "open-day"] }]);
    expect(findingsOf(result, CHECK).map((f) => f.refs)).toEqual([
      ["data_object:open-day", "data_object:openDay"],
    ]);
  });

  it.each([
    ["loan", "loan-list"],
    ["loan", "loan-data"],
    ["loan", "loan-item"],
    ["loan", "loan-entry"],
    ["loan", "loan-record"],
    ["loan", "loan-info"],
    ["loan", "loan-details"],
    ["loan", "loan-list-data"],
    ["data", "data-list"],
    ["category", "categories"],
    ["box", "boxes"],
    ["batch", "batches"],
    ["dish", "dishes"],
    ["bus", "buses"],
    ["tie", "ties"],
  ])("treats %s and %s as one name", (a, b) => {
    const refs = [`data_object:${a}`, `data_object:${b}`].sort();
    expect(pairs([a, b])).toEqual([refs]);
  });

  it.each([
    ["loan", "loan-request"],
    ["status", "statu"],
    ["class", "clas"],
    ["analysis", "analysi"],
    ["gas", "ga"],
    ["data", "list"],
  ])("keeps %s and %s apart", (a, b) => {
    expect(pairs([a, b])).toEqual([]);
  });

  it("pairs the smallest name of a group with each other one", () => {
    expect(pairs(["loans", "loan-data", "loan"])).toEqual([
      ["data_object:loan", "data_object:loan-data"],
      ["data_object:loan", "data_object:loans"],
    ]);
  });

  it("compares state properties of one subject", () => {
    const entities = [{ id: "copy", object: "copy" }];
    const state = [
      { subject: "copy", property: "holds", value: 1 },
      { subject: "copy", property: "hold", value: 1 },
    ];
    const found = findingsOf(analyze([{ id: "a", state }], { entities }), CHECK);
    expect(found).toMatchObject([
      {
        id: `${CHECK}|state:copy.hold|state:copy.holds`,
        severity: "hint",
        refs: ["state:copy.hold", "state:copy.holds"],
      },
    ]);
  });

  it("does not compare properties of different subjects", () => {
    const state = [
      { subject: "system", property: "hold", value: 1 },
      { subject: "reader", property: "holds", value: 1 },
    ];
    expect(findingsOf(analyze([{ id: "a", state }]), CHECK)).toEqual([]);
  });
});
