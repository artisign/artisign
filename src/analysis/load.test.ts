import { rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as parser from "../model/parser.js";
import {
  analysisStep,
  notCheckableOf,
  setupProject,
  writeAnalysisPlan,
  writeInvalidCases,
  type ProjectFixture,
} from "../tools/test-fixtures.js";
import { writeHtml } from "../tools/writes.js";
import { analyzeSnapshot, loadSnapshot, type Snapshot } from "./index.js";

describe("loadSnapshot", () => {
  let fx: ProjectFixture;

  beforeEach(async () => {
    fx = await setupProject();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it("lists markup the parser fails on as invalid and reports none of its nodes (C29.2)", async () => {
    const deep = "<div>".repeat(20_000);
    const registry = {
      componentNames: new Set<string>(),
      tokenPaths: new Set<string>(),
      tokenFlatNames: new Set<string>(),
    };
    // The precondition of the row: this markup is one the parser cannot read.
    expect(() => parser.parseScreen(deep, "catalog", registry)).toThrow();
    await fx.store.writeScreen("catalog", deep);
    const steps = [analysisStep("open", { target: { screen: "catalog", node: "borrow" } })];
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "browse", steps }] });
    const snapshot = await loadSnapshot(fx.store);
    expect(snapshot.invalid).toEqual(["screens/catalog.html"]);
    expect(snapshot.screens.find((s) => s.name === "catalog")?.nodes).toBeUndefined();
    const { findings } = analyzeSnapshot(snapshot);
    expect(findings.filter((f) => f.check === "mapping.missing_screen")).toEqual([]);
  });

  it("reads empty lists when the use case and screen directories are absent", async () => {
    await rmdir(join(fx.dir, "screens"));
    expect(await loadSnapshot(fx.store)).toEqual({
      useCases: [],
      dimensions: [],
      personas: [],
      entities: [],
      constellations: [],
      dataObjects: [],
      stages: [],
      journeys: [],
      screens: [],
      edges: [],
      invalid: [],
    });
  });

  it("loads the pools and complete cases in id order, including branches and variants", async () => {
    const expected = await writeAnalysisPlan(fx.store, {
      dimensions: [{ id: "membership", values: [{ id: "child", label: "Child" }] }],
      personas: [{ id: "reader", traits: { membership: "child" } }],
      entities: [{ id: "west-copy", object: "copy" }],
      constellations: [
        { id: "west-branch", relationships: [{ from: "reader", type: "holds", to: "west-copy" }] },
      ],
      dataObjects: [
        { id: "copy", name: "Library copy", fields: [{ name: "title", type: "string" }] },
      ],
      useCases: [
        { id: "return", reads: ["copy"] },
        {
          id: "borrow",
          personas: ["reader"],
          constellations: ["west-branch"],
          frequency: "weekly",
          steps: [analysisStep("select")],
          branches: [
            {
              id: "busy",
              title: "Copy on loan",
              from: "select",
              when: [{ subject: "west-copy", property: "available", value: false }],
              steps: [analysisStep("wait")],
            },
          ],
          variants: [{ id: "junior", title: "Junior", when: { membership: ["child"] } }],
        },
      ],
    });
    const snapshot: Snapshot = await loadSnapshot(fx.store);
    expect(snapshot.useCases.map((c) => c.id)).toEqual(["borrow", "return"]);
    expect(snapshot.useCases).toEqual(expected.useCases);
    for (const pool of [
      "dimensions",
      "personas",
      "entities",
      "constellations",
      "dataObjects",
    ] as const) {
      expect(snapshot[pool]).toHaveLength(expected[pool].length);
      for (const entry of expected[pool]) expect(snapshot[pool]).toContainEqual(entry);
    }
    expect(snapshot.invalid).toEqual([]);
  });

  it("reads every sidecar, drops dangling variant links and defaults missing sidecars", async () => {
    const { store } = fx;
    for (const name of ["receipt", "orphan", "help", "catalog-empty", "catalog"]) {
      await store.writeScreen(name, '<main id="root"></main>');
    }
    const meta = { notes: "", tags: [] };
    await store.writeScreenMeta("catalog", { ...meta, flow_role: "start" });
    await store.writeScreenMeta("catalog-empty", {
      ...meta,
      variant_of: "catalog",
      variant_kind: "state",
    });
    await store.writeScreenMeta("orphan", { ...meta, variant_of: "gone", variant_kind: "overlay" });
    await store.writeScreenMeta("receipt", { ...meta, flow_role: "terminal" });
    const reads = vi.spyOn(store, "readScreen");
    expect((await loadSnapshot(store)).screens).toEqual([
      { name: "catalog", flow_role: "start" },
      { name: "catalog-empty", variant_of: "catalog", variant_kind: "state" },
      { name: "help" },
      { name: "orphan" },
      { name: "receipt", flow_role: "terminal" },
    ]);
    expect(reads).not.toHaveBeenCalled();
  });

  it("hashes mapped HTML but parses only node targets, including branch and variant fills", async () => {
    const { store } = fx;
    await store.writeComponent("card", '<div id="card"><span data-slot="title"></span></div>');
    await store.writeScreen("catalog", '<main id="books"></main>');
    await store.writeScreen(
      "detail",
      '<main id="root"><div id="book" class="$card"><b id="fill" data-slot="title"><i id="title">Emma</i></b></div></main>',
    );
    await store.writeScreen("help", '<main id="info"></main>');
    await store.writeScreen("reserve", '<button id="hold">Reserve</button>');
    await writeAnalysisPlan(store, {
      useCases: [
        {
          id: "borrow",
          steps: [analysisStep("browse", { target: { screen: "catalog" } })],
          branches: [
            {
              id: "busy",
              title: "On loan",
              when: [{ subject: "system", property: "busy", value: true }],
              steps: [analysisStep("wait", { target: { screen: "reserve", node: "hold" } })],
            },
          ],
          variants: [
            {
              id: "junior",
              title: "Junior",
              when: { membership: ["child"] },
              steps: [
                {
                  op: "append",
                  step: analysisStep("inspect", { target: { screen: "detail", node: "title" } }),
                },
              ],
            },
          ],
        },
      ],
    });
    const parse = vi.spyOn(parser, "parseScreen");
    const snapshot: Snapshot = await loadSnapshot(store);
    expect(parse.mock.calls.map(([, name]) => name).sort()).toEqual(["detail", "reserve"]);
    const [catalog, detail, help, reserve] = snapshot.screens;
    expect(catalog).toEqual({ name: "catalog", html_hash: expect.any(String) });
    expect(help).toEqual({ name: "help" });
    expect(detail?.html_hash).toEqual(expect.any(String));
    expect(reserve?.html_hash).toEqual(expect.any(String));
    for (const id of ["root", "book", "fill", "title"]) expect(detail?.nodes?.has(id)).toBe(true);
    expect(reserve?.nodes?.has("hold")).toBe(true);
  });

  it("reads ordinary and expanded component edges from flows.json even on unmapped screens", async () => {
    const { store } = fx;
    await store.writeScreen("detail", '<main id="book"></main>');
    await store.writeComponent(
      "nav",
      '<nav id="links"><a id="open" data-flow-target="detail">Book</a></nav>',
    );
    await writeHtml(store, {
      screen: "catalog",
      mode: "create",
      title: "Catalog",
      html_aug:
        '<main id="root"><div class="$nav" id="bar"></div><button id="more" data-flow-trigger="hover" data-flow-target="detail">More</button></main>',
    });
    const reads = vi.spyOn(store, "readScreen");
    const { edges } = await loadSnapshot(store);
    expect(edges).toHaveLength(2);
    expect(edges).toContainEqual({
      from_screen: "catalog",
      from_node: "bar--open",
      event: "tap",
      to_screen: "detail",
    });
    expect(edges).toContainEqual({
      from_screen: "catalog",
      from_node: "more",
      event: "hover",
      to_screen: "detail",
    });
    expect(reads).not.toHaveBeenCalled();
  });

  it("lists unreadable cases and pools by sorted relative path while keeping valid data", async () => {
    const { dir, store } = fx;
    await writeAnalysisPlan(store, { useCases: [{ id: "borrow" }], personas: [{ id: "reader" }] });
    await writeInvalidCases(dir, ["return"]);
    await writeFile(join(dir, "usecases/cases/renew.json"), '{"id":"renew"}');
    await writeFile(join(dir, "usecases/world.json"), "{");
    await writeFile(join(dir, "usecases/data-objects.json"), "{");
    const snapshot: Snapshot = await loadSnapshot(store);
    expect(snapshot.useCases.map((c) => c.id)).toEqual(["borrow"]);
    expect(snapshot.personas.map((p) => p.id)).toEqual(["reader"]);
    expect(snapshot.invalid).toEqual([
      "usecases/cases/renew.json",
      "usecases/cases/return.json",
      "usecases/data-objects.json",
      "usecases/world.json",
    ]);
    const result = analyzeSnapshot(snapshot);
    expect(notCheckableOf(result, "coverage.persona")).toEqual([
      {
        check: "coverage.persona",
        ref: "project",
        data_needed:
          "readable files: usecases/cases/renew.json, usecases/cases/return.json, usecases/data-objects.json",
      },
    ]);
  });
});
