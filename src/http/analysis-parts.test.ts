import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Metrics } from "../analysis/index.js";
import { startDaemon, type DaemonHandle } from "../daemon/start.js";
import {
  analysisCase,
  analysisStep,
  numberedIds,
  screenStep,
  setupArtisignHome,
  setupProject,
  writeAnalysisPlan,
  writeInvalidCases,
  type ArtisignHomeFixture,
  type ProjectFixture,
} from "../tools/test-fixtures.js";
import * as version from "../version.js";

// The response shapes of the four parts. ADR-019 §14 and C11 fix their content, not every key name.
type Labels = { titles: Record<string, string>; groups: Record<string, string> };
type Coverage = Labels & {
  personas: { id: string; generated: boolean; use_cases: string[] }[];
  dimensions: {
    id: string;
    scope: "personas" | "constellations";
    values: { id: string; use_cases: string[]; any: string[] }[];
  }[];
};
type Lifecycle = Labels & {
  data_objects: Record<"create" | "read" | "update" | "delete" | "unknown", string[]> &
    { id: string }[];
};
type Cost = Labels & {
  metrics: Metrics;
  frequency: Record<string, string>;
  limits: { frequent_steps: number };
  factors: Record<string, number>;
};
type Graph = Labels & {
  nodes: { ref: string; title: string }[];
  edges: { from: string; to: string; kind: string; count?: number; objects?: string[] }[];
  families: Record<string, string>;
};
const PARTS = ["coverage", "lifecycle", "cost", "graph"] as const;

describe("GET /api/analysis parts", () => {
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

  const get = (part: string, headers?: Record<string, string>) =>
    fetch(`http://127.0.0.1:${daemon!.port}/api/analysis?part=${part}`, { headers });

  async function read<T>(part: string): Promise<T> {
    const response = await get(part);
    expect(response.status).toBe(200);
    return (await response.json()) as T;
  }

  it.each([
    ["coverage", { personas: [], dimensions: [] }],
    ["lifecycle", { data_objects: [] }],
    ["cost", { metrics: { use_cases: [], families: [], journeys: [] }, frequency: {} }],
    ["graph", { nodes: [], edges: [] }],
  ])("returns an empty %s for an empty project", async (part, expected) => {
    expect(await read(part)).toMatchObject({ ...expected, titles: {}, groups: {} });
  });

  it("names the covering use cases per persona and dimension value", async () => {
    await writeAnalysisPlan(fx.store, {
      dimensions: [
        {
          id: "age",
          values: ["adult", "child", "senior"].map((id) => ({ id, label: id.toUpperCase() })),
        },
        {
          id: "branch-size",
          name: "Size of the branch",
          scope: "constellations",
          values: ["large", "small"].map((id) => ({ id, label: id })),
        },
      ],
      personas: [
        { id: "adult-ana", name: "Ana", traits: { age: "adult" } },
        { id: "child-cem", traits: { age: "child" } },
        { id: "gen-senior", traits: { age: "senior" }, generated: true },
        { id: "plain-pat" },
      ],
      constellations: [{ id: "small-branch", name: "Village library", traits: { "branch-size": "small" } }],
      useCases: [
        {
          id: "borrow",
          group: "Lending",
          personas: ["adult-ana"],
          constellations: ["small-branch"],
        },
        { id: "read", personas: ["plain-pat"] },
        {
          id: "renew",
          personas: ["adult-ana"],
          variants: [{ id: "kid", title: "Kid", when: { age: ["child"] } }],
        },
      ],
    });
    const body = await read<Coverage>("coverage");
    expect(body.personas).toEqual([
      { id: "adult-ana", generated: false, use_cases: ["borrow", "renew"] },
      { id: "child-cem", generated: false, use_cases: [] },
      { id: "gen-senior", generated: true, use_cases: [] },
      { id: "plain-pat", generated: false, use_cases: ["read"] },
    ]);
    expect(body.dimensions).toEqual([
      {
        id: "age",
        scope: "personas",
        values: [
          { id: "adult", use_cases: ["borrow", "renew"], any: ["read"] },
          { id: "child", use_cases: ["renew"], any: ["read"] },
          { id: "senior", use_cases: [], any: ["read"] },
        ],
      },
      {
        id: "branch-size",
        scope: "constellations",
        values: [
          { id: "large", use_cases: [], any: [] },
          { id: "small", use_cases: ["borrow"], any: [] },
        ],
      },
    ]);
    expect(body.groups).toEqual({ borrow: "Lending" });
    expect(body.titles).toMatchObject({
      "use_case:borrow": "borrow",
      "persona:adult-ana": "Ana",
      "dimension:age/adult": "ADULT",
      "dimension:branch-size": "Size of the branch",
      "constellation:small-branch": "Village library",
    });
  });

  it("lists the use cases per operation of each data object", async () => {
    const data = (before: boolean) => ({
      data: [{ object: "loan", ...(before ? { before: { open: true } } : {}) }],
    });
    await writeAnalysisPlan(fx.store, {
      dataObjects: [{ id: "loan", name: "Loan" }],
      useCases: [
        { id: "audit", steps: [analysisStep("check-loan")] },
        { id: "borrow", creates: ["loan"] },
        { id: "list", reads: ["loan"] },
        { id: "renew", reads: ["loan"], creates: ["loan"] },
        { id: "return", steps: [analysisStep("close", data(true))] },
      ],
    });
    const body = await read<Lifecycle>("lifecycle");
    expect(body.data_objects.find((o) => o.id === "loan")).toEqual({
      id: "loan",
      create: ["borrow"],
      read: ["list", "renew"],
      update: ["renew"],
      delete: ["return"],
      unknown: ["use_case:audit/check-loan"],
    });
    const ids = body.data_objects.map((o) => o.id);
    expect(ids).toEqual([...ids].sort());
    expect(body.titles).toMatchObject({ "data_object:loan": "Loan", "use_case:borrow": "borrow" });
  });

  it("returns all metrics uncapped, with frequency, limit and factors", async () => {
    const ids = numberedIds("renew", 25);
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: ids.map((id, i) => ({
        id,
        ...(i === 0 ? { frequency: "weekly" } : {}),
        steps: [
          analysisStep("open", { actor: "reader", target: { screen: "home" } }),
          analysisStep("save"),
        ],
      })),
    });
    await fx.store.writeScreen("home", "<div>Home</div>");
    const body = await read<Cost>("cost");
    expect(body.metrics.use_cases.map((m) => m.id)).toEqual(ids);
    expect(body.metrics.use_cases[0]).toMatchObject({
      user_steps: 1,
      steps: 2,
      weighted_cost: { value: 52, basis: "estimate" },
    });
    expect(body.metrics.families).toEqual([{ screen: "home", variants: 0, use_cases: ids }]);
    expect(body.frequency).toEqual({ "renew-000": "weekly" });
    expect(body.limits).toEqual({ frequent_steps: 7 });
    expect(body.factors).toEqual({ daily: 365, weekly: 52, monthly: 12, seasonal: 4, once: 1 });
    expect(body.titles["use_case:renew-024"]).toBe("renew-024");
  });

  it("draws use cases and screen families with uses, flow and provides edges", async () => {
    const example = { code: "a" };
    const items = (object: string) => [{ object, example }];
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: [
        {
          id: "request-loan",
          title: "Request a loan",
          group: "Lending",
          inputs: items("request"),
          outputs: items("loan"),
          steps: [analysisStep("ask", { actor: "reader", target: { screen: "home" } })],
        },
        {
          id: "collect",
          title: "Collect the book",
          inputs: items("loan"),
          outputs: items("receipt"),
          steps: [analysisStep("take", { actor: "reader", target: { screen: "catalog-list" } })],
        },
      ],
    });
    for (const name of ["home", "catalog", "catalog-list"]) {
      await fx.store.writeScreen(name, `<div id="go">${name}</div>`);
    }
    await fx.store.writeScreenMeta("catalog-list", {
      notes: "",
      tags: [],
      variant_of: "catalog",
      variant_kind: "overlay",
    });
    await fx.store.writeFlows([
      { from: "home.go", event: "tap", to: "catalog-list" },
      { from: "catalog-list.go", event: "tap", to: "catalog" },
    ]);
    const body = await read<Graph>("graph");
    const key = (e: Graph["edges"][number]) => `${e.kind} ${e.from} ${e.to}`;
    expect([...body.edges].sort((a, b) => (key(a) < key(b) ? -1 : 1))).toEqual([
      { from: "screen:home", to: "screen:catalog", kind: "flow", count: 1 },
      {
        from: "use_case:request-loan",
        to: "use_case:collect",
        kind: "provides",
        objects: ["loan"],
      },
      { from: "use_case:collect", to: "screen:catalog", kind: "uses", count: 1 },
      { from: "use_case:request-loan", to: "screen:home", kind: "uses", count: 1 },
    ]);
    expect([...body.nodes].sort((a, b) => (a.ref < b.ref ? -1 : 1))).toEqual([
      { ref: "screen:catalog", title: "catalog" },
      { ref: "screen:home", title: "home" },
      { ref: "use_case:collect", title: "Collect the book" },
      { ref: "use_case:request-loan", title: "Request a loan" },
    ]);
    expect(body.groups).toEqual({ "request-loan": "Lending" });
  });

  it("maps every variant ref straight to its family, including unused screens", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "reader" }],
      useCases: [{ id: "browse", steps: [screenStep("filters-empty")] }],
    });
    for (const name of ["catalog", "filters", "filters-empty", "desk", "receipt"]) {
      await fx.store.writeScreen(name, `<div>${name}</div>`);
    }
    for (const [name, variant_of, variant_kind] of [
      ["filters", "catalog", "overlay"],
      ["filters-empty", "filters", "state"],
      ["receipt", "desk", "step"],
    ] as const) {
      await fx.store.writeScreenMeta(name, { notes: "", tags: [], variant_of, variant_kind });
    }
    expect((await read<Graph>("graph")).families).toEqual({
      "screen:filters": "screen:catalog",
      "screen:filters-empty": "screen:catalog",
      "screen:receipt": "screen:desk",
    });
  });

  it("sends an empty family map when every screen is its own root", async () => {
    await fx.store.writeScreen("desk", "<div>Desk</div>");
    expect((await read<Graph>("graph")).families).toEqual({});
  });

  it("provides also from a case that only changes an object, and counts an inherited step once (C22.3)", async () => {
    const loan = { object: "loan", example: { code: "a" } };
    const target = { screen: "home" };
    await writeAnalysisPlan(fx.store, {
      dimensions: [{ id: "age", values: [{ id: "child", label: "Child" }] }],
      personas: [{ id: "reader", traits: { age: "child" } }],
      useCases: [
        {
          id: "renew",
          inputs: [{ object: "card", example: { code: "a" } }],
          steps: [
            analysisStep("extend", {
              actor: "reader",
              target,
              data: [{ object: "loan", before: { due: "May" }, after: { due: "June" } }],
            }),
          ],
          variants: [{ id: "kid", title: "Kid", when: { age: ["child"] } }],
        },
        { id: "return", inputs: [loan] },
      ],
    });
    await fx.store.writeScreen("home", '<div id="go">home</div>');
    const { edges } = await read<Graph>("graph");
    expect(edges).toContainEqual({
      from: "use_case:renew",
      to: "use_case:return",
      kind: "provides",
      objects: ["loan"],
    });
    expect(edges.filter(({ kind }) => kind === "uses")).toEqual([
      { from: "use_case:renew", to: "screen:home", kind: "uses", count: 1 },
    ]);
  });

  it("counts every flow between two families, also from one node by event or into another variant", async () => {
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "browse" }] });
    for (const name of ["home", "catalog", "catalog-list"]) {
      await fx.store.writeScreen(name, `<div id="go">${name}</div>`);
    }
    await fx.store.writeScreenMeta("catalog-list", {
      notes: "",
      tags: [],
      variant_of: "catalog",
      variant_kind: "overlay",
    });
    await fx.store.writeFlows([
      { from: "home.go", event: "tap", to: "catalog" },
      { from: "home.go", event: "longpress", to: "catalog" },
      { from: "home.go", event: "longpress", to: "catalog-list" },
    ]);
    const { edges } = await read<Graph>("graph");
    expect(edges).toEqual([
      { from: "screen:home", to: "screen:catalog", kind: "flow", count: 3 },
    ]);
  });

  it.each(PARTS)("carries the revision and the warnings on %s (C22.5)", async (part) => {
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "browse" }] });
    const { revision } = await read<{ revision: string }>("findings");
    expect(await read(part)).toMatchObject({ revision, warnings: [] });

    await writeInvalidCases(fx.dir, ["borrow"]);
    expect(await read(part)).toMatchObject({
      warnings: [
        expect.objectContaining({ kind: "invalid_file", target: "usecases/cases/borrow.json" }),
      ],
    });
  });

  it.each(PARTS)("tags %s and answers 304 until a case or the version changes (C29.3)", async (part) => {
    await writeAnalysisPlan(fx.store, { useCases: [{ id: "browse" }] });
    const first = await get(part);
    expect(first.status).toBe(200);
    const tag = first.headers.get("etag")!;
    expect(tag).toMatch(/^"[^"]+"$/);

    // Seam: the tag reads `readVersion` per request.
    const spy = vi.spyOn(version, "readVersion").mockReturnValue("0.0.1");
    try {
      const updated = await get(part, { "If-None-Match": tag });
      expect(updated.status).toBe(200);
      expect(updated.headers.get("etag")).not.toBe(tag);
    } finally {
      spy.mockRestore();
    }

    const dir = join(fx.dir, "usecases", "validations");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "browse.json"), JSON.stringify({ results: [] }));
    const unchanged = await get(part, { "If-None-Match": tag });
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");

    await fx.store.writeUseCase(analysisCase({ id: "renew" }));
    const changed = await get(part, { "If-None-Match": tag });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(tag);
  });
});
