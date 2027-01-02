// CHR-1226 — the Analysis view's calls to the daemon: one read and the only write of these views (acknowledge, reopen). The tool names are fixed here.

import { NOT_RUNNING_MESSAGE } from "./usecases-data.js";

/** The failed result for a request that never got an answer. */
const unreachable = () => ({ ok: false, status: 0, message: NOT_RUNNING_MESSAGE });

async function failure(res) {
  const body = await res.json().catch(() => ({}));
  return { ok: false, status: res.status, ...(body.code ? { code: body.code } : {}), message: body.message ?? res.statusText };
}

/** GET /api/analysis; with an etag the daemon may answer 304 (`notModified`). */
export async function fetchAnalysis(project, part, etag) {
  let res;
  try {
    res = await fetch(`/api/analysis?project=${encodeURIComponent(project)}&part=${encodeURIComponent(part)}`, etag ? { headers: { "If-None-Match": etag } } : {});
  } catch {
    return unreachable();
  }
  if (res.status === 304) return { ok: true, notModified: true };
  if (!res.ok) return failure(res);
  try {
    return { ok: true, data: await res.json(), etag: res.headers.get("etag") ?? undefined };
  } catch {
    return { ok: false, status: res.status, message: "The daemon's answer could not be read." };
  }
}

async function post(project, tool, input) {
  let res;
  try {
    res = await fetch(`/api/tools/${tool}?project=${encodeURIComponent(project)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
  } catch {
    return unreachable();
  }
  if (!res.ok) return failure(res);
  return { ok: true, data: await res.json().catch(() => ({})) };
}

export const acknowledgeFinding = (project, id, reason) => post(project, "set_use_cases", { acknowledgements: [{ id, reason }] });

export const reopenFinding = (project, id) => post(project, "delete_entity", { kind: "acknowledgement", name: id });
