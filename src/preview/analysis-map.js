// CHR-1246 — the journey map, the first view of the Analysis tab (design `analysis-journey-map*`). It owns the DOM and the
// state; positions, counts and paths come from the pure modules beside it. The server computes the graph and the findings.

import { isPopoverOpen } from "./analysis-key.js";
import { h, icon, fill } from "./usecases-dom.js";
import { avatar } from "./usecases-parts.js";
import { avatarOf } from "./usecases-data.js";
import { placeTarget } from "./analysis-findings-data.js";
import {
  personaOrder,
  visibleData,
  mergedMeetings,
  fitView,
  revealPan,
  splitMeetings,
  interpolate,
  fadeAt,
  visitRef,
  TRANSITION_MS,
} from "./analysis-map-layout.js";
import {
  summary,
  offJourneyOf,
  stageMarks,
  visitMarks,
  stageFindings,
  showValidation,
  neighbours,
  toggleHidden,
  onlyPersona,
  stageName,
  STATUS_LABELS,
  STAGE_MARKS,
} from "./analysis-map-data.js";
import {
  mergedStations,
  splitStations,
  stagesOfVisits,
  edgePath,
  meetingPath,
  splitMeetingPath,
  pillHeight,
  slotY,
  easeGlide,
  placeLabels,
  wordSpots,
  HEAD,
} from "./analysis-map-draw.js";
import {
  panelShell,
  stageFacts,
  useCaseSection,
  missingUseCase,
  connectionsSection,
  findingsSection,
  agentSection,
  waysSection,
  offJourneyBody,
  VALIDATION_ICONS,
  SEVERITY_ICONS,
} from "./analysis-map-panel.js";

const SVG = "http://www.w3.org/2000/svg";
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2;
const MIN_FIT = 0.6;
const STATION_BOX = 108;
const FINDINGS_FAILED = "Findings could not be loaded";
const KIND_ICONS = {
  wait: "hourglass_top",
  loop: "replay",
  merge: "merge",
  sequence: "check",
  alternative: "alt_route",
};
const MEETING_ICONS = { invitation: "mail", request: "help", answer: "reply", joint: "handshake" };
const MEETING_WORDS = {
  invitation: "Invitation",
  request: "Request",
  answer: "Answer",
  joint: "Together",
};
const LAST_PERSONA = "At least one persona stays visible";

const svg = (tag, attrs = {}) => {
  const el = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  return el;
};
const faded = (el) => {
  el.setAttribute("data-map-fade", "");
  return el;
};

/**
 * @param {{
 *   rootEl: HTMLElement,
 *   project: () => string | null,
 *   api: { fetchJourneys: Function, fetchAnalysis: Function },
 *   onGo: (target: Record<string, any>) => void,
 *   onRoute: (hash: string, opts: { replace: boolean }) => void,
 *   onAcknowledge?: (findingId: string) => void,
 *   agentNote?: (useCase: string) => Promise<{ text: string, by: string, at: string } | null>,
 *   personas?: (project: string) => Promise<Map<string, any>>,
 *   onFold?: (fold: boolean) => void,
 *   prefs: { getItem: (k: string) => string | null, setItem: (k: string, v: string) => void },
 *   now?: () => number,
 *   raf?: (callback: () => void) => unknown,
 *   reducedMotion?: () => boolean,
 * }} options `personas`: the project's personas by id, for the avatar's colour and emoji
 */
export function createJourneyMap({
  rootEl,
  project,
  projectName: displayName,
  held: pressed = () => null,
  api,
  onGo,
  onRoute,
  onData = () => {},
  onAcknowledge = () => {},
  agentNote,
  personas,
  onFold = () => {},
  prefs,
  now = () => performance.now(),
  raf = (callback) => requestAnimationFrame(callback),
  reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches,
}) {
  /** Hidden personas per project, for the session. */
  const filters = new Map();
  let shown = false;
  let loadedFor = null;
  let request = 0;
  let mode = "merged";
  let data = null;
  let findings = [];
  let people = new Map();
  let graph = null;
  let graphError = null;
  let etags = {};
  /** Why the last refetch of the journeys failed, while the map shows the older ones. */
  let staleError = null;
  let loadError = null;
  /** The findings could not be loaded: nothing may then read as "nothing found". */
  let findingsFailed = false;
  /** Answers that arrived during the change between the views; they are taken when it has ended. */
  let held = null;
  let graphRequest = 0;
  let selected = null; // { stage, persona, visit }
  let cursor = null; // the station that is the tab stop
  let activePersona = null;
  let panelKind = null; // "stage" | "off"
  let panelToken = 0;
  let expandedScreens = false;
  let hovered = null;
  let transition = null;
  let pendingSelect;
  /** `top` is the initial position: the map starts below the header card. */
  const view = { zoom: 1, x: 0, y: 0, top: 0, placed: false };
  const headerBottom = () => header.offsetTop + header.offsetHeight + 16;
  const atHome = () => view.placed && view.x === 0 && view.y === view.top;
  /** Where the stations of the drawn view are, by stage id or visit ref. */
  let stations = {};
  let rows = {};

  const hidden = () => filters.get(project()) ?? new Set();
  const findingsById = () => new Map(findings.filter((f) => !f.acknowledged).map((f) => [f.id, f]));
  const titles = () => data?.titles ?? {};
  const personaName = (id) => titles()[`persona:${id}`] ?? id;
  const av = (id) => {
    const found = avatarOf(id, people);
    return people.has(id) ? found : { ...found, text: personaName(id).slice(0, 1).toUpperCase() };
  };
  const colour = (id) => av(id).color || "var(--chrome-text-tertiary)";
  /** The display name the shell gives, else the folder's. */
  const projectName = () =>
    displayName?.() || ((project() ?? "").split(/[/\\]/).filter(Boolean).pop() ?? "");
  const stageTitle = (id) => data.stages.find((s) => s.id === id)?.title ?? id;
  const modeKey = () => `artisign.analysis.map-mode:${project()}`;
  const readMode = () => (prefs.getItem(modeKey()) === "split" ? "split" : "merged");
  /** The mode a route names, until the switch is used; else the stored one. */
  let routed = null;
  const wantedMode = () => routed ?? readMode();
  const go = (target) => target && onGo(target);
  const copy = (text) => void navigator.clipboard?.writeText(text).catch(() => {});

  /** Nobody sees "Not validated" in a project that never validated. */
  const named = (marks) => (showValidation(data) ? marks : { ...marks, validation: undefined });

  // ---- the frame -------------------------------------------------------

  const summaryEl = h("p", { class: "an-summary", "data-map-summary": "" });
  const modeButtons = ["merged", "split"].map((id) =>
    h(
      "button",
      { type: "button", dataset: { mapMode: id }, onClick: () => setMode(id) },
      id === "merged" ? "Merged" : "Split",
    ),
  );
  const toggles = h("div", {
    class: "jm-personas",
    role: "group",
    "aria-label": "Personas on the map",
  });
  const showAll = h("button", {
    type: "button",
    class: "jm-text-btn",
    dataset: { action: "show-all-personas" },
    onClick: () => setHidden(new Set()),
  });
  // Below 720 px the persona toggles are one chip that opens them as a list (design).
  const personaList = h("div", {
    class: "jm-persona-list",
    id: "analysis-persona-list",
    popover: "auto",
    "aria-label": "Personas",
  });
  const chipText = h("span");
  const chip = h(
    "button",
    {
      type: "button",
      class: "jm-toggle jm-persona-chip",
      popovertarget: "analysis-persona-list",
      "aria-expanded": "false",
      hidden: true,
      dataset: { action: "personas" },
    },
    icon("group"),
    chipText,
  );
  personaList.addEventListener("toggle", () => {
    const open = isPopoverOpen(personaList);
    chip.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const at = chip.getBoundingClientRect();
    personaList.style.left = `${at.left}px`;
    personaList.style.top = `${at.bottom + 4}px`;
  });
  function layoutPersonas() {
    const narrow = (rootEl.clientWidth || Infinity) < 720;
    if (narrow === !chip.hidden) return;
    chip.hidden = !narrow;
    if (narrow) return personaList.append(toggles);
    if (isPopoverOpen(personaList)) personaList.hidePopover();
    showAll.before(toggles);
  }
  const header = h(
    "header",
    { class: "an-header jm-header" },
    h(
      "div",
      { class: "jm-header-top" },
      h("div", null, h("h1", { class: "an-title" }, "Journey map"), summaryEl),
      h(
        "div",
        { class: "uc-segmented jm-modes", role: "group", "aria-label": "Show the journeys" },
        modeButtons,
      ),
    ),
    h("div", { class: "jm-filter" }, chip, personaList, toggles, showAll),
  );

  const linesLayer = svg("svg", { class: "jm-lines", "aria-hidden": "true", width: 1, height: 1 });
  const labelLayer = h("div", { class: "jm-layer" });
  const stationLayer = h("div", { class: "jm-layer" });
  const world = h("div", { class: "jm-world" }, linesLayer, stationLayer, labelLayer);
  const rowLayer = h("div", { class: "jm-rows" });
  // Focusable, so that the focus has a place when its station is gone.
  const viewport = h(
    "div",
    { class: "jm-viewport", "data-map-viewport": "", tabindex: "-1", role: "region", "aria-label": "Map" },
    world,
    rowLayer,
  );

  const strip = h("div", { class: "jm-strip", "data-map-strip": "", tabindex: "-1" });
  const notice = h("p", { class: "an-page-notice", role: "alert", hidden: true });
  const zoomValue = h("span", { class: "jm-zoom-value" });
  const zoomButton = (action, name, label, onClick) =>
    h(
      "button",
      {
        type: "button",
        class: "float-icon-btn",
        dataset: { action },
        "aria-label": label,
        onClick,
      },
      icon(name),
    );
  const zoomPill = h(
    "div",
    { class: "float-pill jm-zoom", role: "group", "aria-label": "Zoom" },
    zoomButton("zoom-out", "remove", "Zoom out", () => zoomBy(1 / 1.25)),
    zoomValue,
    zoomButton("zoom-in", "add", "Zoom in", () => zoomBy(1.25)),
    h(
      "button",
      { type: "button", class: "jm-text-btn", dataset: { action: "fit" }, onClick: () => fit() },
      icon("fit_screen"),
      "Fit",
    ),
  );
  const stagePanel = h("aside", {
    class: "float-card jm-panel",
    id: "analysis-map-panel",
    hidden: true,
  });
  const offPanel = h("aside", {
    class: "float-card jm-panel",
    id: "analysis-map-off",
    hidden: true,
    "aria-label": "On no journey",
  });
  const lists = h("div", { class: "visually-hidden" });
  const empty = h("div", { class: "jm-empty", hidden: true });
  const el = h(
    "div",
    { class: "jm" },
    header,
    viewport,
    strip,
    zoomPill,
    stagePanel,
    offPanel,
    lists,
    empty,
    notice,
  );
  rootEl.append(el);

  /** The Agent bar folds beside a panel, in the split view and on a narrow window (design). */
  const fold = () => {
    // From 1000 px on an open panel stands beside the map; header, strip and zoom end before it.
    if (panelKind !== null && (rootEl.clientWidth || Infinity) >= 1000) el.dataset.panel = "open";
    else delete el.dataset.panel;
    onFold(
      shown && (panelKind !== null || mode === "split" || (rootEl.clientWidth || Infinity) < 1100),
    );
  };

  // ---- loading ---------------------------------------------------------

  function forget() {
    request++;
    panelToken++;
    transition = null;
    data = null;
    findings = [];
    people = new Map();
    graph = null;
    graphError = null;
    etags = {};
    loadError = null;
    staleError = null;
    findingsFailed = false;
    held = null;
    selected = cursor = activePersona = panelKind = hovered = null;
    pendingSelect = undefined;
    Object.assign(view, { zoom: 1, x: 0, y: 0, top: 0, placed: false });
    stations = {};
  }

  async function refresh() {
    const root = project();
    if (!root) return;
    if (loadedFor !== root) {
      // A place asked for before the first load (a finding, a reloaded link) is still wanted.
      const wanted = loadedFor === null ? pendingSelect : undefined;
      forget();
      pendingSelect = wanted;
      loadedFor = root;
      mode = wantedMode();
      render();
    }
    const mine = ++request;
    const [journeys, found, who] = await Promise.all([
      api.fetchJourneys(root, etags.journeys),
      api.fetchAnalysis(root, "findings", etags.findings),
      personas?.(root).catch(() => null),
    ]);
    if (pressed()) await pressed();
    if (mine !== request || project() !== root) return;
    if (transition) {
      held = { journeys, found, who };
      return;
    }
    if (take({ journeys, found, who })) render({ animate: true });
    onData();
    if (panelKind === "stage") void loadGraph(true);
  }

  /** Takes the daemon's answers over; true when something to draw has changed. */
  function take({ journeys, found, who }) {
    let changed = false;
    if (journeys.ok && !journeys.notModified) {
      data = journeys.data;
      etags.journeys = journeys.etag;
      changed = true;
    }
    if (found.ok && !found.notModified) {
      findings = found.data.findings ?? [];
      etags.findings = found.etag;
      changed = true;
    }
    if (findingsFailed === found.ok) {
      findingsFailed = !found.ok;
      changed = true;
    }
    if (!found.ok) {
      findings = [];
      delete etags.findings; // the next good answer is taken whole
    }
    if (who && JSON.stringify([...who]) !== JSON.stringify([...people])) {
      people = who;
      changed = true;
    }
    // A failed refetch keeps the map and says so, until the next good answer.
    const stale = !journeys.ok && data ? journeys.message : null;
    if (stale !== staleError) {
      staleError = stale;
      changed = true;
    }
    const error = journeys.ok || data ? null : journeys.message;
    if (error !== loadError) {
      loadError = error;
      changed = true;
    }
    return changed;
  }

  function takeHeld() {
    if (!held) return;
    take(held);
    held = null;
    onData();
  }

  async function loadGraph(again = false) {
    if (graph && !again) return;
    const root = project();
    const mine = ++graphRequest;
    graphError = null;
    const res = await api.fetchAnalysis(root, "graph", etags.graph);
    if (pressed()) await pressed();
    if (mine !== graphRequest || project() !== root) return;
    if (res.ok && res.notModified) return;
    if (res.ok) {
      graph = res.data;
      etags.graph = res.etag;
    } else if (!graph) graphError = res.message;
    drawConnections();
  }

  // ---- drawing ---------------------------------------------------------

  const emptyKind = () => {
    if (loadError) return "error";
    if (!data) return "loading";
    if (!Object.keys(titles()).some((ref) => ref.startsWith("use_case:"))) return "no-use-cases";
    return data.journeys.length ? null : "no-journeys";
  };

  /** The data the map is drawn from, for the places a focused station leaves behind. */
  let drawnData = null;

  /** The visits of the journeys through a station, the ones after it first, then those before it, as station ids. */
  function nearby(source, id) {
    const split = id.startsWith("journey:");
    return (source?.journeys ?? []).flatMap((journey) => {
      const ids = journey.visits.map((v) => (split ? visitRef(journey.id, v.id) : v.stage));
      const at = ids.indexOf(id);
      return at < 0 ? [] : [...ids.slice(at + 1), ...ids.slice(0, at).reverse()];
    });
  }

  const firstControl = () =>
    [...el.querySelectorAll("button, a[href], input, [tabindex]")].find(
      (node) => !node.disabled && node.tabIndex >= 0 && !node.closest("[hidden]"),
    );

  /** Remembers what is focused; after a redraw that took it away, gives the focus to its successor, never to the body. */
  function holdFocus() {
    const before = document.activeElement;
    if (!el.contains(before)) return () => {};
    const station = before.closest(".jm-stage");
    const id = station?.dataset.mapStage ?? station?.dataset.mapVisit;
    const candidates = id ? nearby(drawnData, id) : [];
    const persona = before.closest("[data-map-persona]");
    const at = persona ? [...toggles.children].indexOf(persona) : -1;
    const emptied = empty.contains(before);
    const word = before.matches("button[data-map-label]") ? before.word.key : null;
    return () => {
      const active = document.activeElement;
      if (el.contains(active) && !active.closest("[hidden]")) return;
      if (before.isConnected && !before.closest("[hidden]")) return before.focus({ preventScroll: true });
      let next;
      if (id)
        next =
          (panelKind === "stage" && stationNode(cursor)) ||
          candidates.map(stationNode).find(Boolean);
      else if (persona) next = toggles.children[Math.min(at, toggles.children.length - 1)];
      else if (word)
        next = [...labelLayer.querySelectorAll('button[data-map-label]:not([data-label-state="hidden"])')].find(
          (node) => node.word.key === word,
        );
      next ??= emptied || viewport.hidden ? firstControl() : viewport;
      next?.focus({ preventScroll: true });
    };
  }

  function render(options) {
    const restore = holdFocus();
    draw(options);
    drawnData = data;
    restore();
  }

  function draw({ animate = false } = {}) {
    notice.textContent = staleError ?? "";
    notice.hidden = !staleError;
    const kind = emptyKind();
    header.hidden = viewport.hidden = strip.hidden = zoomPill.hidden = lists.hidden = kind !== null;
    empty.hidden = kind === null;
    if (kind !== null) {
      stagePanel.hidden = offPanel.hidden = true;
      panelKind = null;
      delete el.dataset.panel;
      fill(stationLayer);
      fill(labelLayer);
      fill(linesLayer);
      drawEmpty(kind);
      return;
    }
    fill(empty);
    delete empty.dataset.drawn;
    keepSelection();
    pruneHidden();
    const lost = findingsFailed && panelKind === "off" && offPanel.contains(document.activeElement);
    if (findingsFailed && panelKind === "off") panelKind = null; // its lists would read as "nothing"
    drawHeader();
    const before = animate && !reducedMotion() ? stations : null;
    if (mode === "merged") drawMerged();
    else drawSplit();
    // An untouched map stays below the header card, however tall that card is now.
    if (!view.placed || atHome()) {
      view.y = view.top = headerBottom();
      view.placed = true;
    }
    applyView();
    drawStrip();
    drawLists();
    drawPanel();
    fold();
    applyHover();
    placeWords();
    if (lost) strip.focus();
    if (before) glide(before);
  }

  /** New data moves a station: it glides there in 200 ms. */
  function glide(before) {
    for (const node of stationLayer.children) {
      const id = node.dataset.mapStage ?? node.dataset.mapVisit;
      const from = before[id];
      const to = stations[id];
      if (!from || !to || (from.x === to.x && from.y === to.y)) continue;
      node.animate?.(
        [{ translate: `${from.x - to.x}px ${from.y - to.y}px` }, { translate: "0 0" }],
        {
          duration: 200,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
        },
      );
      linesLayer.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
    }
  }

  function drawEmpty(kind) {
    // The same state is not built again: the focus stays on its button (as the views' empty state does).
    const drawing = `${kind}|${kind === "error" ? loadError : projectName()}`;
    if (empty.dataset.drawn === drawing) return;
    empty.dataset.drawn = drawing;
    const card = (...children) =>
      h("div", { class: "an-empty", dataset: { analysisEmpty: kind } }, ...children);
    const ask = (text) => [
      h("p", null, "Your AI tool writes the journeys. Paste this into it:"),
      h(
        "div",
        { class: "an-code jm-code" },
        h("code", null, text),
        h(
          "button",
          {
            type: "button",
            class: "float-icon-btn",
            dataset: { action: "copy-prompt" },
            "aria-label": "Copy",
            onClick: () => copy(text),
          },
          icon("content_copy"),
        ),
      ),
    ];
    if (kind === "loading")
      return fill(empty, h("p", { class: "an-loading", role: "status" }, "Loading"));
    if (kind === "error") {
      return fill(
        empty,
        card(
          h("h2", { class: "an-empty-title" }, "The journeys could not be loaded"),
          h("p", { class: "an-empty-text" }, loadError),
          h(
            "button",
            {
              type: "button",
              class: "dialog-btn",
              dataset: { action: "retry" },
              onClick: () => void refresh(),
            },
            "Retry",
          ),
        ),
      );
    }
    if (kind === "no-use-cases") {
      return fill(
        empty,
        card(
          h("h2", { class: "an-empty-title" }, "Nothing to analyse yet"),
          h(
            "p",
            { class: "an-empty-text" },
            "The analysis compares use cases with each other and with your screens: what is missing, what contradicts, what nobody gets to. It needs at least one use case.",
          ),
          ask(`Write use cases for ${projectName()}`),
        ),
      );
    }
    const cases = Object.keys(titles()).filter((ref) => ref.startsWith("use_case:")).length;
    const open = findings.filter((f) => !f.acknowledged).length;
    fill(
      empty,
      card(
        h("h2", { class: "an-empty-title" }, "No journeys yet"),
        h(
          "p",
          { class: "an-empty-text" },
          "A journey puts the use cases of one persona in order, from the first contact to the end. The map then shows where personas meet, which stage has no use case, and which use cases nobody gets to.",
        ),
        ask(`Write a journey for each persona in ${projectName()}`),
        findingsFailed && h("p", { class: "an-empty-text", role: "status" }, FINDINGS_FAILED),
        h(
          "div",
          { class: "an-empty-foot" },
          h(
            "span",
            null,
            `${cases} use case${cases === 1 ? " is" : "s are"} waiting for a journey.${open ? " The other checks already run." : ""}`,
          ),
          open > 0 &&
            h(
              "button",
              {
                type: "button",
                class: "dialog-btn",
                dataset: { action: "show-findings" },
                onClick: () => go({ view: "analysis", section: "findings" }),
              },
              `Show ${open} finding${open === 1 ? "" : "s"}`,
            ),
        ),
      ),
    );
  }

  const toggleNodes = new Map();

  function drawHeader() {
    const off = hidden();
    const order = personaOrder(data);
    const count = summary(data, off);
    const filtered = count.visibleJourneys < count.journeys;
    const parts = [
      `${filtered ? `${count.visibleJourneys} of ` : ""}${count.journeys} journey${count.journeys === 1 ? "" : "s"}, ${count.stages} stage${count.stages === 1 ? "" : "s"}.`,
    ];
    if (mode === "split")
      parts.push("Left to right is the order that transitions and meetings set, not time.");
    else {
      const seen = Object.entries(visibleData(data, off).stages)
        .filter(([, s]) => !s.dimmed)
        .map(([id]) => id);
      const gaps = data.stages.filter((s) => !s.use_case && seen.includes(s.id)).length;
      if (gaps) parts.push(`${gaps} stage${gaps === 1 ? " has" : "s have"} no use case.`);
      if (showValidation(data)) {
        const checked = seen.map((id) => data.validation[`stage:${id}`]).filter(Boolean);
        parts.push(
          `${checked.filter((v) => v.status === "pass").length} of ${checked.length} stages passed in the app.`,
        );
      }
    }
    summaryEl.textContent = parts.join(" ");
    for (const button of modeButtons)
      button.setAttribute("aria-pressed", String(button.dataset.mapMode === mode));

    layoutPersonas();
    const onCount = order.filter((id) => !off.has(id)).length;
    chipText.textContent = `Personas, ${onCount < order.length ? `${onCount} of ` : ""}${order.length}`;

    for (const [id, node] of toggleNodes) {
      if (!order.includes(id)) {
        node.remove();
        toggleNodes.delete(id);
      }
    }
    order.forEach((id, i) => {
      let node = toggleNodes.get(id);
      if (!node) {
        node = h("button", {
          type: "button",
          class: "jm-toggle",
          dataset: { mapPersona: id },
          onClick: (event) => choosePersona(id, event.altKey),
          onMouseenter: () => hover(id),
          onMouseleave: () => hover(null),
          onFocus: () => hover(id),
          onBlur: () => hover(null),
        });
        toggleNodes.set(id, node);
      }
      const on = !off.has(id);
      const last = on && order.length - off.size === 1;
      node.style.setProperty("--avatar-color", colour(id));
      node.setAttribute("aria-pressed", String(on));
      node.setAttribute("aria-disabled", String(last));
      if (last) node.setAttribute("title", LAST_PERSONA);
      else node.removeAttribute("title");
      const role = people.get(id)?.role;
      fill(
        node,
        on ? h("span", { class: "jm-toggle-line", "aria-hidden": "true" }) : icon("visibility_off"),
        avatar(av(id), "sm"),
        h("span", { class: "jm-toggle-name" }, personaName(id)),
        role && h("span", { class: "jm-muted" }, role),
      );
      if (toggles.children[i] !== node) toggles.insertBefore(node, toggles.children[i] ?? null);
    });
    showAll.hidden = off.size === 0;
    showAll.textContent = `Show all ${order.length}`;
  }

  // ---- stations ----

  function marksEl(marks, { validation, joint, noUseCaseText }) {
    const mark = (name, iconName, label, extra) =>
      faded(
        h(
          "span",
          {
            class: `jm-mark is-${name}`,
            "data-map-mark": name,
            role: "img",
            "aria-label": label,
            ...extra,
          },
          icon(iconName),
          name in SEVERITY_ICONS ? String(marks.findings[name]) : null,
        ),
      );
    return h(
      "span",
      { class: "jm-marks" },
      validation &&
        marks.validation &&
        mark(
          "validation",
          VALIDATION_ICONS[marks.validation.status] ?? VALIDATION_ICONS.open,
          STATUS_LABELS[marks.validation.status] ?? marks.validation.status,
          { "data-status": marks.validation.status },
        ),
      Object.keys(SEVERITY_ICONS).map(
        (severity) =>
          marks.findings[severity] > 0 &&
          mark(severity, SEVERITY_ICONS[severity], `${marks.findings[severity]} ${severity}`),
      ),
      findingsFailed &&
        faded(
          h(
            "span",
            { class: "jm-mark is-unavailable", role: "img", "aria-label": FINDINGS_FAILED, title: FINDINGS_FAILED },
            icon("sync_problem"),
          ),
        ),
      marks.firstValue && mark("first-value", STAGE_MARKS.firstValue.icon, STAGE_MARKS.firstValue.label),
      joint &&
        faded(
          h(
            "span",
            {
              class: "jm-mark is-joint",
              "data-map-joint": "",
              role: "img",
              "aria-label": STAGE_MARKS.joint.label,
            },
            icon(STAGE_MARKS.joint.icon),
          ),
        ),
      noUseCaseText &&
        faded(
          h(
            "span",
            { class: "jm-mark is-gap is-worded", title: "No use case" },
            icon("warning"),
            h("span", { class: "jm-mark-text" }, "No use case"),
          ),
        ),
    );
  }

  /** One station: title, marks and the pill with an avatar per persona. */
  function stationEl({ id, attr, place, title, label, here, marks, dimmed, gap, joint }) {
    const off = hidden();
    const node = h(
      "button",
      {
        type: "button",
        class: ["jm-stage", dimmed && "is-dimmed", gap && "is-gap"].filter(Boolean).join(" "),
        "aria-label": findingsFailed ? `${label}, ${FINDINGS_FAILED}` : label,
        tabindex: "-1",
        onClick: () => choose(id),
        onFocus: () => setCursor(id),
      },
      h("span", { class: "jm-stage-title", title: title }, title),
      dimmed
        ? h("span", { class: "jm-marks" })
        : marksEl(marks, { validation: showValidation(data), joint, noUseCaseText: gap }),
      h(
        "span",
        { class: "jm-pill" },
        !dimmed &&
          here.map((persona) =>
            off.has(persona)
              ? h("span", {
                  class: "jm-slot",
                  "data-map-hidden-slot": persona,
                  "aria-hidden": "true",
                })
              : h(
                  "span",
                  { class: "jm-avatar", "data-map-avatar": persona },
                  avatar(av(persona), "sm"),
                ),
          ),
      ),
    );
    node.setAttribute(attr, id);
    if (dimmed) node.dataset.dimmed = "true";
    if (selected && (attr === "data-map-visit" ? selected.visit === id : selected.stage === id))
      node.classList.add("is-selected");
    putStation(node, place);
    return node;
  }

  function putStation(node, place) {
    node.dataset.x = String(place.x);
    node.dataset.y = String(place.y);
    node.style.left = `${place.x - STATION_BOX / 2}px`;
    node.style.top = `${place.y - place.height / 2 - HEAD}px`;
    node.style.setProperty("--jm-pill", `${place.height}px`);
  }

  /** The width the columns may use: the last station ends beside the header's right edge, clear of the Agent bar. */
  function mergedWidth() {
    // Measured without the panel's share: opening it moves no station.
    const beside = el.dataset.panel;
    delete el.dataset.panel;
    const width = header.offsetWidth ? header.offsetLeft + header.offsetWidth + 84 : undefined;
    if (beside) el.dataset.panel = beside;
    return width;
  }

  function stageStation(id, place) {
    const off = hidden();
    const stage = data.stages.find((s) => s.id === id);
    const marks = stageMarks(data, findingsById(), id);
    const dimmed = place.personas.every((p) => off.has(p));
    return stationEl({
      id,
      attr: "data-map-stage",
      place,
      title: stageTitle(id),
      label: stageName(data, id, named(marks)),
      here: place.personas,
      marks,
      dimmed,
      gap: !stage?.use_case,
      joint: mergedMeetings(data, off).joint.includes(id),
    });
  }

  function visitStation(ref, place, stageOf) {
    const persona = place.personas[0];
    const id = stageOf[ref];
    const marks = visitMarks(data, findingsById(), ref);
    const alone = {
      ...data,
      layout: { ...data.layout, stages: { [id]: { personas: [persona] } } },
    };
    return stationEl({
      id: ref,
      attr: "data-map-visit",
      place,
      title: stageTitle(id),
      label: stageName(alone, id, named(marks)),
      here: [persona],
      marks,
      dimmed: false,
      gap: marks.noUseCase,
      joint: false,
    });
  }

  function rovingTab() {
    const nodes = [...stationLayer.children];
    const idOf = (node) => node.dataset.mapStage ?? node.dataset.mapVisit;
    const first = () =>
      idOf(
        [...nodes].sort(
          (a, b) =>
            stations[idOf(a)].x - stations[idOf(b)].x || stations[idOf(a)].y - stations[idOf(b)].y,
        )[0],
      );
    const wanted = selected ? (mode === "merged" ? selected.stage : selected.visit) : cursor;
    cursor =
      stations[wanted] && nodes.some((n) => idOf(n) === wanted)
        ? wanted
        : nodes.length
          ? first()
          : null;
    for (const node of nodes) node.tabIndex = idOf(node) === cursor ? 0 : -1;
  }

  function setCursor(id) {
    cursor = id;
    for (const node of stationLayer.children)
      node.tabIndex = (node.dataset.mapStage ?? node.dataset.mapVisit) === id ? 0 : -1;
  }

  /** Redraws the stations, keeping focus where it was. */
  function replaceStations(nodes) {
    const active = document.activeElement;
    const focused = stationLayer.contains(active)
      ? (active.dataset.mapStage ?? active.dataset.mapVisit)
      : null;
    stationLayer.replaceChildren(...nodes);
    rovingTab();
    if (focused !== null) stationNode(focused)?.focus({ preventScroll: true });
  }

  const stationNode = (id) =>
    [...stationLayer.children].find((n) => (n.dataset.mapStage ?? n.dataset.mapVisit) === id);

  /** Titles stay inside their column. */
  function titleWidth() {
    const xs = [...new Set(Object.values(stations).map((s) => s.x))].sort((a, b) => a - b);
    const step = Math.min(STATION_BOX + 6, ...xs.slice(1).map((x, i) => x - xs[i]));
    world.style.setProperty("--jm-title", `${step - 6}px`);
  }

  function drawMerged() {
    stations = mergedStations(data, mergedWidth());
    titleWidth();
    replaceStations(Object.entries(stations).map(([id, place]) => stageStation(id, place)));
    fill(rowLayer);
    drawConnectors(mergedLinks(stations));
    viewport.classList.remove("is-split");
  }

  function drawSplit() {
    const split = splitStations(data);
    stations = split.visits;
    rows = split.rows;
    titleWidth();
    const stageOf = stagesOfVisits(data);
    const visible = new Set(visibleData(data, hidden()).visits);
    replaceStations(
      Object.entries(stations)
        .filter(([ref]) => visible.has(ref))
        .map(([ref, place]) => visitStation(ref, place, stageOf)),
    );
    drawRowHeads();
    drawConnectors(splitLinks(stations));
    viewport.classList.add("is-split");
  }

  function drawRowHeads() {
    const off = hidden();
    fill(
      rowLayer,
      data.journeys
        .filter(({ id }) => !off.has(id))
        .map(({ id, visits }) => {
          const alone = visits.some((v) => v.start === "self");
          return faded(
            h(
              "div",
              { class: "jm-row-head", "data-map-row": id },
              avatar(av(id), "md"),
              h(
                "span",
                null,
                h("b", null, personaName(id)),
                h("span", { class: "jm-muted" }, alone ? "Starts alone" : "Starts by invitation"),
              ),
            ),
          );
        }),
    );
    placeRowHeads();
  }

  function placeRowHeads() {
    for (const node of rowLayer.children)
      node.style.top = `${view.y + view.zoom * (rows[node.dataset.mapRow]?.middle ?? 0)}px`;
  }

  // ---- lines ----

  const end = (place, persona) => ({
    x: place.x,
    y: slotY(place, persona),
    bottom: place.top + place.height,
  });

  /** Transitions of every visit, visible personas only. */
  function transitions() {
    const off = hidden();
    return data.journeys
      .filter(({ id }) => !off.has(id))
      .flatMap((journey) =>
        journey.visits.flatMap((visit) => {
          const from = visitRef(journey.id, visit.id);
          return neighbours(data, from).next.map((next) => ({
            persona: journey.id,
            from,
            to: next.visit,
            kind: next.kind,
            label: next.label,
          }));
        }),
      );
  }

  /** The lines, meetings and words of the merged view. */
  function mergedLinks(places) {
    const off = hidden();
    const stageOf = stagesOfVisits(data);
    const all = transitions();
    const edges = [];
    const labels = [];
    for (const edge of visibleData(data, off).edges) {
      let labelled = false;
      for (const persona of edge.personas) {
        const a = places[edge.from];
        const b = places[edge.to];
        const slot = Math.max(0, b.personas.indexOf(persona));
        const path = edgePath(end(a, persona), end(b, persona), { back: edge.return, slot });
        edges.push({
          from: edge.from,
          to: edge.to,
          kind: edge.kind,
          back: edge.return,
          persona,
          d: path.d,
        });
        if (labelled) continue;
        const same = all.filter(
          (t) =>
            stageOf[t.from] === edge.from &&
            stageOf[t.to] === edge.to &&
            t.kind === edge.kind &&
            t.label,
        );
        const words = [...new Set(same.map((t) => t.label))];
        if (!words.length) continue;
        labelled = true;
        labels.push({
          ...path.label,
          key: `${edge.from}>${edge.to}:${edge.kind}`,
          length: Math.abs(b.x - a.x),
          icon: KIND_ICONS[edge.kind],
          text: words.join(", "),
          from: same[0].from,
        });
      }
    }
    const meetings = mergedMeetings(data, off).links.map((link, i) => {
      const path = meetingPath(bottomed(places[link.from]), bottomed(places[link.to]), i);
      const word = MEETING_WORDS[link.kind] ?? link.kind;
      labels.push({
        ...path.label,
        key: `${link.from}>${link.to}:${link.kind}`,
        length: Math.abs(places[link.to].x - places[link.from].x),
        icon: MEETING_ICONS[link.kind],
        text: link.count > 1 ? `${link.count} ${word.toLowerCase()}s` : (link.label ?? word),
        meeting: true,
      });
      return { ...link, d: path.d };
    });
    return { edges, meetings, labels };
  }

  const bottomed = (place) => ({ ...place, bottom: place.top + place.height });

  /** The same for the split view, between visits. */
  function splitLinks(places) {
    const off = hidden();
    const edges = [];
    const labels = [];
    for (const t of transitions()) {
      const back = t.kind === "loop";
      const path = edgePath(end(places[t.from], t.persona), end(places[t.to], t.persona), { back });
      edges.push({ from: t.from, to: t.to, kind: t.kind, back, persona: t.persona, d: path.d });
      if (t.label)
        labels.push({
          ...path.label,
          key: `${t.from}>${t.to}:${t.kind}`,
          length: Math.abs(places[t.to].x - places[t.from].x),
          icon: KIND_ICONS[t.kind],
          text: t.label,
          from: t.from,
        });
    }
    const joined = new Set();
    const meetings = [];
    splitMeetings(data, off).forEach((link, i) => {
      if (link.kind === "joint") {
        const pair = [link.from, link.to].sort().join(" ");
        if (joined.has(pair)) return;
        joined.add(pair);
      }
      const a = places[link.from];
      const b = places[link.to];
      const path = splitMeetingPath(
        { ...a, bottom: a.top + a.height },
        { ...b, bottom: b.top + b.height },
        i,
      );
      labels.push({
        ...path.label,
        key: `${link.from}>${link.to}:${link.kind}:${i}`,
        length: Math.abs(b.x - a.x),
        icon: MEETING_ICONS[link.kind],
        text: link.label ?? MEETING_WORDS[link.kind] ?? link.kind,
        meeting: true,
      });
      meetings.push({ ...link, d: path.d });
    });
    return { edges, meetings, labels };
  }

  const markers = svg("defs");
  function marker(persona) {
    const id = `jm-arrow-${persona ?? "meeting"}`.replace(/[^\w-]/g, "_");
    let node = [...markers.children].find((m) => m.id === id);
    if (!node) {
      node = svg("marker", {
        id,
        viewBox: "0 0 8 8",
        refX: 6,
        refY: 4,
        markerWidth: 9,
        markerHeight: 9,
        orient: "auto",
        markerUnits: "userSpaceOnUse",
      });
      node.append(svg("path", { d: "M1 1 L7 4 L1 7 Z" }));
      markers.append(node);
    }
    node.firstChild.style.fill =
      persona === null ? "var(--chrome-text-secondary)" : colour(persona);
    return `url(#${id})`;
  }

  function edgeEl({ from, to, kind, back, persona, d }) {
    const group = svg("g", {
      class: "jm-edge",
      "data-map-edge": "",
      "data-from": from,
      "data-to": to,
      "data-kind": kind,
      "data-return": back,
      "data-persona": persona,
    });
    group.style.setProperty("--line", colour(persona));
    const line = svg("path", { class: "jm-line", d });
    if (back) line.setAttribute("marker-end", marker(persona));
    group.append(line, svg("path", { class: "jm-hit", d }));
    group.addEventListener("click", () => {
      finish();
      activePersona = persona;
    });
    return group;
  }

  function meetingEl({ from, to, kind, d }) {
    const path = svg("path", {
      class: "jm-meeting",
      d,
      "data-map-meeting": "",
      "data-from": from,
      "data-to": to,
      "data-kind": kind,
      "marker-end": marker(null),
    });
    return faded(path);
  }

  function labelEl({ x, y, key, length, icon: name, text, meeting, from }) {
    const visit =
      from &&
      data.findings[from]
        ?.map((id) => findingsById().get(id))
        .find((f) => f?.check === "journey.transition_without_flow");
    const node = h(
      visit ? "button" : "span",
      {
        class: meeting ? "jm-label is-meeting" : "jm-label",
        "data-map-label": "",
        "data-label-state": "full",
        ...(visit
          ? {
              type: "button",
              onClick: () => {
                finish();
                choose(mode === "merged" ? stagesOfVisits(data)[from] : from);
              },
            }
          : {}),
      },
      icon(name ?? "more_horiz"),
      h("span", { class: "jm-label-text" }, text),
    );
    node.style.left = `${x}px`;
    node.style.top = `${y}px`;
    node.title = text; // point 28: the whole word, also where it is cut
    node.word = { key, meeting, spots: wordSpots({ x, y }, length) };
    return faded(node);
  }

  /** The size factor the words were last placed for; none while they are not shown. */
  let placedFor = null;

  /** Puts every word where it covers nothing, by the measured boxes of the words and the stations. */
  function placeWords() {
    placedFor = null;
    if (transition || view.zoom < MIN_FIT) return;
    placedFor = world.style.getPropertyValue("--jm-k");
    const nodes = [...labelLayer.children];
    for (const node of nodes) {
      node.style.width = "";
      node.dataset.labelState = "full";
    }
    const origin = world.getBoundingClientRect();
    const obstacles = [];
    for (const part of stationLayer.querySelectorAll(".jm-stage-title, .jm-marks, .jm-pill")) {
      const box = part.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      obstacles.push({
        left: (box.left - origin.left) / view.zoom,
        top: (box.top - origin.top) / view.zoom,
        right: (box.right - origin.left) / view.zoom,
        bottom: (box.bottom - origin.top) / view.zoom,
      });
    }
    const words = nodes.map((node) => ({
      ...node.word,
      width: node.offsetWidth,
      height: node.offsetHeight,
    }));
    placeLabels(words, obstacles).forEach(({ x, y, width, state }, i) => {
      const node = nodes[i];
      node.dataset.labelState = state;
      node.style.left = `${x}px`;
      node.style.top = `${y}px`;
      if (state === "short") node.style.width = `${width}px`;
    });
  }

  function drawConnectors({ edges, meetings, labels }) {
    linesLayer.replaceChildren(markers, ...meetings.map(meetingEl), ...edges.map(edgeEl));
    labelLayer.replaceChildren(...labels.map(labelEl));
  }

  function hover(persona) {
    hovered = persona;
    applyHover();
  }

  function applyHover() {
    const dim = hovered !== null && !hidden().has(hovered);
    for (const node of linesLayer.querySelectorAll("[data-map-edge]"))
      node.style.opacity = dim && node.dataset.persona !== hovered ? "0.3" : "";
  }

  // ---- strip, lists, key ----

  function drawStrip() {
    const off = offJourneyOf(findings);
    const screens = off.screens.length + off.unused.length;
    // The severity is the findings' own: the worst of what is counted.
    const worst = (...checks) => {
      const found = new Set(
        findings.filter((f) => !f.acknowledged && checks.includes(f.check)).map((f) => f.severity),
      );
      return Object.keys(SEVERITY_ICONS).find((severity) => found.has(severity)) ?? "hint";
    };
    const count = (name, n, word, severity) =>
      h(
        "span",
        { class: "an-severity", "data-map-count": name, dataset: { severity } },
        icon(SEVERITY_ICONS[severity]),
        `${n} ${word}${n === 1 ? "" : "s"}`,
      );
    keepingPlace(() => fill(
      strip,
      h(
        "div",
        { class: "jm-strip-off", "data-map-count": "off-journey" },
        h("b", null, "On no journey"),
        findingsFailed && [
          h("span", { class: "jm-muted", role: "status" }, icon("sync_problem"), FINDINGS_FAILED),
          h(
            "button",
            {
              type: "button",
              class: "jm-text-btn",
              dataset: { action: "retry-findings" },
              onClick: () => void refresh(),
            },
            "Try again",
          ),
        ],
        !findingsFailed && h("span", { class: "visually-hidden" }, `${off.useCases.length + screens}`),
        findingsFailed ? null : off.useCases.length + screens === 0
          ? h("span", { class: "jm-muted" }, "0. Every use case is on a journey")
          : [
              count(
                "off-use-cases",
                off.useCases.length,
                "use case",
                worst("journey.off_journey.use_case"),
              ),
              count(
                "off-screens",
                screens,
                "screen",
                worst("journey.off_journey.screen", "screen.unused"),
              ),
            ],
        !findingsFailed &&
          h(
            "button",
            {
              type: "button",
              class: "jm-text-btn",
              dataset: { action: "show-off-journey" },
              "aria-expanded": String(panelKind === "off"),
              onClick: () => toggleOff(),
            },
            panelKind === "off" ? "Hide" : "Show",
          ),
      ),
      h(
        "div",
        { class: "jm-strip-cross", "data-map-count": "cross-cutting" },
        h("span", { class: "jm-muted" }, "Cross-cutting on purpose"),
        h("span", { class: "visually-hidden" }, String(data.cross_cutting.length)),
        data.cross_cutting.length === 0 &&
          h("span", { class: "jm-muted", "aria-hidden": "true" }, "0"),
        data.cross_cutting
          .slice(0, 3)
          .map((id) =>
            h(
              "button",
              { type: "button", class: "an-ref", onClick: () => go(placeTarget(`use_case:${id}`)) },
              icon("list_alt"),
              h("span", { class: "an-ref-label" }, titles()[`use_case:${id}`] ?? id),
            ),
          ),
        data.cross_cutting.length > 3 &&
          h(
            "button",
            { type: "button", class: "jm-text-btn", onClick: () => toggleOff() },
            `${data.cross_cutting.length - 3} more`,
          ),
      ),
    ), strip);
  }

  const meetingsFrom = new WeakMap();

  /** Every word that stands on a way from a visit: where its transitions and meetings lead. */
  function wordsFrom(ref) {
    const stageOf = stagesOfVisits(data);
    if (!meetingsFrom.has(data)) {
      const byVisit = new Map();
      for (const link of splitMeetings(data))
        byVisit.set(link.from, [...(byVisit.get(link.from) ?? []), link]);
      meetingsFrom.set(data, byVisit);
    }
    const ways = neighbours(data, ref)
      .next.filter((next) => next.label)
      .map((next) => ({ to: stageTitle(stageOf[next.visit]), word: next.label }));
    const meetings = (meetingsFrom.get(data).get(ref) ?? []).map((link) => ({
        to: stageTitle(stageOf[link.to]),
        word: link.label ?? MEETING_WORDS[link.kind] ?? link.kind,
      }));
    return [...ways, ...meetings];
  }

  function drawLists() {
    const byId = findingsById();
    fill(
      lists,
      data.journeys.map(({ id, visits }) =>
        h(
          "ol",
          { "data-map-list": id, "aria-label": `Journey of ${personaName(id)}` },
          visits.map((visit) => {
            const marks = stageMarks(data, byId, visit.stage);
            const alone = {
              ...data,
              layout: { ...data.layout, stages: { [visit.stage]: { personas: [] } } },
            };
            const name = stageName(alone, visit.stage, named(marks));
            const ways = wordsFrom(visitRef(id, visit.id)).map((w) => `${w.word}: ${w.to}`);
            const said = [name, findingsFailed && FINDINGS_FAILED, ...ways].filter(Boolean);
            return h("li", null, said.join(", "));
          }),
        ),
      ),
    );
  }

  // ---- panels ----

  function closePanel({ focus = true } = {}) {
    const was = panelKind;
    panelKind = null;
    panelToken++;
    stagePanel.hidden = offPanel.hidden = true;
    fill(stagePanel);
    fill(offPanel);
    fold();
    if (was === "stage") {
      const id = mode === "merged" ? selected?.stage : selected?.visit;
      selected = null;
      for (const node of stationLayer.children) node.classList.remove("is-selected");
      route();
      if (focus && id !== undefined) stationNode(id)?.focus();
    }
    if (was === "off" && data) {
      drawStrip();
      if (focus) strip.querySelector('[data-action="show-off-journey"]')?.focus();
    }
  }

  function toggleOff() {
    finish();
    if (panelKind === "off") return closePanel();
    if (panelKind === "stage") closePanel({ focus: false });
    panelKind = "off";
    drawStrip();
    drawPanel();
    fold();
    offPanel.querySelector("[data-panel-heading]")?.focus();
  }

  function drawPanel() {
    stagePanel.hidden = panelKind !== "stage";
    offPanel.hidden = panelKind !== "off";
    if (panelKind === "off") {
      const parts = offJourneyBody({
        findings,
        titles: titles(),
        crossCutting: data.cross_cutting,
        project: projectName(),
        go,
        acknowledge: onAcknowledge,
        copy,
      });
      keepingPlace(
        () =>
          fill(offPanel, panelShell("On no journey", () => closePanel(), parts.body, parts.foot)),
        offPanel,
      );
    }
    if (panelKind === "stage") drawStagePanel();
  }

  const nextOptions = () =>
    selected?.visit ? neighbours(data, selected.visit) : { previous: [], next: [] };

  /** What a control is, so that the same one can be found after a redraw. */
  const controlKey = (node) =>
    [
      node.tagName,
      node.dataset.action,
      node.dataset.mapNext,
      node.dataset.place,
      node.closest("[data-finding]")?.getAttribute("data-finding"),
      node.closest("[data-section]")?.getAttribute("data-section"),
      node.closest("[data-map-count]")?.getAttribute("data-map-count"),
      node.dataset.action ? "" : node.textContent,
    ].join("|");
  /** The list a control stands in: the controls of one kind in one section. */
  const listKey = (node) =>
    [
      node.closest("[data-section]")?.getAttribute("data-section"),
      node.closest("[data-map-count]")?.getAttribute("data-map-count"),
      node.dataset.action,
      node.className,
    ].join("|");
  const controls = (box) => [...box.querySelectorAll("button, a, [tabindex]")];

  /**
   * Redraws a panel or the strip and keeps scroll position and focus. When the focused control is gone, the next one of
   * its list takes the focus, else the heading or the box itself.
   */
  function keepingPlace(draw, box = stagePanel) {
    const active = document.activeElement;
    let held = null;
    if (box.contains(active) && active !== box) {
      const list = listKey(active);
      const at = controls(box).filter((node) => listKey(node) === list).indexOf(active);
      held = { key: controlKey(active), list, at };
    }
    const at = box.querySelector(".jm-panel-body")?.scrollTop ?? 0;
    draw();
    if (held && !box.contains(document.activeElement)) {
      const now = controls(box);
      const next =
        now.find((node) => controlKey(node) === held.key) ??
        now.filter((node) => listKey(node) === held.list)[held.at] ??
        box.querySelector("[data-panel-heading]") ??
        box;
      next.focus({ preventScroll: true });
    }
    const body = box.querySelector(".jm-panel-body");
    if (body) body.scrollTop = at;
  }

  function drawStagePanel() {
    const shownVisit = selected.visit ?? "";
    const same =
      stagePanel.dataset.stage === selected.stage &&
      stagePanel.dataset.visit === shownVisit &&
      stagePanel.firstChild !== null;
    if (!same) return buildStagePanel(null);
    const menuOpen = stagePanel.querySelector('[role="menu"]:not([hidden])') !== null;
    const note = stagePanel.querySelector('[data-section="agent"]');
    keepingPlace(() => {
      buildStagePanel(note);
      if (menuOpen) openMenu();
    });
  }

  let openMenu = () => {};

  function buildStagePanel(keptNote) {
    const token = ++panelToken;
    const id = selected.stage;
    const stage = data.stages.find((s) => s.id === id);
    stagePanel.dataset.stage = id;
    stagePanel.dataset.visit = selected.visit ?? "";
    stagePanel.setAttribute("aria-label", stageTitle(id));
    const here = personaOrder(data).filter((p) => data.layout.stages[id]?.personas.includes(p));
    const found = stageFindings(data, findingsById(), id);
    const { previous, next } = nextOptions();
    const stageOf = stagesOfVisits(data);
    const menu = h("div", {
      class: "jm-menu",
      role: "menu",
      "aria-label": "Next stages",
      hidden: true,
    });
    const nav = (action, ref, ...children) =>
      h(
        "button",
        { type: "button", class: "dialog-btn", dataset: { action }, disabled: !ref },
        ...children,
      );
    const back = nav(
      "previous",
      previous[0],
      icon("chevron_left"),
      h("span", null, previous[0] ? stageTitle(stageOf[previous[0]]) : "Previous"),
    );
    back.addEventListener("click", () => previous[0] && walk(previous[0], "previous"));
    const onward = nav(
      "next",
      next[0]?.visit,
      h("span", null, next[0] ? stageTitle(stageOf[next[0].visit]) : "Next"),
      icon("chevron_right"),
    );
    if (next.length > 1) {
      onward.setAttribute("aria-haspopup", "menu");
      onward.setAttribute("aria-expanded", "false");
    }
    openMenu = () => {
      if (next.length < 2) return;
      fill(
        menu,
        next.map(({ visit, label }) =>
          h(
            "button",
            {
              type: "button",
              role: "menuitem",
              "data-map-next": visit,
              onClick: () => walk(visit, "next"),
            },
            h("span", null, stageTitle(stageOf[visit])),
            label && h("span", { class: "jm-muted" }, label),
          ),
        ),
      );
      menu.hidden = false;
      onward.setAttribute("aria-expanded", "true");
    };
    onward.addEventListener("click", () => {
      if (next.length < 2) return next[0] && walk(next[0].visit, "next");
      if (!menu.hidden) return closeMenu();
      openMenu();
      menu.firstElementChild.focus();
    });
    menu.addEventListener("keydown", (event) => {
      const items = [...menu.children];
      const at = items.indexOf(document.activeElement);
      const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      items[(to + items.length) % items.length].focus();
    });
    fill(
      stagePanel,
      panelShell(
        stageTitle(id),
        () => closePanel(),
        [
          stageFacts(
            here.map((p) => ({ av: av(p), name: personaName(p) })),
            showValidation(data) ? data.validation[`stage:${id}`] : undefined,
          ),
          stage?.use_case
            ? [useCaseSection(titles(), stage.use_case, go), connectionsNode(stage.use_case)]
            : missingUseCase(`Write the use case for the stage ${id} in ${projectName()}`, copy),
          waysSection(
            data.journeys.flatMap(({ id: persona, visits }) =>
              visits
                .filter((v) => v.stage === id)
                .flatMap((v) =>
                  wordsFrom(visitRef(persona, v.id)).map((w) => ({
                    ...w,
                    name: personaName(persona),
                  })),
                ),
            ),
          ),
          found.length > 0 && findingsSection(found, onAcknowledge),
        ],
        [menu, back, onward],
      ),
    );
    if (stage?.use_case) {
      // The note shown stays until the new answer is there.
      if (keptNote) stagePanel.querySelector(".jm-panel-body").append(keptNote);
      void loadGraph(true);
      void agentNote?.(stage.use_case).then(
        async (note) => {
          if (pressed()) await pressed();
          if (token !== panelToken) return;
          const old = stagePanel.querySelector('[data-section="agent"]');
          if (!note) return old?.remove();
          const next = agentSection(note, () => go({ view: "usecases", useCase: stage.use_case }));
          if (!old) stagePanel.querySelector(".jm-panel-body").append(next);
          else if (old.textContent !== next.textContent) keepingPlace(() => old.replaceWith(next));
        },
        () => {},
      );
    }
  }

  function closeMenu() {
    const menu = stagePanel.querySelector('[role="menu"]');
    const trigger = stagePanel.querySelector('[data-action="next"]');
    menu.hidden = true;
    fill(menu);
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus();
  }

  function connectionsNode(useCase) {
    return connectionsSection({
      graph,
      error: graphError,
      titles: titles(),
      useCase,
      expanded: expandedScreens,
      go,
      retry: () => {
        graphError = null;
        drawConnections();
        void loadGraph(true);
      },
      more: () => {
        expandedScreens = true;
        drawConnections();
      },
      showInGraph: () => go({ view: "analysis", section: "graph", focus: `use_case:${useCase}` }),
    });
  }

  /** Replaces only this section, so that focus and the rest of the panel stay. */
  function drawConnections() {
    if (panelKind !== "stage") return;
    const old = stagePanel.querySelector('[data-section="connections"]');
    const useCase = data.stages.find((s) => s.id === selected.stage)?.use_case;
    if (old && useCase) keepingPlace(() => old.replaceWith(connectionsNode(useCase)));
  }

  // ---- selection and route ----

  function route() {
    const query = new URLSearchParams();
    if (mode === "split") query.set("view", "split");
    if (selected) {
      if (mode === "split") query.set("visit", selected.visit.slice("journey:".length));
      else query.set("stage", selected.stage);
    }
    const text = query.toString();
    onRoute(`#/analysis${text ? `?${text}` : ""}`, { replace: true });
  }

  /** The stage, persona and visit of a station id (a stage id or a visit ref). */
  function selectionOf(id) {
    const stageOf = stagesOfVisits(data);
    if (stageOf[id])
      return {
        stage: stageOf[id],
        visit: id,
        persona: data.journeys.find((j) => id.startsWith(`journey:${j.id}/`)).id,
      };
    const off = hidden();
    const here = personaOrder(data).filter((p) => data.layout.stages[id]?.personas.includes(p));
    if (!data.layout.stages[id]) return null;
    const persona =
      here.includes(activePersona) && !off.has(activePersona)
        ? activePersona
        : here.find((p) => !off.has(p));
    // Nobody visible passes it: merged keeps the stage without a persona, split has no station for it.
    if (!persona) return mode === "split" ? null : { stage: id, persona: null, visit: undefined };
    const journey = data.journeys.find((j) => j.id === persona);
    const visit = journey?.visits.find((v) => v.stage === id);
    return { stage: id, persona, visit: visit && visitRef(persona, visit.id) };
  }

  function apply(selection) {
    selected = selection;
    activePersona = selection.persona;
    cursor = mode === "merged" ? selection.stage : selection.visit;
    expandedScreens = false;
    if (panelKind === "off") fill(offPanel);
    const wasOff = panelKind === "off";
    panelKind = "stage";
    for (const node of stationLayer.children) {
      node.classList.toggle(
        "is-selected",
        (node.dataset.mapStage ?? node.dataset.mapVisit) === cursor,
      );
    }
    setCursor(cursor);
    if (wasOff) drawStrip();
    drawPanel();
    fold();
    route();
  }

  function choose(id) {
    finish();
    const selection = selectionOf(id);
    if (!selection) return;
    apply(selection);
    ensureVisible(cursor);
    stagePanel.querySelector("[data-panel-heading]").focus({ preventScroll: true });
  }

  /** Previous and next stay on the persona's own journey. */
  function walk(ref, button) {
    apply(selectionOf(ref));
    ensureVisible(cursor);
    const again = stagePanel.querySelector(`[data-action="${button}"]`);
    (again && !again.disabled ? again : stagePanel.querySelector("[data-panel-heading]")).focus({
      preventScroll: true,
    });
  }

  function select(ref) {
    // A hidden view is not attached yet, so a station could not be brought into view.
    if (!shown || !data || emptyKind() !== null) {
      pendingSelect = ref;
      return;
    }
    finish();
    if (ref === null) return closePanel({ focus: false });
    const id = ref.startsWith("stage:") ? ref.slice("stage:".length) : ref;
    const selection = selectionOf(wholeJourneyStart(id));
    if (!selection) return;
    apply(selection);
    ensureVisible(cursor);
  }

  /** A journey as a whole is opened at its first visit. */
  function wholeJourneyStart(id) {
    const journey = data.journeys.find((j) => id === `journey:${j.id}`);
    return journey?.visits.length ? visitRef(journey.id, journey.visits[0].id) : id;
  }

  /** Keeps a selection that the data or the filter no longer has from staying. */
  function keepSelection() {
    if (!selected) return;
    const stageOf = stagesOfVisits(data);
    if (
      !data.layout.stages[selected.stage] ||
      (selected.visit && stageOf[selected.visit] !== selected.stage)
    ) {
      selected = null;
      panelKind = null;
      stagePanel.hidden = true;
      fill(stagePanel);
      route();
    }
  }

  // ---- filter ----

  function setHidden(next) {
    finish();
    filters.set(project(), next);
    reselect();
    render();
  }

  /** A selection on a hidden persona moves to the first visible one of its stage. */
  function reselect() {
    if (!selected || (selected.persona && !hidden().has(selected.persona))) return;
    const moved = selectionOf(selected.stage);
    if (!moved) return closePanel({ focus: false });
    selected = moved;
    activePersona = moved.persona;
    cursor = mode === "merged" ? moved.stage : moved.visit;
    route();
  }

  /** Hidden personas without a journey do not count, and one persona is visible always. */
  function pruneHidden() {
    const off = hidden();
    if (!off.size) return;
    const ids = data.journeys.map(({ id }) => id);
    const kept = ids.filter((id) => off.has(id));
    if (kept.length === off.size && kept.length < ids.length) return;
    filters.set(project(), new Set(kept.length < ids.length ? kept : []));
  }

  function choosePersona(id, only) {
    const order = personaOrder(data);
    const next = only ? onlyPersona(id, order) : toggleHidden(hidden(), id, order);
    const node = toggleNodes.get(id);
    setHidden(next);
    node?.focus();
  }

  // ---- pan and zoom ----

  function applyView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;
    world.style.setProperty("--jm-k", String(Math.max(1, 1 / view.zoom)));
    viewport.dataset.zoom = String(view.zoom);
    viewport.dataset.panX = String(view.x);
    viewport.dataset.panY = String(view.y);
    viewport.classList.toggle("is-far", view.zoom < MIN_FIT);
    // Words are placed again when their size changes, not while panning.
    if (placedFor !== (view.zoom < MIN_FIT ? null : world.style.getPropertyValue("--jm-k"))) placeWords();
    zoomValue.textContent = `${Math.round(view.zoom * 100)}%`;
    placeRowHeads();
  }

  /** Zooms about a point of the window; without one about the middle. */
  function zoomBy(factor, at) {
    finish();
    const box = viewport.getBoundingClientRect();
    const x = at ? at.x - box.left : box.width / 2;
    const y = at ? at.y - box.top : box.height / 2;
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom * factor));
    view.x = x - ((x - view.x) / view.zoom) * zoom;
    view.y = y - ((y - view.y) / view.zoom) * zoom;
    view.zoom = zoom;
    applyView();
  }

  /** A station with its title and marks, in map units; at small zoom the title stands a little taller. */
  const boxOf = (place) => ({
    left: place.x - STATION_BOX / 2,
    right: place.x + STATION_BOX / 2,
    top: place.top - HEAD - 16,
    bottom: place.top + place.height,
  });

  /** The room the header, the strip, the row heads and an open panel take at the edges of the window. */
  function insets() {
    const heads =
      mode === "split"
        ? [...rowLayer.children].map((node) => node.offsetLeft + node.offsetWidth + 8)
        : [];
    const left = Math.max(header.offsetLeft, ...heads);
    // The panel and its gap to the edge. One that lies over the whole map leaves nothing to keep free beside it.
    const panel = panelKind === "off" ? offPanel : stagePanel;
    const taken = panelKind !== null && panel.offsetWidth ? panel.offsetWidth + 16 : 0;
    const beside = taken > 0 && viewport.clientWidth - taken > left + STATION_BOX;
    // The Agent bar counts while it is open and lies over the map.
    const bar = document.querySelector('#agent-bar:not([data-collapsed="true"])');
    let barTaken = 0;
    if (bar) {
      const over = bar.getBoundingClientRect();
      const map = viewport.getBoundingClientRect();
      const across = map.right - over.left;
      if (over.width && across > 0 && map.width - across > left + STATION_BOX) barTaken = across;
    }
    return {
      left,
      top: headerBottom(),
      right: Math.max(beside ? taken : 0, barTaken),
      bottom: strip.offsetTop ? viewport.clientHeight - strip.offsetTop + 10 : 0,
    };
  }

  const windowSize = () => ({ width: viewport.clientWidth, height: viewport.clientHeight });

  function fit() {
    finish();
    const boxes = Object.values(stations).map(boxOf);
    if (!boxes.length) return;
    const edge = (pick, side) => pick(...boxes.map((box) => box[side]));
    const size = windowSize();
    view.top = headerBottom();
    if (size.width && size.height) {
      const fitted = fitView({
        bounds: {
          left: edge(Math.min, "left"),
          top: edge(Math.min, "top"),
          right: edge(Math.max, "right"),
          bottom: edge(Math.max, "bottom") + 60, // loops run below their stations
        },
        viewport: size,
        insets: insets(),
        min: MIN_FIT,
        max: 1,
      });
      Object.assign(view, { zoom: fitted.zoom, x: fitted.panX, y: fitted.panY });
    } else Object.assign(view, { zoom: 1, x: 0, y: view.top });
    applyView();
  }

  function ensureVisible(id) {
    const place = stations[id];
    const size = windowSize();
    if (!place || !size.width || !size.height) return;
    const moved = revealPan({
      box: boxOf(place),
      pan: view,
      zoom: view.zoom,
      viewport: size,
      insets: insets(),
      margin: 12,
    });
    view.x = moved.panX;
    view.y = moved.panY;
    applyView();
  }

  const pointers = new Map();
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  viewport.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.target.closest?.("button, .jm-edge")) return;
    finish();
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    viewport.setPointerCapture?.(event.pointerId);
    viewport.classList.add("is-dragging");
  });
  viewport.addEventListener("pointermove", (event) => {
    const last = pointers.get(event.pointerId);
    if (!last) return;
    const pinch = pointers.size === 2 ? spread() : null;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pinch) {
      const next = spread();
      if (pinch.distance) zoomBy(next.distance / pinch.distance, next);
      return;
    }
    view.x += event.clientX - last.x;
    view.y += event.clientY - last.y;
    applyView();
  });
  for (const type of ["pointerup", "pointercancel"]) {
    viewport.addEventListener(type, (event) => {
      pointers.delete(event.pointerId);
      if (!pointers.size) viewport.classList.remove("is-dragging");
    });
  }
  viewport.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey)
        return zoomBy(Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.0025), {
          x: event.clientX,
          y: event.clientY,
        });
      finish();
      view.x -= event.deltaX;
      view.y -= event.deltaY;
      applyView();
    },
    { passive: false },
  );
  // A focused station that is out of view must not scroll the clipped viewport: the map pans instead.
  viewport.addEventListener("scroll", () => {
    viewport.scrollLeft = viewport.scrollTop = 0;
  });

  // ---- keyboard ----

  /** The station an arrow, Home or End leads to: columns left and right, rows up and down. */
  function neighbourStation(from, key) {
    const here = stations[from];
    const all = [...stationLayer.children]
      .map((n) => n.dataset.mapStage ?? n.dataset.mapVisit)
      .map((id) => ({ id, ...stations[id] }));
    const nearest = (list, ...by) =>
      list.sort((a, b) => by.reduce((d, measure) => d || measure(a) - measure(b), 0))[0]?.id;
    const dx = (s) => Math.abs(s.x - here.x);
    const dy = (s) => Math.abs(s.y - here.y);
    if (key === "Home") return nearest(all, (s) => s.x, dy);
    if (key === "End") return nearest(all, (s) => -s.x, dy);
    if (key === "ArrowRight" || key === "ArrowLeft") {
      const sign = key === "ArrowRight" ? 1 : -1;
      return nearest(
        all.filter((s) => (s.x - here.x) * sign > 1),
        dx,
        dy,
      );
    }
    const sign = key === "ArrowDown" ? 1 : -1;
    return nearest(
      all.filter((s) =>
        s.order === here.order
          ? (s.y - here.y) * sign > 1 && dx(s) <= 1
          : (s.order - here.order) * sign > 0,
      ),
      (s) => Math.abs(s.order - here.order),
      dx,
      dy,
    );
  }

  rootEl.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      if (isPopoverOpen(personaList)) {
        personaList.hidePopover();
        chip.focus();
      } else if (stagePanel.querySelector('[role="menu"]:not([hidden])')) closeMenu();
      else if (panelKind) closePanel();
      else return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const station = event.target.closest?.(".jm-stage");
    if (
      !station ||
      !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)
    )
      return;
    event.preventDefault();
    finish();
    const id = station.dataset.mapStage ?? station.dataset.mapVisit;
    const next = stations[id] ? neighbourStation(id, event.key) : cursor;
    if (next === undefined) return;
    setCursor(next);
    ensureVisible(next);
    stationNode(next)?.focus({ preventScroll: true });
  });

  // The icon font changes the widths of the words once it is loaded.
  void document.fonts?.ready?.then(() => shown && data && placeWords());

  if (typeof ResizeObserver === "function")
    new ResizeObserver(() => {
      if (!shown) return;
      layoutPersonas();
      fold();
    }).observe(rootEl);

  // ---- the change between merged and split ----

  /** Where each visible visit is in one view. */
  function visitPlaces(which) {
    const stageOf = stagesOfVisits(data);
    const visible = visibleData(data, hidden()).visits;
    if (which === "split") {
      const split = splitStations(data);
      return {
        places: Object.fromEntries(visible.map((ref) => [ref, split.visits[ref]])),
        rows: split.rows,
      };
    }
    const merged = mergedStations(data, mergedWidth());
    return {
      places: Object.fromEntries(
        visible.map((ref) => {
          const station = merged[stageOf[ref]];
          const persona = ref.slice("journey:".length, ref.indexOf("/"));
          return [ref, { ...station, offset: slotY(station, persona) - station.y }];
        }),
      ),
    };
  }

  function startTransition(from, to) {
    const running = transition;
    const source = visitPlaces(from);
    const target = visitPlaces(to);
    const start = running ? running.places : source.places;
    const split = running ? running.split : from === "split" ? 1 : 0;
    const opacity = running ? running.currentOpacity : 1;
    rows = target.rows ?? source.rows;
    const kept = anchor(source.places, target.places);
    transition = {
      from,
      to,
      source,
      target,
      start,
      split,
      opacity,
      currentOpacity: opacity,
      began: now(),
      pan: kept,
      places: start,
      phase: null,
    };
    const running_ = transition;
    step(0);
    const tick = () => {
      if (transition !== running_) return;
      const elapsed = now() - running_.began;
      // The end of the change redraws the stations: not under a press.
      if (elapsed >= TRANSITION_MS && !pressed()) return finish();
      step(Math.min(elapsed, TRANSITION_MS));
      raf(tick);
    };
    raf(tick);
  }

  /** The pan that keeps the selected station, else the one nearest the middle, where it is. */
  function anchor(from, to) {
    const middle = {
      x: (viewport.clientWidth / 2 - view.x) / view.zoom,
      y: (viewport.clientHeight / 2 - view.y) / view.zoom,
    };
    const far = (ref) => Math.hypot(from[ref].x - middle.x, from[ref].y - middle.y);
    const ref =
      selected?.visit && from[selected.visit]
        ? selected.visit
        : viewport.clientWidth
          ? Object.keys(from).sort((a, b) => far(a) - far(b))[0]
          : undefined;
    const x = view.x;
    const y = view.y;
    const top = headerBottom();
    // From the initial position the new view opens at its initial position too, unless the selection would be out of sight.
    const seen = (place) =>
      place.x * view.zoom < viewport.clientWidth - 80 &&
      top + place.y * view.zoom < viewport.clientHeight - 100;
    if (atHome() && (!selected || !to[ref] || !viewport.clientWidth || seen(to[ref]))) {
      view.top = top;
      return { x, y, toX: 0, toY: top };
    }
    if (!ref || !to[ref]) return { x, y, toX: x, toY: y };
    // As far as the edges of the new map allow: it neither starts below the header nor ends above the window's end.
    const all = Object.values(to);
    const edge = {
      x: Math.max(...all.map((p) => p.x)) + STATION_BOX,
      y: Math.max(...all.map((p) => p.y)) + 60,
    };
    const within = (value, low, high) => Math.min(high, Math.max(Math.min(low, high), value));
    return {
      x,
      y,
      toX: within(
        x + (from[ref].x - to[ref].x) * view.zoom,
        viewport.clientWidth - edge.x * view.zoom,
        0,
      ),
      toY: within(
        y + (from[ref].y - to[ref].y) * view.zoom,
        viewport.clientHeight - strip.offsetHeight - 90 - edge.y * view.zoom,
        top,
      ),
    };
  }

  function step(elapsed) {
    const t = transition;
    const progress = easeGlide(elapsed / TRANSITION_MS);
    const places = interpolate(t.start, t.target.places, progress);
    const split = t.split + ((t.to === "split" ? 1 : 0) - t.split) * progress;
    for (const [ref, place] of Object.entries(places)) {
      const a = t.start[ref];
      const b = t.target.places[ref];
      const height = a.height + (b.height - a.height) * progress;
      const count =
        t.from === "merged"
          ? t.source.places[ref].personas.length
          : t.target.places[ref].personas.length;
      const merged = t.from === "merged" ? t.source.places[ref] : t.target.places[ref];
      place.height = count ? height : pillHeight(1);
      place.top = place.y - place.height / 2;
      place.offset = (merged.offset ?? 0) * (1 - split);
      place.personas = [ref.slice("journey:".length, ref.indexOf("/"))];
      place.order = b.order;
    }
    t.places = places;
    t.split = split;
    stations = places;
    const firstHalf = elapsed < TRANSITION_MS / 2;
    const showing = firstHalf ? t.from : t.to;
    if (t.phase !== showing) {
      t.phase = showing;
      drawTransitionContent(showing);
    }
    for (const node of stationLayer.children) {
      const place = places[node.dataset.mapVisit];
      putStation(node, place);
      node.style.setProperty("--jm-offset", `${place.offset}px`);
    }
    drawLines(places, showing);
    const opacity = firstHalf ? Math.min(t.opacity, fadeAt(elapsed)) : fadeAt(elapsed);
    t.currentOpacity = opacity;
    for (const node of el.querySelectorAll("[data-map-fade]")) node.style.opacity = String(opacity);
    view.x = t.pan.x + (t.pan.toX - t.pan.x) * progress;
    view.y = t.pan.y + (t.pan.toY - t.pan.y) * progress;
    applyView();
  }

  /** Stations with the marks, words and row heads of one of the two views, at that view's places. */
  function drawTransitionContent(which) {
    const t = transition;
    const stageOf = stagesOfVisits(data);
    const places = which === t.to ? t.target.places : t.source.places;
    const byId = findingsById();
    const drawn = new Set();
    const nodes = Object.keys(t.places).map((ref) => {
      const node = visitStation(
        ref,
        { ...t.places[ref], personas: t.places[ref].personas ?? [ref.slice(8, ref.indexOf("/"))] },
        stageOf,
      );
      if (which === "merged") {
        const first = !drawn.has(stageOf[ref]);
        drawn.add(stageOf[ref]);
        const marks = stageMarks(data, byId, stageOf[ref]);
        node.querySelector(".jm-marks").replaceWith(
          first
            ? marksEl(marks, {
                validation: showValidation(data),
                joint: mergedMeetings(data, hidden()).joint.includes(stageOf[ref]),
                noUseCaseText: marks.noUseCase,
              })
            : h("span", { class: "jm-marks" }),
        );
      }
      return node;
    });
    replaceStations(nodes);
    if (which === "split") drawRowHeads();
    else fill(rowLayer);
    const merged = which === "merged";
    const links = merged
      ? mergedLinks(mergedStations(data, mergedWidth()))
      : splitLinks(Object.fromEntries(Object.entries(places)));
    labelLayer.replaceChildren(...links.labels.map(labelEl));
    t.meetings = links.meetings;
  }

  /** Lines follow the visits: the transitions between them, at their current places. */
  function drawLines(places) {
    const edges = transitions().map((edge) => {
      const back = edge.kind === "loop";
      const a = places[edge.from];
      const b = places[edge.to];
      const at = (p) => ({ x: p.x, y: p.y + p.offset, bottom: p.top + p.height });
      return { ...edge, back, d: edgePath(at(a), at(b), { back }).d };
    });
    linesLayer.replaceChildren(
      markers,
      ...transition.meetings.map(meetingEl),
      ...edges.map(edgeEl),
    );
    applyHover();
  }

  /** Ends the change at once in its final state. */
  function finish() {
    const t = transition;
    if (!t) return;
    transition = null;
    view.x = t.pan.toX;
    view.y = t.pan.toY;
    takeHeld();
    const active = document.activeElement;
    const focused = stationLayer.contains(active) ? active.dataset.mapVisit : null;
    render();
    if (focused !== null)
      stationNode(mode === "split" ? focused : stagesOfVisits(data)[focused])?.focus({
        preventScroll: true,
      });
  }

  /** The switch stores its choice; a route only applies it. */
  function setMode(next, { store = true } = {}) {
    if (next !== "merged" && next !== "split") return;
    const previous = mode;
    if (store) {
      routed = null;
      if (project()) prefs.setItem(modeKey(), next);
    }
    mode = next;
    if (next === previous) return;
    if (selected && next === "split" && !selected.visit) {
      selected = null;
      panelKind = null;
      stagePanel.hidden = true;
      fill(stagePanel);
      fold();
    }
    cursor = selected
      ? next === "merged"
        ? selected.stage
        : selected.visit
      : cursorIn(next, previous);
    if (!data || emptyKind() !== null) return;
    if (!shown || reducedMotion()) {
      transition = null;
      render();
    } else {
      drawHeader();
      fold(); // first, so that the new places are computed for the width after it
      startTransition(previous, next);
    }
    route();
  }

  function cursorIn(next, previous) {
    if (!data || cursor === null) return null;
    if (next === "merged") return stagesOfVisits(data)[cursor] ?? null;
    return previous === "merged" ? (selectionOf(cursor)?.visit ?? null) : cursor;
  }

  return {
    async show() {
      const opening = !shown;
      shown = true;
      // A view that is already on is only redrawn when the daemon has something new.
      if (opening && loadedFor === project() && data) {
        mode = wantedMode();
        render();
      }
      await refresh();
      if (pendingSelect !== undefined && data) {
        const ref = pendingSelect;
        pendingSelect = undefined;
        select(ref);
      }
      // The URL names the mode that is shown, also when it came from the stored choice.
      if (opening && shown && data && mode === "split") route();
    },
    hide() {
      shown = false;
      const t = transition;
      if (t) {
        transition = null;
        view.x = t.pan.toX;
        view.y = t.pan.toY;
        takeHeld();
      }
      pointers.clear();
      if (isPopoverOpen(personaList)) personaList.hidePopover();
      fold();
    },
    refresh,
    reset() {
      forget();
      routed = null;
      loadedFor = null;
      render();
      if (shown) void refresh();
    },
    select,
    mode: () => (loadedFor === project() ? mode : wantedMode()),
    setMode: (next) => setMode(next),
    /** The mode a route names, or none. */
    applyMode(next) {
      routed = next === "split" || next === "merged" ? next : null;
      if (project()) setMode(wantedMode(), { store: false });
    },
    /** The tool bar's "Key to the marks". */
    finding: (id) => findings.find((f) => f.id === id),
    /** What the view's tab counts. */
    count: () => data?.journeys.length ?? null,
  };
}
