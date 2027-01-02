import { describe, expect, it } from "vitest";
import {
  journeySchema,
  stageSchema,
  type Journey,
  type Stage,
} from "../usecases/journey-schema.js";
import { journeyLayout } from "./layout.js";

type Raw = Record<string, unknown>;

const stages = (...list: (string | Raw)[]): Stage[] =>
  list.map((entry) => {
    const raw = typeof entry === "string" ? { id: entry } : entry;
    return stageSchema.parse({ title: raw["id"], ...raw });
  });
const journey = (id: string, visits: Raw[]): Journey => journeySchema.parse({ id, visits });
/** One visit per stage, named like it; the first one starts, the last one ends. */
const line = (id: string, ids: string[], start: "self" | "handoff" = "self"): Journey =>
  journey(
    id,
    ids.map((stage, i) => ({
      id: stage,
      stage,
      ...(i === 0 ? { start } : {}),
      ...(i === ids.length - 1 ? { end: true } : {}),
    })),
  );
const edge = (from: string, to: string, personas: string[], kind = "sequence", back = false) => ({
  from,
  to,
  kind,
  personas,
  return: back,
});
const ranks = (layout: ReturnType<typeof journeyLayout>, persona: string) =>
  Object.fromEntries(
    Object.entries(layout.visits)
      .filter(([ref]) => ref.startsWith(`journey:${persona}/`))
      .map(([ref, { rank }]) => [ref.split("/")[1], rank]),
  );
const columns = (layout: ReturnType<typeof journeyLayout>) =>
  Object.fromEntries(Object.entries(layout.stages).map(([id, { column }]) => [id, column]));

// --- The example of Journeys-Spec section 7 ------------------------------------

const circleStages = stages(
  "install",
  "accept-invitation",
  "register",
  "create-circle",
  "invite-co-organiser",
  "plan-sessions",
  "ask-volunteers",
  "answer-request",
  "no-time",
  "answer-late",
  "read-answer",
  "session-covered",
  "delete-account",
);
const leave = { id: "leave", stage: "delete-account", end: true };
const invited = { id: "invited", stage: "accept-invitation", start: "handoff" };
const asked = { ...invited, id: "asked" };
const register = { id: "register", stage: "register" };
const circles: Journey[] = [
  journey("organiser", [
    { id: "install", stage: "install", start: "self" },
    register,
    { id: "create", stage: "create-circle" },
    {
      id: "invite",
      stage: "invite-co-organiser",
      meets: [{ journey: "co-organiser", visit: "invited", kind: "invitation" }],
    },
    {
      id: "plan",
      stage: "plan-sessions",
      meets: [{ journey: "co-organiser", visit: "plan", kind: "joint" }],
    },
    {
      id: "ask",
      stage: "ask-volunteers",
      next: [
        { to: "answer", kind: "wait" },
        { to: "late-answer", kind: "wait" },
      ],
      meets: [
        { journey: "volunteer", visit: "asked", kind: "request" },
        { journey: "late-volunteer", visit: "asked", kind: "request" },
      ],
    },
    {
      id: "answer",
      stage: "read-answer",
      next: [
        { to: "ask", kind: "loop" },
        { to: "covered", kind: "sequence" },
      ],
    },
    { id: "late-answer", stage: "read-answer", next: [{ to: "covered", kind: "merge" }] },
    { id: "covered", stage: "session-covered" },
    leave,
  ]),
  journey("co-organiser", [
    invited,
    register,
    { id: "plan", stage: "plan-sessions" },
    { id: "covered", stage: "session-covered" },
    leave,
  ]),
  journey("volunteer", [
    asked,
    register,
    {
      id: "yes",
      stage: "answer-request",
      meets: [{ journey: "organiser", visit: "answer", kind: "answer" }],
    },
    leave,
  ]),
  journey("late-volunteer", [
    asked,
    register,
    { id: "no-time", stage: "no-time" },
    {
      id: "late-yes",
      stage: "answer-late",
      meets: [{ journey: "organiser", visit: "late-answer", kind: "answer" }],
    },
    leave,
  ]),
];

describe("journeyLayout: the reading circles example", () => {
  const layout = journeyLayout(circles, circleStages);
  const all = ["co-organiser", "late-volunteer", "organiser", "volunteer"];

  it("ranks the visits of the split view", () => {
    expect(ranks(layout, "organiser")).toEqual({
      install: 0,
      register: 1,
      create: 2,
      invite: 3,
      plan: 4,
      ask: 5,
      answer: 9,
      "late-answer": 10,
      covered: 11,
      leave: 12,
    });
    expect(ranks(layout, "co-organiser")).toEqual({
      invited: 4,
      register: 5,
      plan: 6,
      covered: 7,
      leave: 8,
    });
    expect(ranks(layout, "volunteer")).toEqual({ asked: 6, register: 7, yes: 8, leave: 9 });
    expect(ranks(layout, "late-volunteer")).toEqual({
      asked: 6,
      register: 7,
      "no-time": 8,
      "late-yes": 9,
      leave: 10,
    });
  });

  it("numbers the visits by their position in the journey", () => {
    expect(layout.visits["journey:organiser/install"]!.index).toBe(0);
    expect(layout.visits["journey:organiser/late-answer"]!.index).toBe(7);
    expect(layout.visits["journey:volunteer/leave"]!.index).toBe(3);
    expect(Object.keys(layout.visits)).toHaveLength(24);
  });

  it("puts the stages into columns and lanes", () => {
    const self = (column: number, personas: string[]) => ({ column, lane: "self", personas });
    const handoff = (column: number, personas: string[]) => ({
      column,
      lane: "handoff",
      personas,
    });
    const organisers = ["co-organiser", "organiser"];
    expect(layout.stages).toEqual({
      install: self(0, ["organiser"]),
      register: self(1, all),
      "create-circle": self(2, ["organiser"]),
      "invite-co-organiser": self(3, ["organiser"]),
      "plan-sessions": self(4, organisers),
      "ask-volunteers": self(5, ["organiser"]),
      "read-answer": self(6, ["organiser"]),
      "session-covered": self(7, organisers),
      "delete-account": self(8, all),
      "accept-invitation": handoff(0, ["co-organiser", "late-volunteer", "volunteer"]),
      "answer-request": handoff(2, ["volunteer"]),
      "no-time": handoff(2, ["late-volunteer"]),
      "answer-late": handoff(3, ["late-volunteer"]),
    });
  });

  it("merges equal transitions and marks the only return line", () => {
    const organiser = ["organiser"];
    expect(layout.merged_edges).toEqual([
      edge("accept-invitation", "register", ["co-organiser", "late-volunteer", "volunteer"]),
      edge("answer-late", "delete-account", ["late-volunteer"]),
      edge("answer-request", "delete-account", ["volunteer"]),
      edge("ask-volunteers", "read-answer", organiser, "wait"),
      edge("create-circle", "invite-co-organiser", organiser),
      edge("install", "register", organiser),
      edge("invite-co-organiser", "plan-sessions", organiser),
      edge("no-time", "answer-late", ["late-volunteer"]),
      edge("plan-sessions", "ask-volunteers", organiser),
      edge("plan-sessions", "session-covered", ["co-organiser"]),
      edge("read-answer", "ask-volunteers", organiser, "loop", true),
      edge("read-answer", "session-covered", organiser, "merge"),
      edge("read-answer", "session-covered", organiser),
      edge("register", "answer-request", ["volunteer"]),
      edge("register", "create-circle", organiser),
      edge("register", "no-time", ["late-volunteer"]),
      edge("register", "plan-sessions", ["co-organiser"]),
      edge("session-covered", "delete-account", ["co-organiser", "organiser"]),
    ]);
  });

  it("gives the same layout for journeys and stages in another order", () => {
    const again = journeyLayout([...circles].reverse(), [...circleStages].reverse());
    expect(again).toEqual(layout);
    expect(journeyLayout([...circles].reverse(), [...circleStages].reverse())).toEqual(again);
  });
});

describe("journeyLayout: rules", () => {
  it("is empty without journeys", () => {
    expect(journeyLayout([], [])).toEqual({ visits: {}, stages: {}, merged_edges: [] });
    expect(journeyLayout([], stages("unvisited"))).toEqual({
      visits: {},
      stages: {},
      merged_edges: [],
    });
  });

  it("leaves out unvisited stages", () => {
    const layout = journeyLayout([line("ana", ["one"])], stages("one", "unvisited"));
    expect(Object.keys(layout.stages)).toEqual(["one"]);
  });

  it("keeps a visit whose stage was deleted under that stage id (C22.7)", () => {
    const layout = journeyLayout([line("ana", ["one", "gone", "three"])], stages("one", "three"));
    expect(ranks(layout, "ana")).toEqual({ one: 0, gone: 1, three: 2 });
    expect(columns(layout)).toEqual({ one: 0, gone: 1, three: 2 });
    expect(layout.stages["gone"]).toEqual({ column: 1, lane: "self", personas: ["ana"] });
    expect(layout.merged_edges).toEqual([
      edge("gone", "three", ["ana"]),
      edge("one", "gone", ["ana"]),
    ]);
  });

  it("keeps two visits of one stage apart in the split view and joins them in the merged one", () => {
    const layout = journeyLayout(
      [
        journey("ana", [
          { id: "first", stage: "read", start: "self" },
          { id: "again", stage: "read" },
          { id: "done", stage: "close", end: true },
        ]),
      ],
      stages("read", "close"),
    );
    expect(ranks(layout, "ana")).toEqual({ first: 0, again: 1, done: 2 });
    expect(columns(layout)).toEqual({ read: 0, close: 1 });
    expect(layout.merged_edges).toEqual([edge("read", "close", ["ana"])]);
  });

  it.each([undefined, []])("follows the list when next is %j, and stops at an end", (next) => {
    const layout = journeyLayout(
      [
        journey("ana", [
          { id: "a", stage: "a", start: "self", ...(next ? { next } : {}) },
          { id: "b", stage: "b", end: true },
          { id: "c", stage: "c", start: "self", end: true },
        ]),
      ],
      stages("a", "b", "c"),
    );
    expect(ranks(layout, "ana")).toEqual({ a: 0, b: 1, c: 0 });
    expect(layout.merged_edges).toEqual([edge("a", "b", ["ana"])]);
  });

  it("ignores loops for ranks and columns and leaves out a loop on one stage", () => {
    const layout = journeyLayout(
      [
        journey("ana", [
          { id: "a", stage: "a", start: "self" },
          {
            id: "b",
            stage: "b",
            next: [
              { to: "b", kind: "loop" },
              { to: "a", kind: "loop" },
              { to: "c", kind: "sequence" },
            ],
          },
          { id: "c", stage: "c", end: true },
        ]),
      ],
      stages("a", "b", "c"),
    );
    expect(ranks(layout, "ana")).toEqual({ a: 0, b: 1, c: 2 });
    expect(columns(layout)).toEqual({ a: 0, b: 1, c: 2 });
    expect(layout.merged_edges).toEqual([
      edge("a", "b", ["ana"]),
      edge("b", "a", ["ana"], "loop", true),
      edge("b", "c", ["ana"]),
    ]);
  });

  it("takes the longest path where strands split and merge", () => {
    const layout = journeyLayout(
      [
        journey("ana", [
          {
            id: "a",
            stage: "a",
            start: "self",
            next: [
              { to: "long", kind: "sequence" },
              { to: "d", kind: "sequence" },
            ],
          },
          { id: "long", stage: "long" },
          { id: "longer", stage: "longer", next: [{ to: "end", kind: "merge" }] },
          { id: "d", stage: "d" },
          { id: "end", stage: "end", end: true },
        ]),
      ],
      stages("a", "long", "longer", "d", "end"),
    );
    expect(ranks(layout, "ana")).toEqual({ a: 0, long: 1, longer: 2, d: 1, end: 3 });
    expect(columns(layout)).toEqual({ a: 0, long: 1, longer: 2, d: 1, end: 3 });
  });

  it("gives two self journeys one stage graph, the first id deciding the direction", () => {
    const layout = journeyLayout(
      [line("ben", ["y", "x"]), line("ana", ["x", "y"])],
      stages("x", "y"),
    );
    expect(columns(layout)).toEqual({ x: 0, y: 1 });
    expect(layout.merged_edges).toEqual([
      edge("x", "y", ["ana"]),
      edge("y", "x", ["ben"], "sequence", true),
    ]);
  });

  it("builds the stage graph from self journeys before the others", () => {
    const layout = journeyLayout(
      [line("ana", ["y", "x"], "handoff"), line("zoe", ["x", "y"])],
      stages("x", "y"),
    );
    expect(columns(layout)).toEqual({ x: 0, y: 1 });
    expect(layout.stages["x"]!.lane).toBe("self");
    expect(layout.merged_edges).toEqual([
      edge("x", "y", ["zoe"]),
      edge("y", "x", ["ana"], "sequence", true),
    ]);
  });

  it("does not add an edge that closes a longer cycle", () => {
    const layout = journeyLayout(
      [line("ana", ["a", "b", "c"]), line("ben", ["c", "a"])],
      stages("a", "b", "c"),
    );
    expect(columns(layout)).toEqual({ a: 0, b: 1, c: 2 });
    expect(layout.merged_edges.filter((e) => e.return).map((e) => [e.from, e.to])).toEqual([
      ["c", "a"],
    ]);
  });

  describe("meetings", () => {
    const pair = (kind: string) => [
      journey("ana", [
        { id: "a", stage: "a", start: "self" },
        { id: "b", stage: "b", end: true, meets: [{ journey: "ben", visit: "c", kind }] },
      ]),
      line("ben", ["c", "d"], "handoff"),
    ];
    const list = stages("a", "b", "c", "d");

    it("moves the target of a directed meeting to the right, but not the columns", () => {
      const layout = journeyLayout(pair("invitation"), list);
      expect(ranks(layout, "ben")).toEqual({ c: 2, d: 3 });
      expect(columns(layout)).toEqual({ a: 0, b: 1, c: 0, d: 1 });
      expect(layout.merged_edges.map((e) => `${e.from}>${e.to}`)).toEqual(["a>b", "c>d"]);
    });

    it("gives a joint meeting no direction", () => {
      expect(ranks(journeyLayout(pair("joint"), list), "ben")).toEqual({ c: 0, d: 1 });
    });

    it("leaves out the later of two contradicting meetings", () => {
      const journeys = [
        journey("ana", [
          { id: "a1", stage: "a", start: "self" },
          {
            id: "a2",
            stage: "b",
            end: true,
            meets: [{ journey: "ben", visit: "b1", kind: "invitation" }],
          },
        ]),
        journey("ben", [
          { id: "b1", stage: "c", start: "handoff" },
          {
            id: "b2",
            stage: "d",
            end: true,
            meets: [{ journey: "ana", visit: "a1", kind: "request" }],
          },
        ]),
      ];
      const layout = journeyLayout([...journeys].reverse(), list);
      expect(ranks(layout, "ana")).toEqual({ a1: 0, a2: 1 });
      expect(ranks(layout, "ben")).toEqual({ b1: 2, b2: 3 });
    });

    it("ignores a meeting with a visit that does not exist", () => {
      const journeys = [
        journey("ana", [
          {
            id: "a",
            stage: "a",
            start: "self",
            end: true,
            meets: [{ journey: "nobody", visit: "x", kind: "invitation" }],
          },
        ]),
      ];
      expect(ranks(journeyLayout(journeys, list), "ana")).toEqual({ a: 0 });
    });
  });

  it("lays out 20 stages and 6 personas", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `stage-${String(i).padStart(2, "0")}`);
    // p0 starts alone and skips two stages; p1 passes all of them; p2 to p5 take every second to fifth.
    const routes = [
      ids.filter((_, i) => i !== 7 && i !== 13),
      ids,
      ...[2, 3, 4, 5].map((step) => ids.filter((_, i) => i % step === 0 || i === 19)),
    ];
    const journeys = routes.map((route, p) => line(`p${p}`, route, p === 0 ? "self" : "handoff"));
    const layout = journeyLayout(journeys, stages(...ids));

    expect(columns(layout)).toEqual(Object.fromEntries(ids.map((id, i) => [id, i])));
    expect(
      Object.entries(layout.stages)
        .filter(([, s]) => s.lane === "handoff")
        .map(([id]) => id)
        .sort(),
    ).toEqual(["stage-07", "stage-13"]);
    expect(layout.stages["stage-00"]!.personas).toEqual(["p0", "p1", "p2", "p3", "p4", "p5"]);
    expect(layout.stages["stage-07"]!.personas).toEqual(["p1"]);
    expect(Object.keys(layout.visits)).toHaveLength(routes.flat().length);
    expect(layout.merged_edges.some((e) => e.return)).toBe(false);

    const shuffled = journeyLayout(
      [...journeys.slice(3), ...journeys.slice(0, 3)].reverse(),
      stages(...ids).reverse(),
    );
    expect(shuffled).toEqual(layout);
  });
});
