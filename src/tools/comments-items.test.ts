import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setupProject, estimateTokens, type ProjectFixture } from "./test-fixtures.js";
import { applyThreadAction, createAgentComment, createComment, readCommentRecordsWithStats, replyComment } from "./comments.js";
import { parseAnchorRef, resolveItemAnchor } from "./comment-items.js";
import { findNodes, getNode, getProject, getScreen, listComments } from "./reads.js";
import { deleteEntity } from "./lifecycle.js";
import { setUseCases } from "./usecases.js";
import { writeHtml } from "./writes.js";
import { ToolError } from "./types.js";

type Listed = { id: string; screen?: string; item?: string; node: string | null; detached?: boolean; status: string; body: string; reply_count: number; agent?: string };

const list = async (fx: ProjectFixture, input: Parameters<typeof listComments>[1] = {}): Promise<Listed[]> => (await listComments(fx.store, input)).comments as Listed[];

async function rejects(promise: Promise<unknown>): Promise<ToolError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ToolError);
    return err as ToolError;
  }
  throw new Error("expected the call to be refused");
}

const LINE = { parent_id: null, author: "human", text: "hand", resolved: false, ts: "2026-01-01T00:00:00.000Z" };

// CHR-1337 / ADR-013 — comment threads anchored to use-case items.
describe("comments on use-case items", () => {
  let fx: ProjectFixture;

  const borrow = {
    id: "borrow-a-book",
    title: "Borrow a book",
    personas: ["member-ana"],
    inputs: [{ object: "loan", example: { status: "available" } }],
    outputs: [{ object: "loan", example: { status: "on-loan" } }],
    steps: [
      { id: "borrow", actor: "member-ana", action: "Borrows the book" },
      { id: "confirm", actor: "system", action: "Records the loan" },
    ],
    branches: [{ id: "limit-reached", title: "Limit reached", from: "borrow", when: [{ subject: "loan", property: "status", value: "on-loan" }], steps: [{ id: "refuse", actor: "system", action: "Refuses" }] }],
    variants: [
      {
        id: "staff",
        title: "Staff",
        when: { membership: ["staff"] },
        steps: [{ op: "insert_after", step_id: "borrow", step: { id: "variant-only-step", actor: "system", action: "Extra" } }],
      },
    ],
  };

  beforeEach(async () => {
    fx = await setupProject();
    await setUseCases(fx.store, {
      dimensions: [{ id: "membership", name: "Membership", values: [{ id: "student", label: "Student" }, { id: "staff", label: "Staff" }] }],
      personas: [{ id: "member-ana", name: "Ana", traits: { membership: "student" } }],
      data_objects: [{ id: "loan", name: "Loan", fields: [{ name: "status", type: "enum", values: ["available", "on-loan"] }] }],
      use_cases: [borrow],
    });
    await fx.store.writeWorld({
      entities: [{ id: "leo", name: "Leo" }],
      relationship_types: [{ id: "parent-of", label: "is parent of" }],
      constellations: [{ id: "one-child", name: "One child", relationships: [] }],
    } as never);
    await writeHtml(fx.store, { screen: "home", mode: "create", title: "Home", html_aug: `<div id="root"><p id="card">x</p></div>` });
  });
  afterEach(() => fx.cleanup());

  describe("grammar", () => {
    it("parses every anchor type and refuses the rest", () => {
      expect(parseAnchorRef("use_case:borrow-a-book")?.type).toBe("use_case");
      expect(parseAnchorRef("use_case:borrow-a-book/borrow")).toMatchObject({ type: "step", sub: "borrow" });
      expect(parseAnchorRef("use_case:borrow-a-book/branch:limit-reached")).toMatchObject({ type: "branch", sub: "limit-reached" });
      expect(parseAnchorRef("use_case:borrow-a-book/field:outcome")?.type).toBe("outcome");
      for (const kind of ["persona", "dimension", "constellation", "entity", "relationship_type", "data_object"]) expect(parseAnchorRef(`${kind}:some-id`)?.type).toBe(kind);
      for (const bad of ["persona:x/y", "use_case:Bad", "use_case:a/", "use_case:a/branch:", "use_case:a/field:title", "home.card", "mockup:m#a.x", "borrow", "world:x"]) {
        expect(parseAnchorRef(bad), bad).toBeUndefined();
      }
    });
  });

  describe("storage", () => {
    it("keeps old lines, accepts item lines and counts a malformed item line", async () => {
      await fx.store.appendComment(JSON.stringify({ ...LINE, id: "cmt_old", screen: "home", node_id: "home.card" }));
      await fx.store.appendComment(JSON.stringify({ ...LINE, id: "cmt_item", item: "persona:member-ana", node_id: "persona:member-ana" }));
      await fx.store.appendComment(JSON.stringify({ ...LINE, id: "cmt_nullnode", item: "persona:member-ana", node_id: null }));
      await fx.store.appendComment(JSON.stringify({ ...LINE, id: "cmt_other", item: "persona:member-ana", node_id: "persona:other" }));
      await fx.store.appendComment(JSON.stringify({ ...LINE, id: "cmt_badref", item: "unknown:x", node_id: "unknown:x" }));
      const { records, skippedMalformedLines } = await readCommentRecordsWithStats(fx.store);
      expect(records.map((r) => r.id)).toEqual(["cmt_old", "cmt_item"]);
      expect(skippedMalformedLines).toBe(3);
    });

    it("is byte-identical for a project without item threads", async () => {
      await createAgentComment(fx.store, { screen: "home", node: "card", body: "hi" }, "tester");
      const res = await listComments(fx.store, {});
      expect(JSON.stringify(res)).not.toContain("item");
      expect(await getProject(fx.store, {})).toMatchObject({ open_comment_count: 1 });
    });
  });

  describe("create_comment with an item", () => {
    it("opens a thread on a step, defaults the node to the item, and answers with item + node", async () => {
      const step = await createAgentComment(fx.store, { item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/borrow", body: "Who confirms?" }, "tester");
      expect(step).toMatchObject({ item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/borrow", status: "open", path: "comments.jsonl" });
      const card = await createAgentComment(fx.store, { item: "persona:member-ana", body: "Too generic?" }, "tester");
      expect(card).toMatchObject({ item: "persona:member-ana", node: "persona:member-ana" });
      const roots = await list(fx);
      expect(roots).toEqual([
        expect.objectContaining({ item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/borrow", author: "agent", agent: "tester", body: "Who confirms?" }),
        expect.objectContaining({ item: "persona:member-ana", node: "persona:member-ana" }),
      ]);
      expect(roots[0]).not.toHaveProperty("screen");
      expect(roots[0]).not.toHaveProperty("detached");
    });

    it("anchors to branch, outcome, variant-only steps and every pool kind", async () => {
      const anchors = [
        "use_case:borrow-a-book/branch:limit-reached",
        "use_case:borrow-a-book/field:outcome",
        "use_case:borrow-a-book/variant-only-step",
        "use_case:borrow-a-book/refuse",
        "dimension:membership",
        "data_object:loan",
        "entity:leo",
        "relationship_type:parent-of",
        "constellation:one-child",
      ];
      for (const node of anchors) {
        const item = node.split("/")[0]!;
        expect(await createAgentComment(fx.store, { item, node, body: "q" }, "t"), node).toMatchObject({ node });
      }
    });

    it("refuses with validation_failed, not_found and invalid_state", async () => {
      const bad = (input: Parameters<typeof createAgentComment>[1]): Promise<ToolError> => rejects(createAgentComment(fx.store, input, "t"));
      expect((await bad({ item: "use_case:borrow-a-book", screen: "home", body: "x" })).code).toBe("validation_failed");
      expect((await bad({ item: "use_case:borrow-a-book", mockup: "m", body: "x" })).code).toBe("validation_failed");
      expect((await bad({ item: "use_case:borrow-a-book", variant: "a", body: "x" })).code).toBe("validation_failed");
      expect((await bad({ item: "use_case:borrow-a-book/borrow", body: "x" })).code).toBe("validation_failed");
      expect((await bad({ item: "nonsense", body: "x" })).code).toBe("validation_failed");
      expect((await bad({ item: "use_case:borrow-a-book", node: "borrow", body: "x" })).code).toBe("validation_failed");
      expect((await bad({ item: "use_case:borrow-a-book", node: "home.card", body: "x" })).code).toBe("validation_failed");
      expect((await bad({ item: "use_case:borrow-a-book", node: "persona:member-ana", body: "x" })).code).toBe("validation_failed");
      expect((await bad({ item: "use_case:borrow-a-book", body: "  " })).code).toBe("validation_failed");
      expect((await bad({ item: "use_case:gone", body: "x" })).code).toBe("not_found");
      expect((await bad({ item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/nope", body: "x" })).code).toBe("not_found");
      expect((await bad({ item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/branch:nope", body: "x" })).code).toBe("not_found");
      expect((await bad({ item: "persona:nobody", body: "x" })).code).toBe("not_found");
      await writeFile(join(fx.dir, "usecases", "personas.json"), "{ not json");
      expect((await bad({ item: "persona:member-ana", body: "x" })).code).toBe("invalid_state");
    });

    it("uses one resolver: the same refusals as a re-anchor", async () => {
      await expect(resolveItemAnchor(fx.store, { node: "use_case:borrow-a-book/nope" })).rejects.toMatchObject({ code: "not_found" });
      await expect(resolveItemAnchor(fx.store, { node: "nope" })).rejects.toMatchObject({ code: "validation_failed" });
      expect(await resolveItemAnchor(fx.store, { node: "use_case:borrow-a-book/confirm" })).toEqual({ item: "use_case:borrow-a-book", node_id: "use_case:borrow-a-book/confirm" });
    });
  });

  describe("list_comments", () => {
    beforeEach(async () => {
      const make = (item: string, node: string | undefined, body: string): Promise<unknown> => createAgentComment(fx.store, { item, ...(node ? { node } : {}), body }, "t");
      await make("use_case:borrow-a-book", undefined, "header");
      await make("use_case:borrow-a-book", "use_case:borrow-a-book/borrow", "step");
      await make("use_case:borrow-a-book", "use_case:borrow-a-book/branch:limit-reached", "branch");
      await make("use_case:borrow-a-book", "use_case:borrow-a-book/field:outcome", "outcome");
      await make("persona:member-ana", undefined, "persona");
      await make("data_object:loan", undefined, "data");
      await createAgentComment(fx.store, { screen: "home", node: "card", body: "screen" }, "t");
    });

    it("filters by use_case, kind and node, and lists everything without a filter", async () => {
      expect((await list(fx)).map((c) => c.body)).toEqual(["header", "step", "branch", "outcome", "persona", "data", "screen"]);
      expect((await list(fx, { use_case: "borrow-a-book" })).map((c) => c.body)).toEqual(["header", "step", "branch", "outcome"]);
      expect((await list(fx, { use_case: "borrow-a-book", kind: "step" })).map((c) => c.body)).toEqual(["step"]);
      expect((await list(fx, { use_case: "borrow-a-book", kind: "use_case" })).map((c) => c.body)).toEqual(["header"]);
      expect((await list(fx, { kind: "persona" })).map((c) => c.body)).toEqual(["persona"]);
      expect((await list(fx, { kind: "outcome" })).map((c) => c.body)).toEqual(["outcome"]);
      expect((await list(fx, { kind: "branch" })).map((c) => c.body)).toEqual(["branch"]);
      expect((await list(fx, { node: "use_case:borrow-a-book/branch:limit-reached" })).map((c) => c.body)).toEqual(["branch"]);
      expect((await list(fx, { node: "persona:member-ana", kind: "step" })).map((c) => c.body)).toEqual(["persona"]);
      expect((await list(fx, { screen: "home" })).map((c) => c.body)).toEqual(["screen"]);
    });

    it("refuses use_case or kind together with screen or mockup", async () => {
      expect((await rejects(listComments(fx.store, { use_case: "borrow-a-book", screen: "home" }))).code).toBe("validation_failed");
      expect((await rejects(listComments(fx.store, { kind: "step", mockup: "m" }))).code).toBe("validation_failed");
    });

    it("stays inside the response budget: <= 60 tokens per root, <= 1200 per 20-thread page, no use-case content", async () => {
      for (let i = 0; i < 14; i++) await createAgentComment(fx.store, { item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/borrow", body: "Who?" }, "t");
      const res = await listComments(fx.store, { kind: "step", limit: 20 });
      const comments = res.comments as Listed[];
      expect(comments).toHaveLength(15);
      for (const c of comments) expect(estimateTokens(c)).toBeLessThanOrEqual(60);
      expect(estimateTokens(res)).toBeLessThanOrEqual(1200);
      expect(JSON.stringify(res)).not.toContain("Borrows the book");
      // ADR-013: a use-case root costs about 6-10 tokens more than a screen root of the same words.
      await createAgentComment(fx.store, { screen: "home", node: "card", body: "Who?" }, "t");
      const screenRoot = (await list(fx, { screen: "home" })).at(-1)!;
      const itemRoot = comments.at(-1)!;
      expect(estimateTokens(itemRoot) - estimateTokens(screenRoot)).toBeLessThanOrEqual(12);
    });

    it("includes replies and counts them", async () => {
      const [step] = await list(fx, { kind: "step" });
      await replyComment(fx.store, { comment_id: step!.id, body: "The librarian." }, "t");
      const withReplies = await list(fx, { kind: "step", include_replies: true });
      expect(withReplies).toHaveLength(2);
      expect(withReplies[0]).toMatchObject({ reply_count: 1 });
      expect(withReplies[1]).toMatchObject({ item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/borrow", body: "The librarian." });
    });
  });

  describe("detached, computed on read", () => {
    it("detaches when the id disappears and attaches again when it comes back", async () => {
      await createAgentComment(fx.store, { item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/confirm", body: "step" }, "t");
      await createAgentComment(fx.store, { item: "persona:member-ana", body: "persona" }, "t");
      const before = JSON.stringify(await fx.store.readComments());
      expect((await list(fx)).some((c) => c.detached)).toBe(false);

      await setUseCases(fx.store, { use_cases: [{ id: "borrow-a-book", steps: [{ id: "borrow", actor: "member-ana", action: "Borrows" }] }] });
      expect(await list(fx, { kind: "step" })).toEqual([expect.objectContaining({ detached: true })]);
      expect((await list(fx, { status: "detached" })).map((c) => c.body)).toEqual(["step"]);

      await deleteEntity(fx.store, { kind: "persona", name: "member-ana", force: true } as never);
      expect((await list(fx, { status: "detached" })).map((c) => c.body).sort()).toEqual(["persona", "step"]);
      expect(JSON.stringify(await fx.store.readComments())).toBe(before); // nothing stored

      await setUseCases(fx.store, { use_cases: [{ id: "borrow-a-book", steps: [{ id: "borrow", actor: "system", action: "Borrows" }, { id: "confirm", actor: "system", action: "Records" }] }] });
      expect((await list(fx, { kind: "step" }))[0]).not.toHaveProperty("detached");
    });

    it("detaches with a deleted case, also its header and outcome threads", async () => {
      await createAgentComment(fx.store, { item: "use_case:borrow-a-book", body: "header" }, "t");
      await createAgentComment(fx.store, { item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/field:outcome", body: "outcome" }, "t");
      await deleteEntity(fx.store, { kind: "use_case", name: "borrow-a-book" } as never);
      expect((await list(fx, { status: "detached" })).map((c) => c.body)).toEqual(["header", "outcome"]);
    });

    it("does not detach a thread whose case file cannot be read", async () => {
      await createAgentComment(fx.store, { item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/borrow", body: "step" }, "t");
      await writeFile(join(fx.dir, "usecases", "cases", "borrow-a-book.json"), "{ broken");
      expect((await list(fx))[0]).not.toHaveProperty("detached");
    });

    it("reads no use-case file when no item thread is in scope", async () => {
      await createAgentComment(fx.store, { screen: "home", body: "s" }, "t");
      await writeFile(join(fx.dir, "usecases", "cases", "borrow-a-book.json"), "{ broken");
      await writeFile(join(fx.dir, "usecases", "personas.json"), "{ broken");
      expect(await list(fx)).toHaveLength(1);
    });
  });

  describe("reply_comment", () => {
    it("re-anchors a detached thread to a full ref, to another case or pool, and keeps the kind", async () => {
      await createAgentComment(fx.store, { item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/confirm", body: "step" }, "t");
      const [root] = await list(fx);
      const moved = await replyComment(fx.store, { comment_id: root!.id, reanchor: "use_case:borrow-a-book/borrow" }, "t");
      expect(moved.node).toBe("use_case:borrow-a-book/borrow");
      expect(await list(fx)).toEqual([expect.objectContaining({ item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/borrow" })]);
      await replyComment(fx.store, { comment_id: root!.id, reanchor: "persona:member-ana", body: "moved" }, "t");
      expect(await list(fx, { include_replies: true })).toEqual([
        expect.objectContaining({ item: "persona:member-ana", node: "persona:member-ana" }),
        expect.objectContaining({ item: "persona:member-ana", body: "moved" }),
      ]);
      expect((await rejects(replyComment(fx.store, { comment_id: root!.id, reanchor: "borrow" }, "t"))).code).toBe("validation_failed");
      expect((await rejects(replyComment(fx.store, { comment_id: root!.id, reanchor: "home.card" }, "t"))).code).toBe("validation_failed");
      expect((await rejects(replyComment(fx.store, { comment_id: root!.id, reanchor: "use_case:borrow-a-book/gone" }, "t"))).code).toBe("not_found");
    });

    it("refuses a use-case ref on a screen thread", async () => {
      await createAgentComment(fx.store, { screen: "home", node: "card", body: "s" }, "t");
      const [root] = await list(fx);
      expect((await rejects(replyComment(fx.store, { comment_id: root!.id, reanchor: "persona:member-ana" }, "t"))).code).toBe("validation_failed");
    });

    it("resolves and reopens an item thread", async () => {
      await createAgentComment(fx.store, { item: "persona:member-ana", body: "q" }, "t");
      const [root] = await list(fx);
      await replyComment(fx.store, { comment_id: root!.id, body: "done", resolve: true }, "t");
      expect(await list(fx)).toEqual([]);
      expect(await list(fx, { status: "resolved" })).toHaveLength(1);
      await replyComment(fx.store, { comment_id: root!.id, reopen: true }, "t");
      expect(await list(fx)).toHaveLength(1);
    });
  });

  describe("human writes (createComment / applyThreadAction)", () => {
    it("stores the resolved anchor as given, replies inherit it, a kind change is refused", async () => {
      const { item, node_id } = await resolveItemAnchor(fx.store, { item: "use_case:borrow-a-book", node: "use_case:borrow-a-book/borrow" });
      const root = await createComment(fx.store, { item, node_id, text: "Hmm" });
      expect(root).toMatchObject({ item, node_id, author: "human" });
      const reply = await createComment(fx.store, { screen: "", text: "yes", parent_id: root.id });
      expect(reply).toMatchObject({ item, node_id });
      const anchor = await resolveItemAnchor(fx.store, { item: "persona:member-ana" });
      await applyThreadAction(fx.store, { comment_id: root.id, action: "reanchor", anchor });
      expect(await list(fx)).toEqual([expect.objectContaining({ item: "persona:member-ana", node: "persona:member-ana" })]);
      await expect(applyThreadAction(fx.store, { comment_id: root.id, action: "reanchor", anchor: { screen: "home", node_id: "home.card" } })).rejects.toMatchObject({ code: "validation_failed" });
    });
  });

  describe("readers that must skip use-case threads", () => {
    it("counts them in get_project only, and keeps them out of get_screen, get_node and find_nodes", async () => {
      await createAgentComment(fx.store, { item: "persona:member-ana", body: "p" }, "t");
      await createAgentComment(fx.store, { screen: "home", node: "card", body: "s" }, "t");
      const project = await getProject(fx.store, { view: "tree" });
      expect(project.open_comment_count).toBe(2);
      expect(JSON.stringify(project)).not.toContain("persona:member-ana");
      const screen = await getScreen(fx.store, { screen: "home", view: "full", fields: ["comments", "open_comment_count"] });
      expect(JSON.stringify(screen.comments)).not.toContain("persona");
      expect(screen.open_comment_count).toBe(1);
      const node = await getNode(fx.store, { node: "home.card", view: "full", fields: ["comments"] });
      expect((node.comments as unknown[]).length).toBe(1);
      const found = await findNodes(fx.store, { where: [{ kind: "has_comments" }] });
      expect(JSON.stringify(found)).not.toContain("persona");
    });
  });
});
