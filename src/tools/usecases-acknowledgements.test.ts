import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import * as engine from "../analysis/engine.js";
import {
  ACKNOWLEDGEMENT_REASON_MAX,
  STALE_ACKNOWLEDGEMENTS_LIMIT,
  type Finding,
} from "../analysis/index.js";
import { acknowledgementSchema, type Acknowledgement } from "../usecases/journey-schema.js";
import { findTool } from "./registry.js";
import {
  analysisCase,
  analysisStep,
  numberedIds,
  setupProject,
  staleAcknowledgementPlans,
  writeAnalysisPlan,
  writeStaleAcknowledgementPlan,
  type ProjectFixture,
} from "./test-fixtures.js";
import type { ToolHandlerContext } from "./types.js";
import { setUseCases, type SetUseCasesInput } from "./usecases.js";

const path = "usecases/acknowledgements.json";
const reader = { id: "coverage.persona|persona:reader", reason: "Reads the printed catalogue" };
const host = { id: "coverage.persona|persona:host", reason: "Hosts the circle in person" };
const client = { source: "agent", clientName: "Library planner" } as const;
const unknownFinding = expect.objectContaining({ kind: "unknown_finding" });

type Page = {
  findings: (Finding & { acknowledged?: Omit<Acknowledgement, "id"> })[];
  stale_acknowledgements?: string[];
  next_cursor?: string;
};

describe("finding acknowledgements", () => {
  let fx: ProjectFixture;
  const file = () => join(fx.dir, path);
  type Write = SetUseCasesInput & { acknowledgements: Record<string, unknown>[] };
  const write = (acknowledgements: Write["acknowledgements"], ctx?: ToolHandlerContext) => {
    const input: Write = { acknowledgements };
    return setUseCases(fx.store, input, ctx);
  };

  // A valid edit alongside the bad entry rules out an empty-call error and must not survive.
  async function expectRejected(entry: Record<string, unknown>, messagePart?: string | RegExp) {
    const input: Write = {
      use_cases: [{ id: "browse", title: "Browse the catalogue" }],
      acknowledgements: [host, entry],
    };
    const call = setUseCases(fx.store, input, client);
    await expect(call).rejects.toMatchObject({ code: "validation_failed" });
    if (messagePart) await expect(call).rejects.toThrow(messagePart);
    expect((await fx.store.readUseCase("browse")).title).toBe("browse");
    await expect(readFile(file())).rejects.toMatchObject({ code: "ENOENT" });
  }
  async function stored() {
    const doc = JSON.parse(await readFile(file(), "utf8")) as {
      acknowledgements: Acknowledgement[];
    };
    return doc.acknowledgements;
  }
  async function run(input: Record<string, unknown> = {}): Promise<Page> {
    const { analyze } = await import("./analyze.js");
    return (await analyze(fx.store, input)) as Page;
  }

  beforeEach(async () => {
    fx = await setupProject();
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }, { id: "host" }],
      useCases: [{ id: "browse" }],
    });
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it("advertises only the two required replacement fields and leaves validation to the handler", () => {
    const schema = z.object(findTool("set_use_cases")!.inputShape);
    const json = z.toJSONSchema(schema, { io: "input", target: "draft-7" });
    const list = json.properties?.acknowledgements;
    expect(list).toMatchObject({
      type: "array",
      items: {
        description: "id: the finding id; replaces the entry",
        required: expect.arrayContaining(["id", "reason"]),
        properties: { id: { type: "string" }, reason: { type: "string", maxLength: 500 } },
      },
    });
    const { items } = list as { items: { properties: object } };
    expect(Object.keys(items.properties).sort()).toEqual(["id", "reason"]);
    const input = { acknowledgements: [{ id: reader.id, by: "reader" }] };
    expect(schema.parse(input)).toEqual(input);
  });

  it("stores sorted two-space JSON with a final newline and attributes the call to the MCP client", async () => {
    const result = await write([reader, host], client);
    expect(result.warnings).not.toContainEqual(unknownFinding);
    const text = await readFile(file(), "utf8");
    const doc = JSON.parse(text) as { acknowledgements: Acknowledgement[] };
    expect(doc).toEqual({
      acknowledgements: [host, reader].map((entry) => ({
        ...entry,
        by: client.clientName,
        at: expect.any(String),
      })),
    });
    for (const entry of doc.acknowledgements) acknowledgementSchema.parse(entry);
    expect(text).toBe(`${JSON.stringify(doc, null, 2)}\n`);
  });

  it("replaces the reason and attribution while keeping other ids intact", async () => {
    vi.setSystemTime(new Date("2026-01-01T10:00:00Z"));
    await write([reader, host], client);
    const [originalHost] = await stored();
    vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
    const replacement = { id: reader.id, reason: "Receives a reading list by post" };
    const commit = vi.spyOn(fx.store, "commitPaths");
    await write([replacement], { source: "human" });
    const entries = await stored();
    expect(entries).toEqual([
      originalHost,
      { ...replacement, by: "human", at: expect.any(String) },
    ]);
    expect(Date.parse(entries[1]!.at)).toBe(Date.now());
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith(expect.any(String), [path]);
  });

  it("requires a fresh reason even for an existing id", async () => {
    await write([reader]);
    const before = await stored();
    await expect(write([{ id: reader.id }])).rejects.toMatchObject({ code: "validation_failed" });
    expect(await stored()).toEqual(before);
  });

  it.each(["", " \t\n "])(
    "identifies a blank reason %j by list index and finding id",
    async (reason) => {
      await expectRejected({ ...reader, reason }, `acknowledgements[1] (${reader.id}).reason`);
    },
  );

  it("accepts 500 characters and uses agent without a client name", async () => {
    const reason = "a".repeat(ACKNOWLEDGEMENT_REASON_MAX);
    await write([{ ...reader, reason }]);
    expect(await stored()).toMatchObject([{ id: reader.id, reason, by: "agent" }]);
  });

  it("refuses a reason over 500 characters", async () => {
    const reason = "a".repeat(ACKNOWLEDGEMENT_REASON_MAX + 1);
    await expectRejected({ ...reader, reason });
  });

  it.each([
    ["by", "human"],
    ["at", "2026-01-01T12:00:00Z"],
  ])("rejects a caller-supplied %s", async (key, value) => {
    await expectRejected({ ...reader, [key]: value }, new RegExp(`\\b${key}\\b`));
  });

  describe("acknowledgement-only writes (C31)", () => {
    const guest = { id: "coverage.persona|persona:guest", reason: "Visits with a member" };
    const books = {
      id: "mapping.missing_screen|use_case:browse/open|catalog.books",
      reason: "The book list is already present",
    };
    const reserve = {
      id: "mapping.missing_screen|use_case:browse/select|catalog.reserve",
      reason: "Reservations are handled at the desk",
    };

    beforeEach(async () => {
      await fx.store.writeScreen("catalog", '<main id="books"></main>');
      await fx.store.writeUseCase(
        analysisCase({
          id: "browse",
          steps: [
            analysisStep("open", { target: { screen: "catalog", node: "books" } }),
            analysisStep("select", { target: { screen: "catalog", node: "reserve" } }),
          ],
        }),
      );
    });

    it.each(["available", "throwing"])(
      "stores unchecked ids on a cold cache without reading screens or running the %s engine",
      async (state) => {
        const reads = vi.spyOn(fx.store, "readScreen");
        const runs = vi.spyOn(engine, "analyzeSnapshot");
        if (state === "throwing") {
          runs.mockImplementation(() => {
            throw new Error("Analysis unavailable");
          });
        }
        const result = await write([guest, books]);
        expect(await stored()).toMatchObject([guest, books]);
        expect(result).not.toHaveProperty("findings");
        expect.soft(result.warnings).not.toContainEqual(unknownFinding);
        expect
          .soft(result.warnings)
          .not.toContainEqual(expect.objectContaining({ kind: "analysis_failed" }));
        expect.soft(reads).toHaveBeenCalledTimes(0);
        expect.soft(runs).toHaveBeenCalledTimes(0);

        runs.mockRestore();
        expect((await run()).stale_acknowledgements).toEqual([guest.id, books.id]);
      },
    );

    it.each([
      { check: "coverage.persona", known: reader, unknown: guest },
      { check: "mapping.missing_screen", known: reserve, unknown: books },
    ])(
      "warns only for an unknown $check id in the complete current result and still stores it",
      async ({ known, unknown }) => {
        await run();
        const runs = vi.spyOn(engine, "analyzeSnapshot");
        expect((await write([known])).warnings).toEqual([]);
        expect((await write([unknown])).warnings).toContainEqual(unknownFinding);
        expect(runs).toHaveBeenCalledTimes(0);
        expect(await stored()).toContainEqual(expect.objectContaining(unknown));
      },
    );

    it.each(["plan", "screen"])("ignores the cached result after a %s change", async (change) => {
      await run();
      if (change === "plan") {
        const browse = await fx.store.readUseCase("browse");
        await fx.store.writeUseCase({ ...browse, title: "Browse the catalogue" });
      } else {
        await fx.store.writeScreen("catalog", '<main id="books">Reading list</main>');
      }
      const runs = vi.spyOn(engine, "analyzeSnapshot");
      const reads = vi.spyOn(fx.store, "readScreen");
      const result = await write([guest]);
      expect.soft(result.warnings).not.toContainEqual(unknownFinding);
      expect.soft(reads).toHaveBeenCalledTimes(0);
      expect(runs).toHaveBeenCalledTimes(0);
    });

    it("leaves an incomplete result for analyze to check and report stale ids", async () => {
      await setUseCases(fx.store, { personas: [{ id: "librarian", name: "Librarian" }] });
      const runs = vi.spyOn(engine, "analyzeSnapshot");
      const reads = vi.spyOn(fx.store, "readScreen");
      const result = await write([books, reserve]);
      expect.soft(result.warnings).not.toContainEqual(unknownFinding);
      expect.soft(reads).toHaveBeenCalledTimes(0);
      expect.soft(runs).toHaveBeenCalledTimes(0);
      expect((await run()).stale_acknowledgements).toEqual([books.id]);
    });
  });

  it("reads a missing file like an empty one", async () => {
    const missing = await run();
    expect(missing).toMatchObject({ total: 2, acknowledged_count: 0, stale_acknowledgements: [] });
    expect(missing.findings.map((f) => f.id)).toEqual([host.id, reader.id]);
    await writeFile(file(), JSON.stringify({ acknowledgements: [] }));
    expect(await run()).toEqual(missing);
  });

  it("skips unreadable JSON on read and refuses to overwrite it", async () => {
    const broken = "{ not JSON";
    await writeFile(file(), broken);
    const page = await run();
    expect(page).toMatchObject({
      acknowledged_count: 0,
      warnings: expect.arrayContaining([expect.objectContaining({ kind: "invalid_file" })]),
    });
    expect(page.findings.map((f) => f.id)).toEqual([host.id, reader.id]);
    await expect(write([reader])).rejects.toMatchObject({
      code: "invalid_state",
      message: expect.stringContaining(path),
    });
    expect(await readFile(file(), "utf8")).toBe(broken);
  });

  it("hides accepted findings by default and includes the stored attribution on request", async () => {
    await run();
    await write([reader], client);
    const page = await run();
    expect(page).toMatchObject({
      total: 1,
      counts: { "coverage.persona": 1 },
      findings: [{ id: host.id }],
      acknowledged_count: 1,
      stale_acknowledgements: [],
    });
    const all = await run({ include: ["acknowledged"] });
    expect(all).toMatchObject({ counts: { "coverage.persona": 1 }, acknowledged_count: 1 });
    expect(all.findings.map((f) => f.id)).toEqual([host.id, reader.id]);
    expect(all.findings[0]).not.toHaveProperty("acknowledged");
    expect(all.findings[1]).toEqual({
      id: reader.id,
      check: "coverage.persona",
      severity: "gap",
      refs: ["persona:reader"],
      related: [],
      message: expect.stringContaining("reader"),
      acknowledged: { reason: reader.reason, by: client.clientName, at: (await stored())[0]!.at },
    });
  });

  it("un-acknowledges just the named finding through delete_entity", async () => {
    await write([reader, host]);
    expect((await run()).findings).toEqual([]);
    const tool = findTool("delete_entity")!;
    const input = z.object(tool.inputShape).parse({ kind: "acknowledgement", name: reader.id });
    await tool.handler(fx.store, input);
    expect(await stored()).toMatchObject([host]);
    expect(await run()).toMatchObject({ acknowledged_count: 1, findings: [{ id: reader.id }] });
  });

  it("marks a fixed finding stale until the same id occurs again", async () => {
    await write([reader]);
    await setUseCases(fx.store, { use_cases: [{ id: "browse", personas: ["reader"] }] });
    const fixed = await run();
    expect(fixed.stale_acknowledgements).toEqual([reader.id]);
    expect(fixed).not.toHaveProperty("stale_acknowledgement_count");
    await setUseCases(fx.store, { use_cases: [{ id: "browse", personas: [] }] });
    expect(await run()).toMatchObject({
      acknowledged_count: 1,
      stale_acknowledgements: [],
      findings: [{ id: host.id }],
    });
  });

  it.each(staleAcknowledgementPlans)(
    "lists ids without a check as stale with $name (C35)",
    async ({ name, skipped }) => {
      const { stale, withheld } = await writeStaleAcknowledgementPlan(fx.store, name);
      const result = await write([...stale, withheld]);
      expect(result.warnings).not.toContainEqual(unknownFinding);
      const page = await run();
      expect(page).toMatchObject({ skipped, acknowledged_count: 0 });
      if (name !== "no use cases") {
        expect(page.findings.map((finding) => finding.id)).toContain(reader.id);
      }
      expect(page.stale_acknowledgements).toEqual(stale.map(({ id }) => id));
    },
  );

  it("withholds stale ids for the entire check with missing data, but only that check", async () => {
    const loan = { id: "lifecycle.data_object.never_created|data_object:loan", reason: "Imported" };
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: [
        { id: "browse", reads: ["loan", "copy"] },
        { id: "lend", reads: ["loan", "copy"] },
      ],
    });
    await write([loan, reader]);
    await setUseCases(fx.store, {
      entities: [{ id: "first-loan", name: "First loan", object: "loan" }],
      use_cases: [{ id: "browse", personas: ["reader"], steps: [analysisStep("save-copies")] }],
    });
    const page = await run();
    expect(page).toMatchObject({
      not_checkable: expect.arrayContaining([
        {
          check: "lifecycle.data_object.never_created",
          refs: ["use_case:browse/save-copies"],
          data_needed: 'data (before/after) for "copy"',
          count: 1,
        },
      ]),
      stale_acknowledgements: [reader.id],
    });
    await setUseCases(fx.store, { use_cases: [{ id: "browse", steps: [] }] });
    expect((await run()).stale_acknowledgements?.sort()).toEqual([reader.id, loan.id]);
  });

  it("withholds stale ids for a skipped level until the check can run again", async () => {
    const screen = { id: "screen.unused|screen:catalog", reason: "For the library display" };
    await fx.store.writeScreen("catalog", '<main id="books"></main>');
    await write([screen]);
    await fx.store.deleteScreen("catalog");
    const skipped = await run();
    expect(skipped).toMatchObject({
      skipped: expect.arrayContaining([{ level: "screens", reason: "no_screens" }]),
      stale_acknowledgements: [],
    });
    await fx.store.writeScreen("shelf", '<main id="books"></main>');
    expect((await run()).stale_acknowledgements).toEqual([screen.id]);
  });

  it("caps stale ids at 20 with the full count and shows summaries only on page one", async () => {
    const ids = numberedIds("guest", STALE_ACKNOWLEDGEMENTS_LIMIT + 1).map(
      (id) => `coverage.persona|persona:${id}`,
    );
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }, { id: "host" }, { id: "librarian" }],
      useCases: [{ id: "browse" }],
    });
    await write([reader, ...ids.map((id) => ({ id, reason: "Invited by the host" }))]);
    const first = await run({ limit: 1 });
    expect(first).toHaveProperty("stale_acknowledgement_count", ids.length);
    const stale = first.stale_acknowledgements!;
    expect(new Set(stale).size).toBe(STALE_ACKNOWLEDGEMENTS_LIMIT);
    expect(stale).toHaveLength(STALE_ACKNOWLEDGEMENTS_LIMIT);
    expect(ids).toEqual(expect.arrayContaining(stale));
    expect(first.next_cursor).toBe("1");
    const next = await run({ cursor: first.next_cursor, limit: 1 });
    for (const key of [
      "acknowledged_count",
      "stale_acknowledgements",
      "stale_acknowledgement_count",
    ])
      expect(next).not.toHaveProperty(key);
  });

  it("keeps all 50 acknowledgements written concurrently through one store", async () => {
    const ids = numberedIds("reader", 50);
    await writeAnalysisPlan(fx.store, {
      personas: ids.map((id) => ({ id })),
      useCases: [{ id: "browse" }],
    });
    const entries = ids.map((id) => ({
      id: `coverage.persona|persona:${id}`,
      reason: `Reads at home (${id})`,
    }));
    const results = await Promise.allSettled(entries.map((entry) => write([entry])));
    expect(results.filter((result) => result.status === "rejected")).toEqual([]);
    expect(await stored()).toMatchObject(entries);
  });
});
