import { actorIds, operationOf } from "../model.js";
import { stateRef, useCaseRef } from "../refs.js";
import { stateObjects } from "../snapshot.js";
import { normalizedNames } from "../tokens.js";
import type { CasePath, Check, CheckResult, Model, VisitNode } from "../types.js";

const check = "journey.state_missing_on_path";

/** Something a visit needs: `fact` is how produced things are matched against it. */
type Item = {
  fact: string;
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
  for (const { subject, property } of states) {
    const object = objects.get(subject);
    const fact = stateFact(object ?? "*", key(property));
    const ref = stateRef(object ?? subject, property);
    const known = items.get(fact);
    if (!known || ref < known.ref) {
      items.set(fact, { fact, ref, subject: object === undefined ? subject : undefined });
    }
  }

  const created = new Set<string>();
  const earlier: [string, string][] = [];
  function need(object: string): void {
    if (created.has(object) || !model.crud.get(object)?.create.size) return;
    const fact = objectFact(object);
    // The first need counts: an input is needed before any step runs.
    if (items.has(fact)) return;
    items.set(fact, { fact, ref: `data_object:${object}`, object, earlier: [...earlier] });
  }
  for (const { object } of useCase.inputs) need(object);
  for (const { step } of path.steps) {
    for (const data of step.data ?? []) {
      if (operationOf(data) === "create") created.add(data.object);
      else need(data.object);
    }
    earlier.push(...unknownAt(node, step));
  }
  return [...items.values()];
}

function produced(node: VisitNode, key: (property: string) => string): string[] {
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
      if (operationOf(data) === "create") facts.push(objectFact(data.object));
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
  /** Unknown steps of this visit and of every visit that can lead here: `[object, step ref]`. */
  unknown: Map<string, [string, string]>;
};

/** What is there when the visit begins: sets flow through the precedence graph, no paths are enumerated. */
function incoming(node: VisitNode, out: Map<VisitNode, Reached>): Reached {
  let shared: Set<string> | undefined;
  const added: Set<string>[] = [];
  const unknown = new Map<string, [string, string]>();
  for (const { from, kind } of node.before) {
    const previous = out.get(from)!;
    for (const [id, entry] of previous.unknown) unknown.set(id, entry);
    if (kind === "merge" || kind === "meeting") added.push(previous.available);
    else {
      shared = shared
        ? new Set([...shared].filter((fact) => previous.available.has(fact)))
        : previous.available;
    }
  }
  // A start visit begins empty; only merges and meetings bring something along.
  const available = new Set(node.visit.start ? [] : shared);
  for (const facts of added) {
    for (const fact of facts) available.add(fact);
  }
  return { available, unknown };
}

/** The first predecessor without the item: the journey's own visits first, each in list order. */
function lacking(node: VisitNode, out: Map<VisitNode, Reached>, fact: string): string | undefined {
  const foreign = (other: VisitNode): number => Number(other.persona !== node.persona);
  return node.before
    .map(({ from }) => from)
    .filter((from) => !out.get(from)!.available.has(fact))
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
    for (const item of node.case ? required(model, node, objects, key, unknownAt) : []) {
      if (reached.available.has(item.fact)) continue;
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
      const predecessor = lacking(node, out, item.fact);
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
    for (const fact of produced(node, key)) available.add(fact);
    const unknown = new Map(reached.unknown);
    for (const { step } of node.path?.steps ?? []) {
      for (const entry of unknownAt(node, step)) unknown.set(JSON.stringify(entry), entry);
    }
    out.set(node, { available, unknown });
  }
  return result;
}

export const checks: Check[] = [{ id: check, level: "journeys", absence: true, run }];
