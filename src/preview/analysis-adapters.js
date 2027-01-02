// CHR-1226 — fits Coverage, Data objects, Cost and Graph into the Analysis shell: each shows its own part together with the
// findings, and stands with its header while the first answer is on the way.

import { h, fill } from "./usecases-dom.js";
import { createCostView, createCoverageView, createObjectsView } from "./analysis-tables.js";
import { createGraphView } from "./analysis-graph.js";
import { noUseCases } from "./analysis-findings.js";
import { analysisRouteFor } from "./analysis-route.js";
import { pageHeader } from "./analysis-view-parts.js";

/**
 * @param {{ part: string, title: string, create: Function, count?: (data: any) => number | null }} view
 * @param {Record<string, any>} shell the options the shell gives every view
 */
function adapt({ part, title, create, count = () => null }, { project, projectName = () => "", hasScreens = () => true, onGo, canGo, onFilter, onRoute, refresh, id }) {
  const host = h("div", { class: "an-view" });
  const waiting = h("div", { class: "an-page an-page--waiting" });
  const notice = h("p", { class: "an-page-notice", role: "alert", hidden: true });
  let view = null;
  let failed = false;
  let route = {};
  /** A place still to be shown (a finding's persona, dimension value or data object). */
  let place = null;

  function mount() {
    if (view) return view;
    view = create({
      el: host,
      onGo,
      canGo,
      onFilter,
      labels: {
        get project() {
          return projectName() || (project() ?? "").split("/").filter(Boolean).at(-1);
        },
      },
      onNavigate: (filters, { replace = false } = {}) => {
        route = filters;
        onRoute(analysisRouteFor(id, filters), { replace });
      },
    });
    view.setState?.(route);
    return view;
  }

  function wait({ error, slow }) {
    const body = error !== null
      ? h(
          "div",
          { class: "an-empty", dataset: { analysisEmpty: "error" } },
          h("h2", { class: "an-empty-title" }, "The analysis could not be loaded"),
          h("p", { class: "an-empty-text" }, error),
          h("div", { class: "an-empty-foot" }, h("button", { type: "button", class: "dialog-btn", dataset: { action: "retry" }, onClick: () => void refresh() }, "Try again")),
        )
      : slow && h("p", { class: "an-loading", role: "status" }, "Analysing the plan");
    fill(waiting, pageHeader(title, ""), body);
  }

  return {
    part,
    el: host,
    count: (data) => (data ? count(data) : null),
    failed: () => failed,
    filters: () => view?.state?.() ?? route,
    /** `/`: the graph's search; the tables have none. */
    focusSearch() {
      const search = host.querySelector("[data-graph-search]");
      search?.focus();
      return Boolean(search);
    },
    pending: () => place !== null,
    /** The answers asked for are in: a place that is not there by now does not exist. */
    settle() {
      place = null;
    },
    setFilters(filters) {
      if (filters.view === "analysis") {
        place = filters;
        return;
      }
      route = filters;
      view?.setState?.(filters);
    },
    /** @param {{ data: any, findings: any, error: string | null, slow: boolean }} state */
    render(state) {
      failed = state.error !== null;
      if (!state.data || !state.findings) {
        view?.destroy();
        view = null;
        host.replaceChildren(waiting);
        wait(state);
        return;
      }
      // Without a use case there is nothing to say about any of them.
      if (state.findings.skipped?.some((s) => s.reason === "no_use_cases")) {
        place = null;
        const shown = host.querySelector('[data-analysis-empty="no-use-cases"]');
        const block = noUseCases(shown, { projectName: projectName(), project: project(), hasScreens: hasScreens(), onGo });
        if (block === shown) return;
        view?.destroy();
        view = null;
        host.replaceChildren(h("div", { class: "an-page an-page--empty" }, block));
        return;
      }
      waiting.remove();
      host.querySelector(":scope > .an-page--empty")?.remove();
      if (mount().render(state.data, state.findings, place ?? undefined)) place = null;
      notice.textContent = state.error ?? "";
      notice.hidden = !notice.textContent;
      host.append(notice);
    },
    hide() {},
    reset() {
      view?.destroy();
      view = null;
      route = {};
      place = null;
      failed = false;
      host.replaceChildren();
    },
  };
}

const VIEWS = {
  coverage: { part: "coverage", title: "Coverage", create: createCoverageView },
  objects: { part: "lifecycle", title: "Data objects", create: createObjectsView, count: (data) => data.data_objects.length },
  cost: { part: "cost", title: "Cost", create: createCostView },
  graph: { part: "graph", title: "Graph", create: createGraphView },
};

/** One factory per view of the shell. */
export const TABLE_VIEW_FACTORIES = Object.fromEntries(
  Object.entries(VIEWS).map(([id, view]) => [id, (shell) => adapt(view, { ...shell, id })]),
);
