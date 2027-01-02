import { compareText } from "./refs.js";
import type { Metrics, Model, VisitNode } from "./types.js";

/** User steps of one visit on its path; a visit without a case counts 0. */
const cost = (node: VisitNode): number => node.path?.steps.filter((s) => s.operator).length ?? 0;

/** Fewest user steps from one of the starts to each visit it leads to, both ends included. */
function cheapest(starts: VisitNode[]): Map<VisitNode, number> {
  const best = new Map(starts.map((node) => [node, cost(node)]));
  const open = new Set(starts);
  while (open.size) {
    let node: VisitNode | undefined;
    for (const candidate of open) {
      if (!node || best.get(candidate)! < best.get(node)!) node = candidate;
    }
    open.delete(node!);
    for (const { to } of node!.next) {
      const steps = best.get(node!)! + cost(to);
      if (best.has(to) && best.get(to)! <= steps) continue;
      best.set(to, steps);
      open.add(to);
    }
  }
  return best;
}

export function journeyMetrics({ journeys }: Model): Metrics["journeys"] {
  return journeys.journeys.map(({ persona, visits }) => {
    const fromStart = cheapest(visits.filter((node) => node.visit.start));
    const values = [...fromStart]
      .filter(([node]) => node.stage?.first_value)
      .map(([, steps]) => steps);
    const loops = new Map<string, Metrics["journeys"][number]["loops"][number]>();
    for (const node of visits) {
      for (const { to, kind } of node.next) {
        if (kind !== "loop") continue;
        const user_steps = cheapest([to]).get(node);
        if (user_steps === undefined) continue;
        const loop = { from: node.visit.id, to: to.visit.id, user_steps };
        loops.set(JSON.stringify([loop.from, loop.to]), loop);
      }
    }
    return {
      persona,
      steps_to_first_value: values.length ? Math.min(...values) : null,
      loops: [...loops.values()].sort(
        (a, b) => compareText(a.from, b.from) || compareText(a.to, b.to),
      ),
      stages: [...new Set(visits.map((node) => node.visit.stage))],
      basis: "proxy",
    };
  });
}
