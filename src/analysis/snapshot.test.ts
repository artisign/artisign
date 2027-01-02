import { describe, expect, it } from "vitest";
import {
  analysisCase,
  analysisSnapshot,
  analysisStep,
  findingsOf,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot, diffFindings } from "./engine.js";
import * as api from "./index.js";
import { applyChanges, applyRename } from "./snapshot.js";
import type { Finding } from "./types.js";

describe("applyChanges", () => {
  const before = () =>
    analysisSnapshot({
      useCases: [{ id: "borrow", title: "Borrow", group: "lending" }, { id: "return" }],
      personas: [{ id: "reader" }],
    });

  it("replaces an entry with the same id as a whole and keeps the others", () => {
    const after = applyChanges(before(), {
      useCases: [analysisCase({ id: "borrow", title: "Borrow a book" })],
    });
    expect(after.useCases.map((c) => [c.id, c.title, c.group])).toEqual([
      ["borrow", "Borrow a book", undefined],
      ["return", "return", undefined],
    ]);
    expect(after.personas).toEqual(before().personas);
  });

  it("adds new entries and keeps the use cases sorted by id", () => {
    const after = applyChanges(before(), {
      useCases: [analysisCase({ id: "archive" }), analysisCase({ id: "renew" })],
    });
    expect(after.useCases.map((c) => c.id)).toEqual(["archive", "borrow", "renew", "return"]);
  });

  it("does not change its input", () => {
    const snapshot = before();
    applyChanges(snapshot, { useCases: [analysisCase({ id: "archive" })], personas: [] });
    expect(snapshot).toEqual(before());
  });
});

describe("applyRename", () => {
  it("renames a data object everywhere, so findings carry the new id", () => {
    const build = () =>
      analysisSnapshot({
        useCases: [
          { id: "a", reads: ["loan"] },
          {
            id: "b",
            steps: [analysisStep("save", { data: [{ object: "loan" }] })],
            branches: [
              {
                id: "late",
                title: "Late",
                when: [{ subject: "system", property: "late", value: true }],
                steps: [analysisStep("warn", { data: [{ object: "loan" }] })],
              },
            ],
          },
        ],
        dataObjects: [{ id: "loan", name: "Loan" }],
        entities: [{ id: "first-loan", object: "loan" }],
      });
    const snapshot = build();
    const renamed = applyRename(snapshot, { ref: "data_object:loan", to: "lending" });

    expect(snapshot).toEqual(build());
    expect(renamed.dataObjects.map((o) => o.id)).toContain("lending");
    expect(renamed.dataObjects.map((o) => o.id)).not.toContain("loan");
    expect(renamed.entities.map((e) => e.object)).toContain("lending");
    expect(JSON.stringify(renamed.useCases)).not.toContain('"object":"loan"');
    expect(JSON.stringify(renamed.useCases).match(/"object":"lending"/g)).toHaveLength(3);
  });

  it("renames a screen in the screen list, variant links, step targets and edges", () => {
    const snapshot = analysisSnapshot({
      useCases: [{ id: "a", steps: [analysisStep("open", { target: { screen: "catalog" } })] }],
      screens: [
        { name: "catalog" },
        { name: "catalog-empty", variant_of: "catalog", variant_kind: "state" },
      ],
      edges: [{ from_screen: "catalog", from_node: "n", event: "tap", to_screen: "catalog-empty" }],
    });
    const renamed = applyRename(snapshot, { ref: "screen:catalog", to: "search" });

    expect(renamed.screens.map((s) => s.name)).toEqual(["catalog-empty", "search"]);
    expect(renamed.screens.find((s) => s.name === "catalog-empty")?.variant_of).toBe("search");
    expect(renamed.useCases[0]!.steps[0]!.target?.screen).toBe("search");
    expect(renamed.edges[0]!.from_screen).toBe("search");
    expect(snapshot.useCases[0]!.steps[0]!.target?.screen).toBe("catalog");
  });

  it("changes the id of a finding about the renamed object", () => {
    const snapshot = analysisSnapshot({
      useCases: [
        { id: "a", reads: ["loan"] },
        { id: "b", reads: ["loan"] },
      ],
    });
    const renamed = applyRename(snapshot, { ref: "data_object:loan", to: "lending" });
    expect(
      findingsOf(analyzeSnapshot(renamed), "lifecycle.data_object.never_created").map((f) => f.id),
    ).toEqual(["lifecycle.data_object.never_created|data_object:lending"]);
  });
});

describe("diffFindings", () => {
  const finding = (id: string, message = id): Finding => ({
    id,
    check: "c",
    severity: "gap",
    refs: [],
    related: [],
    message,
  });

  it("compares by id only", () => {
    const diff = diffFindings(
      [finding("kept", "old text"), finding("gone")],
      [finding("kept", "new text"), finding("new")],
    );
    expect(diff.introduced.map((f) => f.id)).toEqual(["new"]);
    expect(diff.resolved.map((f) => f.id)).toEqual(["gone"]);
  });

  it("is empty for equal id sets", () => {
    expect(diffFindings([finding("a")], [finding("a", "other")])).toEqual({
      introduced: [],
      resolved: [],
    });
  });
});

describe("public API", () => {
  it.each([
    "analyzeSnapshot",
    "diffFindings",
    "findingId",
    "compareFindings",
    "ownerOf",
    "applyChanges",
    "applyRename",
  ])("exports %s from the index", (name) => {
    expect(api).toHaveProperty(name, expect.any(Function));
  });
});

describe("applyRename of a state key", () => {
  const need = (subject: string) => ({ subject, property: "reserved", value: true });
  const build = () =>
    analysisSnapshot({
      entities: [
        { id: "copy-dune", object: "copy" },
        { id: "copy-emma", object: "copy" },
      ],
      useCases: [
        {
          id: "a",
          state: [need("copy-dune"), need("system")],
          trigger: { text: "Reserved", state: [need("copy-emma")] },
          branches: [
            {
              id: "taken",
              title: "Taken",
              when: [need("copy-emma")],
              steps: [analysisStep("wait")],
            },
          ],
          variants: [
            { id: "kid", title: "Kid", when: { age: ["child"] }, state: [need("copy-emma")] },
          ],
        },
      ],
    });

  it("renames the property on every subject with that key and no other", () => {
    const snapshot = build();
    const [renamed] = applyRename(snapshot, { ref: "state:copy.reserved", to: "held" }).useCases;

    expect(snapshot).toEqual(build());
    expect(renamed!.state?.map((s) => [s.subject, s.property])).toEqual([
      ["copy-dune", "held"],
      ["system", "reserved"],
    ]);
    const trigger = renamed!.trigger as { state: { property: string }[] };
    expect(trigger.state[0]!.property).toBe("held");
    expect(renamed!.branches![0]!.when[0]!.property).toBe("held");
    expect(renamed!.variants![0]!.state![0]!.property).toBe("held");
  });

  it("changes the id of the finding about the key", () => {
    const result = analyzeSnapshot(
      applyRename(build(), { ref: "state:copy.reserved", to: "held" }),
    );
    expect(findingsOf(result, "state.producer").map((f) => f.id)).toEqual([
      "state.producer|state:copy.held",
    ]);
  });
});

describe("applyRename of a produced state", () => {
  const need = { subject: "copy-dune", property: "reserved", value: true };
  const example = { reserved: true };
  const write = (id: string) =>
    analysisStep(id, {
      data: [
        { object: "copy", before: { reserved: false }, after: example },
        { object: "loan", after: example },
      ],
    });
  const items = [
    { object: "copy", example },
    { object: "loan", example },
  ];
  const build = () =>
    analysisSnapshot({
      entities: [{ id: "copy-dune", object: "copy" }],
      useCases: [
        {
          id: "a",
          state: [need],
          inputs: items,
          outputs: items,
          steps: [write("main")],
          branches: [{ id: "taken", title: "Taken", when: [need], steps: [write("branch")] }],
          variants: [
            {
              id: "kid",
              title: "Kid",
              when: { age: ["child"] },
              inputs: items,
              outputs: items,
              steps: [{ op: "append", step: write("added") }],
            },
          ],
        },
      ],
    });

  /** The property keys of every example, before and after that belongs to the object. */
  function keysOf(value: unknown, object: string): string[] {
    if (typeof value !== "object" || value === null) return [];
    const entry = value as Record<string, unknown>;
    const own =
      entry["object"] === object
        ? [entry["example"], entry["before"], entry["after"]].flatMap((v) => Object.keys(v ?? {}))
        : [];
    return [...own, ...Object.values(entry).flatMap((v) => keysOf(v, object))];
  }

  it("renames the keys in step data and examples of that object only", () => {
    const renamed = applyRename(build(), { ref: "state:copy.reserved", to: "held" });
    expect(new Set(keysOf(renamed.useCases, "copy"))).toEqual(new Set(["held"]));
    expect(new Set(keysOf(renamed.useCases, "loan"))).toEqual(new Set(["reserved"]));
  });

  it("introduces no finding", () => {
    const before = analyzeSnapshot(build());
    const after = analyzeSnapshot(applyRename(build(), { ref: "state:copy.reserved", to: "held" }));
    expect(findingsOf(before, "state.producer")).toEqual([]);
    expect(diffFindings(before.findings, after.findings).introduced).toEqual([]);
  });
});

describe("applyRename of a state whose names contain dots", () => {
  const build = () =>
    analysisSnapshot({
      entities: [{ id: "prefs", object: "app.settings" }],
      useCases: [
        {
          id: "a",
          state: [
            { subject: "prefs", property: "theme", value: true },
            { subject: "mail.server", property: "online", value: true },
          ],
        },
      ],
    });
  const properties = (ref: string, to: string) =>
    applyRename(build(), { ref, to }).useCases[0]!.state?.map((s) => s.property);

  it("matches an object with a dot", () => {
    expect(properties("state:app.settings.theme", "skin")).toEqual(["skin", "online"]);
  });

  it("matches a subject with a dot", () => {
    expect(properties("state:mail.server.online", "up")).toEqual(["theme", "up"]);
  });
});

describe("applyRename inside variants, edges and data fields", () => {
  const kid = (extra: Record<string, unknown>) => ({
    variants: [{ id: "kid", title: "Kid", when: { age: ["child"] }, ...extra }],
  });
  const branch = (extra: Record<string, unknown>) => ({
    id: "taken",
    title: "Taken",
    when: [{ subject: "system", property: "late", value: true }],
    steps: [analysisStep("wait")],
    ...extra,
  });
  const loan = [{ object: "loan", example: { code: "a" } }];
  const renameLoan = (extra: Record<string, unknown>) => {
    const snapshot = analysisSnapshot({ useCases: [{ id: "a", ...extra }] });
    return applyRename(snapshot, { ref: "data_object:loan", to: "lending" });
  };
  const save = analysisStep("save", { data: [{ object: "loan" }] });

  it.each([
    ["a step a variant adds", kid({ steps: [{ op: "append", step: save }] })],
    [
      "a branch a variant adds",
      kid({ steps: [{ op: "add_branch", branch: branch({ steps: [save] }) }] }),
    ],
    ["variant inputs", kid({ inputs: loan })],
    ["variant outputs", kid({ outputs: loan })],
  ])("renames a data object in %s", (_where, extra) => {
    const [renamed] = renameLoan(extra).useCases;
    const written = JSON.stringify(renamed);
    expect(written).toContain('"object":"lending"');
    expect(written).not.toContain('"object":"loan"');
  });

  it("renames the ref of a data field", () => {
    const fields = [{ name: "origin", type: "ref", ref: "loan" }];
    const snapshot = analysisSnapshot({ dataObjects: [{ id: "fine", name: "Fine", fields }] });
    const renamed = applyRename(snapshot, { ref: "data_object:loan", to: "lending" });
    expect(renamed.dataObjects[0]!.fields[0]!.ref).toBe("lending");
  });

  it("renames the target of an edge", () => {
    const snapshot = analysisSnapshot({
      screens: [{ name: "catalog" }, { name: "home" }],
      edges: [{ from_screen: "home", from_node: "n", event: "tap", to_screen: "catalog" }],
    });
    const renamed = applyRename(snapshot, { ref: "screen:catalog", to: "search" });
    expect(renamed.edges[0]).toMatchObject({ from_screen: "home", to_screen: "search" });
  });

  it("renames a screen in a step a variant adds", () => {
    const step = analysisStep("open", { target: { screen: "catalog" } });
    const snapshot = analysisSnapshot({
      useCases: [{ id: "a", ...kid({ steps: [{ op: "append", step }] }) }],
    });
    const renamed = applyRename(snapshot, { ref: "screen:catalog", to: "search" });
    expect(JSON.stringify(renamed.useCases)).toContain('"screen":"search"');
    expect(JSON.stringify(renamed.useCases)).not.toContain('"screen":"catalog"');
  });

  const need = { subject: "copy-dune", property: "reserved", value: true };
  const renameReserved = (extra: Record<string, unknown>) => {
    const snapshot = analysisSnapshot({
      entities: [{ id: "copy-dune", object: "copy" }],
      useCases: [{ id: "a", ...extra }],
    });
    return applyRename(snapshot, { ref: "state:copy.reserved", to: "held" }).useCases[0]!;
  };

  it.each(["add_branch", "replace_branch"])("renames a state in the when of %s", (op) => {
    const renamed = renameReserved({
      ...(op === "replace_branch" ? { branches: [branch({})] } : {}),
      ...kid({
        steps: [
          {
            op,
            ...(op === "replace_branch" ? { branch_id: "taken" } : {}),
            branch: branch({ when: [need] }),
          },
        ],
      }),
    });
    const [written] = renamed.variants![0]!.steps!;
    expect(written).toMatchObject({ branch: { when: [{ property: "held" }] } });
  });

  it.each(["inputs", "outputs"])("renames a produced state in variant %s", (side) => {
    const renamed = renameReserved(
      kid({ [side]: [{ object: "copy", example: { reserved: true } }] }),
    );
    expect(renamed.variants![0]![side as "inputs"]![0]!.example).toEqual({ held: true });
  });
});

describe("applyRename of a state with several spellings", () => {
  const need = (property: string) => ({ subject: "copy-dune", property, value: true });
  const build = () =>
    analysisSnapshot({
      entities: [{ id: "copy-dune", object: "copy" }],
      useCases: [
        { id: "a", state: [need("isReserved")] },
        { id: "b", state: [need("is_reserved")] },
        {
          id: "c",
          outputs: [{ object: "copy", example: { isReserved: true } }],
          steps: [
            analysisStep("write", {
              data: [
                { object: "copy", after: { is_reserved: true } },
                { object: "loan", after: { is_reserved: true } },
              ],
            }),
          ],
        },
      ],
    });

  it.each(["state:copy.isReserved", "state:copy.is_reserved"])(
    "renames every spelling on both sides for %s",
    (ref) => {
      const renamed = applyRename(build(), { ref, to: "held" });
      const [a, b, c] = renamed.useCases;
      expect([a!.state![0]!.property, b!.state![0]!.property]).toEqual(["held", "held"]);
      expect(c!.outputs[0]!.example).toEqual({ held: true });
      expect(c!.steps[0]!.data!.map((d) => d.after)).toEqual([
        { held: true },
        { is_reserved: true },
      ]);
      const before = analyzeSnapshot(build()).findings;
      expect(diffFindings(before, analyzeSnapshot(renamed).findings).introduced).toEqual([]);
    },
  );
});
