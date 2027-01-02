// CHR-1621 — the validation and findings marks of the Use Cases tab: the chips (design `an-validation`, `an-severity`) and
// the loading of GET /api/validation and the open findings. Nothing here blocks the list or the storyboard: the marks
// appear when they are there, and a failed read only leaves its own marks out.

import { h, icon } from "./usecases-dom.js";
import { VALIDATION_LABELS, SEVERITY_ORDER, severityText, findingsByUseCase } from "./usecases-validation-data.js";

const VALIDATION_ICONS = { pass: "check_circle", partial: "clock_loader_40", fail: "cancel", blocked: "front_hand", stale: "history", open: "radio_button_unchecked" };
const SEVERITY_ICONS = { inconsistency: "error", gap: "warning", hint: "lightbulb" };
const RELOAD_DEBOUNCE_MS = 120;

/** A GET that sends the ETag of what is shown; `notModified` means it still holds. */
async function getTagged(url, etag) {
  let res;
  try {
    res = await fetch(url, etag ? { headers: { "if-none-match": etag } } : {});
  } catch {
    return { ok: false };
  }
  if (res.status === 304) return { ok: true, notModified: true };
  const body = await res.json().catch(() => null);
  if (!res.ok || body === null) return { ok: false }; // its marks are left out, nothing else is said
  return { ok: true, data: body, etag: res.headers?.get("etag") ?? undefined };
}

/** What is validated (GET /api/validation): per use case, or per step of one case. */
const fetchValidation = (project, useCase, etag) => getTagged(`/api/validation?${useCase ? `use_case=${encodeURIComponent(useCase)}&` : ""}project=${encodeURIComponent(project)}`, etag);

/** The open findings of the plan analysis. */
const fetchFindings = (project, etag) => getTagged(`/api/analysis?part=findings&project=${encodeURIComponent(project)}`, etag);

export function validationChip(state) {
  return h("span", { class: "an-validation", dataset: { validation: state } }, icon(VALIDATION_ICONS[state] ?? VALIDATION_ICONS.open), VALIDATION_LABELS[state] ?? state);
}

/** One `an-severity` per severity with open findings, worst first, at most `limit`; `words` names them ("2 gaps") instead of the bare number. */
export function severityMarks(counts, { limit = SEVERITY_ORDER.length, words = false } = {}) {
  return SEVERITY_ORDER.filter((s) => counts?.[s] > 0)
    .slice(0, limit)
    .map((s) =>
      h(
        "span",
        { class: "an-severity", dataset: { severity: s, severityCount: s }, ...(words ? {} : { role: "img", "aria-label": severityText(s, counts[s]) }) },
        icon(SEVERITY_ICONS[s]),
        words ? severityText(s, counts[s]) : String(counts[s]),
      ),
    );
}

/**
 * The three reads behind the marks, each fetched with the ETag of what is shown.
 * `validation`: id -> summary, `findings`: Map id -> counts, `caseData`: the response for the open case; null while not there.
 * @param {{ getProject: () => string | null, onChange: () => void }} options
 */
export function createMarks({ getProject, onChange }) {
  let caseId = null;
  let timer = null;

  function resource(fetch, read) {
    let held = null; // { key, etag, value }
    let request = 0;
    let failed = false; // the last read failed and there is nothing to show for it
    return {
      get: (key) => (held?.key === key ? held.value : null),
      /** Of the value for `key`: "ok", "loading" or "failed". */
      state: (key) => (held?.key === key ? "ok" : failed ? "failed" : "loading"),
      reset() {
        held = null;
        failed = false;
        request++;
      },
      async load(key) {
        const project = getProject();
        const at = ++request;
        failed = false;
        const res = await fetch(project, key, held?.key === key ? held.etag : undefined);
        if (at !== request || project !== getProject() || res.notModified) return;
        // A failed refresh keeps what is shown; a failed first read leaves the mark out.
        if (!res.ok) {
          if (held?.key === key) return;
          failed = true;
          return onChange();
        }
        const next = { key, etag: res.etag, value: read(res.data) };
        const same = JSON.stringify(plain(next.value)) === JSON.stringify(plain(held?.key === key ? held.value : null));
        held = next;
        if (!same) onChange();
      },
    };
  }
  const plain = (value) => (value instanceof Map ? [...value] : (value ?? null));

  const summaries = resource((project, _key, etag) => fetchValidation(project, null, etag), (data) => data.use_cases ?? {});
  const findings = resource((project, _key, etag) => fetchFindings(project, etag), (data) => findingsByUseCase(data.findings));
  const cases = resource((project, id, etag) => fetchValidation(project, id, etag), (data) => data);

  /** The responses the list filters work on. */
  const needed = ({ validation, hasFindings }) => [validation.length > 0 ? summaries : null, hasFindings ? findings : null].filter(Boolean);

  function refresh() {
    summaries.load("");
    findings.load("");
    if (caseId !== null) cases.load(caseId);
  }

  return {
    get validation() {
      return summaries.get("");
    },
    get findings() {
      return findings.get("");
    },
    caseData: (id) => cases.get(id),
    /** The case on screen changed: read its results (a case read before is asked again with its tag). */
    showCase(id) {
      caseId = id;
      return cases.load(id);
    },
    refresh,
    /** What keeps these filters from working: "failed", "loading" or null. */
    missing(filters) {
      const states = needed(filters).map((r) => r.state(""));
      return states.includes("failed") ? "failed" : states.includes("loading") ? "loading" : null;
    },
    /** Reads the failed responses these filters need again. */
    retry(filters) {
      for (const r of needed(filters)) if (r.state("") === "failed") r.load("");
    },
    /** The plan or a screen changed: one read per burst. */
    schedule() {
      clearTimeout(timer);
      timer = setTimeout(refresh, RELOAD_DEBOUNCE_MS);
    },
    reset() {
      clearTimeout(timer);
      caseId = null;
      summaries.reset();
      findings.reset();
      cases.reset();
    },
  };
}
