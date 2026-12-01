import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupProject, type ProjectFixture } from "./test-fixtures.js";
import { writeHtml, patchHtml, setFlow } from "./writes.js";
import { findNodes, getScreen } from "./reads.js";
import { writeMockup } from "./mockups.js";
import { renderScreenDocument } from "./render-context.js";
import { ToolError } from "./types.js";

type W = { kind: string; target?: string; message: string };
const warningsOf = (res: Record<string, unknown>, kind: string): W[] => ((res.warnings as W[]) ?? []).filter((w) => w.kind === kind);

const NAV = (target: (id: string) => string): string =>
  `<nav id="nav" style="display: flex"><a id="nav-today"${target("today")}>Today</a><a id="nav-plants"${target("plants")}>Plants</a></nav>` +
  `<template data-variant="plants"><nav id="nav" style="display: flex"><a id="nav-today"${target("today")}>Today</a><a id="nav-plants"${target("plants")}>Plants</a></nav></template>`;

describe("flows on nodes inside a component definition (CHR-1348)", () => {
  let fx: ProjectFixture;

  const screen = (name: string, body = `<div class="$nav" id="bar"></div>`): Promise<Record<string, unknown>> =>
    writeHtml(fx.store, { screen: name, mode: "create", title: name, html_aug: `<main id="root">${body}</main>` });

  beforeEach(async () => {
    fx = await setupProject();
    await writeHtml(fx.store, { screen: "nav", mode: "create", kind: "component", html_aug: NAV(() => "") });
    await screen("today");
    await screen("plants");
  });
  afterEach(() => fx.cleanup());

  it("write_html kind component with data-flow-target puts an edge on every screen using it", async () => {
    await writeHtml(fx.store, { screen: "nav", mode: "replace", kind: "component", html_aug: NAV((id) => ` data-flow-target="${id}"`) });
    const flows = await fx.store.readFlows();
    expect(flows).toEqual([
      { from: "plants.bar--nav-today", event: "tap", to: "today", to_kind: "screen" },
      { from: "plants.bar--nav-plants", event: "tap", to: "plants", to_kind: "screen" },
      { from: "today.bar--nav-today", event: "tap", to: "today", to_kind: "screen" },
      { from: "today.bar--nav-plants", event: "tap", to: "plants", to_kind: "screen" },
    ]);
    const today = (await getScreen(fx.store, { screen: "today" })) as { flow_count: number };
    expect(today.flow_count).toBe(2);
    const found = (await findNodes(fx.store, { where: [{ kind: "has_flow" }] })) as { nodes: { node: string }[] };
    expect(found.nodes.map((m) => m.node).sort()).toEqual(["plants.bar", "today.bar"]);
  });

  it("the render carries the edge as data-flow-target, so the preview click-through needs nothing else", async () => {
    await writeHtml(fx.store, { screen: "nav", mode: "replace", kind: "component", html_aug: NAV((id) => ` data-flow-target="${id}"`) });
    const { documentHtml } = await renderScreenDocument(fx.store, "today", { fontMode: "url" });
    expect(documentHtml).toMatch(/id="bar--nav-plants"[^>]*data-flow-target="plants"|data-flow-target="plants"[^>]*id="bar--nav-plants"/);
  });

  it("set_flow on a definition node sets it in every variant that has the node, and on a node in one variant only there", async () => {
    const res = await setFlow(fx.store, { node: "component:nav#default.nav-plants", flow: { from: "", event: "tap", to: "plants", to_kind: "screen" } });
    expect(res.variants).toEqual(["default", "plants"]);
    expect(await fx.store.readComponent("nav")).toContain(`<a id="nav-plants" data-flow-target="plants">`);
    expect((await fx.store.readFlows()).map((f) => f.from)).toEqual(["plants.bar--nav-plants", "today.bar--nav-plants"]);

    await setFlow(fx.store, { node: "component:nav#default.nav-plants", flow: { from: "", event: "longpress", to: "today", to_kind: "screen" } });
    expect(await fx.store.readFlows()).toContainEqual({ from: "today.bar--nav-plants", event: "longpress", to: "today", to_kind: "screen" });

    await setFlow(fx.store, { node: "component:nav#default.nav-plants", flow: null });
    expect(await fx.store.readFlows()).toEqual([]);
    expect(await fx.store.readComponent("nav")).not.toContain("data-flow");
  });

  it("an instance's variant picks which template's flows it gets", async () => {
    await setFlow(fx.store, { node: "component:nav#plants.nav-today", flow: { from: "", event: "tap", to: "today", to_kind: "screen" } });
    await screen("sitter", `<div class="$nav" data-variant="plants" id="bar"></div>`);
    const froms = (await fx.store.readFlows()).map((f) => f.from).sort();
    expect(froms).toEqual(["plants.bar--nav-today", "sitter.bar--nav-today", "today.bar--nav-today"]);
  });

  it("a screen written after the definition gets the edges too, and a deleted instance takes them along", async () => {
    await setFlow(fx.store, { node: "component:nav#default.nav-plants", flow: { from: "", event: "tap", to: "plants", to_kind: "screen" } });
    await screen("sitter");
    expect((await fx.store.readFlows()).map((f) => f.from)).toContain("sitter.bar--nav-plants");
    await patchHtml(fx.store, { target: { kind: "node", node: "sitter.bar" }, operation: "delete" });
    expect((await fx.store.readFlows()).map((f) => f.from)).not.toContain("sitter.bar--nav-plants");
  });

  it("the instance's own flow wins on the root and is not duplicated", async () => {
    await writeHtml(fx.store, {
      screen: "nav",
      mode: "replace",
      kind: "component",
      html_aug: `<a id="chip" data-flow-target="plants">Chip</a>`,
    });
    await screen("sitter", `<div class="$nav" id="bar" data-flow-target="today"></div>`);
    const sitter = (await fx.store.readFlows()).filter((f) => f.from.startsWith("sitter."));
    expect(sitter).toEqual([{ from: "sitter.bar", event: "tap", to: "today", to_kind: "screen" }]);
  });

  it("warns unknown_flow_target for an unknown screen from set_flow and write_html, and keeps the edge", async () => {
    const viaSetFlow = await setFlow(fx.store, { node: "component:nav#default.nav-plants", flow: { from: "", event: "tap", to: "ghost", to_kind: "screen" } });
    const warnings = warningsOf(viaSetFlow, "unknown_flow_target");
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({ target: "component:nav#default.nav-plants" });
    expect(warnings[0]!.message).toContain("ghost");
    expect((await fx.store.readFlows()).some((f) => f.to === "ghost")).toBe(true);

    const viaWrite = await writeHtml(fx.store, { screen: "nav", mode: "replace", kind: "component", html_aug: `<a id="x" data-flow-target="nowhere">X</a>` });
    expect(warningsOf(viaWrite, "unknown_flow_target").map((w) => w.target)).toEqual(["component:nav#default.x"]);
  });

  it("patch_html replace with a flow on a definition node is stored and warns on an unknown target", async () => {
    const res = await patchHtml(fx.store, {
      target: { kind: "node", node: "component:nav#default.nav-today" },
      operation: "replace",
      html_aug: `<a id="nav-today" data-flow-target="ghost">Today</a>`,
    });
    expect(warningsOf(res, "unknown_flow_target")).toHaveLength(1);
    expect((await fx.store.readFlows()).map((f) => f.from)).toContain("today.bar--nav-today");
  });

  it("patch_html set_attr data-flow-target on a definition node still points at set_flow", async () => {
    await expect(
      patchHtml(fx.store, {
        target: { kind: "node", node: "component:nav#default.nav-today" },
        operation: "set_attr",
        attr: { name: "data-flow-target", value: "today" },
      }),
    ).rejects.toThrow(/use set_flow/);
  });

  it("a flow on a pattern is never stored silently: set_flow refuses, write_html and patch_html warn", async () => {
    await expect(
      setFlow(fx.store, { node: "pattern:hero.cta", flow: { from: "", event: "tap", to: "today", to_kind: "screen" } }),
    ).rejects.toBeInstanceOf(ToolError);
    const res = await writeHtml(fx.store, { screen: "hero", mode: "create", kind: "pattern", html_aug: `<div id="r"><a id="cta" data-flow-target="today">Go</a></div>` });
    expect(warningsOf(res, "suspicious_attr")).toHaveLength(1);
    const patched = await patchHtml(fx.store, {
      target: { kind: "node", node: "pattern:hero.cta" },
      operation: "replace",
      html_aug: `<a id="cta" data-flow-target="today">Go</a>`,
    });
    expect(warningsOf(patched, "suspicious_attr")).toHaveLength(1);
  });

  it("write_mockup warns instead of silently dropping a data-flow-target", async () => {
    const res = await writeMockup(fx.store, { mockup: "m", variant: "a", mode: "create", html: `<a data-flow-target="today">x</a>` });
    expect(warningsOf(res, "suspicious_attr")).toHaveLength(1);
    const clean = await writeMockup(fx.store, { mockup: "m", variant: "b", mode: "create", html: `<a>x</a>` });
    expect(clean.warnings).toBeUndefined();
  });
});
