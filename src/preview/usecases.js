// Use Cases tab — the controller. Owns the tab's state (section, filters, list, selected use case, pool), talks to the
// daemon through usecases-api.js, reacts to the SSE `usecases` events and wires the view modules together:
//   usecases-list.js (left list), usecases-storyboard.js, usecases-drawer.js, usecases-pool.js, usecases-forms*.js.
// Optional feature: nothing is fetched until the tab is first shown, every call is a read, and a project without a
// usecases/ folder gets the empty guide. The preview writes use-case data only through the tools API (set_use_cases,
// generate_personas, delete_entity) — never screens, the design system or flows.

import { h, icon } from "./usecases-dom.js";
import { createListPanel } from "./usecases-list.js";
import { createStoryboard } from "./usecases-storyboard.js";
import { renderCoverage } from "./usecases-coverage.js";
import { createStepDrawer } from "./usecases-drawer.js";
import { createViewSwitch, viewCounts } from "./usecases-view-switch.js";
import { createPoolsZoom } from "./usecases-pools-zoom.js";
import { poolCounts } from "./usecases-pool-shell.js";
import { createListCard } from "./usecases-list-card.js";
import { createObjectPool } from "./usecases-object-pool.js";
import { createPersonaPool } from "./usecases-persona-pool.js";
import { openUseCaseDialog, draftFromSource } from "./usecases-forms.js";
import { blankVariant } from "./usecases-variant-edit.js";
import { openPersonaDialog, openDimensionDialog, openObjectDialog, openGenerateDialog, refusalText } from "./usecases-forms-pool.js";
import { openEntityDialog, openRelationshipTypeDialog, openConstellationDialog } from "./usecases-forms-world.js";
import { confirmDialog } from "./usecases-dialog.js";
import { openMenu, closeMenu } from "./usecases-menu.js";
import * as api from "./usecases-api.js";
import {
  EMPTY_FILTERS,
  STATUSES,
  STATUS_LABELS,
  SORTS,
  buildQuery,
  buildGroupTree,
  groupAncestors,
  isCanonicalGroup,
  removeStepTarget,
  flattenTree,
  flattenFlat,
  indexById,
  GROUP_FIRST_PAGE,
  GROUP_PAGE,
  FLAT_PAGE,
  PAGE_MAX,
  hasMarkFilter,
  pageSize,
  warningSummary,
  plural,
  errorMessage,
  actorName,
  splitInvalidWarnings,
} from "./usecases-data.js";
import { avatar, statusDot } from "./usecases-parts.js";
import { actorKind } from "./usecases-world-parts.js";
import { renderLoadProblem, renderEntryNotice, savingPausedReason } from "./usecases-problem.js";
import { createWorldPool } from "./usecases-world-pool.js";
import { createMarks } from "./usecases-validation.js";
import { VALIDATION_LABELS, VALIDATION_ORDER, projectValidates, caseValidates, flowSentence, firstStepToOpen, matchesMarks } from "./usecases-validation-data.js";
import { flowOrder } from "./usecases-drawer-data.js";
import { avatarOf } from "./usecases-data.js";

const SECTIONS = [
  { id: "cases", label: "Use cases" },
  { id: "personas", label: "Personas" },
  { id: "world", label: "World" },
  { id: "objects", label: "Data objects" },
];
const RELOAD_DEBOUNCE_MS = 120;

/**
 * @param {{
 *   rootEl: HTMLElement,
 *   getProject: () => string | null,
 *   getProjectName: () => string,
 *   getScreens: () => { name: string }[],
 *   fetchRender: (screen: string, project: string) => Promise<any>,
 *   fetchScreenNodes: (screen: string, project: string) => Promise<{ ok: boolean, nodes?: { id: string }[] }>,
 *   openScreen: (screen: string, node: string | null) => void,
 *   onSectionChange?: (section: "cases" | "personas" | "world" | "objects") => void,
 *   onCaseChange?: () => void,
 *   coverageEl?: HTMLElement,
 *   onShowCoverage?: () => void,
 *   drawerEl?: HTMLElement,
 *   onDrawerChange?: (open: boolean) => void,
 * }} options `drawerEl` is the right slot's section for the step drawer (CHR-1303); `onDrawerChange` asks the shell to open or close it (the shell answers with `setDrawerShown`, or `closeDrawer` when the user closes it)
 */
export function createUseCasesView(options) {
  const { rootEl } = options;
  let project = null;
  let visible = false;
  let section = "cases";
  let reportedSection = "cases"; // the section last passed to `onSectionChange`
  let filters = { ...EMPTY_FILTERS };
  let sort = "group";
  let reloadTimer = null;
  let loadedFor = null;
  let listFolded = false; // the left card is folded to the list button (a case was picked); an unfolded list stays unfolded when a case is picked
  let autoSelected = false;
  let drawerShown = false; // the step drawer is open in the right slot (the shell tells: setDrawerShown)
  let coverageOpen = false; // the Coverage panel (CHR-1311) is shown in the right column; the shell tells (setCoverageShown), this view draws into `options.coverageEl`
  let reportedCase = "false|"; // the case state last passed to `onCaseChange`
  let shownInvalid = ""; // key of the set of unreadable files the toast last reported
  let pendingWorldError = ""; // a world-read error held back while a confirmation was visible
  let shownWorldError = ""; // the world-read error the toast last said, so a reload does not repeat it
  let writeToast = false; // the visible toast is a write's confirmation
  let pendingInvalid = null; // an invalid-files report held back while a confirmation was visible
  let poolProblem = ""; // the pool read failed outright (a file that is not JSON, the wrong shape): the tab says so instead of showing empty lists
  let listProblem = ""; // the same for the list read
  let listEntryWarnings = []; // skipped entries of personas.json / data-objects.json, from the list read
  let entryTotal = 0; // the real number of skipped entries in the list read (the list carries at most 10)
  let worldEntryWarnings = []; // skipped entries of world.json, from GET /api/world
  let unreadableFiles = { warnings: [], total: undefined }; // files the list read could not load
  let brokenReferences = []; // stages and journeys naming something that no longer exists, from the pool read

  const pool = emptyPool();
  const list = { req: 0, loading: false, error: "", total: 0, counts: null, facets: null, facetsTruncated: [], mode: "tree", tree: null, expanded: new Set(), groupState: new Map(), groupErrors: new Map(), ungrouped: { count: 0, rows: [], loading: false }, flat: { items: [], cursor: null, loading: false, error: "" }, activeKey: null };
  let detail = null; // { id, variantId, view, base, source, error, loading }
  const marks = createMarks({ getProject: () => project, onChange: () => onMarks() });
  let drawnCaseMarks = ""; // what the storyboard on screen shows of them

  // --- DOM skeleton --------------------------------------------------------------------------------------------

  // CHR-1304: the sections are tools of the shared tool bar now (app.js); this head only names the section and carries its "+".
  const sideTitle = h("span", { class: "uc-side-title" });
  const addButton = h("button", { type: "button", class: "chrome-icon-btn", id: "uc-add", onClick: () => addForSection() }, icon("add"));
  const sideHead = h("div", { class: "uc-side-head" }, sideTitle, h("span", { class: "uc-map-spacer" }), addButton);
  const side = h("aside", { class: "uc-side" }, sideHead);
  const toast = h("div", { class: "uc-toast", role: "status", hidden: true });
  const notice = h("div", { class: "uc-toast uc-notice", role: "status", hidden: true });
  const content = h("div", { class: "uc-content" });
  const main = h("main", { class: "uc-main" }, toast, notice, content);
  const root = h("div", { class: "uc-root" }, side, main);
  rootEl.append(root);

  // CHR-1305: the case list is the Stitch left card (a float card, or the list button while a case is open), not a column of the side bar.
  const listCard = createListCard({
    parent: rootEl.parentElement ?? rootEl, // beside the view, not in it: the view starts right of the tool bar's gutter, the card floats in window coordinates
    onNew: () => addForSection(),
    onFoldChange: (folded) => {
      listFolded = folded;
      syncListCard();
      renderCoverageSection(); // the Coverage tool does not apply while the list is unfolded
    },
  });
  // CHR-1327: the way between the four views, a pill under the view tabs. It floats in the app shell (centred on the window like the view tabs), not in this view.
  const viewSwitch = createViewSwitch({ parent: options.viewSwitchParent ?? rootEl.parentElement ?? rootEl, before: options.viewSwitchBefore ?? null, onGo: (next) => setSection(next, { focus: false }) });
  // CHR-1326: the pools lie on the same free-moving canvas as the use case; each pool keeps its own zoom and pan for the session.
  const poolsZoom = createPoolsZoom({ surfaceEl: rootEl, onChange: () => options.onZoomChange?.() });
  const casesPanelEl = h("div", { class: "uc-side-panel uc-list-panel", dataset: { section: "cases" } });
  listCard.bodyEl.append(casesPanelEl);

  const listPanel = createListPanel(casesPanelEl, {
    onQuery: (text) => {
      filters = { ...filters, query: text };
      loadList();
    },
    onFilterMenu: openFilterMenu,
    onClearFilter: (kind) => {
      filters = { ...filters, [kind]: EMPTY_FILTERS[kind] };
      loadList();
    },
    onToggleHasVariants: () => {
      filters = { ...filters, hasVariants: !filters.hasVariants };
      loadList();
    },
    onToggleHasFindings: () => {
      filters = { ...filters, hasFindings: !filters.hasFindings };
      loadList();
    },
    onSortMenu: openSortMenu,
    onOpenCase: (id) => {
      return openCase(id); // CHR-1346: picking a case leaves the card unfolded and the focus in the list
    },
    onToggleGroup: toggleGroup,
    onMore: loadMore,
    onActive: (key) => {
      list.activeKey = key;
    },
    onNeedMore: () => (hasMarkFilter(filters) ? undefined : loadMore(null)), // every page is read already; only Retry reads again
    onDrawn: () => options.onPresenceChange?.(), // CHR-1343: the rows are drawn again (scroll, filter): their avatars with them
    onRetry: (path) => loadMore(path),
  });

  // CHR-1312: the persona pool is a page of the pool shell (nav card + header + grid); the other pools still use the side bar.
  const personaPool = createPersonaPool({
    parent: rootEl,
    getPool: () => pool,
    handlers: { onGo: (next) => setSection(next), onNew: () => editPersona(null), onEdit: (id) => editPersona(id), onGenerate: () => generate("personas"), onEditDimension: (id) => editDimension(id) },
  });
  personaPool.onRedraw(() => renderPersonas());
  // CHR-1313: the World pool is a page of the same shell.
  const worldPool = createWorldPool({ parent: rootEl, getPool: () => pool, handlers: { onGo: (next) => setSection(next), ...worldHandlers() } });
  worldPool.onRedraw(() => renderWorld());
  // CHR-1314: the data objects pool is a page of the same shell.
  const objectPool = createObjectPool({
    parent: rootEl,
    getPool: () => pool,
    handlers: { onNew: () => editObject(null), onEdit: (id) => editObject(id) },
  });
  objectPool.onRedraw(() => renderObjects());
  // The use-case detail is the storyboard (CHR-1302): header, brief band, step cards with live screens, branch lanes, outcome.
  const storyboard = createStoryboard({ root: content, surfaceEl: rootEl, fetchRender: options.fetchRender, handlers: { onSelect: () => syncDrawer({ reveal: true }) }, onZoomChange: () => options.onZoomChange?.() });

  // CHR-1303: the step drawer of the selected step. The storyboard owns the selection, the shell owns the slot, this view joins them.
  const drawer = options.drawerEl
    ? createStepDrawer({
        host: options.drawerEl,
        fetchRender: options.fetchRender,
        handlers: {
          onClose: () => options.onDrawerChange?.(false),
          onStep: (stepId) => storyboard.select(stepId, { reveal: true }),
          onOpenScreen: (screen, node) => options.openScreen(screen, node),
          onPickTarget: (stepId) => pickTarget(stepId),
          onUnmap: (stepId) => unmapStep(stepId),
        },
      })
    : null;

  /** Brings the drawer in line with the selection: opens it for a selected step, redraws it, closes it when nothing is selected or the case is not on screen. */
  function syncDrawer({ reveal = false } = {}) {
    if (!drawer) return;
    // A pinned drawer waits through the load of another case: it shows the old one until the new flow is there.
    if (drawerShown && drawer.pinned() && detail?.loading && !detail.view) return;
    // CHR-1363: the drawer follows the case on screen, whether the list card is unfolded or folded (the card floats on the left, the drawer takes the right column: they never overlap). Only the Coverage tool needs the folded list.
    const stepId = caseOnScreen() ? storyboard.selected : null;
    if (stepId === null) {
      if (drawerShown) options.onDrawerChange?.(false);
      return;
    }
    if (!drawerShown) return options.onDrawerChange?.(true); // the shell answers with setDrawerShown(true), which comes back here
    drawer.show({ ...detailCtx(), project }, stepId);
    if (reveal) storyboard.reveal();
  }

  /** Arrow keys walk the flow while the drawer is open and the keys are on a step card or in the drawer. */
  rootEl.addEventListener("keydown", (event) => handleDrawerKey(event));
  options.drawerEl?.addEventListener("keydown", (event) => handleDrawerKey(event));
  function handleDrawerKey(event) {
    if (!drawerShown || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const target = /** @type {Element} */ (event.target);
    if (target.closest?.("input, textarea, select, [contenteditable]") || !(target.closest?.("[data-step]") || options.drawerEl?.contains(target))) return;
    const button = options.drawerEl?.querySelector(event.key === "ArrowLeft" ? '[data-sd="prev"]' : '[data-sd="next"]');
    event.preventDefault();
    if (button && !button.disabled) button.click();
  }

  // --- Pool ------------------------------------------------------------------------------------------------------

  function emptyPool() {
    // `world`: the stored world pool (GET /api/world); `constellations`: id -> name for the filter menu.
    return { worldError: "", world: { entities: [], relationship_types: [], constellations: [] }, constellations: new Map(), personas: [], dimensions: [], objects: [], personasById: new Map(), dimensionsById: new Map(), objectsById: new Map(), counts: null, usage: Object.assign(new Map(), { complete: false }), loaded: false };
  }

  async function loadPool() {
    const forProject = project;
    const [res, worldRes] = await Promise.all([api.listUseCases(forProject, { limit: 1, include: ["personas", "dimensions", "data_objects", "journeys"] }), api.fetchWorldSource(forProject)]);
    if (forProject !== project) return;
    poolProblem = res.ok ? "" : errorMessage(res);
    // The world pool has its own read, applied whatever the other one says; a failed one is said where the world shows (the World tab, the filter menu, a toast).
    const world = worldRes.ok ? worldRes.world : { entities: [], relationship_types: [], constellations: [] };
    const worldError = worldRes.ok ? "" : errorMessage(worldRes);
    worldEntryWarnings = worldRes.ok ? worldRes.warnings : [];
    reportWorldError(worldError);
    if (!res.ok) {
      // The tab's content says so (renderAll), with Retry; nothing of the last good read stays on show.
      Object.assign(pool, emptyPool(), { world, worldError, constellations: new Map(world.constellations.map((c) => [c.id, c.name])) });
      return;
    }
    const data = res.data;
    pool.world = world;
    pool.worldError = worldError;
    pool.constellations = new Map(world.constellations.map((c) => [c.id, c.name]));
    pool.personas = data.personas ?? [];
    pool.dimensions = data.dimensions ?? [];
    pool.objects = data.data_objects ?? [];
    pool.personasById = indexById(pool.personas);
    pool.dimensionsById = indexById(pool.dimensions);
    pool.objectsById = indexById(pool.objects);
    pool.counts = data.counts ?? { use_cases: 0, personas: 0, dimensions: 0, data_objects: 0 };
    pool.usage = Object.assign(new Map(Object.entries(data.facets?.persona ?? {})), { complete: !(data.facets_truncated ?? []).includes("persona") });
    pool.loaded = true;
    brokenReferences = (data.warnings ?? []).filter((w) => w.kind === "dangling_reference");
    reportFiles();
  }

  const poolView = () => pool;
  const loadProblem = () => poolProblem || listProblem;
  /** Marks every control of a pool page that opens an editor or a generator while saving is paused: focusable, with the reason as its title; the handlers refuse the click too. */
  function markPaused(root) {
    const reason = pausedReason();
    if (!reason) return;
    for (const el of root.querySelectorAll(".uc-persona-open, .uc-dim-name, .uc-h2-action, .uc-persona-new, .uc-pool-action, .uc-persona-row, .uc-io-pencil, .uc-page-head .uc-actions button, [data-opens]")) {
      if (el.disabled) continue;
      el.setAttribute("aria-disabled", "true");
      el.dataset.tooltip = reason;
    }
  }
  const pausedReason = () => savingPausedReason({ problems: [loadProblem(), pool.worldError], warnings: [...listEntryWarnings, ...worldEntryWarnings] });

  /** What a person has to look at: the whole-file problem as the tab's content, skipped entries as a notice above it (the toast keeps unreadable case files). */
  function renderProblems() {
    renderEntryNotice(notice, { warnings: [...listEntryWarnings, ...worldEntryWarnings], total: entryTotal + worldEntryWarnings.length, onRetry: retry });
  }

  async function retry() {
    await Promise.all([loadPool(), loadList()]);
    renderPools();
    renderAll();
  }
  const isEmptyProject = () => pool.loaded && pool.counts && pool.counts.use_cases === 0 && pool.counts.personas === 0 && pool.counts.dimensions === 0 && pool.counts.data_objects === 0;

  // --- List ------------------------------------------------------------------------------------------------------

  function listRows() {
    if (list.mode === "tree" && list.tree) {
      const rows = flattenTree({ roots: list.tree.roots, expanded: list.expanded, groupState: list.groupState, ungrouped: list.ungrouped });
      // A group whose last page failed shows the error row (with Retry) in place of its "Show N more" row.
      return rows.map((row) => (row.kind === "more" && list.groupErrors.has(row.path) ? { kind: "error", key: `e:${row.path}`, path: row.path, depth: row.depth, message: list.groupErrors.get(row.path) } : row));
    }
    return flattenFlat({ items: list.flat.items, withHeaders: sort === "group", total: list.total, loading: list.flat.loading, error: list.flat.error });
  }

  function renderList() {
    const rows = listRows();
    const labels = { persona: filters.persona ? actorName(filters.persona, pool.personasById) : "", constellation: filters.constellation ? (pool.constellations.get(filters.constellation) ?? filters.constellation) : "" };
    const empty = isEmptyProject();
    const emptyText = `${plural(0, "use case")} · ${plural(pool.counts?.personas ?? 0, "persona")}`;
    // The reason is said once, in the tab's content; the list only says that there is none.
    listPanel.update({ filters, sort, total: list.total, counts: list.counts, rows, selectedId: detail?.id ?? null, activeKey: list.activeKey, labels, loading: list.loading, error: list.error ? "Use cases could not be loaded." : "", empty: empty || Boolean(list.error), emptyText, marks: { validation: marks.validation, findings: marks.findings } });
  }

  function reportInvalidFiles(data) {
    const { entries, files } = splitInvalidWarnings(data.warnings);
    listEntryWarnings = entries;
    entryTotal = data.invalid_pool_entry_count ?? entries.length;
    unreadableFiles = { warnings: files, total: data.invalid_file_count }; // case files only; pool entries have invalid_pool_entry_count
    reportFiles();
  }

  /** The invalid-files toast shows when what it reports changes — not on every load — and never replaces a write's confirmation. */
  function reportFiles() {
    const warnings = [...unreadableFiles.warnings, ...brokenReferences];
    const total = unreadableFiles.total === undefined ? undefined : unreadableFiles.total + brokenReferences.length;
    const key = warnings.length ? JSON.stringify([total ?? warnings.length, warnings.map((w) => w.message ?? String(w))]) : "";
    if (key === shownInvalid || key === "") {
      pendingInvalid = null;
      shownInvalid = key === "" ? "" : shownInvalid;
      return;
    }
    const text = unreadableFiles.warnings.length > 0 ? "Some use case files could not be loaded." : "Some stages or journeys name something that no longer exists.";
    const report = { key, text, warnings, total };
    if (writeToast && !toast.hidden) {
      pendingInvalid = report; // shown when the confirmation goes away
      return;
    }
    showInvalid(report);
  }

  function showInvalid(report) {
    pendingInvalid = null;
    shownInvalid = report.key;
    showToast(report.text, report.warnings, 0, report.total);
  }

  function hideToast() {
    toast.hidden = true;
    if (writeToast) {
      writeToast = false;
      if (pendingInvalid) showInvalid(pendingInvalid);
    }
    // A held-back world error comes after the invalid-files report: once no toast is showing any more.
    if (toast.hidden && pendingWorldError) reportWorldError(pendingWorldError);
  }

  /** The world-read error toast: said once per message, and held back while a write's confirmation is visible. */
  function reportWorldError(message) {
    if (message === "" || message === shownWorldError) {
      pendingWorldError = "";
      if (message === "") shownWorldError = "";
      return;
    }
    if (writeToast && !toast.hidden) {
      pendingWorldError = message;
      return;
    }
    shownWorldError = message;
    pendingWorldError = "";
    showToast(`The world could not be read: ${message}`, []);
  }

  async function loadList() {
    const forProject = project;
    const req = ++list.req;
    const query = buildQuery(filters);
    const marked = hasMarkFilter(filters);
    list.loading = true;
    list.error = "";
    list.groupErrors = new Map();
    list.all = null; // the cases of an earlier run are gone for the mark filters
    const stale = () => req !== list.req || forProject !== project;
    const first = await api.listUseCases(forProject, { ...query, sort, limit: marked ? PAGE_MAX : sort === "group" ? 1 : FLAT_PAGE });
    if (stale()) return;
    list.loading = false;
    listProblem = first.ok ? "" : errorMessage(first);
    if (!first.ok) {
      list.error = listProblem;
      listEntryWarnings = [];
      entryTotal = 0;
      // Nothing of an earlier read stays on show next to the problem.
      list.total = 0;
      list.mode = "flat";
      list.tree = null;
      list.flat = { items: [], cursor: null, loading: false, error: "" };
      // A filtered run says it in the list: the tab's content stays.
      if (marked) {
        list.flat.error = listProblem;
        list.error = listProblem = "";
      }
      renderList();
      renderAll();
      return;
    }
    const data = first.data;
    list.total = data.total ?? 0;
    list.counts = data.counts ?? list.counts;
    list.facets = data.facets ?? {};
    list.facetsTruncated = data.facets_truncated ?? [];
    pool.counts = data.counts ?? pool.counts;
    reportInvalidFiles(data);
    const groupComplete = !list.facetsTruncated.includes("group") && Object.keys(list.facets.group ?? {}).every(isCanonicalGroup);

    if (marked) {
      // The server does not know these filters: the list is flat, every page of the others is read and matched here.
      list.mode = "flat";
      list.tree = null;
      const all = [...(data.use_cases ?? [])];
      let cursor = data.next_cursor;
      let error = "";
      while (cursor !== undefined && error === "") {
        const page = await api.listUseCases(forProject, { ...query, sort, limit: PAGE_MAX, cursor });
        if (stale()) return;
        if (!page.ok) error = errorMessage(page);
        else all.push(...(page.data.use_cases ?? []));
        cursor = page.ok ? page.data.next_cursor : undefined;
      }
      list.flat = { items: [], cursor: null, loading: false, error };
      if (error === "") {
        list.all = all;
        applyMarkFilter();
      } else list.total = 0; // a run that failed has no cases to filter
    } else if (sort === "group" && groupComplete) {
      list.mode = "tree";
      list.tree = buildGroupTree(list.facets.group);
      const grouped = Object.values(list.facets.group ?? {}).reduce((sum, n) => sum + n, 0);
      const keep = new Set([...list.expanded].filter((path) => path === "" || list.tree.byPath.has(path)));
      if (detail?.view?.use_case) for (const path of groupAncestors(detail.view.use_case.group)) if (list.tree.byPath.has(path)) keep.add(path);
      // A search opens every group that holds a hit (the facets are those of the filtered result), so a hit is never hidden in a collapsed group.
      if (filters.query?.trim()) for (const group of Object.keys(list.facets.group ?? {})) for (const path of groupAncestors(group)) if (list.tree.byPath.has(path)) keep.add(path);
      list.expanded = keep;
      // A reload keeps the rows already loaded (so the list does not collapse and the scroll position stays) and
      // refetches the same number of rows per expanded group and for "No group".
      const previous = list.groupState;
      const previousUngrouped = list.ungrouped.rows;
      const ungroupedCount = Math.max(0, list.total - grouped);
      if (filters.query?.trim() && ungroupedCount > 0) list.expanded.add("");
      list.groupState = new Map([...previous].filter(([path]) => path !== "" && list.expanded.has(path)));
      list.ungrouped = { count: ungroupedCount, rows: previousUngrouped.slice(0, ungroupedCount), loading: false };
      renderList();
      await Promise.all([...list.expanded].map((path) => reloadGroup(path, path === "" ? previousUngrouped.length : (previous.get(path)?.rows.length ?? 0), req)));
      if (stale()) return;
    } else {
      list.mode = "flat";
      list.tree = null;
      list.flat = { items: [], cursor: null, loading: false, error: "" };
      if (sort === "group") {
        const page = await api.listUseCases(forProject, { ...query, sort, limit: FLAT_PAGE });
        if (stale()) return;
        if (page.ok) {
          list.flat.items = page.data.use_cases ?? [];
          list.flat.cursor = page.data.next_cursor ?? null;
        } else {
          // The error row offers Retry; nothing retries by itself.
          list.flat.error = errorMessage(page);
        }
      } else {
        list.flat.items = data.use_cases ?? [];
        list.flat.cursor = data.next_cursor ?? null;
      }
    }
    renderList();
    renderAll();
    if (!autoSelected && !detail) await autoSelectFirst(req);
    if (filters.query?.trim()) await selectFirstHit(req);
  }

  /** Filters the cases of the finished run; without the response a filter needs there are none to show yet. */
  function applyMarkFilter() {
    const missing = marks.missing(filters);
    const known = { validation: marks.validation, findings: marks.findings };
    list.flat.items = missing ? [] : list.all.filter((u) => matchesMarks({ states: filters.validation, hasFindings: filters.hasFindings }, u.id, known));
    list.total = list.flat.items.length;
    list.flat.loading = missing === "loading";
    list.flat.error = missing === "failed" ? "the marks could not be read" : "";
  }

  /** The validation or findings responses changed: the marks of the list and of the open case follow, nothing moves. */
  function onMarks() {
    // A run that is still reading its pages draws the list itself when it is done.
    if (!hasMarkFilter(filters)) renderList();
    else if (list.all) {
      applyMarkFilter();
      renderList();
    }
    syncCaseMarks();
  }

  /** Brings the case on screen up to the current marks; while the tab is hidden, `show` does it. */
  function syncCaseMarks() {
    if (!caseOnScreen() || JSON.stringify(caseMarks()) === drawnCaseMarks) return;
    storyboard.mark(detailCtx());
    drawnCaseMarks = JSON.stringify(caseMarks());
    drawer?.mark(detailCtx());
  }

  /** What the open case shows: null in a project (and case) without results and findings. Steps are those of the shown flow, in its order. */
  function caseMarks() {
    const id = detail?.id;
    const useCase = detail?.view?.use_case;
    if (!useCase) return null;
    const data = marks.caseData(id)?.steps ? marks.caseData(id) : null;
    const prefix = `use_case:${id}${detail.variantId ? `#${detail.variantId}` : ""}/`;
    const steps = data ? Object.fromEntries(flowOrder(useCase).map(({ step }) => [step.id, data.steps[prefix + step.id] ?? { status: "open" }])) : {};
    const validates = Boolean(data) && (projectValidates(marks.validation) || caseValidates(data.steps));
    // A case with a result anywhere marks every card of the shown flow, also of one nobody checked.
    const chips = caseValidates(data?.steps);
    return { status: validates ? data.status : null, steps: validates ? steps : null, chips, sentence: flowSentence(steps, chips), findings: marks.findings?.get(id) ?? null };
  }

  /** After a search: when the open case is not among the hits, the detail moves to the first hit (the open case stays when it is one of them). */
  async function selectFirstHit(req) {
    if (req !== list.req) return;
    const hits = (list.mode === "flat" ? list.flat.items : listRows().filter((row) => row.kind === "case").map((row) => row.u)).map((u) => u.id);
    if (hits.length === 0 || (detail?.id && hits.includes(detail.id))) return;
    await openCase(hits[0]);
  }

  /** Pages through `limit`-sized requests (never above PAGE_MAX, the most the tool returns) by cursor until `want` rows are in. */
  async function pageRows(query, want, startCursor, keep) {
    const rows = [];
    let cursor = startCursor;
    while (rows.length < want) {
      const res = await api.listUseCases(project, { ...query, limit: Math.min(PAGE_MAX, want - rows.length), ...(cursor !== undefined ? { cursor } : {}) });
      if (!res.ok) return { ok: false, rows, cursor, message: errorMessage(res) };
      rows.push(...(res.data.use_cases ?? []).filter(keep));
      cursor = res.data.next_cursor;
      if (cursor === undefined) break;
    }
    return { ok: true, rows, cursor };
  }

  /** (Re)load the first `count` rows of one group — at least the first page — by cursor, so a refresh of 600 loaded rows is 6 requests, not one over the tool's limit. */
  async function reloadGroup(path, count, req = list.req) {
    if (path === "") return reloadUngrouped(count, req);
    const node = list.tree?.byPath.get(path);
    if (!node || node.direct === 0) {
      list.groupState.set(path, { rows: [], cursor: undefined, loading: false });
      return;
    }
    const want = Math.min(node.direct, pageSize(node.direct, Math.max(GROUP_FIRST_PAGE, count)));
    list.groupState.set(path, { rows: list.groupState.get(path)?.rows ?? [], cursor: undefined, loading: true });
    renderList();
    const result = await pageRows({ ...buildQuery(filters), group: path, sort: "group" }, want, undefined, (u) => u.group === path);
    if (req !== list.req) return;
    if (result.ok) list.groupErrors.delete(path);
    else list.groupErrors.set(path, result.message); // the error row offers Retry (loadMore continues at the cursor)
    list.groupState.set(path, { rows: result.rows, cursor: result.cursor, loading: false });
    renderList();
  }

  async function reloadUngrouped(count, req) {
    const offset = list.total - list.ungrouped.count;
    const want = Math.min(list.ungrouped.count, pageSize(list.ungrouped.count, Math.max(GROUP_FIRST_PAGE, count)));
    list.ungrouped.loading = true;
    renderList();
    const result = await pageRows({ ...buildQuery(filters), sort: "group" }, want, String(offset), () => true);
    if (req !== list.req) return;
    list.ungrouped.rows = result.rows;
    list.ungrouped.loading = false;
    if (result.ok) list.groupErrors.delete("");
    else list.groupErrors.set("", result.message);
    renderList();
  }

  async function toggleGroup(path) {
    if (list.expanded.has(path)) list.expanded.delete(path);
    else {
      list.expanded.add(path);
      if (!list.groupState.get(path)?.rows.length && !(path === "" && list.ungrouped.rows.length)) await reloadGroup(path, 0);
    }
    renderList();
  }

  async function loadMore(path) {
    if (hasMarkFilter(filters)) {
      // Retry: the failed run, or a response the filters need.
      if (!list.all) return list.flat.error ? loadList() : undefined;
      marks.retry(filters);
      applyMarkFilter();
      return renderList();
    }
    const req = list.req;
    if (list.mode === "flat" || path === null) {
      // Without a cursor only a failed first page (no rows, an error) may load: that is Retry.
      const retryFirst = !list.flat.cursor && list.flat.error && list.flat.items.length === 0;
      if (list.flat.loading || (!list.flat.cursor && !retryFirst)) return;
      list.flat.loading = true;
      list.flat.error = "";
      renderList();
      const res = await api.listUseCases(project, { ...buildQuery(filters), sort, limit: FLAT_PAGE, ...(list.flat.cursor ? { cursor: list.flat.cursor } : {}) });
      if (req !== list.req) return;
      list.flat.loading = false;
      if (res.ok) {
        list.flat.items = list.flat.items.concat(res.data.use_cases ?? []);
        list.flat.cursor = res.data.next_cursor ?? null;
      } else {
        // Stop auto-paging: the error row offers Retry (a failing page must not become a request loop).
        list.flat.error = errorMessage(res);
      }
      renderList();
      return;
    }
    if (path === "") {
      const offset = list.total - list.ungrouped.count + list.ungrouped.rows.length;
      list.ungrouped.loading = true;
      list.groupErrors.delete("");
      renderList();
      const result = await pageRows({ ...buildQuery(filters), sort: "group" }, pageSize(list.ungrouped.count - list.ungrouped.rows.length, GROUP_PAGE), String(offset), () => true);
      if (req !== list.req) return;
      list.ungrouped.loading = false;
      list.ungrouped.rows = list.ungrouped.rows.concat(result.rows);
      if (!result.ok) list.groupErrors.set("", result.message);
      renderList();
      return;
    }
    const node = list.tree?.byPath.get(path);
    const state = list.groupState.get(path);
    if (!node || !state || state.loading) return;
    state.loading = true;
    list.groupErrors.delete(path);
    renderList();
    const result = await pageRows({ ...buildQuery(filters), group: path, sort: "group" }, pageSize(node.direct - state.rows.length, GROUP_PAGE), state.cursor, (u) => u.group === path);
    if (req !== list.req) return;
    if (!result.ok) list.groupErrors.set(path, result.message);
    list.groupState.set(path, { rows: state.rows.concat(result.rows), cursor: result.cursor, loading: false });
    renderList();
  }

  /** Opens the first use case of the list once (landing view) — and not again after the user chose or deleted one. */
  async function autoSelectFirst(req) {
    const open = async (id) => {
      autoSelected = true;
      listFolded = true; // the landing case is open: the list is its button
      await openCase(id);
    };
    if (list.mode === "flat") {
      const first = list.flat.items[0];
      if (first) await open(first.id);
      return;
    }
    let node = list.tree?.roots[0];
    while (node && node.direct === 0 && node.children.length > 0) node = node.children[0];
    if (!node) {
      if (list.ungrouped.count > 0) {
        list.expanded.add("");
        await reloadUngrouped(0, req);
        if (list.ungrouped.rows[0]) await open(list.ungrouped.rows[0].id);
      }
      return;
    }
    for (const path of groupAncestors(node.path)) list.expanded.add(path);
    await reloadGroup(node.path, 0, req);
    const first = list.groupState.get(node.path)?.rows[0];
    if (first) await open(first.id);
    renderList();
  }

  function scheduleReload() {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(async () => {
      if (!project) return;
      const hadDetail = Boolean(detail?.id); // a detail that loadList's auto-select opens is fresh already
      marks.refresh();
      await Promise.all([loadPool(), loadList()]);
      renderPools();
      if (hadDetail && detail?.id) await reloadDetail();
      options.onDataChanged?.();
    }, RELOAD_DEBOUNCE_MS);
  }

  // --- Filter and sort menus --------------------------------------------------------------------------------------

  async function openFilterMenu(kind, anchor) {
    if (kind === "validation") return openValidationMenu(anchor);
    if (kind === "screen") {
      const screens = options.getScreens().map((s) => s.name);
      return openMenu({
        anchor,
        label: "Screen",
        title: "Screens used by a step",
        items: screens.map((name) => ({ value: name, label: name, checked: filters.screen === name })),
        filterable: true,
        emptyText: "No screens.",
        onPick: (value) => {
          filters = { ...filters, screen: value };
          loadList();
        },
        onClear: filters.screen ? () => {
          filters = { ...filters, screen: "" };
          loadList();
        } : undefined,
        clearLabel: "Clear screen filter",
      });
    }
    if (kind === "constellation") {
      const known = new Map(pool.constellations);
      if (filters.constellation && !known.has(filters.constellation)) known.set(filters.constellation, filters.constellation);
      const clear = () => {
        filters = { ...filters, constellation: "" };
        loadList();
      };
      return openMenu({
        anchor,
        label: "Constellation",
        title: "Constellation · from the world pool",
        items: [...known].map(([value, label]) => ({ value, label, checked: filters.constellation === value })),
        filterable: true,
        emptyText: pool.worldError ? `The world could not be read: ${pool.worldError}` : "No constellations in the world yet.",
        note: "Matches the case and its variants. No counts: a case can hold in several worlds.",
        onPick: (value) => {
          filters = { ...filters, constellation: value };
          loadList();
        },
        onClear: filters.constellation ? clear : undefined,
        clearLabel: "Clear constellation filter",
      });
    }
    // Counts inside the current filters, except this one: with it applied the facet would show only the picked value.
    let facets = list.facets ?? {};
    if (filters[kind]) {
      const res = await api.listUseCases(project, { ...buildQuery({ ...filters, [kind]: "" }), limit: 1 });
      if (res.ok) facets = res.data.facets ?? facets;
    }
    const counts = facets[kind] ?? {};
    const truncated = (list.facetsTruncated ?? []).includes(kind);
    let entries = kind === "status" ? STATUSES.map((s) => [s, counts[s] ?? 0]) : Object.entries(counts);
    // The facets stop at 50 values. Every persona is known client-side, so that menu lists them all; for tags the menu's text
    // field offers what was typed as the filter value (the server matches tags case-insensitively).
    if (kind === "persona" && truncated) entries = pool.personas.map((p) => [p.id, counts[p.id]]);
    const items = entries.map(([value, count]) => ({ value, label: kind === "status" ? STATUS_LABELS[value] : kind === "persona" ? actorName(value, pool.personasById) : value, count, checked: filters[kind] === value, leading: kind === "persona" ? avatar(avatarOf(value, pool.personasById), "sm") : kind === "status" ? statusDot(value) : null, trailing: kind === "persona" ? actorKind(pool.personasById.get(value)?.kind) : null }));
    openMenu({
      anchor,
      label: kind[0].toUpperCase() + kind.slice(1),
      title: `${kind[0].toUpperCase() + kind.slice(1)} · counts within current filters`,
      items,
      filterable: kind !== "status",
      allowCustom: kind === "tag" && truncated,
      emptyText: `No ${kind} in these use cases.`,
      onPick: (value) => {
        filters = { ...filters, [kind]: value };
        loadList();
      },
      onClear: filters[kind] ? () => {
        filters = { ...filters, [kind]: "" };
        loadList();
      } : undefined,
      clearLabel: `Clear ${kind} filter`,
    });
  }

  function openValidationMenu(anchor) {
    const states = Object.values(marks.validation ?? {}).map((entry) => entry.status);
    openMenu({
      anchor,
      label: "Validation",
      multiple: true,
      returnFocus: () => casesPanelEl.querySelector('[data-filter="validation"]'),
      items: VALIDATION_ORDER.map((value) => ({ value, label: VALIDATION_LABELS[value], count: states.filter((s) => s === value).length, checked: filters.validation.includes(value) })),
      onPick: (value) => {
        const on = !filters.validation.includes(value);
        filters = { ...filters, validation: VALIDATION_ORDER.filter((s) => (s === value ? on : filters.validation.includes(s))) };
        loadList();
      },
      onClear: filters.validation.length > 0 ? () => {
        filters = { ...filters, validation: [] };
        loadList();
      } : undefined,
      clearLabel: "Clear validation filter",
    });
  }

  function openSortMenu(anchor) {
    openMenu({
      anchor,
      align: "end",
      width: 220,
      label: "Sort",
      items: SORTS.map((s) => ({ value: s.id, label: s.label, checked: sort === s.id })),
      onPick: (value) => {
        sort = value;
        loadList();
      },
    });
  }

  // --- Detail ----------------------------------------------------------------------------------------------------

  async function openCase(id, variantId = null) {
    const forProject = project;
    detail = { ...(detail?.id === id ? detail : {}), id, variantId, loading: true, error: "" };
    renderAll();
    renderList();
    marks.showCase(id); // not awaited: the marks appear when they are there
    const [view, base, source, suggest] = await Promise.all([api.getUseCase(forProject, id, variantId), variantId ? api.getUseCase(forProject, id) : Promise.resolve(null), api.fetchUseCaseSource(forProject, id), api.suggestUseCaseVariants(forProject, id, 1)]);
    if (forProject !== project || detail?.id !== id || detail.variantId !== variantId) return;
    if (!view.ok && view.code === "not_found" && variantId && base?.ok) {
      // The variant is gone, the case is not: show the base flow instead of a wrong "no longer exists".
      detail = { id, variantId: null, loading: false, error: "", view: base.data, base: base.data, source: source.ok ? source.useCase : null, suggest: suggest.ok ? suggest.data : null };
      showToast("That variant no longer exists. Showing the base flow.", [], 6000);
    } else if (!view.ok) {
      detail = { id, variantId, loading: false, error: view.code === "not_found" ? "This use case no longer exists." : view.message };
    } else {
      detail = { id, variantId, loading: false, error: "", view: view.data, base: base?.ok ? base.data : view.data, source: source.ok ? source.useCase : null, suggest: suggest.ok ? suggest.data : null };
    }
    // Reveal it in the list: its group path opens (the tree loads groups lazily).
    if (list.mode === "tree" && detail.view) {
      const open = groupAncestors(detail.view.use_case.group).filter((p) => list.tree?.byPath.has(p) && !list.expanded.has(p));
      for (const path of open) list.expanded.add(path);
      for (const path of open) if (!list.groupState.get(path)?.rows.length) await reloadGroup(path, 0);
    }
    renderList();
    renderAll();
  }

  async function reloadDetail() {
    if (!detail?.id) return;
    await openCase(detail.id, detail.variantId);
  }

  function detailCtx() {
    return {
      bundle: detail.view,
      base: detail.base,
      source: detail.source,
      suggest: detail.suggest,
      variantId: detail.variantId,
      pool,
      coverageOpen,
      marks: caseMarks(),
      paused: pausedReason(),
      handlers: {
        onVariant: (variantId) => openCase(detail.id, variantId),
        onEdit: () => editUseCase(detail.id),
        onOpenWorld: () => setSection("world"),
        onCopyId: () => copy(detail.id, "Id copied."),
        onCopy: (text) => copy(text),
        onAddVariant: () => editUseCase(detail.id, { variants: true, addVariant: true }),
        onShowCoverage: options.onShowCoverage, // CHR-1308: the variant menu's "Show coverage" opens the shell's Coverage panel
        onOpenPersonas: () => setSection("personas"),
        onOpenFindings: () => options.onOpenFindings?.(detail.id),
        onDelete: () => deleteUseCase(detail.id),
      },
    };
  }

  async function copy(text, message = "Copied.") {
    try {
      await navigator.clipboard.writeText(text);
      showToast(message, [], 1500);
    } catch {
      // A clipboard that is missing or refuses is tolerated.
    }
  }

  // --- Rendering -------------------------------------------------------------------------------------------------

  /** The left card: the list in cases, folded to the button while a case is open. Nothing open (or a deleted case) unfolds it. */
  function syncListCard() {
    const open = Boolean(detail?.id);
    listCard.setShown(visible && section === "cases");
    listCard.setFoldable(open);
    listCard.setFolded(listFolded);
    listCard.setCount(list.counts?.use_cases ?? pool.counts?.use_cases ?? list.total);
    viewSwitch.setShown(visible);
    viewSwitch.update({ section, counts: viewCounts(list.counts?.use_cases ?? pool.counts?.use_cases ?? list.total, poolCounts(pool)) });
    const paused = pausedReason();
    listCard.setNewPaused(paused, "New use case");
    options.onPresenceChange?.(); // CHR-1343: the fold moved the list rows or the list button
  }

  function renderAll() {
    renderSection();
    options.onPresenceChange?.(); // CHR-1343: the section or the open case changed what an agent's avatar hangs on
    options.onZoomChange?.(); // the content is swapped now: the zoom pill follows what is on screen (a pool or a problem has no flow to zoom)
  }

  function renderSection() {
    root.dataset.section = section;
    sideTitle.textContent = SECTIONS.find((s) => s.id === section)?.label ?? "";
    if (reportedSection !== section) {
      reportedSection = section;
      options.onSectionChange?.(section);
    }
    syncListCard();
    renderCoverageSection();
    if (drawerShown && !caseOnScreen()) syncDrawer(); // the case left the screen (a pool, a problem): its drawer goes with it
    root.dataset.shell = section === "personas" || section === "world" || section === "objects" ? "pool" : "";
    personaPool.setShown(visible && section === "personas");
    worldPool.setShown(visible && section === "world");
    objectPool.setShown(visible && section === "objects");
    addButton.hidden = section === "world" || section === "cases"; // the world is edited in its own dialogs; "+ New use case" is the list card's
    addButton.setAttribute("aria-label", section === "cases" ? "New use case" : section === "personas" ? "New persona" : "New data object");
    // Paused, not disabled: the button stays focusable and says why (a dialog would open on incomplete pools and its save would be refused).
    const paused = pausedReason();
    addButton.setAttribute("aria-disabled", paused ? "true" : "false");
    addButton.dataset.tooltip = paused || addButton.getAttribute("aria-label");
    renderProblems();
    if (!isPoolSection()) poolsZoom.detach();
    if (loadProblem() && section !== "world") {
      poolsZoom.detach();
      renderPersonas(); // while there is a problem these only say so in their sidebars
      renderObjects();
      return renderLoadProblem(content, { message: loadProblem(), onRetry: retry });
    } // not an empty list: the data is there, it cannot be read
    if (section === "personas") return renderPersonas();
    if (section === "objects") return renderObjects();
    if (section === "world") return renderWorld();
    if (isEmptyProject()) return renderGuide();
    if (!detail) {
      content.replaceChildren(h("div", { class: "uc-placeholder" }, list.loading ? "Loading…" : pool.counts?.use_cases === 0 ? h("div", null, h("p", null, "No use cases yet."), h("button", { type: "button", class: "chrome-btn", onClick: () => newUseCase() }, icon("add"), "New use case")) : "Select a use case."));
      return;
    }
    if (detail.loading && !detail.view) return content.replaceChildren(h("div", { class: "uc-placeholder" }, "Loading…"));
    if (detail.error) return content.replaceChildren(h("div", { class: "uc-placeholder" }, h("p", null, detail.error)));
    storyboard.show({ ...detailCtx(), project, keepOpen: drawer?.pinned() === true });
    drawnCaseMarks = JSON.stringify(caseMarks());
    syncDrawer();
  }

  const isPoolSection = () => section === "personas" || section === "world" || section === "objects";

  /** A pool page is on screen (the canvas has a block to zoom). */
  function poolOnScreen() {
    return visible && isPoolSection() && content.querySelector(".uc-pool-page") !== null;
  }

  /** A case is on screen in the storyboard, the list folded or not. */
  function caseOnScreen() {
    return visible && section === "cases" && Boolean(detail?.view) && !detail.error;
  }

  /** CHR-1311: the Coverage tool applies while a case is open in the storyboard (not on the unfolded list, not in a pool). */
  function coverageAvailable() {
    return visible && section === "cases" && listFolded && Boolean(detail?.view) && !detail.error;
  }

  /** Draws the Coverage panel's section and tells the shell when the tool's availability or the case it names changed. */
  function renderCoverageSection() {
    const available = coverageAvailable();
    if (drawerShown && !available) syncDrawer(); // the case left the screen (or the list unfolded, which the drawer survives): the drawer follows the case
    if (options.coverageEl) {
      if (coverageOpen && available && !detail.loading) renderCoverage(options.coverageEl, { ...detailCtx(), project });
      else if (!coverageOpen) options.coverageEl.replaceChildren();
    }
    const state = `${available}|${available ? detail.id : ""}`;
    if (state !== reportedCase) {
      reportedCase = state;
      options.onCaseChange?.();
    }
  }

  // A card or row reached by the keyboard comes into view: nothing scrolls any more, the block pans (as the use case's step cards, CHR-1326).
  content.addEventListener("focusin", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !poolOnScreen() || !target.matches(":focus-visible")) return;
    poolsZoom.reveal(target.closest(".uc-pool-card, .uc-object-card") ?? target);
  });

  /** The pool page just drawn is the block the canvas moves (its zoom and pan are the pool's own). */
  function attachPoolBlock() {
    poolsZoom.attach(section, visible ? content.querySelector(".uc-pool-page") : null);
  }

  function renderPersonas() {
    const problem = Boolean(loadProblem());
    personaPool.renderNav({ problem, paused: pausedReason() });
    markPaused(personaPool.nav.el);
    if (section === "personas" && !problem) {
      personaPool.renderPage(content, { usage: pool.usage });
      markPaused(content);
      attachPoolBlock();
    }
  }

  function renderObjects() {
    const problem = Boolean(loadProblem());
    objectPool.renderNav({ problem, paused: pausedReason() });
    markPaused(objectPool.nav.el);
    if (section === "objects" && !problem) {
      objectPool.renderPage(content);
      markPaused(content);
      attachPoolBlock();
    }
  }

  function renderWorld() {
    worldPool.renderNav({ problem: Boolean(pool.worldError), paused: pausedReason() });
    markPaused(worldPool.nav.el);
    if (section === "world") {
      worldPool.renderPage(content, { error: pool.worldError });
      markPaused(content);
      attachPoolBlock();
    }
  }

  function worldHandlers() {
    return {
      onNewEntity: () => editEntity(null),
      onEditEntity: (id) => editEntity(id),
      onNewRelationshipType: () => editRelationshipType(null),
      onEditRelationshipType: (id) => editRelationshipType(id),
      onNewConstellation: () => editConstellation(null),
      onEditConstellation: (id) => editConstellation(id),
      onGenerate: () => generate("constellations"),
      onEditDimension: (id) => editDimension(id),
      usageCount: async (id) => {
        const res = await api.listUseCases(project, { constellation: id, limit: 1 });
        return res.ok ? (res.data.total ?? 0) : null;
      },
    };
  }

  function renderPools() {
    syncListCard(); // the view switch's counts follow the pools
    if (section === "world") return renderWorld();
    if (section === "personas") renderPersonas();
    else if (section === "objects") renderObjects();
    else renderAll();
  }

  function renderGuide() {
    const name = options.getProjectName();
    const prompt = `Write use cases for the screens in ${name || "this project"}`;
    content.replaceChildren(
      h(
        "div",
        { class: "uc-guide" },
        h("h1", { class: "uc-guide-title" }, "Describe what people do with your screens"),
        h("p", { class: "uc-guide-lede" }, "Use case specs are optional. Without them this project works exactly as before. Add them when coding agents should build against concrete flows: who acts, which screen or element each step touches, and example data before and after."),
        h(
          "ol",
          { class: "uc-guide-steps" },
          h("li", null, h("span", { class: "uc-guide-num" }, "1"), h("div", null, h("p", null, "Say who uses the product. Write a few personas, or list the ways your users differ and generate them."), h("div", { class: "uc-guide-actions" }, h("button", { type: "button", class: "chrome-btn", onClick: () => editPersona(null) }, icon("person_add"), "New persona"), h("button", { type: "button", class: "uc-link-btn", onClick: () => { setSection("personas"); editDimension(null); } }, "Set up dimensions")))),
          h("li", null, h("span", { class: "uc-guide-num" }, "2"), h("div", null, h("p", null, "Write your first use case and point each step at a screen or a single element."), h("div", { class: "uc-guide-actions" }, h("button", { type: "button", class: "chrome-btn", onClick: () => newUseCase() }, icon("add"), "New use case")))),
          h("li", null, h("span", { class: "uc-guide-num is-icon" }, icon("smart_toy")), h("div", null, h("p", null, "Or let your AI tool do both. It reads your screens and writes personas, data objects and use cases here."), h("div", { class: "uc-prompt" }, h("code", null, prompt), h("button", { type: "button", class: "chrome-icon-btn chrome-icon-btn--sm", "aria-label": "Copy prompt", onClick: () => copy(prompt) }, icon("content_copy"))))),
        ),
      ),
    );
  }

  /** `total` is the real number of warnings when the tool capped the list (invalid_file_count, warning_count). */
  function showToast(text, warnings = [], autoHideMs = 0, total = warnings.length) {
    toast.replaceChildren(
      h("div", { class: "uc-toast-body" }, h("strong", null, text), warnings.length > 0 ? h("ul", null, warnings.slice(0, 5).map((w) => h("li", null, w.message ?? String(w)))) : null, total > 5 ? h("p", { class: "uc-muted" }, `… and ${total - 5} more`) : null),
      h("button", { type: "button", class: "chrome-icon-btn chrome-icon-btn--sm", "aria-label": "Dismiss", onClick: hideToast }, icon("close")),
    );
    toast.hidden = false;
    writeToast = false;
    clearTimeout(showToast.timer);
    if (autoHideMs > 0) showToast.timer = setTimeout(hideToast, autoHideMs);
  }

  /** Response of a write: warnings are shown. A save is never blocked by them; a delete's warnings list what it left dangling (it went through after a refusal or none). */
  function reportWrite(data, label) {
    const warnings = data.warnings ?? [];
    const deleted = /deleted\.$/.test(label);
    if (warnings.length > 0) showToast(`${label} ${warningSummary(warnings, data.warning_count, { deleted })}`, warnings, 0, data.warning_count ?? warnings.length);
    else showToast(label, [], 1800);
    writeToast = true;
  }

  // --- Writes ----------------------------------------------------------------------------------------------------

  const takenIds = (kind) => () => {
    if (kind === "use_case") return new Set([...(list.flat.items ?? []).map((u) => u.id), ...[...list.groupState.values()].flatMap((s) => s.rows.map((u) => u.id)), ...(detail?.id ? [detail.id] : [])]);
    if (kind === "persona") return new Set(pool.personas.map((p) => p.id));
    if (kind === "dimension") return new Set(pool.dimensions.map((d) => d.id));
    if (kind === "entity" || kind === "relationship_type" || kind === "constellation") return new Set((pool.world[kind === "entity" ? "entities" : kind === "constellation" ? "constellations" : "relationship_types"] ?? []).map((x) => x.id));
    return new Set(pool.objects.map((o) => o.id));
  };

  async function nodeIds(screen) {
    const res = await options.fetchScreenNodes(screen, project);
    return res.ok ? (res.nodes ?? []).map((n) => n.id) : [];
  }

  function useCaseDialogOptions(extra) {
    const groups = Object.keys(list.facets?.group ?? {});
    return {
      pool: poolView,
      screens: () => options.getScreens().map((s) => s.name),
      groups: () => groups,
      takenIds: takenIds("use_case"),
      exists: async (id) => {
        const res = await api.fetchUseCaseSource(project, id);
        return res.ok || res.status === 422; // a file that no longer validates is still a file: never overwrite it by accident
      },
      loadNodes: nodeIds,
      save: (payload) => api.setUseCases(project, { use_cases: [payload] }),
      newObject: async () => {
        await editObject(null);
        await loadPool(); // the dialog's select reads the pool now, not after the write's SSE event
      },
      ...extra,
    };
  }

  async function newUseCase() {
    if (pausedReason()) return;
    if (!pool.loaded) await loadPool();
    const saved = await openUseCaseDialog(useCaseDialogOptions({ mode: "new", source: null }));
    if (!saved) return;
    reportWrite(saved.data, "Use case created.");
    setSection("cases");
    await openCase(saved.id); // the list and pool follow with the write's own SSE event
  }

  async function editUseCase(id, focus = {}) {
    if (pausedReason()) return;
    // Always from the file as it is now: an edit sends whole arrays (shallow merge), so a stale copy would overwrite an agent's change.
    const res = await api.fetchUseCaseSource(project, id);
    if (!res.ok) return showToast(res.message, []);
    const source = res.useCase;
    const initialDraft = focus.addVariant ? Object.assign(draftFromSource(source), {}) : undefined;
    if (initialDraft) initialDraft.variants.push(blankVariant());
    const saved = await openUseCaseDialog(useCaseDialogOptions({ mode: "edit", source, focus, initialDraft }));
    if (!saved) return;
    reportWrite(saved.data, "Use case saved."); // the SSE event reloads list, pool and detail
  }

  async function unmapStep(stepId) {
    if (!detail?.id) return;
    const fresh = await api.fetchUseCaseSource(project, detail.id);
    if (!fresh.ok) return showToast(fresh.message, []);
    const result = removeStepTarget(fresh.useCase, stepId, detail.variantId);
    if (!result.changed) return showToast("Nothing to change: that step has no target in the stored use case any more.", []);
    const res = await api.setUseCases(project, { use_cases: [{ id: detail.id, ...result.patch }] });
    if (!res.ok) return showToast(res.message, []);
    reportWrite(res.data, result.where === "variant" ? "Step left unmapped in this variant." : "Step left unmapped.");
  }

  /** "Pick new target": a step a variant changed or added is edited in that variant's overrides, any other in the base steps. */
  function pickTarget(stepId) {
    const step = detail?.view?.use_case?.steps?.find((s) => s.id === stepId);
    if (detail?.variantId && (step?.change === "changed" || step?.change === "added")) return editUseCase(detail.id, { variantId: detail.variantId });
    return editUseCase(detail.id, { step: stepId });
  }

  async function deleteUseCase(id) {
    const title = detail?.view?.use_case?.title ?? id;
    const ok = await confirmDialog({ title: "Delete use case", text: `Delete "${title}"? Its file is removed. This cannot be undone here (the project history keeps it when auto-commit is on).`, confirmLabel: "Delete use case" });
    if (!ok) return;
    let res = await api.deleteUseCase(project, id);
    // A stage names the case: the same second choice as for a referenced pool entry.
    if (!res.ok && res.code === "conflict") {
      const force = await confirmDialog({ title: "Delete use case", text: `${refusalText(res.message, title)} Delete anyway leaves these references broken.`, confirmLabel: "Delete anyway", cancelLabel: "Keep it" });
      if (!force) return;
      res = await api.deleteUseCase(project, id, true);
    }
    if (!res.ok) return showToast(res.message, []);
    reportWrite(res.data, "Use case deleted.");
    detail = null;
    listFolded = false; // nothing is open any more: the list is the page again
    autoSelected = false;
    renderAll();
    renderList();
  }

  async function editPersona(id) {
    if (pausedReason()) return;
    let source = id ? pool.personasById.get(id) : null;
    if (id && !source) return;
    const saved = await openPersonaDialog({ mode: id ? "edit" : "new", source, pool: poolView, takenIds: takenIds("persona"), save: (payload) => api.setUseCases(project, { personas: [payload] }), remove: (pid, force) => api.deletePersona(project, pid, force), onOpenWorld: () => setSection("world") });
    if (!saved) return;
    reportWrite(saved.data, saved.deleted ? "Persona deleted." : "Persona saved.");
  }

  async function editDimension(id) {
    if (pausedReason()) return;
    const source = id ? pool.dimensionsById.get(id) : null;
    const saved = await openDimensionDialog({ mode: id ? "edit" : "new", source, scope: section === "world" ? "constellations" : "personas", pool: poolView, takenIds: takenIds("dimension"), save: (payload) => api.setUseCases(project, { dimensions: [payload] }), remove: (did, force) => api.deleteDimension(project, did, force) });
    if (!saved) return;
    reportWrite(saved.data, saved.deleted ? "Dimension deleted." : "Dimension saved.");
  }

  async function editObject(id) {
    if (pausedReason()) return;
    const source = id ? pool.objectsById.get(id) : null;
    const saved = await openObjectDialog({ mode: id ? "edit" : "new", source, pool: poolView, takenIds: takenIds("object"), save: (payload) => api.setUseCases(project, { data_objects: [payload] }), remove: (oid, force) => api.deleteDataObject(project, oid, force) });
    if (!saved) return;
    reportWrite(saved.data, saved.deleted ? "Data object deleted." : "Data object saved.");
  }

  async function generate(target = "personas") {
    if (pausedReason()) return;
    const saved = await openGenerateDialog({ pool: poolView, target, generate: (input) => api.generatePersonas(project, input) });
    if (!saved) return;
    reportWrite(saved.data, `${plural(saved.created, saved.target === "constellations" ? "constellation" : "persona")} generated.`);
  }

  /** "Used by 3 use cases." for the footer of a world dialog and its delete question; empty when the read fails. */
  const usageOf = (filter) => async (id) => {
    const res = await api.listUseCases(project, { ...filter(id), limit: 1 });
    return res.ok ? `Used by ${plural(res.data.total ?? 0, "use case")}.` : "";
  };

  async function editEntity(id) {
    if (pausedReason()) return;
    const source = id ? pool.world.entities.find((e) => e.id === id) : null;
    if (id && !source) return;
    const saved = await openEntityDialog({ mode: id ? "edit" : "new", source, pool: poolView, takenIds: takenIds("entity"), save: (payload) => api.setUseCases(project, { entities: [payload] }), remove: (eid, force) => api.deleteMainEntity(project, eid, force), usage: usageOf((eid) => ({ entity: eid })) });
    if (!saved) return;
    reportWrite(saved.data, saved.deleted ? "Entity deleted." : "Entity saved.");
  }

  async function editRelationshipType(id) {
    if (pausedReason()) return;
    const source = id ? pool.world.relationship_types.find((t) => t.id === id) : null;
    if (id && !source) return;
    const saved = await openRelationshipTypeDialog({ mode: id ? "edit" : "new", source, pool: poolView, takenIds: takenIds("relationship_type"), save: (payload) => api.setUseCases(project, { relationship_types: [payload] }), remove: (tid, force) => api.deleteRelationshipType(project, tid, force) });
    if (!saved) return;
    reportWrite(saved.data, saved.deleted ? "Relationship type deleted." : "Relationship type saved.");
  }

  async function editConstellation(id) {
    if (pausedReason()) return;
    const source = id ? pool.world.constellations.find((c) => c.id === id) : null;
    if (id && !source) return;
    const saved = await openConstellationDialog({ mode: id ? "edit" : "new", source, pool: poolView, takenIds: takenIds("constellation"), save: (payload) => api.setUseCases(project, { constellations: [payload] }), remove: (cid, force) => api.deleteConstellation(project, cid, force), usage: usageOf((cid) => ({ constellation: cid })) });
    if (!saved) return;
    reportWrite(saved.data, saved.deleted ? "Constellation deleted." : "Constellation saved.");
  }

  function addForSection() {
    if (pausedReason()) return;
    if (section === "cases") newUseCase();
    else if (section === "personas") editPersona(null);
    else editObject(null);
  }

  /** @param {string} next @param {{ focus?: boolean }} [opts] `focus: false`: leave the focus where it is (the view switch's tabs and the URL keep their own, CHR-1327) */
  function setSection(next, { focus = true } = {}) {
    section = next;
    closeMenu();
    renderAll();
    if (!focus) return;
    if (next === "personas") personaPool.focusSearch();
    else if (next === "world") worldPool.focusSearch();
    else if (next === "objects") objectPool.focusSearch();
  }

  // --- Public ----------------------------------------------------------------------------------------------------

  async function start() {
    if (!project) return;
    loadedFor = project;
    autoSelected = false;
    detail = null;
    list.expanded = new Set();
    list.groupState = new Map();
    shownInvalid = "";
    pendingInvalid = null;
    unreadableFiles = { warnings: [], total: undefined };
    brokenReferences = [];
    renderAll();
    marks.refresh();
    await Promise.all([loadPool(), loadList()]);
    renderPools();
    renderAll();
  }

  return {
    /** The tab was opened: loads on first show / after a project switch; later shows only re-render (live events keep it current). */
    async show() {
      visible = true;
      syncListCard();
      renderCoverageSection();
      personaPool.setShown(section === "personas");
      worldPool.setShown(section === "world");
      objectPool.setShown(section === "objects");
      if (isPoolSection() && content.querySelector(".uc-pool-page")) attachPoolBlock(); // back on the tab: the pool's block is the canvas again
      project = options.getProject();
      if (project && loadedFor !== project) await start();
      else syncCaseMarks(); // marks that arrived while the tab was hidden
    },
    hide() {
      visible = false;
      syncListCard();
      renderCoverageSection();
      syncDrawer(); // the tab left the screen: its drawer goes with it
      poolsZoom.detach();
      personaPool.setShown(false);
      worldPool.setShown(false);
      objectPool.setShown(false);
      closeMenu();
    },
    /** The section the tab shows (CHR-1304: the tool bar's pool tools read it for their pressed state). */
    section: () => section,
    /**
     * CHR-1343: what the agent avatars need to know about this tab — the section, the open case, whether the list is folded to its button, whether a case has a row in the list right now, and whether the open case shows a persona or data object (the rule `agent-entries.js` `entryAnchor` applies).
     */
    presence() {
      const useCase = detail?.view?.use_case;
      return {
        section,
        openCaseId: detail?.id ?? null,
        openVariantId: detail?.variantId ?? null,
        listFolded: listCard.isFolded(),
        hasCaseRow: (id) => [...casesPanelEl.querySelectorAll("[data-key]")].some((row) => /** @type {HTMLElement} */ (row).dataset.key === `c:${id}`),
        caseShows: (kind, id) => {
          if (!useCase) return false;
          if (kind === "persona") return (useCase.personas ?? []).includes(id) || (useCase.steps ?? []).some((step) => step.actor === id);
          return (useCase.outputs ?? []).some((output) => output.object === id) || (useCase.steps ?? []).some((step) => (step.data ?? []).some((d) => d.object === id));
        },
      };
    },
    /** Shows a section ("cases" is the case list and the open case). */
    setSection,
    /** CHR-1311: whether the Coverage tool applies, and the id of the case it would show. */
    coverageAvailable,
    openCaseId: () => (coverageAvailable() ? detail.id : null),
    /** The shell shows or hides the step drawer's section (CHR-1303): it draws the selected step on show. @param {boolean} on */
    setDrawerShown(on) {
      if (drawerShown === on) return;
      drawerShown = on;
      if (on) syncDrawer({ reveal: true });
      else drawer?.hide();
    },
    /** The user closed the drawer (or another panel took its place): the selection goes, the focus returns to the card. */
    closeDrawer({ restoreFocus = false } = {}) {
      const stepId = storyboard.selected;
      drawerShown = false;
      drawer?.hide();
      if (stepId === null) return;
      storyboard.select(null, { notify: false });
      if (restoreFocus) storyboard.focusStep(stepId);
    },
    /** The shell shows or hides the Coverage panel. */
    setCoverageShown(on) {
      coverageOpen = on;
      renderCoverageSection();
    },
    /** `/`: focus the search field of the current section. Returns whether there was one to focus. */
    focusSearch() {
      if (section === "cases") {
        listFolded = false; // `/` unfolds the card to search
        syncListCard();
        listPanel.focusSearch();
      } else (section === "personas" ? personaPool : section === "world" ? worldPool : objectPool).focusSearch();
      return true;
    },
    /** Forget everything of the previous project (project switch). */
    reset() {
      project = options.getProject();
      loadedFor = null;
      detail = null;
      marks.reset();
      poolsZoom.reset(); // another project's pools open at 100 % at their start position, not where the last project's were left (CHR-1326)
      syncDrawer();
      shownInvalid = "";
      pendingInvalid = null;
      unreadableFiles = { warnings: [], total: undefined };
      brokenReferences = [];
        filters = { ...EMPTY_FILTERS };
      Object.assign(pool, emptyPool());
      poolProblem = "";
      listProblem = "";
      listEntryWarnings = [];
      entryTotal = 0;
      worldEntryWarnings = [];
      list.req++;
      if (visible) start();
    },
    /** SSE `usecases` change event: { name: "personas" | "data-objects" | "cases/<id>" | "usecases" | "cases" }. */
    onChange(event) {
      // Also while the tab is hidden (once it has loaded): otherwise the list, the detail and the pool a later edit works from would be stale.
      if (!project || loadedFor !== project) return;
      // A recorded result changes the marks only: reading the case again would close what is open on it.
      if (/^validations(\/|$)/.test(event?.name ?? "")) return marks.schedule();
      scheduleReload();
    },
    /** A `flows`, `screen` or `design-system` change: findings and outdated checks follow it. */
    onPlanChange() {
      if (project && loadedFor === project) marks.schedule();
    },
    /** Reconnect after a dropped event stream: refetch everything shown. */
    resync() {
      if (project && loadedFor === project) scheduleReload();
    },
    /** Reverse entry: a short list of the use cases that map to a screen. A plain read that needs no loaded tab: a project without usecases/ answers with zero. */
    async forScreen(screen) {
      const forProject = options.getProject();
      if (!forProject) return { total: 0, items: [] };
      const res = await api.listUseCases(forProject, { screen, limit: 5, sort: "title" });
      return res.ok ? { total: res.data.total ?? 0, items: res.data.use_cases ?? [] } : { total: 0, items: [] };
    },
    /** Reverse entry: the whole list filtered to a screen. */
    async showScreen(screen) {
      project = options.getProject();
      filters = { ...EMPTY_FILTERS, screen };
      section = "cases";
      detail = null;
      autoSelected = false;
      loadedFor = project;
      await Promise.all([loadPool(), loadList()]);
      renderAll();
    },
    /** CHR-1226: opens one use case, its variant and the named step (the tab itself is shown by the caller). */
    async showStep(id, variantId, stepId) {
      await this.showTarget({ kind: "use_case", name: id, variant: variantId });
      if (detail?.id !== id) return; // another case was opened meanwhile: it stays, with its own read
      // Where the case failed in the app comes before the step Analysis named.
      await marks.showCase(id);
      if (detail?.id !== id) return;
      const steps = caseMarks()?.steps;
      const open = steps ? firstStepToOpen(steps, stepId) : stepId;
      if (open) storyboard.select(open, { reveal: true });
    },
    /** Opens one use case in the tab (the tab itself is shown by the caller). */
    async showCase(id) {
      project = options.getProject();
      if (loadedFor !== project) await start();
      section = "cases";
      listFolded = true;
      await openCase(id);
    },
    /**
     * CHR-1349 — follow takes the tab to what an agent works on (the tab itself is shown by the caller): a use case opens in the list's section (with its variant), a persona or data object shows its pool page. `kind: "usecases"` (a call on the use cases in general) leaves the tab where it is. The list stays as the user has it.
     * @param {{ kind: string, name: string, variant?: string }} target
     */
    async showTarget({ kind, name, variant }) {
      project = options.getProject();
      if (loadedFor !== project) await start();
      if (kind === "use_case") {
        autoSelected = true; // the case an agent works on, not the landing one
        if (section !== "cases") setSection("cases", { focus: false });
        if (detail?.id !== name || (detail.variantId ?? null) !== (variant ?? null)) await openCase(name, variant ?? null);
      } else if (kind === "persona" && section !== "personas") setSection("personas", { focus: false });
      else if (kind === "data_object" && section !== "objects") setSection("objects", { focus: false });
    },
    openCase,
    /** The zoom of the storyboard's flow, for the shell's zoom pill (CHR-1307): `state()` is null while no flow is on screen. */
    zoom: {
      state: () => (caseOnScreen() ? storyboard.zoom.state() : poolOnScreen() ? poolsZoom.state() : null),
      set: (zoom) => (caseOnScreen() ? storyboard.zoom.set(zoom) : poolOnScreen() ? poolsZoom.set(zoom) : undefined),
    },
    /** CHR-1328: the card comments need — the view the cards are in, the section and the case on screen, and a jump to one card (pan, and zoom to 100 % unless already higher). */
    comments: {
      rootEl,
      section: () => section,
      caseId: () => (caseOnScreen() ? detail.id : null),
      focusCard: (el) => (caseOnScreen() ? storyboard.focusOn(el) : poolOnScreen() ? poolsZoom.focusOn(el) : undefined),
    },
    /** The left card's parts, for the shell to wire dragging and resizing to (app.js). */
    listCard: { cardEl: listCard.cardEl, gripEl: listCard.gripEl, resizeEl: listCard.resizeEl, liveEl: listCard.liveEl },
    /** What the scale proof reads. */
    stats: () => ({ rendered: listPanel.renderedRows(), rows: listPanel.totalRows(), total: list.total, mode: list.mode }),
    isLoaded: () => loadedFor === project && pool.loaded,
    hasUseCases: () => (pool.counts?.use_cases ?? 0) > 0,
  };
}
