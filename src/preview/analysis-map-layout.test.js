import { describe, expect, it } from "vitest";
import {
  FADE_MS,
  MERGED,
  SPLIT,
  TRANSITION_MS,
  fadeAt,
  interpolate,
  mergedMeetings,
  mergedPositions,
  personaOrder,
  splitMeetings,
  splitPositions,
  visibleData,
} from "./analysis-map-layout.js";
import { circles, journeysResponse, large, line } from "./analysis-map.test-helper.js";

const sorted = (values) => [...values].sort();
const cell = ({ lane, row, column }) => `${lane} ${row} ${column}`;
const rowsOf = (stations, ids) => ids.map((id) => stations[id].row);

it("has the constants of the contract", () => {
  expect(MERGED).toEqual({ firstX: 150, stepX: 118, minStepX: 92, track: 22 });
  expect(SPLIT).toEqual({ firstX: 250, stepX: 92, strand: 100 });
  expect([TRANSITION_MS, FADE_MS]).toEqual([400, 120]);
});

it("orders self starts first, then the others, each by id", () => {
  expect(personaOrder(circles())).toEqual([
    "organiser",
    "co-organiser",
    "late-volunteer",
    "volunteer",
  ]);
  const data = journeysResponse({
    stages: ["a", "b", "c", "d"].map((id) => ({ id })),
    journeys: [
      line("ana", ["a"], "handoff"),
      line("zoe", ["b"]),
      line("mia", ["c"]),
      line("bo", ["d"], "handoff"),
    ],
  });
  expect(personaOrder(data)).toEqual(["mia", "zoe", "ana", "bo"]);
});

describe("mergedPositions", () => {
  it("puts every stage at its column and lane, with the taken cell pushed to the next row", () => {
    const { stations, rows } = mergedPositions(circles());
    expect(Object.keys(stations)).toHaveLength(13);
    const at = (id) => [stations[id].column, stations[id].lane, stations[id].row];
    expect(at("install")).toEqual([0, "self", 0]);
    expect(at("delete-account")).toEqual([8, "self", 0]);
    expect(at("accept-invitation")).toEqual([0, "handoff", 0]);
    // late-volunteer comes before volunteer, so its stage takes the cell first.
    expect(at("no-time")).toEqual([2, "handoff", 0]);
    expect(at("answer-request")).toEqual([2, "handoff", 1]);
    expect(at("answer-late")).toEqual([3, "handoff", 0]);
    expect(rows).toEqual({ self: 1, handoff: 2 });
    for (const { x, column } of Object.values(stations)) expect(x).toBe(150 + column * 118);
  });

  it("keeps the row of the persona's previous stage although a lower one is free", () => {
    const data = journeysResponse({
      stages: ["h1", "h2", "h3", "h4", "h5"].map((id) => ({ id })),
      journeys: [line("bo", ["h1", "h2"], "handoff"), line("cem", ["h3", "h4", "h5"], "handoff")],
    });
    expect(rowsOf(mergedPositions(data).stations, ["h1", "h2", "h3", "h4", "h5"])).toEqual([
      0, 0, 1, 1, 1,
    ]);
  });

  it("lists the personas of a shared station in persona order", () => {
    const { stations } = mergedPositions(circles());
    expect(stations["register"].personas).toEqual([
      "organiser",
      "co-organiser",
      "late-volunteer",
      "volunteer",
    ]);
    expect(stations["plan-sessions"].personas).toEqual(["organiser", "co-organiser"]);
  });

  it.each([
    [3000, 337.5],
    [1200, 112.5],
    [1036, 92],
    [300, 92],
  ])(
    "keeps the last station firstX from the right edge: width %i gives the step %f",
    (width, step) => {
      const { stations } = mergedPositions(circles(), { width });
      for (const { x, column } of Object.values(stations))
        expect(x).toBeCloseTo(150 + column * step);
    },
  );

  it("places a map of one column at firstX, whatever the width", () => {
    const data = journeysResponse({ stages: [{ id: "a" }], journeys: [line("ana", ["a"])] });
    for (const options of [undefined, { width: 100 }, { width: 3000 }])
      expect(mergedPositions(data, options).stations["a"].x).toBe(150);
  });

  it("puts 20 stages and 6 personas on cells of their own", () => {
    const { stations, rows } = mergedPositions(large());
    const cells = Object.values(stations).map(cell);
    expect(cells).toHaveLength(20);
    expect(new Set(cells).size).toBe(20);
    expect(rows).toEqual({ self: 1, handoff: 5 });
    expect(rowsOf(stations, ["h1", "h3", "h4", "h6", "h11"])).toEqual([0, 0, 1, 1, 4]);
  });

  it("keeps a station for a stage that was deleted with force", () => {
    const data = journeysResponse({
      stages: [{ id: "a" }],
      journeys: [line("ana", ["a", "gone"])],
    });
    expect(mergedPositions(data).stations["gone"]).toMatchObject({
      column: 1,
      lane: "self",
      row: 0,
    });
  });
});

describe("splitPositions", () => {
  it("has one row per journey by id and places visits by rank", () => {
    const { visits, rows } = splitPositions(circles());
    const ids = ["co-organiser", "late-volunteer", "organiser", "volunteer"];
    expect(rows).toEqual(ids.map((persona) => ({ persona, strands: 1 })));
    expect(Object.keys(visits)).toHaveLength(24);
    expect(visits["journey:organiser/answer"]).toEqual({
      x: 250 + 9 * 92,
      rank: 9,
      row: 2,
      strand: 0,
      persona: "organiser",
    });
    // The same stage appears once per visit.
    expect(visits["journey:organiser/late-answer"]).toMatchObject({ rank: 10, x: 250 + 10 * 92 });
    expect(visits["journey:volunteer/asked"]).toMatchObject({ rank: 6, row: 3 });
  });

  it("stacks visits of one journey with the same rank as strands, by index", () => {
    const data = journeysResponse({
      stages: ["a", "b", "c", "d"].map((id) => ({ id })),
      journeys: [
        {
          id: "ana",
          visits: [
            {
              id: "a",
              stage: "a",
              start: "self",
              next: [
                { to: "c", kind: "sequence" },
                { to: "b", kind: "sequence" },
              ],
            },
            { id: "b", stage: "b", next: [{ to: "d", kind: "sequence" }] },
            { id: "c", stage: "c", next: [{ to: "d", kind: "merge" }] },
            { id: "d", stage: "d", end: true },
          ],
        },
        line("bo", ["a"]),
      ],
    });
    const { visits, rows } = splitPositions(data);
    expect(["a", "b", "c", "d"].map((id) => visits[`journey:ana/${id}`].strand)).toEqual([
      0, 0, 1, 0,
    ]);
    expect(rows).toEqual([
      { persona: "ana", strands: 2 },
      { persona: "bo", strands: 1 },
    ]);
  });

  it("never puts two of 6 personas' visits on one place", () => {
    const places = Object.values(splitPositions(large()).visits).map(
      (v) => `${v.x} ${v.row} ${v.strand}`,
    );
    expect(new Set(places).size).toBe(places.length);
  });
});

describe("visibleData", () => {
  const edgeKeys = (edges) => sorted(edges.map((e) => `${e.from} ${e.to} ${e.kind}`));

  it("marks who is hidden on a stage and dims a stage only hidden personas visit", () => {
    const { stages } = visibleData(circles(), new Set(["late-volunteer"]));
    expect(Object.keys(stages)).toHaveLength(13);
    expect(stages["register"].hidden).toEqual(["late-volunteer"]);
    expect(sorted(stages["register"].visible)).toEqual(["co-organiser", "organiser", "volunteer"]);
    expect(stages["register"].dimmed).toBe(false);
    for (const id of ["no-time", "answer-late"])
      expect(stages[id]).toEqual({ visible: [], hidden: ["late-volunteer"], dimmed: true });
    expect(stages["install"]).toEqual({ visible: ["organiser"], hidden: [], dimmed: false });
  });

  it("draws exactly the edges that a visible persona takes", () => {
    const data = circles();
    const hidden = new Set(["late-volunteer", "volunteer"]);
    const expected = data.layout.merged_edges.filter((e) => e.personas.some((p) => !hidden.has(p)));
    expect(expected.length).toBeLessThan(data.layout.merged_edges.length);
    expect(edgeKeys(visibleData(data, hidden).edges)).toEqual(edgeKeys(expected));
  });

  it("lists the visible personas in persona order, their visits and their meetings", () => {
    const data = circles();
    const hidden = new Set(["co-organiser", "volunteer"]);
    const result = visibleData(data, hidden);
    expect(result.personas).toEqual(["organiser", "late-volunteer"]);
    const refs = data.journeys
      .filter((j) => !hidden.has(j.id))
      .flatMap((j) => j.visits.map((v) => `journey:${j.id}/${v.id}`));
    expect(sorted(result.visits)).toEqual(sorted(refs));
    expect(result.meetings).toEqual(splitMeetings(data, hidden));
    expect(result.meetings).toHaveLength(2);
  });

  it("keeps the loop as a return edge", () => {
    const { edges } = visibleData(circles(), new Set());
    expect(edges.filter((e) => e.return)).toEqual([
      expect.objectContaining({ from: "read-answer", to: "ask-volunteers", kind: "loop" }),
    ]);
  });

  it("changes neither the data nor any position", () => {
    const data = circles();
    const before = {
      data: structuredClone(data),
      merged: mergedPositions(data),
      split: splitPositions(data),
    };
    visibleData(data, new Set(["organiser", "volunteer"]));
    expect(data).toEqual(before.data);
    expect(mergedPositions(data)).toEqual(before.merged);
    expect(splitPositions(data)).toEqual(before.split);
  });
});

describe("meetings", () => {
  const link = (from, to, kind, count = 1) => ({ from, to, kind, count });

  it("joins equal meetings between two stages and lists joint ones by stage", () => {
    const { links, joint } = mergedMeetings(circles());
    expect(links).toMatchObject([
      link("answer-late", "read-answer", "answer"),
      link("answer-request", "read-answer", "answer"),
      link("ask-volunteers", "accept-invitation", "request", 2),
      link("invite-co-organiser", "accept-invitation", "invitation"),
    ]);
    expect(links).toHaveLength(4);
    expect(joint).toEqual(["plan-sessions"]);
  });

  it("counts only meetings with both sides visible", () => {
    expect(mergedMeetings(circles(), new Set(["late-volunteer"])).links).toMatchObject([
      link("answer-request", "read-answer", "answer"),
      link("ask-volunteers", "accept-invitation", "request", 1),
      link("invite-co-organiser", "accept-invitation", "invitation"),
    ]);
    expect(mergedMeetings(circles(), new Set(["organiser"]))).toEqual({ links: [], joint: [] });
    expect(mergedMeetings(circles(), new Set(["co-organiser"])).joint).toEqual([]);
  });

  it("leaves out a directed meeting on one stage and passes on a label", () => {
    const meets = (visit, kind, label) => ({ journey: "bo", visit, kind, label });
    const data = journeysResponse({
      stages: [{ id: "a" }, { id: "b" }],
      journeys: [
        {
          id: "ana",
          visits: [
            {
              id: "a",
              stage: "a",
              start: "self",
              end: true,
              meets: [meets("a", "request"), meets("b", "answer", "the keys")],
            },
          ],
        },
        line("bo", ["a", "b"], "handoff"),
      ],
    });
    expect(mergedMeetings(data).links).toEqual([
      { ...link("a", "b", "answer"), label: "the keys" },
    ]);
  });

  it("has one split entry per stored meeting, filtered by both sides", () => {
    const entry = (from, to, kind) => ({ from: `journey:${from}`, to: `journey:${to}`, kind });
    const all = splitMeetings(circles());
    expect(all).toHaveLength(6);
    expect(all).toEqual(
      expect.arrayContaining([
        entry("organiser/invite", "co-organiser/invited", "invitation"),
        entry("organiser/plan", "co-organiser/plan", "joint"),
        entry("organiser/ask", "volunteer/asked", "request"),
        entry("organiser/ask", "late-volunteer/asked", "request"),
        entry("volunteer/yes", "organiser/answer", "answer"),
        entry("late-volunteer/late-yes", "organiser/late-answer", "answer"),
      ]),
    );
    const some = splitMeetings(circles(), new Set(["volunteer", "co-organiser"]));
    expect(some.map((m) => m.to).sort()).toEqual([
      "journey:late-volunteer/asked",
      "journey:organiser/late-answer",
    ]);
  });
});

describe("the change between the views", () => {
  const from = { "journey:ana/a": { x: 0, y: 40 }, "journey:ana/b": { x: 10, y: 20 } };
  const to = { "journey:ana/a": { x: 100, y: 0 }, "journey:ana/c": { x: 30, y: 60 } };

  it.each([
    [0, { x: 0, y: 40 }],
    [0.5, { x: 50, y: 20 }],
    [1, { x: 100, y: 0 }],
  ])("is linear in the progress: at %f a visit is at %j", (progress, place) => {
    expect(interpolate(from, to, progress)).toEqual({
      "journey:ana/a": place,
      "journey:ana/b": { x: 10, y: 20 },
      "journey:ana/c": { x: 30, y: 60 },
    });
  });

  it.each([
    [0, 1],
    [60, 0.5],
    [120, 0],
    [200, 0],
    [280, 0],
    [340, 0.5],
    [400, 1],
  ])("has labels and marks at %i ms with opacity %f", (ms, opacity) => {
    expect(fadeAt(ms)).toBeCloseTo(opacity);
  });
});
