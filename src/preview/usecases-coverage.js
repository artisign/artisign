// Use Cases tab — the Coverage panel (CHR-1311, design chr-1301: usecases-storyboard-coverage, `uc-coverage-mark`). It lives in the
// right column like Notes and Inspect (tool-panels.js, section `#coverage-panel`); the controller draws into that section while the
// panel is shown. Trait values are the rows, the flows (Base, then each variant) the columns, one <tbody> per dimension.
// The rule is the old matrix's and `suggest_use_case_variants`' (usecases-data.js `coverageMatrix`): Base covers the trait values of
// its personas and constellations, a variant the values in its `when`; a dimension a flow does not name is "any". A value no flow
// covers is a gap. Read only: Add variant and the copy buttons go through the controller's handlers.

import { h, icon } from "./usecases-dom.js";
import { coverageMatrix, plural } from "./usecases-data.js";
import { orphansOf, orphanParts } from "./usecases-orphans.js";
import { constellationMembers } from "./usecases-world-data.js";
import { traitChip } from "./usecases-parts.js";

const SCOPE_LABELS = { personas: "personas", constellations: "world, constellations" };
const BASE_APPLIES = "Applies when no variant matches. Covers the traits of its personas and constellations.";

/**
 * What the case names but the pools lack (the warnings of the base and of every variant); the card never claims full coverage while there is any.
 * @param {Record<string, any>} ctx the controller's detail context
 */
export function coverageOrphans(ctx) {
  const { bundle, base, source } = ctx;
  const useCase = bundle.use_case;
  const baseCase = base.use_case;
  const seen = new Set();
  const warnings = [...(base.warnings ?? []), ...(bundle.warnings ?? [])].filter((x) => !seen.has(`${x.kind}|${x.target}|${x.message}`) && seen.add(`${x.kind}|${x.target}|${x.message}`));
  const constellations = [...new Set([...(baseCase.constellations ?? []), ...(useCase.constellations ?? []), ...(source?.variants ?? []).flatMap((v) => v.constellations ?? [])])];
  const entities = [...new Set([...(bundle.constellations ?? []), ...(base.constellations ?? [])].flatMap(constellationMembers))];
  const orphans = orphansOf(warnings, baseCase.id, constellations, entities);
  // get_use_case caps its warning list (warning_count is the true total): an orphan past the cap is unseen.
  orphans.incomplete = [base, bundle].some((b) => (b.warning_count ?? 0) > (b.warnings?.length ?? 0));
  return orphans;
}

/**
 * The panel's data: the flows (columns), the dimension groups with one row per trait value (persona dimensions first, then the world's) and the gap count.
 * @returns {{ flows: { key: string, id: string | null, title: string, when: { dimension: string, value: string }[] }[], groups: { dimension: string, name: string, scope: string, gaps: number, rows: { value: string, label: string, gap: boolean, cells: ({ any: true } | { covered: boolean })[] }[] }[], gaps: number, total: number }}
 */
export function coverageModel(ctx) {
  const { base, pool, suggest } = ctx;
  const baseCase = base.use_case;
  const variants = base.variants ?? [];
  const basePersonas = (baseCase.personas ?? []).map((id) => pool.personasById.get(id)).filter(Boolean);
  const baseConstellations = (base.constellations ?? []).filter((c) => (baseCase.constellations ?? []).includes(c.id));
  const usedValues = new Map((suggest?.coverage ?? []).map((c) => [c.dimension, new Set([...(c.covered ?? []), ...(c.uncovered ?? [])])]));
  const matrix = coverageMatrix({ dimensions: pool.dimensions, pool: pool.personas, basePersonas, variants, uncovered: suggest?.coverage, baseConstellations, usedValues });
  const labelOf = (dimension, value) => ({ dimension: pool.dimensionsById.get(dimension)?.name ?? dimension, value: pool.dimensionsById.get(dimension)?.values.find((v) => v.id === value)?.label ?? value });
  const flows = [
    { key: "B", id: null, title: "Base", when: [] },
    ...variants.map((v, i) => ({ key: String(i + 1), id: v.id, title: v.title ?? v.id, when: Object.entries(v.when ?? {}).flatMap(([dimension, values]) => values.map((value) => ({ ...labelOf(dimension, value), id: `${dimension}:${value}` }))) })),
  ];
  const order = (scope) => (scope === "personas" ? 0 : 1);
  const groups = [...matrix.columns].sort((a, b) => order(a.scope) - order(b.scope)).map((column) => ({
    dimension: column.dimension,
    name: column.label,
    scope: column.scope,
    gaps: column.values.filter((v) => v.gap).length,
    rows: column.values.map((value) => ({
      value: value.value,
      label: value.label,
      gap: value.gap,
      cells: matrix.rows.map((row) => {
        const cell = row.dims[column.dimension];
        return cell?.any ? { any: true } : { covered: Boolean(cell?.marks?.has(value.value)) };
      }),
    })),
  }));
  return { flows, groups, gaps: matrix.gaps, total: groups.reduce((n, g) => n + g.rows.length, 0) };
}

const mark = (kind, label) => (kind === "any" ? h("span", { class: "uc-coverage-mark", dataset: { mark: "any" } }, "any") : h("span", { class: "uc-coverage-mark", role: "img", "aria-label": label, dataset: { mark: kind } }));

function copyPrompt(prompt, handlers) {
  return h("div", { class: "uc-prompt cov-prompt" }, h("code", null, prompt), h("button", { type: "button", class: "chrome-icon-btn chrome-icon-btn--sm", "aria-label": "Copy prompt", onClick: () => handlers.onCopy(prompt) }, icon("content_copy")));
}

function flowsKey(ctx, model) {
  const { variantId, handlers } = ctx;
  const title = h("h3", { id: "cov-flows-title", class: "cov-h3" }, "Flows");
  const items = model.flows.map((flow) => {
    const current = flow.id === null ? !variantId : variantId === flow.id;
    return h(
      "li",
      null,
      h(
        "button",
        { type: "button", class: "cov-flow", "aria-current": current ? "true" : null, dataset: { flow: flow.id ?? "base" }, onClick: () => handlers.onVariant(flow.id) },
        h("span", { class: "cov-flow-key" }, flow.key),
        h(
          "span",
          { class: "cov-flow-text" },
          h("span", { class: "cov-flow-name" }, flow.title),
          flow.id === null
            ? h("span", { class: "cov-flow-when" }, BASE_APPLIES)
            : h("span", { class: "cov-flow-when" }, "Applies when", flow.when.length === 0 ? " no condition" : flow.when.map((w) => traitChip(w.dimension, w.value))),
        ),
      ),
    );
  });
  return h("section", { class: "cov-flows", "aria-labelledby": "cov-flows-title" }, title, h("ul", { class: "cov-flow-list" }, items));
}

function matrixTable(ctx, model, uncertain) {
  const colspan = String(model.flows.length + 1);
  const head = h("tr", null, h("th", { scope: "col", class: "cov-corner" }, "Trait value"), model.flows.map((flow) => h("th", { scope: "col", abbr: flow.title, class: "cov-flow-col", dataset: { tooltip: flow.title } }, flow.key)));
  const table = h("table", { class: "cov-table", "aria-label": `Coverage of ${ctx.base.use_case.id} by trait value` }, h("thead", null, head));
  for (const group of model.groups) {
    const status = group.gaps > 0 ? plural(group.gaps, "gap") : uncertain ? "No gaps" : "All covered"; // a case with orphans never claims full coverage
    const body = h("tbody", { dataset: { dimension: group.dimension } });
    body.append(
      h(
        "tr",
        { class: "cov-group-head" },
        h("th", { scope: "rowgroup", colspan }, h("span", { class: "cov-group-line" }, h("span", { class: "cov-group-name" }, group.name), h("span", { class: "cov-group-scope" }, SCOPE_LABELS[group.scope] ?? group.scope), h("span", { class: group.gaps > 0 ? "cov-group-status is-gap" : "cov-group-status" }, status))),
      ),
    );
    group.rows.forEach((row, index) => {
      const tr = h("tr", { class: row.gap ? "is-gap" : "", dataset: { value: row.value } });
      tr.append(h("th", { scope: "row", class: "cov-value", dataset: { tooltip: row.label } }, h("span", { class: "cov-value-line" }, h("span", { class: "cov-value-label" }, row.label), row.gap ? " " : null, row.gap ? h("span", { class: "cov-gap-tag" }, "gap") : null)));
      row.cells.forEach((cell, f) => {
        if (cell.any) {
          if (index === 0) tr.append(h("td", { class: "cov-any", rowspan: String(group.rows.length) }, mark("any")));
          return;
        }
        const flow = model.flows[f].title;
        tr.append(h("td", { class: "cov-cell" }, cell.covered ? mark("covered", `${flow} covers ${row.label}`) : mark("none", `${flow} does not cover ${row.label}`)));
      });
      body.append(tr);
    });
    table.append(body);
  }
  return table;
}

function legend() {
  return h("p", { class: "cov-legend" }, h("span", { class: "cov-legend-item" }, h("span", { class: "uc-coverage-mark", dataset: { mark: "covered" }, "aria-hidden": "true" }), "covers"), h("span", { class: "cov-legend-item" }, h("span", { class: "uc-coverage-mark", dataset: { mark: "none" }, "aria-hidden": "true" }), "does not"), h("span", null, "any: no condition on this dimension"));
}

function orphanNote(ctx, orphans) {
  const useCaseId = ctx.base.use_case.id;
  const { coverage, repair } = orphanParts(orphans);
  const prompt = `Repair the missing references in ${useCaseId}`;
  return h(
    "div",
    { class: "uc-gap-box uc-orphan-box cov-orphans", dataset: { orphans: String(orphans.count) } },
    coverage.length > 0 ? h("p", null, `Coverage is incomplete: ${coverage.join("; ")}. These are not counted.`) : null,
    repair.length > 0 ? h("p", null, `References to repair: ${repair.join("; ")}.`) : null,
    orphans.count > 0 ? h("p", null, "Ask your agent to repair them:") : null,
    orphans.count > 0 ? copyPrompt(prompt, ctx.handlers) : null,
    orphans.incomplete ? h("p", { class: "uc-muted", dataset: { orphans: "incomplete" } }, "The warning list of this case is incomplete (the tool caps it), so full coverage cannot be confirmed. Ask your agent to check it with get_use_case.") : null,
  );
}

/**
 * Draws the panel into `root` (the tool panel's `#coverage-panel` section).
 * @param {HTMLElement} root
 * @param {Record<string, any>} ctx the controller's detail context: `base`, `bundle`, `source`, `suggest`, `variantId`, `pool`, `paused`, `handlers` (`onVariant`, `onAddVariant`, `onCopy`, `onOpenPersonas`)
 */
export function renderCoverage(root, ctx) {
  const orphans = coverageOrphans(ctx);
  const uncertain = orphans.count > 0 || orphans.incomplete;
  const model = coverageModel(ctx);
  const useCaseId = ctx.base.use_case.id;
  const { handlers } = ctx;

  let summary;
  if (model.total === 0) summary = null;
  else if (model.gaps > 0) summary = h("p", { class: "cov-summary is-gap" }, icon("grid_on"), h("span", null, h("b", null, `${model.gaps} of ${model.total}`), " trait values have no variant"));
  else summary = h("p", { class: "cov-summary" }, icon("grid_on"), h("span", null, uncertain ? "No trait value has a gap, but coverage is incomplete" : "Every trait value has a flow"));

  const scroll = h(
    "div",
    { class: "cov-scroll" },
    summary,
    flowsKey(ctx, model),
    model.total === 0
      ? h("p", { class: "uc-muted cov-empty" }, "Add dimensions to the persona pool to see coverage. ", h("button", { type: "button", class: "cov-link", onClick: () => handlers.onOpenPersonas?.() }, "Open Personas"))
      : h("div", { class: "cov-matrix" }, matrixTable(ctx, model, uncertain), legend()),
    uncertain ? orphanNote(ctx, orphans) : null,
  );

  const paused = Boolean(ctx.paused);
  const footer = h(
    "section",
    { class: "cov-footer", "aria-label": "Close the gaps" },
    h(
      "div",
      { class: "cov-footer-row" },
      h("p", { class: "cov-footer-text" }, model.gaps > 0 ? `Ask an agent to draft variants for the ${plural(model.gaps, "gap")}, or add one yourself.` : "Add a variant yourself."),
      h("button", { type: "button", class: "chrome-btn", id: "cov-add", "aria-disabled": paused ? "true" : null, title: ctx.paused || null, onClick: () => (paused ? null : handlers.onAddVariant()) }, icon("add"), "Add variant"),
    ),
    model.gaps > 0 ? copyPrompt(`Suggest variants for ${useCaseId}`, handlers) : null,
  );
  root.replaceChildren(scroll, footer);
}
