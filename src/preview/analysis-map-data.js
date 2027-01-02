// CHR-1246 — the pure half of what the journey map says: counts, marks on stages and visits, neighbours, the persona
// filter and accessible names. It computes no finding, it only sorts the server's. analysis-map.js owns the DOM.

import { personaOrder, visibleData, visitRef } from "./analysis-map-layout.js";

/**
 * @typedef {import("./analysis-map-layout.js").JourneysData} JourneysData
 * @typedef {{ id: string, check: string, severity: "inconsistency" | "gap" | "hint", refs: string[],
 *   related?: string[], acknowledged?: object }} Finding
 * @typedef {{ validation?: import("./analysis-map-layout.js").Validation,
 *   findings: { inconsistency: number, gap: number, hint: number }, firstValue: boolean, noUseCase: boolean }} Marks
 */

const VISIT_REF = /^journey:[^/]+\/[^/]+$/;
/** The marks of a stage that are not a finding or a check; the key to the marks names them too. */
export const STAGE_MARKS = {
  firstValue: { icon: "flag", label: "First value" },
  joint: { icon: "handshake", label: "Personas are here together" },
};
export const STATUS_LABELS = {
  pass: "Passed",
  partial: "Partly passed",
  fail: "Failed",
  blocked: "Blocked",
  stale: "Outdated",
  open: "Not validated",
};
const SEVERITY_LABELS = {
  inconsistency: ["inconsistency", "inconsistencies"],
  gap: ["gap", "gaps"],
  hint: ["hint", "hints"],
};

const namesOf = (finding) => [...finding.refs, ...(finding.related ?? [])];

/** The use case a ref belongs to, variant and step cut off. */
const ownerOf = (ref) => ref.replace(/[#/].*$/, "");

/**
 * @param {JourneysData} data
 * @param {Set<string>} [hidden]
 */
export function summary(data, hidden = new Set()) {
  const off = data.offJourney;
  return {
    journeys: data.journeys.length,
    visibleJourneys: data.journeys.filter(({ id }) => !hidden.has(id)).length,
    stages: Object.values(visibleData(data, hidden).stages).filter((stage) => !stage.dimmed).length,
    offJourney: off ? off.useCases.length + off.screens.length + off.unused.length : 0,
    crossCutting: data.cross_cutting.length,
  };
}

/**
 * What nobody passes, from the findings part.
 * @param {Finding[]} findings
 */
export function offJourneyOf(findings) {
  const first = (check) =>
    findings
      .filter((finding) => finding.check === check && !finding.acknowledged)
      .map((finding) => finding.refs[0]);
  return {
    useCases: first("journey.off_journey.use_case").map((ref) => ref.slice("use_case:".length)),
    screens: first("journey.off_journey.screen"),
    unused: first("screen.unused"),
  };
}

/**
 * The open findings listed under `refs` or naming the use case, each once.
 * @param {JourneysData} data
 * @param {Map<string, Finding>} findingsById
 */
function findingsOf(data, findingsById, refs, useCase) {
  const found = new Set();
  for (const ref of refs) {
    for (const id of data.findings[ref] ?? []) {
      const finding = findingsById.get(id);
      if (finding) found.add(finding);
    }
  }
  if (useCase !== undefined) {
    const owner = `use_case:${useCase}`;
    for (const finding of findingsById.values()) {
      if (namesOf(finding).some((ref) => ownerOf(ref) === owner)) found.add(finding);
    }
  }
  return [...found].filter((finding) => !finding.acknowledged);
}

/** @returns {Marks} */
function marks(data, stage, key, findings) {
  const counts = { inconsistency: 0, gap: 0, hint: 0 };
  for (const { severity } of findings) counts[severity]++;
  const validation = data.validation[key];
  return {
    ...(validation ? { validation } : {}),
    findings: counts,
    firstValue: stage?.first_value === true,
    noUseCase: !stage?.use_case,
  };
}

/**
 * @param {JourneysData} data
 * @param {Map<string, Finding>} findingsById open findings
 * @param {string} stageId
 */
export function stageMarks(data, findingsById, stageId) {
  const stage = data.stages.find(({ id }) => id === stageId);
  const key = `stage:${stageId}`;
  return marks(data, stage, key, findingsOf(data, findingsById, [key], stage?.use_case));
}

/**
 * The open findings a stage's panel lists: what `stageMarks` counts.
 * @param {JourneysData} data
 * @param {Map<string, Finding>} findingsById
 * @param {string} stageId
 */
export function stageFindings(data, findingsById, stageId) {
  const stage = data.stages.find(({ id }) => id === stageId);
  return findingsOf(data, findingsById, [`stage:${stageId}`], stage?.use_case);
}

const visitsByRef = new WeakMap();

/** The journey and the visit a visit ref names. */
function visitOf(data, ref) {
  let byRef = visitsByRef.get(data.journeys);
  if (!byRef) {
    byRef = new Map(
      data.journeys.flatMap((journey) =>
        journey.visits.map((visit, index) => [
          visitRef(journey.id, visit.id),
          { journey, index, visit },
        ]),
      ),
    );
    visitsByRef.set(data.journeys, byRef);
  }
  return byRef.get(ref);
}

/**
 * Like `stageMarks` for one visit. A finding that names visits belongs to exactly those.
 * @param {JourneysData} data
 * @param {Map<string, Finding>} findingsById open findings
 * @param {string} ref visit ref
 */
export function visitMarks(data, findingsById, ref) {
  const stageId = visitOf(data, ref)?.visit.stage;
  const stage = data.stages.find(({ id }) => id === stageId);
  const found = findingsOf(data, findingsById, [ref, `stage:${stageId}`], stage?.use_case).filter(
    (finding) => {
      const visits = namesOf(finding).filter((name) => VISIT_REF.test(name));
      return !visits.length || visits.includes(ref);
    },
  );
  return marks(data, stage, ref, found);
}

const validated = new WeakMap();

/** @param {JourneysData} data */
export function showValidation(data) {
  let shown = validated.get(data.validation);
  if (shown === undefined) {
    shown = Object.values(data.validation).some(({ status }) => status !== "open");
    validated.set(data.validation, shown);
  }
  return shown;
}

/** Where a visit leads: its `next`, or else the following visit of the list. */
function transitions(visits, index) {
  const { next, end } = visits[index];
  if (next?.length) return next;
  const following = visits[index + 1];
  return end || !following ? [] : [{ to: following.id, kind: "sequence" }];
}

/**
 * The visits before and after one visit. A loop leads on, it is nobody's way in.
 * @param {JourneysData} data
 * @param {string} ref visit ref
 */
export function neighbours(data, ref) {
  const found = visitOf(data, ref);
  if (!found) return { previous: [], next: [] };
  const { journey, index, visit } = found;
  const ids = new Set(journey.visits.map(({ id }) => id));
  const previous = journey.visits
    .filter((_, other) =>
      transitions(journey.visits, other).some(({ to, kind }) => to === visit.id && kind !== "loop"),
    )
    .map(({ id }) => visitRef(journey.id, id));
  const next = transitions(journey.visits, index)
    .filter(({ to }) => ids.has(to))
    .map(({ to, kind, label }) => ({
      visit: visitRef(journey.id, to),
      kind,
      ...(label ? { label } : {}),
    }));
  return { previous, next };
}

/**
 * The hidden personas after switching one; the last visible persona stays.
 * @param {Set<string>} hidden
 * @param {string} persona
 * @param {string[]} all
 * @returns {Set<string>}
 */
export function toggleHidden(hidden, persona, all) {
  const result = new Set(hidden);
  if (!result.delete(persona) && all.filter((id) => !hidden.has(id)).length > 1) {
    result.add(persona);
  }
  return result;
}

/** @param {string} persona @param {string[]} all @returns {Set<string>} */
export function onlyPersona(persona, all) {
  return new Set(all.filter((id) => id !== persona));
}

/**
 * The accessible name of a station: title, personas, validation, findings.
 * @param {JourneysData} data
 * @param {string} stageId
 * @param {Marks} stageMarksOf
 */
export function stageName(data, stageId, { validation, findings }) {
  const title = data.stages.find(({ id }) => id === stageId)?.title ?? stageId;
  const here = data.layout.stages[stageId]?.personas ?? [];
  const personas = personaOrder(data)
    .filter((persona) => here.includes(persona))
    .map((persona) => data.titles[`persona:${persona}`] ?? persona);
  const checked = validation
    ? `${STATUS_LABELS[validation.status] ?? validation.status}, ${validation.counts.passed} of ${validation.counts.total} steps passed`
    : "";
  const open = Object.entries(SEVERITY_LABELS)
    .filter(([severity]) => findings[severity])
    .map(
      ([severity, [one, many]]) => `${findings[severity]} ${findings[severity] === 1 ? one : many}`,
    );
  return [title, ...personas, checked, ...open].filter(Boolean).join(", ");
}
