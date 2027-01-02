import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { journeyLayout } from "../analysis/layout.js";
import { startDaemon, type DaemonHandle } from "../daemon/start.js";
import { FsStore } from "../store/fs-store.js";
import {
  analysisCase,
  analysisStep,
  setupArtisignHome,
  setupProject,
  writeAnalysisPlan,
  writeInvalidCases,
  type ArtisignHomeFixture,
  type ProjectFixture,
} from "../tools/test-fixtures.js";
import {
  journeySchema,
  stageSchema,
  type Journey,
  type Stage,
} from "../usecases/journey-schema.js";

type Body = {
  stages: Stage[];
  journeys: Journey[];
  layout: ReturnType<typeof journeyLayout>;
  findings: Record<string, string[]>;
  validation: Record<string, unknown>;
  cross_cutting: string[];
  titles: Record<string, string>;
  groups: Record<string, string>;
};

const stages = [
  { id: "ask", title: "Ask for a volunteer", use_case: "ask-volunteers" },
  { id: "answer-late", title: "Say yes later" },
].map((s) => stageSchema.parse(s));

const journeys = [
  {
    id: "organiser",
    visits: [
      {
        id: "ask",
        stage: "ask",
        start: "self",
        end: true,
        meets: [{ journey: "volunteer", visit: "first", kind: "request" }],
      },
    ],
  },
  {
    id: "volunteer",
    visits: [
      { id: "first", stage: "answer-late", start: "handoff", end: true },
      // Nothing leads here: the visit before ends and has no next.
      { id: "late", stage: "answer-late", end: true },
    ],
  },
].map((j) => journeySchema.parse(j));

describe("GET /api/journeys", () => {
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

  const get = (query = "", headers?: Record<string, string>) =>
    fetch(`http://127.0.0.1:${daemon!.port}/api/journeys${query}`, { headers });

  async function body(query?: string): Promise<Body> {
    const response = await get(query);
    expect(response.status).toBe(200);
    return (await response.json()) as Body;
  }

  async function writePlan(): Promise<void> {
    await writeAnalysisPlan(fx.store, {
      personas: [
        { id: "organiser", name: "Organiser" },
        { id: "volunteer", name: "Volunteer" },
      ],
      useCases: [
        {
          id: "ask-volunteers",
          title: "Ask volunteers to host",
          group: "Circles",
          personas: ["organiser"],
        },
        { id: "reset-password", cross_cutting: true },
        { id: "delete-account", cross_cutting: true },
      ],
    });
    await fx.store.writeStages(stages);
    for (const journey of journeys) await fx.store.writeJourney(journey);
  }

  it("sends stages by id, whatever the order in the file, so one ETag means one answer (C44.3)", async () => {
    await fx.store.writeStages(
      ["z-last", "a-first", "middle"].map((id) => stageSchema.parse({ id, title: id })),
    );
    expect((await body()).stages.map(({ id }) => id)).toEqual(["a-first", "middle", "z-last"]);

    const before = await get();
    await daemon!.stop();
    daemon = await startDaemon({ port: 0, projects: [fx.dir] });
    const after = await get();
    expect(after.headers.get("etag")).toBe(before.headers.get("etag"));
    expect(await after.text()).toBe(await before.text());
  });

  it("returns empty lists and an empty layout for a project without journeys", async () => {
    expect(await body()).toMatchObject({
      stages: [],
      journeys: [],
      layout: { visits: {}, stages: {}, merged_edges: [] },
      findings: {},
      validation: expect.any(Object),
      cross_cutting: [],
      titles: {},
      groups: {},
    });
  });

  it("returns the stored data with the computed layout", async () => {
    await writePlan();
    const result = await body();
    expect([...result.stages].sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual([
      stages[1],
      stages[0],
    ]);
    expect(result.journeys).toEqual(journeys);
    expect(result.layout).toEqual(journeyLayout(journeys, stages));
    expect(result.layout.visits["journey:volunteer/first"]).toEqual({ index: 0, rank: 1 });
    expect(result.layout.stages["answer-late"]).toEqual({
      column: 0,
      lane: "handoff",
      personas: ["volunteer"],
    });
  });

  it("adds titles, groups, the cross-cutting cases and the validation key", async () => {
    await writePlan();
    const result = await body();
    expect(result.cross_cutting).toEqual(["delete-account", "reset-password"]);
    expect(result.validation).toEqual(expect.any(Object));
    expect(result.groups).toMatchObject({ "ask-volunteers": "Circles" });
    expect(result.titles).toMatchObject({
      "use_case:ask-volunteers": "Ask volunteers to host",
      "persona:organiser": "Organiser",
      "persona:volunteer": "Volunteer",
      "stage:ask": "Ask for a volunteer",
      "stage:answer-late": "Say yes later",
    });
  });

  it("lists the finding ids under the stage and visit they name", async () => {
    await writePlan();
    const { findings } = await body();
    expect(findings["stage:answer-late"]).toContain(
      "journey.stage_without_use_case|stage:answer-late",
    );
    expect(findings["journey:volunteer/late"]).toContain(
      "journey.unreachable_visit|journey:volunteer/late",
    );
    for (const key of Object.keys(findings)) expect(key).toMatch(/^(stage:|journey:[^/]+\/)/);
  });

  it("lists a finding under a visit that only its related refs name (C22.4)", async () => {
    await writePlan();
    const { findings } = await body();
    for (const key of ["stage:answer-late", "journey:volunteer/first", "journey:volunteer/late"]) {
      expect(findings[key], key).toContain("journey.stage_without_use_case|stage:answer-late");
    }
  });

  it("leaves out acknowledged findings (C22.4)", async () => {
    await writePlan();
    const acknowledgements = [
      {
        id: "journey.stage_without_use_case|stage:answer-late",
        reason: "Answered by phone",
        by: "human",
        at: "2027-01-02T00:00:00Z",
      },
    ];
    await writeFile(
      join(fx.dir, "usecases", "acknowledgements.json"),
      JSON.stringify({ acknowledgements }),
    );
    const { findings } = await body();
    expect(Object.values(findings).flat()).not.toContain(acknowledgements[0]!.id);
    expect(findings["journey:volunteer/late"]).toContain(
      "journey.unreachable_visit|journey:volunteer/late",
    );
  });

  it("carries the revision and the warnings (C22.5)", async () => {
    await writePlan();
    const clean = await body();
    const analysis = await fetch(`http://127.0.0.1:${daemon!.port}/api/analysis`);
    const { revision } = (await analysis.json()) as { revision: string };
    expect(clean).toMatchObject({ revision, warnings: [] });

    await writeInvalidCases(fx.dir, ["borrow"]);
    expect(await body()).toMatchObject({
      warnings: [
        expect.objectContaining({ kind: "invalid_file", target: "usecases/cases/borrow.json" }),
      ],
    });
  });

  it("keeps a visit of a deleted stage in the layout (C22.7)", async () => {
    await writePlan();
    await fx.store.writeStages(stages.filter((s) => s.id !== "answer-late"));
    const result = await body();
    expect(result.stages.map((s) => s.id)).toEqual(["ask"]);
    expect(result.layout.stages["answer-late"]).toMatchObject({ personas: ["volunteer"] });
    expect(result.layout.visits["journey:volunteer/first"]).toEqual({ index: 0, rank: 1 });
  });

  it("reads the project of the query and refuses an unopened one", async () => {
    await writePlan();
    expect((await body(`?project=${encodeURIComponent(fx.dir)}`)).journeys).toHaveLength(2);
    const response = await get(`?project=${encodeURIComponent(join(fx.dir, "unopened"))}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "unknown_project" });
  });

  it("answers 304 until a journey or a validation file changes", async () => {
    await writePlan();
    const first = await get();
    expect(first.status).toBe(200);
    const tag = first.headers.get("etag")!;
    expect(tag).toMatch(/^"[^"]+"$/);
    const unchanged = await get("", { "If-None-Match": tag });
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");

    await fx.store.writeUseCase(analysisCase({ id: "browse", steps: [analysisStep("open")] }));
    const changed = await get("", { "If-None-Match": tag });
    expect(changed.status).toBe(200);
    const next = changed.headers.get("etag")!;
    expect(next).not.toBe(tag);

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
    expect((await get("", { "If-None-Match": next })).status).toBe(200);
  });

  it("sends no ETag while a file that is there cannot be read, so nobody keeps that result (C37)", async () => {
    await fx.store.writeScreen("catalog", '<main id="root"></main>');
    const meta = { notes: "", tags: [], flow_role: "start" as const };
    await fx.store.writeScreenMeta("catalog", meta);
    await writePlan();
    const healthy = await get();
    const previous = healthy.headers.get("etag")!;
    const good = (await healthy.json()) as Body;

    // Written again, so the sidecar is read again; nothing on disk changes after this.
    await fx.store.writeScreenMeta("catalog", meta);
    const failure = Object.assign(new Error("permission denied"), { code: "EACCES" });
    const spy = vi.spyOn(FsStore.prototype, "readScreenMeta").mockRejectedValue(failure);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const broken = await get("", { "If-None-Match": previous });
        expect(broken.status).toBe(200);
        expect(broken.headers.get("etag")).toBeNull();
        expect(((await broken.json()) as { warnings: unknown[] }).warnings).toMatchObject([
          { kind: "invalid_file", target: "screens/catalog.meta.json" },
        ]);
      }
    } finally {
      spy.mockRestore();
    }

    const recovered = await get("", { "If-None-Match": previous });
    expect(recovered.status).toBe(200);
    const tag = recovered.headers.get("etag")!;
    expect(tag).toMatch(/^"[^"]+"$/);
    const body = (await recovered.json()) as Body & { warnings: unknown[] };
    expect(body.warnings).toEqual([]);
    expect(body.findings).toEqual(good.findings);
    expect((await get("", { "If-None-Match": tag })).status).toBe(304);
  });
});
