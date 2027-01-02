import type { Journey, Stage, Transition } from "../usecases/journey-schema.js";
import { follows, journeyGraph, topologicalOrder } from "./model.js";
import { compareText } from "./refs.js";
import type { JourneyGraph } from "./types.js";

type StagePosition = { column: number; lane: "self" | "handoff"; personas: string[] };
type StageNode = StagePosition & { id: string; before: { from: StageNode }[] };
type MergedEdge = {
  from: string;
  to: string;
  kind: Transition["kind"];
  personas: string[];
  return: boolean;
};
type Layout = {
  visits: Record<string, { index: number; rank: number }>;
  stages: Record<string, StagePosition>;
  merged_edges: MergedEdge[];
};

export function journeyLayout(journeys: Journey[], stages: Stage[]): Layout {
  return layoutOf(journeyGraph({ journeys, stages }, []));
}

export function layoutOf(graph: JourneyGraph): Layout {
  const visits: Layout["visits"] = {};
  for (const { ref, index, before } of graph.order) {
    let rank = 0;
    for (const { from } of before) rank = Math.max(rank, visits[from.ref]!.rank + 1);
    visits[ref] = { index, rank };
  }

  // A stage survives in the map as long as a visit names it, even after a forced delete.
  const nodes = new Map<string, StageNode>();
  const self = new Set<string>();
  for (const { persona, visits } of graph.journeys) {
    if (visits.some(({ visit }) => visit.start === "self")) self.add(persona);
    for (const id of new Set(visits.map(({ visit }) => visit.stage))) {
      const node: StageNode = nodes.get(id) ?? {
        id,
        before: [],
        column: 0,
        lane: "handoff",
        personas: [],
      };
      if (self.has(persona)) node.lane = "self";
      node.personas.push(persona);
      nodes.set(id, node);
    }
  }

  // Self starts get first choice of direction when two journeys cross in opposite orders.
  const ordered = [...graph.journeys].sort(
    (a, b) => Number(self.has(b.persona)) - Number(self.has(a.persona)),
  );
  const edges = new Map<string, MergedEdge>();
  for (const { persona, visits } of ordered) {
    for (const { visit, next } of visits) {
      const from = nodes.get(visit.stage)!;
      for (const { to: target, kind } of next) {
        const to = nodes.get(target.visit.stage)!;
        if (from === to) continue;
        const key = `${from.id}/${to.id}/${kind}`;
        let edge = edges.get(key);
        if (!edge) {
          const back = kind === "loop" || follows(to, from);
          if (!back) to.before.push({ from });
          edge = { from: from.id, to: to.id, kind, personas: [], return: back };
          edges.set(key, edge);
        }
        if (edge.personas.at(-1) !== persona) edge.personas.push(persona);
      }
    }
  }

  const stages: Layout["stages"] = {};
  for (const node of topologicalOrder([...nodes.values()])) {
    for (const { from } of node.before) node.column = Math.max(node.column, from.column + 1);
    const { column, lane, personas } = node;
    stages[node.id] = { column, lane, personas };
  }
  const merged_edges = [...edges.values()].sort(
    (a, b) => compareText(a.from, b.from) || compareText(a.to, b.to) || compareText(a.kind, b.kind),
  );
  for (const edge of merged_edges) edge.personas.sort();
  return { visits, stages, merged_edges };
}
