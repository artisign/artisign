import { describe, expect, it } from "vitest";
import { compareFindings, findingId, ownerOf } from "./refs.js";
import type { Finding, Severity } from "./types.js";

function finding(id: string, check: string, severity: Severity, onJourney = false): Finding {
  return {
    id,
    check,
    severity,
    refs: [],
    related: [],
    message: id,
    ...(onJourney ? { on_journey: true as const } : {}),
  };
}

describe("findingId", () => {
  it("joins the check and the refs in the given order", () => {
    expect(findingId("flow.missing_edge", ["screen:catalog", "screen:book-detail"])).toBe(
      "flow.missing_edge|screen:catalog|screen:book-detail",
    );
    expect(findingId("flow.missing_edge", ["screen:book-detail", "screen:catalog"])).toBe(
      "flow.missing_edge|screen:book-detail|screen:catalog",
    );
  });

  it.each([
    ["a|b", "x|a%7Cb"],
    ["100%", "x|100%25"],
    ["a|b%c|d", "x|a%7Cb%25c%7Cd"],
    ["%7C", "x|%257C"],
  ])("escapes %s", (ref, id) => {
    expect(findingId("x", [ref])).toBe(id);
  });
});

describe("compareFindings", () => {
  const sorted = (findings: Finding[]): string[] =>
    [...findings].sort(compareFindings).map((f) => f.id);

  it("sorts by severity: inconsistency, gap, hint, before every other key", () => {
    const findings = [
      finding("a", "a", "hint", true),
      finding("b", "b", "gap"),
      finding("c", "c", "inconsistency"),
    ];
    expect(sorted(findings)).toEqual(["c", "b", "a"]);
  });

  it("sorts findings on a journey first within a severity, before check and id", () => {
    expect(sorted([finding("a", "a", "gap"), finding("z", "z", "gap", true)])).toEqual(["z", "a"]);
  });

  it("sorts by check before id", () => {
    expect(sorted([finding("a", "b-check", "gap"), finding("z", "a-check", "gap")])).toEqual([
      "z",
      "a",
    ]);
  });

  it("sorts by id last, comparing code units rather than by locale", () => {
    expect(
      sorted([finding("a", "c", "gap"), finding("b", "c", "gap"), finding("Z", "c", "gap")]),
    ).toEqual(["Z", "a", "b"]);
  });
});

describe("ownerOf", () => {
  it.each([
    ["use_case:borrow", "use_case:borrow"],
    ["use_case:borrow#child", "use_case:borrow"],
    ["use_case:borrow/confirm", "use_case:borrow"],
    ["use_case:borrow#child/branch:late", "use_case:borrow"],
    ["dimension:age/child", "dimension:age"],
    ["journey:reader/visit-one", "journey:reader"],
    ["screen:catalog", "screen:catalog"],
    ["persona:reader", "persona:reader"],
    ["catalog.search-button", "screen:catalog"],
    ["catalog.card--title.label", "screen:catalog"],
  ])("%s belongs to %s", (ref, owner) => {
    expect(ownerOf(ref)).toBe(owner);
  });
});
