// Analysis tab, Coverage — who and what the use cases run with (CHR-1226). Pure data, no DOM: the table of `part=coverage`.
// Nothing here computes a finding; a row's state is that of the open finding about it.

/** @typedef {{ key: string, kind: "group" | "case", label: string, group: string }} CoverageColumn */
/** @typedef {{ count: number, any: number, use_cases: string[] }} CoverageCell */
/**
 * @typedef {{ ref: string, label: string, generated?: boolean, cells: Record<string, CoverageCell>, coveredBy: number,
 *   state: "gap" | "hint" | null }} CoverageRow
 */
/**
 * @typedef {{ key: string, label: string, scope?: string, notCheckable?: string, covered: number, total: number,
 *   rows: CoverageRow[] }} CoverageSection `notCheckable`: why the dimension could not be checked
 */
/** @typedef {{ columns: CoverageColumn[], sections: CoverageSection[] }} CoverageTable */

/** @param {string} a @param {string} b */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** By name, the cases without a group last. @param {string} a @param {string} b */
const compareGroups = (a, b) => Number(a === "") - Number(b === "") || compare(a, b);

/** @param {string} id */
const dimensionLabel = (id) => id.charAt(0).toUpperCase() + id.slice(1).replaceAll("-", " ");

/** The state an open finding gives the row its first ref names. */
function statesByRef(findings) {
  const states = new Map();
  for (const { refs, severity, acknowledged } of findings.findings) {
    if (acknowledged) continue;
    if (states.get(refs[0]) !== "gap") states.set(refs[0], severity === "hint" ? "hint" : "gap");
  }
  return states;
}

/**
 * Personas first, then one section per dimension; one column per top-level group, an open one followed by its cases.
 * @param {object} data the response of `part=coverage`
 * @param {object} findings the response of `part=findings`
 * @param {{ open?: string[] }} [options] the groups that are open
 * @returns {CoverageTable}
 */
export function coverageTable(data, findings, { open = [] } = {}) {
  const title = (id) => data.titles[`use_case:${id}`] ?? id;
  const groups = new Map();
  for (const ref of Object.keys(data.titles)) {
    if (!ref.startsWith("use_case:")) continue;
    const id = ref.slice("use_case:".length);
    const group = (data.groups[id] ?? "").split("/")[0];
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(id);
  }

  /** @type {CoverageColumn[]} */
  const columns = [];
  /** @type {Map<string, string[]>} the columns a case counts in */
  const columnsOf = new Map();
  for (const group of [...groups.keys()].sort(compareGroups)) {
    const ids = groups.get(group);
    const key = `group:${group}`;
    columns.push({ key, kind: "group", label: group || "No group", group });
    for (const id of ids) columnsOf.set(id, [key]);
    if (!open.includes(group)) continue;
    for (const id of ids.sort((a, b) => compare(title(a), title(b)) || compare(a, b))) {
      columns.push({ key: `case:${id}`, kind: "case", label: title(id), group });
      columnsOf.get(id).push(`case:${id}`);
    }
  }

  const states = statesByRef(findings);
  /** @returns {CoverageRow} */
  function row(ref, label, explicit, anyValue) {
    const cells = Object.fromEntries(columns.map(({ key }) => [key, { count: 0, any: 0, use_cases: [] }]));
    for (const id of explicit) {
      for (const key of columnsOf.get(id) ?? []) {
        cells[key].count++;
        cells[key].use_cases.push(id);
      }
    }
    for (const id of anyValue) {
      for (const key of columnsOf.get(id) ?? []) cells[key].any++;
    }
    return { ref, label, cells, coveredBy: explicit.length, state: states.get(ref) ?? null };
  }
  /** @returns {CoverageSection} */
  const section = (head, rows) => ({ ...head, covered: rows.filter((r) => r.coveredBy > 0).length, total: rows.length, rows });

  const personas = data.personas.map(({ id, generated, use_cases }) => ({
    ...row(`persona:${id}`, data.titles[`persona:${id}`] ?? id, use_cases, []),
    generated,
  }));
  /** Listed for the dimension itself, or for the project when the check did not run at all. */
  const unchecked = (ref) =>
    (findings.not_checkable ?? []).find((n) => n.check === "coverage.dimension" && (n.ref === ref || n.ref === "project"))?.data_needed;
  const dimensions = data.dimensions.map(({ id, scope, values }) =>
    section(
      { key: `dimension:${id}`, label: data.titles[`dimension:${id}`] ?? dimensionLabel(id), scope, notCheckable: unchecked(`dimension:${id}`) },
      values.map((value) => {
        const ref = `dimension:${id}/${value.id}`;
        return row(ref, data.titles[ref] ?? value.id, value.use_cases, value.any);
      }),
    ),
  );
  return { columns, sections: [section({ key: "personas", label: "Personas" }, personas), ...dimensions] };
}

/** The rows with an open finding; every section head stays. @param {CoverageTable} table @returns {CoverageTable} */
export function onlyGaps(table) {
  return { ...table, sections: table.sections.map((section) => ({ ...section, rows: section.rows.filter((row) => row.state) })) };
}

/** True when no case names a persona. */
export function nobodyNamed(data) {
  return data.personas.every(({ use_cases }) => use_cases.length === 0);
}
