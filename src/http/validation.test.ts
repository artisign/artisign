import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startDaemon, type DaemonHandle } from "../daemon/start.js";
import { FsStore } from "../store/fs-store.js";
import { analyze } from "../tools/analyze.js";
import {
  analysisCase,
  circleCase,
  numberedIds,
  readValidationPlan,
  sessionPass,
  setupArtisignHome,
  setupProject,
  specPart,
  writeInvalidCases,
  type ArtisignHomeFixture,
  type ProjectFixture,
  type ValidationWrite,
} from "../tools/test-fixtures.js";
import type { Warning } from "../tools/types.js";
import { setUseCases } from "../tools/usecases.js";
import type { ValidationResult } from "../usecases/journey-schema.js";

const at = "2027-01-02T00:00:00Z";
const saved = { ...sessionPass, by: "agent", at };
const detail = "?use_case=view-session";

// §14 specifies the step refs, but leaves the envelope and map vs. list open.
function stepRefs(body: unknown): string[] {
  const refs = JSON.stringify(body).match(/use_case:[a-z0-9-]+(?:#[a-z0-9-]+)?\/[a-z0-9-]+/g);
  return [...new Set(refs)].sort();
}

describe("GET /api/validation", () => {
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

  const base = () => `http://127.0.0.1:${daemon!.port}/api`;
  const get = (query = "", tag?: string) =>
    fetch(`${base()}/validation${query}`, { headers: tag ? { "If-None-Match": tag } : {} });

  async function body(query = ""): Promise<unknown> {
    const response = await get(query);
    expect(response.status).toBe(200);
    return response.json();
  }

  /** The index without `use_case`: the ids sit under their own key (C30). */
  async function index(query = ""): Promise<unknown> {
    return ((await body(query)) as { use_cases: unknown }).use_cases;
  }

  async function seed(results: ValidationResult[]) {
    const dir = join(fx.dir, "usecases/validations");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "view-session.json"), JSON.stringify({ results }, null, 2) + "\n");
  }

  it("returns an empty index for an empty project", async () => {
    expect(await index()).toEqual({});
  });

  it.each(["", detail])(
    "returns an empty warnings list for an intact project at %j",
    async (query) => {
      await fx.store.writeUseCase(analysisCase(circleCase()));
      expect(await body(query)).toHaveProperty("warnings", []);
    },
  );

  it("reports the unreadable case file with 409 (C32)", async () => {
    await writeInvalidCases(fx.dir, ["view-session"]);
    const response = await get(detail);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "invalid_state",
      message: expect.stringContaining("usecases/cases/view-session.json"),
    });
  });

  it("keeps 404 for an unknown case when another case is unreadable", async () => {
    await writeInvalidCases(fx.dir, ["renew"]);
    const response = await get(detail);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "not_found" });
  });

  it("uses the requested project and the existing unknown_project response", async () => {
    await fx.store.writeUseCase(analysisCase(circleCase()));
    expect(await index(`?project=${encodeURIComponent(fx.dir)}`)).toEqual({
      "view-session": { status: "open", counts: expect.any(Object) },
    });
    const response = await get(`?project=${encodeURIComponent(join(fx.dir, "unopened"))}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "unknown_project" });
  });

  it("reports all base steps beyond MCP limits and ignores removed results", async () => {
    const ids = numberedIds("page", 101);
    const steps = ids.map((id) => ({ id, actor: "system", action: "Shows the session" }));
    await fx.store.writeUseCase(analysisCase({ ...circleCase(), steps }));
    await seed([{ ...saved, result: "fail" }]);
    expect(await index()).toMatchObject({ "view-session": { status: "open" } });
    const page = await body(detail);
    expect(stepRefs(page)).toEqual(ids.map((id) => `use_case:view-session/${id}`));
    expect(JSON.stringify(page)).not.toContain('"fail"');
  });

  it("agrees with MCP on main and branch step ids and the recorded result", async () => {
    const entry = analysisCase({
      ...circleCase(),
      branches: [
        {
          id: "full",
          title: "Full",
          when: [{ subject: "system", property: "seats", value: 0 }],
          steps: [{ id: "wait", actor: "system", action: "Shows the waiting list" }],
        },
      ],
    });
    await fx.store.writeUseCase(entry);
    const input: ValidationWrite = { validations: [{ ...sessionPass, result: "blocked" }] };
    await setUseCases(fx.store, input);
    const main = await readValidationPlan(fx.store, "use_case:view-session");
    const branch = await readValidationPlan(fx.store, "use_case:view-session/branch:full");
    const steps = [...main.segments[0]!.steps, ...branch.segments[0]!.steps];
    const page = await body(detail);
    expect(stepRefs(page)).toEqual(["use_case:view-session/show", "use_case:view-session/wait"]);
    expect(stepRefs(page)).toEqual(steps.map((s) => s.id).sort());
    expect(steps[0]!.last).toEqual({ result: "blocked", at: expect.stringMatching(/Z$/) });
    expect(JSON.stringify(page)).toContain(steps[0]!.last!.at);
    expect(JSON.stringify(page)).toContain('"blocked"');
    expect(JSON.stringify(page)).toContain('"open"');
    expect(await index()).toMatchObject({ "view-session": { status: "blocked" } });
  });

  it("shows what was recorded about a step, with the app version when there is one (C33)", async () => {
    await fx.store.writeUseCase(analysisCase(circleCase()));
    const { id, spec, ...shown } = {
      ...saved,
      note: "Seats shown",
      capture: "cap_1f3a9c",
      app_version: "2.4.0",
    };
    await seed([{ ...shown, id, spec }]);
    expect(await body(detail)).toMatchObject({ steps: { [id]: { last: shown } } });
    await seed([saved]);
    expect(JSON.stringify(await body(detail))).not.toContain("app_version");
  });

  it("includes the last result even when the step is now stale", async () => {
    await fx.store.writeUseCase(analysisCase(circleCase()));
    await seed([{ ...saved, result: "fail", spec: "000000000000" }]);
    const page = await body(detail);
    expect(stepRefs(page)).toEqual([saved.id]);
    for (const value of ["stale", "fail", at])
      expect(JSON.stringify(page)).toContain(JSON.stringify(value));
    expect(await index()).toMatchObject({ "view-session": { status: "stale" } });
  });

  it.each(["", detail])(
    "revalidates %j after results, acknowledgements and case edits",
    async (query) => {
      const entry = analysisCase(circleCase());
      await fx.store.writeUseCase(entry);
      async function fresh(previous?: string) {
        const response = await get(query, previous);
        expect(response.status).toBe(200);
        const tag = response.headers.get("etag");
        expect(tag).toMatch(/^"[^"]+"$/);
        expect(tag).not.toBe(previous);
        await response.json();
        return tag!;
      }
      const first = await fresh();
      const unchanged = await get(query, first);
      expect(unchanged.status).toBe(304);
      expect(await unchanged.text()).toBe("");
      await seed([saved]);
      const second = await fresh(first);
      const acknowledgements = [
        { id: "coverage.persona|persona:reader", reason: "Later", by: "agent", at },
      ];
      await writeFile(
        join(fx.dir, "usecases/acknowledgements.json"),
        JSON.stringify({ acknowledgements }),
      );
      const third = await fresh(second);
      entry.steps[0]!.action = "Shows the next session";
      await fx.store.writeUseCase(entry);
      await fresh(third);
      expect(await index()).toMatchObject({ "view-session": { status: "stale" } });
    },
  );

  it.each(["", detail])(
    "never tags an old result with a concurrent write's ETag at %j (C32)",
    async (query) => {
      await fx.store.writeUseCase(analysisCase(circleCase()));
      const { store } = daemon!.registry.get(fx.dir)!;
      const signatures = store.sourceSignatures.bind(store);
      const read = store.readAllValidations.bind(store);
      let pending: ReturnType<typeof read> | undefined;

      // Write after capturing the old results, before returning them to the route.
      vi.spyOn(store, "readAllValidations").mockImplementationOnce(() => {
        pending = read().then(async (previous) => {
          await store.writeValidations("view-session", [saved]);
          return previous;
        });
        return pending;
      });
      // An overlapping signature scan must see the write. A scan that runs first
      // finishes normally, so a serial reader never waits for itself.
      vi.spyOn(store, "sourceSignatures").mockImplementationOnce(async () => {
        const before = await signatures();
        if (!pending) return before;
        await pending;
        return signatures();
      });

      const summary = (status: string) =>
        query ? { status } : { use_cases: { "view-session": { status } } };
      const first = await get(query);
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject(summary("open"));
      const tag = first.headers.get("etag");
      expect(tag).toMatch(/^"[^"]+"$/);
      const next = await get(query, tag!);
      expect(next.status).toBe(200);
      expect(await next.json()).toMatchObject(summary("pass"));
    },
  );

  it.each(["", detail])(
    "sends no ETag at %j while a file that is there cannot be read (C37)",
    async (query) => {
      await fx.store.writeScreen("catalog", '<main id="root"></main>');
      const meta = { notes: "", tags: [], flow_role: "start" as const };
      await fx.store.writeScreenMeta("catalog", meta);
      await fx.store.writeUseCase(analysisCase(circleCase()));
      await seed([saved]);
      const healthy = await get(query);
      const previous = healthy.headers.get("etag")!;
      const good = (await healthy.json()) as Record<string, unknown>;

      // Written again, so the sidecar is read again; nothing on disk changes after this.
      await fx.store.writeScreenMeta("catalog", meta);
      const failure = Object.assign(new Error("permission denied"), { code: "EACCES" });
      const spy = vi.spyOn(FsStore.prototype, "readScreenMeta").mockRejectedValue(failure);
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const response = await get(query, previous);
          expect(response.status).toBe(200);
          expect(response.headers.get("etag")).toBeNull();
          expect(((await response.json()) as { warnings: unknown[] }).warnings).toMatchObject([
            { kind: "invalid_file", target: "screens/catalog.meta.json" },
          ]);
        }
      } finally {
        spy.mockRestore();
      }

      const recovered = await get(query, previous);
      expect(recovered.status).toBe(200);
      const tag = recovered.headers.get("etag")!;
      expect(tag).toMatch(/^"[^"]+"$/);
      expect(await recovered.json()).toEqual(good);
      expect((await get(query, tag)).status).toBe(304);
    },
  );

  const broken = {
    kind: "invalid_file",
    target: "usecases/validations/view-session.json",
    message: expect.stringContaining("is not loaded"),
  };
  /** Two cases with a passed step each; the file of `view-session` is then cut off. */
  async function breakOneFile(): Promise<void> {
    await fx.store.writeUseCase(analysisCase(circleCase()));
    await fx.store.writeUseCase(analysisCase({ ...circleCase(), id: "renew" }));
    await seed([saved]);
    const dir = join(fx.dir, "usecases/validations");
    const results = [{ ...saved, id: "use_case:renew/show" }];
    await writeFile(join(dir, "renew.json"), JSON.stringify({ results }));
    await writeFile(join(dir, "view-session.json"), "{");
  }

  /** One stage and visit on `view-session`, so the journeys have a validation entry for it. */
  async function visitViewSession(): Promise<void> {
    await fx.store.writePersonaPool({
      dimensions: [],
      personas: [{ id: "reader", name: "Reader", traits: {} }],
    });
    await fx.store.writeStages([{ id: "schedule", title: "Schedule", use_case: "view-session" }]);
    await fx.store.writeJourney({
      id: "reader",
      visits: [{ id: "check", stage: "schedule", start: "self", end: true }],
    });
  }
  const untouched = { status: "open", counts: { passed: 0, total: 1 } };
  async function journeysBody(): Promise<unknown> {
    const response = await fetch(`${base()}/journeys`);
    expect(response.status).toBe(200);
    return response.json();
  }

  it("counts the steps of an unreadable file as open and keeps the other results (C27.2)", async () => {
    await breakOneFile();
    await visitViewSession();
    expect(await index()).toMatchObject({
      renew: { status: "pass", counts: { passed: 1, total: 1 } },
      "view-session": untouched,
    });
    expect(await body(detail)).toMatchObject({
      ...untouched,
      steps: { "use_case:view-session/show": { status: "open" } },
    });
    expect(await journeysBody()).toMatchObject({
      validation: { "stage:schedule": untouched, "journey:reader/check": untouched },
    });
  });

  it("keeps a use case with the id warnings apart from the warnings (C30)", async () => {
    await fx.store.writeUseCase(analysisCase(circleCase()));
    await fx.store.writeUseCase(analysisCase({ ...circleCase(), id: "warnings" }));
    await seed([saved]);
    const passed = { status: "pass", counts: { passed: 1, total: 1 } };
    const dir = join(fx.dir, "usecases/validations");
    const results = [{ ...saved, id: "use_case:warnings/show" }];
    await writeFile(join(dir, "warnings.json"), JSON.stringify({ results }));
    expect(await index()).toEqual({ "view-session": passed, warnings: passed });

    await writeFile(join(dir, "view-session.json"), "{");
    expect(await body()).toEqual({
      use_cases: { "view-session": untouched, warnings: passed },
      warnings: [broken],
    });
  });

  it.each([
    ["the index", () => body()],
    ["its use case", () => body(detail)],
    ["the journeys", journeysBody],
  ])("names an unreadable validation file with %s (C27.2)", async (_name, read) => {
    await breakOneFile();
    await visitViewSession();
    expect(await read()).toMatchObject({ warnings: [broken] });
  });

  it.each(["", detail])(
    "includes every findings warning beside the broken result at %j (C32)",
    async (query) => {
      await breakOneFile();
      await visitViewSession();
      await writeInvalidCases(fx.dir, ["borrow"]);
      await writeFile(join(fx.dir, "usecases/stages.json"), "{");
      await writeFile(join(fx.dir, "usecases/journeys/reader.json"), "{");
      const { warnings } = (await analyze(fx.store, { mode: "findings" })) as {
        warnings: Warning[];
      };
      expect(warnings).toHaveLength(3);
      expect(warnings.every((warning) => warning.kind === "invalid_file")).toBe(true);
      const page = (await body(query)) as { warnings: Warning[] };
      expect(page.warnings).toHaveLength(4);
      expect(page.warnings).toEqual(expect.arrayContaining([...warnings, broken]));
    },
  );

  it.each(["", detail])("keeps plan warnings beyond the tool limit at %j (C32)", async (query) => {
    await fx.store.writeUseCase(analysisCase(circleCase()));
    const ids = numberedIds("borrow", 11);
    await writeInvalidCases(fx.dir, ids);
    const { warnings } = (await body(query)) as { warnings: Warning[] };
    expect(warnings).toHaveLength(11);
    expect(warnings.map(({ target }) => target).sort()).toEqual(
      ids.map((id) => `usecases/cases/${id}.json`),
    );
    expect(warnings.every((warning) => warning.kind === "invalid_file")).toBe(true);
  });

  it("records preview results as human and clears them through delete_entity", async () => {
    await fx.store.writeUseCase(analysisCase(circleCase()));
    async function post(tool: string, input: unknown) {
      const response = await fetch(`${base()}/tools/${tool}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      expect(response.status).toBe(200);
      await response.json();
    }
    await post("set_use_cases", { validations: [sessionPass] });
    const file = join(fx.dir, "usecases/validations/view-session.json");
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      results: [{ ...sessionPass, by: "human", at: expect.stringMatching(/Z$/) }],
    });
    expect(await index()).toMatchObject({ "view-session": { status: "pass" } });
    await post("delete_entity", { kind: "validation", name: "view-session" });
    expect(await index()).toMatchObject({ "view-session": { status: "open" } });
  });

  const wait = {
    ...saved,
    id: "use_case:view-session/wait",
    spec: specPart(
      '{"action":"Waits","actor":"system","when":[{"property":"full","subject":"system","value":true}]}',
    ),
  };
  const session = () =>
    analysisCase({
      ...circleCase(),
      steps: [circleCase().steps[0], { id: "read", actor: "system", action: "Shows the session" }],
      branches: [
        {
          id: "busy",
          title: "Full",
          from: "show",
          when: [{ subject: "system", property: "full", value: true }],
          steps: [{ id: "wait", actor: "system", action: "Waits" }],
        },
      ],
      variants: [{ id: "guest", title: "Guest", when: { membership: ["guest"] } }],
    });
  type State = ValidationResult["result"] | "open" | "stale";
  function record(step: ValidationResult, state: State): ValidationResult[] {
    if (state === "open") return [];
    if (state === "stale") return [{ ...step, result: "fail", spec: "000000000000" }];
    return [{ ...step, result: state }];
  }
  it.each([
    ["open", "open", "open", "open"],
    ["pass", "pass", "open", "partial"],
    ["pass", "pass", "pass", "pass"],
    ["pass", "pass", "stale", "stale"],
    ["pass", "stale", "blocked", "blocked"],
    ["stale", "blocked", "fail", "fail"],
    ["fail", "blocked", "pass", "fail"],
    ["pass", "open", "blocked", "blocked"],
    ["open", "open", "stale", "stale"],
  ] as const)("combines main %s, %s and branch %s as %s", async (first, second, branch, status) => {
    await fx.store.writeUseCase(session());
    await seed([
      { ...saved, id: "use_case:view-session#guest/show", result: "fail" },
      ...record({ ...saved, id: "use_case:view-session/read" }, second),
      ...record(saved, first),
      ...record(wait, branch),
    ]);
    expect(await index()).toEqual({ "view-session": { status, counts: expect.any(Object) } });
  });

  // C11 exposes stage and visit status only here. No assertions about the journey map.
  it("uses the base case for the stage and the effective case for the visit", async () => {
    const entry = session();
    delete entry.branches;
    entry.variants![0]!.steps = [{ op: "remove", step_id: "read" }];
    await fx.store.writeUseCase(entry);
    await fx.store.writePersonaPool({
      dimensions: [],
      personas: [{ id: "reader", name: "Reader", traits: {} }],
    });
    await fx.store.writeStages([{ id: "schedule", title: "Schedule", use_case: entry.id }]);
    await fx.store.writeJourney({
      id: "reader",
      visits: [{ id: "check", stage: "schedule", variant: "guest", start: "self", end: true }],
    });
    await seed([{ ...saved, id: "use_case:view-session#guest/show" }, saved]);
    const response = await fetch(`${base()}/journeys`);
    expect(response.status).toBe(200);
    expect(await response.json()).toHaveProperty("validation", {
      "stage:schedule": { status: "partial", counts: { passed: 1, total: 2 } },
      "journey:reader/check": { status: "pass", counts: { passed: 1, total: 1 } },
    });
  });

  it.each([
    ["open", "open", "open", 0],
    ["pass", "open", "partial", 1],
    ["pass", "pass", "pass", 2],
    ["pass", "stale", "stale", 1],
    ["stale", "blocked", "blocked", 0],
    ["blocked", "fail", "fail", 0],
  ] as const)(
    "counts a branch stage and its visits for %s and %s",
    async (first, last, status, passed) => {
      await fx.store.writeUseCase(session());
      await fx.store.writePersonaPool({
        dimensions: [],
        personas: [{ id: "reader", name: "Reader", traits: {} }],
      });
      await fx.store.writeStages([
        { id: "queue", title: "Join the queue", use_case: "view-session", branch: "busy" },
        { id: "later", title: "Reply later" },
      ]);
      await fx.store.writeJourney({
        id: "reader",
        visits: [
          { id: "first", stage: "queue", start: "self" },
          { id: "second", stage: "queue", variant: "guest" },
          { id: "third", stage: "later", end: true },
        ],
      });
      await seed([
        { ...saved, id: "use_case:view-session#guest/show" },
        { ...wait, id: "use_case:view-session#guest/wait", result: "blocked" },
        { ...saved, id: "use_case:view-session/read", result: "fail" },
        ...record(saved, first),
        ...record(wait, last),
      ]);
      const response = await fetch(`${base()}/journeys`);
      expect(response.status).toBe(200);
      const summary = { status, counts: { passed, total: 2 } };
      expect(await response.json()).toHaveProperty("validation", {
        "stage:queue": summary,
        "journey:reader/first": summary,
        "journey:reader/second": { status: "blocked", counts: { passed: 1, total: 2 } },
      });
    },
  );
});
