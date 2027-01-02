// CHR-1246 — the pure half of the journey map's geometry: where stations go in the merged and the split view, what the
// persona filter leaves to draw, and the numbers of the change between the views. The server computes the graph
// (columns, ranks, lanes, edges); this only places it. analysis-map.js owns the DOM.

export const MERGED = { firstX: 150, stepX: 118, minStepX: 92, track: 22 };
export const SPLIT = { firstX: 250, stepX: 92, strand: 100 };
export const TRANSITION_MS = 400;
export const FADE_MS = 120;

/**
 * The response of `GET /api/journeys`; a filter is a `Set` of hidden persona ids.
 * @typedef {{ id: string, stage: string, variant?: string, start?: "self" | "handoff", end?: boolean,
 *   next?: { to: string, kind: string, label?: string }[],
 *   meets?: { journey: string, visit: string, kind: string, label?: string }[] }} Visit
 * @typedef {{ id: string, visits: Visit[] }} Journey
 * @typedef {{ from: string, to: string, kind: string, personas: string[], return: boolean }} MergedEdge
 * @typedef {{ status: string, counts: { passed: number, total: number } }} Validation
 * @typedef {object} JourneysData
 * @property {{ id: string, title: string, use_case?: string, branch?: string, first_value?: boolean }[]} stages
 * @property {Journey[]} journeys
 * @property {{ visits: Record<string, { index: number, rank: number }>,
 *   stages: Record<string, { column: number, lane: "self" | "handoff", personas: string[] }>,
 *   merged_edges: MergedEdge[] }} layout
 * @property {Record<string, string>} titles
 * @property {Record<string, string[]>} findings finding ids by `stage:<id>` and visit ref
 * @property {string[]} cross_cutting
 * @property {Record<string, Validation>} validation
 * @property {{ useCases: string[], screens: string[], unused: string[] }} [offJourney]
 */

/** @param {string} persona @param {string} visit */
export const visitRef = (persona, visit) => `journey:${persona}/${visit}`;

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Persona ids: journeys that start alone first, then the others, each group by id.
 * @param {JourneysData} data
 * @returns {string[]}
 */
export function personaOrder(data) {
  const alone = (journey) => journey.visits.some((visit) => visit.start === "self");
  return [...data.journeys]
    .sort((a, b) => Number(alone(b)) - Number(alone(a)) || compare(a.id, b.id))
    .map((journey) => journey.id);
}

/**
 * One station per stage. Inside a lane a stage keeps the row of the persona's stage before it and moves down when that
 * cell is taken.
 * @param {JourneysData} data
 * @param {{ width?: number }} [options] with a width the columns spread to use it
 */
export function mergedPositions(data, { width } = {}) {
  const placed = data.layout.stages;
  const lastColumn = Math.max(0, ...Object.values(placed).map((stage) => stage.column));
  const stepX =
    width && lastColumn
      ? Math.max(MERGED.minStepX, (width - 2 * MERGED.firstX) / lastColumn)
      : MERGED.stepX;
  const order = personaOrder(data);
  const journeys = new Map(data.journeys.map((journey) => [journey.id, journey]));
  const rowOf = new Map();
  const taken = new Set();
  const rows = { self: 0, handoff: 0 };
  for (const persona of order) {
    const previous = { self: 0, handoff: 0 };
    for (const { stage } of journeys.get(persona).visits) {
      const { lane, column } = placed[stage];
      let row = rowOf.get(stage);
      if (row === undefined) {
        row = previous[lane];
        while (taken.has(`${lane} ${row} ${column}`)) row++;
        rowOf.set(stage, row);
        taken.add(`${lane} ${row} ${column}`);
        rows[lane] = Math.max(rows[lane], row + 1);
      }
      previous[lane] = row;
    }
  }
  const stations = {};
  for (const [id, { column, lane, personas }] of Object.entries(placed)) {
    stations[id] = {
      x: MERGED.firstX + column * stepX,
      column,
      lane,
      row: rowOf.get(id),
      personas: order.filter((persona) => personas.includes(persona)),
    };
  }
  return { stations, rows };
}

/**
 * One row per journey, by persona id, and one station per visit. Visits of a journey that share a rank stack as strands.
 * @param {JourneysData} data
 */
export function splitPositions(data) {
  const visits = {};
  const rows = [];
  const journeys = [...data.journeys].sort((a, b) => compare(a.id, b.id));
  journeys.forEach(({ id: persona, visits: list }, row) => {
    const atRank = new Map();
    let strands = 1;
    for (const { id } of list) {
      const ref = visitRef(persona, id);
      const { rank } = data.layout.visits[ref];
      const strand = atRank.get(rank) ?? 0;
      atRank.set(rank, strand + 1);
      strands = Math.max(strands, strand + 1);
      visits[ref] = { x: SPLIT.firstX + rank * SPLIT.stepX, rank, row, strand, persona };
    }
    rows.push({ persona, strands });
  });
  return { visits, rows };
}

/** One answer of the daemon never changes: what follows from its journeys alone is worked out once per answer. */
const allMeetings = new WeakMap();
const joinedMeetings = new WeakMap();

/** Every stored meeting whose two visits exist and whose personas are both visible. */
function meetingsOf(data, hidden) {
  let all = allMeetings.get(data.journeys);
  if (!all) allMeetings.set(data.journeys, (all = storedMeetings(data)));
  return all.filter(({ personas }) => !personas.some((persona) => hidden.has(persona)));
}

function storedMeetings(data) {
  const stageOf = new Map(
    data.journeys.flatMap(({ id, visits }) =>
      visits.map((visit) => [visitRef(id, visit.id), visit.stage]),
    ),
  );
  const found = [];
  for (const { id: persona, visits } of data.journeys) {
    for (const visit of visits) {
      for (const { journey, visit: other, kind, label } of visit.meets ?? []) {
        const to = visitRef(journey, other);
        if (!stageOf.has(to)) continue;
        found.push({
          personas: [persona, journey],
          from: visitRef(persona, visit.id),
          to,
          fromStage: visit.stage,
          toStage: stageOf.get(to),
          kind,
          ...(label ? { label } : {}),
        });
      }
    }
  }
  return found;
}

/**
 * What to draw under a filter. Positions never depend on it.
 * @param {JourneysData} data
 * @param {Set<string>} [hidden]
 */
export function visibleData(data, hidden = new Set()) {
  const order = personaOrder(data);
  const personas = order.filter((persona) => !hidden.has(persona));
  const stages = {};
  for (const [id, stage] of Object.entries(data.layout.stages)) {
    const here = order.filter((persona) => stage.personas.includes(persona));
    const visible = here.filter((persona) => !hidden.has(persona));
    stages[id] = {
      visible,
      hidden: here.filter((persona) => hidden.has(persona)),
      dimmed: !visible.length,
    };
  }
  const visits = data.journeys
    .filter(({ id }) => !hidden.has(id))
    .flatMap(({ id, visits: list }) => list.map((visit) => visitRef(id, visit.id)));
  const edges = data.layout.merged_edges
    .map((edge) => ({ ...edge, personas: edge.personas.filter((persona) => !hidden.has(persona)) }))
    .filter((edge) => edge.personas.length);
  return { personas, stages, visits, edges, meetings: splitMeetings(data, hidden) };
}

/**
 * The directed meetings between two stages, equal ones joined, and the stages where personas meet jointly.
 * @param {JourneysData} data
 * @param {Set<string>} [hidden]
 * @returns {{ links: { from: string, to: string, kind: string, count: number, label?: string }[], joint: string[] }}
 */
export function mergedMeetings(data, hidden = new Set()) {
  let byFilter = joinedMeetings.get(data.journeys);
  if (!byFilter) joinedMeetings.set(data.journeys, (byFilter = new Map()));
  const filter = JSON.stringify([...hidden].sort());
  let found = byFilter.get(filter);
  if (!found) byFilter.set(filter, (found = joinMeetings(data, hidden)));
  return found;
}

function joinMeetings(data, hidden) {
  const links = new Map();
  const joint = new Set();
  for (const { fromStage: from, toStage: to, kind, label } of meetingsOf(data, hidden)) {
    if (kind === "joint") {
      joint.add(from);
      continue;
    }
    if (from === to) continue;
    const key = JSON.stringify([from, to, kind]);
    const link = links.get(key);
    if (link) link.count++;
    else links.set(key, { from, to, kind, count: 1, ...(label ? { label } : {}) });
  }
  return {
    links: [...links.values()].sort(
      (a, b) => compare(a.from, b.from) || compare(a.to, b.to) || compare(a.kind, b.kind),
    ),
    joint: [...joint].sort(compare),
  };
}

/**
 * One entry per stored meeting, between two visits.
 * @param {JourneysData} data
 * @param {Set<string>} [hidden]
 */
export function splitMeetings(data, hidden = new Set()) {
  return meetingsOf(data, hidden).map(({ from, to, kind, label }) => ({
    from,
    to,
    kind,
    ...(label ? { label } : {}),
  }));
}

/**
 * The places of the visits at `progress` between two views; easing is the caller's. A visit on one side only stays there.
 * @param {Record<string, { x: number, y: number }>} from
 * @param {Record<string, { x: number, y: number }>} to
 * @param {number} progress 0 to 1
 */
export function interpolate(from, to, progress) {
  const places = {};
  for (const ref of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const a = from[ref] ?? to[ref];
    const b = to[ref] ?? from[ref];
    places[ref] = { x: a.x + (b.x - a.x) * progress, y: a.y + (b.y - a.y) * progress };
  }
  return places;
}

/** Opacity of labels and marks `ms` into the change: out in the first FADE_MS, in again in the last. */
export function fadeAt(ms) {
  const fromEdge = Math.min(ms, TRANSITION_MS - ms);
  return Math.max(0, Math.min(1, 1 - fromEdge / FADE_MS));
}

/**
 * Where Fit puts the map: as large as `bounds` fit into the free area, between `min` and `max`, with their left and top
 * edge at the area's. The map point p is drawn at `p * zoom + pan`.
 * @param {{ bounds: Box, viewport: { width: number, height: number }, insets: Box, min: number, max: number }} args
 * `bounds` in map units; `insets`, the room taken at each edge of the window, in screen px
 * @returns {{ zoom: number, panX: number, panY: number }}
 * @typedef {{ left: number, top: number, right: number, bottom: number }} Box
 */
export function fitView({ bounds, viewport, insets, min, max }) {
  const wanted = Math.min(
    (viewport.width - insets.left - insets.right) / (bounds.right - bounds.left),
    (viewport.height - insets.top - insets.bottom) / (bounds.bottom - bounds.top),
  );
  const zoom = Math.max(min, Math.min(max, wanted));
  return {
    zoom,
    panX: insets.left - bounds.left * zoom,
    panY: insets.top - bounds.top * zoom,
  };
}

/**
 * The smallest move that brings `box` into the free area; of a box too large for it, left and top edge are shown.
 * @param {{ box: Box, pan: { x?: number, y?: number, panX?: number, panY?: number }, zoom: number,
 *   viewport: { width: number, height: number }, insets: Box, margin?: number }} args
 * @returns {{ panX: number, panY: number }}
 */
export function revealPan({ box, pan, zoom, viewport, insets, margin = 0 }) {
  const move = (was, start, end, size, before, after) => {
    const low = before + margin - start * zoom;
    const high = size - after - margin - end * zoom;
    return low > high ? low : Math.min(high, Math.max(low, was));
  };
  return {
    panX: move(pan.x ?? pan.panX, box.left, box.right, viewport.width, insets.left, insets.right),
    panY: move(pan.y ?? pan.panY, box.top, box.bottom, viewport.height, insets.top, insets.bottom),
  };
}
