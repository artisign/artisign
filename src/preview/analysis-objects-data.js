// Analysis tab, Data objects — the life cycle of each object (CHR-1226). Pure data, no DOM: `part=lifecycle` with the
// open `lifecycle.*` finding of each object.

/**
 * @typedef {{ id: string, title: string, create: string[], read: string[], update: string[], delete: string[],
 *   unknown: string[], finding: object | null }} ObjectRow
 */

/** @param {string} a @param {string} b */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const SEVERITY_RANK = { inconsistency: 0, gap: 1, hint: 2 };
const rank = (finding) => (finding ? SEVERITY_RANK[finding.severity] : 3);

/**
 * Objects with an open finding first, worst first, then by title.
 * @param {object} data the response of `part=lifecycle`
 * @param {object} findings the response of `part=findings`
 * @returns {ObjectRow[]}
 */
export function objectRows(data, findings) {
  const worst = new Map();
  for (const finding of findings.findings) {
    if (finding.acknowledged || !finding.check.startsWith("lifecycle.")) continue;
    const ref = finding.refs[0];
    if (rank(finding) < rank(worst.get(ref))) worst.set(ref, finding);
  }
  return data.data_objects
    .map((object) => {
      const ref = `data_object:${object.id}`;
      return { ...object, title: data.titles[ref] ?? object.id, finding: worst.get(ref) ?? null };
    })
    .sort((a, b) => rank(a.finding) - rank(b.finding) || compare(a.title, b.title) || compare(a.id, b.id));
}

/** The steps that name an object without saying what they do with it. @returns {{ object: string, steps: string[] }[]} */
export function uncheckedSteps(data) {
  return data.data_objects.filter(({ unknown }) => unknown.length).map(({ id, unknown }) => ({ object: id, steps: [...unknown] }));
}
