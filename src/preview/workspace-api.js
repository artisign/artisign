// The Open view's calls (CHR-1412): the workspace tools over `POST /api/tools/<name>` (the daemon logs a push from here with source "human"). Answers are never thrown: `{ ok: true, data }` or `{ ok: false, error: { code, reason?, message } }`.

/**
 * @param {string} name
 * @param {Record<string, unknown>} [input]
 * @returns {Promise<{ ok: true, data: any } | { ok: false, error: { code: string, reason?: string, message: string } }>}
 */
export async function callTool(name, input = {}) {
  let res;
  try {
    res = await fetch(`/api/tools/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
  } catch {
    return { ok: false, error: { code: "network", message: "Could not reach artisign. Try again." } };
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) return { ok: false, error: { code: body?.code ?? "io_error", reason: body?.reason, message: body?.message ?? res.statusText } };
  return { ok: true, data: body };
}
