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

const NEVER_CREATED = "lifecycle.data_object.never_created";
const NEVER_READ = "lifecycle.data_object.never_read";
const NEVER_DELETED = "lifecycle.data_object.never_deleted";

const analyze = (useCases: CaseSpec[], spec: SnapshotSpec = {}) =>
  analyzeSnapshot(analysisSnapshot({ ...spec, useCases }));
const dataStep = (id: string, object: string, change: Record<string, unknown> = {}) =>
  analysisStep(id, { data: [{ object, ...change }] });
const createStep = (id: string, object: string) =>
  dataStep(id, object, { after: { status: "new" } });
const deleteStep = (id: string, object: string) =>
  dataStep(id, object, { before: { status: "old" } });

describe("lifecycle: operation of a step data entry", () => {
  const rows: [string, Record<string, unknown>, "create" | "update" | "delete" | "read"][] = [
    ["after only", { after: { status: "new" } }, "create"],
    ["empty before and after", { before: {}, after: { status: "new" } }, "create"],
    ["different before and after", { before: { status: "a" }, after: { status: "b" } }, "update"],
    ["before only", { before: { status: "a" } }, "delete"],
    ["before and empty after", { before: { status: "a" }, after: {} }, "delete"],
    ["the object alone", {}, "read"],
    ["both empty", { before: {}, after: {} }, "read"],
    ["equal before and after", { before: { status: "a" }, after: { status: "a" } }, "read"],
  ];

  it.each(rows)("%s", (_name, change, operation) => {
    const row = { id: "row", group: "lending", steps: [dataStep("touch", "parcel", change)] };

    // Only a create satisfies a reader.
    const withReader = analyze([row, { id: "reader", reads: ["parcel"] }]);
    expect(findingsOf(withReader, NEVER_CREATED, "data_object:parcel")).toHaveLength(
      operation === "create" ? 0 : 1,
    );

    // Read, update and delete each count as a use of a created object.
    const withCreator = analyze([row, { id: "creator", creates: ["parcel"] }]);
    expect(findingsOf(withCreator, NEVER_READ, "data_object:parcel")).toHaveLength(
      operation === "create" ? 1 : 0,
    );

    // Only a delete counts as a delete.
    const withSibling = analyze([
      row,
      { id: "creator", group: "lending", creates: ["parcel", "sibling"] },
      { id: "remover", steps: [deleteStep("drop", "sibling")] },
    ]);
    expect(findingsOf(withSibling, NEVER_DELETED, "data_object:parcel")).toHaveLength(
      operation === "delete" ? 0 : 1,
    );
  });

  it("treats an output that is also an input as an update, not a create", () => {
    const result = analyze([{ id: "edit", reads: ["parcel"], creates: ["parcel"] }]);
    expect(findingsOf(result, NEVER_CREATED, "data_object:parcel")).toHaveLength(1);
  });
});

describe(NEVER_CREATED, () => {
  const run = (useCases: CaseSpec[], spec?: SnapshotSpec) =>
    findingsOf(analyze(useCases, spec), NEVER_CREATED, "data_object:loan");

  it("is a gap with two reading cases, which it names as related", () => {
    const found = run([
      { id: "b", reads: ["loan"] },
      { id: "a", reads: ["loan"] },
    ]);
    expect(found).toMatchObject([
      {
        id: `${NEVER_CREATED}|data_object:loan`,
        severity: "gap",
        refs: ["data_object:loan"],
        related: ["use_case:a", "use_case:b"],
      },
    ]);
    expect(found[0]!.message).toContain("loan");
  });

  it("counts updating and deleting cases as reading cases", () => {
    const found = run([
      { id: "a", steps: [dataStep("edit", "loan", { before: { s: 1 }, after: { s: 2 } })] },
      { id: "b", steps: [deleteStep("drop", "loan")] },
    ]);
    expect(found).toMatchObject([{ severity: "gap", related: ["use_case:a", "use_case:b"] }]);
  });

  it("names a case by its base ref when only a variant reads the object", () => {
    const steps = [{ op: "append", step: dataStep("look", "loan") }];
    const variants = [{ id: "kid", title: "Kid", when: { age: ["child"] }, steps }];
    expect(run([{ id: "a", variants }])).toMatchObject([
      { severity: "hint", related: ["use_case:a"] },
    ]);
  });

  it("is a hint with one reading case", () => {
    expect(run([{ id: "a", steps: [dataStep("look", "loan")] }])).toMatchObject([
      { severity: "hint", related: ["use_case:a"] },
    ]);
  });

  it.each([
    ["an output", { creates: ["loan"] }],
    ["a main step", { steps: [createStep("make", "loan")] }],
    [
      "a branch step",
      {
        branches: [
          {
            id: "late",
            title: "Late",
            when: [{ subject: "system", property: "late", value: true }],
            steps: [createStep("make", "loan")],
          },
        ],
      },
    ],
    [
      "a variant step",
      {
        variants: [
          {
            id: "kid",
            title: "Kid",
            when: { age: ["child"] },
            steps: [{ op: "append", step: createStep("make", "loan") }],
          },
        ],
      },
    ],
    [
      "a variant output",
      {
        variants: [
          {
            id: "kid",
            title: "Kid",
            when: { age: ["child"] },
            outputs: [{ object: "loan", example: { code: "a" } }],
          },
        ],
      },
    ],
  ])("is quiet when %s creates the object", (_where, extra) => {
    expect(
      run([
        { id: "reader", reads: ["loan"] },
        { id: "maker", ...extra },
      ]),
    ).toEqual([]);
  });

  it("is quiet when a world entity is an instance of the object", () => {
    expect(
      run([{ id: "a", reads: ["loan"] }], { entities: [{ id: "first-loan", object: "loan" }] }),
    ).toEqual([]);
  });

  it("reports a problem of base and variant once", () => {
    const found = run([
      {
        id: "a",
        steps: [dataStep("look", "loan")],
        variants: [{ id: "kid", title: "Kid", when: { age: ["child"] } }],
      },
    ]);
    expect(found).toMatchObject([{ severity: "hint", related: ["use_case:a"] }]);
  });

  describe("steps without a data block", () => {
    const check = (object: Record<string, unknown>, step: Record<string, unknown>) => {
      // Two readers: one case that only takes the object as input is no finding at all (C38.4).
      const reads = [object["id"] as string];
      const result = analyze(
        [
          { id: "a", reads, steps: [step] },
          { id: "b", reads },
        ],
        { dataObjects: [object] },
      );
      return {
        found: findingsOf(result, NEVER_CREATED),
        open: notCheckableOf(result, NEVER_CREATED),
      };
    };
    const needs = (step: string, object: string) => ({
      check: NEVER_CREATED,
      ref: `use_case:a/${step}`,
      data_needed: `data (before/after) for "${object}"`,
    });

    it.each([
      ["the id in the step id", { id: "loan", name: "Loan" }, analysisStep("save-loans")],
      [
        "the id in the action",
        { id: "loan", name: "Loan" },
        analysisStep("save", { action: "Stores the loan." }),
      ],
      [
        "a camel-case action",
        { id: "open-day", name: "Open day" },
        analysisStep("save", { action: "Writes openDays" }),
      ],
      [
        "a name unlike the id",
        { id: "slip", name: "Receipt" },
        analysisStep("save", { action: "Prints the receipt" }),
      ],
      [
        "the name",
        { id: "slip", name: "Lending slip" },
        analysisStep("save", { action: "Prints the lending slip" }),
      ],
      [
        "an -ies plural",
        { id: "library-entry", name: "x y" },
        analysisStep("save", { action: "Lists library entries" }),
      ],
      ["a -xes plural", { id: "box", name: "x y" }, analysisStep("pack-boxes")],
      ["a -ches plural", { id: "batch", name: "x y" }, analysisStep("pack-batches")],
    ])("is not checkable when a step names the object by %s", (_how, object, step) => {
      const { found, open } = check(object, step);
      expect(found).toEqual([]);
      expect(open).toEqual([needs(step["id"] as string, object.id)]);
    });

    it.each([
      ["caches", "cache", "Clears the caches"],
      ["a singular", "movies", "Rates one movie"],
      ["movies", "movie", "Lists movies"],
      ["statuses", "status", "Shows statuses"],
      ["uses", "use", "Counts uses"],
    ])("matches %s in the step text against the object %s", (_how, id, action) => {
      const { found, open } = check({ id, name: "x y" }, analysisStep("save", { action }));
      expect(found).toEqual([]);
      expect(open).toEqual([needs("save", id)]);
    });

    it.each([
      ["part", "Plans the party"],
      ["part", "Lists parties"],
      ["plan", "Boards the plane"],
    ])("does not match the object %s in: %s", (id, action) => {
      const { found, open } = check({ id, name: "x y" }, analysisStep("save", { action }));
      expect(found).toHaveLength(1);
      expect(open).toEqual([]);
    });

    it.each([
      [
        "tokens that are not contiguous",
        { id: "loan-request", name: "x y" },
        analysisStep("save", { action: "Request a loan" }),
      ],
      [
        "only the last word of the id",
        { id: "loan-request", name: "x y" },
        analysisStep("save", { action: "Sends the request" }),
      ],
      [
        "a longer word",
        { id: "loan", name: "Loan" },
        analysisStep("save", { action: "Loaned out" }),
      ],
    ])("still reports the finding for %s", (_how, object, step) => {
      const { found, open } = check(object, step);
      expect(found).toHaveLength(1);
      expect(open).toEqual([]);
    });

    it("ignores a step that has a data block, even one for another object", () => {
      const { found, open } = check(
        { id: "loan", name: "Loan" },
        analysisStep("save-loan", { data: [{ object: "shelf" }] }),
      );
      expect(found).toHaveLength(1);
      expect(open).toEqual([]);
    });

    it("lists every such step, and an inherited one only under the base", () => {
      const result = analyze([
        {
          id: "a",
          reads: ["loan"],
          steps: [analysisStep("save-loan")],
          variants: [
            {
              id: "kid",
              title: "Kid",
              when: { age: ["child"] },
              steps: [{ op: "append", step: analysisStep("print-loan") }],
            },
          ],
        },
        { id: "b", reads: ["loan"] },
      ]);
      expect(findingsOf(result, NEVER_CREATED, "data_object:loan")).toEqual([]);
      expect(notCheckableOf(result, NEVER_CREATED).map((n) => n.ref)).toEqual([
        "use_case:a#kid/print-loan",
        "use_case:a/save-loan",
      ]);
    });
  });
});

describe(NEVER_READ, () => {
  const run = (useCases: CaseSpec[], spec?: SnapshotSpec) =>
    findingsOf(analyze(useCases, spec), NEVER_READ, "data_object:audit-note");
  const writer = { id: "a", creates: ["audit-note"] };

  it("reports an object that is only created", () => {
    const found = run([{ id: "b", creates: ["audit-note"] }, writer]);
    expect(found).toMatchObject([
      {
        id: `${NEVER_READ}|data_object:audit-note`,
        severity: "hint",
        refs: ["data_object:audit-note"],
        related: ["use_case:a", "use_case:b"],
      },
    ]);
    expect(found[0]!.message).toContain("audit-note");
  });

  it("names a case by its base ref when only a variant creates the object", () => {
    const steps = [{ op: "append", step: createStep("make", "audit-note") }];
    const variants = [{ id: "kid", title: "Kid", when: { age: ["child"] }, steps }];
    expect(run([{ id: "a", variants }])).toMatchObject([{ related: ["use_case:a"] }]);
  });

  it("is not quieted by a field of the object that names itself", () => {
    const fields = [{ name: "parent", type: "ref", ref: "audit-note" }];
    expect(run([writer], { dataObjects: [{ id: "audit-note", name: "x", fields }] })).toHaveLength(
      1,
    );
  });

  it.each(["ref", "list"])("is quiet when a %s field of another object names it", (type) => {
    const dataObjects = [
      { id: "loan", name: "Loan", fields: [{ name: "note", type, ref: "audit-note" }] },
    ];
    expect(run([writer], { dataObjects })).toEqual([]);
  });

  it("is not checkable when a step names the object without data", () => {
    const result = analyze([
      { ...writer, steps: [analysisStep("show", { action: "Shows the audit note" })] },
    ]);
    expect(findingsOf(result, NEVER_READ, "data_object:audit-note")).toEqual([]);
    expect(notCheckableOf(result, NEVER_READ)).toEqual([
      {
        check: NEVER_READ,
        ref: "use_case:a/show",
        data_needed: 'data (before/after) for "audit-note"',
      },
    ]);
  });
});

describe(NEVER_DELETED, () => {
  const run = (useCases: CaseSpec[]) =>
    findingsOf(analyze(useCases), NEVER_DELETED, "data_object:loan");
  const creator: CaseSpec = { id: "a", group: "lending", creates: ["loan", "reservation"] };
  const remover = (extra: Record<string, unknown> = {}): CaseSpec => ({
    id: "z",
    steps: [deleteStep("cancel", "reservation")],
    ...extra,
  });

  it("hints at the object that cannot be deleted although a sibling of its group can", () => {
    const found = run([creator, remover()]);
    expect(found).toMatchObject([
      {
        id: `${NEVER_DELETED}|data_object:loan`,
        severity: "hint",
        refs: ["data_object:loan"],
        related: ["data_object:reservation"],
      },
    ]);
    expect(found[0]!.message).toContain("loan");
    expect(found[0]!.message).toContain("reservation");
  });

  it("lists all deletable siblings, sorted", () => {
    const found = run([
      { id: "a", group: "lending", creates: ["loan", "reservation", "hold"] },
      remover({ steps: [deleteStep("cancel", "reservation"), deleteStep("release", "hold")] }),
    ]);
    expect(found[0]!.related).toEqual(["data_object:hold", "data_object:reservation"]);
  });

  it("is quiet when nothing in the group is deleted", () => {
    expect(run([creator])).toEqual([]);
  });

  it("is quiet when the object itself can be deleted", () => {
    expect(
      run([
        creator,
        remover({ steps: [deleteStep("cancel", "reservation"), deleteStep("end", "loan")] }),
      ]),
    ).toEqual([]);
  });

  it.each([
    ["cases without a group", [{ id: "a", creates: ["loan", "reservation"] }]],
    [
      "another group string",
      [
        { id: "a", group: "lending", creates: ["loan"] },
        { id: "b", group: "lending/holds", creates: ["reservation"] },
      ],
    ],
  ])("does not relate objects through %s", (_what, creators) => {
    expect(run([...creators, remover()])).toEqual([]);
  });

  it("is not checkable when a step names the object without data", () => {
    const result = analyze([{ ...creator, steps: [analysisStep("close-loan")] }, remover()]);
    expect(findingsOf(result, NEVER_DELETED, "data_object:loan")).toEqual([]);
    expect(notCheckableOf(result, NEVER_DELETED)).toEqual([
      {
        check: NEVER_DELETED,
        ref: "use_case:a/close-loan",
        data_needed: 'data (before/after) for "loan"',
      },
    ]);
  });
});
