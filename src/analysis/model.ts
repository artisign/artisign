import { isDeepStrictEqual } from "node:util";
import {
  resolveUseCase,
  type EffectiveBranch,
  type EffectiveStep,
  type EffectiveUseCase,
} from "../usecases/resolve.js";
import { SYSTEM_ACTOR, type UseCase, type UseCaseStep } from "../usecases/schema.js";
import { compareText, stateRef, useCaseRef } from "./refs.js";
import { stateObjects } from "./snapshot.js";
import { normalizedNames, singular, singularCandidates, tokens } from "./tokens.js";
import type {
  CaseModel,
  CasePath,
  CrudRow,
  Family,
  JourneyGraph,
  MeetingPoint,
  Model,
  Operation,
  ScreenInfo,
  Snapshot,
  VisitNode,
} from "./types.js";

function nonOperatorsOf(snapshot: Snapshot): Set<string> {
  const nonOperators = new Set([SYSTEM_ACTOR]);
  for (const persona of snapshot.personas) {
    if (persona.kind === "agent" || persona.kind === "service") nonOperators.add(persona.id);
  }
  return nonOperators;
}

/** The subjects that are somebody rather than something: every persona and `system`. */
export function actorIds({ personas }: Snapshot): Set<string> {
  return new Set([SYSTEM_ACTOR, ...personas.map(({ id }) => id)]);
}

/** Whether the condition is met by nothing being there: equal to `false`, `0`, `null` or an empty string. */
export function asksForAbsence({ op, value }: { op?: string; value: unknown }): boolean {
  return (op === undefined || op === "eq") && (value === false || value === 0 || value === null || value === "");
}

export function groupBy<T>(items: Iterable<T>, keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function caseModel(
  useCase: EffectiveUseCase,
  nonOperators: Set<string>,
  variant?: string,
): CaseModel {
  const operates = (step: EffectiveStep): boolean => !nonOperators.has(step.actor);
  function path(steps: EffectiveStep[], branch?: EffectiveBranch): CasePath {
    let viewer = useCase.trigger?.actor ?? steps.find(operates)?.actor;
    return {
      branch,
      steps: steps.map((step) => {
        const operator = operates(step);
        if (operator) viewer = step.actor;
        return { step, operator, viewer };
      }),
    };
  }
  const main = path(useCase.steps);
  const branches = (useCase.branches ?? []).map((branch) => {
    const from = useCase.steps.findIndex((step) => step.id === branch.from);
    const rejoin = useCase.steps.findIndex((step) => step.id === branch.rejoin);
    return path(
      [
        ...useCase.steps.slice(0, from + 1),
        ...branch.steps,
        ...(rejoin < 0 ? [] : useCase.steps.slice(rejoin)),
      ],
      branch,
    );
  });
  return {
    useCase,
    variant,
    main,
    branches,
    userSteps: main.steps.filter((s) => s.operator).length,
  };
}

export function* viewerTransitions(
  path: CasePath,
): Generator<{ from: string; to: string; step: string; untargeted: string[] }> {
  /** `untargeted`: the viewer's own steps since that screen that name no target. */
  const lastByViewer = new Map<string, { screen: string; tapped: boolean; untargeted: string[] }>();
  for (const { step, viewer, operator } of path.steps) {
    if (viewer === undefined) continue;
    const previous = lastByViewer.get(viewer);
    if (previous && operator) previous.tapped = true;
    if (!step.target) {
      if (previous && operator) previous.untargeted.push(step.id);
      continue;
    }
    const to = step.target.screen;
    if (previous?.tapped && previous.screen !== to) {
      yield { from: previous.screen, to, step: step.id, untargeted: previous.untargeted };
    }
    lastByViewer.set(viewer, { screen: to, tapped: operator, untargeted: [] });
  }
}

export function viewerScreens(
  path: CasePath,
  persona: string,
): { first: string; last: string } | undefined {
  const screens = new Map<string, { first: string; last: string }>();
  for (const { step, viewer } of path.steps) {
    if (!step.target || viewer === undefined) continue;
    const { screen } = step.target;
    const seen = screens.get(viewer);
    if (seen) seen.last = screen;
    else screens.set(viewer, { first: screen, last: screen });
  }
  const preferred = screens.get(persona);
  if (preferred) return preferred;
  const firstOperator = path.steps.find((s) => s.operator)?.step.actor;
  if (firstOperator !== undefined) return screens.get(firstOperator);
}

export function screenRoots(
  screens: ScreenInfo[],
  parentOf: (screen: ScreenInfo) => string | undefined,
): Map<string, string> {
  const parents = new Map(screens.map((screen) => [screen.name, parentOf(screen)]));
  const familyOf = new Map<string, string>();
  for (const screen of screens) {
    const chain = new Set<string>();
    let name = screen.name;
    while (!familyOf.has(name) && !chain.has(name)) {
      chain.add(name);
      const parent = parents.get(name);
      if (!parent || !parents.has(parent)) {
        familyOf.set(name, name);
        break;
      }
      name = parent;
    }
    // Only the cycle participates in choosing its root, not the chain leading into it.
    const trail = [...chain];
    const root = familyOf.get(name) ?? trail.slice(trail.indexOf(name)).sort()[0]!;
    for (const member of chain) familyOf.set(member, root);
  }
  return familyOf;
}

function screenFamilies(screens: ScreenInfo[]): Pick<Model, "familyOf" | "families"> {
  const familyOf = screenRoots(screens, (screen) => screen.variant_of);
  const families = new Map<string, Family>();
  for (const screen of screens) {
    const root = familyOf.get(screen.name)!;
    const family = families.get(root) ?? { members: [], useCases: new Set<string>() };
    family.members.push(screen);
    families.set(root, family);
  }
  return { familyOf, families };
}

type FamilyGraph = Map<string, Set<string>>;

export function familyGraph({ edges, familyOf }: Model): FamilyGraph {
  const graph: FamilyGraph = new Map();
  for (const edge of edges) {
    const from = familyOf.get(edge.from_screen);
    const to = familyOf.get(edge.to_screen);
    if (from === undefined || to === undefined || from === to) continue;
    const targets = graph.get(from) ?? new Set<string>();
    targets.add(to);
    graph.set(from, targets);
  }
  return graph;
}

export function familyDistances(graph: FamilyGraph, starts: string[]): Map<string, number> {
  const depths = new Map(starts.map((root) => [root, 0]));
  // Map iteration visits newly discovered families in insertion order (breadth first).
  for (const [from, depth] of depths) {
    for (const to of graph.get(from) ?? []) {
      if (!depths.has(to)) depths.set(to, depth + 1);
    }
  }
  return depths;
}

type Entry = { screen: string; depth: number | null };

export function caseEntries(model: Model): Map<CaseModel, Entry> {
  const starts = model.snapshot.screens
    .filter((s) => s.flow_role === "start")
    .map((s) => model.familyOf.get(s.name)!);
  const depths = familyDistances(familyGraph(model), starts);
  const nonOperators = nonOperatorsOf(model.snapshot);
  const entries = new Map<CaseModel, Entry>();
  for (const item of model.cases) {
    const entry = item.main.steps.find(
      ({ step, viewer }) => step.target && viewer !== undefined && !nonOperators.has(viewer),
    );
    const screen = entry?.step.target?.screen;
    if (screen === undefined) continue;
    const root = model.familyOf.get(screen);
    if (root !== undefined) entries.set(item, { screen, depth: depths.get(root) ?? null });
  }
  return entries;
}

type StepData = NonNullable<UseCaseStep["data"]>[number];

/** No earlier state at all, or one that says the object did not exist. */
function startsFromNothing({ before }: StepData): boolean {
  return before === undefined || Object.keys(before).length === 0 || before.exists === false;
}

/** The same values on both sides change nothing. */
function changesNothing({ before, after }: StepData): boolean {
  return before !== undefined && isDeepStrictEqual(before, after);
}

/** Objects that exist beyond doubt: a world entity names them, or something in the plan creates them. Read before any step is judged. */
function clearlyCreatedObjects({ entities }: Snapshot, cases: CaseModel[]): Set<string> {
  const created = new Set<string>();
  for (const { object } of entities) if (object !== undefined) created.add(object);
  for (const { useCase } of cases) {
    const inputs = new Set(useCase.inputs.map(({ object }) => object));
    for (const { object } of useCase.outputs) if (!inputs.has(object)) created.add(object);
    for (const step of allSteps(useCase)) {
      for (const data of step.data ?? []) {
        const has = data.after !== undefined && Object.keys(data.after).length > 0;
        if (has && startsFromNothing(data) && !changesNothing(data)) created.add(data.object);
      }
    }
  }
  return created;
}

/** `clearlyCreated`: a first value (every `before` is `null`) only creates an object that nothing else creates. */
export function operationOf(data: StepData, clearlyCreated: ReadonlySet<string> = new Set()): Operation {
  const { object, before, after } = data;
  const had = before !== undefined && Object.keys(before).length > 0;
  const has = after !== undefined && Object.keys(after).length > 0;
  if (changesNothing(data)) return "read";
  if (has && startsFromNothing(data)) return "create";
  if (!had) return "read";
  if (!has) return "delete";
  const firstValue = Object.values(before).every((value) => value === null);
  return firstValue && !clearlyCreated.has(object) ? "create" : "update";
}

function indexUnknownSteps(model: Model): void {
  const vocabulary = new Set<string>();
  const byLastWord = new Map<string, { id: string; words: string[] }[]>();
  function add(id: string, name: string): void {
    const words = tokens(name);
    if (!words.length) return;
    for (const word of words) vocabulary.add(word);
    // A step can supply a singular absent from the names. Verify the whole run with its vocabulary.
    const last = words.at(-1)!;
    for (const key of [last, ...singularCandidates(last)]) {
      const entries = byLastWord.get(key) ?? [];
      entries.push({ id, words });
      byLastWord.set(key, entries);
    }
  }
  for (const id of model.crud.keys()) add(id, id);
  for (const object of model.snapshot.dataObjects) add(object.id, object.name);

  function match(text: string, ref: string, baseRef: string): void {
    const parts = tokens(text);
    const textWords = new Set(parts);
    const normalize = (word: string): string => singular(word, vocabulary, textWords);
    const run = parts.map(normalize);
    for (const [end, word] of run.entries()) {
      for (const { id, words } of byLastWord.get(word) ?? []) {
        const start = end + 1 - words.length;
        if (start < 0 || !words.every((part, i) => normalize(part) === run[start + i])) continue;
        const named = model.unknownObjects.get(ref) ?? new Set<string>();
        model.unknownObjects.set(ref, named.add(id));
        const { unknown } = model.crud.get(id)!;
        if (!unknown.has(baseRef)) unknown.add(ref);
      }
    }
  }
  for (const { useCase, variant } of model.cases) {
    for (const step of allSteps(useCase)) {
      if (step.data !== undefined) continue;
      const baseRef = `${useCaseRef(useCase.id)}/${step.id}`;
      const ref = variant === undefined ? baseRef : `${useCaseRef(useCase.id, variant)}/${step.id}`;
      match(step.id, ref, baseRef);
      match(step.action, ref, baseRef);
    }
  }
}

export function allSteps(useCase: EffectiveUseCase): EffectiveStep[] {
  return [...useCase.steps, ...(useCase.branches ?? []).flatMap((branch) => branch.steps)];
}

function indexCases(model: Model): void {
  const { snapshot, crud, producers, requirements } = model;
  const objects = stateObjects(snapshot);
  function row(id: string): CrudRow {
    let entry = crud.get(id);
    if (!entry) {
      entry = {
        create: new Set(),
        read: new Set(),
        update: new Set(),
        delete: new Set(),
        unknown: new Set(),
      };
      crud.set(id, entry);
    }
    return entry;
  }
  function produce(object: string, example: Record<string, unknown>): void {
    const properties = Object.keys(example);
    for (const prefix of [object, "*"]) {
      const names = producers.get(prefix) ?? new Set<string>();
      for (const property of properties) names.add(property);
      producers.set(prefix, names);
    }
  }
  for (const object of snapshot.dataObjects) {
    row(object.id);
    for (const field of object.fields) if (field.ref) row(field.ref);
  }
  for (const { object } of snapshot.entities) if (object !== undefined) row(object);

  for (const { useCase } of model.cases) {
    const { id, inputs, outputs } = useCase;
    const requireState = (state: NonNullable<UseCase["state"]>[number]): void => {
      const { subject, property } = state;
      const absent = asksForAbsence(state) ? ({ absent: true } as const) : {};
      requirements.push({ subject, property, object: objects.get(subject), caseId: id, ...absent });
    };
    useCase.state?.forEach(requireState);
    useCase.trigger?.state?.forEach(requireState);
    for (const branch of useCase.branches ?? []) branch.when.forEach(requireState);
    const reads = new Set(inputs.map((input) => input.object));
    for (const object of reads) row(object).read.add(id);
    for (const { object, example } of outputs) {
      row(object)[reads.has(object) ? "update" : "create"].add(id);
      produce(object, example);
    }
    for (const step of allSteps(useCase)) {
      const root = step.target && model.familyOf.get(step.target.screen);
      if (root !== undefined) model.families.get(root)!.useCases.add(id);
      for (const data of step.data ?? []) {
        row(data.object)[operationOf(data, model.clearlyCreated)].add(id);
        if (data.after) produce(data.object, data.after);
      }
    }
  }
  indexUnknownSteps(model);
}

/**
 * The direct dependencies of a case, each with what it provides or uses (data object ids and state refs): upstream cases
 * create or update what it reads, changes or deletes, or produce a state it requires; downstream is the reverse.
 */
export function dependencyIndex(
  model: Model,
): (id: string) => { upstream: Map<string, Set<string>>; downstream: Map<string, Set<string>> } {
  type Index = Map<string, Set<string>>;
  const add = (index: Index, key: string, value: string): void => {
    const known = index.get(key);
    if (known) known.add(value);
    else index.set(key, new Set([value]));
  };
  const providers: Index = new Map();
  const consumers: Index = new Map();
  const needs: Index = new Map();
  const provides: Index = new Map();
  const need = (id: string, item: string): void => {
    add(needs, id, item);
    add(consumers, item, id);
  };
  const provide = (id: string, item: string): void => {
    add(provides, id, item);
    add(providers, item, id);
  };
  for (const [object, row] of model.crud) {
    for (const id of [...row.read, ...row.update, ...row.delete]) need(id, object);
    for (const id of [...row.create, ...row.update]) provide(id, object);
  }

  const produced: { object: string; property: string; id: string }[] = [];
  for (const { useCase } of model.cases) {
    const examples = [
      ...useCase.outputs,
      ...allSteps(useCase).flatMap((step) =>
        (step.data ?? []).map(({ object, after }) => ({ object, example: after ?? {} })),
      ),
    ];
    for (const { object, example } of examples) {
      for (const property of Object.keys(example)) produced.push({ object, property, id: useCase.id });
    }
  }
  const required = model.requirements.filter((r) => r.object !== undefined);
  const names = normalizedNames([...produced, ...required].map((entry) => entry.property));
  const key = (object: string, property: string): string => JSON.stringify([object, names.get(property)]);
  // A state is listed under the smallest authored spelling among those that require it.
  const needed = new Map<string, string>();
  for (const { object, property } of required) {
    const ref = stateRef(object!, property);
    const known = needed.get(key(object!, property));
    if (known === undefined || ref < known) needed.set(key(object!, property), ref);
  }
  for (const { object, property, caseId } of required) need(caseId, needed.get(key(object!, property))!);
  for (const { object, property, id } of produced) {
    const ref = needed.get(key(object, property));
    if (ref !== undefined) provide(id, ref);
  }

  const linked = (id: string, own: Index, other: Index): Index => {
    const result: Index = new Map();
    for (const item of own.get(id) ?? []) {
      for (const peer of other.get(item) ?? []) if (peer !== id) add(result, peer, item);
    }
    return result;
  };
  return (id) => ({ upstream: linked(id, needs, providers), downstream: linked(id, provides, consumers) });
}

type OrderedNode<T> = { before: { from: T }[] };

/** Whether `to` is `from` or follows it in the precedence graph built so far. */
export function follows<T extends OrderedNode<T>>(from: T, to: T): boolean {
  // Walks backwards from `to`, because a node only knows its incoming precedence edges.
  const seen = new Set([to]);
  for (const node of seen) {
    if (node === from) return true;
    for (const edge of node.before) seen.add(edge.from);
  }
  return false;
}

export function topologicalOrder<T extends OrderedNode<T>>(nodes: T[]): T[] {
  const order: T[] = [];
  const seen = new Set<T>();
  function place(node: T): void {
    if (seen.has(node)) return;
    seen.add(node);
    for (const edge of node.before) place(edge.from);
    order.push(node);
  }
  nodes.forEach(place);
  return order;
}

export function journeyGraph(
  snapshot: Pick<Snapshot, "stages" | "journeys">,
  cases: CaseModel[],
): JourneyGraph {
  const stages = new Map(snapshot.stages.map((stage) => [stage.id, stage]));
  const caseKey = (id: string, variant?: string): string => JSON.stringify([id, variant ?? null]);
  const byKey = new Map(cases.map((item) => [caseKey(item.useCase.id, item.variant), item]));
  const nodes = new Map<string, VisitNode>();
  const journeys = [...snapshot.journeys]
    .sort((a, b) => compareText(a.id, b.id))
    .map(({ id: persona, visits }) => ({
      persona,
      visits: visits.map((visit, index) => {
        const stage = stages.get(visit.stage);
        const id = stage?.use_case;
        const item =
          id === undefined
            ? undefined
            : (byKey.get(caseKey(id, visit.variant)) ?? byKey.get(caseKey(id)));
        const path =
          stage?.branch === undefined
            ? item?.main
            : item?.branches.find((p) => p.branch!.id === stage.branch);
        const ref = `journey:${persona}/${visit.id}`;
        const node: VisitNode = {
          persona,
          ref,
          index,
          visit,
          stage,
          case: path && item,
          path,
          next: [],
          before: [],
        };
        nodes.set(ref, node);
        return node;
      }),
    }));

  for (const { persona, visits } of journeys) {
    for (const node of visits) {
      const following = visits[node.index + 1];
      // An empty `next` means the same as none (Journeys spec, amendment 1.0.2.4).
      const transitions = node.visit.next?.length
        ? node.visit.next
        : node.visit.end || !following
          ? []
          : [{ to: following.visit.id, kind: "sequence" as const }];
      for (const { to, kind } of transitions) {
        const target = nodes.get(`journey:${persona}/${to}`);
        if (!target) continue;
        node.next.push({ to: target, kind });
        // Only a loop may point back; leaving the others out keeps the graph free of cycles.
        if (kind !== "loop" && target.index > node.index) target.before.push({ from: node, kind });
      }
    }
  }

  // Meetings join one by one, so of two that contradict each other the later one is reported.
  const meetings: MeetingPoint[] = [];
  for (const from of nodes.values()) {
    for (const meeting of from.visit.meets ?? []) {
      const to = nodes.get(`journey:${meeting.journey}/${meeting.visit}`);
      const point: MeetingPoint = { from, to, meeting };
      meetings.push(point);
      if (!to) point.conflict = "missing";
      else if (meeting.kind === "joint") continue;
      else if (follows(to, from)) point.conflict = "earlier";
      else to.before.push({ from, kind: "meeting" });
    }
  }
  return { journeys, meetings, order: topologicalOrder([...nodes.values()]) };
}

export function buildModel(snapshot: Snapshot): Model {
  const nonOperators = nonOperatorsOf(snapshot);
  const cases: CaseModel[] = [];
  for (const base of snapshot.useCases) {
    cases.push(caseModel(resolveUseCase(base).use_case, nonOperators));
    for (const variant of base.variants ?? []) {
      cases.push(caseModel(resolveUseCase(base, variant).use_case, nonOperators, variant.id));
    }
  }
  const stages = new Map(snapshot.stages.map((stage) => [stage.id, stage.use_case]));
  const journeyCases = new Set<string>();
  for (const journey of snapshot.journeys) {
    for (const visit of journey.visits) {
      const id = stages.get(visit.stage);
      if (id) journeyCases.add(id);
    }
  }
  const model: Model = {
    snapshot,
    cases,
    journeyCases,
    ...screenFamilies(snapshot.screens),
    edges: snapshot.edges.filter((edge) => edge.from_screen !== edge.to_screen),
    crud: new Map(),
    requirements: [],
    clearlyCreated: clearlyCreatedObjects(snapshot, cases),
    producers: new Map(),
    unknownObjects: new Map(),
    journeys: journeyGraph(snapshot, cases),
  };
  indexCases(model);
  return model;
}
