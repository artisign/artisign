import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Visit } from "../usecases/journey-schema.js";
import { deleteEntity } from "./lifecycle.js";
import { circleCase, circleJourney, sessionStage, setupProject, type JourneyWrite, type ProjectFixture } from "./test-fixtures.js";
import { getUseCase, setUseCases } from "./usecases.js";

const first = { id: "open", stage: "schedule", start: "self" } satisfies Visit;
const last = { id: "read", stage: "schedule", end: true };
const meeting = { journey: "host", visit: "read", kind: "request" } as const;

describe("set_use_cases — journey and stage validation (Journeys §5)", () => {
  let fx: ProjectFixture;
  const write = (input: JourneyWrite) => setUseCases(fx.store, input);
  const invalid = (problem: string) => ({
    code: "validation_failed",
    message: `nothing written — ${problem}`,
  });

  beforeEach(async () => {
    fx = await setupProject();
  });
  afterEach(() => fx.cleanup());

  const stageErrors: [string, Record<string, unknown>, string][] = [
    ["shape", { title: 7 }, ".title: Invalid input: expected string, received number"],
    ["unknown case", { use_case: "reserve" }, '.use_case: use case "reserve" does not exist'],
    ["unknown branch", { use_case: "view-session", branch: "full" }, '.branch: use case "view-session" has no branch "full"'],
    ["branch alone", { branch: "full" }, ".branch: branch needs use_case"],
  ];

  it.each(stageErrors)("rejects a stage with %s", async (_rule, fields, problem) => {
    await expect(
      write({
        use_cases: [circleCase()],
        stages: [sessionStage, { id: "booking", title: "Book a seat", ...fields }],
      }),
    ).rejects.toMatchObject(invalid(`stages[1] (booking)${problem}`));
  });

  describe("journeys", () => {
    beforeEach(async () => {
      await write({
        personas: [
          { id: "reader", name: "Reader" },
          { id: "host", name: "Host" },
          { id: "guest", name: "Guest" },
        ],
        use_cases: [circleCase()],
        stages: [sessionStage],
        journeys: [circleJourney("host")],
      });
    });

    const visitErrors: [string, Visit[], string][] = [
      ["invalid visit id", [first, { ...last, id: "Bad ID" }], ".visits.1.id: must be lowercase kebab-case (a-z, 0-9, -)"],
      ["duplicate visit", [first, { ...last, id: "open" }], ".visits.open: duplicate visit id"],
      ["unknown stage", [first, { ...last, stage: "shelf" }], '.visits.read.stage: stage "shelf" does not exist'],
      ["unknown variant", [first, { ...last, variant: "audio" }], '.visits.read.variant: use case "view-session" has no variant "audio"'],
      ["no start", [last], ".visits: no visit has start"],
      ["no end", [{ ...first, next: [{ to: "open", kind: "loop" }] }], ".visits: no visit has end"],
      [
        "last visit without end or next",
        [
          { ...first, end: true },
          { id: "again", stage: "schedule" },
        ],
        ".visits.again: the last visit needs end or next",
      ],
      [
        "unknown target",
        [
          {
            ...first,
            next: [
              { to: "read", kind: "sequence" },
              { to: "leave", kind: "wait" },
            ],
          },
          last,
        ],
        '.visits.open.next[1].to: visit "leave" does not exist in this journey',
      ],
      [
        "forward loop",
        [{ ...first, next: [{ to: "read", kind: "loop" }] }, last],
        ".visits.open.next[0].to: a loop goes to this or an earlier visit",
      ],
      [
        "repeated target",
        [
          {
            ...first,
            next: [
              { to: "read", kind: "sequence" },
              { to: "read", kind: "wait" },
            ],
          },
          last,
        ],
        '.visits.open.next[1].to: "read" is already a target',
      ],
      [
        "merge without another incoming transition",
        [{ ...first, next: [{ to: "read", kind: "merge" }] }, last],
        '.visits.open.next[0].to: nothing else leads to "read", so there is nothing to merge',
      ],
      [
        "merge when the preceding visit ends without a successor",
        [
          { ...first, next: [{ to: "read", kind: "merge" }] },
          { id: "leave", stage: "schedule", end: true },
          last,
        ],
        '.visits.open.next[0].to: nothing else leads to "read", so there is nothing to merge',
      ],
      [
        "merge with only a loop as the other incoming transition",
        [
          { ...first, next: [{ to: "read", kind: "merge" }] },
          { ...last, next: [{ to: "read", kind: "loop" }] },
        ],
        '.visits.open.next[0].to: nothing else leads to "read", so there is nothing to merge',
      ],
      [
        "unknown journey",
        [{ ...first, meets: [{ ...meeting, journey: "guest" }] }, last],
        '.visits.open.meets[0]: visit "guest/read" does not exist',
      ],
      [
        "unknown counterpart visit",
        [{ ...first, meets: [meeting, { ...meeting, visit: "invite" }] }, last],
        '.visits.open.meets[1]: visit "host/invite" does not exist',
      ],
      [
        "meeting with own journey",
        [{ ...first, meets: [{ ...meeting, journey: "reader" }] }, last],
        ".visits.open.meets[0].journey: a meeting needs another persona",
      ],
    ];

    it.each(visitErrors)("rejects %s", async (_rule, visits, problem) => {
      await expect(write({ journeys: [{ id: "reader", visits }] })).rejects.toMatchObject(invalid(`journeys[0] (reader)${problem}`));
    });

    it("rejects duplicate stage and journey ids in one call and applies neither patch", async () => {
      await expect(
        write({
          stages: [{ id: "schedule", title: "Morning" }, { id: "schedule", title: "Evening" }],
          journeys: [{ id: "host", description: "Morning" }, { id: "host", description: "Evening" }],
        }),
      ).rejects.toMatchObject({
        code: "validation_failed",
        message: expect.stringMatching(/^nothing written — stages\[[01]\] \(schedule\).*; journeys\[[01]\] \(host\)/),
      });
      expect(await fx.store.readStages()).toEqual([sessionStage]);
      expect(await fx.store.readJourney("host")).toEqual(circleJourney("host"));
    });

    const full = {
      id: "full",
      title: "Session full",
      when: [{ subject: "system", property: "full", value: true }],
      steps: [{ id: "notice", actor: "system", action: "Shows the waiting list" }],
    };
    const audio = { id: "audio", title: "Listen", when: { format: ["spoken"] } };
    const listen = { id: "host", visits: [{ ...last, start: "self", variant: "audio" }] };
    const badTitle = ".title: Invalid input: expected string, received number";

    it.each([
      {
        rule: "skips a rejected case's old branches",
        input: {
          use_cases: [{ id: "view-session", branches: [full], title: 7 }],
          stages: [{ id: "schedule", branch: "full" }],
        },
        problem: `use_cases[0] (view-session)${badTitle}`,
      },
      {
        rule: "skips a rejected stage's old case",
        input: {
          use_cases: [{ ...circleCase("browse", "Browse books"), variants: [audio] }],
          stages: [{ id: "schedule", use_case: "browse", title: 7 }],
          journeys: [listen],
        },
        problem: `stages[0] (schedule)${badTitle}`,
      },
      {
        rule: "checks untouched stages and cases",
        input: { stages: [{ id: "shelf", title: 7 }], journeys: [listen] },
        problem: `stages[0] (shelf)${badTitle}; journeys[0] (host).visits.read.variant: use case "view-session" has no variant "audio"`,
      },
    ])("$rule and writes nothing", async ({ input, problem }) => {
      const stored = () => Promise.all([fx.store.readUseCases(), fx.store.readStages(), fx.store.readJourneys()]);
      const before = await stored();
      const result = await write(input).catch((error: unknown) => error);
      expect(await stored()).toEqual(before);
      expect(result, result instanceof Error ? result.message : undefined).toMatchObject(invalid(problem));
    });

    it("rejects a journey for an unknown persona", async () => {
      await expect(write({ journeys: [circleJourney("reader"), circleJourney("visitor")] })).rejects.toMatchObject(
        invalid('journeys[1] (visitor).id: persona "visitor" does not exist'),
      );
    });

    it("names the visit by id for a shape error inside a valid visit id", async () => {
      await expect(write({ journeys: [{ id: "reader", visits: [first, { ...last, note: 7 }] }] })).rejects.toMatchObject(
        invalid("journeys[0] (reader).visits.read.note: Invalid input: expected string, received number"),
      );
    });

    const missingCase = '.stage: stage "schedule" names use case "view-session", which does not exist';

    it.each([
      { visits: circleJourney("reader").visits },
      { visits: [{ ...first, id: "start" }, last] },
    ])("reports one problem per visit after forced case deletion (count $visits.length)", async ({ visits }) => {
      await deleteEntity(fx.store, { kind: "use_case", name: "view-session", force: true });
      const problems = visits.map(({ id }) => `journeys[0] (reader).visits.${id}${missingCase}`);
      await expect(write({ journeys: [{ id: "reader", visits }] })).rejects.toMatchObject(invalid(problems.join("; ")));
      await expect(stat(join(fx.dir, "usecases/journeys/reader.json"))).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("accepts a journey when the same call repoints its stage after a forced case deletion", async () => {
      await deleteEntity(fx.store, { kind: "use_case", name: "view-session", force: true });
      await write({
        use_cases: [circleCase("plan", "Plan a session")],
        stages: [{ id: "schedule", use_case: "plan" }],
        journeys: [circleJourney("reader")],
      });
      expect((await getUseCase(fx.store, { id: "plan" })).journeys).toContainEqual({ persona: "reader", visit: "read", stage: "schedule" });
    });

    it("reports the stage first, then both journeys in submission order", async () => {
      await deleteEntity(fx.store, { kind: "use_case", name: "view-session", force: true });
      await expect(write({ journeys: [circleJourney("reader"), circleJourney("guest")], stages: [sessionStage] })).rejects.toMatchObject(
        invalid(
          'stages[0] (schedule).use_case: use case "view-session" does not exist; ' +
            `journeys[0] (reader).visits.read${missingCase}; journeys[1] (guest).visits.read${missingCase}`,
        ),
      );
    });

    it.each(["sequence", "alternative", "wait", "merge"] as const)("rejects %s pointing backwards or to itself", async (kind) => {
      // Both candidate targets already have another incoming transition.
      for (const to of ["choose", "read"]) {
        const visits: Visit[] = [
          {
            ...first,
            next: [
              { to: "choose", kind: "sequence" },
              { to: "read", kind: "sequence" },
            ],
          },
          { id: "choose", stage: "schedule" },
          { ...last, next: [{ to, kind }] },
        ];
        await expect(write({ journeys: [{ id: "reader", visits }] })).rejects.toMatchObject(
          invalid(`journeys[0] (reader).visits.read.next[0].to: "${kind}" goes to a later visit; use loop to go back`),
        );
      }
    });

    it("checks a meeting against the replacement visits in the same call", async () => {
      const path = join(fx.dir, "usecases/journeys/host.json");
      const before = await readFile(path, "utf8");
      await expect(
        write({
          journeys: [
            { id: "reader", visits: [{ ...first, meets: [meeting] }, last] },
            { id: "host", visits: [{ ...first, end: true }] },
          ],
        }),
      ).rejects.toMatchObject(invalid('journeys[0] (reader).visits.open.meets[0]: visit "host/read" does not exist'));
      expect(await readFile(path, "utf8")).toBe(before);
    });
  });

  it.each([10, 13])("reports at most ten of %i problems in one journey and counts the rest", async (count) => {
    const visits = Array.from({ length: count }, (_, i) => ({
      id: `stop-${i}`,
      stage: `shelf-${i}`,
      ...(i === 0 ? { start: "self" } : {}),
      end: i === count - 1,
    }));
    const problems = visits.map(({ id, stage }) => `journeys[0] (reader).visits.${id}.stage: stage "${stage}" does not exist`);
    const suffix = count > 10 ? ` (+${count - 10} more)` : "";
    await expect(
      write({
        personas: [{ id: "reader", name: "Reader" }],
        journeys: [{ id: "reader", visits }],
      }),
    ).rejects.toMatchObject(invalid(problems.slice(0, 10).join("; ") + suffix));
  });

  it("writes none of the project files when only the last journey is invalid", async () => {
    await expect(
      write({
        personas: [
          { id: "reader", name: "Reader" },
          { id: "host", name: "Host" },
        ],
        use_cases: [circleCase()],
        stages: [sessionStage],
        journeys: [circleJourney("host"), { id: "reader", visits: [last] }],
      }),
    ).rejects.toMatchObject(invalid("journeys[1] (reader).visits: no visit has start"));
    for (const path of ["personas.json", "cases/view-session.json", "stages.json", "journeys/host.json", "journeys/reader.json"]) {
      await expect(stat(join(fx.dir, "usecases", path))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });
});
