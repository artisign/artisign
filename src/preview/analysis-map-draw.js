// CHR-1246 — where things sit on the journey map and how the lines run between them. Pure: numbers and path strings.
// A station is one stage (merged) or one visit (split); a persona has its slot in it, 22 px apart.

import { mergedPositions, splitPositions, visitRef, MERGED, SPLIT } from "./analysis-map-layout.js";

export const TRACK = MERGED.track;
/** Title and marks sit above the pill; the design's `jm-stage` starts it 56 px below its top. */
export const HEAD = 56;
const FIRST_TRACK = 13;
const CORNER = 10;
/** Where a line that leaves or joins a far station bends, measured from that station. */
const BEND = 59;

export const pillHeight = (count) => TRACK * count + 4;
export const slotY = (station, persona) =>
  station.top + FIRST_TRACK + TRACK * Math.max(0, station.personas.indexOf(persona));

/**
 * Stage stations with `x`, `y` (centre of the pill), `top` (of the pill) and `height`.
 * @param {import("./analysis-map-layout.js").JourneysData} data
 * @param {number} [width]
 */
export function mergedStations(data, width) {
  const { stations, rows } = mergedPositions(data, { width });
  const tallest = [];
  const rowIndex = ({ lane, row }) => (lane === "self" ? row : rows.self + row);
  for (const station of Object.values(stations)) {
    const i = rowIndex(station);
    tallest[i] = Math.max(tallest[i] ?? 1, station.personas.length);
  }
  const tops = [];
  let y = 0;
  for (let i = 0; i < rows.self + rows.handoff; i++) {
    tops.push(y);
    y += HEAD + pillHeight(tallest[i] ?? 1) + (i === rows.self - 1 ? 36 : 14);
  }
  const result = {};
  for (const [id, station] of Object.entries(stations)) {
    const top = tops[rowIndex(station)] + HEAD;
    const height = pillHeight(station.personas.length);
    result[id] = { ...station, order: rowIndex(station), top, height, y: top + height / 2 };
  }
  return result;
}

/**
 * Visit stations of the split view and the top of every persona's row.
 * @param {import("./analysis-map-layout.js").JourneysData} data
 */
export function splitStations(data) {
  const { visits, rows } = splitPositions(data);
  const tops = {};
  let y = 0;
  for (const { persona, strands } of rows) {
    tops[persona] = { top: y, middle: y + HEAD + FIRST_TRACK + ((strands - 1) * SPLIT.strand) / 2 };
    y += 110 + (strands - 1) * SPLIT.strand;
  }
  const result = {};
  for (const [ref, visit] of Object.entries(visits)) {
    const top = tops[visit.persona].top + HEAD + visit.strand * SPLIT.strand;
    const height = pillHeight(1);
    result[ref] = {
      x: visit.x,
      y: top + height / 2,
      top,
      height,
      order: visit.row,
      personas: [visit.persona],
    };
  }
  return { visits: result, rows: tops };
}

const round = (n) => Math.round(n * 100) / 100;

/** Across, down or up at `mid`, across again — with rounded corners. */
function elbow(x1, y1, x2, y2, mid) {
  const dy = Math.sign(y2 - y1);
  const r = Math.min(CORNER, Math.abs(y2 - y1) / 2, Math.abs(mid - x1), Math.abs(x2 - mid));
  const dx = Math.sign(x2 - x1) || 1;
  return [
    `M${round(x1)} ${round(y1)}`,
    `H${round(mid - dx * r)}`,
    `Q${round(mid)} ${round(y1)} ${round(mid)} ${round(y1 + dy * r)}`,
    `V${round(y2 - dy * r)}`,
    `Q${round(mid)} ${round(y2)} ${round(mid + dx * r)} ${round(y2)}`,
    `H${round(x2)}`,
  ].join(" ");
}

/**
 * One persona's line from station to station. `label` is where its word goes.
 * @param {{ x: number, y: number, bottom: number }} a
 * @param {{ x: number, y: number, bottom: number }} b
 * @param {{ back?: boolean, slot?: number }} [options] `back`: a loop, run below the stations
 */
export function edgePath(a, b, { back = false, slot = 0 } = {}) {
  if (back) {
    const low = Math.max(a.bottom, b.bottom) + 22 + slot * 8;
    const from = a.x - 10;
    const to = b.x + 10;
    const r = CORNER;
    return {
      d: `M${round(from)} ${round(a.bottom)} V${round(low - r)} Q${round(from)} ${round(low)} ${round(from - r)} ${round(low)} H${round(to + r)} Q${round(to)} ${round(low)} ${round(to)} ${round(low - r)} V${round(b.bottom + 6)}`,
      label: { x: (a.x + b.x) / 2, y: low + 15 },
    };
  }
  if (Math.abs(a.y - b.y) < 0.5) {
    return {
      d: `M${round(a.x)} ${round(a.y)} H${round(b.x)}`,
      label: { x: (a.x + b.x) / 2, y: a.y - 16 },
    };
  }
  const far = Math.abs(b.x - a.x) > MERGED.stepX * 1.5;
  const mid =
    (far ? (b.y > a.y ? a.x + BEND : b.x - BEND) : (a.x + b.x) / 2) + ((slot % 4) - 1) * 6;
  return { d: elbow(a.x, a.y, b.x, b.y, mid), label: { x: (mid + b.x) / 2, y: b.y - 16 } };
}

/**
 * A meeting between two stations: down from one, across a free channel, into the other.
 * @param {{ x: number, top: number, bottom: number }} a
 * @param {{ x: number, top: number, bottom: number }} b
 * @param {number} index staggers channels
 */
export function meetingPath(a, b, index) {
  const shift = (index % 4) * 6;
  if (b.top - HEAD > a.bottom) {
    const channel = b.top - HEAD - 14 - shift;
    const end = b.x + shift - 6;
    return {
      d: `M${round(a.x)} ${round(a.bottom)} V${round(channel)} H${round(end)} V${round(b.top - HEAD - 2)}`,
      label: { x: (a.x + end) / 2, y: channel },
    };
  }
  const channel = Math.max(a.bottom, b.bottom) + 20 + shift;
  const end = b.x - shift + 6;
  return {
    d: `M${round(a.x)} ${round(a.bottom)} V${round(channel)} H${round(end)} V${round(b.bottom + 6)}`,
    label: { x: (a.x + end) / 2, y: channel },
  };
}

/** The split view's meetings run upright between the rows. */
export function splitMeetingPath(a, b, index) {
  const shift = (index % 4) * 5;
  const down = b.y > a.y;
  if (b.x - a.x > 50 && Math.abs(b.y - a.y) > 1) {
    const mid = a.x + 40 + shift;
    return {
      d: `M${round(a.x + 13)} ${round(a.y)} H${round(mid)} V${round(b.y)} H${round(b.x - 16)}`,
      label: { x: mid, y: (a.y + b.y) / 2 },
    };
  }
  const startY = down ? a.bottom : a.top;
  const endY = down ? b.top - 6 : b.bottom + 6;
  const mid = (startY + endY) / 2 + shift;
  return {
    d: `M${round(a.x + shift)} ${round(startY)} V${round(mid)} H${round(b.x + shift)} V${round(endY)}`,
    label: { x: (a.x + b.x) / 2 + shift, y: mid },
  };
}

const stageMaps = new WeakMap();

/** Every visit ref and the stage it is on. */
export function stagesOfVisits(data) {
  let stages = stageMaps.get(data.journeys);
  if (!stages) {
    stages = Object.fromEntries(
      data.journeys.flatMap((j) => j.visits.map((v) => [visitRef(j.id, v.id), v.stage])),
    );
    stageMaps.set(data.journeys, stages);
  }
  return stages;
}

/** CSS `cubic-bezier(0.2, 0, 0, 1)` (motion.ease-glide) at `t` between 0 and 1. */
export function easeGlide(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const at = (s, a, b) => 3 * a * s * (1 - s) * (1 - s) + 3 * b * s * s * (1 - s) + s * s * s;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 24; i++) {
    const s = (low + high) / 2;
    if (at(s, 0.2, 0) < t) low = s;
    else high = s;
  }
  return at(low, 0, 1);
}

const WORD_GAP = 2;
const WORD_SHORTEST = 48;
const WORD_ICON = 18;
/** Height of one band of the index over the boxes already taken. */
const BAND = 32;

/**
 * Where each word of a line or meeting goes, so that it covers nothing: no other word and none of the `obstacles` (the
 * pills, titles and marks of the stations). Words of transitions go first, then those of meetings, each group by `key`.
 * @param {{ key: string, width: number, height: number, meeting?: boolean, spots: { x: number, y: number }[] }[]} labels
 * `width` and `height`: the whole word with its icon; `spots`: centres on the word's own line, best first
 * @param {{ left: number, top: number, right: number, bottom: number }[]} obstacles
 * @returns {{ key: string, x: number, y: number, width: number, state: "full" | "short" | "icon" | "hidden" }[]} one per
 * label, in the order of the input
 */
export function placeLabels(labels, obstacles) {
  const bands = new Map();
  const take = (box) => {
    const last = Math.floor((box.bottom + WORD_GAP) / BAND);
    for (let i = Math.floor((box.top - WORD_GAP) / BAND); i <= last; i++) {
      if (!bands.has(i)) bands.set(i, []);
      bands.get(i).push(box);
    }
  };
  obstacles.forEach(take);

  /** The widest box of this height that has room around a spot. */
  const roomAt = ({ x, y }, height) => {
    const top = y - height / 2;
    const bottom = y + height / 2;
    let room = Infinity;
    for (let i = Math.floor(top / BAND); i <= Math.floor(bottom / BAND); i++) {
      for (const box of bands.get(i) ?? []) {
        if (Math.max(box.top - bottom, top - box.bottom) >= WORD_GAP) continue;
        room = Math.min(room, 2 * (Math.max(box.left - x, x - box.right) - WORD_GAP));
        if (room < WORD_ICON) return room;
      }
    }
    return room;
  };

  const placed = new Map();
  const order = [...labels].sort(
    (a, b) => Number(!!a.meeting) - Number(!!b.meeting) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  for (const label of order) {
    let widest = -Infinity;
    let widestSpot;
    let iconSpot;
    let choice;
    for (const spot of label.spots) {
      const room = roomAt(spot, label.height);
      if (room >= label.width) {
        choice = { spot, width: label.width, state: "full" };
        break;
      }
      if (room > widest) [widest, widestSpot] = [room, spot];
      if (room >= WORD_ICON) iconSpot ??= spot;
    }
    if (!choice && widest >= WORD_SHORTEST && label.width > WORD_SHORTEST)
      choice = { spot: widestSpot, width: widest, state: "short" };
    if (!choice && iconSpot) choice = { spot: iconSpot, width: WORD_ICON, state: "icon" };
    choice ??= { spot: label.spots[0], width: 0, state: "hidden" };
    const { spot, width, state } = choice;
    placed.set(label, { key: label.key, x: spot.x, y: spot.y, width, state });
    if (state !== "hidden")
      take({
        left: spot.x - width / 2,
        right: spot.x + width / 2,
        top: spot.y - label.height / 2,
        bottom: spot.y + label.height / 2,
      });
  }
  return labels.map((label) => placed.get(label));
}

const ALONG = [0, -30, 30, -60, 60, -90, 90, -140, 140, -200, 200];
const ACROSS = [0, -18, 18, -36, 36, -54, 54];

/** The places a word may take: where it is meant to be, then along its line (which runs `length` across), above and below. */
export function wordSpots({ x, y }, length = 0) {
  const reach = Math.max(60, length / 2);
  const along = ALONG.filter((dx) => Math.abs(dx) <= reach);
  return ACROSS.flatMap((dy) => along.map((dx) => ({ x: x + dx, y: y + dy })));
}
