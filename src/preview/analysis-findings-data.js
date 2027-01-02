// CHR-1226 — what the findings view derives from the engine's answer: filters, sections, places. Pure; the preview computes no finding itself.

export const EMPTY_FILTERS = Object.freeze({ q: "", severity: [], check: [], group: null, persona: null, onJourney: false, acknowledged: false });

export const SEVERITIES = /** @type {const} */ ([
  { id: "inconsistency", label: "Inconsistency", plural: "Inconsistencies", icon: "error" },
  { id: "gap", label: "Gap", plural: "Gaps", icon: "warning" },
  { id: "hint", label: "Hint", plural: "Hints", icon: "lightbulb" },
]);

const CHECK_LABELS = {
  "mapping.missing_screen": "Step without its screen",
  "flow.missing_edge": "Missing flow",
  "flow.dead_end": "Dead end",
  "flow.unreachable": "Screen nobody reaches",
  "screen.unused": "Unused screen",
  "state.producer": "State nobody sets",
  "coverage.dimension": "Value not covered",
  "coverage.persona": "Persona without use case",
  "lifecycle.data_object.never_read": "Data nobody reads",
  "lifecycle.data_object.never_created": "Data nobody creates",
  "lifecycle.data_object.never_deleted": "Data nobody deletes",
  "vocabulary.near_duplicate": "Similar names",
  "cost.frequent_long_path": "Frequent long path",
  "cost.unknown_frequency": "Frequency unknown",
  "journey.off_journey.screen": "On no journey",
  "journey.off_journey.use_case": "On no journey",
  "journey.stage_without_use_case": "Stage without use case",
  "journey.state_missing_on_path": "Missing on the way",
  "journey.unmatched_meeting_point": "Meeting without counterpart",
  "journey.no_path_to_end": "No way to the end",
  "journey.unreachable_visit": "Visit nobody reaches",
  "journey.transition_without_flow": "Journey step without flow",
};
/** Two checks share a plain name; their sections say which is which. */
const SECTION_LABELS = { "journey.off_journey.screen": "Screens on no journey", "journey.off_journey.use_case": "Use cases on no journey" };

export const checkLabel = (checkId) => CHECK_LABELS[checkId] ?? checkId;
export const sectionLabel = (checkId) => SECTION_LABELS[checkId] ?? checkLabel(checkId);

const rank = (severity) => {
  const at = SEVERITIES.findIndex((s) => s.id === severity);
  return at === -1 ? SEVERITIES.length : at;
};

const allRefs = (finding) => [...finding.refs, ...(finding.related ?? [])];
/** `use_case:borrow/pick` and `use_case:join#guest/select` belong to the case `borrow`, `join`. */
const useCaseOf = (ref) => /^use_case:([^/#]+)/.exec(ref)?.[1] ?? null;

/** The stored title of a ref, or of the use case that owns it. */
export function titleOf(titles, ref) {
  const owner = useCaseOf(ref);
  return titles?.[ref] ?? (owner === null ? undefined : titles?.[`use_case:${owner}`]);
}

/** What a place is called on its chip. */
export function placeLabel(titles, ref) {
  const colon = ref.indexOf(":");
  if (colon === -1) return ref;
  const kind = ref.slice(0, colon);
  const rest = ref.slice(colon + 1);
  const [head, tail] = rest.split("/");
  if (kind === "use_case") {
    const variant = head.split("#")[1];
    const name = titleOf(titles, ref) ?? head.split("#")[0];
    return [variant ? `${name} (${variant})` : name, tail].filter(Boolean).join(", ");
  }
  if (kind === "journey") return [titles?.[`persona:${head}`] ?? head, tail].filter(Boolean).join(", ");
  if (kind === "dimension") return [head, titles?.[ref] ?? tail].filter(Boolean).join(", ");
  return titles?.[ref] ?? rest;
}

function matchesPersona(data, finding, persona) {
  return allRefs(finding).some((ref) => {
    const useCase = useCaseOf(ref);
    if (useCase !== null) return data.actors?.[useCase]?.includes(persona) ?? false;
    return ref === `persona:${persona}` || ref.startsWith(`journey:${persona}/`) || ref === `journey:${persona}`;
  });
}

/** The open findings that match every filter, in the order of the server. `useCase` and `finding` are optional, set from outside only. */
export function filterFindings(data, filters) {
  const needle = filters.q.trim().toLowerCase();
  return data.findings.filter((finding) => {
    if (finding.acknowledged) return false;
    if (filters.finding && finding.id !== filters.finding) return false;
    if (filters.useCase && !allRefs(finding).some((ref) => useCaseOf(ref) === filters.useCase)) return false;
    if (filters.severity.length > 0 && !filters.severity.includes(finding.severity)) return false;
    if (filters.check.length > 0 && !filters.check.includes(finding.check)) return false;
    if (filters.onJourney && !finding.on_journey) return false;
    if (filters.group !== null && !allRefs(finding).some((ref) => data.groups?.[useCaseOf(ref) ?? ""] === filters.group)) return false;
    if (filters.persona !== null && !matchesPersona(data, finding, filters.persona)) return false;
    if (needle === "") return true;
    // Found by what the chip shows, by the stored title and by the raw name.
    const places = allRefs(finding).flatMap((ref) => [placeLabel(data.titles, ref), titleOf(data.titles, ref) ?? "", ref.slice(ref.indexOf(":") + 1)]);
    return [finding.message, finding.id, ...places].some((text) => text.toLowerCase().includes(needle));
  });
}

/** The entries of the check list: counts under the current filter without the check filter itself. */
export function checkEntries(data, filters) {
  const byLabel = new Map();
  for (const { check } of filterFindings(data, { ...filters, check: [] })) {
    const label = checkLabel(check);
    const entry = byLabel.get(label) ?? { label, ids: [], count: 0 };
    if (!entry.ids.includes(check)) entry.ids.push(check);
    entry.count++;
    byLabel.set(label, entry);
  }
  return [...byLabel.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Up to `openLimit` findings one section per severity, above it one per check. */
export function sections(findings, { openLimit = 50 } = {}) {
  if (findings.length <= openLimit) {
    return SEVERITIES.map((s) => ({ key: s.id, label: s.plural, findings: findings.filter((f) => f.severity === s.id) })).filter((section) => section.findings.length > 0);
  }
  const byCheck = new Map();
  for (const finding of findings) {
    const section = byCheck.get(finding.check) ?? { key: finding.check, label: sectionLabel(finding.check), severity: finding.severity, findings: [], onJourney: 0 };
    if (rank(finding.severity) < rank(section.severity)) section.severity = finding.severity;
    section.findings.push(finding);
    if (finding.on_journey) section.onJourney++;
    byCheck.set(finding.check, section);
  }
  return [...byCheck.values()].sort((a, b) => rank(a.severity) - rank(b.severity) || b.findings.length - a.findings.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export function summary(data, filters) {
  const acknowledged = data.findings.filter((f) => f.acknowledged).length;
  return {
    open: data.findings.length - acknowledged,
    shown: filterFindings(data, filters).length,
    acknowledged,
    stale: data.stale_acknowledgements?.length ?? 0,
    notCheckable: data.not_checkable?.length ?? 0,
  };
}

const kindOf = (ref) => (ref.includes(":") ? ref.slice(0, ref.indexOf(":")) : "node");

/** The places a finding names, refs first, at most `limit` of them. */
export function placesOf(finding, limit = 4) {
  const unique = [...new Set(allRefs(finding))];
  return {
    places: unique.slice(0, limit).map((ref) => ({ ref, kind: kindOf(ref), missing: finding.check === "mapping.missing_screen" && ref === finding.refs[1] })),
    more: Math.max(0, unique.length - limit),
  };
}

/** Where one click on a ref leads; null for a kind without a place. */
export function placeTarget(ref) {
  if (!ref.includes(":")) {
    const dot = ref.indexOf(".");
    return dot === -1 ? null : { view: "screens", screen: ref.slice(0, dot), node: ref.slice(dot + 1) };
  }
  const kind = kindOf(ref);
  const rest = ref.slice(kind.length + 1);
  const [head, tail] = rest.split("/");
  switch (kind) {
    case "use_case": {
      const [useCase, variant] = head.split("#");
      return { view: "usecases", useCase, ...(variant ? { variant } : {}), ...(tail ? { step: tail } : {}) };
    }
    case "screen":
      return { view: "screens", screen: rest };
    case "stage":
      return { view: "analysis", section: "journey", stage: rest };
    case "journey":
      return { view: "analysis", section: "journey", journey: head, ...(tail ? { visit: tail } : {}) };
    case "data_object":
      return { view: "analysis", section: "objects", object: rest };
    case "persona":
      return { view: "analysis", section: "coverage", persona: rest };
    case "dimension":
      return { view: "analysis", section: "coverage", dimension: head, ...(tail ? { value: tail } : {}) };
    default:
      return null;
  }
}
