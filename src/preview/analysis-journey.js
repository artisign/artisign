// CHR-1246 — the journey map as a view of the Analysis tab. It loads its own data (`load`), so the shell only shows, hides
// and routes it.

import { h } from "./usecases-dom.js";
import { createJourneyMap } from "./analysis-map.js";
import { openAcknowledgeDialog } from "./analysis-dialog.js";
import { fetchAnalysis, acknowledgeFinding } from "./analysis-api.js";
import { fetchUseCaseComments } from "./api.js";
import { listUseCases } from "./usecases-api.js";
import { NOT_RUNNING_MESSAGE } from "./usecases-data.js";

/** GET /api/journeys, shaped like `fetchAnalysis`. */
export async function fetchJourneys(project, etag) {
  let res;
  try {
    res = await fetch(`/api/journeys?project=${encodeURIComponent(project)}`, etag ? { headers: { "If-None-Match": etag } } : {});
  } catch {
    return { ok: false, status: 0, message: NOT_RUNNING_MESSAGE };
  }
  if (res.status === 304) return { ok: true, notModified: true };
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) return { ok: false, status: res.status, message: body?.message ?? res.statusText };
  return { ok: true, data: body, etag: res.headers.get("etag") ?? undefined };
}

/** The latest open thing an agent wrote on the use case's cards. */
export async function latestAgentNote(project, useCase) {
  const { comments } = await fetchUseCaseComments(project);
  const own = `use_case:${useCase}`;
  // The status of a thread is its root's: a reply has the status of its root.
  const resolved = new Set(comments.filter((c) => !c.parent_id && c.resolved).map((c) => c.id));
  const note = comments
    .filter((c) => c.author === "agent" && c.text && !resolved.has(c.parent_id ?? c.id))
    .filter((c) => c.node_id === own || c.node_id?.startsWith(`${own}/`))
    .sort((a, b) => (a.ts < b.ts ? -1 : 1))
    .at(-1);
  return note ? { text: note.text, by: note.agent ?? "an agent", at: note.ts } : null;
}

/**
 * @param {{ project: () => string | null, onGo: (target: Record<string, any>) => void,
 *   onFilters: (filters: Record<string, string>) => void, now?: () => number,
 *   onFold?: (fold: boolean) => void, prefs: { getItem: Function, setItem: Function } }} args
 */
export function createJourneyView({ project, projectName, held, onGo, onFilters, onCount, now, onFold, prefs }) {
  const el = h("div", { class: "an-journey" });
  const drafts = new Map();
  let filters = {};
  const map = createJourneyMap({
    rootEl: el,
    project,
    projectName,
    held,
    api: { fetchJourneys, fetchAnalysis },
    onGo,
    onRoute: (hash) => {
      filters = Object.fromEntries(new URLSearchParams(hash.split("?")[1] ?? ""));
      onFilters(filters);
    },
    onFold,
    onData: onCount,
    prefs,
    now,
    agentNote: (useCase) => latestAgentNote(project(), useCase),
    personas: async (root) => {
      const res = await listUseCases(root, { limit: 1, include: ["personas"] });
      return new Map((res.ok ? (res.data.personas ?? []) : []).map((p) => [p.id, p]));
    },
    onAcknowledge: (id) => {
      const finding = map.finding(id);
      if (!finding) return;
      openAcknowledgeDialog({
        finding,
        draft: drafts.get(id) ?? "",
        onDraft: (text) => drafts.set(id, text),
        submit: (reason) => acknowledgeFinding(project(), id, reason),
        onClosed: (saved) => saved && void map.refresh(),
      });
    },
  });
  return {
    el,
    part: null,
    card: null,
    load: () => map.show(),
    count: () => map.count(),
    render: () => {},
    failed: () => false,
    /** The mode in them is the one that is shown, whatever the reason. */
    filters() {
      const selection = { ...filters };
      delete selection.view;
      return project() && map.mode() === "split" ? { view: "split", ...selection } : selection;
    },
    /** A route or a finding's place: the mode first, then what is selected. */
    setFilters({ view, stage, visit }) {
      filters = Object.fromEntries(Object.entries({ view, stage, visit }).filter(([, value]) => value));
      map.applyMode(view);
      map.select(stage ? `stage:${stage}` : visit ? `journey:${visit}` : null);
    },
    hide: () => map.hide(),
    reset() {
      filters = {};
      drafts.clear();
      map.reset();
    },
  };
}
