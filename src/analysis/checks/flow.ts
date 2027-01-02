import { allSteps, caseEntries, familyDistances, familyGraph, screenRoots, viewerTransitions } from "../model.js";
import { useCaseRef } from "../refs.js";
import type { Check, CheckResult, Model } from "../types.js";

const missingEdge = "flow.missing_edge";
const unreachable = "flow.unreachable";
const deadEnd = "flow.dead_end";

/** Whether any chain of flows leads from one screen to another; each source screen is walked once. */
function routes(edges: Model["edges"], nodeOf: (screen: string) => string): (from: string, to: string) => boolean {
  const next = new Map<string, Set<string>>();
  for (const edge of edges) {
    const from = nodeOf(edge.from_screen);
    const targets = next.get(from) ?? new Set<string>();
    targets.add(nodeOf(edge.to_screen));
    next.set(from, targets);
  }
  const walked = new Map<string, Map<string, number>>();
  return (from, to) => {
    const source = nodeOf(from);
    let reached = walked.get(source);
    if (!reached) {
      reached = familyDistances(next, [source]);
      walked.set(source, reached);
    }
    return reached.has(nodeOf(to));
  };
}

function checkEdges(model: Model): CheckResult {
  const graph = familyGraph(model);
  const states = new Set(
    model.snapshot.screens.filter((s) => s.variant_kind === "state").map((s) => s.name),
  );
  const roots = screenRoots(model.snapshot.screens, (s) =>
    states.has(s.name) ? s.variant_of : undefined,
  );
  const pair = (from: string, to: string): string => JSON.stringify([from, to]);
  const edgePair = (from: string, to: string): string => pair(roots.get(from) ?? from, roots.get(to) ?? to);
  const direct = new Set(model.edges.map((e) => edgePair(e.from_screen, e.to_screen)));
  const missing = new Map<
    string,
    { from: string; to: string; cases: Set<string>; steps: Set<string> }
  >();
  const reachable = routes(model.edges, (screen) => roots.get(screen) ?? screen);
  const notCheckable = new Map<string, CheckResult["not_checkable"][number]>();
  const baseSkipped = new Set<string>();
  const basePairs = new Set<string>();
  for (const { useCase, variant, main, branches } of model.cases) {
    if (variant === undefined) {
      basePairs.clear();
      baseSkipped.clear();
    }
    for (const path of [main, ...branches]) {
      for (const { from, to, step, untargeted } of viewerTransitions(path)) {
        if (direct.has(edgePair(from, to))) continue;
        // A step without a target may be the way there, but only when there is a way at all.
        const skipped = untargeted[0];
        const within = model.familyOf.get(from) === model.familyOf.get(to) && (states.has(from) || states.has(to));
        if (skipped !== undefined && !within && reachable(from, to)) {
          if (variant !== undefined && baseSkipped.has(skipped)) continue;
          if (variant === undefined) baseSkipped.add(skipped);
          const ref = `${useCaseRef(useCase.id, variant)}/${skipped}`;
          notCheckable.set(ref, { check: missingEdge, ref, data_needed: "target on the step" });
          continue;
        }
        const key = pair(from, to);
        if (variant !== undefined && basePairs.has(key)) continue;
        if (variant === undefined) basePairs.add(key);
        const need = missing.get(key) ?? {
          from,
          to,
          cases: new Set<string>(),
          steps: new Set<string>(),
        };
        need.cases.add(useCase.id);
        need.steps.add(`${useCaseRef(useCase.id, variant)}/${step}`);
        missing.set(key, need);
      }
    }
  }

  const findings: CheckResult["findings"] = [];
  for (const { from, to, cases, steps } of missing.values()) {
    const source = model.familyOf.get(from);
    const target = model.familyOf.get(to);
    if (source === undefined || target === undefined) continue;
    const same = source === target;
    if (same && (states.has(from) || states.has(to))) continue;
    const viaVariants = graph.get(source)?.has(target);
    findings.push({
      check: missingEdge,
      severity: same || viaVariants ? "hint" : "gap",
      refs: [`screen:${from}`, `screen:${to}`],
      related: [...steps],
      message: same
        ? `no flow from "${from}" to "${to}" inside one screen family`
        : viaVariants
          ? `the flow from "${from}" to "${to}" exists only between variants`
          : `no flow from "${from}" to "${to}", needed by ${cases.size} use case(s)`,
    });
  }
  return { findings, not_checkable: [...notCheckable.values()] };
}

function checkReachability(model: Model): CheckResult {
  const result: CheckResult = { findings: [], not_checkable: [] };
  if (!model.snapshot.screens.some((s) => s.flow_role === "start")) {
    result.not_checkable.push({
      check: unreachable,
      ref: "project",
      data_needed: 'flow_role "start" on at least one screen',
    });
    return result;
  }
  const missing = new Map<string, Set<string>>();
  for (const [{ useCase }, { screen, depth }] of caseEntries(model)) {
    if (depth !== null) continue;
    const cases = missing.get(screen) ?? new Set<string>();
    cases.add(useCaseRef(useCase.id));
    missing.set(screen, cases);
  }
  for (const [screen, cases] of missing) {
    result.findings.push({
      check: unreachable,
      severity: "gap",
      refs: [`screen:${screen}`],
      related: [...cases],
      message: `"${screen}" starts ${cases.size} use case(s) but cannot be reached from a start screen`,
    });
  }
  return result;
}

/** Per family the steps that target it; a variant's step only when its base case does not have it (C26). */
function targetingSteps({ cases, familyOf }: Model): Map<string, string[]> {
  const steps = new Map<string, string[]>();
  const baseSteps = new Set<string>();
  for (const { useCase, variant } of cases) {
    if (variant === undefined) baseSteps.clear();
    for (const { id, target } of allSteps(useCase)) {
      const root = target && familyOf.get(target.screen);
      if (root === undefined) continue;
      const key = JSON.stringify([root, id]);
      if (variant === undefined) baseSteps.add(key);
      else if (baseSteps.has(key)) continue;
      const refs = steps.get(root) ?? [];
      refs.push(`${useCaseRef(useCase.id, variant)}/${id}`);
      steps.set(root, refs);
    }
  }
  return steps;
}

function checkDeadEnds(model: Model): CheckResult {
  const graph = familyGraph(model);
  const incoming = new Set<string>();
  for (const targets of graph.values()) {
    for (const target of targets) incoming.add(target);
  }
  const steps = targetingSteps(model);
  const findings: CheckResult["findings"] = [];
  for (const [root, { members, useCases }] of model.families) {
    if (graph.has(root) || members.some((s) => s.flow_role === "terminal")) continue;
    if (!useCases.size && !incoming.has(root)) continue;
    findings.push({
      check: deadEnd,
      severity: "gap",
      refs: [`screen:${root}`],
      related: steps.get(root) ?? [],
      message: `"${root}" has no way out and is not marked terminal`,
    });
  }
  return { findings, not_checkable: [] };
}

export const checks: Check[] = [
  { id: missingEdge, level: "flows", absence: false, run: checkEdges },
  { id: unreachable, level: "flows", absence: true, run: checkReachability },
  { id: deadEnd, level: "flows", absence: true, run: checkDeadEnds },
];
