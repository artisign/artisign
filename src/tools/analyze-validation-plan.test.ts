import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FsStore } from "../store/index.js";
import type { Journey } from "../usecases/journey-schema.js";
import { analyze } from "./analyze.js";
import {
  analysisCase,
  analysisStep,
  answerCase,
  estimateTokens,
  numberedIds,
  readValidationPlan,
  setupProject,
  specPart,
  writeAnalysisPlan,
  writeInvalidCases,
  type PlanPage,
  type ProjectFixture,
  type ValidationWrite,
} from "./test-fixtures.js";
import type { Warning } from "./types.js";
import { setUseCases } from "./usecases.js";

const html = '<main id="root">\n  <button id="join">Join</button>\n</main>\n';
const state = [{ subject: "system", property: "online", value: true }];
const preconditions = {
  state,
  constellations: ["west"],
  inputs: [{ object: "invitation", example: { book: "Emma" } }],
};
const expected = {
  outcome: "The host receives an answer",
  outputs: [{ object: "reply", example: { attending: true } }],
};
const scope = "use_case:answer";
const ids = (plan: PlanPage) => plan.segments.flatMap((s) => s.steps.map((step) => step.id));
const spec = expect.stringMatching(/^[0-9a-f]{12}$/);
const open = { id: "use_case:answer/open", actor: "reader", action: "Opens the invitation", spec };
const send = {
  id: "use_case:answer/send",
  actor: "system",
  action: "Sends the answer",
  via: "email",
  spec,
};
const journey: Journey = {
  id: "reader",
  visits: [
    {
      id: "request",
      stage: "respond",
      start: "self",
      next: [
        { to: "retry", kind: "alternative" },
        { to: "decline", kind: "alternative" },
      ],
      meets: [{ journey: "host", visit: "receive", kind: "answer", label: "Reply" }],
    },
    {
      id: "decline",
      stage: "unavailable",
      variant: "guest",
      next: [
        { to: "request", kind: "loop", label: "Ask again" },
        { to: "late", kind: "wait" },
      ],
    },
    { id: "retry", stage: "respond", end: true },
    { id: "late", stage: "late-answer", end: true },
  ],
};

describe("analyze validation_plan", () => {
  let fx: ProjectFixture;
  const plan = (
    ref = scope,
    page?: { cursor?: string; limit?: number },
  ): Promise<PlanPage & { warnings?: Warning[] }> => readValidationPlan(fx.store, ref, page);

  beforeEach(async () => {
    fx = await setupProject();
    await fx.store.writeScreen("invitation", html);
    await writeAnalysisPlan(fx.store, {
      useCases: [answerCase()],
      personas: [{ id: "reader" }, { id: "host" }, { id: "visitor" }],
      dimensions: [{ id: "membership", values: [{ id: "guest", label: "Guest" }] }],
      constellations: [{ id: "west" }],
    });
  });
  afterEach(() => fx.cleanup());

  async function visits() {
    await fx.store.writeStages([
      { id: "respond", title: "Reply", use_case: "answer" },
      { id: "unavailable", title: "Busy", use_case: "answer", branch: "busy" },
      { id: "late-answer", title: "Reply later" },
    ]);
    await fx.store.writeJourney(journey);
    await fx.store.writeJourney({
      id: "host",
      visits: [{ id: "receive", stage: "respond", start: "handoff", end: true }],
    });
  }

  async function breakResult() {
    const dir = join(fx.dir, "usecases/validations");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "answer.json"), "{");
  }

  it("omits warnings for an intact project", async () => {
    expect(await plan()).not.toHaveProperty("warnings");
  });

  it("includes the findings warnings alongside the unreadable result (C32)", async () => {
    await visits();
    await breakResult();
    const result = await plan();
    expect(result.warnings).toMatchObject([{ kind: "invalid_file" }]);

    await writeInvalidCases(fx.dir, ["borrow"]);
    await writeFile(join(fx.dir, "usecases/stages.json"), "{");
    await writeFile(join(fx.dir, "usecases/journeys/host.json"), "{");
    const { warnings } = (await analyze(fx.store, { mode: "findings" })) as { warnings: Warning[] };
    expect(warnings).toHaveLength(3);
    expect(warnings.every((warning) => warning.kind === "invalid_file")).toBe(true);
    const page = await plan();
    expect(page.warnings).toHaveLength(4);
    expect(page.warnings).toEqual(expect.arrayContaining([...warnings, ...result.warnings!]));
    expect(page).not.toHaveProperty("warning_count");
  });

  it("caps plan and result warnings together at ten (C13, C32)", async () => {
    await writeInvalidCases(fx.dir, numberedIds("borrow", 11));
    await breakResult();
    const page = await plan();
    expect(page.warnings).toHaveLength(10);
    expect(page.warnings?.every((warning) => warning.kind === "invalid_file")).toBe(true);
    expect(page).toHaveProperty("warning_count", 12);
  });

  it("lists the main path, including unmapped steps, and hashes HTML exactly as stored", async () => {
    const page = await plan();
    expect(page).toEqual({
      total_steps: 3,
      gaps: [],
      segments: [
        {
          use_case: "answer",
          title: "Answer a reading circle invitation",
          preconditions,
          expect: expected,
          steps: [
            open,
            {
              id: "use_case:answer/accept",
              actor: "reader",
              action: "Accepts",
              note: "One seat",
              screen: "invitation",
              node: { id: "join", tag: "button", text: "Join" },
              data: [{ object: "reply", before: { attending: null }, after: { attending: true } }],
              spec: expect.stringMatching(new RegExp(`^[0-9a-f]{12}-${specPart(html)}$`)),
            },
            send,
          ],
        },
      ],
    });
    expect(await plan()).toEqual(page);
    expect(await readValidationPlan(new FsStore(fx.dir), scope)).toEqual(page);
  });

  it("uses the effective actors, step edits and variant refs even on inherited steps", async () => {
    const page = await plan("use_case:answer#guest");
    expect(page).toMatchObject({
      total_steps: 3,
      gaps: [],
      segments: [
        {
          use_case: "answer",
          variant: "guest",
          preconditions,
          expect: expected,
          steps: [
            { ...open, id: "use_case:answer#guest/open", actor: "visitor" },
            { id: "use_case:answer#guest/ask", actor: "visitor", action: "Requests a seat", spec },
            { ...send, id: "use_case:answer#guest/send" },
          ],
        },
      ],
    });
  });

  it("hashes canonical step JSON recursively, retaining array order and omitting note and change", async () => {
    const data = [
      { object: "session", after: { room: { zone: "west", floor: 1 }, books: ["Solace", "Emma"] } },
      { object: "copy", before: { reserved: true } },
    ];
    const entry = analysisCase({
      id: "host",
      state: [{ subject: "system", property: "online", value: false }],
      steps: [
        analysisStep("invite", {
          actor: "reader",
          action: "Invites",
          via: "email",
          note: "One seat",
          target: { screen: "invitation", node: "join" },
          data,
        }),
      ],
      variants: [
        {
          id: "guest",
          title: "Guest",
          when: { membership: ["guest"] },
          actors: { reader: "visitor" },
          state,
        },
      ],
    });
    const canonical = JSON.stringify({
      action: "Invites",
      actor: "visitor",
      data: [
        {
          after: { books: ["Solace", "Emma"], room: { floor: 1, zone: "west" } },
          object: "session",
        },
        { before: { reserved: true }, object: "copy" },
      ],
      state: [{ property: "online", subject: "system", value: true }],
      target: { node: "join", screen: "invitation" },
      via: "email",
    });
    await fx.store.writeUseCase(entry);
    const page = await plan("use_case:host#guest");
    expect(page.segments[0]!.steps).toMatchObject([
      {
        id: "use_case:host#guest/invite",
        spec: `${specPart(canonical)}-${specPart(html)}`,
        data,
      },
    ]);
  });

  it("hashes when only on the branch's own steps and shares the main steps' specs", async () => {
    const main = (await plan()).segments[0]!.steps;
    const busy = (await plan("use_case:answer/branch:busy")).segments[0]!.steps;
    const canonical = JSON.stringify({
      action: "Declines",
      actor: "reader",
      state: [{ property: "online", subject: "system", value: true }],
      when: [{ property: "busy", subject: "reader", value: true }],
    });
    expect(busy[0]).toEqual(main[0]);
    expect(busy[1]!.spec).toBe(specPart(canonical));
    expect(busy[2]).toEqual(main[2]);
  });

  it("keeps every C7 before/after shape, including missing and empty sides", async () => {
    const before = { seats: 1 };
    const after = { seats: 2 };
    const shapes = [
      { after },
      { before: {}, after },
      { before, after },
      { before },
      { before, after: {} },
      {},
      { before: {}, after: {} },
      { before, after: before },
    ];
    const steps = shapes.map((shape, i) =>
      analysisStep(`check-${i}`, { data: [{ object: "session", ...shape }] }),
    );
    await fx.store.writeUseCase(analysisCase({ id: "check", steps }));
    const page = await plan("use_case:check");
    expect(page.segments[0]!.steps).toHaveLength(shapes.length);
    for (const [i, step] of page.segments[0]!.steps.entries()) {
      expect(step.id).toBe(`use_case:check/check-${i}`);
      expect(step).toHaveProperty("data", [{ object: "session", ...shapes[i] }]);
    }
  });

  it("lists a branch condition without evaluating it and ends without case outputs", async () => {
    const page = await plan("use_case:answer/branch:full");
    expect(page).toMatchObject({
      total_steps: 2,
      gaps: [],
      segments: [
        {
          use_case: "answer",
          branch: "full",
          preconditions: {
            ...preconditions,
            when: [{ subject: "system", property: "seats", value: 0 }],
          },
          steps: [
            open,
            { id: "use_case:answer/wait", actor: "reader", action: "Joins the waiting list", spec },
          ],
        },
      ],
    });
    expect(page.segments[0]).toHaveProperty("expect", { outcome: "On the waiting list" });
  });

  it("uses the rejoin step and the case expectations on a variant branch", async () => {
    const page = await plan("use_case:answer#guest/branch:busy");
    expect(page).toMatchObject({
      total_steps: 3,
      gaps: [],
      segments: [
        {
          use_case: "answer",
          variant: "guest",
          branch: "busy",
          expect: expected,
          preconditions: {
            ...preconditions,
            when: [{ subject: "visitor", property: "busy", value: true }],
          },
          steps: [
            { ...open, id: "use_case:answer#guest/open", actor: "visitor" },
            { id: "use_case:answer#guest/decline", actor: "visitor", action: "Declines", spec },
            { ...send, id: "use_case:answer#guest/send" },
          ],
        },
      ],
    });
  });

  it("walks visits once in authored order, including repeated stages, alternatives and a gap", async () => {
    await visits();
    const page = await plan("journey:reader");
    const main = (await plan()).segments[0]!;
    const busy = (await plan("use_case:answer#guest/branch:busy")).segments[0]!;
    expect(page).toEqual({
      total_steps: 9,
      gaps: ["stage:late-answer"],
      segments: [
        {
          ...main,
          visit: "request",
          stage: "respond",
          next: journey.visits[0]!.next,
          meets: journey.visits[0]!.meets,
        },
        { ...busy, visit: "decline", stage: "unavailable", next: journey.visits[1]!.next },
        { ...main, visit: "retry", stage: "respond" },
      ],
    });
    expect(await readValidationPlan(new FsStore(fx.dir), "journey:reader")).toEqual(page);
  });

  it("skips an unreadable case but keeps other visits and both real gaps (C32)", async () => {
    await writeInvalidCases(fx.dir, ["reserve"]);
    await fx.store.writeStages([
      { id: "respond", title: "Reply", use_case: "answer" },
      { id: "seat", title: "Reserve a seat", use_case: "reserve" },
      { id: "book", title: "Borrow a book", use_case: "borrow" },
      { id: "late-answer", title: "Reply later" },
    ]);
    await fx.store.writeJourney({
      id: "reader",
      visits: [
        { id: "first", stage: "respond", start: "self" },
        { id: "reserve-seat", stage: "seat" },
        { id: "borrow-book", stage: "book" },
        { id: "later", stage: "late-answer" },
        { id: "retry", stage: "respond", end: true },
      ],
    });
    const page = await plan("journey:reader");
    expect(page.gaps.slice().sort()).toEqual(["stage:book", "stage:late-answer"]);
    expect(page).toMatchObject({
      total_steps: 6,
      segments: [
        { visit: "first", stage: "respond", use_case: "answer" },
        { visit: "retry", stage: "respond", use_case: "answer" },
      ],
      warnings: [{ kind: "invalid_file", target: "usecases/cases/reserve.json" }],
    });
  });

  it("reports no journey gaps when the stages file is unreadable (C32)", async () => {
    await visits();
    await writeFile(join(fx.dir, "usecases/stages.json"), "{");
    expect(await plan("journey:reader")).toMatchObject({
      gaps: [],
      warnings: [{ kind: "invalid_file", target: "usecases/stages.json" }],
    });
  });

  it("pages by step across visits and omits context only on a continued segment", async () => {
    await visits();
    const ref = "journey:reader";
    const first = await plan(ref, { limit: 2 });
    expect(first).toMatchObject({
      total_steps: 9,
      next_cursor: "2",
      segments: [{ visit: "request", preconditions, expect: expected }],
    });
    expect(ids(first)).toEqual(["use_case:answer/open", "use_case:answer/accept"]);
    const offset = { cursor: first.next_cursor, limit: 4 };
    const middle = await plan(ref, offset);
    expect(await plan(ref, offset)).toEqual(middle);
    expect(middle).toMatchObject({
      total_steps: 9,
      next_cursor: "6",
      segments: [
        { visit: "request", steps: [send] },
        { visit: "decline", preconditions, expect: expected },
      ],
    });
    expect(middle.segments[0]).not.toHaveProperty("preconditions");
    expect(middle.segments[0]).not.toHaveProperty("expect");
    const last = await plan(ref, { cursor: middle.next_cursor, limit: 3 });
    expect(last).toMatchObject({
      total_steps: 9,
      segments: [{ visit: "retry", preconditions, expect: expected }],
    });
    expect(last).not.toHaveProperty("next_cursor");
    expect([...ids(first), ...ids(middle), ...ids(last)]).toEqual(ids(await plan(ref)));
  });

  it("defaults to 30 steps, accepts 100 and keeps offsets in the current list after edits", async () => {
    const steps = numberedIds("page", 101).map((id) => analysisStep(id));
    const write = () => fx.store.writeUseCase(analysisCase({ id: "browse", steps }));
    await write();
    const ref = "use_case:browse";
    const first = await plan(ref);
    expect(first).toMatchObject({ total_steps: 101, next_cursor: "30" });
    expect(ids(first)).toEqual(numberedIds("page", 30).map((id) => `${ref}/${id}`));
    expect(estimateTokens(first)).toBeLessThanOrEqual(5000);
    const large = await plan(ref, { limit: 100 });
    expect(ids(large)).toHaveLength(100);
    expect(large.next_cursor).toBe("100");
    steps.splice(0, 2);
    await write();
    expect(ids(await plan(ref, { cursor: first.next_cursor, limit: 1 }))).toEqual([
      "use_case:browse/page-032",
    ]);
    const empty = await plan(ref, { cursor: large.next_cursor });
    expect(empty).toMatchObject({ total_steps: 99, segments: [] });
    expect(empty).not.toHaveProperty("next_cursor");
  });

  it.each([
    [scope, "usecases/cases/answer.json"],
    ["use_case:answer#guest", "usecases/cases/answer.json"],
    ["use_case:answer/branch:busy", "usecases/cases/answer.json"],
    ["use_case:answer#guest/branch:busy", "usecases/cases/answer.json"],
    ["journey:reader", "usecases/journeys/reader.json"],
  ])("names the unreadable file of scope %s (C32)", async (ref, file) => {
    await visits();
    await writeFile(join(fx.dir, file), "{");
    await expect(plan(ref)).rejects.toMatchObject({
      code: "invalid_state",
      message: expect.stringContaining(file),
    });
  });

  it.each([
    "use_case:missing",
    "use_case:answer#missing",
    "use_case:answer/branch:missing",
    "journey:missing",
  ])("names the missing scope %s", async (ref) => {
    await visits();
    await writeInvalidCases(fx.dir, ["borrow"]);
    await writeFile(join(fx.dir, "usecases/journeys/host.json"), "{");
    await expect(plan(ref)).rejects.toMatchObject({
      code: "not_found",
      message: expect.stringContaining(ref),
    });
  });

  it.each(["stage:respond", "use_case:answer/open", "journey:reader/request"])(
    "rejects %s as a plan scope",
    async (ref) => {
      await visits();
      await expect(plan(ref)).rejects.toMatchObject({ code: "validation_failed" });
    },
  );

  it.each(["-1", "2x", "0.5"])("rejects cursor %s", async (cursor) => {
    await expect(plan(scope, { cursor })).rejects.toMatchObject({ code: "validation_failed" });
  });

  it("shares a result recorded from a journey with the case and repeated visits", async () => {
    await visits();
    const step = (await plan("journey:reader")).segments[0]!.steps[1]!;
    const input: ValidationWrite = {
      validations: [
        { id: step.id, spec: step.spec, result: "fail", note: "No seat", capture: "opaque" },
      ],
    };
    await setUseCases(fx.store, input);
    const last = (await plan()).segments[0]!.steps[1]!.last;
    expect(last).toEqual({ result: "fail", at: expect.stringMatching(/Z$/) });
    const after = await plan("journey:reader");
    expect(after.segments[0]!.steps[1]!.last).toEqual(last);
    expect(after.segments[2]!.steps[1]!.last).toEqual(last);
    expect(after.segments[1]!.steps[1]).not.toHaveProperty("last");
  });

  it("isolates variant results even when actor, action and step fingerprint agree", async () => {
    const base = (await plan()).segments[0]!.steps[2]!;
    const guest = (await plan("use_case:answer#guest")).segments[0]!.steps[2]!;
    expect(guest.spec).toEqual(base.spec);
    const input: ValidationWrite = {
      validations: [{ id: guest.id, spec: guest.spec, result: "pass" }],
    };
    await setUseCases(fx.store, input);
    const busy = await plan("use_case:answer#guest/branch:busy");
    expect(busy.segments[0]!.steps[2]).toHaveProperty("last.result", "pass");
    expect((await plan()).segments[0]!.steps[2]).not.toHaveProperty("last");
  });

  it("reports both stale parts when the step and the stored HTML change together", async () => {
    const { id, spec } = (await plan()).segments[0]!.steps[1]!;
    const input: ValidationWrite = { validations: [{ id, spec, result: "fail" }] };
    await setUseCases(fx.store, input);
    const entry = answerCase();
    entry.state![0]!.value = false;
    await fx.store.writeUseCase(entry);
    await fx.store.writeScreen("invitation", html + "\n");
    const { last } = (await plan()).segments[0]!.steps[1]!;
    expect(last?.result).toBe("fail");
    expect(last?.stale?.slice().sort()).toEqual(["screen", "step"]);
  });

  it.each([
    { edit: "action", stale: ["step"] },
    { edit: "HTML", stale: ["screen"] },
    { edit: "note", stale: undefined },
    { edit: "token value", stale: undefined },
    { edit: "target node", stale: ["step"] },
    { edit: "screen deletion", stale: ["screen"] },
  ])(
    "reports only the changed fingerprint part after a change to $edit",
    async ({ edit, stale }) => {
      const { store } = fx;
      await store.writeTokens({ color: { ink: "#111111" } });
      const selected = async () => (await plan()).segments[0]!.steps[1]!;
      const { id, spec } = await selected();
      const input: ValidationWrite = { validations: [{ id, spec, result: "pass" }] };
      await setUseCases(store, input);
      const before = await selected();
      expect(before.last).toEqual({ result: "pass", at: expect.stringMatching(/Z$/) });
      if (edit === "HTML") await store.writeScreen("invitation", html + "\n");
      else if (edit === "screen deletion") await store.deleteScreen("invitation");
      else if (edit === "token value") await store.writeTokens({ color: { ink: "#333333" } });
      else {
        const entry = answerCase();
        const step = entry.steps[1]!;
        if (edit === "action") step.action = "Confirms a seat";
        if (edit === "note") step.note = "Please reserve one seat";
        if (edit === "target node") step.target!.node = "root";
        await setUseCases(store, { use_cases: [{ id: entry.id, steps: entry.steps }] });
      }
      const after = await selected();
      expect(after.id).toBe(id);
      expect(after.last).toEqual(stale ? { ...before.last, stale } : before.last);
      const [oldStep, oldScreen] = spec.split("-");
      const [newStep, newScreen] = after.spec.split("-");
      expect(newStep === oldStep).toBe(stale?.[0] !== "step");
      expect(newScreen === oldScreen).toBe(stale?.[0] !== "screen");
      if (edit === "screen deletion") expect(after.spec).toBe(oldStep);
    },
  );
});
