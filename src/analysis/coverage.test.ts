import { describe, expect, it } from "vitest";
import {
  analysisSnapshot,
  analysisStep,
  findingsOf,
  notCheckableOf,
  type SnapshotSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot } from "./engine.js";

const analyze = (spec: SnapshotSpec) => analyzeSnapshot(analysisSnapshot(spec));

describe("coverage.persona", () => {
  const run = (spec: SnapshotSpec) => findingsOf(analyze(spec), "coverage.persona");
  const personas = [{ id: "night-reader" }];

  it("reports a persona no use case names", () => {
    const [found, ...more] = run({ personas, useCases: [{ id: "borrow" }] });
    expect(more).toEqual([]);
    expect(found).toMatchObject({
      id: "coverage.persona|persona:night-reader",
      severity: "gap",
      refs: ["persona:night-reader"],
      related: [],
    });
    expect(found!.message).toContain("night-reader");
  });

  it("is only a hint for a generated persona", () => {
    const found = run({
      personas: [{ id: "night-reader", generated: true }],
      useCases: [{ id: "borrow" }],
    });
    expect(found.map((f) => f.severity)).toEqual(["hint"]);
  });

  const branch = {
    id: "late",
    title: "Late",
    when: [{ subject: "system", property: "late", value: true }],
    steps: [analysisStep("ring", { actor: "night-reader" })],
  };
  const variant = (extra: Record<string, unknown>) => ({
    variants: [{ id: "night", title: "Night", when: { time: ["night"] }, ...extra }],
  });

  it.each([
    ["the case personas", { personas: ["night-reader"] }],
    ["a main step actor", { steps: [analysisStep("ring", { actor: "night-reader" })] }],
    ["a branch step actor", { branches: [branch] }],
    ["the trigger actor", { trigger: { text: "Rings", actor: "night-reader" } }],
    ["variant personas", variant({ personas: ["night-reader"] })],
    [
      "a variant actor map",
      {
        steps: [analysisStep("ring", { actor: "clerk" })],
        ...variant({ actors: { clerk: "night-reader" } }),
      },
    ],
    [
      "a step only a variant adds",
      variant({ steps: [{ op: "append", step: analysisStep("ring", { actor: "night-reader" }) }] }),
    ],
  ])("accepts a persona named by %s", (_where, extra) => {
    expect(run({ personas, useCases: [{ id: "borrow", ...extra }] })).toEqual([]);
  });

  it("does not count membership in a constellation", () => {
    const constellations = [
      { id: "home", relationships: [{ from: "night-reader", type: "visits", to: "main-shelf" }] },
    ];
    const found = run({
      personas,
      constellations,
      useCases: [{ id: "borrow", constellations: ["home"] }],
    });
    expect(found.map((f) => f.id)).toEqual(["coverage.persona|persona:night-reader"]);
  });
});

describe("coverage.dimension (persona scope)", () => {
  const membership = (...values: string[]) => ({
    id: "membership",
    values: values.map((id) => ({ id, label: id })),
  });
  const adult = { id: "adult-ana", traits: { membership: "adult" } };
  const child = { id: "child-cem", traits: { membership: "child" } };
  const plain = { id: "plain-pat" };
  const run = (spec: SnapshotSpec) => findingsOf(analyze(spec), "coverage.dimension");
  const row = (value: string, severity: string, related: string[]) => ({
    id: `coverage.dimension|dimension:membership/${value}`,
    severity,
    refs: [`dimension:membership/${value}`],
    related,
  });
  const shape = (spec: SnapshotSpec) =>
    run(spec).map(({ id, severity, refs, related }) => ({ id, severity, refs, related }));

  it("reports a value the pool carries and no use case reaches as a gap", () => {
    const spec = {
      dimensions: [membership("child", "adult")],
      personas: [adult, child],
      useCases: [{ id: "borrow", personas: ["adult-ana"] }],
    };
    expect(shape(spec)).toEqual([row("child", "gap", ["persona:child-cem"])]);
    expect(run(spec)[0]!.message).toContain("child");
    expect(run(spec)[0]!.message).toContain("membership");
  });

  it("covers a value through any use case", () => {
    const useCases = [
      { id: "borrow", personas: ["adult-ana"] },
      { id: "read", personas: ["child-cem"] },
    ];
    expect(
      run({ dimensions: [membership("child", "adult")], personas: [adult, child], useCases }),
    ).toEqual([]);
  });

  it("covers a value through a variant's when", () => {
    const useCases = [
      {
        id: "borrow",
        personas: ["adult-ana"],
        variants: [{ id: "kid", title: "Kid", when: { membership: ["child"] } }],
      },
    ];
    expect(
      run({ dimensions: [membership("child", "adult")], personas: [adult, child], useCases }),
    ).toEqual([]);
  });

  it("reports a hint when only participants without the trait reach a value", () => {
    const spec = {
      dimensions: [membership("child", "adult")],
      personas: [adult, child, plain],
      useCases: [{ id: "borrow", personas: ["plain-pat"] }],
    };
    expect(shape(spec)).toEqual([
      row("adult", "hint", ["persona:adult-ana"]),
      row("child", "hint", ["persona:child-cem"]),
    ]);
  });

  it("takes the first matching row: covered without the trait beats nobody carrying it", () => {
    const spec = {
      dimensions: [membership("senior")],
      personas: [plain],
      useCases: [{ id: "borrow", personas: ["plain-pat"] }],
    };
    expect(shape(spec)).toEqual([row("senior", "hint", [])]);
    expect(run(spec)[0]!.message).toContain("without that trait");
  });

  it("covers a value through the personas of a variant", () => {
    const variants = [
      { id: "kid", title: "Kid", when: { age: ["young"] }, personas: ["child-cem"] },
    ];
    const useCases = [{ id: "borrow", personas: ["adult-ana"], variants }];
    expect(
      run({ dimensions: [membership("child", "adult")], personas: [adult, child], useCases }),
    ).toEqual([]);
  });

  it("covers a value reached only through the actors map of a variant", () => {
    const variants = [
      { id: "kid", title: "Kid", when: { age: ["young"] }, actors: { "adult-ana": "child-cem" } },
    ];
    const steps = [analysisStep("ring", { actor: "adult-ana" })];
    const useCases = [{ id: "borrow", personas: ["adult-ana"], steps, variants }];
    expect(
      run({ dimensions: [membership("child", "adult")], personas: [adult, child], useCases }),
    ).toEqual([]);
  });

  it("does not count a persona that is only a step actor", () => {
    const steps = [analysisStep("ring", { actor: "child-cem" })];
    const spec = {
      dimensions: [membership("child", "adult")],
      personas: [adult, child],
      useCases: [{ id: "borrow", personas: ["adult-ana"], steps }],
    };
    expect(shape(spec)).toEqual([row("child", "gap", ["persona:child-cem"])]);
  });

  it("reports a hint when no pool entry carries a value", () => {
    const spec = {
      dimensions: [membership("adult", "senior")],
      personas: [adult],
      useCases: [{ id: "borrow", personas: ["adult-ana"] }],
    };
    expect(shape(spec)).toEqual([row("senior", "hint", [])]);
    expect(run(spec)[0]!.message).toContain("senior");
  });

  it("is not checkable when no use case names a persona", () => {
    const result = analyze({
      dimensions: [membership("child", "adult")],
      personas: [adult, child],
      useCases: [{ id: "borrow" }],
    });
    expect(findingsOf(result, "coverage.dimension")).toEqual([]);
    expect(notCheckableOf(result, "coverage.dimension")).toEqual([
      {
        check: "coverage.dimension",
        ref: "dimension:membership",
        data_needed: "personas on use cases",
      },
    ]);
  });
});

describe("coverage.dimension (constellation scope)", () => {
  const size = {
    id: "branch-size",
    scope: "constellations",
    values: [
      { id: "small", label: "Small" },
      { id: "large", label: "Large" },
    ],
  };
  const small = { id: "small-branch", traits: { "branch-size": "small" } };
  const large = { id: "large-branch", traits: { "branch-size": "large" } };
  const run = (spec: SnapshotSpec) =>
    analyze({ dimensions: [size], constellations: [small, large], ...spec });

  it("consults the constellations of the cases and never their personas", () => {
    const result = run({
      personas: [{ id: "clerk", traits: { "branch-size": "large" } }, { id: "plain-pat" }],
      useCases: [
        { id: "borrow", personas: ["clerk", "plain-pat"], constellations: ["small-branch"] },
      ],
    });
    expect(findingsOf(result, "coverage.dimension")).toMatchObject([
      {
        id: "coverage.dimension|dimension:branch-size/large",
        severity: "gap",
        refs: ["dimension:branch-size/large"],
        related: ["constellation:large-branch"],
      },
    ]);
  });

  it("covers values through constellation traits alone", () => {
    const result = run({
      useCases: [{ id: "borrow", constellations: ["small-branch", "large-branch"] }],
    });
    expect(findingsOf(result, "coverage.dimension")).toEqual([]);
    expect(notCheckableOf(result, "coverage.dimension")).toEqual([]);
  });

  it("reports a hint when only a constellation without the trait reaches a value", () => {
    const result = run({
      constellations: [small, large, { id: "any-branch" }],
      useCases: [{ id: "borrow", constellations: ["any-branch"] }],
    });
    expect(findingsOf(result, "coverage.dimension").map((f) => [f.refs[0], f.severity])).toEqual([
      ["dimension:branch-size/large", "hint"],
      ["dimension:branch-size/small", "hint"],
    ]);
  });

  it("reports a hint when no constellation carries a value, whatever personas carry", () => {
    const result = run({
      constellations: [small],
      personas: [{ id: "clerk", traits: { "branch-size": "large" } }],
      useCases: [{ id: "borrow", personas: ["clerk"], constellations: ["small-branch"] }],
    });
    expect(findingsOf(result, "coverage.dimension")).toMatchObject([
      { refs: ["dimension:branch-size/large"], severity: "hint", related: [] },
    ]);
  });

  it("is not checkable when no use case names a constellation, even with personas", () => {
    const result = run({
      personas: [{ id: "clerk" }],
      useCases: [{ id: "borrow", personas: ["clerk"] }],
    });
    expect(findingsOf(result, "coverage.dimension")).toEqual([]);
    expect(notCheckableOf(result, "coverage.dimension")).toEqual([
      {
        check: "coverage.dimension",
        ref: "dimension:branch-size",
        data_needed: "constellations on use cases",
      },
    ]);
  });
});
