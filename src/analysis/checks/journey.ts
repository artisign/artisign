import { familyDistances, familyGraph, viewerScreens } from "../model.js";
import { useCaseRef } from "../refs.js";
import type { Check, CheckResult, Model, VisitNode } from "../types.js";

const offCase = "journey.off_journey.use_case";
const offScreen = "journey.off_journey.screen";
const emptyStage = "journey.stage_without_use_case";
const brokenTransition = "journey.transition_without_flow";
const noEnd = "journey.no_path_to_end";
const unreachable = "journey.unreachable_visit";
const meetingPoint = "journey.unmatched_meeting_point";

function offJourneyCases({ snapshot, journeyCases }: Model): string[] {
  return snapshot.useCases
    .filter(({ id, cross_cutting }) => !journeyCases.has(id) && cross_cutting !== true)
    .map(({ id }) => id);
}

function checkOffCases(model: Model): CheckResult {
  const findings: CheckResult["findings"] = offJourneyCases(model).map((id) => ({
    check: offCase,
    severity: "hint",
    refs: [useCaseRef(id)],
    related: [],
    message: `"${id}" is on no journey and not marked cross-cutting`,
  }));
  return { findings, not_checkable: [] };
}

function checkOffScreens(model: Model): CheckResult {
  const off = new Set(offJourneyCases(model));
  const findings: CheckResult["findings"] = [];
  for (const [root, { useCases }] of model.families) {
    const cases = [...useCases];
    if (!cases.length || !cases.every((id) => off.has(id))) continue;
    findings.push({
      check: offScreen,
      severity: "hint",
      refs: [`screen:${root}`],
      related: cases.map((id) => useCaseRef(id)),
      message: `"${root}" is only used off any journey`,
    });
  }
  return { findings, not_checkable: [] };
}

/** What is wrong with the use case a visited stage names, as the end of the finding's message. */
function stageProblem(model: Model, { stage }: VisitNode): string | undefined {
  if (!stage) return "does not exist";
  if (stage.use_case === undefined) return "has no use case";
  const { use_case: id, branch } = stage;
  const cases = model.cases.filter(({ useCase }) => useCase.id === id);
  if (!cases.length) return `names "${id}", which does not exist`;
  if (branch === undefined) return undefined;
  if (cases.some(({ branches }) => branches.some((p) => p.branch!.id === branch))) return undefined;
  return `names branch "${branch}" of "${id}", which does not exist`;
}

function checkStages(model: Model): CheckResult {
  const visited = new Map<string, VisitNode[]>();
  for (const { visits } of model.journeys.journeys) {
    for (const node of visits) {
      const nodes = visited.get(node.visit.stage);
      if (nodes) nodes.push(node);
      else visited.set(node.visit.stage, [node]);
    }
  }
  const findings: CheckResult["findings"] = [];
  for (const [id, nodes] of visited) {
    const problem = stageProblem(model, nodes[0]!);
    if (problem === undefined) continue;
    findings.push({
      check: emptyStage,
      severity: "gap",
      refs: [`stage:${id}`],
      related: nodes.flatMap(({ ref, persona }) => [ref, `persona:${persona}`]),
      message: `stage "${id}" ${problem}`,
    });
  }
  return { findings, not_checkable: [] };
}

function checkTransitions(model: Model): CheckResult {
  const result: CheckResult = { findings: [], not_checkable: [] };
  if (!model.edges.length) return result;
  const graph = familyGraph(model);
  const reachable = new Map<string, Map<string, number>>();
  const unmapped = new Set<VisitNode>();
  function screensOf(node: VisitNode): { first: string; last: string } | undefined {
    const screens = viewerScreens(node.path!, node.persona);
    if (!screens && !unmapped.has(node)) {
      unmapped.add(node);
      result.not_checkable.push({
        check: brokenTransition,
        ref: node.ref,
        data_needed: `target on the steps of "${node.case!.useCase.id}"`,
      });
    }
    return screens;
  }

  for (const { visits } of model.journeys.journeys) {
    for (const node of visits) {
      for (const { to: target, kind } of node.next) {
        // A visit without a case is reported by the stage check.
        if (kind === "wait" || !node.case || !target.case) continue;
        const from = screensOf(node)?.last;
        const to = screensOf(target)?.first;
        if (from === undefined || to === undefined) continue;
        const source = model.familyOf.get(from);
        const destination = model.familyOf.get(to);
        if (source === undefined || destination === undefined) continue;
        let distances = reachable.get(source);
        if (!distances) {
          distances = familyDistances(graph, [source]);
          reachable.set(source, distances);
        }
        if (distances.has(destination)) continue;
        result.findings.push({
          check: brokenTransition,
          severity: "gap",
          refs: [node.ref, target.ref],
          related: [
            useCaseRef(node.case.useCase.id),
            useCaseRef(target.case.useCase.id),
            `screen:${from}`,
            `screen:${to}`,
            `persona:${node.persona}`,
          ],
          message: `no way from "${from}" to "${to}" between visits "${node.visit.id}" and "${target.visit.id}"`,
        });
      }
    }
  }
  return result;
}

/** All visits connected to `starts` by the given neighbours, the starts included. */
function closure(
  starts: VisitNode[],
  neighbours: (node: VisitNode) => VisitNode[],
): Set<VisitNode> {
  const seen = new Set(starts);
  for (const node of seen) {
    for (const next of neighbours(node)) seen.add(next);
  }
  return seen;
}

function checkEnds({ journeys }: Model): CheckResult {
  const findings: CheckResult["findings"] = [];
  for (const { visits } of journeys.journeys) {
    const previous = new Map<VisitNode, VisitNode[]>();
    for (const node of visits) {
      for (const { to } of node.next) {
        const sources = previous.get(to);
        if (sources) sources.push(node);
        else previous.set(to, [node]);
      }
    }
    const ending = closure(
      visits.filter((node) => node.visit.end),
      (node) => previous.get(node) ?? [],
    );
    for (const node of visits) {
      if (ending.has(node)) continue;
      findings.push({
        check: noEnd,
        severity: "gap",
        refs: [node.ref],
        related: [],
        message: `no way from "${node.visit.id}" to an end`,
      });
    }
  }
  return { findings, not_checkable: [] };
}

function checkStarts({ journeys }: Model): CheckResult {
  const findings: CheckResult["findings"] = [];
  for (const { visits } of journeys.journeys) {
    const started = closure(
      visits.filter((node) => node.visit.start),
      (node) => node.next.map(({ to }) => to),
    );
    for (const node of visits) {
      if (started.has(node)) continue;
      findings.push({
        check: unreachable,
        severity: "gap",
        refs: [node.ref],
        related: [],
        message: `"${node.visit.id}" cannot be reached from a start`,
      });
    }
  }
  return { findings, not_checkable: [] };
}

function checkMeetings({ journeys }: Model): CheckResult {
  const findings: CheckResult["findings"] = [];
  const handedOver = new Set<VisitNode>();
  for (const { from, to, meeting, conflict } of journeys.meetings) {
    if (to && meeting.kind !== "joint") handedOver.add(to);
    if (!conflict) continue;
    const problem = conflict === "missing" ? "which does not exist" : "which comes earlier";
    findings.push({
      check: meetingPoint,
      severity: "inconsistency",
      refs: [from.ref, `journey:${meeting.journey}/${meeting.visit}`],
      related: [],
      message: `"${from.visit.id}" meets "${meeting.journey}/${meeting.visit}", ${problem}`,
    });
  }
  for (const { visits } of journeys.journeys) {
    for (const node of visits) {
      if (node.visit.start !== "handoff" || handedOver.has(node)) continue;
      findings.push({
        check: meetingPoint,
        severity: "inconsistency",
        refs: [node.ref],
        related: [],
        message: `nobody hands over to "${node.visit.id}"`,
      });
    }
  }
  return { findings, not_checkable: [] };
}

export const checks: Check[] = [
  { id: offCase, level: "journeys", absence: true, run: checkOffCases },
  { id: offScreen, level: "journeys", absence: true, run: checkOffScreens },
  { id: emptyStage, level: "journeys", absence: false, run: checkStages },
  { id: brokenTransition, level: "journeys", absence: false, run: checkTransitions },
  { id: noEnd, level: "journeys", absence: false, run: checkEnds },
  { id: unreachable, level: "journeys", absence: false, run: checkStarts },
  { id: meetingPoint, level: "journeys", absence: false, run: checkMeetings },
];
