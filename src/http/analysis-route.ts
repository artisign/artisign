/** `GET /api/analysis`: the findings for the preview, uncapped, with the titles their refs need (ADR-019 §14, C11). */
import type { IncomingMessage, ServerResponse } from "node:http";
import { ownerOf, staleIds, type Finding, type Snapshot } from "../analysis/index.js";
import { analyzeReviewed } from "../analysis/cache.js";
import type { Store } from "../store/index.js";
import { poolEntryWarnings } from "../tools/usecases.js";
import { sendJson } from "./json.js";

const LATER_PARTS = ["coverage", "lifecycle", "cost", "graph"];

function titles({ useCases, personas, dataObjects, dimensions, stages }: Snapshot): Record<string, string> {
  return Object.fromEntries([
    ...useCases.map((c) => [`use_case:${c.id}`, c.title]),
    ...personas.map((p) => [`persona:${p.id}`, p.name]),
    ...dataObjects.map((o) => [`data_object:${o.id}`, o.name]),
    ...dimensions.flatMap((d) => d.values.map((v) => [`dimension:${d.id}/${v.id}`, v.label])),
    ...stages.map((s) => [`stage:${s.id}`, s.title]),
  ]);
}

function openByUseCase(findings: Finding[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { refs, related } of findings) {
    for (const owner of new Set([...refs, ...related].map(ownerOf))) {
      if (!owner.startsWith("use_case:")) continue;
      const id = owner.slice("use_case:".length);
      counts[id] = (counts[id] ?? 0) + 1;
    }
  }
  return counts;
}

export async function handleAnalysisRoute(req: IncomingMessage, res: ServerResponse, store: Store, url: URL): Promise<void> {
  const part = url.searchParams.get("part") ?? "findings";
  if (part !== "findings") {
    const message = LATER_PARTS.includes(part) ? `part "${part}" is not available yet` : `unknown part "${part}"`;
    sendJson(res, 400, { code: "validation_failed", message });
    return;
  }
  const { revision, snapshot, result, unreadable, acknowledgements, etag } = await analyzeReviewed(store);
  if (etag !== undefined) {
    res.setHeader("etag", etag);
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }
  }
  const { entries, invalid, unreadable: brokenAcknowledgements } = acknowledgements;
  const findings = result.findings.map((finding) => {
    const accepted = entries.get(finding.id);
    return accepted ? { ...finding, acknowledged: { reason: accepted.reason, by: accepted.by, at: accepted.at } } : finding;
  });
  const file = "usecases/acknowledgements.json";
  sendJson(res, 200, {
    revision,
    findings,
    not_checkable: result.not_checkable,
    skipped: result.skipped,
    stale_acknowledgements: staleIds(result, entries.keys()).map((id) => entries.get(id)),
    warnings: [
      ...unreadable.map((path) => ({ kind: "invalid_file", target: path, message: `${path} is not loaded` })),
      ...(brokenAcknowledgements === undefined ? [] : [{ kind: "invalid_file", target: file, message: `${file} is not loaded: ${brokenAcknowledgements}` }]),
      ...poolEntryWarnings(invalid),
    ],
    titles: titles(snapshot),
    groups: Object.fromEntries(snapshot.useCases.flatMap((c) => (c.group === undefined ? [] : [[c.id, c.group]]))),
    open_by_use_case: openByUseCase(result.findings.filter((finding) => !entries.has(finding.id))),
  });
}
