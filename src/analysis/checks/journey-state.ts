import { actorIds, asksForAbsence, operationOf } from "../model.js";
import { stateRef, useCaseRef } from "../refs.js";
import { stateObjects } from "../snapshot.js";
import { normalizedNames } from "../tokens.js";
import type { CasePath, Check, CheckResult, Model, VisitNode } from "../types.js";

const check = "journey.state_missing_on_path";

/** Something a visit needs: `fact` is how produced things are matched against it. */
type Item = {
  fact: string;
  /** What is taken as there after it was required: the fact, or per subject when the subject has no data object. */
  held: string;
  ref: string;
  object?: string;
  subject?: string;
  /** Steps of the visit's own case before the one that needs the item: `[object, step ref]`. */
  earlier?: [string, string][];
};

const objectFact = (object: string): string => `object:${object}`;
const stateFact = (object: string, property: string): string => `state:${object}.${property}`;

/** What writing `example` on `object` makes available as state, also for a subject without an object. */
const stateFacts = (
  object: string,
  example: Record<string, unknown>,
  key: (property: string) => string,
): string[] =>
  Object.keys(example).flatMap((property) => [
    stateFact(object, key(property)),
    stateFact("*", key(property)),
  ]);

function propertyKeys(model: Model): (property: string) => string {
  const names = normalizedNames([
    ...(model.producers.get("*") ?? []),
    ...model.requirements.map((r) => r.property),
  ]);
  return (property) => names.get(property)!.join(" ");
}

function required(
  model: Model,
  node: VisitNode,
  objects: Map<string, string>,
  key: (property: string) => string,
  unknownAt: UnknownAt,
): Item[] {
  const { useCase } = node.case!;
  const path = node.path!;
  const items = new Map<string, Item>();

  const states = [
    ...(useCase.state ?? []),
    ...(useCase.trigger?.state ?? []),
    ...(path.branch?.when ?? []),
  ];
  // A branch condition is needed where the branch leaves: the main steps up to there may meet it or be unknown for it.
  const from = useCase.steps.findIndex((step) => step.id === path.branch?.from);
  const mainSteps = path.steps.slice(0, from + 1);
  const beforeBranch = mainSteps.flatMap(({ step }) => unknownAt(node, step));
  const metOnTheWay = new Set(
    mainSteps.flatMap(({ step }) =>
      (step.data ?? []).flatMap(({ object, after }) => stateFacts(object, after ?? {}, key)),
    ),
  );
  const firstCondition = states.length - (path.branch?.when.length ?? 0);
  for (const [index, state] of states.entries()) {
    if (asksForAbsence(state)) continue;
    const { subject, property } = state;
    const object = objects.get(subject);
    const name = key(property);
    const fact = stateFact(object ?? "*", name);
    if (index >= firstCondition && metOnTheWay.has(fact)) continue;
    const ref = stateRef(object ?? subject, property);
    // One item per `held` key; `*` only matches producers.
    const held = object === undefined ? `subject:${subject}.${name}` : fact;
    const known = items.get(held);
    if (known && ref >= known.ref) continue;
    items.set(held, {
      fact,
      held,
      ref,
      object,
      subject: object === undefined ? subject : undefined,
      earlier: known ? known.earlier : index < firstCondition ? [] : beforeBranch,
    });
  }

  const created = new Set<string>();
  // An input is not required when the path creates it before anything else happens to it.
  const waived = new Set<string>();
  const touched = new Set<string>();
  for (const { step } of path.steps) {
    for (const data of step.data ?? []) {
      if (!touched.has(data.object) && operationOf(data, model.clearlyCreated) === "create") waived.add(data.object);
      touched.add(data.object);
    }
  }
  const earlier: [string, string][] = [];
  function need(object: string): void {
    if (created.has(object) || !model.crud.get(object)?.create.size) return;
    const fact = objectFact(object);
    // The first need counts: an input is needed before any step runs.
    if (items.has(fact)) return;
    items.set(fact, { fact, held: fact, ref: `data_object:${object}`, object, earlier: [...earlier] });
  }
  for (const { object } of useCase.inputs) if (!waived.has(object)) need(object);
  for (const { step } of path.steps) {
    for (const data of step.data ?? []) {
      if (operationOf(data, model.clearlyCreated) === "create") created.add(data.object);
      else need(data.object);
    }
    earlier.push(...unknownAt(node, step));
  }
  return [...items.values()];
}

function produced(model: Model, node: VisitNode, key: (property: string) => string): string[] {
  if (!node.case) return [];
  const { useCase } = node.case;
  const { steps, branch } = node.path!;
  const facts: string[] = [];
  for (const { step } of steps) {
    for (const data of step.data ?? []) {
      if (operationOf(data, model.clearlyCreated) === "create") facts.push(objectFact(data.object));
      if (data.after) facts.push(...stateFacts(data.object, data.after, key));
    }
  }
  // Outputs exist once the path has passed the last main step.
  const last = useCase.steps.at(-1);
  if (!branch || !last || steps.some(({ step }) => step === last)) {
    const inputs = new Set(useCase.inputs.map(({ object }) => object));
    for (const { object, example } of useCase.outputs) {
      if (!inputs.has(object)) facts.push(objectFact(object));
      facts.push(...stateFacts(object, example, key));
    }
  }
  return facts;
}

/** The data objects of the entities in each constellation, by constellation id: they exist where a case starts in it (C45.1). */
function constellationObjects({ entities, constellations }: Model["snapshot"]): Map<string, string[]> {
  const objects = new Map(entities.flatMap(({ id, object }) => (object === undefined ? [] : [[id, object]])));
  return new Map(
    constellations.map(({ id, relationships }) => [
      id,
      relationships.flatMap(({ from, to }) => [from, to].flatMap((end) => objects.get(end) ?? [])),
    ]),
  );
}

type UnknownAt = (node: VisitNode, step: CasePath["steps"][number]["step"]) => [string, string][];

/** The objects a step of the visit's path names without carrying data: `[object, step ref]`. */
function unknownSteps({ unknownObjects }: Model): UnknownAt {
  return (node, step) => {
    const { useCase, variant } = node.case!;
    const own = `${useCaseRef(useCase.id, variant)}/${step.id}`;
    // A step the variant leaves as it is goes by its base ref.
    const ref = step.change === undefined ? `${useCaseRef(useCase.id)}/${step.id}` : own;
    return [...(unknownObjects.get(own) ?? [])].map((object) => [object, ref]);
  };
}

type Reached = {
  available: Set<string>;
  /** What an earlier visit of the same journey required: reported there, so taken as there from then on. */
  assumed: Set<string>;
  /** Unknown steps of this visit and of every visit that can lead here: `[object, step ref]`. */
  unknown: Map<string, [string, string]>;
};

function intersect(known: Set<string> | undefined, next: Set<string>): Set<string> {
  return known ? new Set([...known].filter((fact) => next.has(fact))) : next;
}

/**
 * What each way here either produces or assumes. A subject without a data object is assumed as `subject:<subject>.<name>`
 * and produced as `state:*.<name>`, so each way is asked for both.
 */
function onEveryWay(ways: Reached[]): Set<string> {
  const keys = new Set(ways.flatMap(({ assumed }) => [...assumed]));
  const covers = ({ available, assumed }: Reached, key: string): boolean =>
    assumed.has(key) ||
    available.has(key) ||
    (key.startsWith("subject:") && available.has(stateFact("*", key.slice(key.lastIndexOf(".") + 1))));
  return new Set([...keys].filter((key) => ways.every((way) => covers(way, key))));
}

/** What is there when the visit begins: sets flow through the precedence graph, no paths are enumerated. */
function incoming(node: VisitNode, out: Map<VisitNode, Reached>): Reached {
  let shared: Set<string> | undefined;
  const ways: Reached[] = [];
  const added: Set<string>[] = [];
  const addedAssumed: Set<string>[] = [];
  const unknown = new Map<string, [string, string]>();
  for (const { from, kind } of node.before) {
    const previous = out.get(from)!;
    const joins = kind === "merge" || kind === "meeting";
    // A start visit begins empty, so ordinary transitions bring it no unknown steps either.
    if (joins || !node.visit.start) {
      for (const [id, entry] of previous.unknown) unknown.set(id, entry);
    }
    // Nothing assumed is ever handed to another persona.
    const own = from.persona === node.persona;
    if (joins) {
      added.push(previous.available);
      if (own) addedAssumed.push(previous.assumed);
    } else {
      shared = intersect(shared, previous.available);
      ways.push(previous);
    }
  }
  // A start visit begins empty; only merges and meetings bring something along.
  const available = new Set(node.visit.start ? [] : shared);
  for (const facts of added) {
    for (const fact of facts) available.add(fact);
  }
  const assumed = new Set(node.visit.start ? [] : onEveryWay(ways));
  for (const facts of addedAssumed) {
    for (const fact of facts) assumed.add(fact);
  }
  return { available, assumed, unknown };
}

/** The first predecessor without the item: the journey's own visits first, each in list order. */
function lacking(node: VisitNode, out: Map<VisitNode, Reached>, { fact, held }: Item): string | undefined {
  const foreign = (other: VisitNode): number => Number(other.persona !== node.persona);
  return node.before
    .map(({ from }) => from)
    .filter((from) => {
      const { available, assumed } = out.get(from)!;
      return !available.has(fact) && !(from.persona === node.persona && assumed.has(held));
    })
    .sort(
      (a, b) =>
        foreign(a) - foreign(b) ||
        (a.persona === b.persona ? a.index - b.index : a.persona < b.persona ? -1 : 1),
    )[0]?.visit.id;
}

function run(model: Model): CheckResult {
  const result: CheckResult = { findings: [], not_checkable: [] };
  if (!model.journeys.order.length) return result;
  const key = propertyKeys(model);
  const objects = stateObjects(model.snapshot);
  const anyProducer = new Set([...(model.producers.get("*") ?? [])].map(key));
  const unknownAt = unknownSteps(model);
  const actors = actorIds(model.snapshot);
  const held = constellationObjects(model.snapshot);
  const reported = new Set<string>();
  function notCheckable(ref: string, data_needed: string): void {
    const id = JSON.stringify([ref, data_needed]);
    if (reported.has(id)) return;
    reported.add(id);
    result.not_checkable.push({ check, ref, data_needed });
  }

  const out = new Map<VisitNode, Reached>();
  for (const node of model.journeys.order) {
    const reached = incoming(node, out);
    // The case's constellations are those of its variant.
    for (const id of node.case?.useCase.constellations ?? []) {
      for (const object of held.get(id) ?? []) reached.available.add(objectFact(object));
    }
    const needed = node.case ? required(model, node, objects, key, unknownAt) : [];
    for (const item of needed) {
      if (reached.available.has(item.fact) || reached.assumed.has(item.held)) continue;
      // Whoever starts here alone brings the state they are in; the data they work with is still required.
      if (node.visit.start === "self" && item.fact.startsWith("state:")) continue;
      if (item.subject !== undefined && !anyProducer.has(item.fact.slice("state:*.".length))) {
        // Neither a persona nor the system can name a data object, so there is nothing to advise.
        if (!actors.has(item.subject)) notCheckable(node.ref, `an entity with "object" for "${item.subject}"`);
        continue;
      }
      const unknown = [...reached.unknown.values(), ...(item.earlier ?? [])].filter(
        ([object]) => object === item.object,
      );
      if (unknown.length) {
        for (const [object, step] of unknown) {
          notCheckable(step, `data (before/after) for "${object}"`);
        }
        continue;
      }
      const predecessor = lacking(node, out, item);
      result.findings.push({
        check,
        severity: "hint",
        refs: [node.ref, item.ref],
        related: [useCaseRef(node.case!.useCase.id), `persona:${node.persona}`],
        message: `"${node.visit.id}" needs "${item.ref}", ${
          predecessor === undefined
            ? "which no earlier visit provides"
            : `which is not there when coming from "${predecessor}"`
        }`,
      });
    }
    const available = new Set(reached.available);
    for (const fact of produced(model, node, key)) available.add(fact);
    const assumed = new Set([...reached.assumed, ...needed.map((item) => item.held)]);
    const unknown = new Map(reached.unknown);
    for (const { step } of node.path?.steps ?? []) {
      for (const entry of unknownAt(node, step)) unknown.set(JSON.stringify(entry), entry);
    }
    out.set(node, { available, assumed, unknown });
  }
  return result;
}

export const checks: Check[] = [{ id: check, level: "journeys", absence: true, run }];
