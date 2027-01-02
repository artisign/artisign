import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Finding, NotCheckable, Skipped } from "../analysis/index.js";
import { startDaemon, type DaemonHandle } from "../daemon/start.js";
import {
  analysisCase,
  analysisStep,
  findingsOf,
  notCheckableOf,
  numberedIds,
  setupArtisignHome,
  setupProject,
  staleAcknowledgementPlans,
  writeAnalysisPlan,
  writeInvalidCases,
  writeStaleAcknowledgementPlan,
  type ArtisignHomeFixture,
  type ProjectFixture,
} from "../tools/test-fixtures.js";
import { FsStore } from "../store/fs-store.js";
import * as version from "../version.js";
import type { Warning } from "../tools/types.js";
import type { Acknowledgement } from "../usecases/journey-schema.js";

type Findings = {
  revision: string;
  findings: (Finding & { acknowledged?: Omit<Acknowledgement, "id"> })[];
  stale_acknowledgements: Acknowledgement[];
  not_checkable: NotCheckable[];
  skipped: Skipped[];
  warnings: Warning[];
  titles: Record<string, string>;
  groups: Record<string, string>;
  open_by_use_case: Record<string, number>;
  actors: Record<string, string[]>;
};

describe("GET /api/analysis", () => {
  let fx: ProjectFixture;
  let home: ArtisignHomeFixture;
  let daemon: DaemonHandle | undefined;

  beforeEach(async () => {
    fx = await setupProject();
    home = await setupArtisignHome();
    daemon = await startDaemon({ port: 0, projects: [fx.dir] });
  });

  afterEach(async () => {
    await daemon?.stop();
    daemon = undefined;
    await home.cleanup();
    await fx.cleanup();
  });

  const get = (query = "?part=findings", headers?: Record<string, string>) =>
    fetch(`http://127.0.0.1:${daemon!.port}/api/analysis${query}`, { headers });

  async function findings(query?: string): Promise<Findings> {
    const response = await get(query);
    expect(response.status).toBe(200);
    return (await response.json()) as Findings;
  }

  it("defaults to findings and skips all levels in an empty project", async () => {
    const body = await findings("");
    expect(body).toEqual(await findings());
    expect(body).toMatchObject({
      revision: expect.any(String),
      findings: [],
      not_checkable: [],
      warnings: [],
      skipped: ["plan", "screens", "flows", "journeys"].map((level) => ({
        level,
        reason: "no_use_cases",
      })),
    });
  });

  it("uses the requested project and the existing unknown_project error for an unopened one", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "guest" }],
      useCases: [{ id: "browse" }],
    });
    const body = await findings(`?part=findings&project=${encodeURIComponent(fx.dir)}`);
    expect(findingsOf(body, "coverage.persona").map((f) => f.id)).toEqual([
      "coverage.persona|persona:guest",
    ]);
    const response = await get(
      `?part=findings&project=${encodeURIComponent(join(fx.dir, "unopened"))}`,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "unknown_project" });
  });

  it("rejects an unknown part with a client error", async () => {
    // A missing route would also return a 4xx for every part.
    await findings();
    const response = await get("?part=unknown");
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(await response.json()).toMatchObject({
      code: expect.any(String),
      message: expect.any(String),
    });
  });

  it("includes titles and groups and counts each case's open findings through related refs", async () => {
    await writeAnalysisPlan(fx.store, {
      dimensions: [
        {
          id: "age",
          name: "Age",
          values: [
            { id: "adult", label: "Adult" },
            { id: "child", label: "Child" },
          ],
        },
      ],
      personas: [
        { id: "reader", name: "Reader", traits: { age: "adult" } },
        { id: "junior", name: "Young reader", traits: { age: "child" } },
      ],
      dataObjects: [
        { id: "loan", name: "Loan" },
        { id: "note", name: "Note" },
      ],
      useCases: [
        {
          id: "borrow",
          title: "Borrow a book",
          group: "Lending",
          personas: ["reader"],
          reads: ["loan"],
          creates: ["note"],
        },
        { id: "renew", title: "Renew a loan", reads: ["loan"] },
      ],
    });
    const body = await findings();
    expect(body.titles).toMatchObject({
      "use_case:borrow": "Borrow a book",
      "use_case:renew": "Renew a loan",
      "data_object:loan": "Loan",
      "data_object:note": "Note",
      "persona:junior": "Young reader",
      "dimension:age/child": "Child",
    });
    expect(body.groups).toEqual({ borrow: "Lending" });
    expect(body.open_by_use_case).toMatchObject({ borrow: 2, renew: 1 });
  });

  it("still lists a generated persona in part=coverage, which is no finding (C38.3)", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "sample-reader", generated: true }],
      useCases: [{ id: "browse" }],
    });
    expect(findingsOf(await findings(), "coverage.persona")).toEqual([]);
    const response = await get("?part=coverage");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      personas: [{ id: "sample-reader", generated: true, use_cases: [] }],
    });
  });

  it("sends the personas of each case by the rule of the coverage rows", async () => {
    await writeAnalysisPlan(fx.store, {
      dimensions: [{ id: "age", name: "Age", values: [{ id: "child", label: "Child" }] }],
      personas: ["volunteer", "reader", "junior", "host", "bystander"].map((id) => ({ id })),
      useCases: [
        {
          id: "borrow",
          personas: ["reader"],
          steps: [analysisStep("hand-over", { actor: "volunteer" }), analysisStep("record")],
          variants: [
            { id: "kid", title: "Kid", when: { age: ["child"] }, actors: { reader: "junior" } },
          ],
        },
        { id: "reserve", trigger: { text: "A circle meets", actor: "host" } },
        { id: "renew", steps: [analysisStep("extend")] },
      ],
    });
    const body = await findings();
    expect(body.actors).toStrictEqual({
      borrow: ["junior", "reader", "volunteer"],
      reserve: ["host"],
    });
    const response = await get("?part=coverage");
    expect(response.status).toBe(200);
    const { personas } = (await response.json()) as {
      personas: { id: string; use_cases: string[] }[];
    };
    for (const { id, use_cases } of personas) {
      const acting = Object.keys(body.actors).filter((caseId) => body.actors[caseId]!.includes(id));
      expect(acting.sort(), id).toEqual(use_cases);
    }
  });

  it("marks the accepted finding, counts only the other one for both cases and returns stale entries", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: ["borrow", "renew"].map((id) => ({
        id,
        personas: ["reader"],
        reads: ["loan", "reservation"],
      })),
    });
    const check = "lifecycle.data_object.never_created";
    const mark = {
      reason: "Loans are imported",
      by: "Library planner",
      at: "2027-01-02T10:00:00Z",
    };
    const stale = {
      id: "coverage.persona|persona:reader",
      reason: "Reads at home",
      by: "human",
      at: "2027-01-01T09:00:00Z",
    };
    await fx.store.writeAcknowledgements([stale, { id: `${check}|data_object:loan`, ...mark }]);

    const body = await findings();
    expect(body.findings).toEqual(
      ["loan", "reservation"].map((object) => ({
        id: `${check}|data_object:${object}`,
        check,
        severity: "gap",
        refs: [`data_object:${object}`],
        related: ["use_case:borrow", "use_case:renew"],
        message: expect.stringContaining(object),
        ...(object === "loan" ? { acknowledged: mark } : {}),
      })),
    );
    expect(body.open_by_use_case).toEqual({ borrow: 1, renew: 1 });
    expect(body.stale_acknowledgements).toEqual([stale]);
  });

  it.each(staleAcknowledgementPlans)(
    "returns full stale entries for ids without a check with $name (C35)",
    async ({ name, skipped }) => {
      const { stale, withheld } = await writeStaleAcknowledgementPlan(fx.store, name);
      const attribution = { by: "human", at: "2027-01-02T10:00:00Z" };
      const entries = stale.map((entry) => ({ ...entry, ...attribution }));
      await fx.store.writeAcknowledgements(
        [...entries, { ...withheld, ...attribution }].sort((a, b) => (a.id < b.id ? -1 : 1)),
      );
      const body = await findings("");
      expect(body.skipped).toEqual(skipped);
      if (name === "all levels active" || name === "no journeys") {
        expect(body.not_checkable).toContainEqual({
          check: "flow.unreachable",
          ref: "project",
          data_needed: 'flow_role "start" on at least one screen',
        });
      }
      expect(body.stale_acknowledgements).toEqual(entries);
    },
  );

  it("keeps all findings, related refs and individual not_checkable rows beyond MCP caps", async () => {
    const readers = numberedIds("reader", 105);
    const cases = numberedIds("renew", 12);
    await writeAnalysisPlan(fx.store, {
      personas: readers.map((id) => ({ id })),
      useCases: cases.map((id) => ({
        id,
        reads: ["loan", "reservation"],
        steps: [analysisStep("save-reservation")],
      })),
    });
    const body = await findings();
    expect(findingsOf(body, "coverage.persona").map((f) => f.id)).toEqual(
      readers.map((id) => `coverage.persona|persona:${id}`),
    );
    const check = "lifecycle.data_object.never_created";
    const found = findingsOf(body, check);
    expect(found).toMatchObject([
      {
        id: `${check}|data_object:loan`,
        severity: "gap",
        refs: ["data_object:loan"],
        related: cases.map((id) => `use_case:${id}`),
      },
    ]);
    expect(found[0]).not.toHaveProperty("related_count");
    expect(notCheckableOf(body, check)).toEqual(
      cases.map((id) => ({
        check,
        ref: `use_case:${id}/save-reservation`,
        data_needed: 'data (before/after) for "reservation"',
      })),
    );
    expect(body.open_by_use_case["renew-011"]).toBe(1);
    expect(body).not.toHaveProperty("next_cursor");
  });

  it("names all invalid files even beyond the ten-warning MCP cap", async () => {
    const ids = numberedIds("broken", 12);
    await writeInvalidCases(fx.dir, ids);
    const { warnings } = await findings();
    const invalid = warnings.filter((w) => w.kind === "invalid_file");
    expect(invalid).toHaveLength(12);
    for (const id of ids) expect(JSON.stringify(invalid)).toContain(`${id}.json`);
  });

  it("warns about unreadable tokens.json even after caching a registry with no tokens", async () => {
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "browse" }] });
    await fx.store.writeTokens({ color: {} });
    expect((await findings()).warnings).toEqual([]);
    await writeFile(join(fx.dir, "design-system/tokens.json"), "{");
    const { warnings } = await findings();
    expect(warnings).toMatchObject([{ kind: "invalid_file" }]);
    expect(JSON.stringify(warnings)).toContain("tokens.json");
  });

  it("keeps the coverage gap and clears the tokens.json warning when the broken file is removed", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "guest" }],
      useCases: [{ id: "browse" }],
    });
    const before = await findings();
    expect(before.findings).toMatchObject([
      {
        id: "coverage.persona|persona:guest",
        check: "coverage.persona",
        severity: "gap",
        refs: ["persona:guest"],
        related: [],
        message: expect.stringContaining("guest"),
      },
    ]);

    const path = join(fx.dir, "design-system/tokens.json");
    await writeFile(path, "{");
    const broken = await findings();
    expect(broken.warnings).toMatchObject([{ kind: "invalid_file" }]);
    expect(JSON.stringify(broken.warnings)).toContain("tokens.json");

    await unlink(path);
    const missing = await findings();
    expect(missing.warnings).toEqual([]);
    for (const body of [broken, missing]) {
      expect(body.findings).toEqual(before.findings);
      expect(body.not_checkable).toEqual([]);
    }
  });

  it("answers with a warning when flows.json has conflict markers (C29.1)", async () => {
    await fx.store.writeScreen("catalog", '<main id="root"></main>');
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "browse" }] });
    await writeFile(join(fx.dir, "flows.json"), "<<<<<<< HEAD\n[]\n=======\n[]\n>>>>>>> other\n");
    const body = await findings();
    expect(body.warnings).toMatchObject([{ kind: "invalid_file", target: "flows.json" }]);
    expect(body.warnings).toHaveLength(1);
    expect(body.skipped.map(({ level }) => level)).not.toContain("flows");
    expect(notCheckableOf(body, "flow.dead_end")).toMatchObject([
      { ref: "project", data_needed: "readable files: flows.json" },
    ]);
  });

  it("changes the ETag with the version of artisign, not the revision (C29.3)", async () => {
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "browse" }] });
    // Seam: the tag reads `readVersion` per request.
    const spy = vi.spyOn(version, "readVersion").mockReturnValue("1.0.0");
    try {
      const first = await get();
      const tag = first.headers.get("etag")!;
      const { revision } = (await first.json()) as Findings;
      expect((await get(undefined, { "If-None-Match": tag })).status).toBe(304);
      spy.mockReturnValue("1.0.1");
      const updated = await get(undefined, { "If-None-Match": tag });
      expect(updated.status).toBe(200);
      expect(updated.headers.get("etag")).not.toBe(tag);
      expect(((await updated.json()) as Findings).revision).toBe(revision);
    } finally {
      spy.mockRestore();
    }
  });

  it("sends no ETag while a file that is there cannot be read, so nobody keeps that result (C37)", async () => {
    await fx.store.writeScreen("catalog", '<main id="root"></main>');
    const meta = { notes: "", tags: [], flow_role: "start" as const };
    await fx.store.writeScreenMeta("catalog", meta);
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: [{ id: "browse" }],
    });
    const healthy = await get();
    const previous = healthy.headers.get("etag")!;
    const good = (await healthy.json()) as Findings;

    // Written again, so the sidecar is read again; nothing on disk changes after this.
    await fx.store.writeScreenMeta("catalog", meta);
    const failure = Object.assign(new Error("permission denied"), { code: "EACCES" });
    const spy = vi.spyOn(FsStore.prototype, "readScreenMeta").mockRejectedValue(failure);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const broken = await get(undefined, { "If-None-Match": previous });
        expect(broken.status).toBe(200);
        expect(broken.headers.get("etag")).toBeNull();
        expect(((await broken.json()) as Findings).warnings).toMatchObject([
          { kind: "invalid_file", target: "screens/catalog.meta.json" },
        ]);
      }
    } finally {
      spy.mockRestore();
    }

    const recovered = await get(undefined, { "If-None-Match": previous });
    expect(recovered.status).toBe(200);
    const tag = recovered.headers.get("etag")!;
    expect(tag).toMatch(/^"[^"]+"$/);
    const body = (await recovered.json()) as Findings;
    expect(body.warnings).toEqual([]);
    expect(body.findings).toEqual(good.findings);
    expect((await get(undefined, { "If-None-Match": tag })).status).toBe(304);
  });

  it("returns 304 for a matching ETag and fresh findings immediately after a case changes", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: [{ id: "browse" }],
    });
    const first = await get();
    expect(first.status).toBe(200);
    const tag = first.headers.get("etag");
    expect(tag).toMatch(/^"[^"]+"$/);
    const before = (await first.json()) as Findings;
    expect(findingsOf(before, "coverage.persona").map((f) => f.id)).toEqual([
      "coverage.persona|persona:reader",
    ]);
    const conditional = { "If-None-Match": tag! };
    const unchanged = await get(undefined, conditional);
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");
    await fx.store.writeUseCase(analysisCase({ id: "browse", personas: ["reader"] }));
    const changed = await get(undefined, conditional);
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).toMatch(/^"[^"]+"$/);
    expect(changed.headers.get("etag")).not.toBe(tag);
    const after = (await changed.json()) as Findings;
    expect(after.revision).not.toBe(before.revision);
    expect(findingsOf(after, "coverage.persona")).toEqual([]);
  });

  it("changes the ETag but keeps the revision when accepting and reopening a finding", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: [{ id: "browse" }],
    });
    const id = "coverage.persona|persona:reader";
    const mark = { reason: "Reads at home", by: "human", at: "2027-01-02T10:00:00Z" };
    const first = await get();
    expect(first.status).toBe(200);
    const before = (await first.json()) as Findings;
    expect(before.findings).toMatchObject([{ id }]);
    expect(before.revision).toEqual(expect.any(String));
    let tag = first.headers.get("etag");
    expect(tag).toMatch(/^"[^"]+"$/);

    for (const entries of [[{ id, ...mark }], []]) {
      await fx.store.writeAcknowledgements(entries);
      const changed = await get(undefined, { "If-None-Match": tag! });
      expect(changed.status).toBe(200);
      const next = changed.headers.get("etag");
      expect(next).toMatch(/^"[^"]+"$/);
      expect(next).not.toBe(tag);
      const body = (await changed.json()) as Findings;
      expect(body.revision).toBe(before.revision);
      expect(body.findings).toEqual(
        entries.length ? [{ ...before.findings[0], acknowledged: mark }] : before.findings,
      );
      tag = next;
      const unchanged = await get(undefined, { "If-None-Match": tag! });
      expect(unchanged.status).toBe(304);
      expect(await unchanged.text()).toBe("");
    }
  });

  it("includes validation files in the findings ETag but excludes them from the analysis revision", async () => {
    await writeAnalysisPlan(fx.store, {
      useCases: [{ id: "browse", steps: [analysisStep("open")] }],
    });
    const first = await get();
    expect(first.status).toBe(200);
    const before = (await first.json()) as Findings;
    const tag = first.headers.get("etag");
    expect(tag).toMatch(/^"[^"]+"$/);
    const dir = join(fx.dir, "usecases", "validations");
    await mkdir(dir, { recursive: true });
    const results = [
      {
        id: "use_case:browse/open",
        result: "pass",
        spec: "0123456789ab",
        by: "human",
        at: "2027-01-02T00:00:00Z",
      },
    ];
    await writeFile(join(dir, "browse.json"), JSON.stringify({ results }));
    const changed = await get(undefined, { "If-None-Match": tag! });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).toMatch(/^"[^"]+"$/);
    expect(changed.headers.get("etag")).not.toBe(tag);
    expect(await changed.json()).toMatchObject({ revision: before.revision });
  });
});
