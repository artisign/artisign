import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Visit } from "../usecases/journey-schema.js";
import { deleteEntity } from "./lifecycle.js";
import { circleCase, circleJourney, sessionStage, setupProject, type JourneyWrite, type ProjectFixture } from "./test-fixtures.js";
import type { Warning } from "./types.js";
import { listUseCases, setUseCases } from "./usecases.js";

const open = { id: "open", stage: "schedule", start: "self" } satisfies Visit;
const read = { id: "read", stage: "schedule", end: true };
const request = { journey: "host", visit: "read", kind: "request" } as const;
const reader = { id: "reader", visits: [{ ...open, meets: [request] }, read] };
const host = circleJourney("host");

function warnings(result: Record<string, unknown>, kind: Warning["kind"]) {
  return ((result.warnings ?? []) as Warning[]).filter((warning) => warning.kind === kind);
}

describe("journey references (Journeys 1.0.2)", () => {
  let fx: ProjectFixture;
  const write = (input: JourneyWrite) => setUseCases(fx.store, input);
  const list = () => listUseCases(fx.store, { include: ["journeys"] });
  const breakFile = (path: string) => writeFile(join(fx.dir, "usecases", path), "{ not JSON");

  beforeEach(async () => {
    fx = await setupProject();
    await write({
      personas: [
        { id: "reader", name: "Reader" },
        { id: "host", name: "Host" },
        { id: "guest", name: "Guest" },
      ],
      use_cases: [circleCase()],
      stages: [sessionStage],
    });
  });
  afterEach(() => fx.cleanup());

  it("keeps stage and journey references to an unreadable case on write and read", async () => {
    await breakFile("cases/view-session.json");
    const stage = { ...sessionStage, title: "Today's sessions" };
    await write({ stages: [stage], journeys: [host] });
    const stored = await list();
    expect(stored.stages).toEqual([stage]);
    expect(stored.journeys).toEqual([host]);
    expect(warnings(stored, "invalid_file")).toMatchObject([{ target: "use_case:view-session" }]);
    expect(warnings(stored, "dangling_reference")).toEqual([]);
  });

  it("keeps a meeting with an unreadable journey and warns instead of rejecting the write", async () => {
    await write({ journeys: [host] });
    await breakFile("journeys/host.json");
    const result = await write({ journeys: [reader] });
    expect(warnings(result, "invalid_file")).toContainEqual(expect.objectContaining({ target: "journey:host" }));
    const stored = await list();
    expect(stored.journeys).toEqual([reader]);
    expect(warnings(stored, "dangling_reference")).toEqual([]);
  });

  it("still checks a second meeting with a missing journey when the first is unreadable", async () => {
    await write({ journeys: [host] });
    await breakFile("journeys/host.json");
    const meets = [request, { ...request, journey: "guest" }];
    await expect(write({ journeys: [{ id: "reader", visits: [{ ...open, meets }, read] }] })).rejects.toMatchObject({
      code: "validation_failed",
      message: 'nothing written — journeys[0] (reader).visits.open.meets[1]: visit "guest/read" does not exist',
    });
  });

  describe("next: []", () => {
    it("does not satisfy the last visit's need for end or next", async () => {
      const visits = [{ ...open, end: true }, { id: "again", stage: "schedule", next: [] }];
      await expect(write({ journeys: [{ id: "reader", visits }] })).rejects.toMatchObject({
        code: "validation_failed",
        message: "nothing written — journeys[0] (reader).visits.again: the last visit needs end or next",
      });
    });

    it("supplies the implicit sequence into a merge", async () => {
      const visits: Visit[] = [
        { ...open, next: [{ to: "books", kind: "sequence" }, { to: "hosts", kind: "sequence" }] },
        { id: "books", stage: "schedule", next: [{ to: "read", kind: "merge" }] },
        { id: "hosts", stage: "schedule", next: [] },
        read,
      ];
      await write({ journeys: [{ id: "reader", visits }] });
      expect((await list()).journeys).toContainEqual(expect.objectContaining({ id: "reader" }));
    });
  });

  describe("forced deletes", () => {
    it.each([
      { contents: "{ not JSON", target: "stages" },
      { contents: JSON.stringify({ stages: [{ ...sessionStage, title: 7 }] }), target: "stage:schedule" },
    ])("reports $target on case deletion when the stage cannot be checked", async ({ contents, target }) => {
      await writeFile(join(fx.dir, "usecases/stages.json"), contents);
      const result = await deleteEntity(fx.store, { kind: "use_case", name: "view-session", force: true });
      expect(warnings(result, "invalid_file")).toMatchObject([{ target }]);
    });

    it.each([
      { kind: "use_case", name: "view-session" },
      { kind: "stage", name: "schedule" },
    ] as const)("reports every unreadable journey on $kind deletion", async ({ kind, name }) => {
      await write({ journeys: [reader, host] });
      await breakFile("journeys/reader.json");
      await breakFile("journeys/host.json");
      const result = await deleteEntity(fx.store, { kind, name, force: true });
      expect(warnings(result, "invalid_file").map((w) => w.target).sort()).toEqual(["journey:host", "journey:reader"]);
    });
  });

  it("deletes a journey without force and warns once per referring journey, even for repeated meetings", async () => {
    const guest = { id: "guest", visits: [{ ...open, meets: [request] }, { ...read, meets: [request] }] };
    const librarian = circleJourney("librarian");
    await write({ personas: [{ id: "librarian", name: "Librarian" }], journeys: [reader, host, guest, librarian] });
    const result = await deleteEntity(fx.store, { kind: "journey", name: "host" });
    expect(warnings(result, "dangling_reference")).toHaveLength(2);
    const stored = await list();
    expect(stored.journeys).toHaveLength(3);
    expect(stored.journeys).toEqual(expect.arrayContaining([reader, guest, librarian]));
  });

  it("reports another unreadable journey when deleting a journey", async () => {
    await write({ journeys: [reader, host] });
    await breakFile("journeys/reader.json");
    const result = await deleteEntity(fx.store, { kind: "journey", name: "host" });
    expect(warnings(result, "invalid_file")).toMatchObject([{ target: "journey:reader" }]);
    expect((await list()).journeys).toEqual([]);
  });

  describe("list_use_cases with journeys", () => {
    // Section 5 fixes the field path and the text after it. There is no call index on a stored entry.
    const expectBroken = async (expected: Record<string, string>) => {
      expect(warnings(await listUseCases(fx.store, {}), "dangling_reference")).toEqual([]);
      const broken = warnings(await list(), "dangling_reference");
      expect(broken.map((w) => w.target).sort()).toEqual(Object.keys(expected).sort());
      for (const [target, problem] of Object.entries(expected)) {
        const { message } = broken.find((w) => w.target === target)!;
        expect(message).not.toMatch(/(?:journeys|stages)\[\d+\]/);
        expect(message.slice(-problem.length)).toBe(problem);
      }
    };

    it.each([
      { path: "stages.json", contents: "{ not JSON", target: "stages" },
      { path: "personas.json", contents: JSON.stringify({ dimensions: [], personas: [{ id: "host", name: 7 }] }), target: "persona:host" },
    ])("keeps the journey without a missing reference when $target cannot be read", async ({ path, contents, target }) => {
      await write({ journeys: [host] });
      await writeFile(join(fx.dir, "usecases", path), contents);
      const stored = await list();
      expect(stored.journeys).toEqual([host]);
      expect(warnings(stored, "invalid_file")).toMatchObject([{ target }]);
      expect(warnings(stored, "dangling_reference")).toEqual([]);
    });

    it.each([
      { kind: "persona", name: "reader", problem: 'id: persona "reader" does not exist' },
      { kind: "stage", name: "schedule", problem: 'visits.read.stage: stage "schedule" does not exist' },
    ] as const)("reports a deleted $kind on its journey", async ({ kind, name, problem }) => {
      await write({ journeys: [circleJourney("reader")] });
      await deleteEntity(fx.store, { kind, name, force: true });
      await expectBroken({ "journey:reader": problem });
    });

    it("reports a deleted use case on an unvisited stage", async () => {
      await deleteEntity(fx.store, { kind: "use_case", name: "view-session", force: true });
      await expectBroken({ "stage:schedule": 'use_case: use case "view-session" does not exist' });
    });

    it("reports the missing case on both the stage and the journey that visits it", async () => {
      await write({ journeys: [circleJourney("reader")] });
      await deleteEntity(fx.store, { kind: "use_case", name: "view-session", force: true });
      await expectBroken({
        "stage:schedule": 'use_case: use case "view-session" does not exist',
        "journey:reader": 'visits.read.stage: stage "schedule" names use case "view-session", which does not exist',
      });
    });

    it("reports a removed branch on its stage", async () => {
      const full = {
        id: "full", title: "Session full",
        when: [{ subject: "system", property: "full", value: true }],
        steps: [{ id: "notice", actor: "system", action: "Shows the waiting list" }],
      };
      await write({ use_cases: [{ id: "view-session", branches: [full] }], stages: [{ id: "schedule", branch: "full" }] });
      await write({ use_cases: [{ id: "view-session", branches: [] }] });
      await expectBroken({ "stage:schedule": 'branch: use case "view-session" has no branch "full"' });
    });

    it("reports a removed variant on its visit", async () => {
      const audio = { id: "audio", title: "Listen", when: { format: ["spoken"] } };
      await write({
        dimensions: [{ id: "format", name: "Format", values: [{ id: "spoken", label: "Spoken" }] }],
        use_cases: [{ id: "view-session", variants: [audio] }],
        journeys: [{ id: "reader", visits: [{ ...open, variant: "audio" }, read] }],
      });
      await write({ use_cases: [{ id: "view-session", variants: [] }] });
      await expectBroken({ "journey:reader": 'visits.open.variant: use case "view-session" has no variant "audio"' });
    });

    it.each(["journey", "visit"])("reports a meeting after its counterpart %s is removed", async (removed) => {
      await write({ journeys: [reader, host] });
      if (removed === "journey") await deleteEntity(fx.store, { kind: "journey", name: "host" });
      else await write({ journeys: [{ id: "host", visits: [{ ...open, end: true }] }] });
      await expectBroken({ "journey:reader": 'visits.open.meets[0]: visit "host/read" does not exist' });
    });

    it("reports just one warning for a journey with two visits to a deleted stage", async () => {
      await write({ journeys: [{ id: "reader", visits: [open, read] }] });
      await deleteEntity(fx.store, { kind: "stage", name: "schedule", force: true });
      expect(warnings(await list(), "dangling_reference")).toMatchObject([{ target: "journey:reader" }]);
    });

    it("caps broken references at ten distinct entries", async () => {
      const stages = Array.from({ length: 10 }, (_, i) => ({ ...sessionStage, id: `session-${i}` }));
      await write({ stages });
      await deleteEntity(fx.store, { kind: "use_case", name: "view-session", force: true });
      const targets = warnings(await list(), "dangling_reference").map((w) => w.target);
      expect(targets).toHaveLength(10);
      expect(new Set(targets).size).toBe(10);
      expect([sessionStage, ...stages].map((s) => `stage:${s.id}`)).toEqual(expect.arrayContaining(targets));
    });
  });
});
