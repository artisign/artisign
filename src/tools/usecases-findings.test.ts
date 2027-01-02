import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as engine from "../analysis/engine.js";
import { loadSnapshot } from "../analysis/load.js";
import { analyzeSnapshot, TOKEN_BUDGETS, WRITE_FINDINGS_LIMIT, type Finding } from "../analysis/index.js";
import * as parser from "../model/parser.js";
import type { Acknowledgement, ValidationResult } from "../usecases/journey-schema.js";
import {
  analysisCase,
  analysisStep,
  estimateTokens,
  numberedIds,
  setupProject,
  writeAnalysisPlan,
  type ProjectFixture,
} from "./test-fixtures.js";
import { setUseCases, type SetUseCasesInput } from "./usecases.js";

type Write = SetUseCasesInput & {
  acknowledgements?: Pick<Acknowledgement, "id" | "reason">[];
  validations?: Omit<ValidationResult, "at" | "by">[];
};

const persona = (id: string) => ({ id, name: id });
const coverageId = (id: string) => `coverage.persona|persona:${id}`;
const uncovered = (id: string) => ({
  id: coverageId(id),
  check: "coverage.persona",
  severity: "gap",
  refs: [`persona:${id}`],
  message: expect.stringContaining(id),
});
const reader = persona("reader");
const accepted = { id: coverageId("reader"), reason: "Uses the printed catalogue" };
const guestId = coverageId("guest");
const booksId = "mapping.missing_screen|use_case:browse/select|catalog.books";
const browse = { id: "browse" };
const noChanges = { introduced: [], resolved: [], open: 0 };

describe("set_use_cases findings", () => {
  let fx: ProjectFixture;
  const write = (input: Write) => setUseCases(fx.store, input);
  const plan = (...ids: string[]) =>
    writeAnalysisPlan(fx.store, { personas: ids.map(persona), useCases: [browse] });

  beforeEach(async () => {
    fx = await setupProject();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it("introduces one uncovered persona without traits and counts existing gaps only in open", async () => {
    await plan("host");
    const result = await write({ personas: [reader] });
    expect(result.findings).toEqual({ introduced: [uncovered("reader")], resolved: [], open: 2 });
  });

  it("resolves exactly the finding id when the persona joins a case", async () => {
    await plan("reader", "host");
    const result = await write({ use_cases: [{ ...browse, personas: ["reader"] }] });
    expect(result.findings).toEqual({ introduced: [], resolved: [coverageId("reader")], open: 1 });
  });

  it("returns empty lists and the unchanged open count after a title edit", async () => {
    await plan("reader");
    const result = await write({ use_cases: [{ ...browse, title: "Browse the catalogue" }] });
    expect(result.findings).toEqual({ ...noChanges, open: 1 });
  });

  it("has no open findings without a use case and runs checks when the first case arrives", async () => {
    await writeAnalysisPlan(fx.store, {});
    expect((await write({ personas: [reader] })).findings).toEqual(noChanges);
    const result = await write({ use_cases: [analysisCase(browse)] });
    expect(result.findings).toEqual({ introduced: [uncovered("reader")], resolved: [], open: 1 });
  });

  it("compares ids even when the severity, message and related cases change", async () => {
    const look = analysisStep("look", { data: [{ object: "loan" }] });
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow", steps: [look] }] });
    const result = await write({ use_cases: [analysisCase({ id: "renew", reads: ["loan"] })] });
    expect(result.findings).toEqual({ ...noChanges, open: 1 });
  });

  it("sorts compact findings by severity before id and omits not_checkable entries", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [persona("host")],
      entities: [{ id: "hall" }],
      useCases: [{ ...browse, personas: ["host"] }],
    });
    const result = await write({
      dimensions: [{ id: "age", name: "Age", values: [{ id: "child", label: "Child" }] }],
      personas: [reader],
      use_cases: [
        { ...browse, personas: ["host"], state: [{ subject: "hall", property: "online", value: true }] },
      ],
    });
    // The hint's id sorts before the gap's, so severity has to decide the order.
    expect(result.findings).toEqual({
      introduced: [
        uncovered("reader"),
        {
          id: "coverage.dimension|dimension:age/child",
          check: "coverage.dimension",
          severity: "hint",
          refs: ["dimension:age/child"],
          message: expect.stringContaining("child"),
        },
      ],
      resolved: [],
      open: 2,
    });
  });

  it("keeps on_journey but omits related when a case on the journey introduces a finding", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [reader],
      useCases: [{ ...browse, personas: ["reader"] }],
      dataObjects: [{ id: "note", name: "Note" }],
    });
    const result = await write({
      stages: [{ id: "choose", title: "Choose a book", use_case: "browse" }],
      journeys: [
        { id: "reader", visits: [{ id: "open", stage: "choose", start: "self", end: true }] },
      ],
      use_cases: [analysisCase({ ...browse, personas: ["reader"], creates: ["note"] })],
    });
    expect(result.findings).toEqual({
      introduced: [
        {
          id: "lifecycle.data_object.never_read|data_object:note",
          check: "lifecycle.data_object.never_read",
          severity: "hint",
          refs: ["data_object:note"],
          on_journey: true,
          message: expect.stringContaining("note"),
        },
      ],
      resolved: [],
      open: 1,
    });
  });

  it.each([
    [WRITE_FINDINGS_LIMIT, WRITE_FINDINGS_LIMIT],
    [WRITE_FINDINGS_LIMIT + 3, WRITE_FINDINGS_LIMIT],
    [WRITE_FINDINGS_LIMIT, WRITE_FINDINGS_LIMIT + 2],
    [WRITE_FINDINGS_LIMIT + 3, WRITE_FINDINGS_LIMIT + 2],
  ])(
    "caps and counts %i introduced and %i resolved findings independently",
    async (introducedCount, resolvedCount) => {
      const covered = numberedIds("host", resolvedCount);
      const added = numberedIds("reader", introducedCount);
      await plan(...covered);
      const result = await write({
        personas: added.map(persona).reverse(),
        use_cases: [{ ...browse, personas: covered }],
      });
      expect(result.findings).toEqual({
        introduced: added.slice(0, WRITE_FINDINGS_LIMIT).map(uncovered),
        resolved: expect.any(Array),
        open: introducedCount,
        ...(introducedCount > WRITE_FINDINGS_LIMIT ? { introduced_count: introducedCount } : {}),
        ...(resolvedCount > WRITE_FINDINGS_LIMIT ? { resolved_count: resolvedCount } : {}),
      });
      const { resolved } = result.findings as { resolved: string[] };
      expect(resolved).toHaveLength(WRITE_FINDINGS_LIMIT);
      expect(new Set(resolved).size).toBe(WRITE_FINDINGS_LIMIT);
      expect(covered.map(coverageId)).toEqual(expect.arrayContaining(resolved));
      expect(estimateTokens(result.findings)).toBeLessThanOrEqual(TOKEN_BUDGETS.writeFindings);
    },
  );

  it("excludes a previously acknowledged id when the finding returns", async () => {
    await plan("reader");
    await write({ acknowledgements: [accepted] });
    await write({ use_cases: [{ ...browse, personas: ["reader"] }] });
    const result = await write({ use_cases: [{ ...browse, personas: [] }] });
    expect(result.findings).toEqual(noChanges);
  });

  it("uses the acknowledgements in the same call and still reports other new findings", async () => {
    await plan();
    const result = await write({
      personas: [reader, persona("host")],
      acknowledgements: [accepted],
    });
    expect(result.warnings).not.toContainEqual(
      expect.objectContaining({ kind: "unknown_finding" }),
    );
    expect(result.findings).toEqual({ introduced: [uncovered("host")], resolved: [], open: 1 });
  });

  it.each([
    { check: "plan", ids: [guestId], warnings: [{ kind: "unknown_finding" }] },
    { check: "node", ids: [booksId], warnings: [] },
    { check: "node and plan", ids: [booksId, guestId], warnings: [{ kind: "unknown_finding" }] },
  ])(
    "keeps findings without parsing screens for $check acknowledgements (C31)",
    async ({ ids, warnings }) => {
      await fx.store.writeScreen("catalog", '<main id="books"></main>');
      const select = analysisStep("select", { target: { screen: "catalog", node: "books" } });
      await writeAnalysisPlan(fx.store, { useCases: [{ ...browse, steps: [select] }] });
      const parses = vi.spyOn(parser, "parseScreen");
      const result = await write({
        personas: [reader],
        acknowledgements: ids.map((id) => ({
          id,
          reason: "The circle uses the printed catalogue",
        })),
      });
      expect(result.findings).toEqual({ introduced: [uncovered("reader")], resolved: [], open: 1 });
      expect.soft(result.warnings).toMatchObject(warnings);
      expect.soft(parses).not.toHaveBeenCalled();

      const { analyze } = await import("./analyze.js");
      expect((await analyze(fx.store, {})).stale_acknowledgements).toEqual([...ids].sort());
    },
  );

  it("omits the findings key for a write containing only acknowledgements", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [reader],
      useCases: [{ ...browse, steps: [analysisStep("select")] }],
    });
    expect(await write({ acknowledgements: [accepted] })).not.toHaveProperty("findings");
  });

  it("returns no findings and writes nothing when validation fails", async () => {
    await plan();
    const call = write({ personas: [reader], use_cases: [{ ...browse, title: 7 }] });
    await expect(call).rejects.toMatchObject({ code: "validation_failed" });
    await expect(call).rejects.not.toHaveProperty("findings");
    expect((await fx.store.readPersonaPool()).personas).toEqual([]);
  });

  it.each([
    { kind: "validations", acknowledgements: [] },
    { kind: "validations and acknowledgements", acknowledgements: [accepted] },
  ])("omits the findings key for a write with $kind and no change to the plan", async ({ acknowledgements }) => {
    await writeAnalysisPlan(fx.store, {
      personas: [reader],
      useCases: [{ ...browse, steps: [analysisStep("select")] }],
    });
    const validations = [{ id: "use_case:browse/select", result: "pass" as const, spec: "0123456789ab" }];
    expect(await write({ validations, ...(acknowledgements.length ? { acknowledgements } : {}) })).not.toHaveProperty("findings");
  });

  it("starts no analysis for validations alone, and one once a case is written too (C27.1)", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [reader],
      useCases: [{ ...browse, steps: [analysisStep("select")] }],
    });
    const validations = [
      { id: "use_case:browse/select", result: "pass" as const, spec: "0123456789ab" },
    ];
    const analysis = vi.spyOn(engine, "analyzeSnapshot");

    expect(await write({ validations })).not.toHaveProperty("findings");
    expect(analysis).not.toHaveBeenCalled();

    const result = await write({
      validations,
      use_cases: [analysisCase({ id: "renew" })],
    });
    expect(result).toHaveProperty("findings");
    expect(analysis).toHaveBeenCalled();
  });

  it("persists the write and warns without findings if the engine throws", async () => {
    await plan();
    vi.spyOn(engine, "analyzeSnapshot").mockImplementation(() => {
      throw new Error("Analysis unavailable");
    });
    const result = await write({ personas: [reader] });
    expect(result.warnings).toContainEqual(expect.objectContaining({ kind: "analysis_failed" }));
    expect(result).not.toHaveProperty("findings");
    expect((await fx.store.readPersonaPool()).personas).toMatchObject([reader]);
  });

  it("leaves journey.off_journey.screen out of introduced, resolved and open, not the use case (C38.2)", async () => {
    await fx.store.writeScreen("desk", '<main id="root"></main>');
    await writeAnalysisPlan(fx.store, {
      personas: [reader],
      useCases: [{ ...browse, personas: ["reader"] }],
    });
    await write({
      stages: [{ id: "choose", title: "Choose a book", use_case: "browse" }],
      journeys: [{ id: "reader", visits: [{ id: "open", stage: "choose", start: "self", end: true }] }],
    });
    const show = { ...analysisStep("show", { actor: "reader" }), target: { screen: "desk" } };
    const edit = analysisCase({ id: "edit", personas: ["reader"], steps: [show] });
    const offScreen = "journey.off_journey.screen|screen:desk";
    const offCase = "journey.off_journey.use_case|use_case:edit";

    const added = (await write({ use_cases: [edit] })).findings as {
      introduced: Finding[];
      open: number;
    };
    const ids = added.introduced.map((f) => f.id);
    expect(ids).toContain(offCase);
    expect(ids).not.toContain(offScreen);
    const all = analyzeSnapshot(await loadSnapshot(fx.store)).findings.map((f) => f.id);
    expect(all).toContain(offScreen);
    expect(added.open).toBe(all.length - 1);

    const acknowledged = await write({ acknowledgements: [{ id: offScreen, reason: "Staff only" }] });
    expect(acknowledged.warnings ?? []).not.toContainEqual(
      expect.objectContaining({ kind: "unknown_finding" }),
    );

    const removed = (await write({ use_cases: [{ ...edit, cross_cutting: true }] })).findings as {
      resolved: string[];
    };
    expect(removed.resolved).toContain(offCase);
    expect(removed.resolved).not.toContain(offScreen);
  });

  it("leaves mapping.missing_screen out of introduced, resolved and open (C3)", async () => {
    await fx.store.writeScreen("catalog", '<main id="books"></main>');
    const open = analysisStep("open", { target: { screen: "catalog" } });
    const missing = analysisStep("select", { target: { screen: "detail" } });
    await writeAnalysisPlan(fx.store, {
      personas: [reader],
      useCases: [{ ...browse, steps: [open] }],
    });
    const added = await write({ use_cases: [{ ...browse, steps: [open, missing] }] });
    expect(added.warnings).toContainEqual(expect.objectContaining({ kind: "mapping_stale" }));
    expect(added.findings).toEqual({ ...noChanges, open: 1 });
    const fixed = await write({ use_cases: [{ ...browse, steps: [open] }] });
    expect(fixed.findings).toEqual({ ...noChanges, open: 1 });
  });

  it("reports a newly mapped missing node on the very next analyze call (C4)", async () => {
    await fx.store.writeScreen("catalog", '<main id="books"></main>');
    await plan();
    const { analyze } = await import("./analyze.js");
    await analyze(fx.store, {});
    const steps = [analysisStep("select", { target: { screen: "catalog", node: "missing" } })];
    const result = await write({ use_cases: [{ ...browse, steps }] });
    expect(result.warnings).toContainEqual(expect.objectContaining({ kind: "mapping_stale" }));
    expect(result.findings).toEqual({ ...noChanges, resolved: ["screen.unused|screen:catalog"] });
    const page = (await analyze(fx.store, {})) as { findings: Finding[] };
    expect(page.findings).toMatchObject([
      {
        id: "mapping.missing_screen|use_case:browse/select|catalog.missing",
        check: "mapping.missing_screen",
        severity: "inconsistency",
        refs: ["use_case:browse/select", "catalog.missing"],
        related: [],
      },
    ]);
    for (const id of ["browse", "select", "catalog.missing"])
      expect(page.findings[0]!.message).toContain(id);
  });

  it("attributes each concurrent change only to its own call", async () => {
    await plan();
    const ids = ["reader", "host"];
    const results = await Promise.all(ids.map((id) => write({ personas: [persona(id)] })));
    const counts = results.map(({ findings }, i) => {
      expect(findings).toEqual({
        introduced: [uncovered(ids[i]!)],
        resolved: [],
        open: expect.any(Number),
      });
      return (findings as { open: number }).open;
    });
    expect(counts.sort()).toEqual([1, 2]);
  });

  it("reuses the previous result for each warm write over 1,000 cases without reloading the plan or parsing screens", async () => {
    await fx.store.writeScreen("catalog", '<main id="books"></main>');
    await writeAnalysisPlan(fx.store, {
      useCases: numberedIds("browse", 1_000).map((id) => ({
        id,
        steps: [analysisStep("select", { target: { screen: "catalog", node: "books" } })],
      })),
    });
    const { analyze } = await import("./analyze.js");
    await analyze(fx.store, {});
    const runs = vi.spyOn(engine, "analyzeSnapshot");
    const reads = vi.spyOn(fx.store, "readUseCases");
    const parses = vi.spyOn(parser, "parseScreen");
    for (const [index, id] of ["reader", "host"].entries()) {
      const result = await write({ personas: [persona(id)] });
      expect(result.findings).toEqual({
        introduced: [uncovered(id)],
        resolved: [],
        open: index + 1,
      });
      expect(runs).toHaveBeenCalledTimes(index + 1);
    }
    expect(reads).not.toHaveBeenCalled();
    expect(parses).not.toHaveBeenCalled();
  });
});
