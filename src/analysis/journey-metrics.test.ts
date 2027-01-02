import { describe, expect, it } from "vitest";
import {
  analysisSnapshot,
  analysisStep,
  readerJourney,
  type CaseSpec,
} from "../tools/test-fixtures.js";
import { analyzeSnapshot, type Snapshot } from "./index.js";

const metrics = (snapshot: Snapshot) => analyzeSnapshot(snapshot).metrics.journeys;
const action = (id: string) => analysisStep(id, { actor: "reader" });
const browse = { id: "browse", steps: [action("open"), analysisStep("load"), action("choose")] };
const borrow = { id: "borrow", steps: [action("confirm")] };

describe("journey metrics", () => {
  it.each(["omitted", "empty"])("counts the steps to first value with next %s", (kind) => {
    const extra = kind === "empty" ? { next: [] } : {};
    const snapshot = readerJourney(
      [browse, borrow],
      [
        { id: "open", stage: "catalog", start: "self", ...extra },
        { id: "read", stage: "book" },
        { id: "close", stage: "catalog", end: true },
      ],
      {
        stages: [
          { id: "catalog", use_case: "browse" },
          { id: "book", use_case: "borrow", first_value: true },
        ],
      },
    );
    expect(metrics(snapshot)).toMatchObject([{ steps_to_first_value: 3 }]);
  });

  it("uses the cheapest path in user steps for both first value and the loop, including both ends", () => {
    const cases: CaseSpec[] = [
      { id: "join", steps: [action("register")] },
      browse,
      { id: "apply", steps: [action("fill"), action("sign"), action("submit")] },
      { id: "scan", steps: [action("show"), analysisStep("read", { actor: "scanner" })] },
      { id: "verify", steps: [analysisStep("verify", { actor: "bot" })] },
      borrow,
    ];
    // The path through scan and verify has more visits but costs only one user step.
    const snapshot = readerJourney(
      cases,
      [
        { id: "start", stage: "account", start: "self" },
        {
          id: "choose",
          stage: "books",
          next: [
            { to: "manual", kind: "alternative" },
            { to: "card", kind: "alternative" },
          ],
        },
        { id: "manual", stage: "form", next: [{ to: "take", kind: "sequence" }] },
        { id: "card", stage: "identify" },
        { id: "check", stage: "inspect" },
        { id: "take", stage: "loan", end: true, next: [{ to: "choose", kind: "loop" }] },
      ],
      {
        personas: [
          { id: "reader" },
          { id: "scanner", kind: "service" },
          { id: "bot", kind: "agent" },
        ],
        stages: [
          { id: "account", use_case: "join" },
          { id: "books", use_case: "browse" },
          { id: "form", use_case: "apply" },
          { id: "identify", use_case: "scan" },
          { id: "inspect", use_case: "verify" },
          { id: "loan", use_case: "borrow", first_value: true },
        ],
      },
    );
    expect(metrics(snapshot)).toEqual([
      {
        persona: "reader",
        basis: "proxy",
        steps_to_first_value: 5,
        loops: [{ from: "take", to: "choose", user_steps: 4 }],
        stages: ["account", "books", "form", "identify", "inspect", "loan"],
      },
    ]);
  });

  it("sorts by persona and lists visited stages only, with null for no first value", () => {
    const snapshot = analysisSnapshot({
      personas: [{ id: "reader" }, { id: "clerk" }],
      useCases: [browse, borrow],
      stages: [
        { id: "catalog", use_case: "browse", first_value: true },
        { id: "counter", use_case: "borrow" },
        { id: "draft", first_value: true },
      ],
      journeys: [
        { id: "reader", visits: [{ id: "look", stage: "catalog", start: "self", end: true }] },
        { id: "clerk", visits: [{ id: "lend", stage: "counter", start: "self", end: true }] },
      ],
    });
    expect(metrics(snapshot)).toEqual([
      {
        persona: "clerk",
        steps_to_first_value: null,
        loops: [],
        stages: ["counter"],
        basis: "proxy",
      },
      {
        persona: "reader",
        steps_to_first_value: 2,
        loops: [],
        stages: ["catalog"],
        basis: "proxy",
      },
    ]);
  });

  it("counts a missing case as zero and chooses the cheapest of several starts and value stages", () => {
    const snapshot = readerJourney(
      [browse, borrow],
      [
        { id: "open", stage: "catalog", start: "self", end: true },
        { id: "link", stage: "invite", start: "self" },
        { id: "confirm", stage: "loan", end: true },
      ],
      {
        stages: [
          { id: "catalog", use_case: "browse", first_value: true },
          { id: "invite" },
          { id: "loan", use_case: "borrow", first_value: true },
        ],
      },
    );
    expect(metrics(snapshot)).toEqual([
      {
        persona: "reader",
        steps_to_first_value: 1,
        loops: [],
        stages: ["catalog", "invite", "loan"],
        basis: "proxy",
      },
    ]);
  });

  it("counts the selected variant and counts a self-loop visit once", () => {
    const variant = {
      id: "quick",
      title: "Quick",
      when: { membership: ["returning"] },
      steps: [{ op: "remove", step_id: "open" }],
    };
    const snapshot = readerJourney(
      [{ ...browse, variants: [variant] }],
      [
        {
          id: "look",
          stage: "search",
          start: "self",
          variant: "quick",
          end: true,
          next: [{ to: "look", kind: "loop" }],
        },
      ],
      { stages: [{ id: "search", use_case: "browse", first_value: true }] },
    );
    expect(metrics(snapshot)).toEqual([
      {
        persona: "reader",
        steps_to_first_value: 1,
        basis: "proxy",
        stages: ["search"],
        loops: [{ from: "look", to: "look", user_steps: 1 }],
      },
    ]);
  });

  it("distinguishes zero user steps to first value from no value stage", () => {
    const snapshot = readerJourney([{ id: "notify", steps: [analysisStep("send")] }], undefined, {
      stages: [{ id: "notify", use_case: "notify", first_value: true }],
    });
    expect(metrics(snapshot)).toMatchObject([{ steps_to_first_value: 0 }]);
  });

  it("omits a loop when its target has no path back to its source", () => {
    const snapshot = readerJourney(
      [browse, borrow],
      [
        { id: "look", stage: "browse", start: "self", end: true },
        {
          id: "take",
          stage: "borrow",
          start: "self",
          end: true,
          next: [{ to: "look", kind: "loop" }],
        },
      ],
    );
    expect(metrics(snapshot)).toMatchObject([{ loops: [] }]);
  });

  it("lists repeated stages once in order of first visit", () => {
    const snapshot = readerJourney(
      [browse, borrow],
      [
        { id: "look", stage: "browse", start: "self" },
        { id: "take", stage: "borrow" },
        { id: "again", stage: "browse", end: true },
      ],
    );
    expect(metrics(snapshot)).toMatchObject([{ stages: ["browse", "borrow"] }]);
  });

  it("counts each loop independently even when no stage is marked as first value", () => {
    const snapshot = readerJourney(
      [{ ...browse, id: "book-list" }, borrow, { id: "return", steps: [action("drop")] }],
      [
        { id: "choose", stage: "book-list", start: "self" },
        {
          id: "lend",
          stage: "borrow",
          next: [
            { to: "choose", kind: "loop" },
            { to: "shelve", kind: "sequence" },
          ],
        },
        { id: "shelve", stage: "return", end: true, next: [{ to: "lend", kind: "loop" }] },
      ],
    );
    expect(metrics(snapshot)).toEqual([
      {
        persona: "reader",
        basis: "proxy",
        steps_to_first_value: null,
        loops: [
          { from: "lend", to: "choose", user_steps: 3 },
          { from: "shelve", to: "lend", user_steps: 2 },
        ],
        stages: ["book-list", "borrow", "return"],
      },
    ]);
  });
});
