// Analysis tab, Cost — how much work the plan asks of people (CHR-1226). Pure data, no DOM: the rows of `part=cost`.
// `user_steps` and `entry_depth` are proxies, `weighted_cost` is an estimate; no number is a time.

/**
 * @typedef {{ id: string, title: string, user_steps: number, entry_depth: number | null, entry_depth_reason: string | null, frequency: string | null,
 *   weighted_cost: number | null, bar: number | null, over: boolean }} CostRow
 */

/** @param {string} a @param {string} b */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const LIMITED_FREQUENCIES = new Set(["daily", "weekly"]);

/**
 * By yearly steps, then user steps, then id; cases without a frequency last.
 * @param {object} data the response of `part=cost`
 * @param {object} [findings] the response of `part=findings`
 * @returns {{ rows: CostRow[], hasFrequency: boolean }}
 */
export function costRows(data, findings) {
  const withScreen = new Set((data.metrics.families ?? []).flatMap((family) => family.use_cases));
  const unchecked = findings?.not_checkable?.find((n) => n.check === "flow.unreachable")?.data_needed;
  const noDistance = !unchecked
    ? "Cannot be reached"
    : unchecked.startsWith("readable files") ? "Some files could not be read" : "No start screen is marked";
  const cases = data.metrics.use_cases;
  const largest = Math.max(0, ...cases.map((c) => c.weighted_cost?.value ?? 0));
  const rows = cases.map(({ id, user_steps, entry_depth, weighted_cost }) => {
    const frequency = data.frequency[id] ?? null;
    const value = weighted_cost?.value ?? null;
    return {
      id,
      title: data.titles[`use_case:${id}`] ?? id,
      user_steps,
      entry_depth,
      entry_depth_reason: entry_depth !== null ? null : withScreen.has(id) ? noDistance : "No screen in this case",
      frequency,
      weighted_cost: value,
      bar: value === null ? null : largest ? value / largest : 0,
      over: LIMITED_FREQUENCIES.has(frequency) && user_steps > data.limits.frequent_steps,
    };
  });
  rows.sort(
    (a, b) =>
      Number(a.weighted_cost === null) - Number(b.weighted_cost === null) ||
      (b.weighted_cost ?? 0) - (a.weighted_cost ?? 0) ||
      b.user_steps - a.user_steps ||
      compare(a.id, b.id),
  );
  return { rows, hasFrequency: rows.some((row) => row.frequency !== null) };
}

/**
 * A sorted copy; rows that are equal keep their order, unknown values come last in both directions.
 * @param {CostRow[]} rows
 * @param {keyof CostRow} column
 * @param {"ascending" | "descending"} direction
 */
export function sortCostRows(rows, column, direction) {
  const sign = direction === "ascending" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[column];
    const y = b[column];
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return sign * (typeof x === "string" ? compare(x, String(y)) : Number(x) - Number(y));
  });
}

/** One row per journey, its title the persona's name. */
export function journeyRows(data) {
  return data.metrics.journeys.map(({ persona, steps_to_first_value, loops, stages }) => ({
    id: persona,
    title: data.titles[`persona:${persona}`] ?? persona,
    steps_to_first_value,
    loops,
    stages,
  }));
}

/** The factors behind the estimate, as one sentence. @param {Record<string, number>} factors */
export function factorText(factors) {
  const parts = Object.entries(factors)
    .sort(([, a], [, b]) => b - a)
    .map(([frequency, factor]) => `${frequency} = ${factor}`);
  return parts.length ? `${parts.join(", ")} times a year` : "";
}
