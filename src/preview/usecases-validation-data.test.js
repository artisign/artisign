// CHR-1621. The server supplies the states. Only the counts, wording and filters belong to the preview.
import { describe, expect, it } from "vitest";
import {
  VALIDATION_LABELS, VALIDATION_ORDER, projectValidates, caseValidates, stepCounts, flowSentence,
  staleText, lastResultText, firstStepToOpen, findingsByUseCase, matchesMarks,
} from "./usecases-validation-data.js";
import { accepted, flow, mapping, note, offCase, offScreen, stage } from "./analysis.test-helper.js";

const summary = (status, passed = 0, total = 1) => ({ status, counts: { passed, total } });
const last = (result) => ({ result, by: "library-agent", at: "2026-11-18T12:00:00Z" });
const open = { status: "open" };
const pass = { status: "pass", last: last("pass") };
const fail = { status: "fail", last: last("fail") };
const blocked = { status: "blocked", last: last("blocked") };
const stale = { status: "stale", stale: ["step"], last: last("pass") };

describe("validation in the project", () => {
  it("uses the six labels and the validation filter order", () => {
    expect(VALIDATION_LABELS).toEqual({
      pass: "Passed", partial: "Partly passed", fail: "Failed",
      blocked: "Blocked", stale: "Outdated", open: "Not validated",
    });
    expect(VALIDATION_ORDER).toEqual(["fail", "blocked", "stale", "partial", "pass", "open"]);
  });

  it("has no marks without cases or when no case has a result", () => {
    expect(projectValidates({})).toBe(false);
    expect(projectValidates({ constructor: summary("open"), warnings: summary("open") })).toBe(false);
  });

  it.each([
    ["pass", 2], ["partial", 1], ["fail", 0], ["blocked", 0], ["stale", 0],
  ])("recognises %s alone and alongside an open case", (status, passed) => {
    const recorded = summary(status, passed, 2);
    expect(projectValidates({ warnings: recorded })).toBe(true);
    expect(projectValidates({ borrow: summary("open"), constructor: recorded })).toBe(true);
  });
});

describe("validation in one case", () => {
  const zero = { pass: 0, fail: 0, blocked: 0, stale: 0, open: 0 };

  it("has no result and no flow sentence without steps", () => {
    expect(caseValidates({})).toBe(false);
    expect(stepCounts({})).toEqual(zero);
    expect(flowSentence({})).toBe("");
  });

  it("counts every open step but stays silent when all are open", () => {
    const steps = { "use_case:borrow/pick": open, "use_case:borrow/confirm": open };
    expect(caseValidates(steps)).toBe(false);
    expect(stepCounts(steps)).toEqual({ ...zero, open: 2 });
    expect(flowSentence(steps)).toBe("");
  });

  it.each([
    ["1 passed", pass], ["1 failed", fail], ["1 blocked", blocked], ["1 outdated", stale],
  ])("shows %s alone and alongside an unvalidated step", (words, state) => {
    const steps = { "use_case:borrow/pick": state };
    expect(caseValidates(steps)).toBe(true);
    expect(stepCounts(steps)).toEqual({ ...zero, [state.status]: 1 });
    expect(flowSentence(steps)).toBe(`In the app: ${words}`);
    const mixed = { "use_case:borrow/search": open, ...steps };
    expect(caseValidates(mixed)).toBe(true);
    expect(flowSentence(mixed)).toBe(`In the app: ${words}, 1 not validated`);
  });

  it("leaves out zero counts in the storyboard example", () => {
    const steps = {
      "use_case:ask/plan": pass, "use_case:ask/pick": pass, "use_case:ask/invite": pass,
      "use_case:ask/send": pass, "use_case:ask/notify": fail, "use_case:ask/confirm": stale,
    };
    expect(flowSentence(steps)).toBe("In the app: 4 passed, 1 failed, 1 outdated");
  });

  it("lists all five step states in sentence order, regardless of plan order", () => {
    const steps = {
      "use_case:join#guest/find": open, "use_case:join#guest/pick": stale,
      "use_case:join#guest/apply": blocked, "use_case:join#guest/accept": fail,
      "use_case:join#guest/notify": pass, "use_case:join#guest/confirm": open,
    };
    expect(stepCounts(steps)).toEqual({ pass: 1, fail: 1, blocked: 1, stale: 1, open: 2 });
    expect(flowSentence(steps)).toBe("In the app: 1 passed, 1 failed, 1 blocked, 1 outdated, 2 not validated");
  });
});

describe.each([
  ["pass", "It had passed."], ["fail", "It had failed."], ["blocked", "It was blocked."],
])("outdated after a %s result", (result, previous) => {
  it.each([
    [["step"], "The step was changed after this check."],
    [["screen"], "The screen ask-volunteers was changed after this check."],
    [["step", "screen"], "The step and the screen ask-volunteers were changed after this check."],
  ])("explains %j and keeps the previous result out of the counts", (parts, explanation) => {
    const step = { status: "stale", stale: parts, last: last(result) };
    expect(staleText(step.stale, "ask-volunteers")).toBe(explanation);
    expect(lastResultText(step.last.result)).toBe(previous);
    expect(flowSentence({ "use_case:ask/invite": step })).toBe("In the app: 1 outdated");
  });
});

// R3: a step that lost its target has no screen to name.
it.each([[["step", "screen"]], [["screen"]]])("explains %j without a screen", (parts) => {
  expect(staleText(parts, undefined)).toBe("The step was changed after this check.");
});

describe("firstStepToOpen from Analysis", () => {
  const search = "use_case:borrow/search";
  const pick = "use_case:borrow/pick";
  const reserve = "use_case:borrow/reserve";
  const scan = "use_case:borrow/scan";
  const confirm = "use_case:borrow/confirm";

  it.each([
    ["failed", { [search]: pass, [pick]: stale, [reserve]: blocked, [scan]: fail, [confirm]: fail }, scan],
    ["blocked", { [search]: pass, [pick]: stale, [reserve]: blocked, [confirm]: blocked }, reserve],
    ["outdated", { [search]: pass, [pick]: stale, [confirm]: stale }, pick],
  ])("opens the first %s step in plan order ahead of the named step", (_priority, steps, expected) => {
    expect(firstStepToOpen(steps, search)).toBe(expected);
  });

  it.each([pass, open])("opens a named $status step when no higher priority applies", (state) => {
    expect(firstStepToOpen({ [search]: open, [pick]: state }, pick)).toBe(pick);
  });

  it("opens nothing without a name or when the named step is gone", () => {
    const steps = { [search]: pass, [pick]: open };
    expect(firstStepToOpen(steps)).toBeNull();
    expect(firstStepToOpen(steps, confirm)).toBeNull();
  });

  it("still opens a failure when the named step is gone", () => {
    expect(firstStepToOpen({ [search]: open, [pick]: fail }, confirm)).toBe(pick);
  });
});

describe("findingsByUseCase", () => {
  const gap = { inconsistency: 0, gap: 1, hint: 0 };
  const deadEnd = {
    check: "flow.dead_end", id: "flow.dead_end|screen:receipt", severity: "gap",
    refs: ["screen:receipt"], related: ["use_case:borrow/confirm"],
    message: '"receipt" has no way out and is not marked terminal',
  };

  it("counts one finding once for a case named in both refs and related", () => {
    const repeated = { ...mapping, related: ["use_case:borrow", "use_case:borrow#guest/pick"] };
    expect(findingsByUseCase([repeated])).toEqual(new Map([["borrow", { inconsistency: 1, gap: 0, hint: 0 }]]));
  });

  it("counts the missing flow for both arriving steps' owners (C12)", () => {
    expect(findingsByUseCase([flow])).toEqual(new Map([["join", gap], ["reserve", gap]]));
  });

  it("takes the case owner of a variant or branch ref (C11)", () => {
    const related = ["use_case:borrow#guest/branch:late", "use_case:join#visitor"];
    expect(findingsByUseCase([{ ...note, related }])).toEqual(new Map([["borrow", gap], ["join", gap]]));
  });

  it("counts a dead end once per case even through several steps and variants (C26)", () => {
    const related = ["use_case:constructor#guest/send", "use_case:constructor/check", "use_case:warnings/send"];
    expect(findingsByUseCase([{ ...deadEnd, related }])).toEqual(new Map([["constructor", gap], ["warnings", gap]]));
  });

  it("accumulates open counts separately for each severity and case", () => {
    const hint = {
      check: "cost.unknown_frequency", id: "cost.unknown_frequency|use_case:borrow", severity: "hint",
      refs: ["use_case:borrow"], related: [], message: '"borrow" has no frequency',
    };
    const counts = findingsByUseCase([mapping, deadEnd, note, offCase, hint, offScreen]);
    expect(counts).toEqual(new Map([
      ["borrow", { inconsistency: 1, gap: 2, hint: 1 }],
      ["archive", { inconsistency: 0, gap: 1, hint: 1 }],
    ]));
  });

  it("never attributes a stage alone to a case", () => {
    expect(findingsByUseCase([{ ...stage, related: [] }])).toEqual(new Map());
  });

  it("leaves out acknowledged findings for every owner", () => {
    expect(findingsByUseCase([{ ...flow, acknowledged: accepted.acknowledged }])).toEqual(new Map());
    expect(findingsByUseCase([{ ...mapping, acknowledged: accepted.acknowledged }, note])).toEqual(new Map([["borrow", gap]]));
  });
});

describe("matchesMarks", () => {
  const validation = {
    borrow: summary("fail"), reserve: summary("open"), join: summary("partial", 1, 2),
    archive: summary("pass", 1), constructor: summary("blocked"), warnings: summary("stale"),
  };
  const findings = new Map([
    ["borrow", { inconsistency: 1, gap: 0, hint: 0 }],
    ["reserve", { inconsistency: 0, gap: 1, hint: 0 }],
    ["archive", { inconsistency: 0, gap: 0, hint: 1 }],
  ]);

  it.each([
    [[], false, ["borrow", "reserve", "join", "archive", "constructor", "warnings"]],
    [["fail"], false, ["borrow"]],
    [["blocked", "stale"], false, ["constructor", "warnings"]],
    [["open", "partial", "pass"], false, ["reserve", "join", "archive"]],
    [[], true, ["borrow", "reserve", "archive"]],
    [["fail", "partial", "open"], true, ["borrow", "reserve"]],
    [["blocked", "stale"], true, []],
  ])("combines states %j with hasFindings=%s", (states, hasFindings, expected) => {
    const matches = Object.keys(validation).filter((id) => matchesMarks({ states, hasFindings }, id, { validation, findings }));
    expect(matches).toEqual(expected);
  });
});
