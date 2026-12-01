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
  `<nav id="nav" style="display: flex"><a id="nav-menu"${target("menu")}>Menu</a><a id="nav-orders"${target("orders")}>Orders</a></nav>` +
  `<template data-variant="orders"><nav id="nav" style="display: flex"><a id="nav-menu"${target("menu")}>Menu</a><a id="nav-orders"${target("orders")}>Orders</a></nav></template>`;

describe("flows on nodes inside a component definition (CHR-1348)", () => {
  let fx: ProjectFixture;

  const screen = (name: string, body = `<div class="$nav" id="bar"></div>`): Promise<Record<string, unknown>> =>
    writeHtml(fx.store, { screen: name, mode: "create", title: name, html_aug: `<main id="root">${body}</main>` });

  beforeEach(async () => {
    fx = await setupProject();
    await writeHtml(fx.store, { screen: "nav", mode: "create", kind: "component", html_aug: NAV(() => "") });
    await screen("menu");
    await screen("orders");
  });
  afterEach(() => fx.cleanup());

  it("write_html kind component with data-flow-target puts an edge on every screen using it", async () => {
    await writeHtml(fx.store, { screen: "nav", mode: "replace", kind: "component", html_aug: NAV((id) => ` data-flow-target="${id}"`) });
    const flows = await fx.store.readFlows();
    expect(flows).toEqual([
      { from: "menu.bar--nav-menu", event: "tap", to: "menu", to_kind: "screen" },
      { from: "menu.bar--nav-orders", event: "tap", to: "orders", to_kind: "screen" },
      { from: "orders.bar--nav-menu", event: "tap", to: "menu", to_kind: "screen" },
      { from: "orders.bar--nav-orders", event: "tap", to: "orders", to_kind: "screen" },
    ]);
    const menu = (await getScreen(fx.store, { screen: "menu" })) as { flow_count: number };
    expect(menu.flow_count).toBe(2);
    const found = (await findNodes(fx.store, { where: [{ kind: "has_flow" }] })) as { nodes: { node: string }[] };
    expect(found.nodes.map((m) => m.node).sort()).toEqual(["menu.bar", "orders.bar"]);
  });

  it("the render carries the edge as data-flow-target, so the preview click-through needs nothing else", async () => {
    await writeHtml(fx.store, { screen: "nav", mode: "replace", kind: "component", html_aug: NAV((id) => ` data-flow-target="${id}"`) });
    const { documentHtml } = await renderScreenDocument(fx.store, "menu", { fontMode: "url" });
    expect(documentHtml).toMatch(/id="bar--nav-orders"[^>]*data-flow-target="orders"|data-flow-target="orders"[^>]*id="bar--nav-orders"/);
  });

  it("set_flow on a definition node sets it in every variant that has the node, and on a node in one variant only there", async () => {
    const res = await setFlow(fx.store, { node: "component:nav#default.nav-orders", flow: { from: "", event: "tap", to: "orders", to_kind: "screen" } });
    expect(res.variants).toEqual(["default", "orders"]);
    expect(await fx.store.readComponent("nav")).toContain(`<a id="nav-orders" data-flow-target="orders">`);
    expect((await fx.store.readFlows()).map((f) => f.from)).toEqual(["menu.bar--nav-orders", "orders.bar--nav-orders"]);

    await setFlow(fx.store, { node: "component:nav#default.nav-orders", flow: { from: "", event: "longpress", to: "menu", to_kind: "screen" } });
    expect(await fx.store.readFlows()).toContainEqual({ from: "menu.bar--nav-orders", event: "longpress", to: "menu", to_kind: "screen" });

    await setFlow(fx.store, { node: "component:nav#default.nav-orders", flow: null });
    expect(await fx.store.readFlows()).toEqual([]);
    expect(await fx.store.readComponent("nav")).not.toContain("data-flow");
  });

  it("an instance's variant picks which template's flows it gets", async () => {
    await setFlow(fx.store, { node: "component:nav#orders.nav-menu", flow: { from: "", event: "tap", to: "menu", to_kind: "screen" } });
    await screen("map", `<div class="$nav" data-variant="orders" id="bar"></div>`);
    const froms = (await fx.store.readFlows()).map((f) => f.from).sort();
    expect(froms).toEqual(["map.bar--nav-menu", "menu.bar--nav-menu", "orders.bar--nav-menu"]);
  });

  it("a screen written after the definition gets the edges too, and a deleted instance takes them along", async () => {
    await setFlow(fx.store, { node: "component:nav#default.nav-orders", flow: { from: "", event: "tap", to: "orders", to_kind: "screen" } });
    await screen("map");
    expect((await fx.store.readFlows()).map((f) => f.from)).toContain("map.bar--nav-orders");
    await patchHtml(fx.store, { target: { kind: "node", node: "map.bar" }, operation: "delete" });
    expect((await fx.store.readFlows()).map((f) => f.from)).not.toContain("map.bar--nav-orders");
  });

  it("the instance's own flow wins on the root and is not duplicated", async () => {
    await writeHtml(fx.store, {
      screen: "nav",
      mode: "replace",
      kind: "component",
      html_aug: `<a id="chip" data-flow-target="orders">Chip</a>`,
    });
    await screen("map", `<div class="$nav" id="bar" data-flow-target="menu"></div>`);
    const map = (await fx.store.readFlows()).filter((f) => f.from.startsWith("map."));
    expect(map).toEqual([{ from: "map.bar", event: "tap", to: "menu", to_kind: "screen" }]);
  });

  it("warns unknown_flow_target for an unknown screen from set_flow and write_html, and keeps the edge", async () => {
    const viaSetFlow = await setFlow(fx.store, { node: "component:nav#default.nav-orders", flow: { from: "", event: "tap", to: "ghost", to_kind: "screen" } });
    const warnings = warningsOf(viaSetFlow, "unknown_flow_target");
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({ target: "component:nav#default.nav-orders" });
    expect(warnings[0]!.message).toContain("ghost");
    expect((await fx.store.readFlows()).some((f) => f.to === "ghost")).toBe(true);

    const viaWrite = await writeHtml(fx.store, { screen: "nav", mode: "replace", kind: "component", html_aug: `<a id="x" data-flow-target="nowhere">X</a>` });
    expect(warningsOf(viaWrite, "unknown_flow_target").map((w) => w.target)).toEqual(["component:nav#default.x"]);
  });

  it("patch_html replace with a flow on a definition node is stored and warns on an unknown target", async () => {
    const res = await patchHtml(fx.store, {
      target: { kind: "node", node: "component:nav#default.nav-menu" },
      operation: "replace",
      html_aug: `<a id="nav-menu" data-flow-target="ghost">Menu</a>`,
    });
    expect(warningsOf(res, "unknown_flow_target")).toHaveLength(1);
    expect((await fx.store.readFlows()).map((f) => f.from)).toContain("menu.bar--nav-menu");
  });

  it("patch_html set_attr data-flow-target on a definition node still points at set_flow", async () => {
    await expect(
      patchHtml(fx.store, {
        target: { kind: "node", node: "component:nav#default.nav-menu" },
        operation: "set_attr",
        attr: { name: "data-flow-target", value: "menu" },
      }),
    ).rejects.toThrow(/use set_flow/);
  });

  it("a flow on a pattern is never stored silently: set_flow refuses, write_html and patch_html warn", async () => {
    await expect(
      setFlow(fx.store, { node: "pattern:hero.cta", flow: { from: "", event: "tap", to: "menu", to_kind: "screen" } }),
    ).rejects.toBeInstanceOf(ToolError);
    const res = await writeHtml(fx.store, { screen: "hero", mode: "create", kind: "pattern", html_aug: `<div id="r"><a id="cta" data-flow-target="menu">Go</a></div>` });
    expect(warningsOf(res, "suspicious_attr")).toHaveLength(1);
    const patched = await patchHtml(fx.store, {
      target: { kind: "node", node: "pattern:hero.cta" },
      operation: "replace",
      html_aug: `<a id="cta" data-flow-target="menu">Go</a>`,
    });
    expect(warningsOf(patched, "suspicious_attr")).toHaveLength(1);
  });

  it("write_mockup warns instead of silently dropping a data-flow-target", async () => {
    const res = await writeMockup(fx.store, { mockup: "m", variant: "a", mode: "create", html: `<a data-flow-target="menu">x</a>` });
    expect(warningsOf(res, "suspicious_attr")).toHaveLength(1);
    const clean = await writeMockup(fx.store, { mockup: "m", variant: "b", mode: "create", html: `<a>x</a>` });
    expect(clean.warnings).toBeUndefined();
  });

  describe("review round 1", () => {
    const ids = (flows: { from: string }[], screenName: string): string[] => flows.filter((f) => f.from.startsWith(`${screenName}.`)).map((f) => f.from);
    const triggerIds = (html: string): string[] => [...html.matchAll(/<[^>]*data-flow-target="[^"]*"[^>]*>/g)].map((m) => /id="([^"]*)"/.exec(m[0])?.[1] ?? "");

    it("a component whose root is a nested instance: the screen instance's flow wins, one edge per trigger", async () => {
      await writeHtml(fx.store, { screen: "outer", mode: "create", kind: "component", html_aug: `<div id="o" class="$nav" data-flow-target="orders"></div>` });
      await screen("a", `<div class="$outer" id="x" data-flow-target="map"></div>`);
      expect(ids(await fx.store.readFlows(), "a").filter((id) => id === "a.x")).toEqual(["a.x"]);
      expect((await fx.store.readFlows()).filter((f) => f.from === "a.x")).toEqual([{ from: "a.x", event: "tap", to: "map", to_kind: "screen" }]);
      const { documentHtml } = await renderScreenDocument(fx.store, "a", { fontMode: "url" });
      expect(documentHtml).toContain(`data-flow-target="map"`);
      expect(documentHtml).not.toContain(`data-flow-target="orders"`);

      await screen("b", `<div class="$outer" id="x"></div>`);
      const b = (await fx.store.readFlows()).filter((f) => f.from === "b.x");
      expect(b).toEqual([{ from: "b.x", event: "tap", to: "orders", to_kind: "screen" }]);
      expect(triggerIds((await renderScreenDocument(fx.store, "b", { fontMode: "url" })).documentHtml)).toContain("x");
    });

    it("set_flow on a derived id writes the addressed variant only; an explicit id fans out", async () => {
      await writeHtml(fx.store, {
        screen: "tabs",
        mode: "create",
        kind: "component",
        html_aug: `<nav><a>One</a><a>Two</a></nav><template data-variant="b"><nav><span>Extra</span><a>One</a><a>Two</a></nav></template>`,
      });
      const find = (await findNodes(fx.store, { where: [{ kind: "text_match", pattern: "Two" }] })) as { nodes: { node: string }[] };
      const target = find.nodes.map((n) => n.node).find((n) => n.startsWith("component:tabs#default."))!;
      const res = await setFlow(fx.store, { node: target, flow: { from: "", event: "tap", to: "menu", to_kind: "screen" } });
      expect(res.variants).toEqual(["default"]);
      expect((await fx.store.readComponent("tabs")).match(/data-flow-target/g)).toHaveLength(1);
      expect(warningsOf(res, "missing_id").some((w) => w.message.includes("only"))).toBe(true);
    });

    it("a component write keeps the records of a screen with malformed markup", async () => {
      await screen("broken", `<div id="b1" class="$nav"></div>`);
      await setFlow(fx.store, { node: "component:nav#default.nav-orders", flow: { from: "", event: "tap", to: "orders", to_kind: "screen" } });
      const before = (await fx.store.readFlows()).filter((f) => f.from.startsWith("broken."));
      expect(before.length).toBeGreaterThan(0);
      await fx.store.writeScreen("broken", `<div id="one"></div><div id="two"></div>`);
      await setFlow(fx.store, { node: "component:nav#default.nav-menu", flow: { from: "", event: "tap", to: "menu", to_kind: "screen" } });
      expect((await fx.store.readFlows()).filter((f) => f.from.startsWith("broken."))).toEqual(before);
    });

    it("an instance inside a slot fill gets its edges, under the ids the render gives it", async () => {
      await writeHtml(fx.store, { screen: "card", mode: "create", kind: "component", html_aug: `<section id="c"><div data-slot="body"></div></section>` });
      await setFlow(fx.store, { node: "component:nav#default.nav-orders", flow: { from: "", event: "tap", to: "orders", to_kind: "screen" } });
      await screen("deep", `<div class="$card" id="host"><div data-slot="body"><div class="$nav" id="inner"></div><div class="$nav"></div></div></div>`);
      const froms = ids(await fx.store.readFlows(), "deep").map((f) => f.slice("deep.".length));
      const { documentHtml } = await renderScreenDocument(fx.store, "deep", { fontMode: "url" });
      expect(froms).toHaveLength(2);
      expect(froms).toContain("inner--nav-orders");
      expect(triggerIds(documentHtml).sort()).toEqual([...froms].sort());
    });

    it("an instance inside a slot fill that sits in a definition expands too", async () => {
      await writeHtml(fx.store, { screen: "shell", mode: "create", kind: "component", html_aug: `<div id="s"><div class="$card"><div data-slot="body"><div id="in" class="$nav"></div></div></div></div>` });
      await setFlow(fx.store, { node: "component:nav#default.nav-orders", flow: { from: "", event: "tap", to: "orders", to_kind: "screen" } });
      await screen("shelled", `<div class="$shell" id="host"></div>`);
      const froms = ids(await fx.store.readFlows(), "shelled").map((f) => f.slice("shelled.".length));
      const { documentHtml } = await renderScreenDocument(fx.store, "shelled", { fontMode: "url" });
      expect(froms.length).toBeGreaterThan(0);
      expect(triggerIds(documentHtml).sort()).toEqual([...froms].sort());
    });
  });
});
