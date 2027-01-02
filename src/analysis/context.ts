/** What surrounds a use case or a screen family (ADR-019 §10, C11, C12, C20). Pure and uncapped; the tool layer cuts. */
import { allSteps, buildModel, operationOf } from "./model.js";
import { compareText, ownerOf, stateRef } from "./refs.js";
import { stateObjects } from "./snapshot.js";
import { normalizedNames } from "./tokens.js";
import type { AnalysisResult, CaseModel, CrudRow, Finding, Model, Snapshot } from "./types.js";

type Use = { id: string; branch?: string; variant?: string };
type ScreenStep = { step: string; screen: string; node?: string; branch?: string; variant?: string };

/** What a case, its variants included, touches. `needs` and `provides` hold data-object ids and state refs. */
type Footprint = {
  screens: Map<string, Set<string>>;
  objects: Set<string>;
  needs: Set<string>;
  provides: Set<string>;
};

const sorted = (values: Iterable<string>): string[] => [...values].sort(compareText);

/** Case id to footprint. State keys compare by resolved object and normalised property; values are never evaluated. */
function footprints({ cases, familyOf, snapshot }: Model): Map<string, Footprint> {
  const subjects = stateObjects(snapshot);
  const produced: { id: string; object: string; property: string }[] = [];
  const required: { id: string; object: string; property: string }[] = [];
  const result = new Map<string, Footprint>();

  for (const { useCase } of cases) {
    const { id, inputs, outputs } = useCase;
    let footprint = result.get(id);
    if (!footprint) {
      footprint = { screens: new Map(), objects: new Set(), needs: new Set(), provides: new Set() };
      result.set(id, footprint);
    }
    const { screens, objects, needs, provides } = footprint;
    const requireState = ({ subject, property }: { subject: string; property: string }): void => {
      required.push({ id, object: subjects.get(subject) ?? subject, property });
    };
    const produce = (object: string, example: Record<string, unknown>): void => {
      for (const property of Object.keys(example)) produced.push({ id, object, property });
    };

    useCase.state?.forEach(requireState);
    useCase.trigger?.state?.forEach(requireState);
    for (const branch of useCase.branches ?? []) branch.when.forEach(requireState);
    for (const { object } of inputs) {
      objects.add(object);
      needs.add(object);
    }
    for (const { object, example } of outputs) {
      objects.add(object);
      provides.add(object);
      produce(object, example);
    }
    for (const { target, data } of allSteps(useCase)) {
      if (target && familyOf.has(target.screen)) {
        const nodes = screens.get(target.screen) ?? new Set<string>();
        if (target.node !== undefined) nodes.add(target.node);
        screens.set(target.screen, nodes);
      }
      for (const entry of data ?? []) {
        objects.add(entry.object);
        const operation = operationOf(entry);
        if (operation !== "create") needs.add(entry.object);
        if (operation === "create" || operation === "update") provides.add(entry.object);
        if (entry.after) produce(entry.object, entry.after);
      }
    }
  }

  const names = normalizedNames([...produced, ...required].map(({ property }) => property));
  const key = ({ object, property }: { object: string; property: string }): string =>
    JSON.stringify([object, names.get(property)]);
  const needed = new Map<string, string>();
  // The smallest authored spelling stands for the key.
  for (const item of required) {
    const ref = stateRef(item.object, item.property);
    const known = needed.get(key(item));
    if (known === undefined || ref < known) needed.set(key(item), ref);
  }
  for (const item of required) result.get(item.id)!.needs.add(needed.get(key(item))!);
  for (const item of produced) {
    const ref = needed.get(key(item));
    if (ref !== undefined) result.get(item.id)!.provides.add(ref);
  }
  return result;
}

/** The other cases that share something with `id`, biggest overlap first, then id. */
function neighbours<K extends string>(
  all: Map<string, Footprint>,
  id: string,
  name: K,
  shared: (other: Footprint) => string[],
): ({ id: string } & Record<K, string[]>)[] {
  const rows: { id: string; values: string[] }[] = [];
  for (const [other, footprint] of all) {
    if (other === id) continue;
    const values = shared(footprint);
    if (values.length) rows.push({ id: other, values: sorted(values) });
  }
  rows.sort((a, b) => b.values.length - a.values.length || compareText(a.id, b.id));
  return rows.map((row) => ({ id: row.id, [name]: row.values }) as { id: string } & Record<K, string[]>);
}

function overlap(a: { has(value: string): boolean }, b: Iterable<string>): string[] {
  return [...b].filter((value) => a.has(value));
}

function operations(id: string, row: CrudRow | undefined): Record<string, unknown> {
  return {
    id,
    create: sorted(row?.create ?? []),
    read: sorted(row?.read ?? []),
    update: sorted(row?.update ?? []),
    delete: sorted(row?.delete ?? []),
    unknown: sorted(row?.unknown ?? []),
  };
}

function useCaseContext(model: Model, analysis: AnalysisResult, id: string): Record<string, unknown> {
  const base = model.snapshot.useCases.find((useCase) => useCase.id === id)!;
  const metrics: Record<string, unknown> = { ...analysis.metrics.use_cases.find((entry) => entry.id === id)! };
  delete metrics.id;
  const all = footprints(model);
  const own = all.get(id)!;
  const onScreen = new Map<string, string[]>();
  for (const [other, { screens }] of all) {
    if (other === id) continue;
    for (const screen of screens.keys()) {
      const ids = onScreen.get(screen) ?? [];
      ids.push(other);
      onScreen.set(screen, ids);
    }
  }
  return {
    use_case: {
      id,
      title: base.title,
      ...(base.group !== undefined ? { group: base.group } : {}),
      status: base.status,
      metrics,
    },
    related: {
      shares_screens: neighbours(all, id, "screens", (other) => overlap(own.screens, other.screens.keys())),
      shares_objects: neighbours(all, id, "objects", (other) => overlap(own.objects, other.objects)),
      upstream: neighbours(all, id, "provides", (other) => overlap(own.needs, other.provides)),
      downstream: neighbours(all, id, "uses", (other) => overlap(own.provides, other.needs)),
    },
    screens: sorted(own.screens.keys()).map((screen) => ({
      screen,
      family: model.familyOf.get(screen)!,
      nodes: sorted(own.screens.get(screen)!),
      use_cases: sorted(onScreen.get(screen) ?? []),
    })),
    data_objects: sorted(own.objects).map((object) => operations(object, model.crud.get(object))),
    findings: analysis.findings,
  };
}

/** The steps of one case on the family. A variant adds only the steps that differ from what is already listed. */
function familySteps(cases: CaseModel[], inFamily: (screen: string) => boolean): ScreenStep[] {
  const steps: ScreenStep[] = [];
  const seen = new Set<string>();
  for (const { useCase, variant } of cases) {
    const lists = [{ branch: undefined, steps: useCase.steps }, ...(useCase.branches ?? []).map((b) => ({ branch: b.id, steps: b.steps }))];
    for (const list of lists) {
      for (const { id, target } of list.steps) {
        if (!target || !inFamily(target.screen)) continue;
        const key = JSON.stringify([id, target.screen, target.node, list.branch]);
        if (seen.has(key)) continue;
        seen.add(key);
        steps.push({
          step: id,
          screen: target.screen,
          ...(target.node !== undefined ? { node: target.node } : {}),
          ...(list.branch !== undefined ? { branch: list.branch } : {}),
          ...(variant !== undefined ? { variant } : {}),
        });
      }
    }
  }
  return steps;
}

/** One row per screen on the other side of the family's border, with the distinct trigger nodes. */
function flows(model: Model, inFamily: (screen: string) => boolean): Record<"in" | "out", unknown[]> {
  const rows = { in: new Map<string, Set<string>>(), out: new Map<string, Set<string>>() };
  for (const { from_screen, from_node, to_screen } of model.edges) {
    const incoming = inFamily(to_screen);
    if (incoming === inFamily(from_screen)) continue;
    const other = incoming ? from_screen : to_screen;
    const triggers = rows[incoming ? "in" : "out"];
    const nodes = triggers.get(other) ?? new Set<string>();
    nodes.add(from_node ? `${from_screen}.${from_node}` : from_screen);
    triggers.set(other, nodes);
  }
  const list = (map: Map<string, Set<string>>): unknown[] =>
    sorted(map.keys()).map((screen) => ({ screen, triggers: sorted(map.get(screen)!) }));
  return { in: list(rows.in), out: list(rows.out) };
}

function missingEdges(findings: Finding[], inFamily: (screen: string) => boolean): unknown[] {
  const rows: { from: string; to: string; use_cases: string[] }[] = [];
  for (const { check, refs, related } of findings) {
    if (check !== "flow.missing_edge") continue;
    const [from, to] = refs.map((ref) => ref.slice("screen:".length)) as [string, string];
    if (!inFamily(from) && !inFamily(to)) continue;
    // `related` holds step refs (C12); this list names the cases.
    const ids = related.map((ref) => ownerOf(ref).slice("use_case:".length));
    rows.push({ from, to, use_cases: sorted(new Set(ids)) });
  }
  return rows.sort((a, b) => compareText(a.from, b.from) || compareText(a.to, b.to));
}

function screenContext(model: Model, analysis: AnalysisResult, name: string): Record<string, unknown> {
  const family = model.familyOf.get(name)!;
  const inFamily = (screen: string): boolean => model.familyOf.get(screen) === family;
  const members = [...model.families.get(family)!.members].sort((a, b) => compareText(a.name, b.name));
  const flowRole = members.find((s) => s.name === name)?.flow_role ?? members.find((s) => s.flow_role)?.flow_role;

  const byCase = new Map<string, CaseModel[]>();
  for (const item of model.cases) {
    const list = byCase.get(item.useCase.id) ?? [];
    list.push(item);
    byCase.set(item.useCase.id, list);
  }
  const titles = new Map(model.snapshot.useCases.map((base) => [base.id, base.title]));
  const uses = new Map<string, Map<string, Use>>();
  const useCases: unknown[] = [];
  for (const id of sorted(byCase.keys())) {
    const steps = familySteps(byCase.get(id)!, inFamily);
    if (!steps.length) continue;
    useCases.push({ id, title: titles.get(id)!, steps });
    for (const { screen, branch, variant } of steps) {
      const onScreen = uses.get(screen) ?? new Map<string, Use>();
      onScreen.set(JSON.stringify([id, variant ?? "", branch ?? ""]), {
        id,
        ...(branch !== undefined ? { branch } : {}),
        ...(variant !== undefined ? { variant } : {}),
      });
      uses.set(screen, onScreen);
    }
  }

  return {
    screen: { name, family, ...(flowRole ? { flow_role: flowRole } : {}) },
    use_cases: useCases,
    flows: flows(model, inFamily),
    missing_edges: missingEdges(analysis.findings, inFamily),
    variants: members
      .filter((member) => member.name !== family)
      .map((member) => {
        const onScreen = uses.get(member.name) ?? new Map<string, Use>();
        return {
          screen: member.name,
          kind: member.variant_kind,
          use_cases: sorted(onScreen.keys()).map((key) => onScreen.get(key)!),
        };
      }),
    findings: analysis.findings,
  };
}

/**
 * `scope` is `use_case:<id>` or `screen:<name>` and names something that exists; `analysis.findings` are the open findings
 * that belong to it.
 */
export function contextOf(snapshot: Snapshot, analysis: AnalysisResult, scope: string): Record<string, unknown> {
  const model = buildModel(snapshot);
  const id = scope.slice(scope.indexOf(":") + 1);
  return scope.startsWith("screen:") ? screenContext(model, analysis, id) : useCaseContext(model, analysis, id);
}
