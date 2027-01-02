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
  for (const state of states) {
    if (asksForAbsence(state)) continue;
    const { subject, property } = state;
    const object = objects.get(subject);
    const fact = stateFact(object ?? "*", key(property));
    const ref = stateRef(object ?? subject, property);
    const held = object === undefined ? `subject:${subject}.${key(property)}` : fact;
    const known = items.get(held);
    if (!known || ref < known.ref) {
      items.set(held, { fact, held, ref, subject: object === undefined ? subject : undefined });
    }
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
  function states(object: string, example: Record<string, unknown>): void {
    for (const property of Object.keys(example)) {
      facts.push(stateFact(object, key(property)), stateFact("*", key(property)));
    }
  }
  for (const { step } of steps) {
    for (const data of step.data ?? []) {
      if (operationOf(data, model.clearlyCreated) === "create") facts.push(objectFact(data.object));
      if (data.after) states(data.object, data.after);
    }
  }
  // Outputs exist once the path has passed the last main step.
  const last = useCase.steps.at(-1);
  if (!branch || !last || steps.some(({ step }) => step === last)) {
    const inputs = new Set(useCase.inputs.map(({ object }) => object));
    for (const { object, example } of useCase.outputs) {
      if (!inputs.has(object)) facts.push(objectFact(object));
      states(object, example);
    }
  }
  return facts;
}

type UnknownAt = (node: VisitNode, step: CasePath["steps"][number]["step"]) => [string, string][];

/** The objects a step of the visit's path names without carrying data: `[object, step ref]`. */
function unknownSteps(model: Model): UnknownAt {
  const byStep = new Map<string, string[]>();
  for (const [object, { unknown }] of model.crud) {
    for (const ref of unknown) {
      const objects = byStep.get(ref);
      if (objects) objects.push(object);
      else byStep.set(ref, [object]);
    }
  }
  return (node, step) => {
    if (step.data !== undefined) return [];
    const { useCase, variant } = node.case!;
    const own = `${useCaseRef(useCase.id, variant)}/${step.id}`;
    const ref = byStep.has(own) ? own : `${useCaseRef(useCase.id)}/${step.id}`;
    return (byStep.get(ref) ?? []).map((object) => [object, ref]);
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

/** What is there when the visit begins: sets flow through the precedence graph, no paths are enumerated. */
function incoming(node: VisitNode, out: Map<VisitNode, Reached>): Reached {
  let shared: Set<string> | undefined;
  let sharedOrAssumed: Set<string> | undefined;
  const added: Set<string>[] = [];
  const addedAssumed: Set<string>[] = [];
  const unknown = new Map<string, [string, string]>();
  for (const { from, kind } of node.before) {
    const previous = out.get(from)!;
    for (const [id, entry] of previous.unknown) unknown.set(id, entry);
    // Nothing assumed is ever handed to another persona.
    const own = from.persona === node.persona;
    if (kind === "merge" || kind === "meeting") {
      added.push(previous.available);
      if (own) addedAssumed.push(previous.assumed);
    } else {
      shared = intersect(shared, previous.available);
      sharedOrAssumed = intersect(sharedOrAssumed, new Set([...previous.available, ...previous.assumed]));
    }
  }
  // A start visit begins empty; only merges and meetings bring something along.
  const available = new Set(node.visit.start ? [] : shared);
  for (const facts of added) {
    for (const fact of facts) available.add(fact);
  }
  const assumed = new Set(node.visit.start ? [] : sharedOrAssumed);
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
