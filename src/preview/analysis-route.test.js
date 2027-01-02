import { describe, expect, it } from "vitest";
import { ANALYSIS_VIEWS, analysisFromRoute, analysisRouteFor } from "./analysis-route.js";
import { empty } from "./analysis.test-helper.js";

const findings = "#/analysis/findings";

describe("Analysis routes", () => {
  it("lists Findings and keeps the contract order and spelling for the views that have shipped", () => {
    const views = [
      { id: "journey", label: "Journey map", route: "" },
      { id: "findings", label: "Findings", route: "findings" },
      { id: "coverage", label: "Coverage", route: "coverage" },
      { id: "objects", label: "Data objects", route: "data-objects" },
      { id: "cost", label: "Cost", route: "cost" },
      { id: "graph", label: "Graph", route: "graph" },
    ];
    expect(ANALYSIS_VIEWS).toContainEqual(views[1]);
    expect(ANALYSIS_VIEWS).toEqual(views.filter(({ id }) => ANALYSIS_VIEWS.some((v) => v.id === id)));
  });

  it("round-trips every available view without an empty query", () => {
    for (const { id, route } of ANALYSIS_VIEWS) {
      const hash = route ? `#/analysis/${route}` : "#/analysis";
      expect(analysisRouteFor(id)).toBe(hash);
      expect(analysisFromRoute(hash)?.view).toBe(id);
    }
    expect(analysisRouteFor("findings", empty)).toBe(findings);
    expect(analysisFromRoute(findings)).toEqual({ view: "findings", filters: empty });
  });

  it.each(["", "#/usecases", "#/analysis-other", "#/analysis/unknown", "#/analysis/findings-extra?q=x"])(
    "does not claim %j", (hash) => expect(analysisFromRoute(hash)).toBeNull(),
  );

  it("reads a shared URL with comma lists and defaults the omitted filters", () => {
    expect(analysisFromRoute(findings + "?check=flow.dead_end%2Cflow.missing_edge&severity=gap,hint&on_journey=1")).toEqual({
      view: "findings",
      filters: { ...empty, check: ["flow.dead_end", "flow.missing_edge"], severity: ["gap", "hint"], onJourney: true },
    });
  });

  it("writes only the active filter", () => {
    expect(analysisRouteFor("findings", { ...empty, acknowledged: true })).toBe(findings + "?acknowledged=1");
  });

  it("round-trips spaces, Unicode, literal percent escapes and query and hash delimiters", () => {
    const filters = {
      q: "Bücher + 50% | %7C ?a=b&c=#1 📚", group: "Circles / A+B, C & D", persona: "night-reader",
      check: ["journey.off_journey.screen", "journey.off_journey.use_case"],
      severity: ["inconsistency", "gap"], onJourney: true, acknowledged: true,
    };
    const hash = analysisRouteFor("findings", filters);
    const url = new URL(hash.slice(1), "https://preview.test");
    expect(hash.startsWith(findings + "?")).toBe(true);
    expect(hash).not.toMatch(/[ 📚ü]/u);
    expect(url.hash).toBe("");
    expect([...url.searchParams].sort()).toEqual(Object.entries({
      q: filters.q, group: filters.group, persona: filters.persona,
      check: filters.check.join(","), severity: "inconsistency,gap", on_journey: "1", acknowledged: "1",
    }).sort());
    expect(analysisFromRoute(hash)).toEqual({ view: "findings", filters });
  });
});
