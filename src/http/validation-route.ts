/** `GET /api/validation`: what is validated, per use case and per step of one case (ADR-019 §14, C21). */
import type { IncomingMessage, ServerResponse } from "node:http";
import { analyzeReviewed } from "../analysis/cache.js";
import { screenHashes, validationSpecs } from "../analysis/plan.js";
import { statusOf } from "../analysis/validation-status.js";
import type { Store } from "../store/index.js";
import type { Warning } from "../tools/types.js";
import { invalidFileWarnings, unreadableOwnFile } from "../tools/validation-plan.js";
import type { UseCaseFileIssue } from "../store/types.js";
import { sendJson } from "./json.js";

/** An unreadable result file is named by its path; its steps count as open (C27.2). */
export function validationWarnings(invalid: UseCaseFileIssue[]): Warning[] {
  return invalid.map(({ id }) => {
    const file = `usecases/validations/${id}.json`;
    return { kind: "invalid_file", target: file, message: `${file} is not loaded` };
  });
}

export async function handleValidationRoute(
  req: IncomingMessage,
  res: ServerResponse,
  store: Store,
  url: URL,
): Promise<void> {
  // The tag first, the results after it: a body may be newer than its tag, never older (ADR-019 C32).
  const { snapshot, model, etag, unreadable } = await analyzeReviewed(store);
  const { results, invalid } = await store.readAllValidations();
  const id = url.searchParams.get("use_case");
  const { cases } = model;
  const own = id === null ? cases : cases.filter((item) => item.useCase.id === id);
  if (id !== null && !own.length) {
    const broken = await unreadableOwnFile(store, unreadable, "cases", id);
    if (broken) {
      sendJson(res, 409, { code: "invalid_state", message: broken });
      return;
    }
    sendJson(res, 404, { code: "not_found", message: `use case "${id}" was not found` });
    return;
  }
  // No tag for a result that rests on a read error (C37).
  if (etag !== undefined) {
    res.setHeader("etag", etag);
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }
  }

  const warnings = [...invalidFileWarnings(unreadable), ...validationWarnings(invalid)];
  const hashes = screenHashes(snapshot);
  const recorded = new Map(results.map((result) => [result.id, result]));
  const summaries = own
    .filter((item) => item.variant === undefined)
    .map((item) => {
      const { status, counts, steps } = statusOf(validationSpecs(item, hashes), recorded);
      return { id: item.useCase.id, status, counts, steps };
    });
  if (id === null) {
    const useCases = Object.fromEntries(
      summaries.map(({ id: caseId, status, counts }) => [caseId, { status, counts }]),
    );
    sendJson(res, 200, { use_cases: useCases, warnings });
    return;
  }
  // The status is the base flow's; the step list also has the refs of the variants.
  const { status, counts } = summaries[0]!;
  const { steps } = statusOf(
    own.flatMap((item) => validationSpecs(item, hashes)),
    recorded,
  );
  sendJson(res, 200, { status, counts, steps, warnings });
}
