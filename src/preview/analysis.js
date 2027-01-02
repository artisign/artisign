// CHR-1226 — the Analysis tab's shell: the view switch, loading, errors and refresh. Each view (findings first, CHR-1226) is a module that
// names the part of /api/analysis it shows and renders it; a later view adds one entry to VIEW_FACTORIES and to ANALYSIS_VIEWS.
// A view that loads its own data has `load()` instead: the shell calls it on show and on every change, and `hide()` once another view is on.

import { h, icon } from "./usecases-dom.js";
import { ANALYSIS_VIEWS, analysisRouteFor } from "./analysis-route.js";
import { createFindingsView } from "./analysis-findings.js";
import { createJourneyView } from "./analysis-journey.js";
import { clampBarCenter } from "./canvas-insets.js";
import { TABLE_VIEW_FACTORIES } from "./analysis-adapters.js";

const VIEW_FACTORIES = { journey: createJourneyView, findings: createFindingsView, ...TABLE_VIEW_FACTORIES };
const VIEW_ICONS = { journey: "route", findings: "checklist", coverage: "grid_on", objects: "database", cost: "timer", graph: "hub" };
/** A view shows its own part, and all but Findings the findings beside it. */
const partsOf = (view) => (view.part === "findings" ? ["findings"] : [view.part, "findings"]);
/** The body stays empty this long before it says that it is working. */
const SLOW_MS = 300;
/** The floating bars the view switch has to keep clear of, and the room it leaves beside them. */
const BARS = "#tool-bar, #agent-bar, .an-card";
const BAR_GAP = 8;

/** The tab's dialog and popovers stand outside its root. */
const OWN_LAYERS = "#analysis-ack-dialog, [data-popover]";
/** A click follows its release at once; a release without a click (a drag) waits no longer than this. */
const CLICK_MS = 20;
const TEXT_FIELDS = "textarea, input:not([type=checkbox], [type=radio], [type=button], [type=submit]), [contenteditable]";
const CONTROLS = "button, a[href], summary, select, input, [role=button], [tabindex]";

/**
 * A press is never lost (CHR-1246): from pointerdown, or Space going down on a control, inside the tab until its click is
 * handled, new data waits, so that what is pressed is not redrawn under it. `waiting()` is a promise while a press is held,
 * else null; it resolves only when no press is held any more.
 */
function pressHold(doc, rootEl) {
  let press = null;
  let timer;
  /** The control Space is held on: a button acts only when it goes up. */
  let spaced = null;
  /** A pointer is down. It and Space hold on their own: the release of one says nothing about the other. */
  let pointing = false;
  const end = () => {
    spaced = null;
    pointing = false;
    clearTimeout(timer);
    press?.resolve();
    press = null;
  };
  const release = () => {
    if (!press || spaced || pointing) return;
    clearTimeout(timer);
    timer = setTimeout(end, CLICK_MS);
  };
  const on = (type, handle) => doc.addEventListener(type, handle, true);
  /** One press can end and the next begin at once: only a moment without any press ends the wait. */
  const untilFree = async () => {
    while (press) await press.promise;
  };
  const inside = (target) => rootEl.contains(target) || target.closest?.(OWN_LAYERS);
  const begin = () => {
    clearTimeout(timer); // the release of an earlier click must not end this press
    if (!press) {
      let resolve;
      const promise = new Promise((done) => (resolve = done));
      press = { promise, resolve };
    }
  };
  const unpoint = () => {
    pointing = false;
    release();
  };
  on("pointerdown", (event) => {
    if (!inside(event.target) || event.button !== 0) return spaced ? undefined : end();
    pointing = true;
    begin();
  });
  on("pointerup", unpoint);
  on("pointercancel", unpoint);
  // A pointer that was lost shows with the next move without a button, or with the next key.
  on("pointermove", (event) => event.buttons === 0 && unpoint());
  on("keydown", (event) => {
    const { target, key } = event;
    if (key === " " && event.repeat && spaced) return; // the same press
    end();
    if (key !== " " || !inside(target) || target.closest?.(TEXT_FIELDS) || !target.closest?.(CONTROLS)) return;
    spaced = target;
    begin();
  });
  on("keyup", (event) => {
    if (event.key !== " " || !spaced) return;
    spaced = null;
    release();
  });
  on("focusout", (event) => {
    if (event.target !== spaced) return;
    spaced = null;
    if (!pointing) end();
  });
  return { waiting: () => (press ? untilFree() : null), end };
}

/**
 * @param {{
 *   rootEl: HTMLElement,
 *   project: () => string | null,
 *   api: { fetchAnalysis: Function, acknowledgeFinding: Function, reopenFinding: Function },
 *   onGo: (target: Record<string, any>) => void,
 *   onRoute: (hash: string, opts: { replace: boolean }) => void,
 *   now?: () => number,
 *   canGo?: (target: Record<string, any>) => boolean,
 *   hasScreens?: () => boolean,
 *   [extra: string]: any,
 * }} options `canGo`: a place that cannot be opened yet is named, not linked. Further options reach every view's factory as they are.
 */
export function createAnalysisView({ rootEl, project, api, onGo, onRoute, now = Date.now, canGo = () => true, hasScreens = () => true, onView = () => {}, ...extra }) {
  let current = ANALYSIS_VIEWS[0].id;
  let shown = false;
  let loadedFor = null;
  /** The last answer per part, kept while the project stays. */
  const cache = new Map();
  /** The answers each view has drawn: a part another view has fetched meanwhile is new to it, even when the daemon says "not modified". */
  const drawn = new Map();
  let request = 0;
  let slowTimer = null;
  const press = pressHold(rootEl.ownerDocument, rootEl);

  const views = Object.fromEntries(
    ANALYSIS_VIEWS.map((v) => [
      v.id,
      VIEW_FACTORIES[v.id]({
        ...extra,
        held: press.waiting,
        project,
        api,
        onGo,
        canGo,
        now,
        hasScreens,
        onFilters: (filters) => onRoute(analysisRouteFor(v.id, filters), { replace: true }),
        onFilter: (filters) => showFindings(filters),
        onRoute,
        refresh: () => refresh(),
        onCount: () => draw(),
      }),
    ]),
  );

  const tabs = Object.fromEntries(
    ANALYSIS_VIEWS.map((v) => {
      const count = h("span", { class: "uc-view-tab-count" });
      const el = h(
        "button",
        { type: "button", class: "uc-view-tab", role: "tab", dataset: { analysisView: v.id }, onClick: () => select(v.id) },
        icon(VIEW_ICONS[v.id]),
        h("span", { class: "uc-view-tab-label" }, v.label),
        count,
      );
      return [v.id, { el, count }];
    }),
  );
  const switchEl = h("div", { class: "uc-view-switch-anchor an-switch" }, h("div", { class: "uc-view-switch", role: "tablist", "aria-label": "Analysis views" }, Object.values(tabs).map((t) => t.el)));
  const body = h("div", { class: "an-body" });
  rootEl.append(switchEl, body);

  // As the Use Cases switch: arrows and Home/End move between the tabs and open them; the arrows wrap.
  switchEl.addEventListener("keydown", (event) => {
    const ids = ANALYSIS_VIEWS.map((v) => v.id);
    const at = ids.indexOf(event.target.closest("[data-analysis-view]")?.dataset.analysisView);
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: ids.length - 1 }[event.key];
    if (at === -1 || next === undefined) return;
    event.preventDefault();
    const id = ids[(next + ids.length) % ids.length];
    select(id);
    tabs[id].el.focus();
  });

  const barEl = switchEl.firstElementChild;

  /**
   * As the Use Cases switch (CHR-1365): when the full switch would meet a bar, the tabs other than the selected one are their
   * icon alone. It stays centred on the window while it fits there, else it moves into the room between the bars.
   */
  function layoutSwitch() {
    const compact = (on) => {
      barEl.classList.toggle("is-compact", on);
      for (const v of ANALYSIS_VIEWS) {
        const { el, count } = tabs[v.id];
        if (on && v.id !== current) {
          el.dataset.tooltip = count.textContent ? `${v.label}, ${count.textContent}` : v.label;
          el.setAttribute("aria-label", el.dataset.tooltip);
        } else {
          delete el.dataset.tooltip;
          el.removeAttribute("aria-label");
        }
      }
    };
    compact(false);
    switchEl.style.left = "";
    const own = barEl.getBoundingClientRect();
    const frame = rootEl.getBoundingClientRect();
    if (!own.width || !frame.width) return; // not on screen
    const centre = frame.left + frame.width / 2;
    let left = frame.left + BAR_GAP;
    let right = frame.right - BAR_GAP;
    for (const bar of rootEl.ownerDocument.querySelectorAll(BARS)) {
      const box = bar.getBoundingClientRect();
      if (!box.width || box.bottom <= own.top || box.top >= own.bottom) continue;
      if (box.left + box.right < 2 * centre) left = Math.max(left, box.right + BAR_GAP);
      else right = Math.min(right, box.left - BAR_GAP);
    }
    const room = 2 * Math.min(centre - left, right - centre);
    if (own.width <= room) return;
    compact(true);
    const { width } = barEl.getBoundingClientRect();
    if (width > room) switchEl.style.left = `${clampBarCenter(centre, width, left, right) - frame.left}px`;
  }

  const view = rootEl.ownerDocument.defaultView;
  view.addEventListener("resize", layoutSwitch);
  view.document.fonts?.ready?.then(layoutSwitch); // the icon font changes the widths once loaded
  // The bars fold, are dragged and come and go with the view.
  const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(layoutSwitch);
  const moved = new view.MutationObserver(layoutSwitch);
  resized?.observe(barEl);
  for (const bar of view.document.querySelectorAll(BARS)) {
    resized?.observe(bar);
    moved.observe(bar, { attributes: true, attributeFilter: ["style", "hidden", "data-collapsed"] });
  }

  function select(id) {
    if (id === current) return;
    setView(id);
    onRoute(analysisRouteFor(id, views[id].filters()), { replace: false });
    if (shown) void refresh();
  }

  /** From another view to a finding: Findings with these filters only, as a history entry of its own. */
  function showFindings(filters) {
    setView("findings", filters);
    onRoute(analysisRouteFor("findings", views.findings.filters()), { replace: false });
    if (shown) void refresh();
  }

  /** Where each view was scrolled to when it was taken out: an element that leaves the page loses its position. */
  const scrolled = new Map();

  function attach(el) {
    const old = body.firstElementChild;
    if (old) scrolled.set(old, [...old.querySelectorAll("*")].filter((e) => e.scrollTop || e.scrollLeft).map((e) => [e, e.scrollTop, e.scrollLeft]));
    body.replaceChildren(el);
    for (const [e, top, left] of scrolled.get(el) ?? []) {
      e.scrollTop = top;
      e.scrollLeft = left;
      e.dispatchEvent(new Event("scroll")); // a long table draws what is visible there
    }
  }

  function draw() {
    const view = views[current];
    if (view.el.parentNode !== body) attach(view.el);
    onView(current);
    for (const v of ANALYSIS_VIEWS) {
      const selected = v.id === current;
      const count = views[v.id].count(cache.get(views[v.id].part)?.data ?? null);
      tabs[v.id].el.setAttribute("aria-selected", String(selected));
      tabs[v.id].el.tabIndex = selected ? 0 : -1;
      tabs[v.id].count.textContent = count === null ? "" : String(count);
    }
    layoutSwitch();
  }

  const state = (extra = {}) => ({
    data: cache.get(views[current].part)?.data ?? null,
    findings: cache.get("findings")?.data ?? null,
    error: null,
    slow: false,
    ...extra,
  });

  function paint(view, extra) {
    drawn.set(view, partsOf(view).map((part) => cache.get(part)));
    view.render(state(extra));
    layoutSwitch(); // the view's own card comes with what it draws
  }

  async function refresh() {
    if (press.waiting()) await press.waiting();
    const root = project();
    if (!root) return;
    if (loadedFor !== root) {
      cache.clear();
      loadedFor = root;
    }
    const view = views[current];
    for (const other of Object.values(views)) if (other !== view && other.load) other.hide();
    if (view.load) {
      request++; // a part still on its way belongs to the view that was left
      clearTimeout(slowTimer);
      draw();
      return view.load();
    }
    const parts = partsOf(view);
    const complete = parts.every((part) => cache.has(part));
    const mine = ++request;
    clearTimeout(slowTimer);
    if (!complete) {
      draw();
      view.render(state());
      slowTimer = setTimeout(() => {
        if (view === views[current]) view.render(state({ slow: true }));
      }, SLOW_MS);
    } else if (view.pending?.() || parts.some((part, i) => drawn.get(view)?.[i] !== cache.get(part))) {
      draw();
      paint(view);
    }
    const answers = await Promise.all(parts.map((part) => api.fetchAnalysis(root, part, cache.get(part)?.etag)));
    if (press.waiting()) await press.waiting(); // pressed while the answer was on its way
    if (mine !== request || project() !== root) return;
    clearTimeout(slowTimer);
    // An answer belongs to the view that asked: one that was left keeps it for when it is opened again.
    const left = view !== views[current];
    if (answers.every((res) => res.ok && res.notModified)) {
      if (left) return;
      if (view.failed()) view.render(state()); // the daemon answers again: only the notice goes
      view.settle?.();
      return;
    }
    let error = null;
    answers.forEach((res, i) => {
      if (!res.ok) error ??= res.message;
      else if (!res.notModified) cache.set(parts[i], { data: res.data, etag: res.etag });
    });
    draw();
    if (left) return;
    paint(view, { error });
    view.settle?.();
  }

  function setView(id, filters) {
    if (id !== current) views[current].settle?.();
    current = views[id] ? id : ANALYSIS_VIEWS[0].id;
    if (filters) views[current].setFilters(filters);
    draw();
  }

  return {
    async show() {
      shown = true;
      if (!views[current].load && loadedFor !== project()) views[current].render({ data: null, findings: null, error: null, slow: false });
      draw();
      await refresh();
    },
    hide() {
      shown = false;
      press.end();
      clearTimeout(slowTimer);
      for (const view of Object.values(views)) view.hide();
    },
    setView,
    view: () => current,
    filters: () => views[current].filters(),
    refresh,
    /** `/`: whether the view has a search field that now has the focus. */
    focusSearch: () => views[current].focusSearch?.() ?? false,
    /** Drops the data and the filters of the previous project. */
    reset() {
      request++;
      clearTimeout(slowTimer);
      cache.clear();
      loadedFor = null;
      for (const view of Object.values(views)) view.reset();
      draw();
      if (!shown) return;
      onRoute(analysisRouteFor(current), { replace: true });
      void refresh();
    },
    /** The cards of the views that have one, for the shell to wire dragging to. */
    cards: () => Object.values(views).flatMap((view) => (view.card ? [view.card] : [])),
  };
}
