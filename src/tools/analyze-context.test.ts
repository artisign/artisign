import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TOKEN_BUDGETS, type Finding } from "../analysis/index.js";
import {
  analysisStep,
  estimateTokens,
  numberedIds,
  setupProject,
  writeAnalysisPlan,
  writeInvalidCases,
  type ProjectFixture,
} from "./test-fixtures.js";

type CaseContext = {
  use_case: { id: string };
  related: {
    shares_screens: { id: string; screens: string[] }[];
    shares_objects: { id: string; objects: string[] }[];
    upstream: { id: string; provides: string[] }[];
    downstream: { id: string; uses: string[] }[];
  };
  screens: { screen: string; nodes: string[]; use_cases: string[] }[];
  data_objects: {
    id: string;
    create: string[];
    read: string[];
    update: string[];
    delete: string[];
    unknown: string[];
  }[];
  findings: Finding[];
};

type ScreenContext = {
  screen: { name: string; family: string };
  use_cases: { id: string; steps: unknown[] }[];
  flows: Record<"in" | "out", { screen: string; triggers: string[] }[]>;
  variants: { screen: string; use_cases: { id: string }[] }[];
  missing_edges: { from: string; to: string; use_cases: string[] }[];
  findings: Finding[];
};

// ADR-019 C13 applies to the complete list, before any containing list is cut.
function checkCap<T extends object>(
  parent: T,
  key: keyof T & string,
  countKey: string,
  total: number,
  cap: number,
) {
  expect(parent[key], key).toHaveLength(Math.min(total, cap));
  if (total > cap) expect(parent).toHaveProperty(countKey, total);
  else expect(parent).not.toHaveProperty(countKey);
}

describe("analyze in context mode", () => {
  let fx: ProjectFixture;
  beforeEach(async () => {
    fx = await setupProject();
  });
  afterEach(() => fx.cleanup());

  async function run(input: Record<string, unknown> = {}) {
    const { analyze } = await import("./analyze.js");
    return analyze(fx.store, { mode: "context", ...input });
  }

  const forCase = (id: string): Promise<CaseContext> =>
    run({ scope: `use_case:${id}` }) as Promise<CaseContext>;
  const forScreen = (name: string): Promise<ScreenContext> =>
    run({ scope: `screen:${name}` }) as Promise<ScreenContext>;

  it("requires a scope", async () => {
    await expect(run()).rejects.toMatchObject({ code: "validation_failed" });
  });

  it.each(["use_case:borrow", "screen:catalog"])("names the unknown scope %s", async (scope) => {
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "return" }] });
    await fx.store.writeScreen("desk", '<main id="root"></main>');
    await expect(run({ scope })).rejects.toMatchObject({
      code: "not_found",
      message: expect.stringContaining(scope),
    });
  });

  it.each(["persona:reader", "data_object:loan", "stage:join", "journey:reader"])(
    "rejects the scope kind of %s",
    async (scope) => {
      await expect(run({ scope })).rejects.toMatchObject({ code: "validation_failed" });
    },
  );

  it.each([
    ["checks", ["lifecycle"]],
    ["include", ["acknowledged"]],
    ["include", ["metrics"]],
    ["proposal", { personas: [{ id: "reader", name: "Reader" }] }],
    ["rename", { ref: "data_object:loan", to: "rental" }],
    ["limit", 1],
    ["cursor", "0"],
  ] as const)("refuses %s (%j) and names the mode", async (key, value) => {
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow", creates: ["loan"] }] });
    const call = run({ scope: "use_case:borrow", [key]: value });
    await expect(call).rejects.toMatchObject({
      code: "validation_failed",
      message: expect.stringContaining(key),
    });
    await expect(call).rejects.toThrow("context");
  });

  describe.each(["use_case:browse", "screen:catalog"])("warnings for %s (C36.1)", (scope) => {
    beforeEach(async () => {
      await fx.store.writeScreen("catalog", '<main id="books"></main>');
      await writeAnalysisPlan(fx.store, {
        useCases: [
          { id: "browse", steps: [analysisStep("open", { target: { screen: "catalog" } })] },
        ],
      });
    });

    it("omits both warning keys when all files are readable", async () => {
      const page = await run({ scope });
      expect(page).not.toHaveProperty("warnings");
      expect(page).not.toHaveProperty("warning_count");
    });

    const attribution = { by: "human", at: "2027-01-01T00:00:00Z" };
    const partlyInvalid = JSON.stringify({
      acknowledgements: [
        { id: "coverage.persona|persona:guest", reason: "Visitors welcome", ...attribution },
        { id: "screen.unused|screen:desk", reason: " ", ...attribution },
      ],
    });
    it.each([
      ["unreadable", "flows.json", "{"],
      ["unreadable", "usecases/cases/return.json", "{"],
      ["unreadable", "usecases/acknowledgements.json", "{"],
      ["partly invalid", "usecases/acknowledgements.json", partlyInvalid],
      ["unreadable", "design-system/tokens.json", "{"],
    ] as const)("matches the findings warning for %s %s", async (_issue, file, contents) => {
      await writeFile(join(fx.dir, file), contents);
      const page = await run({ scope });
      const { warnings } = await run({ mode: "findings" });
      expect(warnings).toMatchObject([
        { kind: "invalid_file", target: expect.any(String), message: expect.any(String) },
      ]);
      expect(page.warnings).toEqual(warnings);
      expect(page).not.toHaveProperty("warning_count");
    });

    it.each([10, 11])("shares the findings cap across %i broken files", async (count) => {
      await writeInvalidCases(fx.dir, numberedIds("return", count - 1));
      await writeFile(join(fx.dir, "usecases/acknowledgements.json"), "{");
      const page = await run({ scope });
      const { warnings } = await run({ mode: "findings" });
      checkCap(page, "warnings", "warning_count", count, 10);
      expect(page.warnings).toEqual(warnings);
    });
  });

  it("returns only open findings and omits the count when exactly five remain", async () => {
    const objects = numberedIds("note", 6);
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow", creates: objects }] });
    const ids = objects.map((id) => `lifecycle.data_object.never_read|data_object:${id}`);
    const first = await forCase("borrow");
    checkCap(first, "findings", "finding_count", 6, 5);
    expect(first.findings.map((f) => f.id)).toEqual(ids.slice(0, 5));

    const acknowledgements = [
      { id: ids[0], reason: "Exported on paper", by: "human", at: "2027-01-01T00:00:00Z" },
    ];
    await writeFile(
      join(fx.dir, "usecases", "acknowledgements.json"),
      JSON.stringify({ acknowledgements }, null, 2) + "\n",
    );
    const open = await forCase("borrow");
    expect(open.findings.map((f) => f.id)).toEqual(ids.slice(1));
    expect(open).not.toHaveProperty("finding_count");
  });

  it("matches the scope against all related refs before shortening a finding", async () => {
    const cases = numberedIds("renew", 6);
    await writeAnalysisPlan(fx.store, {
      useCases: cases.map((id) => ({ id, reads: ["loan"] })),
    });
    const page = await forCase("renew-005");
    expect(page.findings).toMatchObject([
      {
        id: "lifecycle.data_object.never_created|data_object:loan",
        check: "lifecycle.data_object.never_created",
        severity: "gap",
        refs: ["data_object:loan"],
        related_count: 6,
        message: 'data object "loan" is read by 6 use case(s) but never created',
      },
    ]);
    // C44.1: two in context, not the five of the findings mode.
    expect(page.findings[0]!.related).toEqual(cases.slice(0, 2).map((id) => `use_case:${id}`));
  });

  it("omits counts throughout both responses when no list is cut", async () => {
    await fx.store.writeScreen("catalog", '<main id="books"></main>');
    await fx.store.writeScreen("empty", '<main id="retry"></main>');
    await fx.store.writeScreenMeta("empty", {
      notes: "",
      tags: [],
      variant_of: "catalog",
      variant_kind: "state",
    });
    const steps = [analysisStep("browse", { target: { screen: "empty", node: "retry" } })];
    await writeAnalysisPlan(fx.store, {
      useCases: [
        { id: "borrow", steps },
        { id: "return", steps },
      ],
    });
    const byCase = await forCase("borrow");
    const byScreen = await forScreen("catalog");
    expect(byCase.related.shares_screens).toHaveLength(1);
    expect(byScreen.variants).toHaveLength(1);
    for (const page of [byCase, byScreen]) {
      expect(JSON.stringify(page)).not.toContain('_count":');
    }
  });

  it.each([5, 6])("caps all four related lists and their overlaps for %i neighbours", async (n) => {
    const screens = numberedIds("room", n + 5);
    const nodes = numberedIds("pick", 4);
    const html = nodes.map((node) => `<button id="${node}">Pick</button>`).join("");
    for (const screen of screens)
      await fx.store.writeScreen(screen, `<main id="root">${html}</main>`);
    const steps = screens.flatMap((screen) =>
      nodes.map((node) => analysisStep(`${screen}-${node}`, { target: { screen, node } })),
    );
    const objects = (prefix: string, count: number) =>
      numberedIds(prefix, count).map((object) => ({ object, example: { title: "Poetry" } }));
    const inputs = objects("book", 5);
    const outputs = objects("loan", n);
    const peers = numberedIds("return", n);
    await writeAnalysisPlan(fx.store, {
      useCases: [
        { id: "borrow", inputs, outputs, steps },
        ...peers.map((id) => ({ id, inputs: outputs, outputs: inputs, steps })),
      ],
    });

    const page = await forCase("borrow");
    expect(page.use_case.id).toBe("borrow");
    const { related } = page;
    for (const [key, count] of [
      ["shares_screens", "shares_screen_count"],
      ["shares_objects", "shares_object_count"],
      ["upstream", "upstream_count"],
      ["downstream", "downstream_count"],
    ] as const) {
      checkCap(related, key, count, n, 5);
      expect(related[key].map((row) => row.id)).toEqual(peers.slice(0, 5));
    }
    for (const row of related.shares_screens)
      checkCap(row, "screens", "screen_count", screens.length, 2);
    for (const row of related.shares_objects)
      checkCap(row, "objects", "object_count", inputs.length + outputs.length, 2);
    for (const row of related.upstream)
      checkCap(row, "provides", "provide_count", inputs.length, 2);
    for (const row of related.downstream) checkCap(row, "uses", "use_count", outputs.length, 2);
    checkCap(page, "screens", "screen_count", screens.length, 10);
    checkCap(page, "data_objects", "data_object_count", inputs.length + outputs.length, 5);
    for (const screen of page.screens) {
      checkCap(screen, "nodes", "node_count", nodes.length, 2);
      checkCap(screen, "use_cases", "use_case_count", peers.length, 2);
      expect(screen.use_cases).not.toContain("borrow");
    }
  });

  it.each([2, 3])("counts each lifecycle list independently with %i entries", async (n) => {
    const before = { reserved: false };
    const after = { reserved: true };
    const steps = [
      analysisStep("add", { data: [{ object: "copy", after }] }),
      analysisStep("view", { data: [{ object: "copy" }] }),
      analysisStep("mark", { data: [{ object: "copy", before, after }] }),
      analysisStep("remove", { data: [{ object: "copy", before }] }),
      analysisStep("inspect-copy"),
    ];
    await writeAnalysisPlan(fx.store, {
      useCases: numberedIds("manage", n).map((id) => ({ id, steps })),
    });
    const page = await forCase("manage-000");
    const copy = page.data_objects.find((row) => row.id === "copy")!;
    for (const key of ["create", "read", "update", "delete", "unknown"] as const) {
      checkCap(copy, key, `${key}_count`, n, 2);
    }
    expect(page).not.toHaveProperty("data_object_count");
    expect(page).not.toHaveProperty("screen_count");
  });

  it.each([5, 6])("caps cases, variants and both flow directions for %i screens", async (n) => {
    const variants = numberedIds("catalog-view", n);
    const rooms = numberedIds("room", n);
    const nodes = numberedIds("open", n - 3);
    const html = nodes.map((node) => `<button id="${node}">Open</button>`).join("");
    for (const name of ["catalog", ...variants, ...rooms]) {
      await fx.store.writeScreen(name, `<main id="root">${html}</main>`);
    }
    for (const name of variants) {
      await fx.store.writeScreenMeta(name, {
        notes: "",
        tags: [],
        variant_of: "catalog",
        variant_kind: "state",
      });
    }
    await fx.store.writeFlows(
      rooms.flatMap((room) =>
        nodes.flatMap((node) => [
          { from: `${room}.${node}`, event: "tap", to: "catalog" },
          { from: `catalog.${node}`, event: "tap", to: room },
        ]),
      ),
    );
    const steps = variants.map((screen) => analysisStep(screen, { target: { screen } }));
    await writeAnalysisPlan(fx.store, {
      useCases: numberedIds("browse", n).map((id) => ({ id, steps })),
    });

    const page = await forScreen("catalog-view-000");
    expect(page.screen.family).toBe("catalog");
    checkCap(page, "use_cases", "use_case_count", n, 5);
    checkCap(page, "variants", "variant_count", n, 5);
    for (const row of page.use_cases) checkCap(row, "steps", "step_count", n, 2);
    for (const row of page.variants) checkCap(row, "use_cases", "use_case_count", n, 2);
    for (const direction of ["in", "out"] as const) {
      checkCap(page.flows, direction, `${direction}_count`, n, 5);
      for (const row of page.flows[direction])
        checkCap(row, "triggers", "trigger_count", nodes.length, 2);
    }
    expect(page.missing_edges).toEqual([]);
    expect(page).not.toHaveProperty("missing_edge_count");
    expect(page.findings).toEqual([]);
    expect(page).not.toHaveProperty("finding_count");
  });

  it.each([5, 6])("counts %i missing pairs, their cases and scoped findings", async (n) => {
    const rooms = numberedIds("room", n);
    for (const screen of ["catalog", ...rooms])
      await fx.store.writeScreen(screen, '<main id="root"></main>');
    await fx.store.writeScreenMeta("catalog", { notes: "", tags: [], flow_role: "terminal" });
    await fx.store.writeFlows([{ from: "room-000.root", event: "tap", to: "catalog" }]);
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: rooms.flatMap((room) =>
        numberedIds(`visit-${room}`, 4).map((id) => ({
          id,
          steps: ["catalog", room].map((screen) =>
            analysisStep(screen, { actor: "reader", target: { screen } }),
          ),
        })),
      ),
    });
    const page = await forScreen("catalog");
    checkCap(page, "missing_edges", "missing_edge_count", n, 5);
    checkCap(page, "findings", "finding_count", n, 5);
    for (const pair of page.missing_edges) {
      expect(pair.from).toBe("catalog");
      expect(rooms).toContain(pair.to);
      checkCap(pair, "use_cases", "use_case_count", 4, 2);
      for (const id of pair.use_cases) expect(numberedIds(`visit-${pair.to}`, 4)).toContain(id);
    }
    expect(page.findings.map((f) => f.id)).toEqual(
      rooms.slice(0, 5).map((room) => `flow.missing_edge|screen:catalog|screen:${room}`),
    );
  });

  it.each([5, 6])("holds five data objects and five cases, here %i (C41)", async (n) => {
    await fx.store.writeScreen("catalog", '<main id="books"></main>');
    // Every case of the fixtures also reads the baseline object.
    const objects = numberedIds("note", n - 1);
    const open = analysisStep("open", { target: { screen: "catalog" } });
    await writeAnalysisPlan(fx.store, {
      useCases: numberedIds("browse", n).map((id) => ({ id, reads: objects, steps: [open] })),
    });
    checkCap(await forCase("browse-000"), "data_objects", "data_object_count", n, 5);
    checkCap(await forScreen("catalog"), "use_cases", "use_case_count", n, 5);
  });

  it.each([2, 3])("names two related refs of a finding with %i (C44.1)", async (n) => {
    const cases = numberedIds("renew", n);
    await writeAnalysisPlan(fx.store, { useCases: cases.map((id) => ({ id, reads: ["loan"] })) });
    const [finding] = (await forCase("renew-000")).findings;
    checkCap(finding as Finding & { related_count?: number }, "related", "related_count", n, 2);
  });

  /** Every list of both contexts runs into its cap, and every id has 20 to 30 characters. */
  async function writeDescriptiveProject() {
    const catalog = "library-catalog-screen";
    const views = numberedIds("catalog-shelf-view-state", 12);
    const rooms = numberedIds("reading-room-booking-page", 12);
    const desks = numberedIds("returns-desk-overview", 6);
    const nodes = numberedIds("reserve-book-copy-button", 4);
    const objects = numberedIds("lending-agreement-record", 8);
    const html = nodes.map((node) => `<button id="${node}">Pick</button>`).join("");
    for (const name of [catalog, ...views, ...rooms, ...desks]) {
      await fx.store.writeScreen(name, `<main id="root">${html}</main>`);
    }
    for (const name of views) {
      const meta = { notes: "", tags: [], variant_of: catalog, variant_kind: "state" as const };
      await fx.store.writeScreenMeta(name, meta);
    }
    await fx.store.writeFlows(
      rooms.flatMap((room) =>
        nodes.flatMap((node) => [
          { from: `${room}.${node}`, event: "tap", to: catalog },
          { from: `${catalog}.${node}`, event: "tap", to: room },
        ]),
      ),
    );

    const value = { returned: false };
    const changes = [
      {},
      { after: value },
      { before: value, after: { returned: true } },
      { before: value },
    ];
    const targets = desks.flatMap((desk, i) => [views[i]!, desk]);
    const steps = targets.map((screen, i) => {
      const change = changes[i];
      // Four steps carry the data, eight name an object without saying what they do with it.
      const id = change ? `handle-lending-records-${i}` : `inspect-${objects[i - changes.length]!}`;
      return analysisStep(id, {
        actor: "library-member",
        target: { screen, node: nodes[0]! },
        ...(change ? { data: objects.map((object) => ({ object, ...change })) } : {}),
      });
    });
    const examples = (list: string[]) => list.map((object) => ({ object, example: value }));
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "library-member" }],
      useCases: numberedIds("borrow-from-the-shelf", 1_000).map((id) => ({
        id,
        inputs: examples(objects.slice(0, 6)),
        outputs: examples(objects.slice(2)),
        steps,
      })),
    });
    return { useCase: "borrow-from-the-shelf-000", screen: catalog };
  }

  it("fits each scope in the context budget with descriptive ids and full lists (C44.1)", async () => {
    const ids = await writeDescriptiveProject();
    const byCase = await forCase(ids.useCase);
    const byScreen = await forScreen(ids.screen);
    expect(byCase.related).toHaveProperty("shares_screen_count", 999);
    expect(byCase).toHaveProperty("data_object_count", 8);
    expect(byCase).toHaveProperty("screen_count", 12);
    expect(byScreen).toHaveProperty("use_case_count", 1_000);
    expect(byScreen).toHaveProperty("variant_count", 12);
    expect(byScreen).toHaveProperty("missing_edge_count");
    for (const page of [byCase, byScreen]) expect(page).toHaveProperty("finding_count");
    for (const page of [byCase, byScreen]) {
      expect(estimateTokens(page)).toBeLessThanOrEqual(TOKEN_BUDGETS.context);
    }
  });

  it("fits each scope in the context budget on a project with 1,000 use cases", async () => {
    const cases = numberedIds("browse", 1_000);
    const screens = numberedIds("catalog", 12);
    for (const screen of screens) await fx.store.writeScreen(screen, '<main id="books"></main>');
    const steps = screens.map((screen) =>
      analysisStep(screen, { target: { screen, node: "books" } }),
    );
    await writeAnalysisPlan(fx.store, {
      useCases: cases.map((id) => ({ id, steps, reads: ["copy"], creates: ["loan"] })),
    });
    const byCase = await forCase("browse-000");
    const byScreen = await forScreen("catalog-000");
    expect(byCase.related).toHaveProperty("shares_screen_count", 999);
    expect(byScreen).toHaveProperty("use_case_count", 1_000);
    expect(TOKEN_BUDGETS.context).toBe(2_500);
    for (const page of [byCase, byScreen]) {
      expect(estimateTokens(page)).toBeLessThanOrEqual(TOKEN_BUDGETS.context);
    }
  });
});
