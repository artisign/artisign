import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { deleteEntity } from "./lifecycle.js";
import { setMeta, type SetMetaInput } from "./meta.js";
import { getProject, getScreen } from "./reads.js";
import { findTool } from "./registry.js";
import { setupProject, type ProjectFixture } from "./test-fixtures.js";

describe("screen flow_role (ADR-019 §7, C5)", () => {
  let fx: ProjectFixture;
  const target = { kind: "screen", screen: "catalog" } as const;
  const html = '<div id="books">Library books</div>';
  const meta = { notes: "Browse the shelves", tags: ["books"] };
  const variant = { ...meta, variant_of: "library", variant_kind: "state" };
  const tool = findTool("set_meta")!;
  const schema = z.object(tool.inputShape);
  const sidecar = (screen: string) => join(fx.dir, "screens", `${screen}.meta.json`);

  async function readSidecar(screen: string): Promise<unknown> {
    return JSON.parse(await readFile(sidecar(screen), "utf8"));
  }

  beforeEach(async () => {
    fx = await setupProject();
    await fx.store.writeScreen("catalog", html);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fx.cleanup();
  });

  it.each(["start", "terminal"])("accepts %s without other metadata on a fresh screen", async (flow_role) => {
    await tool.handler(fx.store, schema.parse({ target, flow_role }));
    expect(await readSidecar("catalog")).toMatchObject({ flow_role });
  });

  it("sets a role only on the chosen variant and keeps its notes, tags and link", async () => {
    await fx.store.writeScreen("library", html);
    await setMeta(fx.store, { target: { kind: "screen", screen: "library" }, ...meta });
    await setMeta(fx.store, { target, ...variant });
    await tool.handler(fx.store, schema.parse({ target, flow_role: "start" }));

    expect(await readSidecar("catalog")).toMatchObject({ ...variant, flow_role: "start" });
    expect(await readSidecar("library")).not.toHaveProperty("flow_role");
  });

  it("replaces an existing role alongside a tags edit", async () => {
    await writeFile(sidecar("catalog"), JSON.stringify({ ...meta, flow_role: "start" }));
    await tool.handler(fx.store, schema.parse({ target, flow_role: "terminal", tags: ["reading-circle"] }));
    expect(await readSidecar("catalog")).toMatchObject({ notes: meta.notes, tags: ["reading-circle"], flow_role: "terminal" });
  });

  it("clears the role with null and leaves the rest of the sidecar intact", async () => {
    await fx.store.writeScreen("library", html);
    await writeFile(sidecar("catalog"), JSON.stringify({ ...variant, flow_role: "terminal" }));
    await tool.handler(fx.store, schema.parse({ target, flow_role: null }));

    const saved = await readSidecar("catalog");
    expect(saved).not.toHaveProperty("flow_role");
    expect(saved).toMatchObject(variant);
  });

  it("keeps the stored role when editing other metadata", async () => {
    await writeFile(sidecar("catalog"), JSON.stringify({ ...meta, flow_role: "start" }));
    await setMeta(fx.store, { target, notes: "Browse new arrivals" });
    expect(await readSidecar("catalog")).toMatchObject({ notes: "Browse new arrivals", flow_role: "start" });
  });

  // Pair each invalid role or target with an otherwise valid edit so that
  // silently ignoring flow_role would write data instead of failing.
  async function expectRejected(input: SetMetaInput, flow_role: unknown): Promise<void> {
    const writes = [
      vi.spyOn(fx.store, "writeScreenMeta"),
      vi.spyOn(fx.store, "writeMockupMeta"),
      vi.spyOn(fx.store, "writeDesignSystemMeta"),
      vi.spyOn(fx.store, "writeTagMeta"),
      vi.spyOn(fx.store, "commit"),
    ];
    await expect(tool.handler(fx.store, { ...input, flow_role })).rejects.toMatchObject({ code: "validation_failed" });
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  }

  it.each(["middle", "START", "", false, 1])("rejects flow_role %j without writing", async (role) => {
    await expectRejected({ target, notes: "New arrivals" }, role);
  });

  it.each([
    { target: { kind: "mockup", mockup: "shelves" }, title: "Featured books" },
    { target: { kind: "design_system" }, idea: "Quiet reading" },
    { target: { kind: "component", name: "book-card" }, usage: "Show one book" },
    { target: { kind: "pattern", name: "book-list" }, usage: "List new arrivals" },
    { target: { kind: "tag", tag: "books" }, notes: "Library books" },
  ] satisfies SetMetaInput[])("rejects a role on a $target.kind target without writing", async (input) => {
    const { target } = input;
    if (target.kind === "mockup") await fx.store.writeMockupMeta(target.mockup, { variants: [] });
    if (target.kind === "component") await fx.store.writeComponent(target.name, html);
    if (target.kind === "pattern") await fx.store.writePattern(target.name, html);
    await expectRejected(input, "start");
  });

  it("also rejects clearing a role on a non-screen target", async () => {
    await expectRejected({ target: { kind: "tag", tag: "books" }, notes: "Library books" }, null);
  });

  describe("reading flow_role", () => {
    beforeEach(async () => {
      await fx.store.writeScreen("library", html);
      await fx.store.writeScreenMeta("catalog", { ...meta, flow_role: "start" });
    });

    it.each([{}, { fields: ["flow_role"] }])("get_screen with %j includes flow_role only when stored", async (options) => {
      expect(await getScreen(fx.store, { screen: "catalog", ...options })).toHaveProperty("flow_role", "start");
      expect(await getScreen(fx.store, { screen: "library", ...options })).not.toHaveProperty("flow_role");
    });

    it.each(["tree", "full"] as const)("get_project (%s) includes flow_role only on marked screens", async (view) => {
      const project = await getProject(fx.store, { view });
      const screens = project.screens as Record<string, unknown>[];
      expect(screens.find((s) => s.screen === "catalog")).toHaveProperty("flow_role", "start");
      expect(screens.find((s) => s.screen === "library")).not.toHaveProperty("flow_role");
    });
  });

  it("reads a screen even when its sidecar contains an invalid role", async () => {
    await writeFile(sidecar("catalog"), JSON.stringify({ ...meta, flow_role: "middle" }));
    const screen = await getScreen(fx.store, { screen: "catalog", view: "full" });
    expect(screen).toMatchObject({ screen: "catalog", ...meta });
    expect(screen.html_aug).toContain("Library books");
  });

  it("leaves unmarked screens unchanged with or without a sidecar", async () => {
    await fx.store.writeScreen("library", html);
    await setMeta(fx.store, { target, ...variant });
    const project = await getProject(fx.store, { view: "tree" });
    const screens = project.screens as Record<string, unknown>[];
    expect(screens).toContainEqual(expect.objectContaining({ screen: "catalog", tags: meta.tags, variant_of: "library", variant_kind: "state" }));
    expect(screens).toContainEqual(expect.objectContaining({ screen: "library", tags: [] }));
    for (const entry of screens) expect(entry).not.toHaveProperty("flow_role");
    for (const screen of ["catalog", "library"]) {
      expect(await getScreen(fx.store, { screen, view: "full" })).not.toHaveProperty("flow_role");
    }
  });

  it.each([
    { name: "catalog", cascade: false },
    { name: "library", cascade: true },
  ])("delete_entity removes only the deleted screens' roles (cascade: $cascade)", async ({ name, cascade }) => {
    await fx.store.writeScreen("library", html);
    await writeFile(sidecar("library"), JSON.stringify({ ...meta, flow_role: "start" }));
    await writeFile(sidecar("catalog"), JSON.stringify({ ...variant, flow_role: "terminal" }));
    await deleteEntity(fx.store, { kind: "screen", name, cascade });

    await expect(readFile(sidecar("catalog"))).rejects.toMatchObject({ code: "ENOENT" });
    if (cascade) {
      await expect(readFile(sidecar("library"))).rejects.toMatchObject({ code: "ENOENT" });
    } else {
      expect(await readSidecar("library")).toMatchObject({ ...meta, flow_role: "start" });
    }
  });
});
