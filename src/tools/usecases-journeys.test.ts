import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FsStore } from "../store/index.js";
import type { Journey, Stage } from "../usecases/journey-schema.js";
import { deleteEntity, type DeleteEntityInput } from "./lifecycle.js";
import { circleCase, circleJourney, sessionStage, setupProject, type JourneyWrite, type ProjectFixture } from "./test-fixtures.js";
import type { Warning } from "./types.js";
import { getUseCase, listUseCases, setUseCases, type ListUseCasesInput } from "./usecases.js";

// Journeys §7. Top-level pool order is immaterial, visit order is part of each journey.
const stages: Stage[] = [
  { id: "install", title: "Install the app", use_case: "install-app" },
  { id: "accept-invitation", title: "Open the invitation", use_case: "accept-invitation" },
  { id: "register", title: "Register", use_case: "register" },
  { id: "create-circle", title: "Create a reading circle", use_case: "create-circle" },
  { id: "invite-co-organiser", title: "Invite a co-organiser", use_case: "invite-co-organiser" },
  { id: "plan-sessions", title: "Plan the sessions", use_case: "plan-sessions" },
  { id: "ask-volunteers", title: "Ask volunteers to host", use_case: "ask-volunteers" },
  { id: "answer-request", title: "Say yes to a session", use_case: "answer-request" },
  { id: "no-time", title: "Say no for now", use_case: "answer-request", branch: "no-time" },
  { id: "answer-late", title: "Say yes later after all" },
  { id: "read-answer", title: "Read an answer", use_case: "read-answer" },
  { id: "session-covered", title: "Session covered", use_case: "view-session", first_value: true },
  { id: "delete-account", title: "Delete the account", use_case: "delete-account" },
];
const journeys: Journey[] = [
  {
    id: "organiser",
    visits: [
      { id: "install", stage: "install", start: "self" },
      { id: "register", stage: "register" },
      { id: "create", stage: "create-circle" },
      { id: "invite", stage: "invite-co-organiser", meets: [{ journey: "co-organiser", visit: "invited", kind: "invitation" }] },
      { id: "plan", stage: "plan-sessions", meets: [{ journey: "co-organiser", visit: "plan", kind: "joint" }] },
      {
        id: "ask",
        stage: "ask-volunteers",
        next: [
          { to: "answer", kind: "wait", label: "first answer" },
          { to: "late-answer", kind: "wait", label: "late answer" },
        ],
        meets: [
          { journey: "volunteer", visit: "asked", kind: "request" },
          { journey: "late-volunteer", visit: "asked", kind: "request" },
        ],
      },
      {
        id: "answer",
        stage: "read-answer",
        next: [
          { to: "ask", kind: "loop", label: "no, ask someone else" },
          { to: "covered", kind: "sequence", label: "yes" },
        ],
      },
      { id: "late-answer", stage: "read-answer", next: [{ to: "covered", kind: "merge" }] },
      { id: "covered", stage: "session-covered" },
      { id: "leave", stage: "delete-account", end: true },
    ],
  },
  {
    id: "co-organiser",
    visits: [
      { id: "invited", stage: "accept-invitation", start: "handoff" },
      { id: "register", stage: "register" },
      { id: "plan", stage: "plan-sessions" },
      { id: "covered", stage: "session-covered" },
      { id: "leave", stage: "delete-account", end: true },
    ],
  },
  {
    id: "volunteer",
    visits: [
      { id: "asked", stage: "accept-invitation", start: "handoff" },
      { id: "register", stage: "register" },
      { id: "yes", stage: "answer-request", meets: [{ journey: "organiser", visit: "answer", kind: "answer" }] },
      { id: "leave", stage: "delete-account", end: true },
    ],
  },
  {
    id: "late-volunteer",
    visits: [
      { id: "asked", stage: "accept-invitation", start: "handoff" },
      { id: "register", stage: "register" },
      { id: "no-time", stage: "no-time" },
      { id: "late-yes", stage: "answer-late", meets: [{ journey: "organiser", visit: "late-answer", kind: "answer" }] },
      { id: "leave", stage: "delete-account", end: true },
    ],
  },
];

const noTime = {
  id: "no-time",
  title: "Say no for now",
  when: [{ subject: "system", property: "available", value: false }],
  steps: [{ id: "decline", actor: "volunteer", action: "Declines the invitation" }],
  outcome: "Another host is needed",
};
const reader = circleJourney("reader");
const host = circleJourney("host");
const library = {
  personas: [
    { id: "reader", name: "Reader" },
    { id: "host", name: "Host" },
  ],
  use_cases: [circleCase()],
  stages: [sessionStage],
  journeys: [reader, host],
};

type Listing = { stages: Stage[]; journeys: Journey[]; warnings?: Warning[] };

describe("journeys as project files", () => {
  let fx: ProjectFixture;
  const file = (path: string) => join(fx.dir, "usecases", path);
  const write = (input: JourneyWrite) => setUseCases(fx.store, input);
  // Reopen the project so the reads also exercise what survived on disk.
  const list = async () => {
    const include: string[] = ["journeys"];
    return (await listUseCases(new FsStore(fx.dir), { include } as ListUseCasesInput)) as Listing;
  };

  beforeEach(async () => {
    fx = await setupProject();
  });
  afterEach(() => fx.cleanup());

  it("creates and round-trips the reading circles example in one call", async () => {
    const use_cases = stages.flatMap(({ use_case, title, branch }) => {
      if (!use_case || branch) return [];
      const base = circleCase(use_case, title);
      return [use_case === "answer-request" ? { ...base, branches: [noTime] } : base];
    });
    await write({
      personas: journeys.map(({ id }) => ({ id, name: id })),
      use_cases,
      stages: structuredClone(stages),
      journeys: structuredClone(journeys),
    });
    const read = await list();
    expect(read.stages).toHaveLength(stages.length);
    expect(read.stages).toEqual(expect.arrayContaining(stages));
    expect(read.journeys).toHaveLength(journeys.length);
    expect(read.journeys).toEqual(expect.arrayContaining(journeys));
    const answer = await getUseCase(fx.store, { id: "answer-request" });
    expect(answer.journeys).toHaveLength(2);
    expect(answer.journeys).toEqual(
      expect.arrayContaining([
        { persona: "volunteer", visit: "yes", stage: "answer-request" },
        { persona: "late-volunteer", visit: "no-time", stage: "no-time" },
      ]),
    );
  });

  it("returns counts on the first page without including the pools", async () => {
    await write({ ...library, use_cases: [circleCase(), circleCase("browse", "Browse books")] });
    const page = await listUseCases(fx.store, { limit: 1 });
    expect(page.counts).toMatchObject({ stages: 1, journeys: 2 });
    expect(page).not.toHaveProperty("stages");
    expect(page).not.toHaveProperty("journeys");
    const next = await listUseCases(fx.store, { cursor: page.next_cursor as string });
    expect(next).not.toHaveProperty("counts.stages");
    expect(next).not.toHaveProperty("counts.journeys");
  });

  it("lists each visit of the case, including repeats, and omits journeys on an unvisited case", async () => {
    await write({
      ...library,
      use_cases: [circleCase(), circleCase("browse", "Browse books")],
      stages: [sessionStage, { id: "shelf", title: "At the shelf", use_case: "browse" }],
      journeys: [
        host,
        {
          id: "reader",
          visits: [
            { id: "today", stage: "schedule", start: "self" },
            { id: "tomorrow", stage: "schedule", end: true },
          ],
        },
      ],
    });
    const result = await getUseCase(fx.store, { id: "view-session" });
    expect(result.journeys).toHaveLength(3);
    expect(result.journeys).toEqual(
      expect.arrayContaining([
        { persona: "host", visit: "read", stage: "schedule" },
        { persona: "reader", visit: "today", stage: "schedule" },
        { persona: "reader", visit: "tomorrow", stage: "schedule" },
      ]),
    );
    expect(await getUseCase(fx.store, { id: "browse" })).not.toHaveProperty("journeys");
  });

  it("merges patches by id, removes null keys and replaces the whole visits list", async () => {
    const shelf = { id: "shelf", title: "Choose a book" };
    await write({
      ...library,
      stages: [shelf, { ...sessionStage, description: "Weekly" }],
      journeys: [
        host,
        {
          id: "reader",
          description: "After school",
          visits: [
            { id: "choose", stage: "shelf", start: "self" },
            { id: "read", stage: "schedule", note: "Bring a book", end: true },
          ],
        },
      ],
    });
    await write({
      stages: [{ id: "schedule", description: null, first_value: true }],
      journeys: [{ id: "reader", visits: reader.visits }],
    });
    const result = await list();
    expect(result.stages).toHaveLength(2);
    expect(result.stages).toEqual(expect.arrayContaining([shelf, { ...sessionStage, first_value: true }]));
    expect(result.journeys).toHaveLength(2);
    expect(result.journeys).toEqual(expect.arrayContaining([host, { ...reader, description: "After school" }]));
    await write({ journeys: [{ id: "reader", description: null }] });
    expect((await list()).journeys).toContainEqual(reader);
  });

  it("resolves a variant added to the new case of a repointed stage in the same call", async () => {
    await write(library);
    const visit = { id: "listen", stage: "schedule", variant: "audio", start: "self", end: true };
    await write({
      dimensions: [{ id: "format", name: "Format", values: [{ id: "spoken", label: "Spoken" }] }],
      use_cases: [
        { ...circleCase("browse", "Browse books"), variants: [{ id: "audio", title: "Audiobooks", when: { format: ["spoken"] } }] },
      ],
      stages: [{ id: "schedule", use_case: "browse" }],
      journeys: [{ id: "reader", visits: [visit] }],
    });
    expect((await list()).journeys).toContainEqual({ id: "reader", visits: [visit] });
    expect(await getUseCase(fx.store, { id: "view-session" })).not.toHaveProperty("journeys");
  });

  it("counts implicit sequence edges for a merge and permits a loop to the same visit", async () => {
    const journey: Journey = {
      id: "reader",
      visits: [
        {
          id: "open",
          stage: "schedule",
          start: "self",
          next: [
            { to: "books", kind: "sequence" },
            { to: "hosts", kind: "sequence" },
          ],
        },
        { id: "books", stage: "schedule", next: [{ to: "plan", kind: "merge" }] },
        { id: "hosts", stage: "schedule" },
        { id: "plan", stage: "schedule", end: true, next: [{ to: "plan", kind: "loop" }] },
      ],
    };
    await write({ ...library, use_cases: [{ ...circleCase(), cross_cutting: true }], journeys: [journey] });
    expect((await list()).journeys).toEqual([journey]);
  });

  it("allows an edit to leave an untouched meeting and stage branch dangling", async () => {
    const invitation: Journey = {
      id: "reader",
      visits: [
        {
          id: "invite",
          stage: "schedule",
          start: "self",
          end: true,
          meets: [{ journey: "host", visit: "read", kind: "invitation" }],
        },
      ],
    };
    const stage = { ...sessionStage, branch: "no-time" };
    await write({
      ...library,
      personas: [...library.personas, { id: "volunteer", name: "Volunteer" }],
      use_cases: [{ ...circleCase(), branches: [noTime] }],
      stages: [stage],
      journeys: [invitation, host],
    });
    const edited = { id: "host", visits: [{ id: "later", stage: "schedule", start: "self", end: true }] };
    await write({ journeys: [edited] });
    await write({ use_cases: [{ id: "view-session", branches: [] }] });
    const read = await list();
    expect(read.stages).toEqual([stage]);
    expect(read.journeys).toEqual(expect.arrayContaining([invitation, edited]));
    expect((await fx.store.readUseCase("view-session")).branches).toEqual([]);
  });

  it("accepts unfinished paths and contradictory meeting order", async () => {
    const unfinished: Journey = {
      id: "reader",
      visits: [
        {
          id: "ask",
          stage: "schedule",
          start: "self",
          next: [{ to: "ask", kind: "loop" }],
          meets: [{ journey: "host", visit: "reply", kind: "request" }],
        },
        { id: "leave", stage: "schedule", end: true },
      ],
    };
    const reply: Journey = {
      id: "host",
      visits: [
        { id: "reply", stage: "schedule", start: "handoff", end: true, meets: [{ journey: "reader", visit: "ask", kind: "answer" }] },
      ],
    };
    await write({ ...library, journeys: [unfinished, reply] });
    expect((await list()).journeys).toEqual(expect.arrayContaining([unfinished, reply]));
  });

  describe("delete_entity", () => {
    const remove = (kind: "stage" | "journey", name: string, force = false) =>
      deleteEntity(fx.store, { kind: kind as DeleteEntityInput["kind"], name, force });

    it("deletes individual journey files and releases a stage only after its last visit is gone", async () => {
      await write(library);
      await remove("journey", "reader");
      await expect(stat(file("journeys/reader.json"))).rejects.toMatchObject({ code: "ENOENT" });
      expect((await list()).journeys).toEqual([host]);
      await expect(remove("stage", "schedule")).rejects.toMatchObject({ code: "conflict" });
      await remove("journey", "host");
      await remove("stage", "schedule");
      expect(await list()).toMatchObject({ stages: [], journeys: [] });
    });

    it("deletes an unreadable journey by its filename", async () => {
      await write(library);
      const path = file("journeys/reader.json");
      await writeFile(path, "{ not JSON");
      await remove("journey", "reader");
      await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await list()).journeys).toEqual([host]);
    });

    it("names the visited stage and both journeys, then force leaves their visits intact", async () => {
      await write(library);
      const refused = remove("stage", "schedule");
      for (const id of ["schedule", "reader", "host"]) {
        await expect(refused).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining(id) });
      }
      expect((await list()).stages).toEqual([sessionStage]);
      await remove("stage", "schedule", true);
      const read = await list();
      expect(read.stages).toEqual([]);
      expect(read.journeys).toEqual(expect.arrayContaining([reader, host]));
    });

    it("names the stages and journeys on case delete, then force removes only the case", async () => {
      const second = { ...sessionStage, id: "agenda" };
      const agenda = { id: "host", visits: [{ id: "plan", stage: "agenda", start: "self", end: true }] };
      await write({ ...library, stages: [sessionStage, second], journeys: [reader, agenda] });
      const target = { kind: "use_case", name: "view-session" } as const;
      const refused = deleteEntity(fx.store, target);
      for (const id of ["schedule", "agenda", "reader", "host"]) {
        await expect(refused).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining(id) });
      }
      expect(await fx.store.listUseCaseIds()).toContain("view-session");
      await deleteEntity(fx.store, { ...target, force: true });
      expect(await fx.store.listUseCaseIds()).not.toContain("view-session");
      const read = await list();
      expect(read.stages).toEqual(expect.arrayContaining([sessionStage, second]));
      expect(read.journeys).toEqual(expect.arrayContaining([reader, agenda]));
    });

    it("protects a case named even by an unvisited stage", async () => {
      await write({ use_cases: [circleCase()], stages: [sessionStage] });
      await expect(deleteEntity(fx.store, { kind: "use_case", name: "view-session" })).rejects.toMatchObject({
        code: "conflict",
        message: expect.stringContaining("schedule"),
      });
    });

    it("protects a persona referenced only by its journey and keeps the journey on force", async () => {
      await write(library);
      const target = { kind: "persona", name: "reader" } as const;
      const ids = async () => (await fx.store.readPersonaPool()).personas.map((p) => p.id);
      await expect(deleteEntity(fx.store, target)).rejects.toMatchObject({ code: "conflict" });
      expect(await ids()).toContain("reader");
      await deleteEntity(fx.store, { ...target, force: true });
      expect(await ids()).not.toContain("reader");
      expect((await list()).journeys).toContainEqual(reader);
      const session = await getUseCase(fx.store, { id: "view-session" });
      expect(session.journeys).toContainEqual({ persona: "reader", visit: "read", stage: "schedule" });
    });
  });

  it("reads missing files as empty with journeys requested", async () => {
    expect(await list()).toMatchObject({ stages: [], journeys: [] });
    await write({ stages: [sessionStage], use_cases: [circleCase()] });
    expect(await list()).toMatchObject({ stages: [sessionStage], journeys: [] });
  });

  it("writes the shared stages document and one bare journey per persona as two-space JSON with a final newline", async () => {
    await write(library);
    const files: [string, unknown][] = [
      ["stages.json", { stages: [sessionStage] }],
      ["journeys/reader.json", reader],
      ["journeys/host.json", host],
    ];
    for (const [path, expected] of files) {
      const text = await readFile(file(path), "utf8");
      const parsed: unknown = JSON.parse(text);
      expect(parsed).toEqual(expected);
      expect(text).toBe(`${JSON.stringify(parsed, null, 2)}\n`);
    }
  });

  it.each([
    { path: "journeys/reader.json", issue: "invalid JSON", broken: "{ not JSON" },
    { path: "journeys/reader.json", issue: "a mismatched journey id", broken: JSON.stringify(circleJourney("guest")) },
    { path: "stages.json", issue: "invalid JSON", broken: "{ not JSON" },
  ])("skips $path with $issue and refuses to overwrite it", async ({ path, broken }) => {
    await write({ ...library, personas: [...library.personas, { id: "guest", name: "Guest" }], journeys: [host] });
    await writeFile(file(path), broken);
    const read = await list();
    const target = path === "stages.json" ? "stages" : "journey:reader";
    expect(read.journeys).toEqual([host]);
    expect(read.stages).toEqual(path === "stages.json" ? [] : [sessionStage]);
    expect(read.warnings ?? []).toContainEqual(expect.objectContaining({ kind: "invalid_file", target }));
    const patch = path === "stages.json" ? { stages: [sessionStage] } : { journeys: [reader] };
    await expect(write(patch)).rejects.toMatchObject({
      code: "invalid_state",
      message: expect.stringContaining(`usecases/${path}`),
    });
    expect(await readFile(file(path), "utf8")).toBe(broken);
  });

  describe("a hand-edited journey with duplicate visit ids", () => {
    const path = "journeys/reader.json";
    const edited = JSON.stringify({
      id: "reader",
      visits: [
        { id: "read", stage: "schedule", start: "self" },
        { id: "read", stage: "schedule", end: true },
      ],
    } satisfies Journey);

    beforeEach(async () => {
      await write(library);
      await writeFile(file(path), edited);
    });

    it("lists the other journey and warns about the skipped file", async () => {
      const read = await list();
      expect(read.journeys).toEqual([host]);
      expect(read.warnings ?? []).toContainEqual(expect.objectContaining({ kind: "invalid_file", target: "journey:reader" }));
    });

    it("refuses a valid replacement and leaves the file unchanged", async () => {
      await expect(write({ journeys: [reader] })).rejects.toMatchObject({
        code: "invalid_state",
        message: expect.stringContaining(`usecases/${path}`),
      });
      expect(await readFile(file(path), "utf8")).toBe(edited);
    });
  });

  it.each([
    { entry: { id: "shelf", title: 7 }, target: "stage:shelf" },
    { entry: { title: "At the shelf" }, target: "stage:#0" },
  ])("identifies an unreadable stage as $target", async ({ entry, target }) => {
    await mkdir(file(""), { recursive: true });
    await writeFile(file("stages.json"), JSON.stringify({ stages: [entry] }));
    const read = await list();
    expect(read.stages).toEqual([]);
    expect(read.warnings).toContainEqual(expect.objectContaining({ kind: "invalid_file", target }));
  });

  it.each(["daily", "weekly", "monthly", "seasonal", "once"])("round-trips cross_cutting and frequency %s", async (frequency) => {
    const fields = { cross_cutting: true, frequency };
    await setUseCases(fx.store, { use_cases: [{ ...circleCase(), ...fields }] });
    const store = new FsStore(fx.dir);
    expect(await store.readUseCase("view-session")).toMatchObject(fields);
    expect((await getUseCase(store, { id: "view-session" })).use_case).toMatchObject(fields);
  });

  it("rejects an invalid frequency without overwriting the old one", async () => {
    await setUseCases(fx.store, { use_cases: [{ ...circleCase(), frequency: "weekly" }] });
    await expect(setUseCases(fx.store, { use_cases: [{ id: "view-session", frequency: "hourly" }] })).rejects.toMatchObject({
      code: "validation_failed",
    });
    expect((await fx.store.readUseCase("view-session")).frequency).toBe("weekly");
  });

  it("keeps the existing responses for a project without journeys", async () => {
    const session = circleCase();
    const written = await setUseCases(fx.store, { use_cases: [session] });
    expect(written).toMatchObject({ use_cases: { created: 1, updated: 0 }, warnings: [] });
    expect(written).not.toHaveProperty("stages");
    expect(written).not.toHaveProperty("journeys");
    expect(await listUseCases(fx.store, {})).toEqual({
      total: 1,
      use_cases: [{ id: "view-session", title: "View a session", status: "draft", steps: 1 }],
      counts: { use_cases: 1, personas: 0, dimensions: 0, data_objects: 0 },
      facets: { status: { draft: 1 }, persona: {}, group: {}, tag: {} },
    });
    expect(await getUseCase(fx.store, { id: session.id })).toEqual({
      use_case: { ...session, status: "draft", personas: [], constellations: [] },
      personas: [],
      dimensions: [],
      data_objects: [],
      screens: [],
      warnings: [],
    });
  });

  it("keeps all 50 journeys written in parallel through one store", async () => {
    const entries = Array.from({ length: 50 }, (_, i) => circleJourney(`reader-${i}`));
    await write({
      personas: entries.map(({ id }) => ({ id, name: id })),
      use_cases: [circleCase()],
      stages: [sessionStage],
    });
    const results = await Promise.allSettled(entries.map((journey) => write({ journeys: [journey] })));
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    const read = await list();
    expect(read.journeys).toHaveLength(50);
    expect(read.journeys).toEqual(expect.arrayContaining(entries));
  });
});
