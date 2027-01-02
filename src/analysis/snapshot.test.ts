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
    const snapshot = analysisSnapshot({ useCases: [{ id: "a", reads: ["loan"] }] });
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
