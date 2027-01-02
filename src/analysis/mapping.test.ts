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
import type { ScreenInfo } from "./types.js";

const MISSING = "mapping.missing_screen";
const UNUSED = "screen.unused";

const analyze = (spec: SnapshotSpec) => analyzeSnapshot(analysisSnapshot(spec));
const at = (id: string, screen: string, node?: string) =>
  analysisStep(id, { target: { screen, ...(node ? { node } : {}) } });
const screen = (name: string, extra: Partial<ScreenInfo> = {}): ScreenInfo => ({ name, ...extra });
const variantOf = (name: string, parent: string): ScreenInfo =>
  screen(name, { variant_of: parent, variant_kind: "state" });
const kid = (steps: unknown[]) => ({
  id: "kid",
  title: "Kid",
  when: { age: ["child"] },
  steps,
});

describe(MISSING, () => {
  const screens = [screen("catalog", { nodes: new Set(["search", "card--title"]) })];
  const run = (useCases: CaseSpec[], list = screens) =>
    findingsOf(analyze({ useCases, screens: list }), MISSING);

  it("reports a step whose screen does not exist", () => {
    const found = run([{ id: "borrow", steps: [at("pay", "checkout")] }]);
    expect(found).toMatchObject([
      {
        id: `${MISSING}|use_case:borrow/pay|screen:checkout`,
        severity: "inconsistency",
        refs: ["use_case:borrow/pay", "screen:checkout"],
        related: [],
      },
    ]);
    for (const part of ["pay", "borrow", "checkout"]) expect(found[0]!.message).toContain(part);
  });

  it("reports a step whose node does not exist in the screen", () => {
    const found = run([{ id: "borrow", steps: [at("tap", "catalog", "gone")] }]);
    expect(found).toMatchObject([
      {
        id: `${MISSING}|use_case:borrow/tap|catalog.gone`,
        refs: ["use_case:borrow/tap", "catalog.gone"],
        severity: "inconsistency",
      },
    ]);
    expect(found[0]!.message).toContain("gone");
  });

  it("reports one finding when screen and node are both missing", () => {
    expect(run([{ id: "borrow", steps: [at("tap", "checkout", "pay")] }])).toHaveLength(1);
  });

  it.each([
    ["has no target", analysisStep("think")],
    ["targets an existing screen", at("open", "catalog")],
    ["targets an existing node", at("tap", "catalog", "search")],
    ["targets a node of a slot fill or instance", at("tap", "catalog", "card--title")],
  ])("is quiet when a step %s", (_what, step) => {
    expect(run([{ id: "borrow", steps: [step] }])).toEqual([]);
  });

  it("does not report a node of a screen whose node set is not loaded", () => {
    const result = analyze({
      useCases: [{ id: "borrow", steps: [at("tap", "catalog", "gone")] }],
      screens: [screen("catalog")],
    });
    expect(findingsOf(result, MISSING)).toEqual([]);
    expect(notCheckableOf(result, MISSING)).toEqual([]);
  });

  it("checks branch steps and steps a variant adds, inherited ones once under the base", () => {
    const found = run([
      {
        id: "borrow",
        steps: [at("pay", "checkout")],
        branches: [
          {
            id: "late",
            title: "Late",
            when: [{ subject: "system", property: "late", value: true }],
            steps: [at("fine", "fines")],
          },
        ],
        variants: [kid([{ op: "append", step: at("ask", "guardian") }])],
      },
    ]);
    expect(found.map((f) => f.refs[0]).sort()).toEqual([
      "use_case:borrow#kid/ask",
      "use_case:borrow/fine",
      "use_case:borrow/pay",
    ]);
  });

  it("still runs when a file is invalid", () => {
    const result = analyze({
      invalid: ["usecases/x.json"],
      useCases: [{ id: "borrow", steps: [at("pay", "checkout")] }],
      screens,
    });
    expect(findingsOf(result, MISSING)).toHaveLength(1);
  });
});

describe(UNUSED, () => {
  const run = (screens: ScreenInfo[], useCases: CaseSpec[] = [{ id: "borrow" }]) =>
    findingsOf(analyze({ screens, useCases }), UNUSED);

  it("hints at a family no use case touches, named by its root", () => {
    const found = run([variantOf("detail-empty", "detail"), screen("detail")]);
    expect(found).toMatchObject([
      {
        id: `${UNUSED}|screen:detail`,
        severity: "hint",
        refs: ["screen:detail"],
        related: ["screen:detail", "screen:detail-empty"],
        message: 'no use case touches screen "detail" or its variants',
      },
    ]);
  });

  const family = [screen("detail"), variantOf("detail-empty", "detail")];

  it.each([
    ["a main step on the root", { steps: [at("open", "detail")] }],
    ["a main step on a variant only", { steps: [at("open", "detail-empty")] }],
    [
      "a branch step",
      {
        branches: [
          {
            id: "none",
            title: "None",
            when: [{ subject: "system", property: "empty", value: true }],
            steps: [at("open", "detail-empty")],
          },
        ],
      },
    ],
    ["a variant step", { variants: [kid([{ op: "append", step: at("open", "detail") }])] }],
  ])("is quiet after %s", (_what, extra) => {
    expect(run(family, [{ id: "borrow", ...extra }])).toEqual([]);
  });

  it("follows a variant_of chain of three", () => {
    const screens = [screen("a"), variantOf("b", "a"), variantOf("c", "b")];
    expect(run(screens, [{ id: "borrow", steps: [at("open", "c")] }])).toEqual([]);
    expect(run(screens)).toMatchObject([
      { refs: ["screen:a"], related: ["screen:a", "screen:b", "screen:c"] },
    ]);
  });

  it("ends a chain at a missing parent", () => {
    const screens = [variantOf("b", "gone"), variantOf("c", "b")];
    expect(run(screens)).toMatchObject([{ refs: ["screen:b"], related: ["screen:b", "screen:c"] }]);
  });

  it("is not checkable when a file is invalid", () => {
    const result = analyze({
      invalid: ["usecases/x.json"],
      useCases: [{ id: "borrow" }],
      screens: [screen("detail")],
    });
    expect(findingsOf(result, UNUSED)).toEqual([]);
    expect(notCheckableOf(result, UNUSED)).toEqual([
      { check: UNUSED, ref: "project", data_needed: "readable files: usecases/x.json" },
    ]);
  });
});

describe("level screens", () => {
  it("is skipped without screens, without findings or not_checkable", () => {
    const result = analyze({ useCases: [{ id: "borrow", steps: [at("pay", "checkout")] }] });
    expect(result.skipped).toContainEqual({ level: "screens", reason: "no_screens" });
    expect(findingsOf(result, MISSING)).toEqual([]);
    expect(notCheckableOf(result, UNUSED)).toEqual([]);
  });

  it("runs without edges", () => {
    const result = analyze({
      useCases: [{ id: "borrow", steps: [at("pay", "checkout")] }],
      screens: [screen("detail")],
    });
    expect(findingsOf(result, MISSING)).toHaveLength(1);
    expect(findingsOf(result, UNUSED)).toHaveLength(1);
  });
});

describe("mapping.missing_screen across cases and variants", () => {
  const refs = (useCases: CaseSpec[]) =>
    findingsOf(analyze({ useCases, screens: [screen("catalog")] }), MISSING).map((f) => f.refs);

  it("reports the same missing target in two cases twice", () => {
    const steps = [at("pay", "checkout")];
    expect(
      refs([
        { id: "a", steps },
        { id: "b", steps },
      ]),
    ).toEqual([
      ["use_case:a/pay", "screen:checkout"],
      ["use_case:b/pay", "screen:checkout"],
    ]);
  });

  it("reports a step a variant points somewhere else that is also missing", () => {
    const variants = [kid([{ op: "replace", step_id: "pay", step: at("pay", "till") }])];
    expect(refs([{ id: "a", steps: [at("pay", "checkout")], variants }])).toEqual([
      ["use_case:a#kid/pay", "screen:till"],
      ["use_case:a/pay", "screen:checkout"],
    ]);
  });
});

describe("mapping.missing_screen with a node target", () => {
  it("names the screen, not the node, when the screen does not exist", () => {
    const result = analyze({
      useCases: [{ id: "a", steps: [at("tap", "checkout", "pay")] }],
      screens: [screen("catalog")],
    });
    expect(findingsOf(result, MISSING).map((f) => f.refs)).toEqual([
      ["use_case:a/tap", "screen:checkout"],
    ]);
  });
});
