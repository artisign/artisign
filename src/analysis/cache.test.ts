import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as parser from "../model/parser.js";
import {
  analysisCase,
  analysisStep,
  findingsOf,
  notCheckableOf,
  numberedIds,
  setupProject,
  writeAnalysisPlan,
  writeInvalidCases,
  type ProjectFixture,
} from "../tools/test-fixtures.js";
import { setUseCases } from "../tools/usecases.js";
import {
  analyzeSnapshot,
  analyzeStore,
  CI_PERFORMANCE_FACTOR,
  PERFORMANCE_TARGETS_MS,
  type AnalysisResult,
  type Snapshot,
} from "./index.js";

type Loaded = { revision: string; snapshot: Snapshot; result: AnalysisResult };
const html = '<main id="root"><button id="open">Open</button></main>';
const mapped = (screen: string) => analysisStep("browse", { target: { screen, node: "open" } });

describe("analyzeStore", () => {
  let fx: ProjectFixture;
  const read = (): Promise<Loaded> => analyzeStore(fx.store);

  beforeEach(async () => {
    fx = await setupProject();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  async function catalog() {
    await fx.store.writeScreen("catalog", html);
    await fx.store.writeScreenMeta("catalog", { notes: "", tags: [], flow_role: "start" });
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: [{ id: "borrow", steps: [mapped("catalog")] }],
    });
  }

  it("reuses the revision and result without reading file contents again", async () => {
    await catalog();
    const first = await read();
    expect(first.revision).toEqual(expect.any(String));
    expect(first.result).toEqual(analyzeSnapshot(first.snapshot));
    const reads = (
      [
        "readUseCase",
        "readUseCases",
        "readPersonaPool",
        "readPersonaPoolLenient",
        "readWorld",
        "readWorldLenient",
        "readDataObjects",
        "readDataObjectsLenient",
        "readScreen",
        "readScreenMeta",
        "readFlows",
        "readTokens",
        "readComponent",
      ] as const
    ).map((method) => vi.spyOn(fx.store, method));
    expect(await read()).toEqual(first);
    for (const spy of reads) expect(spy).not.toHaveBeenCalled();
  });

  it("shares one cold load between concurrent callers on the same store", async () => {
    await catalog();
    const screens = vi.spyOn(fx.store, "readScreen");
    const cases = vi.spyOn(fx.store, "readUseCases");
    const flows = vi.spyOn(fx.store, "readFlows");
    const [a, b] = await Promise.all([read(), read()]);
    expect(a).toEqual(b);
    expect(screens.mock.calls).toEqual([["catalog"]]);
    expect(cases).toHaveBeenCalledTimes(1);
    expect(flows).toHaveBeenCalledTimes(1);
  });

  it("sees changes to cases and pools immediately without rereading screens or edges", async () => {
    await catalog();
    const first = await read();
    const screens = vi.spyOn(fx.store, "readScreen");
    const meta = vi.spyOn(fx.store, "readScreenMeta");
    const flows = vi.spyOn(fx.store, "readFlows");
    expect(findingsOf(first.result, "coverage.persona").map((f) => f.id)).toEqual([
      "coverage.persona|persona:reader",
    ]);
    await fx.store.writeUseCase(
      analysisCase({ id: "borrow", personas: ["reader"], steps: [mapped("catalog")] }),
    );
    const next = await read();
    expect(next.revision).not.toBe(first.revision);
    expect(findingsOf(next.result, "coverage.persona")).toEqual([]);
    await fx.store.writePersonaPool({
      dimensions: [],
      personas: [{ id: "guest", name: "Guest", traits: {} }],
    });
    const last = await read();
    expect(last.revision).not.toBe(next.revision);
    expect(findingsOf(last.result, "coverage.persona").map((f) => f.id)).toEqual([
      "coverage.persona|persona:guest",
    ]);
    for (const spy of [screens, meta, flows]) expect(spy).not.toHaveBeenCalled();
  });

  it("invalidates metadata and edges independently of the HTML", async () => {
    await catalog();
    await fx.store.writeScreen("detail", html);
    const first = await read();
    const screens = vi.spyOn(fx.store, "readScreen");
    const flows = vi.spyOn(fx.store, "readFlows");
    await fx.store.writeScreenMeta("catalog", { notes: "", tags: [], flow_role: "terminal" });
    const next = await read();
    expect(next.revision).not.toBe(first.revision);
    expect(next.snapshot.screens[0]?.flow_role).toBe("terminal");
    expect(flows).not.toHaveBeenCalled();
    await fx.store.writeFlows([{ from: "catalog.open", event: "tap", to: "detail" }]);
    const last = await read();
    expect(last.revision).not.toBe(next.revision);
    expect(last.snapshot.edges).toEqual([
      { from_screen: "catalog", from_node: "open", event: "tap", to_screen: "detail" },
    ]);
    expect(screens).not.toHaveBeenCalled();
  });

  it("drops deleted screens and loads new nodes when the name returns", async () => {
    await catalog();
    const first = await read();
    await fx.store.deleteScreen("catalog");
    const removed = await read();
    expect(removed.revision).not.toBe(first.revision);
    expect(removed.snapshot.screens).toEqual([]);
    await fx.store.writeScreen("catalog", '<main id="replacement"></main>');
    const [screen] = (await read()).snapshot.screens;
    expect(screen?.nodes?.has("replacement")).toBe(true);
    expect(screen?.nodes?.has("open")).toBe(false);
    expect(screen?.html_hash).not.toBe(first.snapshot.screens[0]?.html_hash);
  });

  it("completes a newly mapped screen after a write and keeps the complete result", async () => {
    await fx.store.writeScreen("catalog", html);
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "borrow" }] });
    await read();
    const steps = [analysisStep("select", { target: { screen: "catalog", node: "missing" } })];
    await setUseCases(fx.store, { use_cases: [{ id: "borrow", steps }] });
    const complete = await read();
    const [screen] = complete.snapshot.screens;
    expect(screen?.html_hash).toEqual(expect.any(String));
    expect(screen?.nodes?.has("open")).toBe(true);
    expect(screen?.nodes?.has("missing")).toBe(false);
    expect(complete.result).toEqual(analyzeSnapshot(complete.snapshot));
    const parse = vi.spyOn(parser, "parseScreen");
    expect(await read()).toEqual(complete);
    expect(parse).not.toHaveBeenCalled();
  });

  it("defers the cold parse of existing mappings until the first read", async () => {
    await catalog();
    const parse = vi.spyOn(parser, "parseScreen");
    await setUseCases(fx.store, { personas: [{ id: "guest", name: "Guest" }] });
    expect(parse).not.toHaveBeenCalled();
    const { snapshot } = await read();
    expect(snapshot.screens[0]?.nodes?.has("open")).toBe(true);
    expect(parse.mock.calls.map(([, name]) => name)).toEqual(["catalog"]);
  });

  it("serves another project while the first project's cold screen read is in flight", async () => {
    await catalog();
    const other = await setupProject();
    try {
      await writeAnalysisPlan(other.store, { useCases: [{ id: "renew" }] });
      const readScreen = fx.store.readScreen.bind(fx.store);
      let during: Loaded | undefined;
      // Hold the first request open until the independent request has returned.
      vi.spyOn(fx.store, "readScreen").mockImplementationOnce(async (name) => {
        during = await analyzeStore(other.store);
        return readScreen(name);
      });
      const first = await read();
      expect(during?.snapshot.useCases.map((c) => c.id)).toEqual(["renew"]);
      expect(first.snapshot.useCases.map((c) => c.id)).toEqual(["borrow"]);
    } finally {
      await other.cleanup();
    }
  });

  const names = numberedIds("shelf", 300);
  async function library(caseCount = 300) {
    for (let i = 0; i < names.length; i += 50) {
      await Promise.all(names.slice(i, i + 50).map((name) => fx.store.writeScreen(name, html)));
    }
    await writeAnalysisPlan(fx.store, {
      useCases: numberedIds("browse", caseCount).map((id, i) => ({
        id,
        steps: [mapped(names[i % names.length]!)],
      })),
    });
  }

  it("yields to the event loop during parsing even when all HTML is ready", async () => {
    await library();
    vi.spyOn(fx.store, "readScreen").mockResolvedValue(html);
    const original = parser.parseScreen;
    let countAtYield: number | undefined;
    const parse = vi.spyOn(parser, "parseScreen").mockImplementationOnce((...args) => {
      setImmediate(() => {
        countAtYield = parse.mock.calls.length;
      });
      return original(...args);
    });
    await read();
    expect(parse).toHaveBeenCalledTimes(300);
    expect(countAtYield).toBeLessThan(300);
  });

  it("keeps at most 64 screen reads in flight", async () => {
    await library();
    let active = 0;
    let peak = 0;
    const readScreen = fx.store.readScreen.bind(fx.store);
    const reads = vi.spyOn(fx.store, "readScreen").mockImplementation(async (name) => {
      peak = Math.max(peak, ++active);
      try {
        return await readScreen(name);
      } finally {
        active--;
      }
    });
    await read();
    expect(reads).toHaveBeenCalledTimes(300);
    expect(peak).toBeLessThanOrEqual(64);
  });

  it("reads and parses exactly one changed screen among 300", async () => {
    await library();
    const parse = vi.spyOn(parser, "parseScreen");
    const first = await read();
    expect(parse).toHaveBeenCalledTimes(300);
    parse.mockClear();
    const screens = vi.spyOn(fx.store, "readScreen");
    await fx.store.writeScreen("shelf-127", '<button id="reserve">Reserve</button>');
    const next = await read();
    expect(next.revision).not.toBe(first.revision);
    expect(screens.mock.calls).toEqual([["shelf-127"]]);
    expect(parse.mock.calls.map(([, name]) => name)).toEqual(["shelf-127"]);
    const changed = next.snapshot.screens[127]!;
    expect(changed.html_hash).not.toBe(first.snapshot.screens[127]?.html_hash);
    expect(changed.nodes?.has("reserve")).toBe(true);
    expect(changed.nodes?.has("open")).toBe(false);
  });

  it("does not invalidate the registry for a token value change", async () => {
    await library();
    await fx.store.writeTokens({ color: { ink: "#111111" } });
    const first = await read();
    const parse = vi.spyOn(parser, "parseScreen");
    await fx.store.writeTokens({ color: { ink: "#333333" } });
    expect((await read()).revision).toBe(first.revision);
    expect(parse).not.toHaveBeenCalled();
  });

  it("uses the registry key for the same components and no token names when tokens.json is unreadable", async () => {
    await catalog();
    await fx.store.writeComponent("card", '<div id="card"></div>');
    await fx.store.writeTokens({ color: { ink: "#111111" } });
    await read();
    const parse = vi.spyOn(parser, "parseScreen");
    await writeFile(join(fx.dir, "design-system/tokens.json"), "{");
    const { snapshot } = await read();
    expect(snapshot.screens[0]?.nodes?.has("open")).toBe(true);
    expect(parse).toHaveBeenCalledTimes(1);

    parse.mockClear();
    await fx.store.writeTokens({ color: {} });
    await read();
    expect(parse).not.toHaveBeenCalled();
  });

  it("keeps unreadable tokens.json out of snapshot.invalid and preserves coverage gaps", async () => {
    await catalog();
    const { result: before } = await read();
    expect(before.findings).toMatchObject([
      {
        id: "coverage.persona|persona:reader",
        check: "coverage.persona",
        severity: "gap",
        refs: ["persona:reader"],
        related: [],
        message: expect.stringContaining("reader"),
      },
    ]);

    await writeFile(join(fx.dir, "design-system/tokens.json"), "{");
    const { snapshot, result } = await read();
    expect(snapshot.invalid).toEqual([]);
    expect(result.findings).toEqual(before.findings);
    expect(result.not_checkable).toEqual([]);
  });

  it("still stops coverage for an unreadable case and names only that plan file", async () => {
    await catalog();
    await writeInvalidCases(fx.dir, ["renew"]);
    const { result: before } = await read();
    expect(findingsOf(before, "coverage.persona")).toEqual([]);
    expect(notCheckableOf(before, "coverage.persona")).toEqual([
      {
        check: "coverage.persona",
        ref: "project",
        data_needed: "readable files: usecases/cases/renew.json",
      },
    ]);

    await writeFile(join(fx.dir, "design-system/tokens.json"), "{");
    const { snapshot, result } = await read();
    expect(snapshot.invalid).toEqual(["usecases/cases/renew.json"]);
    expect(result.findings).toEqual(before.findings);
    expect(result.not_checkable).toEqual(before.not_checkable);
  });

  /** Whether the next call comes from the cache: no file content is read again. */
  async function servedFromCache(previous: Loaded): Promise<void> {
    const reads = (
      [
        "readUseCases",
        "readPersonaPoolLenient",
        "readWorldLenient",
        "readDataObjectsLenient",
        "readScreen",
        "readScreenMeta",
        "readFlows",
        "readTokens",
        "readComponent",
      ] as const
    ).map((method) => vi.spyOn(fx.store, method));
    expect(await read()).toEqual(previous);
    for (const spy of reads) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  }

  it("serves a project without tokens.json from the cache (C37)", async () => {
    await catalog();
    await rm(join(fx.dir, "design-system/tokens.json"), { force: true });
    await servedFromCache(await read());
  });

  it("caches the new result after tokens.json is deleted (C37)", async () => {
    await catalog();
    await fx.store.writeTokens({ color: { ink: "#111111" } });
    const before = await read();
    await rm(join(fx.dir, "design-system/tokens.json"));
    const after = await read();
    // The token names are gone, so the registry and the revision are others.
    expect(after.revision).not.toBe(before.revision);
    await servedFromCache(after);
  });

  it.each([
    ["flows.json", "[]"],
    ["screens/catalog.meta.json", '{"notes":"","tags":[],"flow_role":"start"}'],
    ["screens/catalog.html", html],
  ])("follows %s from readable to broken and back (C29)", async (file, good) => {
    await catalog();
    const path = join(fx.dir, file);
    // Deep nesting is what makes the parser fail.
    const bad = file.endsWith(".html") ? "<div>".repeat(20_000) : "{";
    const state = async () => {
      const { unreadable, result } = await analyzeStore(fx.store);
      return { unreadable, result };
    };
    await writeFile(path, bad);
    const broken = await state();
    expect(broken.unreadable).toEqual([file]);
    expect((await state()).unreadable).toEqual([file]);
    await writeFile(path, good);
    const repaired = await state();
    expect(repaired.unreadable).toEqual([]);
    await writeFile(path, bad);
    expect(await state()).toEqual(broken);
  });

  it.each([
    ["flows.json", "readFlows"],
    ["screens/catalog.meta.json", "readScreenMeta"],
  ] as const)("does not remember a read error of %s that goes away (C34)", async (file, read) => {
    await catalog();
    await fx.store.writeFlows([]);
    const failure = Object.assign(new Error("too many open files"), { code: "EMFILE" });
    vi.spyOn(fx.store, read).mockRejectedValueOnce(failure);
    expect((await analyzeStore(fx.store)).unreadable).toEqual([file]);
    // Nothing on disk changes between the two calls.
    const second = await analyzeStore(fx.store);
    expect(second.unreadable).toEqual([]);
    expect(second.result).toEqual(analyzeSnapshot(second.snapshot));
  });

  it.each([
    ["flows.json", "readFlows"],
    ["screens/catalog.meta.json", "readScreenMeta"],
  ] as const)(
    "does not parse an unparsable %s again until it changes (C34)",
    async (file, read) => {
      await catalog();
      await fx.store.writeFlows([]);
      await writeFile(join(fx.dir, file), "{");
      expect((await analyzeStore(fx.store)).unreadable).toEqual([file]);
      await writeAnalysisPlan(fx.store, { useCases: [{ id: "renew" }] });
      const spy = vi.spyOn(fx.store, read);
      const next = await analyzeStore(fx.store);
      expect(next.unreadable).toEqual([file]);
      expect(next.snapshot.useCases.map((c) => c.id)).toContain("renew");
      expect(spy).not.toHaveBeenCalled();
    },
  );

  it.each(["component", "token"])(
    "reparses only node mappings when adding a %s name",
    async (kind) => {
      await library();
      await fx.store.writeScreen("help", html);
      await fx.store.writeScreen("index", html);
      await fx.store.writeUseCase(
        analysisCase({
          id: "index",
          steps: [analysisStep("visit", { target: { screen: "index" } })],
        }),
      );
      const first = await read();
      const parse = vi.spyOn(parser, "parseScreen");
      if (kind === "component") await fx.store.writeComponent("card", '<div id="card"></div>');
      else await fx.store.writeTokens({ color: { ink: "#111111" } });
      const next = await read();
      expect(next.revision).not.toBe(first.revision);
      expect(parse.mock.calls.map(([, name]) => name).sort()).toEqual(names);
      expect(next.snapshot.screens.map((s) => s.html_hash)).toEqual(
        first.snapshot.screens.map((s) => s.html_hash),
      );
    },
  );

  it("meets the cold, unchanged and single-change CI budgets for 1,000 cases, 300 screens and 3,000 edges", async () => {
    await library(1_000);
    await fx.store.writeFlows(
      names.flatMap((name, i) =>
        Array.from({ length: 10 }, (_, j) => ({
          from: `${name}.link-${j}`,
          event: "tap",
          to: names[(i + j + 1) % names.length]!,
        })),
      ),
    );
    async function measure(target: "cold" | "unchanged" | "oneFileChanged") {
      const start = performance.now();
      const entry = await read();
      const elapsed = performance.now() - start;
      expect(elapsed, target).toBeLessThanOrEqual(
        PERFORMANCE_TARGETS_MS[target] * CI_PERFORMANCE_FACTOR,
      );
      expect(entry.snapshot.useCases).toHaveLength(1_000);
      expect(entry.snapshot.edges).toHaveLength(3_000);
      expect(entry.snapshot.screens.filter((s) => s.nodes?.has("open"))).toHaveLength(300);
      return entry.revision;
    }
    const cold = await measure("cold");
    expect(await measure("unchanged")).toBe(cold);
    await fx.store.writeScreen("shelf-001", '<button id="open">Open shelf</button>');
    expect(await measure("oneFileChanged")).not.toBe(cold);
  }, 30_000);
});
