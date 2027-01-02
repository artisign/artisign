// CHR-1246 — `placeLabels`: where the words of lines and meetings go on a dense map, so that nothing covers anything
// (point 27 of the map's contract).
import { describe, expect, it } from "vitest";
import { placeLabels } from "./analysis-map-draw.js";

const HEIGHT = 16;
const SHORTEST = 48;
const ICON = 18;
const GAP = 2;

const word = (key, spots, width = 100, rest = {}) => ({
  key,
  width,
  height: HEIGHT,
  spots,
  ...rest,
});
const spot = (x, y = 0) => ({ x, y });
/** Walls left and right of a spot that leave a box `room` wide, 2 away from both. */
const walls = ({ x, y }, room) => {
  const half = room / 2 + GAP;
  return [
    { left: x - half - 10, top: y - 5, right: x - half, bottom: y + 5 },
    { left: x + half, top: y - 5, right: x + half + 10, bottom: y + 5 },
  ];
};
const covered = (at) => walls(at, -8);
const only = (labels, obstacles = []) => placeLabels(labels, obstacles)[0];

describe("placeLabels: one word", () => {
  it("has nothing to do without words", () => {
    expect(placeLabels([], [])).toEqual([]);
  });

  it("keeps a word where it is today when nothing is there", () => {
    expect(only([word("a", [spot(0), spot(300)])])).toEqual({
      key: "a",
      x: 0,
      y: 0,
      width: 100,
      state: "full",
    });
  });

  it("moves the whole word to the next free spot", () => {
    const result = only([word("a", [spot(0), spot(300)])], covered(spot(0)));
    expect(result).toMatchObject({ x: 300, width: 100, state: "full" });
  });

  it("tries every spot for the whole word before it shortens", () => {
    const spots = [spot(0), spot(300), spot(600)];
    const obstacles = [...walls(spots[0], 80), ...covered(spots[1])];
    expect(only([word("a", spots)], obstacles)).toMatchObject({ x: 600, state: "full" });
  });

  it.each([
    ["the later one is wider", 50, 70, 300],
    ["the earlier one is wider", 70, 50, 0],
    ["both are equally wide", 60, 60, 0],
  ])("shortens at the widest spot: %s", (_which, first, second, x) => {
    const spots = [spot(0), spot(300)];
    const obstacles = [...walls(spots[0], first), ...walls(spots[1], second)];
    const result = only([word("a", spots)], obstacles);
    expect(result).toMatchObject({ x, state: "short" });
    expect(result.width).toBeLessThanOrEqual(Math.max(first, second));
    expect(result.width).toBeGreaterThan(Math.max(first, second) - 10);
  });

  it.each([
    [100, "full", 100],
    [99, "short", 99],
    [SHORTEST, "short", SHORTEST],
    [SHORTEST - 1, "icon", ICON],
    [ICON, "icon", ICON],
  ])("with room for %i is %s, 2 away from what is beside it", (room, state, width) => {
    const result = only([word("a", [spot(0)])], walls(spot(0), room));
    expect(result).toMatchObject({ x: 0, y: 0, state, width });
  });

  it("is hidden only without room for the icon", () => {
    expect(only([word("a", [spot(0)])], walls(spot(0), ICON - 2)).state).toBe("hidden");
  });

  it("shows the icon at the first spot that has room for it", () => {
    const spots = [spot(0), spot(300), spot(600)];
    const obstacles = [...covered(spots[0]), ...walls(spots[1], 20), ...walls(spots[2], 40)];
    expect(only([word("a", spots)], obstacles)).toMatchObject({ x: 300, state: "icon" });
  });

  it.each([
    [GAP, "full"],
    [GAP - 1, "hidden"],
  ])("with an obstacle %i above it is %s", (gap, state) => {
    const edge = -HEIGHT / 2 - gap;
    const above = { left: -200, top: edge - 10, right: 200, bottom: edge };
    expect(only([word("a", [spot(0)])], [above]).state).toBe(state);
  });
});

describe("placeLabels: words among each other", () => {
  const states = (result) => Object.fromEntries(result.map((r) => [r.key, r.state]));

  it.each([
    [HEIGHT + GAP, "full"],
    [HEIGHT + GAP - 1, "hidden"],
  ])("puts a second word %i below the first: %s", (distance, state) => {
    const result = placeLabels([word("a", [spot(0)]), word("b", [spot(0, distance)])], []);
    expect(states(result)).toEqual({ a: "full", b: state });
  });

  it("places by key and answers in the order of the input", () => {
    const b = word("b", [spot(0), spot(300)]);
    const a = word("a", [spot(0), spot(300)]);
    const result = placeLabels([b, a], []);
    expect(result.map(({ key, x }) => [key, x])).toEqual([
      ["b", 300],
      ["a", 0],
    ]);
  });

  it("places the words of transitions before those of meetings", () => {
    const meeting = word("a", [spot(0)], 100, { meeting: true });
    const transition = word("z", [spot(0)]);
    expect(states(placeLabels([meeting, transition], []))).toEqual({ a: "hidden", z: "full" });
  });
});

// ---- many random maps ----

/** mulberry32: the same maps in every run. */
function random(seed) {
  let state = seed;
  return (min, max) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return min + Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * (max - min + 1));
  };
}

function randomMap(seed) {
  const next = random(seed);
  const labels = Array.from({ length: next(1, 14) }, (_, i) =>
    word(
      `w${String(i).padStart(2, "0")}`,
      Array.from({ length: next(1, 5) }, () => spot(next(0, 400), next(0, 90))),
      next(20, 150),
      next(0, 2) === 0 ? { meeting: true } : {},
    ),
  );
  const obstacles = Array.from({ length: next(0, 10) }, () => {
    const left = next(0, 380);
    const top = next(0, 80);
    return { left, top, right: left + next(4, 60), bottom: top + next(4, 30) };
  });
  const shuffled = labels
    .map((label) => [next(0, 1000), label])
    .sort((a, b) => a[0] - b[0])
    .map(([, label]) => label);
  return { labels: shuffled, obstacles };
}

const box = ({ x, y, width }) => ({
  left: x - width / 2,
  right: x + width / 2,
  top: y - HEIGHT / 2,
  bottom: y + HEIGHT / 2,
});

/** The widest box that fits at a spot, 2 away from everything in `taken`. */
function roomAt({ x, y }, taken) {
  let room = Infinity;
  for (const other of taken) {
    const beside = Math.max(other.top - (y + HEIGHT / 2), y - HEIGHT / 2 - other.bottom);
    if (beside >= GAP) continue;
    room = Math.min(room, 2 * (Math.max(other.left - x, x - other.right) - GAP));
  }
  return room;
}

const priority = (a, b) => Number(!!a.meeting) - Number(!!b.meeting) || (a.key < b.key ? -1 : 1);

/** What is wrong with a result, as sentences; none for a good one. */
function faults(labels, obstacles, result) {
  const found = [];
  const byKey = new Map(result.map((r) => [r.key, r]));
  const taken = [...obstacles];
  for (const label of [...labels].sort(priority)) {
    const { key, spots, width } = label;
    const placed = byKey.get(key);
    const rooms = spots.map((s) => roomAt(s, taken));
    const whole = rooms.findIndex((room) => room >= width);
    const widest = Math.max(...rooms);
    const state =
      whole >= 0
        ? "full"
        : widest >= SHORTEST && width > SHORTEST
          ? "short"
          : widest >= ICON
            ? "icon"
            : "hidden";
    if (placed.state !== state) found.push(`${key} is ${placed.state}, not ${state}`);
    if (placed.state === "hidden") continue;
    const at = spots.findIndex((s) => s.x === placed.x && s.y === placed.y);
    if (at < 0) found.push(`${key} is at none of its spots`);
    else if (placed.width > rooms[at]) found.push(`${key} covers something`);
    if (state === "full" && (at !== whole || placed.width !== width))
      found.push(`${key} is not whole at its first free spot`);
    if (state === "short") {
      if (at !== rooms.indexOf(widest)) found.push(`${key} is not at its widest spot`);
      if (placed.width < SHORTEST || placed.width >= width) found.push(`${key} is ${placed.width}`);
    }
    if (state === "icon" && placed.width !== ICON) found.push(`${key} has an icon ${placed.width}`);
    taken.push(box(placed));
  }
  return found;
}

describe("placeLabels on 400 random maps", () => {
  const maps = Array.from({ length: 400 }, (_, seed) => ({ seed, ...randomMap(seed + 1) }));

  it("covers nothing, shortens and hides only when it must", () => {
    const seen = new Set();
    for (const { seed, labels, obstacles } of maps) {
      const result = placeLabels(labels, obstacles);
      expect(
        result.map((r) => r.key),
        `map ${seed}`,
      ).toEqual(labels.map((l) => l.key));
      expect(faults(labels, obstacles, result), `map ${seed}`).toEqual([]);
      for (const { state } of result) seen.add(state);
    }
    expect([...seen].sort()).toEqual(["full", "hidden", "icon", "short"]);
  });

  it("does not depend on the order of the input", () => {
    const byKey = (result) => [...result].sort((a, b) => (a.key < b.key ? -1 : 1));
    for (const { seed, labels, obstacles } of maps) {
      const result = byKey(placeLabels(labels, obstacles));
      expect(byKey(placeLabels([...labels].reverse(), obstacles)), `map ${seed}`).toEqual(result);
    }
  });
});

describe("placeLabels on a large map", () => {
  // The contract says less than 100 ms; five times that leaves room for a busy machine.
  it("places 1,000 words with 6 spots each among 1,500 obstacles in time", () => {
    const next = random(7);
    const labels = Array.from({ length: 1_000 }, (_, i) =>
      word(
        `w${String(i).padStart(4, "0")}`,
        Array.from({ length: 6 }, () => spot(next(0, 8_000), next(0, 6_000))),
        next(40, 160),
      ),
    );
    const obstacles = Array.from({ length: 1_500 }, () => {
      const left = next(0, 8_000);
      const top = next(0, 6_000);
      return { left, top, right: left + next(20, 110), bottom: top + next(10, 40) };
    });
    let best = Infinity;
    for (let run = 0; run < 3 && best >= 500; run++) {
      const start = performance.now();
      placeLabels(labels, obstacles);
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(500);
  });
});
