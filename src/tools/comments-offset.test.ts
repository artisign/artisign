import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupProject, type ProjectFixture } from "./test-fixtures.js";
import { createComment, replyComment, groupThreads, readCommentRecords, applyThreadAction, toPublicComment, normalizeOffset } from "./comments.js";
import { listComments } from "./reads.js";

// ADR-014 — the click point inside the anchor node, stored on root and reanchor lines.
describe("comment pin offset", () => {
  let fx: ProjectFixture;

  beforeEach(async () => {
    fx = await setupProject();
    await fx.store.writeScreen("home", `<div id="n1"><button id="n2"></button><button id="n3"></button></div>`);
  });
  afterEach(() => fx.cleanup());

  it("clamps to 0..1 and rounds to 3 decimals", () => {
    expect(normalizeOffset({ x: 0.123456, y: 1.7 })).toEqual({ x: 0.123, y: 1 });
    expect(normalizeOffset({ x: -3, y: 0.9996 })).toEqual({ x: 0, y: 1 });
  });

  it("stores the offset on a node root and never on a whole-screen root or a reply", async () => {
    const node = await createComment(fx.store, { screen: "home", node_id: "n2", text: "a", offset: { x: 0.25, y: 0.5 } });
    const whole = await createComment(fx.store, { screen: "home", node_id: null, text: "b", offset: { x: 0.25, y: 0.5 } });
    const reply = await createComment(fx.store, { parent_id: node.id, text: "c", offset: { x: 0.9, y: 0.9 } });
    expect(node.offset).toEqual({ x: 0.25, y: 0.5 });
    expect(whole).not.toHaveProperty("offset");
    expect(reply).not.toHaveProperty("offset");
  });

  it("the thread carries the current anchor's offset: root, then the latest reanchor, absent after a reanchor without one", async () => {
    const root = await createComment(fx.store, { screen: "home", node_id: "n2", text: "a", offset: { x: 0.2, y: 0.4 } });
    const at = async () => groupThreads(await readCommentRecords(fx.store))[0]!;
    expect((await at()).root.offset).toEqual({ x: 0.2, y: 0.4 });

    await applyThreadAction(fx.store, { comment_id: root.id, action: "reanchor", anchor: { screen: "home", node_id: "home.n3" }, offset: { x: 0.8, y: 0.1 } });
    expect((await at()).root.node_id).toBe("home.n3");
    expect((await at()).root.offset).toEqual({ x: 0.8, y: 0.1 });

    // An MCP reanchor has no click: the offset resets, even onto the same node.
    await replyComment(fx.store, { comment_id: root.id, reanchor: "n3" }, "agent-x");
    expect((await at()).root).not.toHaveProperty("offset");
  });

  it("an MCP reanchor never carries the old offset to another node", async () => {
    const root = await createComment(fx.store, { screen: "home", node_id: "n2", text: "a", offset: { x: 0.2, y: 0.4 } });
    await replyComment(fx.store, { comment_id: root.id, reanchor: "n3" }, "agent-x");
    expect(groupThreads(await readCommentRecords(fx.store))[0]!.root).not.toHaveProperty("offset");
  });

  it("MCP output stays offset-free", async () => {
    const root = await createComment(fx.store, { screen: "home", node_id: "n2", text: "a", offset: { x: 0.2, y: 0.4 } });
    const thread = groupThreads(await readCommentRecords(fx.store))[0]!;
    expect(toPublicComment(thread.root, 0)).not.toHaveProperty("offset");
    const listed = await listComments(fx.store, { screen: "home" });
    expect(JSON.stringify(listed)).not.toContain("offset");
    expect(root.offset).toBeDefined();
  });
});
