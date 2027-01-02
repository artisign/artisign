import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { validationResultSchema } from "../usecases/journey-schema.js";
import { deleteEntity, type DeleteEntityInput } from "./lifecycle.js";
import { TOOLS } from "./registry.js";
import {
  analysisCase,
  answerCase,
  circleCase,
  numberedIds,
  readValidationPlan,
  sessionPass,
  setupProject,
  specPart,
  type ProjectFixture,
  type ValidationWrite,
} from "./test-fixtures.js";
import type { ToolHandlerContext } from "./types.js";
import { setUseCases } from "./usecases.js";

describe("validation tool inputs", () => {
  const shape = (name: string) => z.object(TOOLS.find((tool) => tool.name === name)!.inputShape);

  it("advertises replacements with required id, result and spec, without attribution or nulls", () => {
    const input = shape("set_use_cases");
    const options = { io: "input", target: "draft-7", unrepresentable: "any" } as const;
    const { properties, required } = z.toJSONSchema(
      validationResultSchema.omit({ by: true, at: true }),
      options,
    );
    const advertised = z.toJSONSchema(input, options).properties?.validations;
    expect(advertised).toMatchObject({
      type: "array",
      items: {
        description: "id: the step ref; spec: as given by validation_plan; replaces the entry",
        required: expect.arrayContaining(required!),
      },
    });
    // The shape of a spec is checked on write, not advertised (tool-texts §2).
    expect(advertised).toHaveProperty("items.properties", {
      ...properties,
      spec: { type: "string" },
    });
    expect(advertised).toHaveProperty("items.required.length", 3);
    const invalid = { validations: [{ id: sessionPass.id, by: "reader" }] };
    expect(input.parse(invalid)).toEqual(invalid);
  });

  it("advertises validation deletion by case id", () => {
    const input = { kind: "validation", name: "view-session" };
    expect(shape("delete_entity").parse(input)).toEqual(input);
  });
});

describe("set_use_cases validations", () => {
  let fx: ProjectFixture;
  const dir = () => join(fx.dir, "usecases", "validations");
  const file = (id = "view-session") => join(dir(), `${id}.json`);
  const write = (input: ValidationWrite, ctx?: ToolHandlerContext) =>
    setUseCases(fx.store, input, ctx);
  const read = async (id?: string) => {
    const text = await readFile(file(id), "utf8");
    const doc = z
      .strictObject({ results: z.array(validationResultSchema) })
      .parse(JSON.parse(text));
    expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
    return doc.results;
  };

  beforeEach(async () => {
    fx = await setupProject();
    await fx.store.writeUseCase(analysisCase(circleCase()));
  });
  afterEach(() => fx.cleanup());

  it.each([
    { ctx: undefined, by: "agent" },
    { ctx: { source: "agent", clientName: "Library QA" }, by: "Library QA" },
    { ctx: { source: "human", clientName: "Library QA" }, by: "human" },
  ] as const)("sets by to $by and at to ISO UTC", async ({ ctx, by }) => {
    const stored = await readFile(join(fx.dir, "usecases/cases/view-session.json"), "utf8");
    const result = await write({ validations: [sessionPass] }, ctx);
    expect(result).not.toHaveProperty("findings");
    expect(result.warnings).not.toContainEqual(expect.objectContaining({ kind: "spec_changed" }));
    expect(await read()).toEqual([{ ...sessionPass, by, at: expect.stringMatching(/Z$/) }]);
    expect(await readFile(join(fx.dir, "usecases/cases/view-session.json"), "utf8")).toBe(stored);
  });

  it("replaces the whole result, including optional fields and attribution", async () => {
    const first = {
      ...sessionPass,
      result: "fail",
      note: "n".repeat(2000),
      capture: "?".repeat(200),
      app_version: "v".repeat(200),
    };
    await write({ validations: [first] }, { clientName: "Reader" });
    expect(await read()).toEqual([{ ...first, by: "Reader", at: expect.any(String) }]);
    await write({ validations: [sessionPass] });
    expect(await read()).toEqual([{ ...sessionPass, by: "agent", at: expect.any(String) }]);
  });

  it.each([
    ["by", "human"],
    ["at", "2027-01-02T00:00:00Z"],
  ])("rejects caller-supplied %s", async (key, value) => {
    await write({ validations: [sessionPass] });
    const before = await read();
    await expect(write({ validations: [{ ...sessionPass, [key]: value }] })).rejects.toMatchObject({
      code: "validation_failed",
      message: expect.stringMatching(new RegExp(`\\b${key}\\b`)),
    });
    expect(await read()).toEqual(before);
  });

  it.each([
    ["note", "n".repeat(2001)],
    ["capture", "c".repeat(201)],
    ["app_version", "v".repeat(201)],
    ["note", null],
    ["spec", "0123456789AB"],
    ["spec", "0123456789ab-abc"],
    ["result", "stale"],
    ["id", "view-session/show"],
  ] as const)("rejects an invalid %s (row %#)", async (key, value) => {
    await write({ validations: [sessionPass] });
    const before = await read();
    await expect(write({ validations: [{ ...sessionPass, [key]: value }] })).rejects.toMatchObject({
      code: "validation_failed",
    });
    expect(await read()).toEqual(before);
  });

  it.each(["result", "spec"] as const)("requires %s again when replacing", async (key) => {
    await write({ validations: [sessionPass] });
    const before = await read();
    const patch: Partial<typeof sessionPass> = { ...sessionPass };
    delete patch[key];
    await expect(write({ validations: [patch] })).rejects.toMatchObject({
      code: "validation_failed",
    });
    expect(await read()).toEqual(before);
  });

  it.each([
    ["use_case:missing/open", "open"],
    ["use_case:answer#missing/open", "open"],
    ["use_case:answer/missing", "missing"],
    ["use_case:answer#guest/accept", "accept"],
    ["use_case:answer/ask", "ask"],
  ])("rejects %s without writing the valid sibling", async (id, step) => {
    await fx.store.writeUseCase(answerCase());
    await expect(
      write({ validations: [sessionPass, { ...sessionPass, id }] }),
    ).rejects.toMatchObject({
      code: "validation_failed",
      message: expect.stringContaining(`validations[1] (${id}): step "${step}" does not exist`),
    });
    await expect(stat(file())).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(file("answer"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("checks against cases in the same call and commits once", async () => {
    const commit = vi.spyOn(fx.store, "commit");
    const entry = { ...sessionPass, id: "use_case:read/show" };
    await write({ use_cases: [circleCase("read")], validations: [entry] });
    expect(await read("read")).toMatchObject([entry]);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("commits just the validation file for a preview write", async () => {
    const commit = vi.spyOn(fx.store, "commitPaths");
    await write({ validations: [sessionPass] }, { source: "human" });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith(expect.any(String), [
      "usecases/validations/view-session.json",
    ]);
  });

  it("rejects more than 5,000 validations in one call", async () => {
    const ids = numberedIds("page", 5001);
    const steps = ids.map((id) => ({ ...circleCase().steps[0], id }));
    await fx.store.writeUseCase(analysisCase({ ...circleCase(), steps }));
    const validations = ids.map((id) => ({ ...sessionPass, id: `use_case:view-session/${id}` }));
    await write({ validations: validations.slice(0, 5000) });
    await expect(write({ validations })).rejects.toMatchObject({ code: "validation_failed" });
    expect(await read()).toHaveLength(5000);
  });

  it("writes one sorted file per case across branches and variants", async () => {
    await fx.store.writeUseCase(answerCase());
    const entries = ["answer/wait", "answer/open", "answer#guest/ask", "answer#guest/decline"].map(
      (ref) => ({ ...sessionPass, id: `use_case:${ref}`, result: "blocked" }),
    );
    await write({ validations: [entries[0]!, sessionPass, ...entries.slice(1)] });
    expect((await readdir(dir())).sort()).toEqual(["answer.json", "view-session.json"]);
    expect(await read()).toMatchObject([sessionPass]);
    expect(await read("answer")).toMatchObject([entries[2], entries[3], entries[1], entries[0]]);
  });

  it("warns about spec_changed, saves the submitted spec and shows a stale last result", async () => {
    const entry = { ...sessionPass, spec: "000000000000", result: "blocked" };
    const response = await write({ validations: [entry] });
    expect(response.warnings).toContainEqual(expect.objectContaining({ kind: "spec_changed" }));
    const saved = await read();
    expect(saved).toMatchObject([entry]);
    const plan = await readValidationPlan(fx.store, "use_case:view-session");
    expect(plan.segments[0]!.steps[0]).toMatchObject({
      id: entry.id,
      spec: sessionPass.spec,
      last: { result: "blocked", stale: ["step"], at: saved[0]!.at },
    });
  });

  it("drops obsolete steps on the next write for that case, preserving live results", async () => {
    const show = circleCase().steps[0]!;
    const steps = ["show", "read", "leave"].map((id) => ({ ...show, id }));
    await fx.store.writeUseCase(analysisCase({ ...circleCase(), steps }));
    const validations = steps.map(({ id }) => ({
      ...sessionPass,
      id: `use_case:view-session/${id}`,
    }));
    await write({ validations });
    await fx.store.writeUseCase(analysisCase({ ...circleCase(), steps: steps.slice(0, 2) }));
    await write({ validations: [{ ...sessionPass, result: "fail" }] });
    expect(await read()).toMatchObject([validations[1], { ...sessionPass, result: "fail" }]);
  });

  it.each(["validation", "use_case"])(
    "clears just this case's results on delete_entity %s",
    async (kind) => {
      await fx.store.writeUseCase(answerCase());
      const entries = ["answer/open", "answer/wait", "answer#guest/ask"].map((ref) => ({
        ...sessionPass,
        id: `use_case:${ref}`,
      }));
      await write({ validations: [sessionPass, ...entries] });
      expect(await read("answer")).toHaveLength(3);
      await deleteEntity(fx.store, { kind, name: "answer" } as DeleteEntityInput);
      expect(await read()).toMatchObject([sessionPass]);
      if (kind === "use_case") {
        await expect(stat(file("answer"))).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        for (const scope of ["use_case:answer/branch:full", "use_case:answer#guest"]) {
          const plan = await readValidationPlan(fx.store, scope);
          expect(plan.total_steps).toBeGreaterThan(0);
          for (const step of plan.segments[0]!.steps) expect(step).not.toHaveProperty("last");
        }
      }
    },
  );

  it("refuses to overwrite a malformed validation file", async () => {
    await mkdir(dir(), { recursive: true });
    await writeFile(file(), "{");
    await expect(write({ validations: [sessionPass] })).rejects.toMatchObject({
      code: "invalid_state",
      message: expect.stringContaining("usecases/validations/view-session.json"),
    });
    expect(await readFile(file(), "utf8")).toBe("{");
  });

  it("keeps all 50 results written concurrently to one file", async () => {
    const ids = numberedIds("page", 50);
    const steps = ids.map((id) => ({ id, actor: "system", action: "Shows a page" }));
    await fx.store.writeUseCase(analysisCase({ id: "browse", steps }));
    const spec = specPart('{"action":"Shows a page","actor":"system"}');
    const entries = ids.map((id) => ({ id: `use_case:browse/${id}`, spec, result: "pass" }));
    const writes = await Promise.allSettled(
      entries.map((entry) => write({ validations: [entry] })),
    );
    expect(writes.filter((call) => call.status === "rejected")).toEqual([]);
    expect(await read("browse")).toMatchObject(entries);
  });
});
