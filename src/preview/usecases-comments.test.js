// CHR-1328 — the anchors of card comments (ADR-013) and which threads a Use Cases view shows.
import { describe, it, expect } from "vitest";
import { parseAnchor, itemOf, threadInScope } from "./usecases-comments.js";

describe("parseAnchor", () => {
  it("reads every anchor of the grammar", () => {
    expect(parseAnchor("use_case:loan")).toEqual({ item: "use_case:loan", type: "use_case", id: "loan", part: "header" });
    expect(parseAnchor("use_case:loan/borrow")).toEqual({ item: "use_case:loan", type: "use_case", id: "loan", part: "step", sub: "borrow" });
    expect(parseAnchor("use_case:loan/branch:late")).toEqual({ item: "use_case:loan", type: "use_case", id: "loan", part: "branch", sub: "late" });
    expect(parseAnchor("use_case:loan/field:outcome")).toEqual({ item: "use_case:loan", type: "use_case", id: "loan", part: "outcome" });
    for (const type of ["persona", "dimension", "constellation", "entity", "relationship_type", "data_object"]) expect(parseAnchor(`${type}:x-1`)).toEqual({ item: `${type}:x-1`, type, id: "x-1", part: "card" });
  });

  it("a step called outcome is a step, not the outcome card", () => {
    expect(parseAnchor("use_case:loan/outcome")?.part).toBe("step");
  });

  it("refuses what is no anchor", () => {
    for (const bad of ["", "loan", "use_case:", ":loan", "persona:ana/step", "use_case:loan/"]) expect(parseAnchor(bad)).toBeNull();
  });

  it("itemOf is what POST /api/comments takes as `item`", () => {
    expect(itemOf("use_case:loan/branch:late")).toBe("use_case:loan");
    expect(itemOf("entity:library")).toBe("entity:library");
  });
});

describe("threadInScope", () => {
  const thread = (item, extra = {}) => ({ item, node_id: item, detached: false, ...extra });
  const view = (section, caseId = null, present = []) => ({ section, caseId, hasCard: (anchor) => present.includes(anchor) });

  it("the Use cases view shows the threads of the open case only", () => {
    expect(threadInScope(thread("use_case:loan", { node_id: "use_case:loan/borrow" }), view("cases", "loan"))).toBe(true);
    expect(threadInScope(thread("use_case:renew"), view("cases", "loan"))).toBe(false);
    expect(threadInScope(thread("use_case:loan"), view("cases", null))).toBe(false);
    expect(threadInScope(thread("persona:ana"), view("cases", "loan"))).toBe(false);
  });

  it("each pool shows its own kinds", () => {
    expect(threadInScope(thread("persona:ana"), view("personas"))).toBe(true);
    expect(threadInScope(thread("entity:library"), view("personas"))).toBe(false);
    for (const item of ["constellation:a", "entity:library", "relationship_type:borrows"]) expect(threadInScope(thread(item), view("world"))).toBe(true);
    expect(threadInScope(thread("data_object:book"), view("objects"))).toBe(true);
    expect(threadInScope(thread("data_object:book"), view("world"))).toBe(false);
  });

  it("a dimension belongs where its cell is drawn (the constellation-scoped one in both), a detached one in both", () => {
    expect(threadInScope(thread("dimension:size"), view("personas", null, ["dimension:size"]))).toBe(true);
    expect(threadInScope(thread("dimension:size"), view("world", null, ["dimension:size"]))).toBe(true);
    expect(threadInScope(thread("dimension:role"), view("world", null, []))).toBe(false); // a persona dimension has no cell in World
    expect(threadInScope(thread("dimension:gone", { detached: true }), view("world", null, []))).toBe(true);
  });
});
