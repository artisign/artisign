// CHR-1226 — the Analysis view's URL: `#/analysis[/<view>][?<filters>]`. Pure.

import { EMPTY_FILTERS } from "./analysis-findings-data.js";

/** The views that exist, in the order of the switch. A view that ships later adds its entry here (order of the design: journey map, findings, coverage, data objects, cost, graph). */
export const ANALYSIS_VIEWS = /** @type {const} */ ([
  { id: "journey", label: "Journey map", route: "" },
  { id: "findings", label: "Findings", route: "findings" },
  { id: "coverage", label: "Coverage", route: "coverage" },
  { id: "objects", label: "Data objects", route: "data-objects" },
  { id: "cost", label: "Cost", route: "cost" },
  { id: "graph", label: "Graph", route: "graph" },
]);
/** The journey map's own query: its mode and its selection. */
const JOURNEY_KEYS = ["view", "stage", "visit"];

const LIST_FILTERS = ["severity", "check"];

/**
 * @param {string} view
 * @param {Partial<typeof EMPTY_FILTERS> & { focus?: string, view?: "overview" }} [filters] the findings' filters, or the graph's
 *   focus; empty ones are left out
 */
export function analysisRouteFor(view, filters = {}) {
  const { id, route } = ANALYSIS_VIEWS.find((v) => v.id === view) ?? ANALYSIS_VIEWS[0];
  if (id === "journey") {
    const own = new URLSearchParams(JOURNEY_KEYS.filter((key) => filters[key]).map((key) => [key, filters[key]])).toString();
    return `#/analysis${own ? `?${own}` : ""}`;
  }
  if (id !== "findings") {
    const graph = id !== "graph" ? "" : filters.view === "overview" ? "?view=overview" : filters.focus ? `?focus=${encodeURIComponent(filters.focus)}` : "";
    return `#/analysis/${route}${graph}`;
  }
  const f = { ...EMPTY_FILTERS, ...filters };
  const values = { q: f.q, severity: f.severity.join(","), check: f.check.join(","), group: f.group ?? "", persona: f.persona ?? "", on_journey: f.onJourney ? "1" : "", acknowledged: f.acknowledged ? "1" : "", use_case: f.useCase ?? "", finding: f.finding ?? "" };
  const query = Object.entries(values)
    .filter(([, value]) => value !== "")
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return `#/analysis${route ? `/${route}` : ""}${query ? `?${query}` : ""}`;
}

/** The view and filters a URL fragment names, or null when it is not a route of a view that exists. */
export function analysisFromRoute(hash) {
  const match = /^#\/analysis(?:\/([a-z-]+))?\/?(?:\?([^#]*))?$/.exec(hash ?? "");
  if (!match) return null;
  const view = ANALYSIS_VIEWS.find((v) => v.route === (match[1] ?? ""));
  if (!view) return null;
  const params = new URLSearchParams(match[2] ?? "");
  if (view.id === "journey") return { view: view.id, filters: Object.fromEntries(JOURNEY_KEYS.filter((key) => params.get(key)).map((key) => [key, params.get(key)])) };
  if (view.id === "graph") {
    const focus = params.get("focus");
    return { view: view.id, filters: params.get("view") === "overview" ? { view: "overview" } : focus ? { focus } : {} };
  }
  if (view.id !== "findings") return { view: view.id, filters: {} };
  const filters = { ...EMPTY_FILTERS, q: params.get("q") ?? "", group: params.get("group") || null, persona: params.get("persona") || null, onJourney: params.get("on_journey") === "1", acknowledged: params.get("acknowledged") === "1" };
  for (const key of LIST_FILTERS) filters[key] = (params.get(key) ?? "").split(",").filter(Boolean);
  for (const [key, name] of [["use_case", "useCase"], ["finding", "finding"]]) if (params.get(key)) filters[name] = params.get(key);
  return { view: view.id, filters };
}
