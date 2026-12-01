import { describe, it, expect } from "vitest";
import { numberThreads, pinnedThreads, placePopover, relativeTime, mentionAt, authorLabel, countRow, mockupCommentTarget, threadKind, clickOffsets, offsetSpot } from "./comment-canvas.js";

// CHR-1248 — the pure parts of the canvas comment layer.
describe("numberThreads", () => {
  it("numbers threads 1-based in log order, resolved ones included", () => {
    expect([...numberThreads([{ id: "a" }, { id: "b" }, { id: "c" }])]).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
  });
});

describe("pinnedThreads", () => {
  const threads = [
    { id: "a", status: "open" },
    { id: "b", status: "resolved" },
  ];
  it("pins open threads, resolved ones only with Show resolved", () => {
    expect(pinnedThreads(threads, { showResolved: false }).map((t) => t.id)).toEqual(["a"]);
    expect(pinnedThreads(threads, { showResolved: true }).map((t) => t.id)).toEqual(["a", "b"]);
  });
});

describe("placePopover", () => {
  const view = { left: 0, top: 0, right: 1000, bottom: 800 };
  const size = { width: 320, height: 200 };
  it("opens to the right of the element", () => {
    expect(placePopover({ left: 100, top: 100, right: 200, bottom: 140 }, size, view)).toEqual({ left: 214, top: 92, side: "right" });
  });
  it("flips left when the right has no room", () => {
    expect(placePopover({ left: 600, top: 100, right: 900, bottom: 140 }, size, view)).toMatchObject({ left: 266, side: "left" });
  });
  it("goes below when neither side has room, clamped into the view", () => {
    const place = placePopover({ left: 200, top: 100, right: 800, bottom: 140 }, size, view);
    expect(place).toMatchObject({ top: 154, side: "below" });
    expect(place.left).toBeLessThanOrEqual(view.right - size.width);
  });
  it("goes above when below has no room either", () => {
    expect(placePopover({ left: 200, top: 600, right: 800, bottom: 700 }, size, view)).toMatchObject({ top: 386, side: "above" });
  });
  it("keeps a side placement inside the view vertically", () => {
    expect(placePopover({ left: 100, top: 750, right: 200, bottom: 790 }, size, view).top).toBe(592);
  });
});

describe("relativeTime", () => {
  const now = Date.parse("2026-11-26T12:00:00.000Z");
  it("reads now, minutes, hours and days", () => {
    expect(relativeTime("2026-11-26T11:59:30.000Z", now)).toBe("now");
    expect(relativeTime("2026-11-26T11:55:00.000Z", now)).toBe("5m");
    expect(relativeTime("2026-11-26T10:00:00.000Z", now)).toBe("2h");
    expect(relativeTime("2026-11-23T12:00:00.000Z", now)).toBe("3d");
  });
  it("is empty for a missing or broken timestamp", () => {
    expect(relativeTime(undefined, now)).toBe("");
    expect(relativeTime("nope", now)).toBe("");
  });
});

describe("mentionAt", () => {
  it("finds the @-mention being typed at the caret", () => {
    expect(mentionAt("hi @ux", 6)).toEqual({ start: 3, query: "ux" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
  });
  it("ignores an @ inside a word and text after the caret", () => {
    expect(mentionAt("mail@ux", 7)).toBeNull();
    expect(mentionAt("hi @ux done", 11)).toBeNull();
  });
});

describe("authorLabel", () => {
  it("names the agent, falls back to Agent, and calls the human You", () => {
    expect(authorLabel({ author: "agent", agent: "ux-agent" })).toBe("ux-agent");
    expect(authorLabel({ author: "agent" })).toBe("Agent");
    expect(authorLabel({ author: "human" })).toBe("You");
  });
});

describe("countRow", () => {
  it("counts open threads and their detached share", () => {
    expect(countRow([])).toEqual({ label: "No open comments", open: 0, detached: 0 });
    expect(countRow([{ status: "resolved", detached: false }])).toMatchObject({ label: "No open comments" });
    expect(countRow([{ status: "open", detached: false }])).toMatchObject({ label: "1 open comment", open: 1 });
    expect(
      countRow([
        { status: "open", detached: true },
        { status: "open", detached: false },
      ]),
    ).toEqual({ label: "2 open comments", open: 2, detached: 1 });
  });
});

describe("threadKind", () => {
  it("is resolved first, then detached, else open", () => {
    expect(threadKind({ status: "resolved", detached: true })).toBe("resolved");
    expect(threadKind({ status: "open", detached: true })).toBe("detached");
    expect(threadKind({ status: "open", detached: false })).toBe("open");
  });
});

describe("mockupCommentTarget", () => {
  const el = (id, parent) => ({ id, closest: (sel) => (sel === "[id]" ? (id ? { id } : parent?.closest(sel) ?? null) : null) });
  it("picks the nearest element with an authored id, the whole variant when there is none", () => {
    const card = el("a-card");
    expect(mockupCommentTarget(el("", card))).toEqual({ el: { id: "a-card" }, id: "a-card" });
    expect(mockupCommentTarget(el(""))).toEqual({ el: null, id: null });
    expect(mockupCommentTarget(null)).toEqual({ el: null, id: null });
  });
});

// CHR-1344 / ADR-014 — the click point inside the anchor node.
describe("offsetSpot", () => {
  it("places the pin at the fractions of the box", () => {
    expect(offsetSpot({ left: 100, top: 40, right: 300, bottom: 140 }, { x: 0.25, y: 0.5 })).toEqual({ x: 150, y: 90 });
    expect(offsetSpot({ left: 100, top: 40, right: 300, bottom: 140 }, { x: 1, y: 0 })).toEqual({ x: 300, y: 40 });
  });
});

describe("clickOffsets", () => {
  /** An element stub: rect in its document's CSS pixels, parent chain through closest("[id]"). */
  const node = (id, rect, parent = null, doc = { body: {} }) => {
    const el = {
      id,
      ownerDocument: doc,
      parentElement: parent,
      getBoundingClientRect: () => ({ left: rect[0], top: rect[1], width: rect[2] - rect[0], height: rect[3] - rect[1] }),
      closest: () => el,
    };
    return el;
  };

  it("gives the clicked element and every id-bearing ancestor its own fractions, body excluded", () => {
    const doc = { body: {} };
    const outer = node("outer", [0, 0, 400, 200], doc.body, doc);
    outer.parentElement = doc.body;
    const inner = node("inner", [100, 50, 200, 150], outer, doc);
    outer.closest = () => outer;
    doc.body.closest = () => null;
    expect(clickOffsets(inner, { x: 150, y: 75 })).toEqual({ inner: { x: 0.5, y: 0.25 }, outer: { x: 0.375, y: 0.375 } });
  });

  it("clamps a point outside the box and skips an empty box", () => {
    const doc = { body: {} };
    const el = node("a", [0, 0, 100, 100], null, doc);
    expect(clickOffsets(el, { x: -20, y: 400 })).toEqual({ a: { x: 0, y: 1 } });
    const empty = node("e", [10, 10, 10, 50], null, doc);
    expect(clickOffsets(empty, { x: 10, y: 20 })).toBeUndefined();
  });

  it("says nothing without an element or a usable point", () => {
    expect(clickOffsets(null, { x: 1, y: 1 })).toBeUndefined();
    expect(clickOffsets(node("a", [0, 0, 10, 10]), undefined)).toBeUndefined();
    expect(clickOffsets(node("a", [0, 0, 10, 10]), { x: Number.NaN, y: 1 })).toBeUndefined();
  });
});
