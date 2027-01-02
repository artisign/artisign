/** `GET /api/analysis`: the findings for the preview, uncapped, with the titles their refs need (ADR-019 §14, C11). */
import type { IncomingMessage, ServerResponse } from "node:http";
import { ownerOf, type Finding, type Snapshot } from "../analysis/index.js";
import { analyzeStoreTagged } from "../analysis/cache.js";
import type { Store } from "../store/index.js";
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
  const { revision, snapshot, result, unreadable, etag } = await analyzeStoreTagged(store);
  if (etag !== undefined) {
    res.setHeader("etag", etag);
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }
  }
  sendJson(res, 200, {
    revision,
    findings: result.findings,
    not_checkable: result.not_checkable,
    skipped: result.skipped,
    // Nothing can be acknowledged yet (CHR-1218).
    stale_acknowledgements: [],
    warnings: unreadable.map((file) => ({ kind: "invalid_file", target: file, message: `${file} is not loaded` })),
    titles: titles(snapshot),
    groups: Object.fromEntries(snapshot.useCases.flatMap((c) => (c.group === undefined ? [] : [[c.id, c.group]]))),
    open_by_use_case: openByUseCase(result.findings),
  });
}
