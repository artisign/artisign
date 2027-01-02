import type { IncomingMessage, ServerResponse } from "node:http";
import { compareText, ownerOf, type Finding, type Snapshot } from "../analysis/index.js";
import { analyzeStoreTagged, type TaggedAnalysis } from "../analysis/cache.js";
import { completedChecks } from "../analysis/engine.js";
import { layoutOf } from "../analysis/layout.js";
import { actorsByUseCase, cost, coverage, graph, lifecycle } from "./analysis-parts.js";
import type { Store } from "../store/index.js";
import { sendJson } from "./json.js";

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
  stages,
}: Snapshot): Record<string, string> {
  return Object.fromEntries([
    ...useCases.map((c) => [`use_case:${c.id}`, c.title]),
    ...personas.map((p) => [`persona:${p.id}`, p.name]),
    ...dataObjects.map((o) => [`data_object:${o.id}`, o.name]),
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

function findings({ snapshot, result, acknowledgements }: TaggedAnalysis): Record<string, unknown> {
  const remaining = new Map(acknowledgements.map((entry) => [entry.id, entry]));
  const open: Finding[] = [];
  const marked = result.findings.map((finding) => {
    const entry = remaining.get(finding.id);
    if (!entry) {
      open.push(finding);
      return finding;
    }
    remaining.delete(finding.id);
    const { reason, by, at } = entry;
    return { ...finding, acknowledged: { reason, by, at } };
  });
  const completed = completedChecks(result);
  return {
    findings: marked,
    not_checkable: result.not_checkable,
    skipped: result.skipped,
    stale_acknowledgements: [...remaining.values()]
      .filter(({ id }) => completed.has(id.split("|", 1)[0]!))
      .sort((a, b) => compareText(a.id, b.id)),
    open_by_use_case: openByUseCase(open),
    actors: actorsByUseCase(snapshot),
  };
}

function journeys({
  snapshot,
  model,
  result,
  acknowledgements,
}: TaggedAnalysis): Record<string, unknown> {
  const accepted = new Set(acknowledgements.map(({ id }) => id));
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
    validation: {}, // CHR-1619 supplies status and counts by stage and visit ref.
  };
}

export async function handleAnalysisRoute(
  req: IncomingMessage,
  res: ServerResponse,
  store: Store,
  url: URL,
): Promise<void> {
  const part = url.searchParams.get("part") ?? "findings";
  const present = url.pathname === "/api/journeys" ? journeys : parts.get(part);
  if (!present) {
    sendJson(res, 400, { code: "validation_failed", message: `unknown part "${part}"` });
    return;
  }
  const analysis = await analyzeStoreTagged(store, present === findings || present === journeys);
  const { revision, snapshot, etag, invalid } = analysis;
  res.setHeader("etag", etag);
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304);
    res.end();
    return;
  }
  sendJson(res, 200, {
    revision,
    warnings: invalid.map((file) => ({
      kind: "invalid_file",
      target: file,
      message: `${file} is not loaded`,
    })),
    titles: titles(snapshot),
    groups: Object.fromEntries(
      snapshot.useCases.flatMap((c) => (c.group === undefined ? [] : [[c.id, c.group]])),
    ),
    ...present(analysis),
  });
}
