import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acknowledgeFinding, fetchAnalysis, reopenFinding } from "./analysis-api.js";
import { NOT_RUNNING_MESSAGE } from "./usecases-data.js";
import { findingsData, flow } from "./analysis.test-helper.js";

const project = "/Libraries/A+B & Bücher?#";
const etag = '"library-1"';
const reason = "The reader follows a printed guide";
const acknowledge = () => acknowledgeFinding(project, flow.id, reason);
const reopen = () => reopenFinding(project, flow.id);

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => vi.unstubAllGlobals());

function request() {
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, options] = fetch.mock.calls[0];
  return new Request(url instanceof Request ? url : new URL(url, "https://preview.test"), options);
}

describe("fetchAnalysis", () => {
  const common = { revision: "r1", warnings: [], titles: {}, groups: {} };
  it.each([
    ["findings", findingsData()],
    ["coverage", { ...common, personas: [], dimensions: [] }],
    ["lifecycle", { ...common, data_objects: [] }],
    ["cost", {
      ...common, metrics: { use_cases: [], families: [], journeys: [] }, frequency: {},
      limits: { frequent_steps: 7 }, factors: { daily: 365, weekly: 52, monthly: 12, seasonal: 4, once: 1 },
    }],
    ["graph", { ...common, nodes: [], edges: [] }],
  ])("GETs %s for the named project", async (part, data) => {
    fetch.mockResolvedValue(Response.json(data, { headers: { ETag: etag } }));
    expect(await fetchAnalysis(project, part)).toEqual({ ok: true, data, etag });
    const req = request();
    expect(req.method).toBe("GET");
    expect(req.headers.has("If-None-Match")).toBe(false);
    const url = new URL(req.url);
    expect(url.pathname).toBe("/api/analysis");
    expect([...url.searchParams].sort()).toEqual([["part", part], ["project", project]]);
  });

  it("revalidates with the quoted tag and handles a bodyless 304", async () => {
    fetch.mockResolvedValue(new Response(null, { status: 304 }));
    expect(await fetchAnalysis(project, "findings", etag)).toEqual({ ok: true, notModified: true });
    expect(request().headers.get("If-None-Match")).toBe(etag);
  });

  it("returns the new tag and payload after a change", async () => {
    const data = findingsData([]);
    fetch.mockResolvedValue(Response.json(data, { headers: { etag: '"library-2"' } }));
    expect(await fetchAnalysis(project, "findings", etag)).toEqual({ ok: true, data, etag: '"library-2"' });
    expect(request().headers.get("If-None-Match")).toBe(etag);
  });

  it("keeps the daemon's exact error for an unknown part", async () => {
    const error = { code: "validation_failed", message: 'unknown part "shelves"' };
    fetch.mockResolvedValue(Response.json(error, { status: 400 }));
    expect(await fetchAnalysis(project, "shelves")).toEqual({ ok: false, status: 400, ...error });
  });
});

describe("fixed preview writes", () => {
  it.each([
    ["set_use_cases", acknowledge, { acknowledgements: [{ id: flow.id, reason }] }],
    ["delete_entity", reopen, { kind: "acknowledgement", name: flow.id }],
  ])("POSTs only the acknowledgement input to %s", async (tool, send, input) => {
    const data = { warnings: [] };
    fetch.mockResolvedValue(Response.json(data));
    expect(await send()).toEqual({ ok: true, data });
    const req = request();
    expect(req.method).toBe("POST");
    const url = new URL(req.url);
    expect(url.pathname).toBe(`/api/tools/${tool}`);
    expect([...url.searchParams]).toEqual([["project", project]]);
    expect(req.headers.get("content-type")).toContain("application/json");
    expect(await req.json()).toEqual(input);
  });
});

describe.each([
  ["fetchAnalysis", () => fetchAnalysis(project, "findings")],
  ["acknowledgeFinding", acknowledge],
  ["reopenFinding", reopen],
])("%s errors", (_, send) => {
  it("keeps the HTTP status, code and message", async () => {
    const error = { code: "invalid_state", message: "Cannot read usecases/acknowledgements.json" };
    fetch.mockResolvedValue(Response.json(error, { status: 422 }));
    expect(await send()).toEqual({ ok: false, status: 422, ...error });
  });

  it("falls back to the status text for a non-JSON error", async () => {
    fetch.mockResolvedValue(new Response("offline", { status: 503, statusText: "Unavailable" }));
    expect(await send()).toEqual({ ok: false, status: 503, message: "Unavailable" });
  });

  it("reports an unreachable daemon like Use Cases", async () => {
    fetch.mockRejectedValue(new TypeError("fetch failed"));
    expect(await send()).toEqual({ ok: false, status: 0, message: NOT_RUNNING_MESSAGE });
  });
});
