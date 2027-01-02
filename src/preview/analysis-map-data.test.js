import { describe, expect, it } from "vitest";
import {
  neighbours,
  offJourneyOf,
  onlyPersona,
  showValidation,
  stageMarks,
  stageName,
  summary,
  toggleHidden,
  visitMarks,
} from "./analysis-map-data.js";
import { circles, journeysResponse, line } from "./analysis-map.test-helper.js";

const finding = (check, refs, { severity = "gap", related = [], ...rest } = {}) => ({
  id: `${check}|${refs.join("|")}`,
  check,
  severity,
  refs,
  related,
  message: `${check} on ${refs[0]}`,
  ...rest,
});

/** `findingsById`: open findings only. */
const byId = (findings) => new Map(findings.map((f) => [f.id, f]));

const counts = (inconsistency, gap, hint) => ({ inconsistency, gap, hint });

describe("stageMarks", () => {
  const noCase = finding("journey.stage_without_use_case", ["stage:answer-late"]);
  const marks = (findings, stageId, rest = {}) =>
    stageMarks(circles({ findings: listed(findings), ...rest }), byId(findings), stageId);
  /** What the server lists: every finding under the stages and visits it names. */
  function listed(findings) {
    const result = {};
    for (const { id, refs, related } of findings)
      for (const ref of [...refs, ...related])
        if (ref.startsWith("stage:") || /^journey:[^/]+\//.test(ref)) (result[ref] ??= []).push(id);
    return result;
  }

  it("shows the gap of a stage without use case", () => {
    expect(marks([noCase], "answer-late")).toMatchObject({
      findings: counts(0, 1, 0),
      noUseCase: true,
      firstValue: false,
    });
  });

  it("marks the first value and leaves validation out when there is none", () => {
    const result = marks([], "session-covered");
    expect(result).toMatchObject({ findings: counts(0, 0, 0), firstValue: true, noUseCase: false });
    expect(result.validation).toBeUndefined();
  });

  it("takes the validation entry of the stage", () => {
    const entry = { status: "partial", counts: { passed: 1, total: 3 } };
    expect(marks([], "register", { validation: { "stage:register": entry } }).validation).toEqual(
      entry,
    );
  });

  it("counts what names the use case of the stage, each finding once", () => {
    const findings = [
      finding("lifecycle.data_object.never_read", ["data_object:member"], {
        related: ["use_case:register"],
      }),
      finding("mapping.missing_screen", ["use_case:register/form", "screen:join"], {
        severity: "inconsistency",
      }),
      finding("flow.missing_edge", ["screen:a", "screen:b"], {
        severity: "hint",
        related: ["use_case:register#child/form"],
      }),
      // Listed under the stage and naming its case: still one.
      finding("journey.state_missing_on_path", ["stage:register"], {
        related: ["use_case:register"],
      }),
      finding("coverage.persona", ["use_case:register-device"]),
    ];
    expect(marks(findings, "register").findings).toEqual(counts(1, 2, 1));
  });

  it("counts a finding of a case on both stages of the case", () => {
    const findings = [
      finding("state.producer", ["state:loan.open"], { related: ["use_case:answer-request"] }),
    ];
    for (const id of ["answer-request", "no-time"])
      expect(marks(findings, id).findings).toEqual(counts(0, 1, 0));
    expect(marks(findings, "register").findings).toEqual(counts(0, 0, 0));
  });

  it("does not count a listed id that is not among the open findings", () => {
    const data = circles({ findings: { "stage:register": ["state.producer|state:member.known"] } });
    expect(stageMarks(data, byId([]), "register").findings).toEqual(counts(0, 0, 0));
  });

  it("does not take a finding that names only a visit of the stage", () => {
    const findings = [finding("journey.unreachable_visit", ["journey:organiser/answer"])];
    expect(marks(findings, "read-answer").findings).toEqual(counts(0, 0, 0));
  });

  it("says that a stage deleted with force has no use case", () => {
    const data = journeysResponse({
      stages: [{ id: "a", use_case: "borrow" }],
      journeys: [line("ana", ["a", "gone"])],
    });
    expect(stageMarks(data, byId([]), "gone")).toMatchObject({
      noUseCase: true,
      firstValue: false,
    });
    expect(stageName(data, "gone", stageMarks(data, byId([]), "gone"))).not.toContain("undefined");
  });
});

describe("visitMarks", () => {
  const ofVisit = finding("journey.unreachable_visit", ["journey:organiser/answer"]);
  const ofStage = finding("journey.state_missing_on_path", ["stage:read-answer"], {
    severity: "inconsistency",
  });
  const ofCase = finding("state.producer", ["use_case:read-answer/open"], { severity: "hint" });
  const all = [ofVisit, ofStage, ofCase];
  const data = (rest) =>
    circles({
      findings: { "journey:organiser/answer": [ofVisit.id], "stage:read-answer": [ofStage.id] },
      ...rest,
    });

  it("has what names the visit, its stage or its use case", () => {
    expect(visitMarks(data(), byId(all), "journey:organiser/answer").findings).toEqual(
      counts(1, 1, 1),
    );
  });

  it("leaves out what names another visit of the same stage", () => {
    expect(visitMarks(data(), byId(all), "journey:organiser/late-answer").findings).toEqual(
      counts(1, 0, 1),
    );
  });

  it.each([
    ["the use case", { related: ["use_case:read-answer"] }],
    ["the stage", { related: ["stage:read-answer"] }],
  ])(
    "keeps a finding that names a visit on that visit only, although it names %s",
    (_name, extra) => {
      const both = finding("journey.state_missing_on_path", ["journey:organiser/answer"], extra);
      const ids = [both.id];
      const listed = circles({
        findings: { "journey:organiser/answer": ids, "stage:read-answer": ids },
      });
      const marks = (visit) =>
        visitMarks(listed, byId([both]), `journey:organiser/${visit}`).findings;
      expect(marks("answer")).toEqual(counts(0, 1, 0));
      expect(marks("late-answer")).toEqual(counts(0, 0, 0));
    },
  );

  it("puts a finding that names two visits on both", () => {
    const pair = finding("journey.unmatched_meeting_point", [
      "journey:organiser/answer",
      "journey:volunteer/yes",
    ]);
    const listed = circles({
      findings: Object.fromEntries(pair.refs.map((ref) => [ref, [pair.id]])),
    });
    for (const ref of pair.refs)
      expect(visitMarks(listed, byId([pair]), ref).findings).toEqual(counts(0, 1, 0));
  });

  it("takes the validation of the visit, not of the stage", () => {
    const entry = { status: "fail", counts: { passed: 0, total: 2 } };
    const validation = {
      "stage:read-answer": { status: "pass", counts: { passed: 2, total: 2 } },
      "journey:organiser/answer": entry,
    };
    expect(
      visitMarks(data({ validation }), byId(all), "journey:organiser/answer").validation,
    ).toEqual(entry);
  });
});

describe("showValidation", () => {
  const entry = (status) => ({ status, counts: { passed: 0, total: 1 } });

  it("is false without validation entries", () => {
    expect(showValidation(circles())).toBe(false);
  });

  it("is false when every entry is open", () => {
    const validation = { "stage:install": entry("open"), "stage:register": entry("open") };
    expect(showValidation(circles({ validation }))).toBe(false);
  });

  it.each(["pass", "partial", "fail", "blocked", "stale"])(
    "is true with one %s entry",
    (status) => {
      const validation = { "stage:install": entry("open"), "stage:register": entry(status) };
      expect(showValidation(circles({ validation }))).toBe(true);
    },
  );
});

describe("offJourneyOf and summary", () => {
  it("sorts the open findings into use cases and the two kinds of screens", () => {
    const accepted = { acknowledged: { reason: "Later", by: "human", at: "2027-01-02T00:00:00Z" } };
    const findings = [
      finding("journey.off_journey.use_case", ["use_case:export-history"]),
      finding("journey.off_journey.screen", ["screen:help"], {
        related: ["use_case:export-history"],
      }),
      finding("screen.unused", ["screen:old"], { related: ["screen:old-empty"] }),
      finding("journey.off_journey.use_case", ["use_case:print-card"], accepted),
      finding("coverage.persona", ["persona:reader"]),
    ];
    expect(offJourneyOf(findings)).toEqual({
      useCases: ["export-history"],
      screens: ["screen:help"],
      unused: ["screen:old"],
    });
  });

  it.each([
    [[], { visibleJourneys: 4, stages: 13 }],
    [["late-volunteer"], { visibleJourneys: 3, stages: 11 }],
    [["co-organiser", "late-volunteer", "volunteer"], { visibleJourneys: 1, stages: 9 }],
  ])("counts with %j hidden: %j", (hidden, visible) => {
    const off = [
      finding("journey.off_journey.use_case", ["use_case:export-history"]),
      finding("journey.off_journey.screen", ["screen:help"]),
      finding("screen.unused", ["screen:old"]),
    ];
    const data = {
      ...circles({ cross_cutting: ["delete-history", "reset-password"] }),
      offJourney: offJourneyOf(off),
    };
    expect(summary(data, new Set(hidden))).toEqual({
      journeys: 4,
      offJourney: 3,
      crossCutting: 2,
      ...visible,
    });
  });
});

describe("neighbours", () => {
  const of = (visit) => neighbours(circles(), `journey:organiser/${visit}`);
  const to = (visit, kind, label) => ({
    visit: `journey:organiser/${visit}`,
    kind,
    ...(label ? { label } : {}),
  });

  it("follows the list when a visit has no next", () => {
    expect(of("register")).toEqual({
      previous: ["journey:organiser/install"],
      next: [to("create", "sequence")],
    });
    expect(of("install").previous).toEqual([]);
    expect(of("leave").next).toEqual([]);
  });

  it("leaves loops out of the previous visits", () => {
    expect(of("ask").previous).toEqual(["journey:organiser/plan"]);
  });

  it("lists every branch of a fork, the loop included, with its label", () => {
    expect(of("ask").next).toEqual([
      to("answer", "wait", "first answer"),
      to("late-answer", "wait", "late answer"),
    ]);
    expect(of("answer").next).toEqual([
      to("ask", "loop", "no, ask someone else"),
      to("covered", "sequence", "yes"),
    ]);
  });

  it("has every visit that leads to a merge as previous", () => {
    expect([...of("covered").previous].sort()).toEqual([
      "journey:organiser/answer",
      "journey:organiser/late-answer",
    ]);
  });
});

describe("the persona filter", () => {
  const all = ["organiser", "co-organiser", "volunteer"];
  const ids = (set) => [...set].sort();

  it("switches a persona off and on again without touching the old set", () => {
    const none = new Set();
    const off = toggleHidden(none, "volunteer", all);
    expect(off).toBeInstanceOf(Set);
    expect(ids(off)).toEqual(["volunteer"]);
    expect(ids(none)).toEqual([]);
    expect(ids(toggleHidden(off, "volunteer", all))).toEqual([]);
  });

  it("cannot hide the last visible persona", () => {
    const two = new Set(["organiser", "volunteer"]);
    expect(ids(toggleHidden(two, "co-organiser", all))).toEqual(["organiser", "volunteer"]);
    expect(ids(toggleHidden(two, "organiser", all))).toEqual(["volunteer"]);
  });

  it("shows only one persona", () => {
    expect(ids(onlyPersona("co-organiser", all))).toEqual(["organiser", "volunteer"]);
  });
});

describe("stageName", () => {
  const name = (findings, stageId) => {
    const data = circles({ findings: { [`stage:${stageId}`]: findings.map((f) => f.id) } });
    return stageName(data, stageId, stageMarks(data, byId(findings), stageId));
  };

  it("names title, personas and findings in this order", () => {
    const text = name(
      [finding("journey.stage_without_use_case", ["stage:answer-late"])],
      "answer-late",
    );
    const places = ["Say yes later after all", "The late-volunteer", "gap"].map((part) =>
      text.toLowerCase().indexOf(part.toLowerCase()),
    );
    expect(places[0]).toBe(0);
    expect(places[1]).toBeGreaterThan(places[0]);
    expect(places[2]).toBeGreaterThan(places[1]);
  });

  it("names every persona and leaves out what has no content", () => {
    const text = name([], "plan-sessions");
    expect(text.startsWith("Plan the sessions")).toBe(true);
    for (const persona of ["The organiser", "The co-organiser"]) expect(text).toContain(persona);
    expect(text).not.toMatch(/gap|hint|inconsisten|undefined|null|,\s*,|,\s*$/i);
  });
});
