import { stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Finding, Metrics, Skipped } from "../analysis/index.js";
import { TOOLS } from "./registry.js";
import {
  analysisStep,
  findingsOf,
  numberedIds,
  setupProject,
  writeAnalysisPlan,
  writeInvalidCases,
  type ProjectFixture,
} from "./test-fixtures.js";
import type { Warning } from "./types.js";
import { setUseCases } from "./usecases.js";

type Page = {
  total: number;
  findings: (Finding & { related_count?: number })[];
  next_cursor?: string;
  counts?: Record<string, number>;
  skipped?: Skipped[];
  not_checkable?: { check: string; data_needed: string; refs: string[]; count: number }[];
  not_checkable_count?: number;
  metrics?: Metrics;
  warnings?: Warning[];
};

const PERSONA = "coverage.persona";
const CREATED = "lifecycle.data_object.never_created";
const READ = "lifecycle.data_object.never_read";
const STATE = "state.producer";
const loan = `${CREATED}|data_object:loan`;
const note = `${READ}|data_object:note`;
const personaId = (id: string) => `${PERSONA}|persona:${id}`;
const skippedAll = ["plan", "screens", "flows", "journeys"].map((level) => ({
  level,
  reason: "no_use_cases",
}));

describe("analyze input schema", () => {
  const shape = () => {
    const tool = TOOLS.find((entry) => entry.name === "analyze");
    expect(tool, "analyze must be registered").toBeDefined();
    return z.object(tool!.inputShape);
  };

  it.each([
    { mode: "findings", limit: 0 },
    { limit: -1 },
    { limit: 1.5 },
    { limit: 101 },
    { limit: "25" },
    { cursor: 0 },
    { mode: "summary" },
    { scope: ["use_case:borrow"] },
    { checks: "coverage" },
    { checks: [1] },
    { include: ["counts"] },
    { proposal: [] },
    { rename: { ref: "screen:catalog" } },
    { rename: { to: "books" } },
  ])("rejects %j", (input) => {
    expect(shape().safeParse(input).success).toBe(false);
  });

  it.each([
    {},
    {
      mode: "findings",
      scope: "persona:reader",
      checks: ["coverage"],
      include: ["metrics"],
      limit: 1,
      cursor: "0",
    },
    { mode: "context", scope: "screen:catalog" },
    { mode: "impact", proposal: { personas: [{ id: "reader", name: "Reader" }] } },
    { mode: "impact", rename: { ref: "screen:catalog", to: "books" } },
    {
      mode: "validation_plan",
      scope: "use_case:borrow#child/branch:late",
      limit: 100,
      cursor: "30",
    },
  ])("advertises %j", (input) => {
    expect(shape().parse(input)).toEqual(input);
  });
});

describe("analyze", () => {
  let fx: ProjectFixture;
  beforeEach(async () => {
    fx = await setupProject();
  });
  afterEach(() => fx.cleanup());

  async function run(input: Record<string, unknown> = {}): Promise<Page> {
    const { analyze } = await import("./analyze.js");
    return (await analyze(fx.store, input)) as Page;
  }

  describe("input validation", () => {
    const scope = "use_case:borrow";
    const proposal = { personas: [{ id: "guest", name: "Guest" }] };
    const rename = { ref: "data_object:shelf", to: "bookcase" };
    const fields = {
      scope,
      proposal,
      rename,
      checks: ["coverage"],
      include: ["metrics"],
      limit: 1,
      cursor: "0",
    };
    const modes = [
      { mode: "findings", valid: {}, forbidden: ["proposal", "rename"] },
      {
        mode: "context",
        valid: { scope },
        forbidden: ["checks", "include", "proposal", "rename", "cursor", "limit"],
      },
      {
        mode: "impact",
        valid: { proposal },
        forbidden: ["scope", "checks", "include", "cursor", "limit"],
      },
      {
        mode: "validation_plan",
        valid: { scope },
        forbidden: ["checks", "include", "proposal", "rename"],
      },
    ] as const;

    for (const { mode, valid, forbidden } of modes) {
      it.each([...forbidden])(`rejects %s in ${mode} mode`, async (field) => {
        await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow" }] });
        const call = run({ mode, ...valid, [field]: fields[field] });
        await expect(call).rejects.toMatchObject({
          code: "validation_failed",
          message: expect.stringContaining(field),
        });
        await expect(call).rejects.toThrow(mode);
      });
    }

    it("names an unknown check prefix even alongside a valid one", async () => {
      const prefix = "lifecycle.data";
      await expect(run({ checks: ["coverage", prefix] })).rejects.toMatchObject({
        code: "validation_failed",
        message: expect.stringContaining(prefix),
      });
    });

    // C16.10: remove each row when its mode ships.
    it.each([
      { mode: "context", scope },
      { mode: "impact", proposal },
      { mode: "validation_plan", scope },
    ])("reports that $mode is not available yet", async (input) => {
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow" }] });
      await expect(run(input)).rejects.toMatchObject({
        code: "validation_failed",
        message: `mode "${input.mode}" is not available yet`,
      });
    });

    it.each([
      "use_case:borrow",
      "screen:catalog",
      "persona:reader",
      "data_object:loan",
      "stage:join",
      "journey:reader",
    ])("names unknown scope %s", async (scope) => {
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "renew" }] });
      await expect(run({ scope })).rejects.toMatchObject({
        code: "not_found",
        message: expect.stringContaining(scope),
      });
    });

    it.each([
      ["findings", "entity:main-shelf"],
      ["findings", "dimension:membership/child"],
      ["findings", "state:system.online"],
      ["findings", "constellation:branch"],
      ["context", "persona:reader"],
      ["validation_plan", "screen:catalog"],
    ])("rejects the wrong ref kind for %s (%s)", async (mode, scope) => {
      await expect(run({ mode, scope })).rejects.toMatchObject({ code: "validation_failed" });
    });

    it.each(["context", "validation_plan"])("requires scope for %s", async (mode) => {
      await expect(run({ mode })).rejects.toMatchObject({ code: "validation_failed" });
    });

    it.each([{}, { proposal, rename }])("requires exactly one impact input (%j)", async (input) => {
      await expect(run({ mode: "impact", ...input })).rejects.toMatchObject({
        code: "validation_failed",
      });
    });

    it.each(["", "-1", "1.5", "2books", " 3", "+5"])("rejects cursor %j", async (cursor) => {
      await expect(run({ cursor })).rejects.toMatchObject({ code: "validation_failed" });
    });
  });

  it("defaults to findings and leaves a project without usecases/ untouched", async () => {
    const page = await run();
    expect(page).toMatchObject({
      total: 0,
      findings: [],
      counts: {},
      skipped: skippedAll,
      not_checkable: [],
    });
    expect(page).not.toHaveProperty("metrics");
    expect(page).not.toHaveProperty("next_cursor");
    await expect(stat(join(fx.dir, "usecases"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("skips all levels and still warns about invalid cases when none can be read", async () => {
    await fx.store.writeScreen("catalog", '<main id="root"></main>');
    await writeAnalysisPlan(fx.store, { personas: [{ id: "reader" }] });
    await writeInvalidCases(fx.dir, ["borrow"]);
    const page = await run();
    expect(page).toMatchObject({ total: 0, findings: [], not_checkable: [], skipped: skippedAll });
    expect(page.warnings).toMatchObject([{ kind: "invalid_file" }]);
    expect(JSON.stringify(page.warnings)).toContain("borrow.json");
    expect(page).not.toHaveProperty("warning_count");
  });

  it("still reports findings and warns about unreadable tokens.json", async () => {
    await writeAnalysisPlan(fx.store, {
      useCases: [{ id: "browse", reads: ["copy", "copies"] }],
    });
    await writeFile(join(fx.dir, "design-system/tokens.json"), "{");
    const page = await run({ checks: ["vocabulary"] });
    expect(page.warnings).toMatchObject([{ kind: "invalid_file" }]);
    expect(JSON.stringify(page.warnings)).toContain("tokens.json");
    expect(page.findings).toMatchObject([
      {
        id: "vocabulary.near_duplicate|data_object:copies|data_object:copy",
        check: "vocabulary.near_duplicate",
        severity: "hint",
        refs: ["data_object:copies", "data_object:copy"],
        related: [],
      },
    ]);
    for (const id of ["copies", "copy"]) expect(page.findings[0]!.message).toContain(id);
  });

  it.each(["unreadable", "missing"])(
    "keeps the never_read gap with %s tokens.json and warns only for an unreadable file",
    async (state) => {
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow", creates: ["note"] }] });
      const before = await run();
      expect(before.findings).toMatchObject([
        {
          id: note,
          check: READ,
          severity: "gap",
          refs: ["data_object:note"],
          related: ["use_case:borrow"],
          message: expect.stringContaining("note"),
        },
      ]);

      const path = join(fx.dir, "design-system/tokens.json");
      if (state === "missing") await unlink(path);
      else await writeFile(path, "{");
      const page = await run();
      if (state === "missing") {
        expect(page.warnings ?? []).toEqual([]);
      } else {
        expect(page.warnings).toMatchObject([{ kind: "invalid_file" }]);
        expect(JSON.stringify(page.warnings)).toContain("tokens.json");
      }
      expect(page.findings).toEqual(before.findings);
      expect(page.not_checkable).toEqual([]);
    },
  );

  async function lending() {
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "guest" }, { id: "assistant", generated: true }],
      useCases: [
        { id: "borrow", reads: ["loan"], creates: ["note"] },
        { id: "renew", reads: ["loan"] },
      ],
    });
  }

  const lifecycleCounts = { [CREATED]: 1, [READ]: 1 };
  it.each([
    { checks: ["lifecycle"], ids: [loan, note], counts: lifecycleCounts },
    { checks: ["lifecycle.data_object"], ids: [loan, note], counts: lifecycleCounts },
    { checks: [CREATED], ids: [loan], counts: { [CREATED]: 1 } },
    {
      checks: [PERSONA, READ],
      ids: [personaId("guest"), note, personaId("assistant")],
      counts: { [PERSONA]: 2, [READ]: 1 },
    },
  ])(
    "matches whole check prefixes in engine order for $checks",
    async ({ checks, ids, counts }) => {
      await lending();
      const page = await run({ checks });
      expect(page.findings.map((f) => f.id)).toEqual(ids);
      expect(page.total).toBe(ids.length);
      expect(page.counts).toEqual(counts);
    },
  );

  it.each([
    { scope: "persona:guest", ids: [personaId("guest")] },
    { scope: "data_object:note", ids: [note] },
    { scope: "use_case:renew", ids: [loan] },
    { scope: "use_case:borrow", ids: [loan, note] },
  ])("selects only findings owned through refs or related by $scope", async ({ scope, ids }) => {
    await lending();
    const page = await run({ scope, checks: [PERSONA, CREATED, READ] });
    expect(page.findings.map((f) => f.id)).toEqual(ids);
    expect(page.total).toBe(ids.length);
    for (const finding of page.findings) expect(finding).not.toHaveProperty("related_count");
  });

  it("matches the full related list before cutting it to five", async () => {
    const cases = numberedIds("renew", 6);
    await writeAnalysisPlan(fx.store, { useCases: cases.map((id) => ({ id, reads: ["loan"] })) });
    const page = await run({ scope: "use_case:renew-005", checks: [CREATED] });
    expect(page.findings).toMatchObject([
      {
        check: CREATED,
        id: loan,
        severity: "gap",
        refs: ["data_object:loan"],
        related: cases.slice(0, 5).map((id) => `use_case:${id}`),
        related_count: 6,
      },
    ]);
    expect(page.findings[0]!.message).toContain("loan");
  });

  it("reports a missing node on the first read after set_use_cases maps the step", async () => {
    await fx.store.writeScreen("catalog", '<main id="root"></main>');
    await fx.store.writeScreen("catalog-empty", '<main id="empty"></main>');
    await fx.store.writeScreenMeta("catalog-empty", {
      notes: "",
      tags: [],
      variant_of: "catalog",
      variant_kind: "state",
    });
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow" }] });
    await run();
    const steps = [analysisStep("select", { target: { screen: "catalog", node: "missing" } })];
    await setUseCases(fx.store, { use_cases: [{ id: "borrow", steps }] });
    const checks = ["mapping.missing_screen"];
    const page = await run({ scope: "use_case:borrow", checks });
    expect(page.total).toBe(1);
    const found = findingsOf(page, "mapping.missing_screen");
    expect(found).toMatchObject([
      {
        id: "mapping.missing_screen|use_case:borrow/select|catalog.missing",
        severity: "inconsistency",
        refs: ["use_case:borrow/select", "catalog.missing"],
        related: [],
      },
    ]);
    for (const id of ["borrow", "select", "catalog.missing"])
      expect(found[0]!.message).toContain(id);
    const family = await run({ scope: "screen:catalog-empty", checks });
    expect(family.findings).toEqual(found);
  });

  it("returns a dead end in the scope of a case that leads to it, under the same id (C26)", async () => {
    await fx.store.writeScreen("catalog", '<button id="open">Open</button>');
    await fx.store.writeScreenMeta("catalog", { notes: "", tags: [], flow_role: "start" });
    await fx.store.writeScreen("detail", '<main id="root"></main>');
    await fx.store.writeFlows([{ from: "catalog.open", event: "tap", to: "detail" }]);
    const steps = [analysisStep("read", { target: { screen: "detail" } })];
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow", steps }] });
    const page = await run({ scope: "use_case:borrow", checks: ["flow.dead_end"] });
    expect(page.total).toBe(1);
    expect(page.findings).toMatchObject([
      {
        id: "flow.dead_end|screen:detail",
        refs: ["screen:detail"],
        related: ["use_case:borrow/read"],
      },
    ]);
  });

  describe("broken plan files (C29)", () => {
    async function library(): Promise<void> {
      await fx.store.writeScreen("catalog", '<button id="open">Open</button>');
      await fx.store.writeScreenMeta("catalog", { notes: "", tags: [], flow_role: "start" });
      await fx.store.writeScreen("detail", '<main id="root"></main>');
      await fx.store.writeFlows([{ from: "catalog.open", event: "tap", to: "detail" }]);
      const on = (id: string, screen: string) => analysisStep(id, { target: { screen } });
      await writeAnalysisPlan(fx.store, {
        personas: [{ id: "guest" }],
        useCases: [
          {
            id: "browse",
            reads: ["copy", "copies"],
            steps: [on("look", "catalog"), on("read", "detail")],
          },
        ],
      });
    }
    const warningFor = (target: string) => [{ kind: "invalid_file", target }];

    it("keeps answering when flows.json has conflict markers, and names it", async () => {
      await library();
      const before = await run({ limit: 100 });
      await writeFile(join(fx.dir, "flows.json"), "<<<<<<< HEAD\n[]\n=======\n[]\n>>>>>>> other\n");
      const page = await run({ limit: 100 });
      expect(page.warnings).toMatchObject(warningFor("flows.json"));
      expect(page.warnings).toHaveLength(1);
      expect(page.skipped!.map(({ level }) => level)).not.toContain("flows");
      expect(page.findings.filter(({ check }) => check.startsWith("flow."))).toEqual([]);
      for (const check of [
        "flow.missing_edge",
        "flow.unreachable",
        "flow.dead_end",
        "coverage.persona",
      ]) {
        expect(page.not_checkable, check).toContainEqual(
          expect.objectContaining({ check, data_needed: "readable files: flows.json" }),
        );
      }
      const vocabulary = (p: Page) =>
        p.findings.filter(({ check }) => check === "vocabulary.near_duplicate");
      expect(vocabulary(page)).toHaveLength(1);
      expect(vocabulary(page)).toEqual(vocabulary(before));
    });

    it("reports no dead end for a terminal screen whose sidecar is broken", async () => {
      await library();
      await fx.store.writeScreenMeta("detail", { notes: "", tags: [], flow_role: "terminal" });
      expect((await run({ checks: ["flow.dead_end"] })).findings).toEqual([]);
      await writeFile(join(fx.dir, "screens/detail.meta.json"), "{");
      const page = await run({ checks: ["flow.dead_end"] });
      expect(page.findings).toEqual([]);
      expect(page.warnings).toMatchObject(warningFor("screens/detail.meta.json"));
    });

    it("reports no unused screen for a variant whose sidecar is broken", async () => {
      await library();
      await fx.store.writeScreen("catalog-empty", '<main id="empty"></main>');
      await fx.store.writeScreenMeta("catalog-empty", {
        notes: "",
        tags: [],
        variant_of: "catalog",
        variant_kind: "state",
      });
      expect((await run({ checks: ["screen.unused"] })).findings).toEqual([]);
      await writeFile(join(fx.dir, "screens/catalog-empty.meta.json"), "{");
      const page = await run({ checks: ["screen.unused"] });
      expect(page.findings).toEqual([]);
      expect(page.warnings).toMatchObject(warningFor("screens/catalog-empty.meta.json"));
    });

    it("checks no flow at all while a sidecar is broken, and reports no missing edge (C34)", async () => {
      await library();
      await fx.store.writeScreen("catalog-empty", '<main id="empty"></main>');
      await fx.store.writeScreenMeta("catalog-empty", {
        notes: "",
        tags: [],
        variant_of: "catalog",
        variant_kind: "state",
      });
      const steps = [
        analysisStep("look", { target: { screen: "catalog-empty" } }),
        analysisStep("read", { target: { screen: "detail" } }),
      ];
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "browse", steps }] });
      // The state variant uses the edge of its main screen.
      expect((await run({ checks: ["flow.missing_edge"] })).findings).toEqual([]);
      await writeFile(join(fx.dir, "screens/catalog-empty.meta.json"), "<<<<<<< HEAD\n{}\n");
      const page = await run({ limit: 100 });
      expect(page.findings.filter(({ check }) => check.startsWith("flow."))).toEqual([]);
      for (const check of ["flow.missing_edge", "flow.unreachable", "flow.dead_end"]) {
        expect(page.not_checkable, check).toContainEqual(
          expect.objectContaining({
            check,
            data_needed: "readable files: screens/catalog-empty.meta.json",
          }),
        );
      }
      expect(page.warnings).toMatchObject(warningFor("screens/catalog-empty.meta.json"));
    });

    it("treats a missing sidecar as a screen without metadata, without a warning", async () => {
      await library();
      const page = await run({ checks: ["flow.dead_end"] });
      expect(page.findings.map(({ refs }) => refs)).toEqual([["screen:detail"]]);
      expect(page.warnings ?? []).toEqual([]);
    });
  });

  it("treats checks: [] as no filter (C29.4)", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "guest" }],
      useCases: [{ id: "borrow", creates: ["note"] }],
    });
    const all = await run();
    expect(all.total).toBeGreaterThan(1);
    expect(await run({ checks: [] })).toEqual(all);
  });

  it("pages a stable severity and id order with numeric offsets and first-page counts", async () => {
    const readers = numberedIds("reader", 26);
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "guest", generated: true }, ...readers.map((id) => ({ id })).reverse()],
      useCases: [{ id: "borrow", creates: ["note"] }],
    });
    const input = { checks: [PERSONA, READ], include: ["metrics"] };
    const first = await run(input);
    expect(first).toMatchObject({
      total: 28,
      next_cursor: "25",
      counts: { [PERSONA]: 27, [READ]: 1 },
      skipped: [
        { level: "screens", reason: "no_screens" },
        { level: "flows", reason: "no_screens" },
        { level: "journeys", reason: "no_journeys" },
      ],
    });
    expect(first.findings).toHaveLength(25);
    expect(first.metrics?.use_cases).toMatchObject([
      { id: "borrow", basis: "proxy", user_steps: 0 },
    ]);
    expect(await run({ mode: "findings", ...input })).toEqual(first);
    const last = await run({ ...input, cursor: first.next_cursor });
    expect(last.total).toBe(28);
    expect([...first.findings, ...last.findings].map((f) => f.id)).toEqual([
      ...readers.map(personaId),
      note,
      personaId("guest"),
    ]);
    for (const key of [
      "next_cursor",
      "counts",
      "not_checkable",
      "skipped",
      "metrics",
      "warnings",
    ]) {
      expect(last).not.toHaveProperty(key);
    }
  });

  it("honours the maximum limit and a smaller follow-up page", async () => {
    const ids = numberedIds("reader", 102);
    await writeAnalysisPlan(fx.store, {
      personas: ids.map((id) => ({ id })),
      useCases: [{ id: "borrow" }],
    });
    const first = await run({ checks: [PERSONA], limit: 100 });
    expect(first.findings.map((f) => f.id)).toEqual(ids.slice(0, 100).map(personaId));
    expect(first.next_cursor).toBe("100");
    const next = await run({ checks: [PERSONA], cursor: first.next_cursor, limit: 1 });
    expect(next.findings.map((f) => f.id)).toEqual([personaId("reader-100")]);
    expect(next.next_cursor).toBe("101");
  });

  const borrowStep = "use_case:borrow/save-loan";
  const renewStep = "use_case:renew/extend-loan";
  it.each([
    { input: { scope: "use_case:borrow" }, refs: [borrowStep] },
    { input: { checks: [CREATED] }, refs: [borrowStep, renewStep] },
    { input: { scope: "use_case:renew", checks: [CREATED] }, refs: [renewStep] },
  ])("filters not_checkable before grouping for $input", async ({ input, refs }) => {
    await writeAnalysisPlan(fx.store, {
      useCases: [
        {
          id: "borrow",
          reads: ["loan"],
          steps: [analysisStep("save-loan")],
          state: [{ subject: "system", property: "online", value: true }],
        },
        {
          id: "renew",
          reads: ["loan"],
          creates: ["note"],
          steps: [analysisStep("extend-loan"), analysisStep("save-note")],
        },
      ],
    });
    const page = await run(input);
    expect(page.not_checkable).toEqual([
      { check: CREATED, data_needed: 'data (before/after) for "loan"', refs, count: refs.length },
    ]);
  });

  it("keeps project entries in not_checkable even outside the requested scope and checks", async () => {
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow" }] });
    await writeInvalidCases(fx.dir, ["renew"]);
    const page = await run({ scope: "use_case:borrow", checks: [STATE] });
    expect(page.not_checkable).toContainEqual({
      check: PERSONA,
      data_needed: "readable files: usecases/cases/renew.json",
      refs: ["project"],
      count: 1,
    });
  });

  it("groups by check and data needed, sorts by frequency then check and text, and caps groups and refs", async () => {
    const readers = numberedIds("reader", 10);
    const flags = numberedIds("flag", 6);
    await writeAnalysisPlan(fx.store, {
      personas: readers.map((id) => ({ id })),
      useCases: [
        {
          id: "borrow",
          reads: ["loan"],
          steps: [analysisStep("save-loan")],
          state: [
            ...readers.map((subject) => ({ subject, property: "ready", value: true })),
            ...flags.map((property) => ({ subject: "system", property, value: true })),
          ],
        },
      ],
    });
    const page = await run({ checks: [STATE, CREATED] });
    expect(page.not_checkable_count).toBe(12);
    expect(page.not_checkable).toMatchObject([
      {
        check: STATE,
        data_needed: 'an entity with "object" for "system"',
        count: 6,
        refs: flags.slice(0, 5).map((flag) => `state:system.${flag}`),
      },
      {
        check: CREATED,
        data_needed: 'data (before/after) for "loan"',
        count: 1,
        refs: ["use_case:borrow/save-loan"],
      },
      ...readers.slice(0, 8).map((id) => ({
        check: STATE,
        data_needed: `an entity with "object" for "${id}"`,
        count: 1,
        refs: [`state:${id}.ready`],
      })),
    ]);
  });

  it("keeps all refs in a small group and omits the unneeded group count", async () => {
    await writeAnalysisPlan(fx.store, {
      useCases: [{ id: "borrow", state: [{ subject: "system", property: "online", value: true }] }],
    });
    const page = await run({ checks: [STATE] });
    expect(page.not_checkable).toEqual([
      {
        check: STATE,
        data_needed: 'an entity with "object" for "system"',
        refs: ["state:system.online"],
        count: 1,
      },
    ]);
    expect(page).not.toHaveProperty("not_checkable_count");
  });

  it("caps invalid_file warnings at ten and omits warnings and group summaries on later pages", async () => {
    await writeAnalysisPlan(fx.store, {
      useCases: [{ id: "borrow", reads: ["loan", "loans", "copy", "copies"] }],
    });
    await writeInvalidCases(fx.dir, numberedIds("broken", 12));
    const first = await run({ limit: 1 });
    expect(first.warnings).toHaveLength(10);
    expect(first.warnings?.every((w) => w.kind === "invalid_file")).toBe(true);
    expect(first).toHaveProperty("warning_count", 12);
    expect(first.not_checkable).toContainEqual(
      expect.objectContaining({
        check: PERSONA,
        count: 1,
        refs: ["project"],
        data_needed:
          "readable files: usecases/cases/broken-000.json, usecases/cases/broken-001.json, usecases/cases/broken-002.json",
      }),
    );
    expect(first.next_cursor).toBe("1");
    const next = await run({ cursor: first.next_cursor, limit: 1 });
    for (const key of ["warnings", "warning_count", "not_checkable", "not_checkable_count"]) {
      expect(next).not.toHaveProperty(key);
    }
  });

  it("includes metrics on request, ranking and capping cases, families and their case lists", async () => {
    const cases = numberedIds("browse", 22);
    const screens = numberedIds("shelf", 21);
    for (const screen of screens) await fx.store.writeScreen(screen, '<main id="root"></main>');
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: cases.map((id, i) => ({
        id,
        steps: [
          analysisStep("open", {
            actor: "reader",
            target: { screen: i < 4 ? "shelf-020" : "shelf-000" },
          }),
          ...(i === 21 ? [analysisStep("choose", { actor: "reader" })] : []),
        ],
      })),
    });
    expect(await run()).not.toHaveProperty("metrics");
    const { metrics } = await run({ include: ["metrics"] });
    expect(metrics).toMatchObject({ use_case_count: 22, family_count: 21, journeys: [] });
    expect(metrics?.use_cases.map((c) => c.id)).toEqual(["browse-021", ...cases.slice(0, 19)]);
    expect(metrics?.families.map((f) => f.screen)).toEqual([
      "shelf-000",
      "shelf-020",
      ...screens.slice(1, 19),
    ]);
    expect(metrics?.families[0]).toMatchObject({
      use_case_count: 18,
      use_cases: cases.slice(4, 7),
    });
    expect(metrics?.families[1]).toMatchObject({ use_case_count: 4, use_cases: cases.slice(0, 3) });
    expect(metrics?.families[2]).not.toHaveProperty("use_case_count");
  });
});
