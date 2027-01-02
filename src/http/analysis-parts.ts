import type { Reviewed } from "../analysis/cache.js";
import { dimensionCoverage } from "../analysis/checks/coverage.js";
import {
  FREQUENCY_FACTORS,
  FREQUENT_STEP_LIMIT,
  compareText,
  useCaseRef,
  type Snapshot,
} from "../analysis/index.js";
import { allSteps } from "../analysis/model.js";
import { personasOf } from "../usecases/query.js";

function byId(a: { id: string }, b: { id: string }): number {
  return compareText(a.id, b.id);
}

/** `{use-case id: persona ids}`, sorted; a case without a persona is left out. */
export function actorsByUseCase({ useCases }: Snapshot): Record<string, string[]> {
  return Object.fromEntries(
    useCases.flatMap((base) => {
      const ids = [...personasOf(base)].sort();
      return ids.length === 0 ? [] : [[base.id, ids]];
    }),
  );
}

export function coverage({ snapshot, model }: Reviewed): Record<string, unknown> {
  const cases = new Map(snapshot.personas.map(({ id }) => [id, new Array<string>()]));
  for (const [caseId, ids] of Object.entries(actorsByUseCase(snapshot))) {
    for (const id of ids) cases.get(id)?.push(caseId);
  }
  const personas = snapshot.personas.map(({ id, generated }) => ({
    id,
    generated: generated ?? false,
    use_cases: cases.get(id)!.sort(),
  }));
  const dimensions = Array.from(
    dimensionCoverage(model),
    ({ dimension, scope, explicit, anyValue }) => ({
      id: dimension.id,
      scope,
      values: dimension.values
        .map(({ id }) => {
          const covered = explicit.get(id);
          return {
            id,
            use_cases: [...(covered ?? [])].sort(),
            any: anyValue.filter((caseId) => !covered?.has(caseId)).sort(),
          };
        })
        .sort(byId),
    }),
  );
  return { personas: personas.sort(byId), dimensions: dimensions.sort(byId) };
}

export function lifecycle({ model }: Reviewed): Record<string, unknown> {
  const data_objects = Array.from(model.crud, ([id, row]) => ({
    id,
    create: [...row.create].sort(),
    read: [...row.read].sort(),
    update: [...row.update].sort(),
    delete: [...row.delete].sort(),
    unknown: [...row.unknown].sort(),
  }));
  return { data_objects: data_objects.sort(byId) };
}

export function cost({ snapshot, result }: Reviewed): Record<string, unknown> {
  return {
    metrics: result.metrics,
    frequency: Object.fromEntries(
      snapshot.useCases.flatMap(({ id, frequency }) => (frequency ? [[id, frequency]] : [])),
    ),
    limits: { frequent_steps: FREQUENT_STEP_LIMIT },
    factors: FREQUENCY_FACTORS,
  };
}

type Link = { from: string; to: string; kind: "uses" | "flow" | "provides"; items: Set<string> };

export function graph({ snapshot, model }: Reviewed): Record<string, unknown> {
  const nodes = [
    ...snapshot.useCases.map(({ id, title }) => ({ ref: useCaseRef(id), title })),
    ...Array.from(model.families.keys(), (title) => ({ ref: `screen:${title}`, title })),
  ].sort((a, b) => compareText(a.ref, b.ref));

  const links = new Map<string, Link>();
  function add(kind: Link["kind"], from: string, to: string, item: string): void {
    if (from === to) return;
    const key = JSON.stringify([kind, from, to]);
    let link = links.get(key);
    if (!link) {
      link = { from, to, kind, items: new Set() };
      links.set(key, link);
    }
    link.items.add(item);
  }

  for (const { useCase } of model.cases) {
    for (const { id, target } of allSteps(useCase)) {
      const family = target && model.familyOf.get(target.screen);
      if (family !== undefined) add("uses", useCaseRef(useCase.id), `screen:${family}`, id);
    }
  }
  for (const { from_screen, from_node, event, to_screen } of model.edges) {
    const from = model.familyOf.get(from_screen);
    const to = model.familyOf.get(to_screen);
    if (from !== undefined && to !== undefined) {
      add("flow", `screen:${from}`, `screen:${to}`, JSON.stringify([from_screen, from_node, event, to_screen]));
    }
  }
  for (const [object, row] of model.crud) {
    const readers = new Set([...row.read, ...row.update, ...row.delete]);
    for (const provider of new Set([...row.create, ...row.update])) {
      for (const reader of readers)
        add("provides", useCaseRef(provider), useCaseRef(reader), object);
    }
  }
  const edges = [...links.values()]
    .sort(
      (a, b) =>
        compareText(a.from, b.from) || compareText(a.to, b.to) || compareText(a.kind, b.kind),
    )
    .map(({ items, ...edge }) =>
      edge.kind === "provides"
        ? { ...edge, objects: [...items].sort() }
        : { ...edge, count: items.size },
    );
  // Which family a variant screen belongs to: a finding names the screen, the graph draws its family.
  const families = Object.fromEntries(
    [...model.familyOf]
      .filter(([screen, family]) => screen !== family)
      .sort(([a], [b]) => compareText(a, b))
      .map(([screen, family]) => [`screen:${screen}`, `screen:${family}`]),
  );
  return { nodes, edges, families };
}
