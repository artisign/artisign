// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { lastMessages, lastAuthorOf, lastAuthorName, markLastAuthor, setAgentSlotLookup } from "./comment-last.js";
import { panelRows } from "./comments-panel.js";

const msg = (id, parent_id, author, agent) => ({ id, parent_id, author, ...(agent ? { agent } : {}), text: id, ts: "2026-12-04T10:00:00.000Z" });

describe("last author of a thread (CHR-1359)", () => {
  it("is the newest message of each thread, not the opener", () => {
    const comments = [msg("a", null, "human"), msg("b", null, "agent", "ux"), msg("a1", "a", "agent", "ux"), msg("a2", "a", "human"), msg("b1", "b", "agent", "review")];
    const last = lastMessages(comments);
    expect(last.get("a")?.id).toBe("a2");
    expect(last.get("b")?.id).toBe("b1");
  });

  it("falls back to the opener for a thread with no messages in the list, and keeps only what the colour needs", () => {
    expect(lastAuthorOf({ author: "agent", agent: "ux" }, undefined)).toEqual({ author: "agent", agent: "ux" });
    expect(lastAuthorOf({ author: "agent", agent: "ux" }, msg("x", "t", "human"))).toEqual({ author: "human" });
    expect(lastAuthorOf({ author: "human" }, msg("x", "t", "agent"))).toEqual({ author: "agent" });
  });

  it("names the author for the accessible name", () => {
    expect(lastAuthorName({ author: "human" })).toBe("you");
    expect(lastAuthorName({ author: "agent", agent: "review-agent" })).toBe("review-agent");
    expect(lastAuthorName({ author: "agent" })).toBe("Agent");
  });

  describe("markLastAuthor", () => {
    beforeEach(() => setAgentSlotLookup((name) => ({ "ux-agent": 1, "review-agent": 2 })[name] ?? null));

    it("sets the kind and the agent's palette slot", () => {
      const el = document.createElement("div");
      markLastAuthor(el, { author: "agent", agent: "review-agent" });
      expect([el.dataset.kind, el.dataset.last, el.dataset.lastSlot]).toEqual(["agent", "agent", "2"]);
      markLastAuthor(el, { author: "human" });
      expect([el.dataset.kind, el.dataset.last, el.dataset.lastSlot]).toEqual(["human", "human", undefined]);
    });

    it("sets no slot for an agent that has none this session (it falls back to the agent edge)", () => {
      const el = document.createElement("div");
      markLastAuthor(el, { author: "agent", agent: "gone-agent" });
      expect([el.dataset.last, el.dataset.lastSlot]).toEqual(["agent", undefined]);
      markLastAuthor(el, { author: "agent" });
      expect(el.dataset.lastSlot).toBeUndefined();
    });
  });

  it("Comments panel rows carry the last author, not the opener", () => {
    const threads = [{ id: "t", node_id: "s.n", author: "human", status: "open", detached: false }];
    const comments = [msg("t", null, "human"), msg("r", "t", "agent", "ux-agent")];
    const [row] = panelRows(threads, comments, "open", { now: Date.parse("2026-12-04T10:05:00.000Z") });
    expect([row.author, row.agent]).toEqual(["agent", "ux-agent"]);
    const [resolved] = panelRows([{ ...threads[0], status: "resolved" }], comments, "resolved");
    expect(resolved.author).toBe("agent");
  });
});
