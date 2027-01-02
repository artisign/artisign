import { describe, expect, it } from "vitest";
import {
  analysisCase,
  analysisSnapshot,
  analysisStep,
  circleJourney,
  sessionStage,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot, diffFindings } from "./engine.js";
import { impactOf } from "./impact.js";
import { applyChanges, applyRename } from "./snapshot.js";
import type { Snapshot } from "./types.js";

function changesBetween(before: Snapshot, after: Snapshot) {
  return diffFindings(analyzeSnapshot(before).findings, analyzeSnapshot(after).findings);
}

describe("impact of complete snapshot changes", () => {
  it("uses the cases, stages and journeys from the same proposal for the diff", () => {
    const before = analysisSnapshot({
      personas: [{ id: "reader" }],
      useCases: [{ id: "view-session", creates: ["notice"] }],
    });
    const original = structuredClone(before);
    const changes = {
      useCases: [
        analysisCase({
          id: "view-session",
          personas: ["reader"],
          steps: [analysisStep("look", { data: [{ object: "session" }] })],
        }),
      ],
      stages: [sessionStage],
      journeys: [circleJourney("reader")],
    };
    const after = applyChanges(before, changes);
    expect(changesBetween(before, after)).toEqual({
      introduced: [
        {
          id: "lifecycle.data_object.never_created|data_object:session",
          check: "lifecycle.data_object.never_created",
          severity: "hint",
          refs: ["data_object:session"],
          related: ["use_case:view-session"],
          message: 'data object "session" is read by 1 use case(s) but never created',
          on_journey: true,
        },
      ],
      resolved: [
        {
          id: "coverage.persona|persona:reader",
          check: "coverage.persona",
          severity: "gap",
          refs: ["persona:reader"],
          related: [],
          message: 'persona "reader" appears in no use case',
        },
        {
          id: "lifecycle.data_object.never_read|data_object:notice",
          check: "lifecycle.data_object.never_read",
          severity: "hint",
          refs: ["data_object:notice"],
          related: ["use_case:view-session"],
          message: 'data object "notice" is created but never read',
        },
      ],
    });
    expect(before).toEqual(original);
    expect(applyChanges(before, changes)).toEqual(after);
  });

  it("keeps a finding with the same id when a second reader changes its severity", () => {
    const look = analysisStep("look", { data: [{ object: "loan" }] });
    const before = analysisSnapshot({ useCases: [{ id: "renew", steps: [look] }] });
    const after = applyChanges(before, {
      useCases: [analysisCase({ id: "return", reads: ["loan"] })],
    });
    expect(analyzeSnapshot(before).findings[0]?.severity).toBe("hint");
    expect(analyzeSnapshot(after).findings).toEqual([
      {
        id: "lifecycle.data_object.never_created|data_object:loan",
        check: "lifecycle.data_object.never_created",
        severity: "gap",
        refs: ["data_object:loan"],
        related: ["use_case:renew", "use_case:return"],
        message: 'data object "loan" is read by 2 use case(s) but never created',
      },
    ]);
    expect(changesBetween(before, after)).toEqual({ introduced: [], resolved: [] });
  });
});

describe("impact of a rename", () => {
  it.each([
    { ref: "state:copy.is-reserved", to: "held" },
    { ref: "data_object:copy", to: "volume" },
  ])("includes the undeclared copy under its current name for $ref (C36.3)", (rename) => {
    const before = analysisSnapshot({
      entities: [{ id: "west-copy", object: "copy" }],
      useCases: [
        {
          id: "collect",
          reads: ["copy"],
          state: [{ subject: "west-copy", property: "is-reserved", value: true }],
        },
        { id: "reserve", outputs: [{ object: "copy", example: { isReserved: true } }] },
      ],
    });
    // analysisSnapshot declares every object used by a case.
    before.dataObjects = before.dataObjects.filter(({ id }) => id !== "copy");
    const after = applyRename(before, rename);
    const impact = impactOf(
      before,
      after,
      { rename },
      {
        previous: analyzeSnapshot(before).findings,
        acknowledged: new Set(),
      },
    );
    expect(impact.affected).toEqual({
      use_cases: ["collect", "reserve"],
      screens: [],
      data_objects: ["copy"],
      journeys: [],
    });
    expect(impact.findings).toEqual({ introduced: [], resolved: [], open: 0 });
  });

  it("moves entity state and both kinds of field reference with the data object", () => {
    const before = analysisSnapshot({
      dataObjects: [
        { id: "copy", name: "Library copy" },
        { id: "loan", name: "Loan", fields: [{ name: "item", type: "ref", ref: "copy" }] },
        { id: "catalog", name: "Catalog", fields: [{ name: "items", type: "list", ref: "copy" }] },
      ],
      entities: [{ id: "west-copy", object: "copy" }],
      useCases: [
        {
          id: "reserve",
          reads: ["copy"],
          state: [{ subject: "west-copy", property: "available", value: true }],
        },
      ],
    });
    const after = applyRename(before, { ref: "data_object:copy", to: "volume" });
    for (const id of ["loan", "catalog"]) {
      expect(after.dataObjects.find((o) => o.id === id)?.fields[0]?.ref).toBe("volume");
    }
    const missing = (object: string) => ({
      id: `state.producer|state:${object}.available`,
      check: "state.producer",
      severity: "hint",
      refs: [`state:${object}.available`],
      related: ["use_case:reserve"],
      message: `state "${object}.available" is required but no step or output produces it`,
    });
    expect(changesBetween(before, after)).toEqual({
      introduced: [missing("volume")],
      resolved: [missing("copy")],
    });
  });

  it("matches the whole dotted key in variant requirements, examples and branch data", () => {
    const build = (property: string) => {
      const need = (subject: string) => ({ subject, property, value: true });
      const example = { [property]: true, section: "west" };
      return analysisSnapshot({
        entities: [
          { id: "first", object: "library.copy" },
          { id: "second", object: "library.copy" },
        ],
        useCases: [
          {
            id: "reserve",
            state: [need("first"), { subject: "system", property: "hold.active", value: true }],
            variants: [
              {
                id: "junior",
                title: "Junior",
                when: { membership: ["child"] },
                trigger: { text: "Ready", state: [need("second")] },
                inputs: [{ object: "library.copy", example }],
                outputs: [{ object: "library.copy", example }],
                steps: [
                  {
                    op: "add_branch",
                    branch: {
                      id: "collect",
                      title: "Collect",
                      when: [need("first")],
                      steps: [
                        analysisStep("confirm", {
                          data: [
                            {
                              object: "library.copy",
                              before: { [property]: false },
                              after: example,
                            },
                            { object: "loan", after: { "hold.active": true } },
                          ],
                        }),
                      ],
                    },
                  },
                ],
              },
            ],
          },
        ],
      });
    };
    const before = build("hold.active");
    const after = applyRename(before, { ref: "state:library.copy.hold.active", to: "reserved" });
    expect(after.useCases).toEqual(build("reserved").useCases);
    expect(changesBetween(before, after)).toEqual({ introduced: [], resolved: [] });
    expect(before).toEqual(build("hold.active"));
  });

  it("keeps both directions of navigation and rekeys the missing transition deterministically", () => {
    const before = analysisSnapshot({
      screens: [
        { name: "catalog", flow_role: "start" },
        { name: "detail" },
        { name: "receipt", flow_role: "terminal" },
      ],
      edges: [
        { from_screen: "catalog", from_node: "open", event: "tap", to_screen: "detail" },
        { from_screen: "detail", from_node: "back", event: "tap", to_screen: "catalog" },
      ],
      personas: [{ id: "reader" }, { id: "host" }],
      useCases: ["borrow", "renew"].map((id) => ({
        id,
        steps: ["catalog", "detail", "receipt"].map((screen) =>
          analysisStep(screen, { actor: "reader", target: { screen } }),
        ),
      })),
    });
    const missing = (from: string) => ({
      id: `flow.missing_edge|screen:${from}|screen:receipt`,
      check: "flow.missing_edge",
      severity: "gap",
      refs: [`screen:${from}`, "screen:receipt"],
      related: ["use_case:borrow/receipt", "use_case:renew/receipt"],
      message: `no flow from "${from}" to "receipt", needed by 2 use case(s)`,
    });
    const run = (snapshot: Snapshot) =>
      changesBetween(snapshot, applyRename(snapshot, { ref: "screen:detail", to: "book" }));
    const shuffled = structuredClone(before);
    for (const list of [shuffled.useCases, shuffled.personas, shuffled.screens, shuffled.edges]) {
      list.reverse();
    }
    const expected = { introduced: [missing("book")], resolved: [missing("detail")] };
    expect(run(before)).toEqual(expected);
    expect(run(before)).toEqual(expected);
    expect(run(shuffled)).toEqual(expected);
  });
});
