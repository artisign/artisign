import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../init/init-project.js";
import { setupArtisignHome, type ArtisignHomeFixture } from "../tools/test-fixtures.js";
import { startDaemon, type DaemonHandle } from "../daemon/start.js";
import { FsStore } from "../store/index.js";
import { fontsDir, __setFetchForTests, __resetFontMemoForTests } from "../model/index.js";
import { writeHtml } from "../tools/writes.js";

// The webfont fetch always fires on /api/render and
// /api/design-system (it always tries Material Symbols Rounded). Route
// every one of them nowhere near the network: the routes under test here
// don't exercise the fetch path itself (fonts.test.ts owns that), and a
// real Google Fonts call would make this suite flaky and network-dependent.
beforeAll(() => {
  __setFetchForTests((async () => new Response("not found", { status: 404 })) as typeof fetch);
});
afterAll(() => {
  __setFetchForTests(undefined);
});

describe("preview HTTP routes (/api/screens, /api/render/*, /api/design-system)", () => {
  let dir: string;
  let artisignHome: ArtisignHomeFixture;
  let daemon: DaemonHandle;
  let store: FsStore;

  beforeEach(async () => {
    __resetFontMemoForTests();
    dir = await mkdtemp(join(tmpdir(), "artisign-preview-routes-"));
    await initProject(dir);
    store = new FsStore(dir);

    const tokens = await store.readTokens();
    tokens.color = { primary: "#3366ff" };
    await store.writeTokens(tokens);
    await store.writeComponent(
      "btn-primary",
      `<button style="color: $color.primary">Default</button>\n<template data-variant="hover"><button style="color: $color.primary">Hover</button></template>`,
    );
    await store.writePattern(
      "page-header",
      `<header style="color: $color.primary">Default</header>\n<template data-variant="compact"><header style="color: $color.primary">Compact</header></template>`,
    );
    await store.writeScreen("home", `<div id="n1" style="color: $color.primary"></div>`);

    // A private ARTISIGN_HOME so this file's global daemon lock never collides
    // with another test file's daemon running in parallel.
    artisignHome = await setupArtisignHome();
    daemon = await startDaemon({ port: 0, projects: [dir] });
  });

  afterEach(async () => {
    await daemon.stop();
    await artisignHome.cleanup();
    await rm(dir, { recursive: true, force: true });
  });

  async function getJson(path: string): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await fetch(`http://127.0.0.1:${daemon.port}${path}`);
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  it("GET /api/screens lists screens with tags/notes (empty defaults)", async () => {
    const { status, json } = await getJson("/api/screens");
    expect(status).toBe(200);
    expect(json).toEqual({ screens: [{ name: "home", tags: [], notes: "" }] });
  });

  it("GET /api/screens includes flow_role only on marked screens", async () => {
    await store.writeScreen("receipt", `<div id="n1">Loan receipt</div>`);
    await store.writeScreenMeta("receipt", { notes: "", tags: [], flow_role: "terminal" });
    const { json } = await getJson("/api/screens");
    const screens = json.screens as { name: string }[];
    expect(screens.find((s) => s.name === "receipt")).toHaveProperty("flow_role", "terminal");
    expect(screens.find((s) => s.name === "home")).not.toHaveProperty("flow_role");
  });

  it("GET /api/screens carries variant fields on variants only, and treats a dangling parent as absent", async () => {
    await store.writeScreen("home-empty", `<div id="n1"></div>`);
    await store.writeScreen("orphan", `<div id="n1"></div>`);
    await store.writeScreenMeta("home-empty", { notes: "", tags: [], variant_of: "home", variant_kind: "state" });
    await store.writeScreenMeta("orphan", { notes: "", tags: [], variant_of: "gone", variant_kind: "overlay" });
    const { json } = await getJson("/api/screens");
    expect(json).toEqual({
      screens: [
        { name: "home", tags: [], notes: "" },
        { name: "home-empty", tags: [], notes: "", variant_of: "home", variant_kind: "state" },
        { name: "orphan", tags: [], notes: "" },
      ],
    });
  });

  describe("GET /api/use-case", () => {
    const useCase = {
      id: "assign",
      title: "Assign",
      status: "draft" as const,
      personas: [], constellations: [],
      inputs: [{ object: "o", example: { id: 1 } }],
      outputs: [{ object: "o", example: { id: 1 } }],
      steps: [],
      variants: [{ id: "v1", title: "V", when: { dim: ["a"] }, steps: [{ op: "remove" as const, step_id: "x" }] }],
    };

    it("returns the stored case with its variant definitions", async () => {
      await store.writeUseCase(useCase);
      const { status, json } = await getJson("/api/use-case?id=assign");
      expect(status).toBe(200);
      expect(json).toEqual({ use_case: useCase });
    });

    it("returns a trigger in the form it is stored in: an object stays an object, a string stays a string", async () => {
      const structured = { text: "The insurer sends the notice", actor: "insurer", via: "webhook" };
      await store.writeUseCase({ ...useCase, trigger: structured });
      expect(((await getJson("/api/use-case?id=assign")).json.use_case as { trigger: unknown }).trigger).toEqual(structured);
      await store.writeUseCase({ ...useCase, trigger: "Plain text" });
      expect(((await getJson("/api/use-case?id=assign")).json.use_case as { trigger: unknown }).trigger).toBe("Plain text");
    });

    it("answers 404 for an unknown id, 400 for a malformed one, 422 for a file that no longer validates", async () => {
      expect((await getJson("/api/use-case?id=missing")).status).toBe(404);
      expect((await getJson("/api/use-case?id=Not_Valid")).status).toBe(400);
      expect((await getJson("/api/use-case")).status).toBe(400);
      await store.writeUseCase(useCase);
      await writeFile(join(dir, "usecases", "cases", "assign.json"), "{ not json");
      const bad = await getJson("/api/use-case?id=assign");
      expect(bad.status).toBe(422);
      expect(bad.json.code).toBe("invalid_state");
    });

    it("creates nothing for a project without usecases/", async () => {
      await getJson("/api/use-case?id=missing");
      await expect(stat(join(dir, "usecases"))).rejects.toMatchObject({ code: "ENOENT" });
    });
  });

  describe("GET /api/world", () => {
    it("returns the stored world, and empty lists without world.json (nothing is created)", async () => {
      const empty = await getJson("/api/world");
      expect(empty).toEqual({ status: 200, json: { entities: [], relationship_types: [], constellations: [] } });
      await expect(stat(join(dir, "usecases"))).rejects.toMatchObject({ code: "ENOENT" });
      const world = {
        entities: [{ id: "leo", name: "Leo", traits: {} }],
        relationship_types: [{ id: "holds", label: "holds" }],
        constellations: [{ id: "c1", name: "One", traits: {}, relationships: [{ from: "leo", type: "holds", to: "leo" }] }],
      };
      await store.writeWorld(world as never);
      const stored = await getJson("/api/world");
      expect(stored.status).toBe(200);
      expect(stored.json).toEqual(await store.readWorld());
    });

    it("skips an invalid entry and names it in warnings, keeping the rest", async () => {
      await mkdir(join(dir, "usecases"), { recursive: true });
      await writeFile(join(dir, "usecases", "world.json"), JSON.stringify({ entities: [{ id: "branch", name: "Branch" }, { id: "oops" }] }));
      const res = await getJson("/api/world");
      expect(res.status).toBe(200);
      expect(res.json.entities).toEqual([expect.objectContaining({ id: "branch" })]);
      expect(res.json.warnings).toEqual([expect.objectContaining({ kind: "invalid_file", target: "entity:oops", message: expect.stringContaining("usecases/world.json entities[1]") })]);
    });

    it("answers 422 invalid_state for a file that no longer validates", async () => {
      await mkdir(join(dir, "usecases"), { recursive: true });
      await writeFile(join(dir, "usecases", "world.json"), "{ not json");
      const bad = await getJson("/api/world");
      expect(bad.status).toBe(422);
      expect(bad.json.code).toBe("invalid_state");
    });
  });

  describe("GET /api/compare", () => {
    beforeEach(async () => {
      await store.writeScreen("dash", `<main id="page"><h1 id="greeting">Hi</h1><ul id="card-list"><li id="card-1">A</li></ul></main>`);
      await store.writeScreen("dash-empty", `<main id="page"><h1 id="greeting">Hello</h1><div id="empty-state">none</div></main>`);
      await store.writeScreen("other", `<main id="page"><h1 id="greeting">Hi</h1></main>`);
    });

    it("returns the contract shape; screens need not be variants of each other", async () => {
      const { status, json } = await getJson("/api/compare?base=dash&others=dash-empty");
      expect(status).toBe(200);
      expect(json).toEqual({
        base: "dash",
        members: [
          {
            screen: "dash-empty",
            status: "ok",
            overlap: { shared: 2, base: 4, member: 3, ratio: 0.5 },
            added: ["empty-state"],
            removed: [{ id: "card-list", parent: "page" }],
            changed: ["greeting"],
            counts: { added: 1, removed: 2, changed: 1 },
          },
        ],
      });
    });

    it("compares up to three members in the given order", async () => {
      const { status, json } = await getJson("/api/compare?base=dash&others=other,dash-empty,home");
      expect(status).toBe(200);
      expect((json.members as { screen: string }[]).map((m) => m.screen)).toEqual(["other", "dash-empty", "home"]);
    });

    it.each([
      ["missing base", "/api/compare?others=other"],
      ["no others", "/api/compare?base=dash"],
      ["empty others", "/api/compare?base=dash&others="],
      ["more than three others", "/api/compare?base=dash&others=a,b,c,d"],
      ["duplicates", "/api/compare?base=dash&others=other,other"],
      ["base among others", "/api/compare?base=dash&others=other,dash"],
      ["invalid screen name", "/api/compare?base=dash&others=../x"],
    ])("400 validation_failed for %s", async (_label, path) => {
      const { status, json } = await getJson(path);
      expect(status).toBe(400);
      expect(json.code).toBe("validation_failed");
    });

    it("404 not_found for an unknown screen", async () => {
      expect((await getJson("/api/compare?base=dash&others=nope"))).toMatchObject({ status: 404, json: { code: "not_found" } });
      expect((await getJson("/api/compare?base=nope&others=dash"))).toMatchObject({ status: 404, json: { code: "not_found" } });
    });
  });

  it("GET /api/flows returns an empty list when no screen has a flow edge", async () => {
    const { status, json } = await getJson("/api/flows");
    expect(status).toBe(200);
    expect(json).toEqual({ flows: [] });
  });

  it("GET /api/flows returns a data-flow-target edge in PublicFlow shape", async () => {
    await writeHtml(store, {
      screen: "home",
      mode: "replace",
      html_aug: `<div id="n1"><button id="n2" data-flow-target="checkout">Go</button></div>`,
    });
    const { status, json } = await getJson("/api/flows");
    expect(status).toBe(200);
    expect(json).toEqual({ flows: [{ from: "home.n2", event: "tap", to: "checkout", to_kind: "screen" }] });
  });

  it("GET /api/tags returns [] when no tag has notes", async () => {
    const { status, json } = await getJson("/api/tags");
    expect(status).toBe(200);
    expect(json).toEqual({ tags: [] });
  });

  it("GET /api/tags lists every tag with notes", async () => {
    await store.writeTagMeta("chr-244", { notes: "spec lives here" });
    const { status, json } = await getJson("/api/tags");
    expect(status).toBe(200);
    expect(json).toEqual({ tags: [{ tag: "chr-244", notes: "spec lives here" }] });
  });

  it("GET /api/tags omits a tag whose notes are empty, as the read tools do", async () => {
    // A leftover sidecar with notes:"" is not a tag that has a spec. Shipping
    // it would open the notes panel on an empty section for every screen
    // carrying that tag, while get_project/get_screen report nothing.
    await store.writeTagMeta("chr-999", { notes: "" });
    await store.writeTagMeta("chr-244", { notes: "spec lives here" });
    const { status, json } = await getJson("/api/tags");
    expect(status).toBe(200);
    expect(json).toEqual({ tags: [{ tag: "chr-244", notes: "spec lives here" }] });
  });

  it("GET /api/render/<screen> returns resolved (token-free) HTML", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/home`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain(`<div id="n1" style="color: #3366ff"></div>`);
    expect(html).toContain("box-sizing: border-box");
  });

  it("GET /api/render/<unknown> returns a 404 JSON error, not a crash", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/does-not-exist`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "not_found" });
  });

  it("GET /api/design-system returns tokens and every component variant rendered", async () => {
    const { status, json } = await getJson("/api/design-system");
    expect(status).toBe(200);
    expect(json.token_values).toContainEqual({ path: "color.primary", value: "#3366ff" });

    const components = json.component_definitions as Array<{ name: string; variants: Array<{ name: string; rendered_html: string }> }>;
    expect(components).toHaveLength(1);
    const variantNames = components[0]!.variants.map((v) => v.name).sort();
    expect(variantNames).toEqual(["default", "hover"]);
    for (const variant of components[0]!.variants) {
      expect(variant.rendered_html).toContain("color: #3366ff");
      expect(variant.rendered_html).not.toContain("$color");
    }
  });

  it("GET /api/design-system carries idea/decisions/usage from meta.json", async () => {
    await store.writeDesignSystemMeta({
      idea: "consistent, calm checkout",
      decisions: [{ id: "d1", date: "2026-01-01", title: "single page checkout", body: "fewer steps", status: "active" }],
      component_usage: { "btn-primary": "primary CTAs only" },
      pattern_usage: { "page-header": "top of every screen" },
    });

    const { json } = await getJson("/api/design-system");
    expect(json.idea).toBe("consistent, calm checkout");
    expect(json.decisions).toEqual([{ id: "d1", date: "2026-01-01", title: "single page checkout", body: "fewer steps", status: "active" }]);
    const components = json.component_definitions as Array<{ name: string; usage?: string }>;
    expect(components.find((c) => c.name === "btn-primary")?.usage).toBe("primary CTAs only");
    const patterns = json.pattern_definitions as Array<{ name: string; usage?: string }>;
    expect(patterns.find((p) => p.name === "page-header")?.usage).toBe("top of every screen");
  });

  it("GET /api/design-system renders pattern variants the same way as components", async () => {
    const { json } = await getJson("/api/design-system");

    const patterns = json.pattern_definitions as Array<{ name: string; variants: Array<{ name: string; rendered_html: string }> }>;
    expect(patterns).toHaveLength(1);
    expect(patterns[0]!.name).toBe("page-header");
    expect(patterns[0]!.variants.map((v) => v.name).sort()).toEqual(["compact", "default"]);
    for (const variant of patterns[0]!.variants) {
      expect(variant.rendered_html).toContain("color: #3366ff");
      expect(variant.rendered_html).not.toContain("$color");
    }
  });

  it("rejects a cross-origin request to the preview routes", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/screens`, {
      headers: { origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
  });

  it("GET /api/mockups lists mockups with their variants", async () => {
    await store.writeMockupMeta("assign-item", {
      title: "Assign item",
      description: "two interaction models",
      variants: [{ id: "a", title: "Toggle", description: "single toggle" }],
    });
    await store.writeMockupVariant("assign-item", "a", "<div>toggle</div>");

    const { status, json } = await getJson("/api/mockups");
    expect(status).toBe(200);
    expect(json).toEqual({
      mockups: [
        {
          name: "assign-item",
          title: "Assign item",
          description: "two interaction models",
          tags: [],
          variants: [{ id: "a", title: "Toggle", description: "single toggle" }],
        },
      ],
    });
  });

  it("GET /api/mockups reports tags set on a mockup", async () => {
    await store.writeMockupMeta("assign-item", { variants: [], tags: ["checkout"] });

    const { status, json } = await getJson("/api/mockups");
    expect(status).toBe(200);
    expect(json).toEqual({
      mockups: [{ name: "assign-item", title: undefined, description: undefined, tags: ["checkout"], variants: [] }],
    });
  });

  it("GET /api/mockups treats a mockup dir without mockup.json as {variants: []} instead of 500ing the whole listing", async () => {
    await store.writeMockupMeta("assign-item", { title: "Assign item", variants: [] });
    // A directory that exists (e.g. its first variant was written mid-write,
    // or mockup.json was deleted by hand) but has no mockup.json yet.
    await store.writeMockupVariant("no-meta-yet", "a", "<div></div>");

    const { status, json } = await getJson("/api/mockups");
    expect(status).toBe(200);
    expect(json).toEqual({
      mockups: [
        { name: "assign-item", title: "Assign item", description: undefined, tags: [], variants: [] },
        { name: "no-meta-yet", title: undefined, description: undefined, tags: [], variants: [] },
      ],
    });
  });

  it("GET /api/render/mockup/<name>/<variant> wraps a fragment with the deterministic baseline", async () => {
    await store.writeMockupMeta("assign-item", { variants: [{ id: "a", title: "Toggle", description: "" }] });
    await store.writeMockupVariant("assign-item", "a", "<div>toggle</div>");

    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/mockup/assign-item/a`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<div>toggle</div>");
    expect(html).toContain("box-sizing: border-box");
  });

  it("GET /api/render/mockup/<name>/<variant> wraps a fragment that merely contains the literal text \"<html>\" (not at the document start)", async () => {
    await store.writeMockupMeta("assign-item", { variants: [{ id: "b", title: "B", description: "" }] });
    await store.writeMockupVariant("assign-item", "b", "<div>learn about &lt;html&gt; and <html> elements</div>");

    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/mockup/assign-item/b`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("<div>learn about &lt;html&gt; and <html> elements</div>");
    expect(html).toContain("box-sizing: border-box");
  });

  it("GET /api/render/mockup/<name>/<variant> still renders (no fonts) when tokens.json is missing", async () => {
    await store.writeMockupMeta("assign-item", { variants: [{ id: "a", title: "A", description: "" }] });
    await store.writeMockupVariant("assign-item", "a", "<div>toggle</div>");
    await rm(join(dir, "design-system", "tokens.json"));

    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/mockup/assign-item/a`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<div>toggle</div>");
  });

  it("GET /api/render/mockup/<name>/<variant> serves a full HTML document verbatim, plus only the script ban (CHR-982)", async () => {
    await store.writeMockupMeta("assign-item", { variants: [{ id: "full", title: "Full", description: "" }] });
    const fullDoc = "<html><head><title>x</title></head><body><p>full doc</p></body></html>";
    await store.writeMockupVariant("assign-item", "full", fullDoc);

    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/mockup/assign-item/full`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(
      `<html><meta http-equiv="Content-Security-Policy" content="script-src 'none'"><head><title>x</title></head><body><p>full doc</p></body></html>`,
    );
  });

  it("GET /api/render/mockup/<unknown>/<variant> returns a 404 JSON error", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/mockup/does-not-exist/a`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "not_found" });
  });

  it("GET /api/render/mockup/<name>/<unknown> returns a 404 JSON error", async () => {
    await store.writeMockupMeta("assign-item", { variants: [] });
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/mockup/assign-item/does-not-exist`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "not_found" });
  });
});

describe("webfont routes (/api/fonts/*, @font-face injection)", () => {
  let dir: string;
  let artisignHome: ArtisignHomeFixture;
  let daemon: DaemonHandle;
  let store: FsStore;

  beforeEach(async () => {
    __resetFontMemoForTests();
    dir = await mkdtemp(join(tmpdir(), "artisign-preview-fonts-"));
    await initProject(dir);
    store = new FsStore(dir);
    await store.writeScreen("home", `<div id="n1"></div>`);

    // Seed the derived font cache directly, per the webfont cache's own
    // contract (fetched once, then read from disk) — no network involved here.
    await mkdir(fontsDir(dir), { recursive: true });
    await writeFile(join(fontsDir(dir), "inter-400-normal-0.woff2"), Buffer.from([1, 2, 3, 4]));
    await writeFile(
      join(fontsDir(dir), "manifest.json"),
      JSON.stringify({
        Inter: {
          files: [{ file: "inter-400-normal-0.woff2", weightRange: "400", style: "normal" }],
          css: `@font-face {\n  font-family: 'Inter';\n  font-style: normal;\n  font-weight: 400;\n  src: url(/api/fonts/inter-400-normal-0.woff2) format('woff2');\n}`,
        },
      }),
    );

    // A private ARTISIGN_HOME so this file's global daemon lock never collides
    // with another test file's daemon running in parallel.
    artisignHome = await setupArtisignHome();
    daemon = await startDaemon({ port: 0, projects: [dir] });
  });

  afterEach(async () => {
    await daemon.stop();
    await artisignHome.cleanup();
    await rm(dir, { recursive: true, force: true });
  });

  it("GET /api/fonts/<file> serves the cached woff2 with the right headers", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/fonts/inter-400-normal-0.woff2`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("font/woff2");
    expect(res.headers.get("cache-control")).toBe("max-age=31536000, immutable");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(Buffer.from([1, 2, 3, 4]));
  });

  it("GET /api/fonts/<unknown> returns 404", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/fonts/does-not-exist.woff2`);
    expect(res.status).toBe(404);
  });

  it("rejects a path-traversal attempt with 404, not a filesystem read outside the cache dir", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/fonts/${encodeURIComponent("../../artisign.json")}`);
    expect(res.status).toBe(404);
  });

  it("GET /api/render/<screen> includes the cached family's @font-face rule, tagged with ?project=", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/home`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("@font-face");
    expect(html).toContain("font-family: 'Inter'");
    expect(html).toContain(`url(/api/fonts/inter-400-normal-0.woff2?project=${encodeURIComponent(dir)})`);
  });
});

describe("asset routes (/api/assets/*, src/url() rewriting)", () => {
  let dir: string;
  let artisignHome: ArtisignHomeFixture;
  let daemon: DaemonHandle;
  let store: FsStore;

  beforeEach(async () => {
    __resetFontMemoForTests();
    dir = await mkdtemp(join(tmpdir(), "artisign-preview-assets-"));
    await initProject(dir);
    store = new FsStore(dir);
    await mkdir(join(dir, "assets", "icons"), { recursive: true });
    await writeFile(join(dir, "assets", "hero.png"), Buffer.from([1, 2, 3, 4]));
    await writeFile(join(dir, "assets", "icons", "logo.svg"), "<svg></svg>");
    await store.writeScreen(
      "home",
      `<div id="n1"><img id="hero" src="assets/hero.png"><div id="bg" style="background-image: url(assets/icons/logo.svg)"></div></div>`,
    );

    artisignHome = await setupArtisignHome();
    daemon = await startDaemon({ port: 0, projects: [dir] });
  });

  afterEach(async () => {
    await daemon.stop();
    await artisignHome.cleanup();
    await rm(dir, { recursive: true, force: true });
  });

  it("GET /api/assets/<path> serves a project asset with the right content-type", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/assets/hero.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(Buffer.from([1, 2, 3, 4]));
  });

  it("GET /api/assets/<path> sends a CSP + nosniff header (an SVG in assets/ must never run as script on this origin)", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/assets/icons/logo.svg`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("GET /api/render/<screen> rewrites a double-quoted CSS url() through the real render pipeline (escapeAttr turns its quotes into &quot;)", async () => {
    // The outer `style` attribute is single-quoted in the *source* so the
    // CSS url() argument's own double quotes don't need escaping there — the
    // parser decodes this into a real `url("assets/…")` internally, and
    // render.ts's escapeAttr then re-encodes those quotes as `&quot;` when
    // it re-serializes the (always double-quoted) style attribute. This is
    // the actual escaped shape resolveAssetRefs has to handle, produced by
    // the real pipeline rather than hand-written.
    await store.writeScreen("home", `<div id="n1" style='background-image: url("assets/icons/logo.svg")'></div>`);

    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/home`);
    const html = await res.text();
    expect(html).toContain(`url('/api/assets/icons/logo.svg?project=${encodeURIComponent(dir)}')`);
    expect(html).not.toContain("&quot;");

    const assetMatch = /url\('([^']+)'\)/.exec(html);
    const assetRes = await fetch(`http://127.0.0.1:${daemon.port}${assetMatch![1]}`);
    expect(assetRes.status).toBe(200);
    expect(await assetRes.text()).toBe("<svg></svg>");
  });

  it("GET /api/assets/<encoded path> round-trips a filename with a space", async () => {
    await writeFile(join(dir, "assets", "hero copy.png"), Buffer.from([9, 9, 9]));
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/assets/${encodeURIComponent("hero copy.png")}`);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(Buffer.from([9, 9, 9]));
  });

  it("GET /api/render/<screen> rewrites a filename with a space to a route the server can decode", async () => {
    await writeFile(join(dir, "assets", "hero copy.png"), Buffer.from([9, 9, 9]));
    await store.writeScreen("home", `<div id="n1"><img id="hero2" src="assets/hero copy.png"></div>`);

    const renderRes = await fetch(`http://127.0.0.1:${daemon.port}/api/render/home`);
    const html = await renderRes.text();
    const srcMatch = /id="hero2" src="([^"]+)"/.exec(html);
    expect(srcMatch?.[1]).toBe(`/api/assets/hero%20copy.png?project=${encodeURIComponent(dir)}`);

    const assetRes = await fetch(`http://127.0.0.1:${daemon.port}${srcMatch![1]}`);
    expect(assetRes.status).toBe(200);
    expect(Buffer.from(await assetRes.arrayBuffer())).toEqual(Buffer.from([9, 9, 9]));
  });

  it("GET /api/assets/<nested path> serves a file from a subdirectory", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/assets/icons/logo.svg`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(await res.text()).toBe("<svg></svg>");
  });

  it("GET /api/assets/<unknown> returns 404", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/assets/does-not-exist.png`);
    expect(res.status).toBe(404);
  });

  it("rejects a path-traversal attempt with 404, not a filesystem read outside assets/", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/assets/${encodeURIComponent("../artisign.json")}`);
    expect(res.status).toBe(404);
  });

  it("GET /api/render/<screen> rewrites src and url() asset refs to /api/assets/*, tagged with ?project=", async () => {
    const res = await fetch(`http://127.0.0.1:${daemon.port}/api/render/home`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`src="/api/assets/hero.png?project=${encodeURIComponent(dir)}"`);
    expect(html).toContain(`url('/api/assets/icons/logo.svg?project=${encodeURIComponent(dir)}')`);
  });

  it("two projects open at once: rendering project A's screen tags asset URLs with A's project — not the daemon's active project — so an iframe showing A never gets served B's asset bytes", async () => {
    const dirB = await mkdtemp(join(tmpdir(), "artisign-preview-assets-b-"));
    try {
      await initProject(dirB);
      const storeB = new FsStore(dirB);
      await mkdir(join(dirB, "assets"), { recursive: true });
      // Same relative path, different bytes — proves the served asset came
      // from the project named in ?project=, not whichever project happens
      // to be active.
      await writeFile(join(dirB, "assets", "hero.png"), Buffer.from([9, 9, 9, 9]));
      await storeB.writeScreen("home", `<div id="n1"><img id="hero" src="assets/hero.png"></div>`);

      await daemon.registry.open(dirB);
      daemon.registry.activeProject = dirB; // B active; A is still the one requested explicitly below

      const renderRes = await fetch(`http://127.0.0.1:${daemon.port}/api/render/home?project=${encodeURIComponent(dir)}`);
      expect(renderRes.status).toBe(200);
      const html = await renderRes.text();
      const srcMatch = /id="hero" src="([^"]+)"/.exec(html);
      expect(srcMatch).not.toBeNull();
      expect(srcMatch![1]).toContain(`project=${encodeURIComponent(dir)}`);

      const assetRes = await fetch(`http://127.0.0.1:${daemon.port}${srcMatch![1]}`);
      expect(assetRes.status).toBe(200);
      expect(Buffer.from(await assetRes.arrayBuffer())).toEqual(Buffer.from([1, 2, 3, 4])); // A's bytes, not B's
    } finally {
      // Close B (watcher + index) and hand `active` back to A before the
      // directory disappears — deleting an open project root out from under
      // the daemon is the registry's async eviction path, which would
      // otherwise race this file's `afterEach` daemon.stop().
      daemon.registry.activeProject = dir;
      await daemon.registry.close(dirB);
      await rm(dirB, { recursive: true, force: true });
    }
  });
});
