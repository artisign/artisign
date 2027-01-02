import { execFile } from "node:child_process";
import { lstat, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Finding } from "../analysis/index.js";
import {
  analysisCase,
  analysisStep,
  circleJourney,
  estimateTokens,
  numberedIds,
  sessionStage,
  setupProject,
  writeAnalysisPlan,
  writeInvalidCases,
  type ProjectFixture,
} from "./test-fixtures.js";
import { ToolError, type Warning } from "./types.js";
import { setUseCases, type SetUseCasesInput } from "./usecases.js";

type Impact = {
  affected: {
    use_cases: unknown[];
    screens: unknown[];
    data_objects: unknown[];
    journeys: unknown[];
  };
  findings: {
    introduced: Omit<Finding, "related">[];
    resolved: string[];
    open: number;
  };
  upstream: string[];
  downstream: string[];
  warnings: Warning[];
};

const CREATED = "lifecycle.data_object.never_created";
const loanId = `${CREATED}|data_object:loan`;
const named = (id: string) => ({ id, name: id });
const item = (object: string) => ({ object, example: { code: "a" } });
const objectWithCode = (id: string) => ({
  ...named(id),
  fields: [{ name: "code", type: "string" }],
});
const at = (screen: string) => analysisStep("open", { target: { screen } });

// §10 specifies membership, but leaves the representation of affected entries open.
function lists(entries: unknown[], kind: string, id: string): boolean {
  return entries.some((entry) => {
    const values = entry && typeof entry === "object" ? Object.values(entry) : [entry];
    return values.includes(id) || values.includes(`${kind}:${id}`);
  });
}

async function projectState(dir: string) {
  const { stdout: log } = await promisify(execFile)("git", ["log", "--all", "--format=%H"], {
    cwd: dir,
  });
  // Include hidden files, untracked files, empty directories and the Git directory.
  const tree = new Map<string, { ino: number; contents?: string }>();
  for (const path of (await readdir(dir, { recursive: true })).sort()) {
    const file = join(dir, path);
    const stat = await lstat(file);
    tree.set(path, {
      ino: stat.ino,
      contents: stat.isFile() ? await readFile(file, "base64") : undefined,
    });
  }
  return { tree, log };
}

describe("analyze in impact mode", () => {
  let fx: ProjectFixture;
  beforeEach(async () => {
    fx = await setupProject();
  });
  afterEach(() => fx.cleanup());

  async function analyzePlan(input: Record<string, unknown>) {
    const { analyze } = await import("./analyze.js");
    return analyze(fx.store, input);
  }

  async function run(input: Record<string, unknown>): Promise<Impact> {
    return (await analyzePlan({ mode: "impact", ...input })) as Impact;
  }

  async function findings(): Promise<Finding[]> {
    const page = (await analyzePlan({ mode: "findings", limit: 100 })) as {
      total: number;
      findings: Finding[];
    };
    expect(page.findings).toHaveLength(page.total);
    return page.findings;
  }

  /** A proposal that touches 54 use cases, 53 screens, 52 data objects and 51 journeys. */
  async function wideProposal() {
    const cases = numberedIds("read", 54);
    const screens = numberedIds("room", 53);
    const objects = numberedIds("book", 52);
    const readers = numberedIds("reader", 51);
    for (const screen of screens) await fx.store.writeScreen(screen, '<main id="root"></main>');
    const proposal = {
      personas: readers.map(named),
      data_objects: objects.map(objectWithCode),
      entities: objects.map((object) => ({ ...named(`first-${object}`), object })),
      use_cases: cases.map((id, i) => {
        const book = item(objects[i % objects.length]!);
        return analysisCase({
          id,
          personas: [readers[i % readers.length]!],
          inputs: [book],
          outputs: [book],
          steps: [at(screens[i % screens.length]!)],
          cross_cutting: i >= readers.length,
        });
      }),
      stages: cases.map((id) => ({ id, title: id, use_case: id })),
      journeys: readers.map((id, i) => ({
        id,
        visits: [{ id: "visit", stage: cases[i], start: "self", end: true }],
      })),
    };
    return { proposal, cases, screens, objects, readers };
  }

  describe("inputs", () => {
    const proposal = { personas: [named("host")] };
    const rename = { ref: "data_object:shelf", to: "bookcase" };

    it.each([{}, { proposal, rename }])(
      "requires exactly one of proposal and rename (%j)",
      async (input) => {
        await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow" }] });
        await expect(run(input)).rejects.toMatchObject({ code: "validation_failed" });
      },
    );

    it.each([
      ["scope", "use_case:borrow"],
      ["checks", ["coverage"]],
      ["include", ["metrics"]],
      ["limit", 1],
    ] as const)("refuses %s even with a valid rename", async (key, value) => {
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow" }] });
      const call = run({ rename, [key]: value });
      await expect(call).rejects.toMatchObject({
        code: "validation_failed",
        message: expect.stringContaining(key),
      });
      await expect(call).rejects.toThrow("impact");
    });

    it.each([
      ["acknowledgements", [{ id: loanId, reason: "Imported loans" }]],
      ["validations", [{ id: "use_case:borrow/open", result: "pass", spec: "0123456789ab" }]],
    ] as const)("refuses proposal.%s alongside permitted writes", async (key, value) => {
      await writeAnalysisPlan(fx.store, {
        useCases: [{ id: "borrow", reads: ["loan"], steps: [analysisStep("open")] }],
      });
      const call = run({ proposal: { ...proposal, [key]: value } });
      await expect(call).rejects.toMatchObject({
        code: "validation_failed",
        message: expect.stringContaining(key),
      });
      await expect(call).rejects.toThrow("impact");
    });

    it.each([
      "use_case:borrow",
      "persona:reader",
      "entity:main-shelf",
      "stage:schedule",
      "journey:reader",
    ])("refuses rename of %s", async (ref) => {
      await expect(run({ rename: { ref, to: "other" } })).rejects.toMatchObject({
        code: "validation_failed",
      });
    });

    it.each([
      ["data_object:missing", "volume"],
      ["screen:missing", "detail"],
      ["state:shelf.missing", "full"],
    ])("returns not_found for the unknown source %s", async (ref, to) => {
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow" }] });
      await expect(run({ rename: { ref, to } })).rejects.toMatchObject({ code: "not_found" });
    });

    it.each(["reading room", "Bücher"])("accepts the new screen name %s (C36.5)", async (to) => {
      await fx.store.writeScreen("catalog", '<main id="books"></main>');
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "browse", steps: [at("catalog")] }] });
      const { affected } = await run({ rename: { ref: "screen:catalog", to } });
      expect(affected.screens).toEqual(["catalog"]);
      expect(affected.use_cases).toEqual(["browse"]);
    });

    it.each(["", "books:new", "books#new", "books.new"])(
      "refuses the new screen name %j (C36.5)",
      async (to) => {
        await fx.store.writeScreen("catalog", '<main id="books"></main>');
        await expect(run({ rename: { ref: "screen:catalog", to } })).rejects.toMatchObject({
          code: "validation_failed",
        });
      },
    );

    it("looks up the state by object, so the authored entity is not a second key", async () => {
      await writeAnalysisPlan(fx.store, {
        useCases: [
          { id: "browse", state: [{ subject: "main-shelf", property: "ready", value: true }] },
        ],
      });
      await expect(
        run({ rename: { ref: "state:main-shelf.ready", to: "full" } }),
      ).rejects.toMatchObject({
        code: "not_found",
      });
    });

    it.each([
      ["data_object:shelf", "copy"],
      ["screen:catalog", "detail"],
      ["state:copy.reserved", "available"],
      ["data_object:shelf", "data_object:bookcase"],
      ["screen:catalog", "screen:books"],
      ["state:copy.reserved", "state:copy.held"],
    ])("refuses an existing name or a ref as destination (%s to %s)", async (ref, to) => {
      for (const name of ["catalog", "detail"])
        await fx.store.writeScreen(name, '<main id="root"></main>');
      await writeAnalysisPlan(fx.store, {
        entities: [
          { id: "east", object: "copy" },
          { id: "west", object: "copy" },
        ],
        useCases: [
          {
            id: "borrow",
            reads: ["copy"],
            state: [
              { subject: "east", property: "reserved", value: false },
              { subject: "west", property: "available", value: true },
            ],
          },
        ],
      });
      await expect(run({ rename: { ref, to } })).rejects.toMatchObject({
        code: "validation_failed",
      });
    });
  });

  describe("proposal validation", () => {
    async function sameError(proposal: SetUseCasesInput, code: string) {
      const error: unknown = await setUseCases(fx.store, proposal).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(ToolError);
      expect(error).toMatchObject({ code });
      await expect(run({ proposal })).rejects.toMatchObject({
        code,
        message: (error as ToolError).message,
      });
    }

    it.each([
      { proposal: {} },
      { proposal: { use_cases: [{ id: "borrow", title: null }] } },
      { proposal: { use_cases: [{ id: "borrow", inputs: [] }] } },
      { proposal: { use_cases: [{ id: "borrow", priority: 1 }] } },
      { proposal: { personas: [named("host"), named("host")] } },
      { proposal: { data_objects: [named("Bad ID")] } },
      { proposal: { relationship_types: [{ id: "holds" }] } },
      { proposal: { stages: [{ ...sessionStage, use_case: "missing" }] } },
      { proposal: { journeys: [circleJourney("reader")] } },
    ])("reports the exact set_use_cases error for $proposal", async ({ proposal }) => {
      await writeAnalysisPlan(fx.store, {
        personas: [named("reader")],
        useCases: [{ id: "borrow" }],
      });
      await sameError(proposal, "validation_failed");
    });

    it("validates visits against the proposed stage and reports both missing case references in order", async () => {
      const proposal = {
        personas: [named("reader")],
        stages: [sessionStage],
        journeys: [circleJourney("reader")],
      };
      await expect(run({ proposal })).rejects.toMatchObject({
        code: "validation_failed",
        message:
          'nothing written — stages[0] (schedule).use_case: use case "view-session" does not exist; ' +
          'journeys[0] (reader).visits.read.stage: stage "schedule" names use case "view-session", which does not exist',
      });
    });

    it("refuses to patch an unreadable case just like a write", async () => {
      await writeInvalidCases(fx.dir, ["borrow"]);
      await sameError({ use_cases: [{ id: "borrow", title: "Borrow" }] }, "invalid_state");
    });
  });

  describe("proposals", () => {
    it("introduces never_created for a new reader, including its new stage and journey", async () => {
      await writeAnalysisPlan(fx.store, { dataObjects: [objectWithCode("shelf")] });
      const proposal = {
        personas: [named("reader")],
        data_objects: [objectWithCode("loan")],
        use_cases: [
          analysisCase({
            id: "view-session",
            personas: ["reader"],
            steps: [analysisStep("look", { data: [{ object: "loan" }] })],
          }),
        ],
        stages: [sessionStage],
        journeys: [circleJourney("reader")],
      };
      const impact = await run({ proposal });
      expect(impact.findings).toEqual({
        introduced: [
          {
            id: loanId,
            check: CREATED,
            severity: "hint",
            refs: ["data_object:loan"],
            message: 'data object "loan" is read by 1 use case(s) but never created',
            on_journey: true,
          },
        ],
        resolved: [],
        open: 1,
      });
      const { affected } = impact;
      expect(lists(affected.use_cases, "use_case", "view-session")).toBe(true);
      expect(lists(affected.data_objects, "data_object", "loan")).toBe(true);
      expect(lists(affected.journeys, "journey", "reader")).toBe(true);
      expect(affected.screens).toEqual([]);
      for (const key of ["use_case_count", "data_object_count", "journey_count", "screen_count"]) {
        expect(affected).not.toHaveProperty(key);
      }
    });

    it("merges by id, replaces arrays and clears state with null just like the real write", async () => {
      await fx.store.writeScreen("catalog", '<main id="root"></main>');
      await writeAnalysisPlan(fx.store, {
        personas: [named("reader")],
        dataObjects: ["shelf", "hold", "loan", "notice"].map(objectWithCode),
        useCases: [
          {
            id: "borrow",
            personas: ["reader"],
            reads: ["hold"],
            creates: ["notice"],
            state: [{ subject: "main-shelf", property: "ready", value: true }],
            // A step that reads it: an object one case only takes as input is no finding (C38.4).
            steps: [at("old-screen"), analysisStep("keep", { data: [{ object: "hold" }] })],
          },
        ],
      });
      const proposal = {
        use_cases: [
          {
            id: "borrow",
            inputs: [item("shelf"), item("loan")],
            state: null,
            steps: [at("new-screen"), analysisStep("look", { data: [{ object: "loan" }] })],
          },
        ],
      };
      const before = await findings();
      const impact = await run({ proposal: structuredClone(proposal) });
      expect(await findings()).toEqual(before);
      const written = await setUseCases(fx.store, proposal);
      const after = await findings();

      // §9 and C3 exclude stale mappings from both sides of the diff and from open.
      const relevant = (f: Finding) => f.check !== "mapping.missing_screen";
      const previous = before.filter(relevant);
      const current = after.filter(relevant);
      const introduced = current.filter((f) => !previous.some((p) => p.id === f.id));
      const resolved = previous.filter((f) => !current.some((p) => p.id === f.id)).map((f) => f.id);
      expect(before.map((f) => f.id)).toContain(
        "mapping.missing_screen|use_case:borrow/open|screen:old-screen",
      );
      expect(after.map((f) => f.id)).toContain(
        "mapping.missing_screen|use_case:borrow/open|screen:new-screen",
      );
      expect(introduced.map((f) => f.id)).toEqual([loanId]);
      expect(resolved.sort()).toEqual([
        `${CREATED}|data_object:hold`,
        "state.producer|state:shelf.ready",
      ]);
      expect(impact.findings.introduced).toEqual(
        introduced.map(({ related: _related, ...compact }) => compact),
      );
      expect([...impact.findings.resolved].sort()).toEqual(resolved);
      expect(impact.findings.open).toBe(current.length);
      expect(impact.findings).not.toHaveProperty("introduced_count");
      expect(impact.findings).not.toHaveProperty("resolved_count");
      expect(written.warnings).toContainEqual(expect.objectContaining({ kind: "mapping_stale" }));
      expect(impact.warnings).toContainEqual(expect.objectContaining({ kind: "mapping_stale" }));
    });

    it.each(["adds", "takes away"])(
      "names the same findings as the write when a proposal %s the quiet ones (C3, C38.2)",
      async (direction) => {
        await fx.store.writeScreen("desk", '<main id="root"></main>');
        await writeAnalysisPlan(fx.store, {
          personas: [{ id: "reader" }],
          useCases: [{ id: "browse", personas: ["reader"] }],
        });
        await setUseCases(fx.store, {
          stages: [{ id: "choose", title: "Choose a book", use_case: "browse" }],
          journeys: [
            { id: "reader", visits: [{ id: "open", stage: "choose", start: "self", end: true }] },
          ],
        });
        // One screen only used off the journey, one that does not exist.
        const steps = ["desk", "attic"].map((screen) =>
          analysisStep(`show-${screen}`, { actor: "reader", target: { screen } }),
        );
        const edit = analysisCase({ id: "edit", personas: ["reader"], steps });
        let proposal: SetUseCasesInput = { use_cases: [edit] };
        if (direction === "takes away") {
          await setUseCases(fx.store, proposal);
          proposal = { use_cases: [{ ...edit, steps: [], cross_cutting: true }] };
        }

        const impact = await run({ proposal });
        const written = (await setUseCases(fx.store, proposal)).findings as Impact["findings"];
        const ids = (list: { id: string }[]) => list.map((f) => f.id).sort();
        expect(ids(impact.findings.introduced)).toEqual(ids(written.introduced));
        expect([...impact.findings.resolved].sort()).toEqual([...written.resolved].sort());
        expect(impact.findings.open).toBe(written.open);
        const changed =
          direction === "adds" ? ids(written.introduced) : [...written.resolved].sort();
        expect(changed).toContain("journey.off_journey.use_case|use_case:edit");
        for (const check of ["journey.off_journey.screen", "mapping.missing_screen"]) {
          expect(changed.filter((id) => id.startsWith(`${check}|`))).toEqual([]);
        }
      },
    );

    it("does not reintroduce a finding when its id survives a severity change", async () => {
      await writeAnalysisPlan(fx.store, {
        useCases: [{ id: "renew", steps: [analysisStep("look", { data: [{ object: "loan" }] })] }],
      });
      const proposal = { use_cases: [analysisCase({ id: "return", reads: ["loan"] })] };
      expect((await run({ proposal })).findings).toEqual({ introduced: [], resolved: [], open: 1 });
    });

    it("excludes acknowledged findings from introduced and open", async () => {
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "browse" }] });
      await writeFile(
        join(fx.dir, "usecases", "acknowledgements.json"),
        JSON.stringify({
          acknowledgements: [
            { id: loanId, reason: "Imported loans", by: "human", at: "2027-01-01T00:00:00Z" },
          ],
        }),
      );
      const proposal = {
        use_cases: [
          analysisCase({
            id: "renew",
            steps: [analysisStep("look", { data: [{ object: "loan" }] })],
          }),
        ],
      };
      expect((await run({ proposal })).findings).toEqual({ introduced: [], resolved: [], open: 0 });
    });

    it("uses the merged stage and journey to validate a change of branch", async () => {
      const branch = {
        id: "late",
        title: "Late arrival",
        when: [{ subject: "system", property: "late", value: true }],
        steps: [analysisStep("wait")],
      };
      await setUseCases(fx.store, {
        personas: [named("reader")],
        entities: [{ ...named("main-shelf"), object: "shelf" }],
        use_cases: [analysisCase({ id: "view-session", personas: ["reader"], branches: [branch] })],
        stages: [{ ...sessionStage, branch: "late" }],
        journeys: [circleJourney("reader")],
      });
      const proposal = {
        use_cases: [
          {
            id: "view-session",
            branches: null,
            steps: [analysisStep("look", { data: [{ object: "loan" }] })],
          },
        ],
        stages: [{ id: "schedule", branch: null }],
        journeys: [{ id: "reader", description: "Reading circle" }],
      };
      const impact = await run({ proposal });
      expect(impact.findings).toEqual({
        introduced: [
          {
            id: loanId,
            check: CREATED,
            severity: "hint",
            refs: ["data_object:loan"],
            message: 'data object "loan" is read by 1 use case(s) but never created',
            on_journey: true,
          },
        ],
        resolved: [],
        open: 1,
      });
    });
  });

  describe("renames", () => {
    const junior = { id: "junior", title: "Junior", when: { membership: ["child"] } };
    const late = {
      id: "late",
      title: "Late return",
      when: [{ subject: "system", property: "late", value: true }],
    };

    it("lists input, output, step, branch and variant users and objects with ref and list fields", async () => {
      const read = analysisStep("show", { data: [{ object: "loan" }] });
      await writeAnalysisPlan(fx.store, {
        dataObjects: [
          objectWithCode("loan"),
          { ...named("fine"), fields: [{ name: "source", type: "ref", ref: "loan" }] },
          { ...named("account"), fields: [{ name: "history", type: "list", ref: "loan" }] },
        ],
        useCases: [
          { id: "borrow", creates: ["loan"] },
          { id: "renew", reads: ["loan"] },
          { id: "return", steps: [read] },
          { id: "remind", branches: [{ ...late, steps: [read] }] },
          { id: "check", variants: [{ ...junior, inputs: [item("loan")] }] },
          { id: "review", variants: [{ ...junior, steps: [{ op: "append", step: read }] }] },
          { id: "browse" },
        ],
      });
      const { affected, findings } = await run({
        rename: { ref: "data_object:loan", to: "lending" },
      });
      for (const id of ["borrow", "renew", "return", "remind", "check", "review"]) {
        expect(lists(affected.use_cases, "use_case", id), id).toBe(true);
      }
      expect(lists(affected.use_cases, "use_case", "browse")).toBe(false);
      for (const id of ["fine", "account"]) {
        expect(lists(affected.data_objects, "data_object", id), id).toBe(true);
      }
      expect(
        ["loan", "lending"].some((id) => lists(affected.data_objects, "data_object", id)),
      ).toBe(true);
      expect(findings).toEqual({ introduced: [], resolved: [], open: 0 });
    });

    it.each([
      { ref: "state:loan.ready", to: "available" },
      { ref: "data_object:loan", to: "lending" },
    ])("recognises $ref used only in an output without a declaration (C36.3)", async (rename) => {
      await fx.store.writeUseCase(
        analysisCase({ id: "borrow", outputs: [{ object: "loan", example: { ready: true } }] }),
      );
      const { affected } = await run({ rename });
      expect(affected.data_objects).toEqual(["loan"]);
      expect(affected.use_cases).toEqual(["borrow"]);
    });

    it("resolves the old lifecycle id and introduces the new one", async () => {
      await writeAnalysisPlan(fx.store, {
        useCases: [
          { id: "renew", reads: ["loan"] },
          { id: "return", reads: ["loan"] },
        ],
      });
      const { findings } = await run({ rename: { ref: "data_object:loan", to: "lending" } });
      expect(findings).toEqual({
        introduced: [
          {
            id: `${CREATED}|data_object:lending`,
            check: CREATED,
            severity: "gap",
            refs: ["data_object:lending"],
            message: 'data object "lending" is read by 2 use case(s) but never created',
          },
        ],
        resolved: [loanId],
        open: 1,
      });
    });

    it.each([
      {
        rename: { ref: "state:shelf.ready", to: "available" },
        resolved: "state.producer|state:shelf.ready",
        introduced: {
          id: "state.producer|state:shelf.available",
          check: "state.producer",
          severity: "hint",
          refs: ["state:shelf.available"],
          message: 'state "shelf.available" is required but no step or output produces it',
        },
      },
      {
        rename: { ref: "screen:detail", to: "book" },
        resolved: "flow.dead_end|screen:detail",
        introduced: {
          id: "flow.dead_end|screen:book",
          check: "flow.dead_end",
          severity: "gap",
          refs: ["screen:book"],
          message: '"book" has no way out and is not marked terminal',
        },
      },
    ])(
      "changes only the finding identified by $rename.ref",
      async ({ rename, resolved, introduced }) => {
        await fx.store.writeScreen("catalog", '<button id="open">Open</button>');
        await fx.store.writeScreenMeta("catalog", { notes: "", tags: [], flow_role: "start" });
        await fx.store.writeScreen("detail", '<main id="root"></main>');
        await fx.store.writeFlows([{ from: "catalog.open", event: "tap", to: "detail" }]);
        await writeAnalysisPlan(fx.store, {
          useCases: [
            {
              id: "browse",
              state: [{ subject: "main-shelf", property: "ready", value: true }],
              steps: [at("catalog"), analysisStep("read", { target: { screen: "detail" } })],
            },
          ],
        });
        expect((await run({ rename })).findings).toEqual({
          introduced: [introduced],
          resolved: [resolved],
          open: 2,
        });
      },
    );

    it("finds every requirement and producer of the resolved property, including dotted names", async () => {
      const need = (subject: string) => ({ subject, property: "hold.active", value: true });
      const example = { "hold.active": true };
      const entry = { object: "copy", example };
      await writeAnalysisPlan(fx.store, {
        entities: [
          { id: "east", object: "copy" },
          { id: "west", object: "copy" },
        ],
        useCases: [
          { id: "collect", state: [need("east")] },
          { id: "notify", trigger: { text: "Ready", state: [need("west")] } },
          {
            id: "wait",
            branches: [{ ...late, when: [need("east")], steps: [analysisStep("pause")] }],
          },
          { id: "request", variants: [{ ...junior, state: [need("west")] }] },
          { id: "show", inputs: [entry] },
          { id: "reserve", outputs: [entry] },
          {
            id: "confirm",
            steps: [analysisStep("save", { data: [{ object: "copy", after: example }] })],
          },
          {
            id: "cancel",
            steps: [analysisStep("clear", { data: [{ object: "copy", before: example }] })],
          },
          { id: "other", state: [need("system")] },
        ],
      });
      const { affected, findings } = await run({
        rename: { ref: "state:copy.hold.active", to: "reserved" },
      });
      for (const id of [
        "collect",
        "notify",
        "wait",
        "request",
        "show",
        "reserve",
        "confirm",
        "cancel",
      ]) {
        expect(lists(affected.use_cases, "use_case", id), id).toBe(true);
      }
      expect(lists(affected.use_cases, "use_case", "other")).toBe(false);
      expect(lists(affected.data_objects, "data_object", "copy")).toBe(true);
      expect(findings).toEqual({ introduced: [], resolved: [], open: 0 });
    });

    it("lists main, branch and variant mappings and the screen whose variant link changes", async () => {
      for (const name of ["catalog", "empty", "profile"]) {
        await fx.store.writeScreen(name, '<main id="root"></main>');
      }
      await fx.store.writeScreenMeta("empty", {
        notes: "",
        tags: [],
        variant_of: "catalog",
        variant_kind: "state",
      });
      await writeAnalysisPlan(fx.store, {
        useCases: [
          { id: "browse", steps: [at("catalog")] },
          { id: "return", branches: [{ ...late, steps: [at("catalog")] }] },
          {
            id: "search",
            variants: [{ ...junior, steps: [{ op: "append", step: at("catalog") }] }],
          },
          { id: "edit", steps: [at("profile")] },
        ],
      });
      const { affected, findings } = await run({ rename: { ref: "screen:catalog", to: "books" } });
      for (const id of ["browse", "return", "search"]) {
        expect(lists(affected.use_cases, "use_case", id), id).toBe(true);
      }
      expect(lists(affected.use_cases, "use_case", "edit")).toBe(false);
      expect(["catalog", "books"].some((id) => lists(affected.screens, "screen", id))).toBe(true);
      expect(lists(affected.screens, "screen", "empty")).toBe(true);
      expect(lists(affected.screens, "screen", "profile")).toBe(false);
      expect(findings).toEqual({ introduced: [], resolved: [], open: 0 });
    });
  });

  describe("dependencies and caps", () => {
    const collect = analysisCase({
      id: "collect",
      inputs: [item("card")],
      outputs: [item("loan")],
      state: [{ subject: "system", property: "ready", value: true }],
    });
    const prepare = analysisCase({
      id: "prepare",
      outputs: [{ object: "copy", example: { ready: true } }],
    });
    it.each([
      { direction: "upstream", existing: prepare, proposed: collect },
      { direction: "downstream", existing: collect, proposed: prepare },
    ] as const)(
      "omits $direction links through system state (C36.4)",
      async ({ direction, existing, proposed }) => {
        await writeAnalysisPlan(fx.store, { useCases: [existing] });
        const impact = await run({ proposal: { use_cases: [proposed] } });
        expect(impact.affected.use_cases).toEqual([proposed.id]);
        expect(impact[direction]).toEqual([]);
      },
    );

    it.each([1, 20, 21])("finds direct suppliers and consumers (%i of each)", async (count) => {
      const suppliers = numberedIds("invite", count);
      const consumers = numberedIds("confirm", count);
      await writeAnalysisPlan(fx.store, {
        useCases: [
          ...suppliers.map((id) => ({
            id,
            inputs: [item("request")],
            outputs: [item("invitation")],
          })),
          ...consumers.map((id) => ({ id, inputs: [item("answer")], outputs: [item("receipt")] })),
          { id: "browse" },
        ],
      });
      const reply = analysisCase({
        id: "reply",
        inputs: [item("invitation")],
        outputs: [item("answer")],
      });
      const impact = await run({ proposal: { use_cases: [reply] } });
      for (const [direction, ids] of [
        ["upstream", suppliers],
        ["downstream", consumers],
      ] as const) {
        const reported = impact[direction];
        expect(reported).toHaveLength(Math.min(20, count));
        expect(new Set(reported).size).toBe(reported.length);
        expect(ids).toEqual(expect.arrayContaining(reported));
        if (count > 20) expect(impact).toHaveProperty(`${direction}_count`, count);
        else expect(impact).not.toHaveProperty(`${direction}_count`);
      }
    });

    it.each([
      [10, 10],
      [11, 12],
      [12, 10],
    ])(
      "reports counts only for cut lists (%i resolved, %i introduced)",
      async (removed, created) => {
        const old = numberedIds("reader", removed);
        const added = numberedIds("host", created);
        await writeAnalysisPlan(fx.store, {
          personas: old.map(named),
          useCases: [{ id: "meet" }],
        });
        const proposal = {
          personas: added.map(named).reverse(),
          use_cases: [{ id: "meet", personas: old }],
        };
        const impact = await run({ proposal });
        const { introduced, resolved, open } = impact.findings;
        expect(introduced).toEqual(
          added.slice(0, 10).map((id) => ({
            id: `coverage.persona|persona:${id}`,
            check: "coverage.persona",
            severity: "gap",
            refs: [`persona:${id}`],
            message: `persona "${id}" appears in no use case`,
          })),
        );
        expect(open).toBe(created);
        expect(resolved).toHaveLength(10);
        expect(new Set(resolved).size).toBe(10);
        expect(old.map((id) => `coverage.persona|persona:${id}`)).toEqual(
          expect.arrayContaining(resolved),
        );
        for (const [key, count] of [
          ["introduced_count", created],
          ["resolved_count", removed],
        ] as const) {
          if (count > 10) expect(impact.findings).toHaveProperty(key, count);
          else expect(impact.findings).not.toHaveProperty(key);
        }
      },
    );

    it("caps each affected list independently at fifty and keeps the full singular counts", async () => {
      const { proposal, cases, screens, objects, readers } = await wideProposal();
      const impact = await run({ proposal });
      for (const [kind, ids] of [
        ["use_case", cases],
        ["screen", screens],
        ["data_object", objects],
        ["journey", readers],
      ] as const) {
        const entries = impact.affected[`${kind}s`];
        expect(entries).toHaveLength(50);
        expect(impact.affected).toHaveProperty(`${kind}_count`, ids.length);
        expect(ids.filter((id) => lists(entries, kind, id))).toHaveLength(50);
      }
      expect(estimateTokens(impact)).toBeLessThanOrEqual(3_000);
    });
  });

  describe("direct names, flow sources and unreadable input", () => {
    /** Runs `call` with auto-commit on and expects neither a file nor a commit to change. */
    async function unchanged<T>(call: () => Promise<T>): Promise<T> {
      const config = await fx.store.readArtisignConfig();
      config.settings.autoCommit = true;
      await fx.store.writeArtisignConfig(config);
      await promisify(execFile)("git", ["init"], { cwd: fx.dir });
      const before = await projectState(fx.dir);
      const result = await call();
      expect(await projectState(fx.dir)).toEqual(before);
      return result;
    }

    async function writeVisitedCase(): Promise<void> {
      const personas = ["reader", "organiser"];
      await setUseCases(fx.store, {
        personas: personas.map(named),
        use_cases: [
          analysisCase({ id: "view-session", personas, reads: ["loan"], steps: [at("catalog")] }),
          // No stage names this one.
          analysisCase({ id: "renew", personas }),
        ],
        stages: [sessionStage],
        journeys: personas.map(circleJourney),
      });
    }

    describe("reading it in full (C46)", () => {
      const KINDS = ["use_case", "screen", "data_object", "journey"] as const;
      type Affected = Record<string, unknown>;
      type Answer = Omit<Impact, "affected"> & { affected: Affected; next_cursor?: string };
      const list = (answer: Answer, kind: string) => answer.affected[`${kind}s`] as string[];
      const ask = async (input: Record<string, unknown>) =>
        (await analyzePlan({ mode: "impact", ...input })) as Answer;
      const borrowers = numberedIds("borrow", 120);
      const rename = { ref: "data_object:loan", to: "rental" };
      const writeLoans = (ids: string[] = borrowers) =>
        writeAnalysisPlan(fx.store, { useCases: ids.map((id) => ({ id, reads: ["loan"] })) });

      /** The first answer and every page that its `next_cursor` leads to. */
      async function allPages(input: Record<string, unknown>): Promise<Answer[]> {
        const answers = [await ask(input)];
        while (answers.at(-1)!.next_cursor !== undefined && answers.length < 10) {
          answers.push(await ask({ ...input, cursor: answers.at(-1)!.next_cursor }));
        }
        return answers;
      }
      /** A page holds nothing that only the first answer has (C46.3). */
      function expectPage(page: Answer) {
        expect(page).toHaveProperty("affected");
        for (const key of Object.keys(page)) {
          expect([
            "project",
            "mode",
            "affected",
            "next_cursor",
            "warnings",
            "warning_count",
          ]).toContain(key);
        }
      }

      it("lists every use case of a rename, once and in order, over three answers", async () => {
        await writeLoans();
        const answers = await unchanged(() => allPages({ rename }));
        expect(answers.map((a) => a.next_cursor)).toEqual(["50", "100", undefined]);
        expect(answers.map((a) => list(a, "use_case").length)).toEqual([50, 50, 20]);
        expect(answers.flatMap((a) => list(a, "use_case"))).toEqual(borrowers);
        for (const { affected } of answers) expect(affected).toHaveProperty("use_case_count", 120);
        const [first, ...pages] = answers;
        for (const key of ["findings", "upstream", "downstream"]) expect(first).toHaveProperty(key);
        for (const page of pages) expectPage(page);

        // A short list starts at the same offset: it is over, and says how much it holds.
        const objects = list(first!, "data_object").length;
        expect(objects).toBeGreaterThan(0);
        expect(first!.affected).not.toHaveProperty("data_object_count");
        for (const page of pages) {
          expect(list(page, "data_object")).toEqual([]);
          expect(page.affected).toHaveProperty("data_object_count", objects);
        }
      });

      it("lists all four of a proposal, each id once, with the full counts", async () => {
        const { proposal, cases, screens, objects, readers } = await wideProposal();
        const answers = await unchanged(() => allPages({ proposal }));
        expect(answers.map((a) => a.next_cursor)).toEqual(["50", undefined]);
        const expected = { use_case: cases, screen: screens, data_object: objects };
        for (const [kind, ids] of Object.entries({ ...expected, journey: readers })) {
          const found = answers.flatMap((a) => list(a, kind));
          expect([...found].sort(), kind).toEqual([...ids].sort());
          expect(found.slice(0, 50), kind).toEqual(list(answers[0]!, kind));
          for (const { affected } of answers) {
            expect(affected).toHaveProperty(`${kind}_count`, ids.length);
          }
        }
        expectPage(answers[1]!);
      });

      it.each([
        ["0", 0],
        ["7", 7],
        ["110", 110],
      ])("starts at offset %s", async (cursor, offset) => {
        await writeLoans();
        const page = await ask({ rename, cursor });
        expectPage(page);
        expect(list(page, "use_case")).toEqual(borrowers.slice(offset, offset + 50));
        expect(page.affected).toHaveProperty("use_case_count", 120);
        expect(page.next_cursor).toBe(offset + 50 < 120 ? String(offset + 50) : undefined);
      });

      it.each(["120", "5000"])("answers cursor %s with empty lists and counts", async (cursor) => {
        await writeLoans();
        const first = await ask({ rename });
        const page = await unchanged(() => ask({ rename, cursor }));
        expectPage(page);
        expect(page).not.toHaveProperty("next_cursor");
        for (const kind of KINDS) {
          expect(list(page, kind)).toEqual([]);
          const total = (first.affected[`${kind}_count`] as number) ?? list(first, kind).length;
          if (total > 0) expect(page.affected).toHaveProperty(`${kind}_count`, total);
        }
      });

      it("repeats the warnings of the first answer on a page", async () => {
        await writeLoans();
        await writeInvalidCases(fx.dir, ["renew"]);
        const first = await ask({ rename });
        const page = await ask({ rename, cursor: "50" });
        expect(first.warnings).not.toEqual([]);
        expect(page.warnings).toEqual(first.warnings);
      });

      it("answers as before when no list is longer than fifty", async () => {
        const ids = numberedIds("borrow", 50);
        await writeLoans(ids);
        const answer = await ask({ rename });
        expect(Object.keys(answer).sort()).toEqual([
          "affected",
          "downstream",
          "findings",
          "upstream",
          "warnings",
        ]);
        expect(Object.keys(answer.affected).sort()).toEqual([
          "data_objects",
          "journeys",
          "screens",
          "use_cases",
        ]);
        expect(list(answer, "use_case")).toEqual(ids);
      });

      it("needs one more answer for the fifty-first entry", async () => {
        const ids = numberedIds("borrow", 51);
        await writeLoans(ids);
        const answers = await allPages({ rename });
        expect(answers.map((a) => list(a, "use_case"))).toEqual([ids.slice(0, 50), ids.slice(50)]);
      });

      it.each(["", "-1", "1.5", "2books", " 3", "+5"])("rejects cursor %j", async (cursor) => {
        await writeLoans(["borrow"]);
        await expect(ask({ rename, cursor })).rejects.toMatchObject({
          code: "validation_failed",
          message: expect.stringContaining("cursor"),
        });
      });

      it("still refuses limit on a page", async () => {
        await writeLoans(["borrow"]);
        await expect(ask({ rename, cursor: "0", limit: 10 })).rejects.toMatchObject({
          code: "validation_failed",
          message: expect.stringContaining("limit"),
        });
      });
    });

    it.each([
      ["view-session", ["organiser", "reader"]],
      ["renew", []],
    ])(
      "names %s and its journeys, nothing else, when its title changes (C24)",
      async (id, journeys) => {
        await writeVisitedCase();
        const proposal = { use_cases: [{ id, title: "See the session" }] };
        const impact = await unchanged(() => run({ proposal }));
        expect(impact.affected).toEqual({
          use_cases: [id],
          screens: [],
          data_objects: [],
          journeys,
        });
        expect(impact.findings).toMatchObject({ introduced: [], resolved: [] });
      },
    );

    it("names the journeys of a changed case beyond its title (C24)", async () => {
      await writeVisitedCase();
      const proposal = { use_cases: [{ id: "view-session", inputs: [item("shelf")] }] };
      const impact = await unchanged(() => run({ proposal }));
      expect(impact.affected.journeys).toEqual(["organiser", "reader"]);
    });

    it("counts every warning of the proposal, as the write does (C40.2)", async () => {
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "renew" }] });
      const steps = numberedIds("room", 80).map((room) =>
        analysisStep(`open-${room}`, { target: { screen: room } }),
      );
      const proposal = { use_cases: [analysisCase({ id: "browse", steps })] };
      const impact = await unchanged(() => run({ proposal }));
      const written = (await setUseCases(fx.store, proposal)) as {
        warnings: Warning[];
        warning_count?: number;
      };
      expect(written.warning_count).toBe(81);
      expect(impact).toHaveProperty("warning_count", 81);
      expect(impact.warnings).toEqual(written.warnings.slice(0, 10));
    });

    it("names the object of a proposed relationship type's field (C40.3)", async () => {
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "renew" }] });
      const field = { object: "loan", name: "code" };
      const proposal = { relationship_types: [{ id: "holds", label: "holds", field }] };
      const impact = await unchanged(() => run({ proposal }));
      expect(impact.affected.data_objects).toEqual(["loan"]);
    });

    it.each([
      ["title", { title: "Pick a session" }, []],
      ["use case", { use_case: "renew" }, ["renew", "view-session"]],
    ])(
      "names the journeys that visit a stage with a changed %s",
      async (_name, change, useCases) => {
        await writeVisitedCase();
        const proposal = { stages: [{ id: "schedule", ...change }] };
        const impact = await unchanged(() => run({ proposal }));
        expect(impact.affected).toEqual({
          use_cases: useCases,
          screens: [],
          data_objects: [],
          journeys: ["organiser", "reader"],
        });
      },
    );

    it.each([
      ["only after", "renew"],
      ["only before", "view-session"],
    ])(
      "names the journeys of a case whose stage points to it %s the proposal (C24)",
      async (_when, id) => {
        await writeVisitedCase();
        const proposal = {
          use_cases: [{ id, title: "See the session" }],
          stages: [{ id: "schedule", use_case: "renew" }],
        };
        const impact = await unchanged(() => run({ proposal }));
        expect(impact.affected.journeys).toEqual(["organiser", "reader"]);
      },
    );

    it.each([
      { ref: "data_object:loan", to: "lending" },
      { ref: "screen:catalog", to: "books" },
    ])("names no journeys for the rename of $ref (C24)", async (rename) => {
      await fx.store.writeScreen("catalog", '<main id="root"></main>');
      await writeVisitedCase();
      const impact = await unchanged(() => run({ rename }));
      expect(impact.affected.use_cases).toEqual(["view-session"]);
      expect(impact.affected.journeys).toEqual([]);
    });

    it("names the screens with a flow into a renamed screen", async () => {
      for (const name of ["catalog", "home", "desk", "help"]) {
        await fx.store.writeScreen(name, '<button id="go">Go</button>');
      }
      await fx.store.writeFlows([
        { from: "home.go", event: "tap", to: "catalog" },
        { from: "desk.go", event: "tap", to: "help" },
      ]);
      const rename = { ref: "screen:catalog", to: "books" };
      const impact = await unchanged(() => run({ rename }));
      expect(impact.affected.screens).toEqual(["catalog", "home"]);
    });

    it.each([
      { proposal: { use_cases: [analysisCase({ id: "renew", reads: ["loan"] })] } },
      { rename: { ref: "data_object:loan", to: "lending" } },
    ])("answers with a warning when acknowledgements.json is unreadable", async (input) => {
      await writeAnalysisPlan(fx.store, {
        useCases: [{ id: "borrow", steps: [analysisStep("look", { data: [{ object: "loan" }] })] }],
      });
      await writeFile(join(fx.dir, "usecases", "acknowledgements.json"), "{");
      const impact = await unchanged(() => run(input));
      expect(impact.findings.open).toBe(1);
      expect(impact.warnings).toContainEqual(
        expect.objectContaining({
          kind: "invalid_file",
          target: "usecases/acknowledgements.json",
        }),
      );
    });

    it.each([
      ["use_cases", { id: "renew" }],
      ["personas", "reader"],
      ["data_objects", 1],
      ["stages", null],
      ["journeys", [null]],
      ["entities", ["main-shelf"]],
    ])("refuses proposal.%s as %j", async (key, value) => {
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow" }] });
      await unchanged(async () => {
        await expect(run({ proposal: { [key]: value } })).rejects.toMatchObject({
          code: "validation_failed",
          message: expect.stringContaining(key),
        });
      });
    });
  });

  it.each([
    {
      input: {
        proposal: {
          use_cases: [{ id: "renew", inputs: [item("shelf")] }],
          personas: [named("host")],
        },
      },
    },
    { input: { rename: { ref: "data_object:loan", to: "lending" } } },
    { input: { rename: { ref: "state:shelf.ready", to: "available" } } },
    { input: { rename: { ref: "screen:catalog", to: "books" } } },
  ])(
    "returns the same result twice without changing the directory, log or cached findings for $input",
    async ({ input }) => {
      const { dir, store } = fx;
      const config = await store.readArtisignConfig();
      config.settings.autoCommit = true;
      await store.writeArtisignConfig(config);
      await store.writeScreen("catalog", '<main id="root"></main>');
      const seed = await setUseCases(store, {
        data_objects: ["shelf", "loan"].map(objectWithCode),
        entities: [{ ...named("main-shelf"), object: "shelf" }],
        use_cases: [
          analysisCase({
            id: "renew",
            reads: ["loan"],
            steps: [at("catalog")],
            state: [{ subject: "main-shelf", property: "ready", value: true }],
          }),
        ],
      });
      expect(seed.commit).toBeTypeOf("string");
      const baseline = await findings();
      const before = await projectState(dir);
      expect(before.log.trim()).toBe(seed.commit);
      const first = await run(structuredClone(input));
      expect(await projectState(dir)).toEqual(before);
      expect(await run(input)).toEqual(first);
      expect(await projectState(dir)).toEqual(before);
      expect(await findings()).toEqual(baseline);
    },
  );
});
