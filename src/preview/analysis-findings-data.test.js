import { describe, expect, it } from "vitest";
import {
  EMPTY_FILTERS, checkLabel, sectionLabel, checkEntries, filterFindings,
  sections, summary, placesOf, placeTarget,
} from "./analysis-findings-data.js";
import {
  accepted, destinations, empty, findingsData, flow, mapping, membership, needed,
  nodeMapping, note, offCase, offScreen, open, personaGap, readers, stage, stale, unused,
} from "./analysis.test-helper.js";

describe("check names", () => {
  it.each([
    ["mapping.missing_screen", "Step without its screen"],
    ["flow.missing_edge", "Missing flow"],
    ["flow.dead_end", "Dead end"],
    ["flow.unreachable", "Screen nobody reaches"],
    ["screen.unused", "Unused screen"],
    ["state.producer", "State nobody sets"],
    ["coverage.dimension", "Value not covered"],
    ["coverage.persona", "Persona without use case"],
    ["lifecycle.data_object.never_read", "Data nobody reads"],
    ["lifecycle.data_object.never_created", "Data nobody creates"],
    ["lifecycle.data_object.never_deleted", "Data nobody deletes"],
    ["vocabulary.near_duplicate", "Similar names"],
    ["cost.frequent_long_path", "Frequent long path"],
    ["cost.unknown_frequency", "Frequency unknown"],
    ["journey.off_journey.screen", "On no journey", "Screens on no journey"],
    ["journey.off_journey.use_case", "On no journey", "Use cases on no journey"],
    ["journey.stage_without_use_case", "Stage without use case"],
    ["journey.state_missing_on_path", "Missing on the way"],
    ["journey.unmatched_meeting_point", "Meeting without counterpart"],
    ["journey.no_path_to_end", "No way to the end"],
    ["journey.unreachable_visit", "Visit nobody reaches"],
    ["journey.transition_without_flow", "Journey step without flow"],
    ["new.check", "new.check"],
  ])("%s in the filter and in a section", (id, label, heading = label) => {
    expect(checkLabel(id)).toBe(label);
    expect(sectionLabel(id)).toBe(heading);
  });
});

const filters = (changes) => ({ ...EMPTY_FILTERS, ...changes });
const hint = open.at(-1);
const visitor = personaGap("visitor");
const visit = {
  id: "journey.no_path_to_end|journey:reader/search",
  check: "journey.no_path_to_end", severity: "gap", on_journey: true,
  refs: ["journey:reader/search"], related: [], message: 'no way from "search" to an end',
};

describe("filterFindings", () => {
  const data = {
    ...findingsData([...open, accepted], { stale_acknowledgements: [stale] }),
    actors: { borrow: ["member"], join: ["organiser", "guest"] },
  };

  it("starts unfiltered and returns the server's open rows in order", () => {
    expect(EMPTY_FILTERS).toEqual(empty);
    expect(filterFindings(data, EMPTY_FILTERS)).toEqual(open);
    expect(filterFindings(data, filters({ acknowledged: true }))).toEqual(open);
  });

  it.each([
    [{ q: "NeVeR ReAd" }, [note]],
    [{ q: "EDGE|SCREEN:CAT" }, [flow]],
    [{ q: "SAY YES" }, [stage]],
    [{ q: "OlIvE" }, [stage]],
    [{ q: "next season" }, []],
    [{ q: "missing volume" }, []],
    [{ severity: ["hint", "inconsistency"] }, [mapping, hint]],
    [{ check: [note.check, flow.check] }, [flow, note]],
    [{ group: "Lending" }, [mapping, flow, note]],
    [{ group: "Circles" }, [flow]],
    [{ group: "Lend" }, []],
    [{ persona: "member" }, [mapping, note]],
    [{ persona: "guest" }, [flow]],
    [{ persona: "volunteer" }, [stage]],
    [{ onJourney: true }, [flow, stage]],
    [{ onJourney: true, severity: ["hint"] }, []],
    [{ q: "BOOK", group: "Circles", persona: "guest", severity: ["gap"], check: [flow.check, stage.check], onJourney: true }, [flow]],
    [{ q: "BOOK", group: "Circles", persona: "member", severity: ["gap"], check: [flow.check], onJourney: true }, []],
  ])("combines %j", (changes, matches) => {
    expect(filterFindings(data, filters(changes))).toEqual(matches);
  });

  it.each([
    ["use case", "ReSeRvE", flow],
    ["variant", "GuEsT", flow],
    ["step", "ChOoSe", flow],
    ["visit", "LaTe-YeS", stage],
    ["persona", "VoLuNtEeR", stage],
  ])("finds a raw %s name in related even when the title differs", (_, q, finding) => {
    const data = findingsData([flow, stage]);
    expect(filterFindings(data, filters({ q }))).toEqual([finding]);
  });

  it.each([
    ["persona of a visit", "olive", "journey:volunteer/late-yes"],
    ["whole label of a visit", "Olive, late-yes", "journey:volunteer/late-yes"],
    ["whole label of a variant's step", "Enter a reading circle (guest), select", "use_case:join#guest/select"],
    ["whole label of a dimension value", "membership, child", "dimension:membership/child"],
  ])("finds the %s as the chip shows it", (_, q, ref) => {
    const shown = { ...note, refs: [ref], related: [], message: "see the place" };
    const other = { ...note, id: "other", refs: ["data_object:loan"], related: [], message: "see the place" };
    expect(filterFindings(findingsData([other, shown]), filters({ q }))).toEqual([shown]);
  });

  it("finds screen names in both refs and related, leaving an unrelated search empty", () => {
    const catalog = { ...unused("catalog"), related: ["screen:catalog", "screen:catalog-empty"] };
    const shelf = unused("shelf-empty");
    const data = findingsData([catalog, shelf, unused("index")]);
    expect(filterFindings(data, filters({ q: "desk-empty" }))).toEqual([]);
    expect(filterFindings(data, filters({ q: "EMPTY" }))).toEqual([catalog, shelf]);
  });

  it("matches exact persona and visit owners without an actor index", () => {
    const data = findingsData([flow, visit, stage, visitor]);
    expect(filterFindings(data, filters({ persona: "reader" }))).toEqual([visit]);
    expect(filterFindings(data, filters({ persona: "visitor" }))).toEqual([visitor]);
    expect(filterFindings(data, filters({ persona: "volunteer" }))).toEqual([stage]);
    expect(filterFindings(data, filters({ persona: "read" }))).toEqual([]);
  });

  it("matches a journey visit in related even without a separate persona ref", () => {
    const related = {
      ...stage, related: ["journey:volunteer/late-yes"],
      message: 'stage "answer-late" names branch "later" of "join", which does not exist in variant "guest"',
    };
    expect(filterFindings(findingsData([related]), filters({ persona: "volunteer" }))).toEqual([related]);
  });

  it("finds a dead end through a variant step in related (C26)", () => {
    const deadEnd = {
      check: "flow.dead_end", id: "flow.dead_end|screen:catalog", severity: "gap",
      refs: ["screen:catalog"], related: ["use_case:join#guest/select"],
      message: '"catalog" has no way out and is not marked terminal',
    };
    const data = { ...findingsData([deadEnd]), actors: { join: ["guest"] } };
    expect(filterFindings(data, filters({ group: "Circles", persona: "guest" }))).toEqual([deadEnd]);
    expect(filterFindings(data, filters({ group: "Lending" }))).toEqual([]);
  });
});

describe("checkEntries", () => {
  it("combines shared labels across severities, then orders ties by label", () => {
    const data = findingsData([flow, offCase, note, offScreen, accepted]);
    const entries = checkEntries(data, EMPTY_FILTERS);
    expect(entries).toEqual([
      { label: "On no journey", ids: expect.arrayContaining([offCase.check, offScreen.check]), count: 2 },
      { label: "Data nobody reads", ids: [note.check], count: 1 },
      { label: "Missing flow", ids: [flow.check], count: 1 },
    ]);
    expect(entries[0].ids).toHaveLength(2);
  });

  it("ignores just the check selection and drops checks with no remaining findings", () => {
    const data = {
      ...findingsData([mapping, flow, stage, ...readers(3), note, hint, accepted]),
      actors: { join: ["reader"], borrow: ["reader"] },
    };
    expect(checkEntries(data, filters({
      group: "Lending", persona: "reader", severity: ["gap"], check: [stage.check],
    }))).toEqual([
      { label: "Data nobody reads", ids: [note.check], count: 1 },
      { label: "Missing flow", ids: [flow.check], count: 1 },
    ]);
    expect(checkEntries(data, filters({ q: "late", onJourney: true }))).toEqual([
      { label: "Stage without use case", ids: [stage.check], count: 1 },
    ]);
    expect(checkEntries(data, filters({ onJourney: true, severity: ["hint"] }))).toEqual([]);
  });
});

describe("sections", () => {
  it("leaves out empty severities", () => {
    expect(sections([])).toEqual([]);
    expect(sections([hint, mapping])).toEqual([
      { key: "inconsistency", label: "Inconsistencies", findings: [mapping] },
      { key: "hint", label: "Hints", findings: [hint] },
    ]);
  });

  it("still groups 50 by severity, preserving order inside each", () => {
    const gaps = [stage, flow, ...readers(46)];
    expect(sections([mapping, ...gaps, hint])).toEqual([
      { key: "inconsistency", label: "Inconsistencies", findings: [mapping] },
      { key: "gap", label: "Gaps", findings: gaps },
      { key: "hint", label: "Hints", findings: [hint] },
    ]);
  });

  it("groups 51 by check, worst first, then most first, then check id even for shared labels", () => {
    const gaps = readers(43).reverse();
    const hints = [unused("atlas"), hint];
    const otherFlow = { ...flow, id: "flow.missing_edge|screen:desk|screen:loans",
      refs: ["screen:desk", "screen:loans"], related: ["use_case:borrow/view"],
      message: 'no flow from "desk" to "loans", needed by 1 use case(s)' };
    delete otherFlow.on_journey;
    const rows = [offScreen, offCase, mapping, otherFlow, stage, ...gaps, flow, ...hints];
    expect(rows).toHaveLength(51);
    expect(sections(rows)).toEqual([
      { key: mapping.check, label: "Step without its screen", severity: "inconsistency", findings: [mapping], onJourney: 0 },
      { key: visitor.check, label: "Persona without use case", severity: "gap", findings: gaps, onJourney: 0 },
      { key: flow.check, label: "Missing flow", severity: "gap", findings: [otherFlow, flow], onJourney: 1 },
      { key: offCase.check, label: "Use cases on no journey", severity: "gap", findings: [offCase], onJourney: 0 },
      { key: stage.check, label: "Stage without use case", severity: "gap", findings: [stage], onJourney: 1 },
      { key: hint.check, label: "Unused screen", severity: "hint", findings: hints, onJourney: 0 },
      { key: offScreen.check, label: "Screens on no journey", severity: "hint", findings: [offScreen], onJourney: 0 },
    ]);
  });

  const generated = { ...personaGap("guest"), severity: "hint" };
  it.each([
    [generated, visitor],
    [visitor, generated],
  ])("uses the worst severity for a mixed check starting with $severity", (first, second) => {
    const findings = [first, second];
    expect(sections(findings, { openLimit: 1 })).toEqual([
      { key: "coverage.persona", label: "Persona without use case", severity: "gap", findings, onJourney: 0 },
    ]);
  });

  it("uses a supplied limit inclusively", () => {
    expect(sections([flow, note], { openLimit: 2 }).map((s) => s.key)).toEqual(["gap"]);
    expect(sections([note, flow], { openLimit: 1 }).map((s) => s.key)).toEqual([flow.check, note.check]);
  });
});

describe("summary", () => {
  it("counts open and shown separately, and counts unchecked places before grouping", () => {
    const data = findingsData([...open, accepted], {
      stale_acknowledgements: [stale],
      not_checkable: [
        ...needed,
        { check: "state.producer", ref: "state:system.busy", data_needed: 'an entity with "object" for "system"' },
      ],
    });
    expect(summary(data, filters({ onJourney: true }))).toEqual({
      open: 5, shown: 2, acknowledged: 1, stale: 1, notCheckable: 3,
    });
  });

  it("reports all zeroes on an empty plan", () => {
    expect(summary(findingsData([]), EMPTY_FILTERS)).toEqual({
      open: 0, shown: 0, acknowledged: 0, stale: 0, notCheckable: 0,
    });
  });
});

describe("places", () => {
  it("deduplicates before taking four, refs before related, counting only unique overflow", () => {
    // screen.unused includes the root in both refs and the sorted family members (C18).
    const row = {
      ...unused("index"),
      related: ["screen:all", "screen:index", "screen:letters", "screen:loans", "screen:recent", "screen:saved"],
    };
    const { places, more } = placesOf(row);
    expect(places).toEqual(["screen:index", "screen:all", "screen:letters", "screen:loans"]
      .map((ref) => ({ ref, kind: "screen", missing: false })));
    expect(more).toBe(2);
    expect(placesOf(row, 1)).toEqual({ places: [places[0]], more: 5 });
    expect(placesOf(row, 0)).toEqual({ places: [], more: 6 });
    expect(placesOf(hint).more).toBe(0);
    expect(placesOf(hint).places).toHaveLength(1);
  });

  it.each([
    ["screen", mapping],
    ["node", nodeMapping],
  ])("marks only the second mapping ref as a missing %s", (kind, finding) => {
    expect(placesOf(finding)).toEqual({
      places: [
        { ref: "use_case:borrow/pick", kind: "use_case", missing: false },
        { ref: finding.refs[1], kind, missing: true },
      ],
      more: 0,
    });
  });

  it.each([
    [flow, ["screen", "screen", "use_case", "use_case"]],
    [stage, ["stage", "journey", "persona"]],
    [note, ["data_object", "use_case"]],
    [membership, ["dimension"]],
    [{
      id: "state.producer|state:copy.reserved", check: "state.producer", severity: "hint",
      refs: ["state:copy.reserved"], related: ["use_case:reserve"],
      message: 'state "copy.reserved" is required but no step or output produces it',
    }, ["state", "use_case"]],
  ])("uses ref kinds for $check and leaves all its places present", (finding, kinds) => {
    expect(placesOf(finding).places).toEqual([...finding.refs, ...finding.related]
      .map((ref, i) => ({ ref, kind: kinds[i], missing: false })));
  });

  it.each([
    ...destinations,
    // No check links a standalone variant or a present node in a finding.
    ["use_case:join#guest", { view: "usecases", useCase: "join", variant: "guest" }],
    ["catalog.cover--title", { view: "screens", screen: "catalog", node: "cover--title" }],
  ])("targets %s", (ref, target) => {
    expect(placeTarget(ref)).toStrictEqual(target);
  });

  it("has no target for an unknown kind", () => {
    expect(placeTarget("unknown:library")).toBeNull();
  });
});

describe("filterFindings by use case and by finding", () => {
  const decided = { ...note, id: `${note.id}|decided`, acknowledged: accepted.acknowledged };
  const data = findingsData([...open, decided]);

  it.each([
    ["borrow", [mapping, note]], // a step in refs; the case itself in related
    ["join", [flow]], // a variant's step
    ["reserve", [flow]],
    ["bor", []],
    ["withdrawn", []],
  ])("keeps the open findings that count for %s, as many as its chip says", (useCase, matches) => {
    expect(filterFindings(data, filters({ useCase }))).toEqual(matches);
    expect(matches.length).toBe(data.open_by_use_case[useCase] ?? 0);
  });

  it("combines a use case with the other filters", () => {
    expect(filterFindings(data, filters({ useCase: "borrow", severity: ["gap"] }))).toEqual([note]);
    expect(filterFindings(data, filters({ useCase: "join", check: [note.check] }))).toEqual([]);
  });

  it.each(open.map((finding) => [finding.id, finding]))("keeps exactly %s", (finding, match) => {
    expect(filterFindings(data, filters({ finding }))).toEqual([match]);
  });

  it.each(["flow.missing_edge|screen:catalog", "screen.unused|screen:withdrawn"])("keeps nothing for %s", (finding) => {
    expect(filterFindings(data, filters({ finding }))).toEqual([]);
  });
});
