/** `GET /api/analysis` and `GET /api/journeys`: what the preview shows, uncapped, with the titles the refs need (ADR-019 §14, C11, C22). */
import type { IncomingMessage, ServerResponse } from "node:http";
import { ownerOf, staleIds, type Finding, type Snapshot } from "../analysis/index.js";
import { analyzeReviewed, type Reviewed } from "../analysis/cache.js";
import { layoutOf } from "../analysis/layout.js";
import { journeyValidationSpecs } from "../analysis/plan.js";
import { statusOf, type ValidationSummary } from "../analysis/validation-status.js";
import type { ValidationResult } from "../usecases/journey-schema.js";
import { actorsByUseCase, cost, coverage, graph, lifecycle } from "./analysis-parts.js";
import type { Store } from "../store/index.js";
import { poolEntryWarnings } from "../tools/usecases.js";
import type { Warning } from "../tools/types.js";
import { sendJson } from "./json.js";
import { validationWarnings } from "./validation-route.js";

const parts = new Map([
  ["findings", findings],
  ["coverage", coverage],
  ["lifecycle", lifecycle],
  ["cost", cost],
  ["graph", graph],
]);

function titles({
  useCases,
  personas,
  dataObjects,
  dimensions,
  constellations,
  stages,
}: Snapshot): Record<string, string> {
  return Object.fromEntries([
    ...useCases.map((c) => [`use_case:${c.id}`, c.title]),
    ...personas.map((p) => [`persona:${p.id}`, p.name]),
    ...dataObjects.map((o) => [`data_object:${o.id}`, o.name]),
    ...constellations.map((c) => [`constellation:${c.id}`, c.name]),
    ...dimensions.map((d) => [`dimension:${d.id}`, d.name]),
    ...dimensions.flatMap((d) => d.values.map((v) => [`dimension:${d.id}/${v.id}`, v.label])),
    ...stages.map((s) => [`stage:${s.id}`, s.title]),
  ]);
}

function openByUseCase(findings: Finding[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const { refs, related } of findings) {
    for (const owner of new Set([...refs, ...related].map(ownerOf))) {
      if (!owner.startsWith("use_case:")) continue;
      const id = owner.slice("use_case:".length);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return Object.fromEntries(counts);
}

function findings({
  snapshot,
  result,
  acknowledgements: { entries },
}: Reviewed): Record<string, unknown> {
  return {
    findings: result.findings.map((finding) => {
      const accepted = entries.get(finding.id);
      return accepted
        ? {
            ...finding,
            acknowledged: { reason: accepted.reason, by: accepted.by, at: accepted.at },
          }
        : finding;
    }),
    not_checkable: result.not_checkable,
    skipped: result.skipped,
    stale_acknowledgements: staleIds(result, entries.keys()).map((id) => entries.get(id)),
    open_by_use_case: openByUseCase(result.findings.filter((finding) => !entries.has(finding.id))),
    actors: actorsByUseCase(snapshot),
  };
}

function validationOf(
  snapshot: Snapshot,
  model: Reviewed["model"],
  results: ValidationResult[],
): Record<string, ValidationSummary> {
  const recorded = new Map(results.map((entry) => [entry.id, entry]));
  return Object.fromEntries(
    [...journeyValidationSpecs(snapshot, model)].map(([ref, specs]) => {
      const { status, counts } = statusOf(specs, recorded);
      return [ref, { status, counts }];
    }),
  );
}

function journeys(
  { snapshot, model, result, acknowledgements }: Reviewed,
  results: ValidationResult[],
): Record<string, unknown> {
  const accepted = acknowledgements.entries;
  const findings: Record<string, string[]> = {};
  for (const { id, refs, related } of result.findings) {
    if (accepted.has(id)) continue;
    for (const ref of new Set([...refs, ...related])) {
      if (ref.startsWith("stage:") || (ref.startsWith("journey:") && ref.includes("/"))) {
        (findings[ref] ??= []).push(id);
      }
    }
  }
  return {
    stages: snapshot.stages,
    journeys: snapshot.journeys,
    layout: layoutOf(model.journeys),
    findings,
    cross_cutting: snapshot.useCases
      .filter((c) => c.cross_cutting)
      .map((c) => c.id)
      .sort(),
    validation: validationOf(snapshot, model, results),
  };
}

function warningsOf(
  files: string[],
  { invalid, unreadable }: Reviewed["acknowledgements"],
): Warning[] {
  const file = "usecases/acknowledgements.json";
  return [
    ...files.map((path) => ({
      kind: "invalid_file" as const,
      target: path,
      message: `${path} is not loaded`,
    })),
    ...(unreadable === undefined
      ? []
      : [
          {
            kind: "invalid_file" as const,
            target: file,
            message: `${file} is not loaded: ${unreadable}`,
          },
        ]),
    ...poolEntryWarnings(invalid),
  ];
}

export async function handleAnalysisRoute(
  req: IncomingMessage,
  res: ServerResponse,
  store: Store,
  url: URL,
): Promise<void> {
  const part = url.searchParams.get("part") ?? "findings";
  const isJourneys = url.pathname === "/api/journeys";
  const present = parts.get(part);
  if (!isJourneys && !present) {
    sendJson(res, 400, { code: "validation_failed", message: `unknown part "${part}"` });
    return;
  }
  const analysis = await analyzeReviewed(store, isJourneys || present === findings);
  const { revision, snapshot, etag } = analysis;
  if (etag !== undefined) {
    res.setHeader("etag", etag);
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }
  }
  // Only the journeys show validation results, so only they read them and report the files that are not loaded.
  const validations = isJourneys ? await store.readAllValidations() : { results: [], invalid: [] };
  sendJson(res, 200, {
    revision,
    warnings: [
      ...warningsOf(analysis.unreadable, analysis.acknowledgements),
      ...validationWarnings(validations.invalid),
    ],
    titles: titles(snapshot),
    groups: Object.fromEntries(
      snapshot.useCases.flatMap((c) => (c.group === undefined ? [] : [[c.id, c.group]])),
    ),
    ...(isJourneys ? journeys(analysis, validations.results) : present!(analysis)),
  });
}
