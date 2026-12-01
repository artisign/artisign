import { SSE_EVENT_BUDGET_MS } from "../../vitest.timeouts.js";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../init/init-project.js";
import { setupArtisignHome, type ArtisignHomeFixture } from "../tools/test-fixtures.js";
import { startDaemon, type DaemonHandle } from "../daemon/start.js";
import { FsStore } from "../store/index.js";
import { writeMockup } from "../tools/mockups.js";
import { setUseCases } from "../tools/usecases.js";

async function waitForSseEvent(response: Response, predicate: (evt: Record<string, unknown>) => boolean, timeoutMs: number): Promise<Record<string, unknown>> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const readLoop = async (): Promise<Record<string, unknown>> => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("SSE stream closed before a matching event arrived");
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const chunk = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const dataLine = chunk.split("\n").find((l) => l.startsWith("data: "));
        if (!dataLine) continue;
        const evt = JSON.parse(dataLine.slice("data: ".length)) as Record<string, unknown>;
        if (predicate(evt)) return evt;
      }
    }
  };

  const timeout = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms waiting for a matching SSE event`)), timeoutMs);
  });

  try {
    return await Promise.race([readLoop(), timeout]);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

describe("/api/comments", () => {
  let dir: string;
  let artisignHome: ArtisignHomeFixture;
  let daemon: DaemonHandle;
  let store: FsStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "artisign-comments-routes-"));
    await initProject(dir);
    store = new FsStore(dir);
    await store.writeScreen("home", `<div id="n1"><button id="n2"></button></div>`);
    // CHR-750: a component with an internal id renders it as `<instance>--<id>`,
    // and an authored slot-fill id renders as-is without entering doc.nodes.
    await store.writeComponent("chip", `<span><b id="dot"></b><span data-slot="label"></span></span>`);
    await store.writeComponent("picker", `<div><div id="mode">All</div><div data-slot="chips"></div></div>`);
    await store.writeScreen(
      "pick",
      `<main id="root"><div id="picker" class="$picker"><div data-slot="chips"><span id="chip-a" class="$chip"><span data-slot="label">A</span></span></div></div></main>`,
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

  async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await fetch(`http://127.0.0.1:${daemon.port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  async function get(path: string): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await fetch(`http://127.0.0.1:${daemon.port}${path}`);
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  describe("POST", () => {
    it("creates a comment anchored to a node and returns the full record", async () => {
      const { status, json } = await post("/api/comments", { screen: "home", node_id: "n2", text: "make this bigger" });
      expect(status).toBe(201);
      expect(json).toMatchObject({
        screen: "home",
        node_id: "home.n2",
        author: "human",
        text: "make this bigger",
        parent_id: null,
        resolved: false,
      });
      expect(json.id).toMatch(/^cmt_[0-9a-f]{16}$/);
      expect(typeof json.ts).toBe("string");
    });

    it("allows a screen-level comment (no node_id)", async () => {
      const { status, json } = await post("/api/comments", { screen: "home", text: "overall looks off" });
      expect(status).toBe(201);
      expect(json.node_id).toBeNull();
    });

    it("allows a human reply via parent_id, inheriting the thread's screen/node", async () => {
      const { json: root } = await post("/api/comments", { screen: "home", node_id: "n2", text: "make this bigger" });
      const { status, json: reply } = await post("/api/comments", { parent_id: root.id, text: "still waiting", resolved: true });

      expect(status).toBe(201);
      expect(reply.parent_id).toBe(root.id);
      expect(reply.screen).toBe("home");
      expect(reply.node_id).toBe("home.n2");
      expect(reply.resolved).toBe(true);
    });

    it("resolves a thread without words (the popover's Resolve), but never posts an empty plain reply", async () => {
      const { json: root } = await post("/api/comments", { screen: "home", node_id: "n2", text: "make this bigger" });
      expect((await post("/api/comments", { parent_id: root.id, text: "" })).status).toBe(400);
      expect((await post("/api/comments", { screen: "home", node_id: "n2", text: "", resolved: true })).status).toBe(400);
      expect((await post("/api/comments", { parent_id: root.id, text: "", resolved: true })).status).toBe(201);

      const { json } = await get("/api/comments?screen=home");
      expect(json.threads).toEqual([{ id: root.id, node_id: "home.n2", author: "human", status: "resolved", detached: false, reply_count: 0 }]);
      expect((json.comments as unknown[]).length).toBe(1); // the wordless resolve line is no message
    });

    it("applies thread actions: reanchor to a DOM id, reopen, delete (CHR-1248)", async () => {
      const { json: root } = await post("/api/comments", { screen: "home", node_id: "n2", text: "make this bigger" });
      expect((await post("/api/comments", { action: "reanchor", comment_id: root.id, screen: "home", node_id: "nope" })).status).toBe(404);
      expect((await post("/api/comments", { action: "reanchor", comment_id: root.id, screen: "home", node_id: "n1" })).status).toBe(200);
      let { json } = await get("/api/comments?screen=home");
      expect(json.threads).toMatchObject([{ id: root.id, node_id: "home.n1", status: "open" }]);

      await post("/api/comments", { parent_id: root.id, text: "", resolved: true });
      expect((await post("/api/comments", { action: "reopen", comment_id: root.id })).status).toBe(200);
      ({ json } = await get("/api/comments?screen=home"));
      expect(json.threads).toMatchObject([{ status: "open" }]);

      expect((await post("/api/comments", { action: "delete", comment_id: root.id })).status).toBe(200);
      ({ json } = await get("/api/comments?screen=home"));
      expect([json.comments, json.threads]).toEqual([[], []]);
      expect((await post("/api/comments", { action: "explode", comment_id: root.id })).status).toBe(400);
    });

    it("rejects a reply to an unknown parent_id", async () => {
      const { status, json } = await post("/api/comments", { parent_id: "cmt_missing", text: "x" });
      expect(status).toBe(404);
      expect(json.code).toBe("not_found");
    });

    it("rejects a request missing screen (for a new root comment)", async () => {
      const { status, json } = await post("/api/comments", { text: "x" });
      expect(status).toBe(400);
      expect(json.code).toBe("validation_failed");
    });

    it("rejects a request missing text", async () => {
      const { status, json } = await post("/api/comments", { screen: "home" });
      expect(status).toBe(400);
      expect(json.code).toBe("validation_failed");
    });

    it("rejects a comment on a screen that doesn't exist, so an orphaned record never sits in the log forever", async () => {
      const { status, json } = await post("/api/comments", { screen: "does-not-exist", text: "x" });
      expect(status).toBe(404);
      expect(json.code).toBe("not_found");
    });

    it("rejects a comment on a node that doesn't exist on the given screen", async () => {
      const { status, json } = await post("/api/comments", { screen: "home", node_id: "does-not-exist", text: "x" });
      expect(status).toBe(404);
      expect(json.code).toBe("not_found");
    });

    it("anchors a click on a component-internal node to its owning instance (CHR-750)", async () => {
      const { status, json } = await post("/api/comments", { screen: "pick", node_id: "picker--mode", text: "drop this" });
      expect(status).toBe(201);
      expect(json.node_id).toBe("pick.picker");
    });

    it("anchors an authored slot-fill id to the instance it fills, a node get_node can reach (CHR-750)", async () => {
      const { status, json } = await post("/api/comments", { screen: "pick", node_id: "chip-a", text: "x" });
      expect(status).toBe(201);
      expect(json.node_id).toBe("pick.picker");
    });

    it("anchors a node inside a slot-fill instance to the filled instance (CHR-750)", async () => {
      const { status, json } = await post("/api/comments", { screen: "pick", node_id: "chip-a--dot", text: "x" });
      expect(status).toBe(201);
      expect(json.node_id).toBe("pick.picker");
    });

    it("still rejects an id whose no prefix is a known node (CHR-750)", async () => {
      const { status } = await post("/api/comments", { screen: "pick", node_id: "ghost--mode", text: "x" });
      expect(status).toBe(404);
    });

    it("rejects a cross-origin request", async () => {
      const { status } = await post("/api/comments", { screen: "home", text: "x" }, { origin: "https://evil.example" });
      expect(status).toBe(403);
    });

    it("rejects an oversized body with 413", async () => {
      const { status, json } = await post("/api/comments", { screen: "home", text: "a".repeat(300 * 1024) });
      expect(status).toBe(413);
      expect(json.code).toBe("validation_failed");
    });

    it("rejects a non-JSON content-type", async () => {
      const res = await fetch(`http://127.0.0.1:${daemon.port}/api/comments`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ screen: "home", text: "x" }),
      });
      expect(res.status).toBe(403);
    });

    it("appends a valid, human-readable JSONL line via the Store (atomic — no .tmp files left behind)", async () => {
      await post("/api/comments", { screen: "home", node_id: "n2", text: "make this bigger" });
      const lines = await store.readComments();
      expect(lines).toHaveLength(1);
      expect(() => JSON.parse(lines[0]!)).not.toThrow();
    });

    it("fires an SSE kind:\"comments\" event when a comment is appended", async () => {
      const sse = await fetch(`http://127.0.0.1:${daemon.port}/events`);
      await new Promise((resolve) => setTimeout(resolve, 200)); // let chokidar finish its initial scan

      const start = Date.now();
      await post("/api/comments", { screen: "home", node_id: "n2", text: "make this bigger" });
      const evt = await waitForSseEvent(sse, (e) => e.kind === "comments", SSE_EVENT_BUDGET_MS);

      expect(Date.now() - start).toBeLessThan(SSE_EVENT_BUDGET_MS);
      expect(evt.type).toBe("change");
    });
  });

  describe("GET", () => {
    it("returns the screen's comments flat, with resolved and parent_id", async () => {
      const { json: root } = await post("/api/comments", { screen: "home", node_id: "n2", text: "make this bigger" });
      await post("/api/comments", { parent_id: root.id, text: "on it" });

      const { status, json } = await get("/api/comments?screen=home");
      expect(status).toBe(200);
      const comments = json.comments as Array<{ id: string; screen: string; node_id: string | null; text: string; parent_id: string | null; resolved: boolean }>;
      expect(comments).toHaveLength(2);
      expect(comments[0]).toMatchObject({ screen: "home", node_id: "home.n2", text: "make this bigger", parent_id: null, resolved: false });
      expect(comments[1]).toMatchObject({ parent_id: root.id, text: "on it" });
    });

    it("scopes to the given screen only", async () => {
      await store.writeScreen("about", `<div id="n1"></div>`);
      await post("/api/comments", { screen: "home", text: "a" });
      await post("/api/comments", { screen: "about", text: "b" });

      const { json } = await get("/api/comments?screen=home");
      expect((json.comments as unknown[]).length).toBe(1);
    });

    it("requires a screen query parameter", async () => {
      const { status, json } = await get("/api/comments");
      expect(status).toBe(400);
      expect(json.code).toBe("validation_failed");
    });

    it("rejects a cross-origin request", async () => {
      const res = await fetch(`http://127.0.0.1:${daemon.port}/api/comments?screen=home`, {
        headers: { origin: "https://evil.example" },
      });
      expect(res.status).toBe(403);
    });

    it("skips a malformed comments.jsonl line instead of 500ing", async () => {
      await post("/api/comments", { screen: "home", text: "fine" });
      await store.appendComment("not valid json");

      const { status, json } = await get("/api/comments?screen=home");
      expect(status).toBe(200);
      expect((json.comments as unknown[]).length).toBe(1);
      expect(json.skipped_malformed_lines).toBe(1);
    });
  });

  it("is readable via the generic list_comments tool route right after creation (full acceptance flow)", async () => {
    // node_id here is "n2" — a bare element id, exactly what the browser sends
    // (el.id has no dots). list_comments/find_nodes match against the full
    // "<screen>.<node-id>" ref, so this only passes if createComment
    // normalizes on the way in.
    const { json: created } = await post("/api/comments", { screen: "home", node_id: "n2", text: "make this bigger" });

    const listRes = await post("/api/tools/list_comments", { node: "home.n2" });
    expect(listRes.status).toBe(200);
    expect((listRes.json.comments as Array<{ id: string }>).map((c) => c.id)).toEqual([created.id]);

    const replyRes = await post("/api/tools/reply_comment", { comment_id: created.id, body: "on it", resolve: true });
    expect(replyRes.status).toBe(200);
    expect(replyRes.json.status).toBe("resolved");

    const afterReply = await post("/api/tools/list_comments", { node: "home.n2", status: "any", include_replies: true });
    const bodies = (afterReply.json.comments as Array<{ body: string }>).map((c) => c.body);
    expect(bodies).toEqual(["make this bigger", "on it"]);
  });
  // CHR-1262 / ADR-012 — mockup threads and the three GET selectors.
  describe("mockup threads", () => {
    beforeEach(async () => {
      await writeMockup(store, { mockup: "cart-options", variant: "a", mode: "create", html: `<section id="cart"><li id="item-1">Tea</li></section>` });
      await writeMockup(store, { mockup: "cart-options", variant: "b", mode: "create", html: `<div>plain</div>` });
    });

    it("creates a root on an authored id and on the whole variant", async () => {
      const node = await post("/api/comments", { mockup: "cart-options", variant: "a", node_id: "item-1", text: "heavy" });
      expect(node.status).toBe(201);
      expect(node.json).toMatchObject({ mockup: "cart-options", variant: "a", node_id: "mockup:cart-options#a.item-1", author: "human" });
      expect(node.json).not.toHaveProperty("screen");
      const whole = await post("/api/comments", { mockup: "cart-options", variant: "b", node_id: null, text: "plain" });
      expect(whole.status).toBe(201);
      expect(whole.json.node_id).toBeNull();
    });

    it("refuses a generated id, an unknown variant, both targets and a missing variant", async () => {
      expect((await post("/api/comments", { mockup: "cart-options", variant: "a", node_id: "n2", text: "x" })).status).toBe(404);
      expect((await post("/api/comments", { mockup: "cart-options", variant: "z", text: "x" })).status).toBe(404);
      expect((await post("/api/comments", { mockup: "cart-options", variant: "a", screen: "home", text: "x" })).status).toBe(400);
      expect((await post("/api/comments", { mockup: "cart-options", text: "x" })).status).toBe(400);
      expect((await post("/api/comments", { mockup: "../x", variant: "a", text: "x" })).status).toBe(400);
    });

    it("replies, resolves and reopens a mockup thread, inheriting its target", async () => {
      const { json: root } = await post("/api/comments", { mockup: "cart-options", variant: "a", node_id: "item-1", text: "heavy" });
      const reply = await post("/api/comments", { parent_id: root.id, text: "still" });
      expect(reply.json).toMatchObject({ mockup: "cart-options", variant: "a", node_id: "mockup:cart-options#a.item-1" });
      await post("/api/comments", { parent_id: root.id, resolved: true });
      const resolved = await get("/api/comments?mockup=cart-options");
      expect((resolved.json.threads as Array<{ status: string }>)[0]!.status).toBe("resolved");
      expect((await post("/api/comments", { action: "reopen", comment_id: root.id })).status).toBe(200);
      expect(((await get("/api/comments?mockup=cart-options")).json.threads as Array<{ status: string }>)[0]!.status).toBe("open");
    });

    it("re-anchors within the mockup and refuses a screen anchor or a generated id", async () => {
      const { json: root } = await post("/api/comments", { mockup: "cart-options", variant: "a", node_id: "item-1", text: "heavy" });
      const moved = await post("/api/comments", { action: "reanchor", comment_id: root.id, mockup: "cart-options", variant: "a", node_id: "cart" });
      expect(moved.status).toBe(200);
      const threads = (await get("/api/comments?mockup=cart-options")).json.threads as Array<{ node_id: string }>;
      expect(threads[0]!.node_id).toBe("mockup:cart-options#a.cart");

      expect((await post("/api/comments", { action: "reanchor", comment_id: root.id, screen: "home", node_id: "n2" })).status).toBe(400);
      expect((await post("/api/comments", { action: "reanchor", comment_id: root.id, mockup: "cart-options", variant: "a", node_id: "n9" })).status).toBe(404);
      expect((await post("/api/comments", { action: "reanchor", comment_id: root.id, mockup: "cart-options", node_id: "cart" })).status).toBe(400);
    });

    it("refuses to move a screen thread onto a mockup", async () => {
      const { json: root } = await post("/api/comments", { screen: "home", node_id: "n2", text: "x" });
      const res = await post("/api/comments", { action: "reanchor", comment_id: root.id, mockup: "cart-options", variant: "a", node_id: "cart" });
      expect(res.status).toBe(400);
      expect(res.json.code).toBe("validation_failed");
    });

    it("GET takes exactly one of screen, scope=screens and mockup", async () => {
      for (const q of ["", "?screen=home&mockup=cart-options", "?scope=screens&screen=home", "?scope=screens&mockup=cart-options", "?scope=everything"]) {
        const res = await get(`/api/comments${q}`);
        expect(res.status, q).toBe(400);
        expect(res.json.code).toBe("validation_failed");
      }
    });

    it("GET scope=screens returns every screen thread with its screen, and no mockup thread", async () => {
      await post("/api/comments", { screen: "home", node_id: "n2", text: "on home" });
      await post("/api/comments", { screen: "pick", text: "on pick" });
      await post("/api/comments", { mockup: "cart-options", variant: "a", node_id: "item-1", text: "on a mockup" });
      const { status, json } = await get("/api/comments?scope=screens");
      expect(status).toBe(200);
      expect((json.comments as Array<{ text: string }>).map((c) => c.text)).toEqual(["on home", "on pick"]);
      expect(json.threads).toEqual([
        expect.objectContaining({ screen: "home", node_id: "home.n2", status: "open", detached: false }),
        expect.objectContaining({ screen: "pick", node_id: null }),
      ]);
    });

    it("GET screen= stays as it was: no screen key on the entries, no mockup threads", async () => {
      await post("/api/comments", { screen: "home", node_id: "n2", text: "on home" });
      await post("/api/comments", { mockup: "cart-options", variant: "a", text: "on a mockup" });
      const { json } = await get("/api/comments?screen=home");
      expect(json.threads).toEqual([{ id: expect.any(String), node_id: "home.n2", author: "human", status: "open", detached: false, reply_count: 0 }]);
    });

    it("GET mockup= returns the threads of every variant, with variant on the entries and detached computed", async () => {
      await post("/api/comments", { mockup: "cart-options", variant: "a", node_id: "item-1", text: "row" });
      await post("/api/comments", { mockup: "cart-options", variant: "b", text: "plain" });
      await post("/api/comments", { screen: "home", text: "screen" });
      await writeMockup(store, { mockup: "cart-options", variant: "a", mode: "replace", html: `<section id="cart"></section>` });

      const { status, json } = await get("/api/comments?mockup=cart-options");
      expect(status).toBe(200);
      expect(json.threads).toEqual([
        expect.objectContaining({ variant: "a", node_id: "mockup:cart-options#a.item-1", detached: true }),
        expect.objectContaining({ variant: "b", node_id: null, detached: false }),
      ]);
      expect(json.comments).toEqual([
        expect.objectContaining({ mockup: "cart-options", variant: "a", resolved: false }),
        expect.objectContaining({ mockup: "cart-options", variant: "b" }),
      ]);
    });

    it("GET mockup= answers an unknown mockup with an empty list", async () => {
      expect((await get("/api/comments?mockup=nope")).json).toEqual({ comments: [], threads: [] });
    });

    it("counts a line with neither screen nor mockup as skipped, on every selector", async () => {
      await store.appendComment(JSON.stringify({ id: "cmt_x", parent_id: null, node_id: null, author: "human", text: "?", resolved: false, ts: "2026-01-01T00:00:00.000Z" }));
      for (const q of ["screen=home", "scope=screens", "mockup=cart-options"]) {
        expect((await get(`/api/comments?${q}`)).json.skipped_malformed_lines, q).toBe(1);
      }
    });
  });

  // CHR-1344 / ADR-014 — the click point inside the anchor node.
  describe("pin offsets", () => {
    beforeEach(async () => {
      await writeMockup(store, { mockup: "cart-options", variant: "a", mode: "create", html: `<section id="cart"><li id="item-1">Tea</li></section>` });
    });

    const threadsOf = async (q: string) => (await get(`/api/comments?${q}`)).json.threads as Array<{ offset?: { x: number; y: number } }>;

    it("stores the offset of the clicked node, clamped and rounded, and GET returns it only when present", async () => {
      const a = await post("/api/comments", { screen: "home", node_id: "n2", text: "a", offsets: { n2: { x: 0.123456, y: 4 }, n1: { x: 0.5, y: 0.5 } } });
      expect(a.status).toBe(201);
      expect(a.json.offset).toEqual({ x: 0.123, y: 1 });
      await post("/api/comments", { screen: "home", node_id: "n1", text: "none" });
      const threads = await threadsOf("screen=home");
      expect(threads[0]!.offset).toEqual({ x: 0.123, y: 1 });
      expect(threads[1]).not.toHaveProperty("offset");
    });

    it("uses the entry of the node the click maps to (an instance or slot owner), not the clicked id", async () => {
      const a = await post("/api/comments", { screen: "pick", node_id: "chip-a", text: "a", offsets: { "chip-a": { x: 0.9, y: 0.9 }, picker: { x: 0.2, y: 0.3 } } });
      expect(a.json.node_id).toBe("pick.picker");
      expect(a.json.offset).toEqual({ x: 0.2, y: 0.3 });
      const b = await post("/api/comments", { screen: "pick", node_id: "chip-a", text: "b", offsets: { "chip-a": { x: 0.9, y: 0.9 } } });
      expect(b.status).toBe(201);
      expect(b.json).not.toHaveProperty("offset");
    });

    it("stores a mockup node offset", async () => {
      const a = await post("/api/comments", { mockup: "cart-options", variant: "a", node_id: "item-1", text: "a", offsets: { "item-1": { x: 0.5, y: 0.25 }, cart: { x: 0.1, y: 0.1 } } });
      expect(a.json.offset).toEqual({ x: 0.5, y: 0.25 });
      expect((await threadsOf("mockup=cart-options"))[0]!.offset).toEqual({ x: 0.5, y: 0.25 });
    });

    it("refuses a non-object, a non-numeric or non-finite value, and offsets without a node, on a reply or on an item", async () => {
      const base = { screen: "home", node_id: "n2", text: "a" };
      for (const offsets of ["x", [], null, { n2: 3 }, { n2: { x: "0.1", y: 0.1 } }, { n2: { x: 0.1 } }, { n2: { x: null, y: 0.1 } }]) {
        expect((await post("/api/comments", { ...base, offsets })).status, JSON.stringify(offsets)).toBe(400);
      }
      const ok = { n2: { x: 0.1, y: 0.1 } };
      expect((await post("/api/comments", { screen: "home", node_id: null, text: "a", offsets: ok })).status).toBe(400);
      expect((await post("/api/comments", { screen: "home", text: "a", offsets: ok })).status).toBe(400);
      const root = await post("/api/comments", base);
      expect((await post("/api/comments", { parent_id: root.json.id, text: "r", offsets: ok })).status).toBe(400);
      expect((await post("/api/comments", { item: "persona:member-ana", text: "q", offsets: ok })).status).toBe(400);
    });

    it("a preview reanchor stores the new click offset; a reanchor without one clears it", async () => {
      const root = await post("/api/comments", { screen: "home", node_id: "n2", text: "a", offsets: { n2: { x: 0.2, y: 0.2 } } });
      const id = root.json.id as string;
      expect((await post("/api/comments", { action: "reanchor", comment_id: id, screen: "home", node_id: "n1", offsets: { n1: { x: 0.7, y: 0.6 } } })).status).toBe(200);
      expect((await threadsOf("screen=home"))[0]!.offset).toEqual({ x: 0.7, y: 0.6 });
      expect((await post("/api/comments", { action: "reanchor", comment_id: id, screen: "home", node_id: "n2" })).status).toBe(200);
      expect((await threadsOf("screen=home"))[0]).not.toHaveProperty("offset");
    });

    it("refuses bad offsets on a reanchor, and offsets on other actions", async () => {
      const root = await post("/api/comments", { screen: "home", node_id: "n2", text: "a" });
      const id = root.json.id as string;
      expect((await post("/api/comments", { action: "reanchor", comment_id: id, screen: "home", node_id: "n1", offsets: { n1: { x: Number.NaN, y: 1 } } })).status).toBe(400);
      expect((await post("/api/comments", { action: "reanchor", comment_id: id, screen: "home", node_id: "n1", offsets: 4 })).status).toBe(400);
      expect((await post("/api/comments", { action: "reopen", comment_id: id, offsets: { n1: { x: 0, y: 0 } } })).status).toBe(400);
    });
  });

  // CHR-1337 / ADR-013 — use-case item threads and the scope=usecases selector.
  describe("use-case item threads", () => {
    beforeEach(async () => {
      await setUseCases(store, {
        dimensions: [{ id: "membership", name: "Membership", values: [{ id: "student", label: "Student" }] }],
        personas: [{ id: "member-ana", name: "Ana", traits: { membership: "student" } }],
        data_objects: [{ id: "loan", name: "Loan", fields: [{ name: "status", type: "string" }] }],
        use_cases: [
          {
            id: "borrow-a-book",
            title: "Borrow a book",
            personas: ["member-ana"],
            inputs: [{ object: "loan", example: { status: "available" } }],
            outputs: [{ object: "loan", example: { status: "on-loan" } }],
            steps: [{ id: "borrow", actor: "member-ana", action: "Borrows" }],
          },
        ],
      });
    });

    it("POST creates a root on a step and on a pool card, node_id defaulting to the item", async () => {
      const step = await post("/api/comments", { item: "use_case:borrow-a-book", node_id: "use_case:borrow-a-book/borrow", text: "Who confirms?" });
      expect(step.status).toBe(201);
      expect(step.json).toMatchObject({ item: "use_case:borrow-a-book", node_id: "use_case:borrow-a-book/borrow", author: "human", parent_id: null });
      expect(step.json).not.toHaveProperty("screen");
      const card = await post("/api/comments", { item: "persona:member-ana", text: "Too generic" });
      expect(card.json).toMatchObject({ item: "persona:member-ana", node_id: "persona:member-ana" });
    });

    it("POST refuses a bad item root: 400 for grammar and mixed targets, 404 for an anchor that does not resolve", async () => {
      expect((await post("/api/comments", { item: "persona:member-ana", screen: "home", text: "x" })).status).toBe(400);
      expect((await post("/api/comments", { item: "persona:member-ana", mockup: "m", variant: "a", text: "x" })).status).toBe(400);
      expect((await post("/api/comments", { item: "persona:member-ana", node_id: "persona:other", text: "x" })).status).toBe(400);
      expect((await post("/api/comments", { item: "persona:member-ana", node_id: "n1", text: "x" })).status).toBe(400);
      expect((await post("/api/comments", { item: "nonsense", text: "x" })).status).toBe(400);
      expect((await post("/api/comments", { item: "persona:member-ana", text: "" })).status).toBe(400);
      expect((await post("/api/comments", { item: "use_case:borrow-a-book", node_id: "use_case:borrow-a-book/gone", text: "x" })).status).toBe(404);
      expect((await post("/api/comments", { item: "persona:nobody", text: "x" })).status).toBe(404);
      expect(((await get("/api/comments?scope=usecases")).json.comments as unknown[]).length).toBe(0);
    });

    it("GET scope=usecases lists item threads only, with item and detached computed on read", async () => {
      await post("/api/comments", { screen: "home", node_id: "n2", text: "screen thread" });
      const step = await post("/api/comments", { item: "use_case:borrow-a-book", node_id: "use_case:borrow-a-book/borrow", text: "step" });
      await post("/api/comments", { text: "yes", parent_id: step.json.id });
      await post("/api/comments", { item: "persona:member-ana", text: "persona" });

      const { status, json } = await get("/api/comments?scope=usecases");
      expect(status).toBe(200);
      expect(json.threads).toEqual([
        { id: step.json.id, item: "use_case:borrow-a-book", node_id: "use_case:borrow-a-book/borrow", author: "human", status: "open", detached: false, reply_count: 1 },
        expect.objectContaining({ item: "persona:member-ana", node_id: "persona:member-ana", detached: false, reply_count: 0 }),
      ]);
      expect(json.comments).toHaveLength(3);
      expect(json.comments).toEqual(expect.arrayContaining([expect.objectContaining({ item: "use_case:borrow-a-book", text: "yes", parent_id: step.json.id })]));

      // scope=screens and screen= leave item threads out
      expect(((await get("/api/comments?scope=screens")).json.threads as unknown[]).length).toBe(1);
      expect(((await get("/api/comments?screen=home")).json.threads as unknown[]).length).toBe(1);

      await setUseCases(store, { use_cases: [{ id: "borrow-a-book", steps: [{ id: "other", actor: "member-ana", action: "x" }] }] });
      const after = (await get("/api/comments?scope=usecases")).json.threads as { item: string; detached: boolean }[];
      expect(after.map((t) => [t.item, t.detached])).toEqual([["use_case:borrow-a-book", true], ["persona:member-ana", false]]);
    });

    it("rejects two selectors and an unknown scope", async () => {
      expect((await get("/api/comments?scope=usecases&screen=home")).status).toBe(400);
      expect((await get("/api/comments?scope=nope")).status).toBe(400);
    });

    it("POST action reanchor moves an item thread; a kind mismatch is 400, a missing anchor 404", async () => {
      const root = await post("/api/comments", { item: "use_case:borrow-a-book", node_id: "use_case:borrow-a-book/borrow", text: "q" });
      const id = root.json.id as string;
      expect((await post("/api/comments", { action: "reanchor", comment_id: id, item: "persona:member-ana", node_id: "persona:member-ana" })).status).toBe(200);
      expect(((await get("/api/comments?scope=usecases")).json.threads as { item: string; node_id: string }[])[0]).toMatchObject({ item: "persona:member-ana", node_id: "persona:member-ana" });
      expect((await post("/api/comments", { action: "reanchor", comment_id: id, item: "persona:gone", node_id: "persona:gone" })).status).toBe(404);
      expect((await post("/api/comments", { action: "reanchor", comment_id: id, item: "persona:member-ana", node_id: "use_case:borrow-a-book" })).status).toBe(400);
      expect((await post("/api/comments", { action: "reanchor", comment_id: id, screen: "home", node_id: "n2" })).status).toBe(400);
      const screenThread = await post("/api/comments", { screen: "home", node_id: "n2", text: "s" });
      expect((await post("/api/comments", { action: "reanchor", comment_id: screenThread.json.id, item: "persona:member-ana", node_id: "persona:member-ana" })).status).toBe(400);
    });

    it("resolves and deletes an item thread through the existing actions", async () => {
      const root = await post("/api/comments", { item: "persona:member-ana", text: "q" });
      await post("/api/comments", { parent_id: root.json.id, resolved: true });
      expect(((await get("/api/comments?scope=usecases")).json.threads as { status: string }[])[0]!.status).toBe("resolved");
      await post("/api/comments", { action: "delete", comment_id: root.json.id });
      expect((await get("/api/comments?scope=usecases")).json.threads).toEqual([]);
    });
  });
});
