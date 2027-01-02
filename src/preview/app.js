// Entry point: wires the screen list, the sandboxed render iframe, flow
// mode, comment mode and the design-system view together, and drives live
// reload from SSE. State lives in module scope — no framework store.

import {
  fetchScreens,
  fetchRender,
  fetchMockups,
  fetchMockupRender,
  fetchDesignSystem,
  fetchComments,
  fetchMockupComments,
  fetchScreenComments,
  fetchUseCaseComments,
  fetchFlows,
  fetchTags,
  fetchScreenNodes,
  fetchScreenViewports,
  fetchCompare,
  postComment,
  fetchProjects,
  openProject,
  initProject,
  fetchBoardState,
  setBoardState,
  fetchAbout,
  fetchSettings,
  fetchWhatsNew,
  fetchFsDirs,
} from "./api.js";
import { createWorkspaceView } from "./workspace-view.js";
import { createOpenedBranchUi } from "./opened-branch-ui.js";
import { createBranchPicker } from "./workspace-branch-picker.js";
import { createWhatsNewDialog, whatsNewAction, WHATS_NEW_SEEN_KEY } from "./whats-new.js";
import { THEME_PREFS, THEME_PREF_KEY, DEFAULT_THEME_PREF, applyTheme, nextThemePref, prefersDarkQuery, watchSystemTheme } from "./theme.js";
import { initTooltips } from "./tooltip.js";
import { applyShortcutHints, isMacPlatform, isTypingTarget, nextZoomLevel, resolveShortcut, shortcutById } from "./shortcuts.js";
import { createShortcutsDialog } from "./shortcuts-dialog.js";
import { createSettingsMenu } from "./settings-menu.js";
import { createMcpDialog } from "./mcp-dialog.js";
import { createUpdateNotice, UPDATE_DISMISSED_KEY } from "./update-notice.js";
import { copyWithLabel } from "./clipboard.js";
import { createZoomPill, MAX_ZOOM_PERCENT, MIN_ZOOM_PERCENT } from "./zoom-pill.js";
import { makeCardDraggable } from "./float-card.js";
import { makePanelResizable, LEFT_PANEL, RIGHT_PANEL, MIN_CANVAS_SPACE } from "./panel-resize.js";
import { createToolBar } from "./tool-bar.js";
import { createToolPanels } from "./tool-panels.js";
import { createRightColumn } from "./right-column.js";
import { renderCommentsPanel } from "./comments-panel.js";
import { setAgentSlotLookup } from "./comment-last.js";
import { renderScreenChips, renderTagNotes } from "./notes-panel.js";
import { renderScreenUseCases } from "./usecases-screen-link.js";
import { setMarkdown } from "./markdown.js";
import { renderScreenList, renderBoardScreenList, filterScreens, buildScreenTree, flattenTree, ancestorNames, subtreeNames, displayName, viewportIconName } from "./screens.js";
import { icon } from "./icons.js";
import { createVariantUI, variantContext } from "./variants.js";
import { renderVariantInspector } from "./variant-inspector.js";
import { createCompareView } from "./compare.js";
import { TOOLS, toolShown, toolStates } from "./tool-states.js";
import { writingScreen, createAgentBar, IDLE_AFTER_MS } from "./agent-bar.js";
import { renderMockupList, filterMockups, mockupExpandKey } from "./mockups.js";
import { renderMockupView, renderColumnChips, markSelectedColumn } from "./mockup-view.js";
import { applyMockupCanvas } from "./mockup-zoom.js";
import { applyFlowMode, updateFlowOverlay } from "./flows.js";
import { bareNodeId } from "./comments.js";
import { createAgentRegistry, agentKey, agentView, buildSpots, nextViewChange } from "./agent-registry.js";
import { createPresenceLayer } from "./agent-presence.js";
import { createEntryPresence, entryAnchor, placeLabel } from "./agent-entries.js";
import { resolveEventNode, canvasPoint, boardPoint } from "./agent-anchors.js";
import { createViewPresence, resolveMockupAnchor, resolveUseCasesAnchor, resolveDesignSystemAnchor } from "./agent-view-anchors.js";
import { createCommentCanvas, countRow, threadKind, commentTarget } from "./comment-canvas.js";
import { createScreenHost, createMockupHost, createBoardHost } from "./comment-hosts.js";
import { createBoardPicker } from "./board-pick.js";
import { elementClientBox } from "./tile-hit.js";
import {
  pushActivityEntry,
  activityIsNavigable,
  followAwaitsTarget,
  resolveFollowNavigation,
  useCaseNavigationTarget,
  highlightDurationMs,
  highlightNodes,
  highlightScreen,
  activityTargetExists,
  nextFollowState,
  followToggleClickAction,
  FOLLOW_OFF,
  WRITE_RERENDER_GRACE_MS,
  describeSubject,
} from "./activity.js";
import { renderDesignSystem } from "./design-system.js";
import { connectEvents } from "./sse.js";
import { applyCanvas } from "./canvas.js";
import { anchoredPosition, createCanvasInput } from "./canvas-input.js";
import { computeCanvasInsets, clampBarCenter } from "./canvas-insets.js";
import { updateWarningBadge } from "./warnings.js";
import { createBoardView } from "./board-view.js";
import { createBoardComments } from "./board-comments.js";
import { createUseCaseComments, itemOf } from "./usecases-comments.js";
import { createUseCasesView } from "./usecases.js";
import { createAnalysisView } from "./analysis.js";
import { createAnalysisKey } from "./analysis-key.js";
import { analysisFromRoute, analysisRouteFor } from "./analysis-route.js";
import * as analysisApi from "./analysis-api.js";
import { routeFor, sectionFromRoute } from "./usecases-view-switch.js";
import {
  MIN_BOARD_ZOOM,
  TOOL_MIN_ZOOM,
  MAX_BOARD_ZOOM,
  DEFAULT_BOARD_ZOOM,
  clampZoom,
  stepZoomDown,
  stepZoomUp,
  computeBoardVisibility,
  clusterToggleWrite,
  formatBoardStatus,
  countBoardItems,
} from "./board.js";
import { createProjectUI } from "./projects.js";
import { createTopbarFit } from "./topbar-fit.js";
import { createProjectDialogs } from "./project-dialogs.js";
import {
  readBoolPref,
  writeBoolPref,
  readStringPref,
  writeStringPref,
  readStringSetPref,
  writeStringSetPref,
  pickInitialScreen,
  parseLastSelection,
  parseZoomPref,
  parseEnumPref,
  parseBoardZoomPref,
} from "./prefs.js";
import { createInspectorPanel, applyInspectMode, updateInspectOverlay, placeInspectBox } from "./inspector.js";
import { buildEntries, resolveModelId } from "./inspector-data.js";
import { loadDaemonStorage } from "./daemon-prefs.js";

// CHR-924 — preferences live in the daemon's settings.json, not in this browser. They are loaded (top-level await) before anything below reads one; localStorage is only the source of the one-time carry-over and the pre-paint theme mirror. `localStorage` itself can throw on access in some privacy modes, so it is resolved tolerantly.
const localPrefs = (() => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
})();
const prefsStorage = await loadDaemonStorage(localPrefs);

const screenListEl = document.getElementById("screen-list");
const mockupListEl = document.getElementById("mockup-list");
const mockupViewEl = document.getElementById("mockup-view");
const screenFilterInput = document.getElementById("screen-filter-input");
const screenFilterHint = document.getElementById("screen-filter-hint");
const screenTagsToggle = document.getElementById("screen-tags-toggle");
const screenFilterClear = document.getElementById("screen-filter-clear");
const navTabScreens = document.getElementById("nav-tab-screens");
const navTabMockups = document.getElementById("nav-tab-mockups");
const navScrollEl = document.getElementById("nav-scroll");
const navTabChanged = document.getElementById("nav-tab-changed");
/** The branch of the open project (CHR-1526); null until it is created further down. */
let branchUi = null;
const navCountScreens = document.getElementById("nav-count-screens");
const navCountMockups = document.getElementById("nav-count-mockups");
const screenFrame = document.getElementById("screen-frame");
const canvasEl = document.getElementById("canvas");
// CHR-732 — the variant breadcrumb above the frame. onSelect is the nav tree's own human-navigation path (pauses follow).
let variantLayoutShown = false;
const variantBarEl = document.getElementById("variant-bar");
const variantUI = createVariantUI({
  barEl: variantBarEl,
  onSelect: (name) => selectScreenHuman(name),
  // CHR-738 — the Single | Compare toggle and the popover checkboxes; `compare` (below) is only read once the UI renders.
  compare: {
    state: () => compare.state(),
    onMode: (on) => (on ? enterCompare() : leaveCompare()),
    onPick: (name) => compare.toggle(name),
  },
});

/** The Inspect panel's "Variant" and "Also reached from" cards follow the inspected screen's data. */
function refreshInspectorVariant() {
  const screen = inspectedScreen();
  renderVariantInspector(variantInspectorEl, variantContext(buildScreenTree(screens), screen), screenFlows, screen, selectScreenHuman);
}

function refreshVariantUI() {
  const shown = variantUI.update(screens, screenFlows, currentScreen);
  refreshInspectorVariant();
  // The breadcrumb takes a band above the frame, so the fit zoom has to be recomputed when it appears or goes.
  if (shown !== variantLayoutShown) {
    variantLayoutShown = shown;
    updateCanvas();
  }
}
const screensStageEl = document.getElementById("screens-stage");
const mainEl = document.getElementById("main");
const mockupCommentLayerEl = document.getElementById("mockup-comment-layer");
const compareViewEl = document.getElementById("compare-view");
const comparePanelEl = document.getElementById("compare-panel");
const notesPanelText = document.getElementById("notes-panel-text");
const notesPanelChipsEl = document.getElementById("notes-panel-chips");
const notesPanelTagsEl = document.getElementById("notes-panel-tags");
const notesPanelEmptyEl = document.getElementById("notes-panel-empty");
const screenUseCasesEl = document.getElementById("screen-usecases");
const screenHolderEl = document.getElementById("screen-holder");
const frameCaptionEl = document.getElementById("frame-caption");
const emptyGuideEl = document.getElementById("empty-guide");
const emptyGuidePromptEl = document.getElementById("empty-guide-prompt");
const emptyGuideCopyBtn = document.getElementById("empty-guide-copy");
const screensViewEl = document.getElementById("screens-view");
const designSystemViewEl = document.getElementById("design-system-view");
const boardViewEl = document.getElementById("board-view");
const usecasesViewEl = document.getElementById("usecases-view");
const analysisViewEl = document.getElementById("analysis-view");
const usecasesCommentLayerEl = document.getElementById("usecases-comment-layer");
const usecasesCommentBannerEl = document.getElementById("usecases-comment-banner");
const boardSurfaceEl = document.getElementById("board-surface");
const boardCanvasEl = document.getElementById("board-canvas");
const boardCanvasInnerEl = document.getElementById("board-canvas-inner");
const boardTilesEl = document.getElementById("board-tiles");
const boardEdgesEl = document.getElementById("board-edges");
const boardEmptyStateEl = document.getElementById("board-empty-state");
const boardEmptyBodyEl = document.getElementById("board-empty-body");
const boardEmptyClearBtn = document.getElementById("board-empty-clear");
const boardClearPinsBtn = document.getElementById("board-clear-pins-btn");
const boardClustersToggleBtn = document.getElementById("board-clusters-toggle");
const boardCollapseAllBtn = document.getElementById("board-collapse-all-btn");
const toolGroupSepEl = document.getElementById("tool-group-sep");
const toolSectionSepEl = document.getElementById("tool-section-sep");
const resolvedToggleBtn = document.getElementById("resolved-toggle");
const toolToastEl = document.getElementById("tool-toast");
const boardCommentLayerEl = document.getElementById("board-comment-layer");
const commentsPinsRowEl = document.getElementById("comments-pins-row");
const commentsPinsToggleEl = document.getElementById("comments-pins-toggle");
const boardInspectLayerEl = document.getElementById("board-inspect-layer");
const boardInspectHoverEl = document.getElementById("board-inspect-hover");
const boardInspectSelectionEl = document.getElementById("board-inspect-selection");
const boardCommentCanvasLayerEl = document.getElementById("board-comment-canvas-layer");
const boardCommentBannerEl = document.getElementById("board-comment-banner");
const boardInspectHintEl = document.getElementById("board-inspect-hint");
const boardPresentedBannerEl = document.getElementById("board-presented-banner");
const boardPresentedTextEl = document.getElementById("board-presented-text");
const boardPresentedDismissBtn = document.getElementById("board-presented-dismiss");
const activityScreenHighlightEl = document.getElementById("activity-screen-highlight");
const flowModeToggle = document.getElementById("flow-mode-toggle");
const commentModeToggle = document.getElementById("comment-mode-toggle");
const notesToolToggle = document.getElementById("notes-tool-toggle");
const commentsToolToggle = document.getElementById("comments-tool-toggle");
const canvasControlsEl = document.getElementById("canvas-controls");
const zoomButtons = document.querySelectorAll(".zoom-button");
const zoomTrigger = document.getElementById("zoom-trigger");
const zoomMenu = document.getElementById("zoom-menu");
const zoomLabel = document.getElementById("zoom-label");
const zoomRange = document.getElementById("zoom-range");
const zoomFitLabel = document.getElementById("zoom-fit-label");
const zoomHintEl = document.getElementById("zoom-hint");
const zoomPopHint = document.getElementById("zoom-pop-hint");
const commentCountBadge = document.getElementById("comment-count-badge");
const warningBadge = document.getElementById("warning-badge");
const viewTabs = document.querySelectorAll(".view-tab");
const commentLayerEl = document.getElementById("comment-layer");
const agentLayerEl = document.getElementById("agent-layer");
const boardAgentLayerEl = document.getElementById("board-agent-layer");
const activityScreenHighlightBadgeEl = document.getElementById("activity-screen-highlight-badge");
const commentBannerEl = document.getElementById("comment-banner");
const bodyEl = document.getElementById("body");
const sidebarScreensEl = document.getElementById("sidebar-screens");
const sidebarScreensCollapseBtn = document.getElementById("sidebar-screens-collapse");
const sidebarScreensGripEl = document.getElementById("sidebar-screens-grip");
const appEl = document.getElementById("app");
const inspectModeToggle = document.getElementById("inspect-mode-toggle");
// CHR-1268 — the Inspect panel (right column) holds the inspector's list; it is also inspect mode's selection source (outline + label on the canvas).
const inspectorListEl = document.getElementById("inspector-list");
const inspectorEmptyEl = document.getElementById("inspector-empty");
const inspectorCountEl = document.getElementById("inspector-count");
const inspectorSummaryEl = document.getElementById("inspector-summary");
const inspectorDetailsEl = document.getElementById("inspector-details");
const variantInspectorEl = document.getElementById("variant-inspector");
const inspectorErrorEl = document.getElementById("inspector-error");
const inspectOverlayEl = document.getElementById("inspect-overlay");
const flowOverlayEl = document.getElementById("flow-overlay");
const noProjectStateEl = document.getElementById("no-project-state");
const projectButton = document.getElementById("project-button");
const projectButtonName = document.getElementById("project-button-name");
const emptyRecentList = document.getElementById("empty-recent-list");
const emptyRecentEl = document.getElementById("empty-recent");
const emptyPromptEl = document.getElementById("empty-ai-prompt");
const emptyErrorEl = document.getElementById("empty-error");
const emptyBtnOpen = document.getElementById("empty-btn-open");
const emptyBtnInit = document.getElementById("empty-btn-init");
const openProjectDialogEl = document.getElementById("open-project-dialog");
const initProjectDialogEl = document.getElementById("init-project-dialog");

/** @type {{ name: string, tags: string[], notes: string }[]} */
let screens = [];
/** @type {{ from: string, event: string, to: string, to_kind: string }[]} every flow edge of the project — the variant UI (CHR-732) reads "also reached from" and flow counts off it; kept fresh by loadScreens and the "flows" SSE event. */
let screenFlows = [];
/** @type {Map<string, { width: number, height: number }>} each screen's frame size — the nav tree's desktop / mobile icon (CHR-1267); an empty map falls back to the mobile icon. */
let screenViewports = new Map();
let currentScreen = null;
/** @type {{ name: string, title?: string, description?: string, tags: string[], variants: { id: string, title: string, description?: string }[] }[]} */
let mockups = [];
// Mutually exclusive with currentScreen — see selectScreen/selectMockup.
let currentMockup = null;
// The selected variant of currentMockup (CHR-1270) — the one the tree highlights, the canvas rings. In memory only: it resets with the mockup and is never persisted. Null while no mockup is open (or it has no variants).
/** @type {string | null} */
let currentMockupVariant = null;
// The Board's shared filter (CHR-624/ADR-005) — daemon-held, per project,
// not reset locally on a project switch (unlike the old purely-local
// version of this variable): loadBoardState() populates it from
// fetchBoardState() on boot/project-switch/resync, and every SSE
// board_state event overwrites it again, from EITHER door (this browser's
// own write, another tab, or an MCP agent). Renders instantly on every
// keystroke (refreshSidebar/renderBoardStatus read this directly); the
// write to the daemon is debounced — see screenFilterInput's listener.
let screenFilter = "";
/** @type {string[]} pinned screen names, same daemon-held/SSE-driven lifecycle as screenFilter. */
let pinnedScreens = [];
let currentView = "screens";
/** The open-thread count of the shown scope (the Comments tool's badge) and the shown scope's threads and messages (the Comments panel's list). */
let openCommentCount = 0;
let resolvedThreadCount = 0; // CHR-1292: the threads the Comments panel counts on its Resolved tab
let latestComments = { comments: [], threads: [] };
/** @type {"open" | "resolved"} the Comments panel's tab; Resolved also puts a check pin on every resolved thread. */
let commentsTab = "open";
/** @type {{ tag: string, notes: string }[]} every project tag with its own notes (CHR-596) — the Notes panel shows the ones the open screen carries. */
let tagNotes = [];
const expandedTagNotes = new Set(); // the tag notes the reader has opened, kept across re-renders
/** @type {"none" | "flow" | "comment" | "inspect"} */
let activeMode = "none";
let modeCleanup = () => {}; // click handling + outlines/markers inside the iframe
let warningBadgeCleanup = () => {}; // click-to-cycle listener on the warning badge
let warningCount = 0;
/** @type {"fit" | number} */
let zoom = "fit";
// CHR-1290/CHR-1291 — the canvas pans by scrolling where the frame overflows (drag, trackpad scroll) and by `canvasPan` where it fits; wheel zoom re-anchors through whichever applies.
/** How far the frame was moved off its centring by hand on an axis where it fits (an overflowing axis scrolls instead); applyCanvas hands back what it could apply. */
let canvasPan = { x: 0, y: 0 };
// CHR-1357 — the open mockup's own view on the free canvas (applyMockupCanvas in mockup-zoom.js): zoom, the hand-moved offset where the row fits, and (below) the scroll where it overflows. The zoom buttons are shared with the screen canvas; each keeps its own state (see setZoom/isMockupZoomActive).
/** @type {"fit" | number} */
let mockupZoom = "fit";
let mockupPan = { x: 0, y: 0 };
/** Zoom and pan remembered per mockup for this session (project root + name): switching away and back, or leaving the Mockups tab, restores them. Only a mockup without an entry opens in Fit. @type {Map<string, { zoom: "fit" | number, pan: { x: number, y: number }, scroll: { left: number, top: number } }>} */
let mockupViews = new Map();
/** The scroll to put back once the open mockup's frames are measured (a switch back, or a re-render of the same mockup): their sizes arrive one by one and the scroll range grows with them. */
let pendingMockupScroll = null;
/** How many of the open mockup's frames have reported their final size (or failed to render). */
let mockupFramesMeasured = new Set();
// CHR-628/CHR-629/CHR-630/CHR-631, ADR-005 — follow mode. `followState`
// itself is off/following/paused (see activity.js's nextFollowState);
// `activityFeed` is the last ACTIVITY_FEED_LIMIT tool calls, newest first,
// in-memory only — cleared on reload and on every project switch, never
// persisted. Only `followState.enabled` is a per-browser preference
// (readBoolPref below); `paused` always starts false on boot/project
// switch — there's nothing pending to have paused for yet.
let followState = FOLLOW_OFF;
// The last `enabled` value actually written to localStorage (review fix 7)
// — `null` up front so the very first renderFollowUI() call (boot, reading
// the persisted pref back in) still writes once; every OTHER call only
// writes when `enabled` actually changed, since renderFollowUI() runs on
// every pauseFollow() (a sidebar/tab/mode click, an agent Board
// presentation), none of which touch `enabled` at all.
let persistedFollowEnabled = null;
let activityFeed = [];
// CHR-1342 — the agents of this session and the two overlays that draw their avatars (the open screen's canvas, the Board's tiles); see syncAgentPresence.
const agentRegistry = createAgentRegistry();
// CHR-1359 — a comment thread's rim takes the palette slot of the agent who wrote last (the same slot the avatars use).
setAgentSlotLookup((name) => agentRegistry.entries().find((entry) => entry.name === name)?.slot ?? null);
const canvasPresence = createPresenceLayer(agentLayerEl, { onFrame: true });
const boardPresence = createPresenceLayer(boardAgentLayerEl, { onFrame: true });
// CHR-1343 — and the avatars of the entry points around the view that is open: nav card rows and tabs, the top-bar tabs, the Use Cases sub-view tabs and list.
const entryPresence = createEntryPresence({
  navScreensTab: navTabScreens,
  navMockupsTab: navTabMockups,
  screenListEl,
  mockupListEl,
  viewTab: (view) => [...viewTabs].find((tab) => tab.dataset.view === view) ?? null,
  ucSubTab: (section) => document.getElementById(`uc-view-tab-${section}`),
  ucListButton: () => document.getElementById("uc-list-button"), // built with the Use Cases controller, later than this
  ucRow: (id) => [...document.querySelectorAll("#uc-list-card [data-key]")].find((row) => row.dataset.key === `c:${id}`) ?? null,
  parentOfScreen: (name) => screens.find((s) => s.name === name)?.variant_of ?? null,
});
// CHR-1345 — and the avatars inside the views that are not the canvas: the open mockup's columns, the Use Cases view, the Design System view.
const viewPresence = {
  mockup: createViewPresence({ clipEl: document.getElementById("mockup-agent-clip"), layerEl: document.getElementById("mockup-agent-layer"), outlinesEl: document.getElementById("mockup-agent-outlines"), onFrame: true }), // over a user's mockup, which stays white
  usecases: createViewPresence({ clipEl: document.getElementById("usecases-agent-clip"), layerEl: document.getElementById("usecases-agent-layer"), outlinesEl: document.getElementById("usecases-agent-outlines") }),
  "design-system": createViewPresence({ clipEl: document.getElementById("design-system-agent-clip"), layerEl: document.getElementById("design-system-agent-layer"), outlinesEl: document.getElementById("design-system-agent-outlines") }),
};
let viewTickPending = false;
/** The agents the last sync drew inside a view, by key: the loop below redraws them from fresh geometry and calls for a full sync when this set would change. @type {Set<string>} */
let drawnInView = new Set();
let useCasesReady = false; // the Use Cases controller exists (its callbacks can run while it is being built)
let agentPresenceTimer = null;
/** The Board's node highlights, one per agent: screen, node ids, kind and when it ends. Applied again after a tile reloads. @type {Map<string, { screen: string, ids: string[], kind: "read" | "write", until: number }>} */
const boardHighlights = new Map();
let boardHighlightCleanups = []; // what applyBoardHighlight put on the tiles
let activityNodeHighlightCleanup = () => {}; // clears the current node-level read/write outline early (screen switch, a newer highlight superseding it)
let activityScreenHighlightCleanup = () => {}; // same, for the whole-screen write-html highlight
// A write's highlight waits for the re-render it caused (never landing on
// the stale pre-write DOM) — this is what it's waiting on: the screen the
// pending event targets, applied once that screen's `load` event fires, or
// after WRITE_RERENDER_GRACE_MS as a fallback if the load never arrives.
// See applyPendingActivityHighlight/scheduleActivityHighlight.
let pendingActivityHighlight = null; // { screen: string, event: object } | null
let activityHighlightGraceTimer = null;
// Follow-mode navigation is coalesced to at most once per 300ms (ADR-005) —
// a trailing throttle: within a burst, only the LAST event still navigates,
// after the window closes, not every one of them.
const ACTIVITY_NAVIGATE_THROTTLE_MS = 300;
let lastActivityNavigateAt = 0;
let throttledActivityEvent = null;
let activityNavigateThrottleTimer = null;
// CHR-779 — one navigating event whose screen/mockup target the lists don't
// contain yet (its `activity` beat the `change` that adds it); newest wins,
// dropped silently after WRITE_RERENDER_GRACE_MS. See flushHeldFollowEvent.
let heldFollowEvent = null;
let heldFollowTimer = null;
// CHR-779 — a component/pattern cue waits for the design-system view's own
// (re-)render; a write's cue stays armed until `expires` so the `change`
// re-render that follows it re-applies the cue instead of wiping it.
let pendingDesignSystemCue = null; // { target, kind, expires } | null
/** @type {ReturnType<typeof createZoomPill> | null} created with the zoom section below; the first updateCanvas() runs before it. */
let zoomPill = null;

let boardBuilt = false; // built lazily on first activation, then kept in sync via SSE — see loadBoard()
let activeProjectRoot = null; // the project root currently displayed; null while the empty state shows
let eventsConnected = true; // whether /events is open — the Live chip and the Agent bar's status
let eventSource; // current /events connection — closed and reopened with a fresh ?project= on every switch

// Which screen the iframe's CURRENT document actually renders — set from
// the `load` event, not from `currentScreen` (which can already point at a
// newer screen while the iframe is still mid-load). Node ids are only
// unique within one screen; reading the iframe's DOM for computed values
// without checking this first can silently return another screen's stale
// element under the same id. `pendingRenderScreen` captures which screen a
// given `srcdoc` assignment was for, so the `load` handler (which has no
// other way to know) can set `iframeRenderedScreen` correctly even if
// `currentScreen` has since moved on again.
let iframeRenderedScreen = null;
let pendingRenderScreen = null;
let pendingRenderOk = true; // whether the render pending in pendingRenderScreen succeeded
let iframeRenderOk = true; // ...and the one the iframe currently shows

// CHR-738 — side-by-side variant compare. Mode, selection and zoom are per-browser prefs (compare.js -> prefs.js).
const compare = createCompareView(
  {
    barEl: document.getElementById("compare-bar"),
    hintEl: document.getElementById("compare-hint"),
    canvasEl: document.getElementById("compare-canvas"),
    columnsEl: document.getElementById("compare-columns"),
    panelEl: comparePanelEl,
  },
  {
    storage: prefsStorage,
    getProject: () => activeProjectRoot,
    getScreens: () => screens,
    fetchRender: (screen) => fetchRender(screen, activeProjectRoot),
    fetchCompare: (base, others) => fetchCompare(base, others, activeProjectRoot),
    onAdd: () => variantUI.openPopover(currentScreen),
    isVisible: () => currentView === "screens" && currentMockup === null,
    onChange: () => {
      refreshSidebar();
      applyMainVisibility();
    },
  },
);

/** Compare needs the open screen's variant family; comment, inspect and flow mode are all off while comparing (flow navigates in Single). */
function enterCompare() {
  if (!currentScreen) return;
  if (activeMode !== "none") setMode(activeMode);
  pauseFollow(); // a navigation that leaves the family would end the comparison
  compare.enter(currentScreen);
}

/** Back to Single, on the screen that was open when compare started. */
function leaveCompare() {
  const back = compare.leave();
  if (back && back !== currentScreen) selectScreenHuman(back);
}

// Board zoom's own value (CHR-623) — separate from `zoom`/`mockupZoom`
// (the screen canvas / mockup row) since it's a different surface with its
// own persisted level; see prefs.parseBoardZoomPref.
let boardZoom = DEFAULT_BOARD_ZOOM;
let boardEdgesVisible = true;
// CHR-733 — the "Clusters" toggle is a per-browser preference like the edges
// toggle; `expandedClusters` is the daemon-held, SSE-driven shared state (same
// lifecycle as `pinnedScreens`), stored as given by the daemon.
let boardClustersOn = true;
let expandedClusters = [];
// Whether `expandedClusters` holds a list the daemon sent for the current project (CHR-1297: the first one is only a baseline for the tree sync).
let expandedClustersSeen = false;
// The zoom "Fit all" last computed, if any — the only way to know whether
// its quick-jump button should read active, since (unlike "100%") its
// target isn't a fixed constant. Set from board.setZoom's onZoomChange
// callback (source === "fitall"), read by syncZoomUI (the pill's Fit button).
let lastFitAllZoom = null;
// Debounces the board zoom preference write (CHR-623 review finding 3) — a
// slider drag fires onZoomChange, and so a localStorage write, on every
// `input` tick; only the LAST value in a burst is worth persisting.
let boardZoomPrefWriteTimer = null;
const BOARD_ZOOM_PREF_WRITE_DEBOUNCE_MS = 300;

function scheduleBoardZoomPrefWrite(value) {
  clearTimeout(boardZoomPrefWriteTimer);
  boardZoomPrefWriteTimer = setTimeout(
    () => writeStringPref(prefsStorage, "artisign.boardZoom", String(value)),
    BOARD_ZOOM_PREF_WRITE_DEBOUNCE_MS,
  );
}

const board = createBoardView({
  onToggleCluster: toggleCluster,
  surfaceEl: boardSurfaceEl,
  canvasEl: boardCanvasEl,
  canvasInnerEl: boardCanvasInnerEl,
  tilesEl: boardTilesEl,
  edgesEl: boardEdgesEl,
  emptyStateEl: boardEmptyStateEl,
  emptyStateBodyEl: boardEmptyBodyEl,
  onZoomChange: (value, source) => {
    if (source === "fitall") lastFitAllZoom = value;
    boardZoom = value;
    scheduleBoardZoomPrefWrite(value);
    syncZoomUI();
    if (currentView === "board") {
      boardCanvas.layout(); // the tools' limit is the zoom: the banner and an open popover follow
      syncBoardTools();
    }
  },
  // CHR-623 review finding 2: a relayout can change the grid shape under a
  // `lastFitAllZoom` that was exact for the PREVIOUS shape — invalidate it
  // so "Fit all" stops reading as active for a value it wouldn't actually
  // compute anymore.
  onRelayout: () => {
    lastFitAllZoom = null;
    syncZoomUI();
  },
  onTogglePin: (screen) => toggleScreenPin(screen),
  onLayout: () => {
    boardComments.layout();
    if (currentView !== "board") return;
    syncAgentPresence(); // the avatars follow the tiles; a reloaded tile gets its highlight back
    applyBoardHighlight();
    boardCanvas.layout();
    syncBoardInspectOverlay();
    if (activeMode === "inspect") inspectorPanel.refreshExpanded(); // a reloaded tile: the selection's values are read again
  },
  onTileKeydown: (evt) => onShortcutKeydown(evt),
  onManualNavigate: () => pauseFollow(), // a drag or the wheel on the Board is human navigation (ADR-005 pause rule 1)
  getInsets: measureCanvasInsets,
});
board.mount();

// CHR-1264 — read-only comment pins on the tiles (overlay in this document; nothing inside a tile iframe).
const BOARD_COMMENTS_KEY = "artisign.board.comments";
const BOARD_RESOLVED_KEY = "artisign.board.showResolved";
let boardCommentsOn = readBoolPref(prefsStorage, BOARD_COMMENTS_KEY, true);
// CHR-1292 — the Show resolved switch is one state for the Screens view and the Board, kept in the view state and the prefs, never derived from the comments (the key keeps its old name so a stored choice survives).
let showResolvedOn = readBoolPref(prefsStorage, BOARD_RESOLVED_KEY, false);
let boardCommentsRequestId = 0;
/** What the last GET /api/comments?scope=screens answered: the Comments panel lists it on the Board. */
let latestBoardComments = { comments: [], threads: [] };
const boardComments = createBoardComments({
  layerEl: boardCommentLayerEl,
  surfaceEl: boardSurfaceEl,
  geometry: () => board.commentGeometry(),
  enabled: boardCommentsOn,
  showResolved: showResolvedOn,
  onZoomToTile: (screen) => board.zoomToTile(screen),
  // A pin or chip opens the thread in the comment canvas's popover (CHR-1295); a second press on the open one closes it.
  onOpenThread: (id) => (boardCanvas.activeThread() === id ? boardCanvas.dismiss() : boardCanvas.openThread(id)),
  onOpenInScreens: (screen, threadId) => void openScreenThread(screen, threadId),
});

// CHR-1295, CHR-1296 — Comment and Inspect on the Board. The comment canvas (comment-canvas.js) serves the popover and the new-thread composer on a board host; board-comments.js keeps drawing the pins. One pointer layer (board-pick.js) and one hit-test (tile-hit.js) feed both tools.
/** The screen whose elements the Inspect panel lists while the Board shows (null: nothing inspected yet). */
let boardInspectScreen = null;
/** The element under the pointer in Inspect mode: its screen and DOM id, looked up again on every placement (a tile can reload under it). @type {{ screen: string, id: string } | null} */
let boardInspectHover = null;
/** The panel's entries for `boardInspectScreen` are on their way: a second click waits for them. @type {Promise<void> | null} */
let boardInspectLoad = null;

const boardHost = createBoardHost({
  layerEl: boardCommentCanvasLayerEl,
  stageEl: boardViewEl,
  getFrames: () => board.tileFrames(),
  getZoom: () => boardZoom,
});

/** Posts one thread action from the board's popover; the Board's threads reload at once (the SSE "comments" event would a moment later). @param {Parameters<typeof postComment>[0]} input */
async function boardCommentAction(input) {
  const result = await postComment(input, activeProjectRoot);
  if (result.ok) await loadBoardComments();
  return result;
}

const boardCanvas = createCommentCanvas({
  host: boardHost,
  bannerEl: boardCommentBannerEl,
  keyOf: (t) => t.screen ?? null,
  canWrite: () => boardZoom >= TOOL_MIN_ZOOM,
  onActiveChange: () => {
    boardComments.setActiveThread(boardCanvas.activeThread());
    markActiveCommentRow();
  },
  // A resolve or delete takes its pin with it: the focus goes back to a marker of the thread, else the Comment tool.
  fallbackFocus: (threadId) => (threadId ? boardComments.markerOf(threadId) : null) ?? commentModeToggle,
  actions: {
    setMode: (on) => {
      if (on !== (activeMode === "comment")) setMode("comment");
    },
    create: (nodeId, text, screen, offsets) => (screen === null ? Promise.resolve({ ok: false, message: "No screen is open." }) : boardCommentAction({ screen, node_id: nodeId, text, ...(offsets ? { offsets } : {}) })),
    reply: (rootId, text) => boardCommentAction({ parent_id: rootId, text }),
    resolve: (rootId) => boardCommentAction({ parent_id: rootId, text: "", resolved: true }),
    reopen: (rootId) => boardCommentAction({ action: "reopen", comment_id: rootId }),
    remove: (rootId) => boardCommentAction({ action: "delete", comment_id: rootId }),
    reanchor: () => Promise.resolve({ ok: false, message: "Moving a thread to another element is done in the Screens view." }),
    copy: (text) => {
      void navigator.clipboard?.writeText(text).catch(() => {});
    },
    openInScreens: (threadId) => {
      const screen = boardComments.screenOf(threadId);
      if (screen !== null) void openScreenThread(screen, threadId);
    },
  },
});

/** The element Inspect would select at a hit: the nearest one with an id, never the screen root. @param {Document} doc @param {Element | null} el */
function inspectTarget(doc, el) {
  const withId = el?.closest("[id]") ?? null;
  return withId && withId !== doc.body.firstElementChild ? withId : null;
}

const boardPicker = createBoardPicker({
  containerEl: boardCanvasEl,
  targetSelector: ".board-tile-pick",
  frames: () => board.tileFrames(),
  onHover: (hit, el) => {
    if (activeMode === "comment") {
      // Below the zoom limit writing is off: no outline invites a click.
      boardCanvas.hover(hit?.screen ?? null, hit && el && boardZoom >= TOOL_MIN_ZOOM ? commentTarget(hit.doc, el) : null);
    } else if (activeMode === "inspect") {
      const target = hit && boardZoom >= TOOL_MIN_ZOOM ? inspectTarget(hit.doc, el) : null;
      boardInspectHover = target ? { screen: hit.screen, id: target.id } : null;
      syncBoardInspectOverlay();
    }
  },
  onPick: (hit, el) => {
    if (activeMode === "comment") {
      if (hit && el) boardCanvas.pick(hit.screen, commentTarget(hit.doc, el), { x: hit.x, y: hit.y }); // empty board space does nothing
    } else if (activeMode === "inspect") {
      if (boardZoom < TOOL_MIN_ZOOM) return;
      const target = hit ? inspectTarget(hit.doc, el) : null;
      if (hit && target) void inspectBoardElement(hit.screen, target.id);
      else clearInspectFocus(); // empty board space, or the screen itself, clears the selection
    }
  },
});

/** Selects an element of a tile in the Inspect panel: the panel lists that tile's screen first when it showed another. @param {string} screen @param {string} domId */
async function inspectBoardElement(screen, domId) {
  if (boardInspectScreen !== screen) {
    boardInspectScreen = screen;
    syncPanelContext();
    inspectorPanel.clearFocus();
    boardInspectLoad = loadInspectorEntries();
    refreshInspectorVariant();
  }
  await boardInspectLoad;
  if (boardInspectScreen !== screen || currentView !== "board") return;
  const { modelId } = resolveModelId(domId, inspectorPanel.getModelIds());
  handleInspectSelect(modelId, domId);
}

/** Puts the hover and selection outlines over their elements in the tiles, from the tiles' on-screen rects (they follow pan, zoom and reloads). */
function syncBoardInspectOverlay() {
  const frames = board.tileFrames();
  const origin = boardInspectLayerEl.getBoundingClientRect();
  const boxOf = (screen, id) => {
    const frame = frames.find((f) => f.screen === screen);
    const el = frame?.doc()?.getElementById(id);
    if (!frame || !el) return null;
    const b = elementClientBox(frame, el);
    return { left: b.left - origin.left, top: b.top - origin.top, right: b.right - origin.left, bottom: b.bottom - origin.top };
  };
  const inspecting = currentView === "board" && activeMode === "inspect";
  placeInspectBox(boardInspectHoverEl, inspecting && boardInspectHover ? boxOf(boardInspectHover.screen, boardInspectHover.id) : null, boardInspectHover?.id ?? null);
  const selected = inspecting ? inspectorPanel.getFocusedDomId() : null;
  placeInspectBox(boardInspectSelectionEl, selected && boardInspectScreen ? boxOf(boardInspectScreen, selected) : null, inspectorPanel.getFocusedLabel());
}

/** Comment mode belongs to the canvas of the view that shows: the Screens view's or the Board's. */
function syncCommentModes() {
  commentCanvas.setMode(activeMode === "comment" && currentView !== "board" && currentView !== "usecases");
  useCaseComments.setMode(activeMode === "comment" && currentView === "usecases");
  syncBoardTools();
}

/** Whichever tool is active on the Board gets the pointer layer; below the zoom limit the tools say so instead of acting. */
function syncBoardTools() {
  const onBoard = currentView === "board";
  boardCanvas.setMode(activeMode === "comment" && onBoard);
  const picking = onBoard && (activeMode === "comment" || activeMode === "inspect");
  boardPicker.setActive(picking);
  board.setPickTool(picking);
  if (!(onBoard && activeMode === "inspect")) boardInspectHover = null;
  const tooLow = onBoard && activeMode === "inspect" && boardZoom < TOOL_MIN_ZOOM;
  boardInspectHintEl.hidden = !tooLow;
  if (tooLow) boardInspectHintEl.textContent = "Zoom in to inspect";
  syncBoardInspectOverlay();
  boardPicker.refresh();
}

// Empty board space (the surface, the canvas and the tiles' own box, never a tile or its controls): Inspect clears its selection there.
boardSurfaceEl.addEventListener("click", (evt) => {
  if ((evt.target === boardSurfaceEl || evt.target === boardCanvasEl || evt.target === boardTilesEl) && activeMode === "inspect") clearInspectFocus();
});

boardSurfaceEl.addEventListener(
  "scroll",
  () => {
    boardCanvas.layout();
    syncBoardInspectOverlay();
    boardPicker.refresh();
  },
  { passive: true },
);

/** The Comments tool on the Board: the pins and count chips on the tiles on/off. */
function toggleBoardComments() {
  boardCommentsOn = !boardCommentsOn;
  writeBoolPref(prefsStorage, BOARD_COMMENTS_KEY, boardCommentsOn);
  boardComments.setEnabled(boardCommentsOn);
  if (!boardCommentsOn) boardCanvas.dismiss(); // a popover without its pins would hang in the air
  commentsPinsToggleEl.checked = boardCommentsOn;
  renderBoardStatus(); // the Comments tool's state follows
}
resolvedToggleBtn.addEventListener("click", () => {
  showResolvedOn = !showResolvedOn;
  writeBoolPref(prefsStorage, BOARD_RESOLVED_KEY, showResolvedOn);
  syncResolvedPins(); // the Screens view's pins and the Board's
  syncToolStates();
  if (showResolvedOn) showResolvedHint();
});

/** CHR-1292 — a short, non-blocking hint beside the tool bar; no modal. */
let toolToastTimer;
function showToolToast(text) {
  toolToastEl.textContent = text;
  toolToastEl.hidden = false;
  clearTimeout(toolToastTimer);
  toolToastTimer = setTimeout(() => (toolToastEl.hidden = true), 3500);
}

/** Switching Show resolved on says why nothing appears: no resolved comments, or the pins are off. */
function showResolvedHint() {
  const onBoard = currentView === "board";
  if (resolvedCommentCount() === 0) showToolToast(onBoard ? "No resolved comments on the board" : currentMockup !== null ? "No resolved comments on this mockup" : "No resolved comments on this screen");
  else if (onBoard && !boardCommentsOn) showToolToast("Comments are off on the Board: turn them on to see the resolved pins");
}

/** The resolved threads the switch is about: the shown tiles on the Board, the open screen (or mockup) elsewhere. The Comments panel's Resolved tab counts the same threads. */
function resolvedCommentCount() {
  if (currentView === "board") return boardComments.summary(computeBoardVisibility(screens, screenFilter, pinnedScreens).visibleNames).resolved;
  return resolvedThreadCount;
}

/** One request for every screen's threads; the board's markers and status line follow. */
async function loadBoardComments() {
  const project = activeProjectRoot;
  if (!project) return;
  const requestId = ++boardCommentsRequestId;
  const result = await fetchScreenComments(project);
  if (requestId !== boardCommentsRequestId || project !== activeProjectRoot) return; // a newer request or a project switch moved on
  boardComments.setData({ comments: result.comments, threads: result.threads });
  boardCanvas.setData({ scope: "board", comments: result.comments, threads: result.threads });
  latestBoardComments = { comments: result.comments, threads: result.threads };
  if (currentView === "board" && toolPanels.isShown("comments")) renderCommentsList();
  renderBoardStatus();
}

/**
 * "Open in Screens" from a board preview: the Screens view on that screen with the thread's popover open.
 * @param {string} screen
 * @param {string | null} threadId
 */
async function openScreenThread(screen, threadId) {
  pauseFollow(); // a human navigation, like a tab or sidebar click
  if (compare.isOn()) compare.leave();
  setView("screens");
  if (currentScreen !== screen || currentMockup !== null) await selectScreen(screen);
  if (threadId !== null) commentCanvas.openThread(threadId);
}

// Use Cases tab: nothing is fetched until the tab is first shown. Opening a mapped screen leaves the tab for Screens.
const useCases = createUseCasesView({
  rootEl: usecasesViewEl,
  getProject: () => activeProjectRoot,
  getProjectName: () => projectButtonName.textContent ?? "",
  getScreens: () => screens,
  onDataChanged: () => updateScreenUseCases(), // the reverse entry follows `usecases` events
  viewSwitchParent: document.getElementById("app"), // CHR-1327: the view switch floats under the view tabs, centred on the window,
  viewSwitchBefore: document.getElementById("body"), // and follows the top bar in the tab order
  onSectionChange: () => {
    syncToolStates();
    syncZoomUI(); // the zoom pill is there for a case's flow only
    if (currentView === "usecases") syncRoute(); // the view is part of the URL: back and forward step through the views
  },
  onZoomChange: () => syncZoomUI(), // the storyboard's flow zoomed, or appeared or went (CHR-1307)
  onPresenceChange: () => syncAgentPresence(), // CHR-1343: the open case, the section, the fold or the list rows moved: so do the entry avatars
  onCaseChange: () => {
    // CHR-1311: the Coverage tool applies while a case is open in the storyboard; its panel names that case.
    syncToolStates();
    syncPanelContext();
  },
  coverageEl: document.getElementById("coverage-panel"),
  onShowCoverage: () => {
    pauseFollow(); // opening a panel is the human working, as the tool button's click (ADR-005 pause rule 1)
    toolPanels.open("coverage");
  },
  // CHR-1303: the step drawer shares the right slot with the Coverage panel (tool-panels.js id `drawer`).
  drawerEl: document.getElementById("step-drawer-panel"),
  onDrawerChange: (open) => {
    if (open) {
      pauseFollow(); // picking a step is the human working on the case
      toolPanels.open("drawer");
    } else if (toolPanels.isOpen("drawer")) toolPanels.closeOne("drawer", true);
  },
  fetchRender,
  fetchScreenNodes,
  onOpenFindings: (id) => openFindings(id),
  openScreen: (screen, node) => openScreenPlace(screen, node),
});
useCasesReady = true;

/** Opens a screen in the Screens view, with an element selected when one is named. */
async function openScreenPlace(screen, node) {
  pauseFollow();
  setView("screens");
  if (screen !== currentScreen || currentMockup !== null) await selectScreen(screen);
  if (node) handleInspectSelect(node, node); // an element-mapped frame opens the screen with that element selected (canvas outline)
}

// CHR-1246 — the key to the marks of all Analysis views.
const analysisKey = createAnalysisKey({ popoverEl: document.getElementById("analysis-key"), barEl: document.getElementById("tool-bar") });

// Analysis tab (CHR-1226): nothing is fetched until the tab is shown.
const analysis = createAnalysisView({
  rootEl: analysisViewEl,
  project: () => activeProjectRoot,
  api: analysisApi,
  onGo: (target) => void openAnalysisTarget(target),
  onRoute: (hash, { replace }) => {
    if (currentView !== "analysis" || location.hash === hash) return;
    history[replace ? "replaceState" : "pushState"](null, "", location.pathname + location.search + hash);
  },
  onView: (id) => analysisKey.setView(id),
  onFold: (fold) => agentBar.setAutoFolded(fold, "journey-map"), // CHR-1246: beside the journey map's panel and split view
  prefs: prefsStorage,
  hasScreens: () => screens.length > 0,
  projectName: () => projectButtonName.textContent ?? "",
});

/** What a place inside Analysis opens its view with: its route's filters, or for Coverage and Data objects the place itself. */
function analysisFiltersFor(target) {
  const { section, stage, journey, visit, focus } = target;
  if (section === "journey") return stage ? { stage } : journey ? { visit: visit ? `${journey}/${visit}` : journey } : {};
  if (section === "graph") return { focus };
  if (section === "findings") return {};
  return target;
}

/** One click from a finding to its place. It is a step of its own in the history, so Back returns to the filtered findings. */
async function openAnalysisTarget(target) {
  pauseFollow();
  if (target.view === "analysis") {
    const filters = analysisFiltersFor(target);
    history.pushState(null, "", location.pathname + location.search + analysisRouteFor(target.section, filters));
    analysis.setView(target.section, filters);
    return void analysis.refresh();
  }
  const section = target.object ? "objects" : "cases";
  history.pushState(null, "", location.pathname + location.search + (target.view === "screens" ? "" : routeFor(section)));
  if (target.view === "screens") return openScreenPlace(target.screen, target.node);
  useCases.setSection(section, { focus: false });
  setView("usecases");
  if (target.useCase) await useCases.showStep(target.useCase, target.variant, target.step);
}

let analysisRefreshTimer = null;
/** The plan changed: the open Analysis tab reads it again, once per burst. */
function scheduleAnalysisRefresh() {
  if (currentView !== "analysis") return;
  clearTimeout(analysisRefreshTimer);
  analysisRefreshTimer = setTimeout(() => void analysis.refresh(), 300);
}

/**
 * Pin/unpin one screen (CHR-624) — shared by the sidebar's pin button and
 * the board tile's pin button, both of which call this the same way. Fires
 * the write and returns; the actual UI update comes back through the SSE
 * `board_state` broadcast (handleBoardStateEvent), same as every other
 * client on this project including this one — see api.js's setBoardState
 * for why this never applies its own result directly.
 * @param {string} screen
 * @param {string[]} [screensToPin] the screen plus its variants when pinning a sidebar group row
 */
function toggleScreenPin(screen, screensToPin = [screen]) {
  if (!activeProjectRoot) return;
  // CHR-731 — a sidebar group row passes its whole subtree, pinned or
  // unpinned in ONE write; a partly pinned group pins the rest.
  const op = screensToPin.every((name) => pinnedScreens.includes(name)) ? "remove" : "add";
  reportBoardStateFailure(
    setBoardState(activeProjectRoot, { pins: { op, screens: screensToPin } }),
  );
}

boardClearPinsBtn.addEventListener("click", () => {
  if (activeProjectRoot) reportBoardStateFailure(setBoardState(activeProjectRoot, { pins: { op: "clear" } }));
});
boardEmptyClearBtn.addEventListener("click", () => {
  screenFilterClear.click(); // the same path as the find field's own clear button
});

// CHR-625/ADR-005 review fix — whether the "agent switched you here" banner
// is currently up. The banner's own `hidden` attribute is derived DOM state;
// this flag is the source of truth updateAgentPresentedBannerText() (called
// from renderBoardStatus, on every board-state-relevant change) reads to
// decide whether to keep re-deriving the banner's own count. A captured
// count read once at presentation time can go stale: the agent's usual
// sequence is `write_html` then `set_board_state`, two SSE messages in
// quick succession, and handleChangeEvent's loadScreens() isn't serialised
// against handleBoardStateEvent — the board_state event can fire against
// the OLD `screens` array, then loadScreens() resolves and the board grows
// a tile the banner's text never learns about. Re-deriving it the same way
// the toolbar status text already does (same computeBoardVisibility call)
// keeps the two in permanent agreement instead.
let agentPresentationActive = false;

/**
 * CHR-625/ADR-005 — the "Agent switched you here" pill banner (see the
 * `board-view-presented` design screen). Shown over the Board tab whenever a
 * `board_state` SSE event's `source` is `"agent"`; stays up until the human
 * dismisses it, no auto-dismiss timer, and a further agent presentation
 * while it's already showing just refreshes the count in place.
 */
function showAgentPresentedBanner() {
  agentPresentationActive = true;
  // Unhide BEFORE writing the text: a screen reader generally doesn't
  // announce a text change made to a still-hidden live region (role="status"
  // on #board-presented-banner in index.html) — the unhide itself is what
  // must trigger the announcement.
  boardPresentedBannerEl.hidden = false;
  updateAgentPresentedBannerText();
  renderBoardStatus(); // the card's line says the agent put the screens there
}

function hideAgentPresentedBanner() {
  agentPresentationActive = false;
  boardPresentedBannerEl.hidden = true;
  renderBoardStatus(); // the card's line stops saying the agent put the screens there
}

boardPresentedDismissBtn.addEventListener("click", () => hideAgentPresentedBanner());

/** What the Board counts: clusters and plain screens, not every variant (see countBoardItems). */
function boardItemCount(visibility = computeBoardVisibility(screens, screenFilter, pinnedScreens)) {
  return countBoardItems(screens, visibility.visibleNames, boardClustersOn);
}

/** The banner's words (design `board-view-presented`): "The agent switched you to the Board to show **5 screens**". Never rewritten while they read the same, so the live region speaks only for a real change. */
function updateAgentPresentedBannerText() {
  if (!agentPresentationActive) return;
  const shownCount = boardItemCount();
  const text = shownCount === 0 ? "The agent switched you to the Board" : `The agent switched you to the Board to show ${shownCount} screen${shownCount === 1 ? "" : "s"}`;
  if (boardPresentedTextEl.textContent === text) return;
  const parts = [document.createTextNode("The agent switched you to the Board")];
  if (shownCount > 0) {
    const count = document.createElement("b");
    count.textContent = `${shownCount} screen${shownCount === 1 ? "" : "s"}`;
    parts.push(document.createTextNode(" to show "), count);
  }
  boardPresentedTextEl.replaceChildren(...parts);
}

/** Re-renders everything the Board derives from screens/filter/pins/comments — the card's status line and Clear pins, the empty state's button, the banner, the tools — cheap and pure, so it is called on every board-state-relevant change, not just while the Board shows. */
function renderBoardStatus() {
  const visibility = computeBoardVisibility(screens, screenFilter, pinnedScreens);
  const boardCard = currentView === "board" && navTab === "screens";
  if (boardCard) screenFilterHint.textContent = formatBoardStatus(boardItemCount(visibility), { filtered: screenFilter.trim() !== "", presented: agentPresentationActive });
  // Gated on the raw pin list, not `visibility.pinnedCount`: the latter is the CLEANED count (a pin whose screen no longer exists is dropped from it), so a project whose pins are entirely ghosts — a branch switch or a hand-deleted file the daemon never pruned — would hide the one button that can get rid of them.
  boardClearPinsBtn.hidden = !boardCard || pinnedScreens.length === 0;
  boardEmptyClearBtn.hidden = screenFilter.trim() === "";
  updateAgentPresentedBannerText(); // CHR-625 — keeps the banner's own count from drifting away from this same visibility computation
  syncToolStates();
}

/** Header click on a cluster frame (CHR-733): expand adds the main screen, collapse removes every member listed in `expanded`. The re-render comes back through the `board_state` broadcast, like a pin. */
function toggleCluster(cluster) {
  if (!activeProjectRoot) return;
  reportBoardStateFailure(setBoardState(activeProjectRoot, { expanded: clusterToggleWrite(cluster, expandedClusters) }));
}

boardCollapseAllBtn.addEventListener("click", () => {
  if (activeProjectRoot) reportBoardStateFailure(setBoardState(activeProjectRoot, { expanded: { op: "clear" } }));
});

/** Board clusters on/off, shared by the Clusters tool and the settings menu (CHR-926). */
function setBoardClusters(on) {
  boardClustersOn = on;
  writeBoolPref(prefsStorage, "artisign.boardClusters", boardClustersOn);
  if (boardBuilt) board.setClusterState({ clusters: boardClustersOn });
  syncToolStates();
}

boardClustersToggleBtn.addEventListener("click", () => setBoardClusters(!boardClustersOn));

boardClustersOn = readBoolPref(prefsStorage, "artisign.boardClusters", boardClustersOn);

// CHR-910 / CHR-926 — chrome theme (System / Light / Dark), chosen in the settings menu and cycled by T. The pre-paint inline script in index.html already set data-theme; this re-applies it with the full module and keeps it live.
const osDarkQuery = prefersDarkQuery(window);
let themePref = parseEnumPref(readStringPref(prefsStorage, THEME_PREF_KEY, DEFAULT_THEME_PREF), THEME_PREFS, DEFAULT_THEME_PREF);

// The pre-paint script in index.html can only read localStorage; the daemon value stays the truth and this is just its cache.
function mirrorTheme() {
  try {
    localPrefs?.setItem(THEME_PREF_KEY, themePref);
  } catch {
    // ignore — the mirror is best-effort
  }
}

/** The one place the theme changes: the menu's segments and the T shortcut both end here. */
function setThemePref(pref) {
  themePref = parseEnumPref(pref, THEME_PREFS, DEFAULT_THEME_PREF);
  writeStringPref(prefsStorage, THEME_PREF_KEY, themePref);
  mirrorTheme();
  applyTheme(document.documentElement, themePref, osDarkQuery);
}

mirrorTheme();
applyTheme(document.documentElement, themePref, osDarkQuery);
watchSystemTheme(document.documentElement, osDarkQuery, () => themePref);
const macPlatform = isMacPlatform(navigator);
applyShortcutHints(document, macPlatform); // the keys shown in tooltips and menus come from the same mapping the handler below binds
initTooltips(document);

/** Board flow arrows on/off, shared by the Flow tool (on the Board) and the settings menu (CHR-926). */
function setBoardEdges(on) {
  boardEdgesVisible = on;
  writeBoolPref(prefsStorage, "artisign.boardEdgesVisible", boardEdgesVisible);
  board.setEdgesVisible(boardEdgesVisible);
  syncToolStates();
}

boardZoom = clampZoom(parseBoardZoomPref(readStringPref(prefsStorage, "artisign.boardZoom", null), boardZoom, MIN_BOARD_ZOOM, MAX_BOARD_ZOOM));
boardEdgesVisible = readBoolPref(prefsStorage, "artisign.boardEdgesVisible", boardEdgesVisible);
board.setZoom(boardZoom);
board.setEdgesVisible(boardEdgesVisible);

/** The screen the Inspect panel lists: the open one, or on the Board the one last inspected on a tile. */
function inspectedScreen() {
  return currentView === "board" ? boardInspectScreen : currentScreen;
}

/** @param {string | null} screen */
function getRenderedDocForScreen(screen) {
  if (currentView === "board") return screen === null ? null : (board.tileFrames().find((f) => f.screen === screen)?.doc() ?? null);
  return screen !== null && iframeRenderedScreen === screen ? screenFrame.contentDocument : null;
}

const inspectorPanel = createInspectorPanel(
  { listEl: inspectorListEl, emptyEl: inspectorEmptyEl, errorEl: inspectorErrorEl, summaryEl: inspectorSummaryEl, detailsEl: inspectorDetailsEl },
  { getRenderedDoc: getRenderedDocForScreen, onSelect: (id) => handleInspectSelect(id, id), showScreen: () => currentView === "board" }, // a row selects like a click on the canvas: the outline follows
);

/** @type {{ run: () => void } | null} */ let topbarFit = null;
const projectUI = createProjectUI(
  {
    buttonEl: projectButton,
    nameEl: projectButtonName,
    repoEl: document.getElementById("project-button-repo"),
    backPillEl: document.getElementById("ws-back-pill"),
    backBtnEl: document.getElementById("ws-back"),
    backLabelEl: document.getElementById("ws-back-label"),
    noProjectEl: noProjectStateEl,
    bodyEl,
    topbarEl: document.getElementById("topbar"),
    emptyRecentListEl: emptyRecentList,
    emptyRecentEl,
    emptyPromptEl,
    emptyErrorEl,
    emptyBtnOpenEl: emptyBtnOpen,
    emptyBtnInitEl: emptyBtnInit,
  },
  {
    // Answers the message to show when it fails (the no-project card says it).
    onOpenRecent: async (dir) => {
      // Only the request itself is "could not reach artisign"; a failure while applying its result is reported as what it is (it propagates to the card).
      let result;
      try {
        result = await openProject(dir);
      } catch (err) {
        console.error(err);
        return "Could not reach artisign. Try again.";
      }
      if (result.ok) {
        await applyProjectsResult(result.projects);
        return null;
      }
      console.error(result.message);
      await syncProjects(); // the recent path may no longer exist — drop it from the list
      return result.message;
    },
    onRender: () => topbarFit?.run(),
    // CHR-1521: one click to every project.
    onWorkspace: () => {
      workspaceView.show();
      loadHomeFolder();
    },
    onBack: () => {
      workspaceView.hide();
      projectButton.focus();
    },
    onInitDialog: () => projectDialogs.showInitDialog(),
  },
);

const projectDialogs = createProjectDialogs(
  { openDialogEl: openProjectDialogEl, initDialogEl: initProjectDialogEl, fallbackFocusEl: projectButton },
  {
    // "Add folder…" adds it to the workspace's Folders; the tab keeps its project.
    onOpen: async (dir) => {
      const result = await openProject(dir);
      if (result.ok) {
        projectsRequestId++; // supersede any in-flight sync: it predates this open
        renderProjects(result.projects);
        void workspaceView.showFolder(dir);
      }
      return result;
    },
    onInit: async (dir, name) => {
      const result = await initProject(dir, name);
      if (result.ok) {
        await applyProjectsResult(result.projects);
        workspaceView.hide();
      }
      return result;
    },
  },
);

// The workspace (CHR-1412, CHR-1521). Opening or creating a project from it is the same switch as from the folder browser.
let homeFolder = "";
const workspaceView = createWorkspaceView({
  rootEl: document.getElementById("workspace-view"),
  home: () => homeFolder,
  // The answer and the switch are apart: the workspace applies it only if its click is still the latest.
  openProject: async (dir) => {
    const result = await openProject(dir);
    return result.ok ? { ok: true, apply: () => applyProjectsResult(result.projects) } : result;
  },
  initProject: async (dir, name, options) => {
    const result = await initProject(dir, name, options);
    return result.ok ? { ok: true, apply: () => applyProjectsResult(result.projects) } : result;
  },
  onAddFolder: () => projectDialogs.showOpenDialog(),
  onShownChange: (shown) => {
    document.body.classList.toggle("in-workspace", shown);
    projectUI.setWorkspaceShown(shown);
  },
  canLeave: () => !topbarEl.classList.contains("is-empty"),
  onLeft: () => document.getElementById("project-button")?.focus(),
  onOpened: () => {
    workspaceView.hide();
    branchUi.showChanged();
    document.getElementById("project-button")?.focus();
  },
  onWorktreeChanged: () => branchUi.reload(),
  onReviewLeft: () => document.querySelector('#changed-foot [data-action="review"]')?.focus(),
});
// CHR-1569: the left pill fits its column, so the view tabs stay centred.
topbarFit = createTopbarFit({
  topbarEl: document.getElementById("topbar"),
  tabsEl: document.getElementById("view-tabs"),
  brandEl: document.getElementById("topbar-brand"),
  buttonEl: projectButton,
  nameEl: projectButtonName,
  repoEl: document.getElementById("project-button-repo"),
  pickerEl: document.getElementById("ws-branch-picker"),
  triggerEl: document.getElementById("ws-branch-trigger"),
  iconEl: document.getElementById("ws-branch-icon"),
  labelEl: document.getElementById("ws-branch-label"),
  onFit: () => projectUI.describe(),
});
const branchPicker = createBranchPicker({
  rootEl: document.getElementById("ws-branch-picker"),
  triggerEl: document.getElementById("ws-branch-trigger"),
  labelEl: document.getElementById("ws-branch-label"),
  dirtyEl: document.getElementById("ws-branch-dirty"),
  menuEl: document.getElementById("ws-branch-menu"),
  switchProject: async (dir) => {
    const result = await openProject(dir);
    if (result.ok) await applyProjectsResult(result.projects);
    return result;
  },
  view: workspaceView,
  refresh: () => branchUi.opened.refreshRows(),
  onDraw: () => topbarFit.run(),
});
branchUi = createOpenedBranchUi({
  titleEl: document.getElementById("nav-card-title"),
  headEl: document.querySelector("#sidebar-screens .float-card-head"),
  tabsRowEl: document.getElementById("nav-tabs-row"),
  tabsEl: document.getElementById("nav-tabs"),
  changedTabEl: navTabChanged,
  changedCountEl: document.getElementById("nav-count-changed"),
  panelEl: document.getElementById("changed-panel"),
  footEl: document.getElementById("changed-foot"),
  picker: branchPicker,
  onOwner: (name) => projectUI.setRepo(name),
  app: {
    tab: () => navTab,
    setTab: (tab) => setNavTab(tab),
    selected: () => (currentScreen ? `screen:${currentScreen}` : currentMockup ? `mockup:${currentMockup}` : null),
    screenCount: () => screens.length,
    open: openChanged,
    select: ({ kind, name }) => void (kind === "mockup" ? selectMockup(name) : selectScreen(name)),
    review: (owner, counts) => workspaceView.reviewBranch(owner.repo, owner.branch, counts),
    commit: (owner) => void workspaceView.openCommit(owner.repo, owner.branch),
    push: (owner, gone) => void workspaceView.openPush(owner.repo, owner.branch, gone),
  },
});

/** A row of the Changed tab: a screen or mockup shows in the frame, everything else opens its own view. */
function openChanged({ kind, name }) {
  pauseFollow();
  if (kind === "screen" || kind === "mockup") {
    if (currentView !== "screens" && currentView !== "board") setView("screens");
    if (kind === "mockup") return void selectMockup(name);
    if (currentView === "board") board.focusScreen(name);
    return void selectScreen(name);
  }
  if (kind === "use_case") {
    setView("usecases");
    useCases.showCase(name);
  } else setView("design-system");
}

/** The home folder, shortened to ~ in the folders list; read once, when the view first opens. */
function loadHomeFolder() {
  if (homeFolder) return;
  fetchFsDirs()
    .then((res) => {
      if (res.ok) {
        homeFolder = res.home;
        workspaceView.renderFolders();
      }
    })
    .catch(() => {});
}

/** Renders the picker/empty-state for this tab: the highlighted project is the tab's own, never the daemon-global default. */
function renderProjects(state, active = activeProjectRoot) {
  projectUI.render({ ...state, active });
  workspaceView.renderFolders();
  branchUi.setProject(active);
  syncGuidePrompt();
}

/** Applies the `/api/projects` response of an open/init this tab triggered: the opening tab switches to the new project. */
async function applyProjectsResult(state) {
  projectsRequestId++; // supersede any in-flight sync: it predates this open/init
  renderProjects(state, state.active);
  await switchToProject(state.active);
}

let projectsRequestId = 0; // a later syncProjects call supersedes an earlier one still in flight

/**
 * Re-reads `/api/projects` and renders the picker. The tab only moves when it has no project or its own
 * project is no longer open (closed, or the daemon restarted without it) — then to the daemon's default.
 * @returns {Promise<boolean>} true when the tab switched project; false when it stayed or the response was superseded
 */
async function syncProjects() {
  const requestId = ++projectsRequestId;
  const state = await fetchProjects();
  if (requestId !== projectsRequestId) return false; // a newer response is already (or about to be) applied
  const stranded = activeProjectRoot === null || !state.open.some((p) => p.root === activeProjectRoot);
  renderProjects(state, stranded ? state.active : activeProjectRoot);
  if (!stranded || state.active === activeProjectRoot) return false;
  await switchToProject(state.active);
  return true;
}

/** Resets every module-level piece of state tied to the previously active project, ready for a fresh boot. */
function resetProjectState() {
  canvasInsets = null;
  modeCleanup();
  modeCleanup = () => {};
  compare.reset(); // the stored mode flag stays: bootScreens restores it for the next project
  warningBadgeCleanup();
  warningBadgeCleanup = () => {};
  warningCount = 0;
  commentCanvas.setHost(screenHost);
  commentCanvas.setData({ scope: null, comments: [], threads: [] });
  mockupColumns = [];
  mockupThreads = [];
  mockupViews = new Map();
  pendingMockupScroll = null;
  screens = [];
  screenFlows = [];
  screenViewports = new Map();
  tagNotes = []; // else one project's tag notes leak into the panel of the next
  latestComments = { comments: [], threads: [] };
  toolPanels.closeAll(false);
  currentScreen = null;
  // screenFilter/pinnedScreens are deliberately NOT reset here (CHR-624) —
  // they're daemon-held, per-project state now, not local-only; loadBoardState()
  // (called from bootScreens, right after this) overwrites them with the
  // NEW project's actual values. Clearing the pending debounced write
  // guards against it firing (with the OLD project's filter text) after
  // activeProjectRoot has already moved on to the new project.
  clearTimeout(boardFilterWriteTimer);
  hideAgentPresentedBanner(); // CHR-625 — a presentation is per-project; don't carry it over to the next
  boardBuilt = false;
  expandedClustersSeen = false;
  pendingTreeReveal = null;
  boardCommentsRequestId++; // an answer still on its way belongs to the project we just left
  boardComments.setData({ comments: [], threads: [] });
  boardCanvas.setData({ scope: null, comments: [], threads: [] });
  latestBoardComments = { comments: [], threads: [] };
  useCaseCommentsRequestId++; // an answer still on its way belongs to the project we just left
  useCaseComments.setData({ comments: [], threads: [] });
  boardInspectScreen = null;
  boardInspectHover = null;
  activeMode = "none";
  syncToolStates();
  screenFrame.srcdoc = "";
  board.setScreens([], [], activeProjectRoot);
  useCases.reset();
  clearTimeout(analysisRefreshTimer);
  analysis.reset();
  screenUseCasesRequest++; // an answer still on its way belongs to the project we just left
  screenUseCasesEl.hidden = true;
  iframeRenderedScreen = null;
  pendingRenderScreen = null;
  inspectorRequestId++; // discards any in-flight fetch from the project we just left — see loadInspectorEntries
  inspectorPanel.setEntries([], null);
  updateInspectOverlay(inspectOverlayEl, null, null);
  mockups = [];
  currentMockup = null;
  currentMockupVariant = null;
  mockupViewEl.innerHTML = "";
  mockupRequestId++; // discards any in-flight render from the project we just left — see loadCurrentMockup
  // CHR-631 — the activity feed is in-memory only, per the design spec
  // ("cleared on reload and on project switch"); `enabled` is the one bit
  // that IS a per-browser preference and survives (see the module doc on
  // followState), so only `paused` resets here — nothing is pending a
  // resume for in the project we're leaving.
  activityFeed = [];
  agentRegistry.reset();
  lastAgentNodes.clear();
  clearBoardHighlights();
  clearActivityHighlights();
  syncAgentPresence();
  mockupCueCleanup();
  mockupCueCleanup = () => {};
  designSystemCueCleanup();
  designSystemCueCleanup = () => {};
  holdFollowEvent(null);
  pendingDesignSystemCue = null;
  pendingActivityHighlight = null;
  clearTimeout(activityHighlightGraceTimer);
  // review fix 1 — a navigate already queued in the OLD project's throttle
  // window must not fire against the new one once it switches in: its
  // target screen may not even exist here, and selectScreen has no reason
  // to expect a name from a project it never asked about.
  clearTimeout(activityNavigateThrottleTimer);
  activityNavigateThrottleTimer = null;
  throttledActivityEvent = null;
  followState = { enabled: followState.enabled, paused: false };
  renderFollowUI();
  applyMainVisibility();
}

/** @param {string | null} root */
async function switchToProject(root) {
  if (root === activeProjectRoot) return;
  activeProjectRoot = root;
  resetProjectState();
  reconnectSse(root ?? undefined);
  if (root) {
    await bootScreens();
    restoreCompare();
    branchUi.booted();
    if (currentView === "usecases") void loadUseCaseComments(); // the tab stays on its view across the switch: the new project's card threads
  }
}

/** localStorage key for the last opened screen — scoped per project since the daemon serves several at once. */
function lastScreenKey(projectRoot) {
  return `artisign.last-screen:${projectRoot}`;
}

/**
 * Applies a filter/pinned pair — from loadBoardState's own GET, or directly
 * from an SSE `board_state` event's payload (same shape, so no extra
 * round-trip is needed there) — and re-renders everything derived from it.
 * @param {string | null} filter
 * @param {string[]} pinned
 * @param {boolean} [forceInputSync] CHR-625 review fix 3 — an agent
 *   presentation writes the filter INPUT even while it has focus, overriding
 *   whatever the human was mid-typing (handleBoardStateEvent already clears
 *   the pending debounced write for the same reason — see its own comment).
 *   `false` for every other caller (loadBoardState, a `source: "human"`
 *   event), which keep the focus guard below.
 */
function applyBoardState(filter, pinned, forceInputSync = false, expanded = []) {
  const expandedOnly = boardBuilt && (filter ?? "") === screenFilter && arraysEqual(pinned ?? [], pinnedScreens);
  screenFilter = filter ?? "";
  const previousExpanded = expandedClustersSeen ? expandedClusters : null; // the first list of a project is the baseline, not a change
  expandedClusters = expanded ?? [];
  expandedClustersSeen = true;
  if (previousExpanded) syncBoardExpandedToTree(previousExpanded, expandedClusters); // CHR-1297
  // Skip while the human is typing in this very input (review fix 1) — the
  // broadcast this fires from is an echo of ITS OWN write (or a whitespace-
  // only filter the daemon normalised to `null`, board-state.ts), so writing
  // `.value` here would replace half-typed text and jump the cursor. Every
  // other consumer of `screenFilter` below still re-renders from the
  // broadcast as usual; only the input element itself is an input, not a
  // pure output. `forceInputSync` overrides this for an agent presentation,
  // which is a takeover, not an echo — see its own doc above.
  if (forceInputSync || document.activeElement !== screenFilterInput) screenFilterInput.value = screenFilter;
  pinnedScreens = pinned ?? [];
  refreshSidebar();
  // Only `expanded` moved: keep the tiles that stay and add/drop the rest
  // instead of rebuilding (and re-rendering) the whole board.
  if (boardBuilt) {
    if (expandedOnly) board.setClusterState({ expanded: expandedClusters });
    else loadBoard();
  }
}

/**
 * Fires a Board-state write and reports a failure the way the rest of this
 * file does (console.error) — every write is otherwise fire-and-forget
 * since the UI only ever updates from the SSE broadcast (see setBoardState's
 * own doc comment in api.js), so a rejected write would otherwise vanish
 * silently (review fix 3). Also catches `fetch` itself throwing (e.g. a
 * network drop), which would otherwise surface as an unhandled rejection.
 * @param {Promise<{ ok: true } | { ok: false, message: string }>} writePromise
 */
function reportBoardStateFailure(writePromise) {
  writePromise.then(
    (result) => {
      if (!result.ok) console.error(result.message);
    },
    (error) => console.error(error),
  );
}

/**
 * Re-fetches the Board's shared filter/pinned state (CHR-624/ADR-005) for
 * the current project — called on boot/project-switch (bootScreens) and SSE
 * reconnect (resyncCurrentProject); a live update while connected arrives as
 * an SSE `board_state` event instead (handleBoardStateEvent), which applies
 * its own payload directly rather than re-fetching.
 *
 * Captures `activeProjectRoot` up front and re-checks it after the await
 * (review fix 2) — `switchToProject` isn't serialised, so a second switch
 * can start while this fetch is still in flight; without the check, a slow
 * response for the project we've since left would land in the NEW project's
 * UI. Also never lets a failure propagate to its caller's `Promise.all`
 * (review fix 4) — bootScreens awaits this alongside loadScreens/loadMockups, and a rejection there would abort the rest of boot (including
 * restoring the persisted screen selection); on failure this instead resets
 * to empty so a fetch error can't leave the PREVIOUS project's filter/pins
 * on screen (resetProjectState deliberately no longer clears them itself).
 */
async function loadBoardState() {
  if (!activeProjectRoot) return;
  const root = activeProjectRoot;
  let state;
  try {
    state = await fetchBoardState(root);
  } catch (error) {
    console.error(error);
    if (root === activeProjectRoot) applyBoardState(null, [], false, []);
    return;
  }
  if (root !== activeProjectRoot) return; // a later switch has since moved on — this response is stale
  applyBoardState(state.filter, state.pinned, false, state.expanded ?? []);
}

async function loadTags() {
  const root = activeProjectRoot;
  const next = await fetchTags(root);
  if (root !== activeProjectRoot) return; // a project switch moved on — stale response
  tagNotes = next;
  updateNotesPanel();
}

async function bootScreens() {
  await Promise.all([loadScreens(), loadMockups(), loadBoardState(), loadTags()]);
  const persisted = parseLastSelection(readStringPref(prefsStorage, lastScreenKey(activeProjectRoot), null));
  if (persisted?.kind === "mockup" && mockups.some((m) => m.name === persisted.name)) {
    await selectMockup(persisted.name);
    return;
  }
  if (screens.length === 0) return;
  await selectScreen(pickInitialScreen(screens, persisted?.kind === "screen" ? persisted.name : null));
}

/** Brings compare mode back after a boot or project switch — once the tab is settled, so a hidden tab holds the renders back. A no-op when the open screen's family has nothing to compare. */
function restoreCompare() {
  if (compare.restoreWanted()) enterCompare();
}

/** Re-fetches everything the current view depends on — used after an SSE reconnect, where the gap while disconnected is invisible to us. */
async function resyncCurrentProject() {
  branchUi.reload();
  loadScreensSelectingFirst(); // the first screen may have arrived while disconnected
  loadBoardState(); // CHR-624 — the daemon's board state is empty after a restart; a reconnect must resync it same as everything else
  loadTags();
  compare.reloadAll();
  const mockupsOk = await loadMockups();
  if (currentScreen) {
    loadCurrentScreen();
    loadComments();
    loadInspectorEntries();
  }
  if (currentMockup && mockupsOk) {
    if (mockups.some((m) => m.name === currentMockup)) {
      loadCurrentMockup();
      loadComments();
    } else await fallbackFromVanishedMockup();
  }
  if (currentView === "design-system") loadDesignSystem();
  if (boardBuilt) loadBoard();
  useCases.resync();
  if (currentView === "usecases") loadUseCaseComments();
  scheduleAnalysisRefresh();
}

/** Falls back from a currentMockup selection that no longer exists (deleted on disk) to the first available screen — same as boot's "nothing persisted" path — or, if the project has no screens either, just refreshes the sidebar/main state around the now-empty selection. Shared by the SSE mockup handler and resyncCurrentProject. */
async function fallbackFromVanishedMockup() {
  currentMockup = null;
  currentMockupVariant = null;
  if (screens.length > 0) await selectScreen(pickInitialScreen(screens, null));
  else {
    refreshSidebar();
    applyMainVisibility();
  }
}

/** Order-sensitive string-array equality — used below to compare board visibility's own name arrays, which come from the same deterministic computation each time, so a reorder is as much a "change" as an add/remove for this purpose. */
function arraysEqual(a, b) {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

/** CHR-890 — the first screen of an empty project arrives live: render it instead of leaving the frame blank. */
async function loadScreensSelectingFirst() {
  await loadScreens();
  if (currentScreen === null && currentMockup === null && screens.length > 0) await selectScreen(pickInitialScreen(screens, null));
}

/** The storyboard's findings chip: Analysis, Findings, filtered to this use case. A step of its own in the history. */
function openFindings(useCaseId) {
  pauseFollow();
  analysis.setView("findings", { useCase: useCaseId });
  history.pushState(null, "", location.pathname + location.search + analysisRouteFor("findings", analysis.filters()));
  setView("analysis");
}

/** Change events besides `usecases` that the plan analysis and the validation state depend on. */
const PLAN_EVENTS = new Set(["screen", "flows", "tokens", "component", "pattern", "asset", "design-system"]);

async function handleChangeEvent(event) {
  branchUi.changed(); // the open project's files changed: the comparison with the default branch is read again (CHR-1526)
  if (PLAN_EVENTS.has(event.kind)) useCases.onPlanChange(); // findings and outdated checks follow the screens and the design system
  if (["usecases", "flows", "screen", "component", "tokens"].includes(event.kind)) scheduleAnalysisRefresh();
  if (event.kind === "screen") {
    const previousScreens = screens;
    await loadScreensSelectingFirst();
    flushHeldFollowEvent();
    compare.screenChanged(event.name);
    if (event.name === currentScreen) {
      await loadCurrentScreen();
      await loadInspectorEntries(); // the screen's own source changed — refs may have too
    }
    if (boardBuilt) {
      // Tags, not just names/membership/order (CHR-624): the board's
      // visible set depends on the shared filter, which matches a screen's
      // tags too (board.js's computeBoardVisibility, same rule as
      // filterScreens) — a tag-only edit (same name, same position) can
      // still move a screen in or out of the filter, or in/out of the
      // outside-filter classification.
      //
      // Compare the ACTUAL computed visibility, not just names/tags (review
      // fix 6) — a name/tag diff alone flags every tag edit as
      // board-affecting even when the visible set doesn't move at all, and
      // `set_meta` is something agents write often; that turned a routine
      // tag touch into a full loadBoard() (re-fetch flows, re-render every
      // tile) instead of the cheap single-tile refreshScreen. `screenFilter`/
      // `pinnedScreens` themselves are unchanged by a "screen" event, so
      // it's only `screens` that can move either name array.
      const previousVisibility = computeBoardVisibility(previousScreens, screenFilter, pinnedScreens);
      const nextVisibility = computeBoardVisibility(screens, screenFilter, pinnedScreens);
      const visibilityChanged =
        !arraysEqual(previousVisibility.visibleNames, nextVisibility.visibleNames) ||
        !arraysEqual(previousVisibility.outsideFilterNames, nextVisibility.outsideFilterNames);
      // CHR-733 — a re-parent (set_meta variant_of) moves a tile between a
      // plain tile and a cluster without touching visibility.
      const variantLinks = (list) => list.map((s) => `${s.name}>${s.variant_of ?? ""}:${s.variant_kind ?? ""}`).join("|");
      if (visibilityChanged || variantLinks(previousScreens) !== variantLinks(screens)) await loadBoard();
      else {
        await board.refreshScreen(event.name, activeProjectRoot);
        if (event.name === boardInspectScreen && currentView === "board") await loadInspectorEntries(); // the inspected tile's source changed — refs may have too
        // A screen with threads can lose or regain a thread's node: the server recomputes `detached`.
        if (boardComments.threadScreens().has(event.name)) await loadBoardComments();
      }
    }
  } else if (event.kind === "tokens" || event.kind === "component" || event.kind === "pattern" || event.kind === "asset") {
    // Tokens/components/patterns can affect any screen's render (refs
    // resolve through them) and the design-system view itself; an asset
    // change is the same shape — any screen or component/pattern variant
    // could reference it — and there's no cheaper way to know which without
    // re-parsing every document, so a re-render on any `assets/` change is
    // the whole fix. The Elements panel's own refs don't change, but the
    // RESOLVED values it shows for them do — loadInspectorEntries() rebuilds
    // the list (a same-screen rebuild, so createInspectorPanel.setEntries
    // carries expand/focus state over), and the iframe's own `load` handler
    // then refreshes those rows' bodies once the re-render lands.
    compare.reloadAll();
    if (currentScreen) await loadCurrentScreen();
    if (currentScreen || boardInspectScreen) await loadInspectorEntries();
    if (currentView === "design-system") await loadDesignSystem();
  } else if (event.kind === "usecases") {
    useCases.onChange(event); // personas, data-objects, cases/<id>: the tab reloads what it shows (nothing happens while it is closed)
    if (currentView === "usecases" && !/^validations(\/|$)/.test(event.name ?? "")) await loadUseCaseComments(); // a thread is detached when its card's id is gone: the flag comes from the server
  } else if (event.kind === "design_system_meta") {
    if (currentView === "design-system") await loadDesignSystem();
  } else if (event.kind === "mockup") {
    if (!(await loadMockups())) return; // a fetch error must not be misread as "the mockup was deleted" — see fetchMockups
    flushHeldFollowEvent();
    if (event.name !== currentMockup) return;
    // A delete fires multiple "mockup" events for the same name (server-side,
    // one per file removed), so the vanished branch may run more than once;
    // fallbackFromVanishedMockup is idempotent.
    if (mockups.some((m) => m.name === currentMockup)) {
      await loadCurrentMockup();
      await loadComments(); // a thread is detached when its variant or id is gone: the flag comes from the server, per variant file
    } else await fallbackFromVanishedMockup();
  } else if (event.kind === "comments") {
    await loadComments(); // refreshes the panel and, if comment mode is active, the open-thread markers
    if (boardBuilt) await loadBoardComments();
    if (currentView === "usecases") await loadUseCaseComments();
  } else if (event.kind === "flows") {
    // The single-screen view reads data-flow-target straight off the
    // rendered HTML (see flows.js), which a "screen" event above already
    // refreshes. The board draws edges from flows.json separately, so it
    // needs its own refetch here.
    const root = activeProjectRoot;
    let nextFlows;
    try {
      nextFlows = await fetchFlows(root);
    } catch (error) {
      console.error(error);
      return;
    }
    if (root !== activeProjectRoot) return; // a project switch moved on — stale response
    screenFlows = nextFlows;
    refreshVariantUI();
    if (boardBuilt) board.setFlows(nextFlows);
  } else if (event.kind === "tag_meta") {
    // Re-tagging a screen needs nothing extra here — a "screen" event above already refreshes the panel with the (unchanged) tag list; this branch only fires when a tag's own notes change.
    await loadTags();
  }
}

/** Every lifecycle event (project-switched/-opened/-closed) only refreshes the picker list; the tab itself moves only when its project is gone (CHR-775). */
async function handleLifecycleEvent() {
  try {
    await syncProjects();
  } catch (err) {
    console.error("failed to refresh projects:", err instanceof Error ? err.message : err);
  }
}

/**
 * @param {{ type: "board_state", filter: string | null, pinned: string[], expanded?: string[], source: "agent" | "human" }} event
 * Always applies the event's own payload directly (no re-fetch) — from
 * EITHER door (another tab's write, an MCP agent's, or this very tab's own
 * write echoed back) and regardless of `source`: the simplest correct
 * client re-renders from the broadcast every time, rather than trying to
 * detect and suppress its own echo (CHR-624 ticket brief).
 *
 * `source === "agent"` is CHR-625: switch to the Board tab and show the
 * "agent switched you here" banner, so the human sees exactly what the
 * agent presented without a manual reload. A `"human"` source (this tab's
 * own echoed write, or another tab/browser) only re-renders the filter/pins
 * as usual — no tab switch, no banner.
 *
 * CHR-631 (follow mode) — pause precedence rule 2 (ADR-005): an explicit
 * agent presentation on the Board wins over follow, so a `source: "agent"`
 * event pauses follow the same way any other human-navigation trigger does,
 * before `setView("board")` runs.
 */
function handleBoardStateEvent(event) {
  if (event.source === "agent") {
    // CHR-625 review fix 3 — an agent presentation is an explicit takeover,
    // not an echo of the human's own typing: it must win over whatever's
    // still half-typed in the filter input, both on screen (forceInputSync)
    // and on the wire — clearing the pending debounced write stops it from
    // firing the HUMAN's now-superseded text back to the daemon a moment
    // later and silently discarding the agent's own filter (see the
    // screenFilterInput "input" listener below).
    clearTimeout(boardFilterWriteTimer);
    pauseFollow();
    applyBoardState(event.filter, event.pinned, true, event.expanded ?? []);
    setView("board"); // also persists "board" as the last-viewed tab (artisign.view) — same side effect a manual tab click has, just triggered by the agent instead
    showAgentPresentedBanner();
  } else {
    applyBoardState(event.filter, event.pinned, false, event.expanded ?? []);
  }
}

// --- CHR-628/CHR-629/CHR-630/CHR-631, ADR-005 — follow mode -----------------

/** Re-renders the follow toggle from the current `followState`, and persists its `enabled` bit (never `paused`, which is session-local — see the module-level doc comment) only when it actually changed (review fix 7) — this runs on every pauseFollow() call, most of which are a sidebar/tab/mode click that never touches `enabled` at all. */
function renderFollowUI() {
  renderAgentBar();
  if (followState.enabled !== persistedFollowEnabled) {
    writeBoolPref(prefsStorage, "artisign.followEnabled", followState.enabled);
    persistedFollowEnabled = followState.enabled;
  }
}

/**
 * Pause precedence rule 1/2 (ADR-005) — a no-op unless follow is currently
 * enabled and not already paused, so every trigger (human screen/tab
 * selection, entering comment/inspect mode, an agent Board presentation)
 * can call this unconditionally.
 */
function pauseFollow() {
  followState = nextFollowState(followState, "pause");
  pendingDesignSystemCue = null; // human navigation: a later render must not cue for the agent
  renderFollowUI();
}

/** Applies a follow action — the Follow switch (see followToggleClickAction), the Resume button, the settings menu and the W key all end here. */
function applyFollowToggleAction(action) {
  const wasOff = !followState.enabled;
  followState = nextFollowState(followState, action);
  renderFollowUI();
  // Turning follow on, or resuming it, jumps to the agent's latest known
  // target right away — same "re-arms and jumps" wording as $follow-toggle's
  // own usage note for Resume; applied to the initial "off -> on" turn-on
  // too, for the same reason (there's no point following blind when the
  // feed already has a target waiting).
  if (action === "resume" || (action === "toggle-on" && wasOff)) jumpToLatestActivity();
}

/** Finds the most recent feed entry with a live, navigable target and jumps to it — used when follow is turned on or resumed. A no-op if the feed has nothing navigable yet. */
function jumpToLatestActivity() {
  const lists = currentActivityLists();
  // activityIsNavigable, not the bare activityNavigationTarget (review fix
  // 3) — the last write in the feed can be a `delete_entity` (or any other
  // write) whose own target no longer exists; jumping to it would show an
  // error render instead of the agent's actual latest live target.
  // resolveFollowNavigation (CHR-779), same resolution as live follow — so a newer component/pattern write wins too.
  const latest = activityFeed.find((event) => event.ok && resolveFollowNavigation(event, followState, lists));
  if (latest) navigateToActivity(latest);
}

/** Label, tooltip and a11y name of a card's collapse button from `data-panel` and the collapsed state. */
function applyPanelLabel(panelEl, collapseBtn) {
  const label = `${panelEl.dataset.collapsed === "true" ? "Expand" : "Collapse"} ${collapseBtn.dataset.panel} panel`;
  collapseBtn.setAttribute("aria-label", label);
  collapseBtn.dataset.tooltip = label;
}

/** The `{ screenNames, mockupNames }` shape activityTargetExists/activityIsNavigable both take — read fresh at call time, never cached, since `screens`/`mockups` change under it. */
function currentActivityLists() {
  return { screenNames: screens.map((s) => s.name), mockupNames: mockups.map((m) => m.name) };
}

/** Re-draws the Agent bar — status, Follow, feed — from the current follow state, feed, connection and open view. The feed's rows look at the live screens/mockups lists (a target's existence changes independently of the feed itself — see activityTargetExists). */
function renderAgentBar() {
  const now = Date.now();
  board.setWritingScreen(writingScreen({ feed: activityFeed, connected: eventsConnected, now })); // the Board rings the screen the status box says is being written
  const lists = currentActivityLists();
  const ctx = entryContext();
  agentBar.render({
    feed: activityFeed,
    follow: followState,
    connected: eventsConnected,
    now,
    exists: (event) => activityTargetExists(event, lists),
    // CHR-1343: every agent with where it is — the roster's dashed seat says "on the canvas", "in the screen list", "in Design System" …
    agents: agentRegistry.entries().map((entry) => {
      const view = agentView(entry, now);
      return { view, place: view.idle ? "idle" : placeLabel(entryAnchor(view.event, ctx), currentView) };
    }),
    entries: agentRegistry.entries(),
  });
}

/** A feed row's click is human navigation like any other (ADR-005 pause rule 1) — it pauses follow the way a sidebar click or a tab switch does, then goes to that entry's target. Without the pause the next live call would pull the view straight back. */
function handleActivityFeedSelect(event) {
  pauseFollow();
  navigateToActivity(event);
}

/** Redraws the pins and the Comments list of the open view (the agent palette slots changed). */
function refreshCommentColours() {
  commentCanvas.layout();
  boardCanvas.layout();
  useCaseComments.canvas.layout();
  boardComments.layout();
  renderCommentsList();
}

/**
 * One per MCP tool call (src/mcp/activity.ts), regardless of follow's own
 * state — the feed fills even while follow is off/paused; only navigation
 * is gated on actually following (throttledActivityNavigate).
 * @param {object} event
 */
function handleActivityEvent(event) {
  activityFeed = pushActivityEntry(activityFeed, event);
  const knownAgents = agentRegistry.entries().length;
  agentRegistry.record(event);
  // CHR-1359: an agent that just got its slot may already have comments on screen; redraw their pins and rows with its colour.
  if (agentRegistry.entries().length !== knownAgents) refreshCommentColours();
  syncAgentPresence();
  renderAgentBar();
  // A failed call never navigates or highlights — by design, not an
  // oversight (ADR-005: "never navigate or highlight — there is nothing
  // confirmed to point at").
  if (!event.ok) return;
  const lists = currentActivityLists();
  if (followAwaitsTarget(event, followState, lists)) {
    holdFollowEvent(event); // newest wins
    return;
  }
  if (resolveFollowNavigation(event, followState, lists)) holdFollowEvent(null); // a newer navigating event supersedes a held one; a non-navigating one leaves it alone
  else highlightActivityInPlace(event); // follow does not move the view: the node still lights up where the agent works, if that is what is open
  throttledActivityNavigate(event);
}

// --- CHR-1342 — agent avatars ------------------------------------------------

/**
 * Lights up what an agent touched on the view that is open, without moving it (follow navigates, and highlights, by itself in navigateToActivity): the node on the open screen, or on its tile on the Board.
 * @param {object} event
 */
function highlightActivityInPlace(event) {
  const target = event.target;
  if (target?.kind !== "screen" || event.tool === "delete_entity") return;
  if (currentView === "screens" && currentMockup === null && target.name === currentScreen) {
    scheduleActivityHighlight(target.name, event);
    if (event.kind === "read") applyPendingActivityHighlight(); // a write waits for its re-render
  } else if (currentView === "board") {
    boardHighlights.set(agentKey(event.agent), { screen: target.name, ids: event.tool === "write_html" ? [] : event.nodes.map((ref) => bareNodeId(ref)), kind: event.kind, until: Date.now() + highlightDurationMs(event.kind) });
    applyBoardHighlight();
  }
}

/**
 * Puts the agents' node highlights on their tiles for what is left of their time; called again when a tile reloads (the write that caused it) and on every new call. One outline per node, from one saved original style: agents on the same node share it (a write wins over a read, the longest time wins), so no agent's outline can outlive the last one.
 */
function applyBoardHighlight() {
  for (const cleanup of boardHighlightCleanups) cleanup();
  boardHighlightCleanups = [];
  /** @type {Map<string, { screen: string, id: string, kind: "read" | "write", left: number }>} */
  const nodes = new Map();
  for (const [key, highlight] of boardHighlights) {
    const left = highlight.until - Date.now();
    if (left <= 0) {
      boardHighlights.delete(key);
      continue;
    }
    for (const id of highlight.ids) {
      const node = nodes.get(`${highlight.screen}|${id}`);
      if (node) {
        node.left = Math.max(node.left, left);
        if (highlight.kind === "write") node.kind = "write";
      } else nodes.set(`${highlight.screen}|${id}`, { screen: highlight.screen, id, kind: highlight.kind, left });
    }
  }
  if (currentView !== "board") return;
  const geometry = board.commentGeometry();
  for (const { screen, id, kind, left } of nodes.values()) {
    const doc = geometry.docOf(screen);
    if (doc?.getElementById(id)) boardHighlightCleanups.push(highlightNodes(doc, [id], kind, left));
  }
}

function clearBoardHighlights() {
  for (const cleanup of boardHighlightCleanups) cleanup();
  boardHighlightCleanups = [];
  boardHighlights.clear();
}

/** Where each agent last hung, per layer: while the node of its newest call is not rendered yet it stays there (or on the edge) and glides when the node lands, instead of fading out and in. @type {Map<string, { screen: string, id: string | null }>} */
const lastAgentNodes = new Map();

/** The node an agent's event stands for; while that is unknown, the node it was at on the same screen, else the whole screen's edge. */
function nodeOrPrevious(layer, view, doc, now, screen) {
  const key = `${layer}|${view.key}`;
  const resolved = resolveEventNode(view.event, doc, now);
  if (resolved) {
    lastAgentNodes.set(key, { screen, id: resolved.id });
    return resolved;
  }
  const previous = lastAgentNodes.get(key);
  return { id: previous?.screen === screen ? previous.id : null };
}

/** The agents working on the open screen, each at its node (its top-left corner) or, for a call without a node, on the frame's top edge. */
function canvasPlacements(views, now) {
  const doc = currentScreen !== null && iframeRenderedScreen === currentScreen && iframeRenderOk ? screenFrame.contentDocument : null;
  if (!doc || currentScreen === null) return [];
  const box = screenHost.frames()[0].box();
  const placements = [];
  for (const view of views) {
    const target = view.event.target;
    if (target?.kind !== "screen" || target.name !== currentScreen) continue;
    const node = nodeOrPrevious("canvas", view, doc, now, currentScreen);
    const rect = node.id ? (doc.getElementById(node.id)?.getBoundingClientRect() ?? null) : null;
    const badge = rect === null && view.variant === "writing" ? (6 + (activityScreenHighlightBadgeEl.offsetWidth || 56)) * box.scale : 0; // the "Updated" badge sits in the frame's top-right corner
    placements.push({ view, surface: `canvas:${currentScreen}`, anchorId: `${currentScreen}#${node.id ?? ""}`, where: node.id ? `${node.id} on ${currentScreen}` : `the whole screen of ${currentScreen}`, ...canvasPoint(box, rect, badge) });
  }
  return placements;
}

/** The agents working on a screen the Board shows, each at its node inside the tile or, without a node, on the tile's top edge. */
function boardPlacements(views, now) {
  const geometry = board.commentGeometry();
  const origin = boardAgentLayerEl.getBoundingClientRect(); // the layer's own corner: the card's rect is in viewport pixels
  const placements = [];
  for (const view of views) {
    const target = view.event.target;
    if (target?.kind !== "screen") continue;
    const tile = geometry.tiles.find((t) => t.screen === target.name);
    const doc = geometry.docOf(target.name);
    const card = board.tileCardCorner(target.name);
    if (!tile || !doc || !card) continue;
    const node = nodeOrPrevious("board", view, doc, now, target.name);
    const rect = node.id ? (doc.getElementById(node.id)?.getBoundingClientRect() ?? null) : null;
    placements.push({ view, surface: "board", anchorId: `${target.name}#${node.id ?? ""}`, where: node.id ? `${node.id} on ${target.name}` : `the whole of ${target.name}`, ...boardPoint(geometry, tile, rect, { left: card.left - origin.left, top: card.top - origin.top }) });
  }
  return placements;
}

/**
 * Draws every agent that is not idle on the view that is open — the Screens canvas or the Board — and schedules the next change of look (a badge running out, an agent turning idle). An agent working on something this view does not show has no avatar here.
 */
function syncAgentPresence() {
  clearTimeout(agentPresenceTimer);
  agentPresenceTimer = null;
  const entries = agentRegistry.entries();
  const now = Date.now();
  const views = entries.map((entry) => agentView(entry, now)).filter((view) => !view.idle);
  // CHR-1343: an agent that works on something this view does not show hangs on the nav card entry or the tab that leads there. Where the open view shows its target (`in-view`) the canvas and the Board draw it above, and the other views' own anchors come with CHR-1345.
  const ctx = entryContext();
  // CHR-1345: the views that are not the canvas draw their own anchors; a call whose element is not on screen after all falls through to the entry point (the way a screen under Compare does).
  const inView = viewAnchors(views, ctx, now);
  entryPresence.render(
    views.flatMap((view) => {
      let anchor = entryAnchor(view.event, ctx);
      if (anchor?.place === "in-view" && anchor.owner === "CHR-1345" && !inView.found.has(view.key)) anchor = entryAnchor(view.event, ctx, { inViewShown: false });
      return anchor && anchor.place !== "in-view" ? [{ view, anchor, where: describeSubject(view.event) }] : [];
    }),
  );
  drawViewAnchors(inView);
  const onCanvas = views.length > 0 && currentView === "screens" && currentMockup === null && !screensStageEl.hidden;
  canvasPresence.render(onCanvas ? buildSpots(canvasPlacements(views, now)) : []);
  boardPresence.render(views.length > 0 && currentView === "board" ? buildSpots(boardPlacements(views, now)) : []);
  const next = nextViewChange(entries, now);
  if (next !== null) {
    agentPresenceTimer = setTimeout(() => {
      syncAgentPresence();
      renderAgentBar(); // the roster follows a badge running out and an agent turning idle
    }, Math.max(next - now, 16));
  }
}

/** The layer of the view that is open and is not the canvas: the open mockup, the Use Cases view, the Design System view. @returns {"mockup" | "usecases" | "design-system" | null} */
function openViewLayer() {
  if (currentView === "screens" && currentMockup !== null && !mockupViewEl.hidden) return "mockup";
  if (currentView === "usecases" && useCasesReady) return "usecases";
  if (currentView === "design-system") return "design-system";
  return null;
}

/**
 * Where the agents whose call the open mockup / Use Cases / Design System view shows hang, measured from the DOM as it is now (agent-view-anchors.js).
 * `owned` counts the agents that view owns, drawn or not: while there is one, the loop keeps watching for the element to come or go.
 * @param {object[]} views the agents that are not idle
 * @param {object} ctx
 * @param {number} now
 */
function viewAnchors(views, ctx, now) {
  const layer = openViewLayer();
  /** @type {Map<string, { placement: object, outline: object | null }>} */
  const found = new Map();
  let owned = 0;
  if (layer === null) return { layer, found, owned, origin: null };
  const origin = viewPresence[layer].open();
  for (const view of views) {
    const anchor = entryAnchor(view.event, ctx);
    if (anchor?.place !== "in-view" || anchor.owner !== "CHR-1345") continue;
    owned++;
    const resolved =
      layer === "mockup"
        ? resolveMockupAnchor(view, { columns: mockupColumns, origin, resolveNode: (surface, doc) => nodeOrPrevious("mockup", view, doc, now, surface) })
        : layer === "usecases"
          ? resolveUseCasesAnchor(view, { root: document.getElementById("usecases-view"), section: useCases.section(), origin, openCaseId: useCases.presence().openCaseId, openVariantId: useCases.presence().openVariantId })
          : resolveDesignSystemAnchor(view, { root: designSystemViewEl, origin });
    if (resolved) found.set(view.key, resolved);
  }
  return { layer, found, owned, origin };
}

/** Draws what `viewAnchors` found on its layer and hides the layers of the views that are not open; keeps the loop running while an agent of the open view is watched. */
function drawViewAnchors({ layer, found, owned }) {
  for (const [name, presence] of Object.entries(viewPresence)) {
    if (name === layer) presence.render(buildSpots([...found.values()].map((a) => a.placement)), [...found.values()].flatMap((a) => [...(a.outline ? [a.outline] : []), ...(a.more ?? [])]));
    else presence.hide();
  }
  drawnInView = new Set(found.keys());
  if (owned > 0) scheduleViewTick();
}

/** One frame later the same agents are measured again: a zoom, a pan, a scroll, a re-render or a frame that finished loading moved the elements. A different set of drawn agents (an element came or went) is a full sync. */
function scheduleViewTick() {
  if (viewTickPending) return;
  viewTickPending = true;
  let immediate = true; // a requestAnimationFrame that calls back at once would loop forever
  requestAnimationFrame(() => {
    viewTickPending = false;
    if (immediate) return;
    const now = Date.now();
    const views = agentRegistry.entries().map((entry) => agentView(entry, now)).filter((view) => !view.idle);
    const inView = viewAnchors(views, entryContext(), now);
    const same = inView.found.size === drawnInView.size && [...inView.found.keys()].every((key) => drawnInView.has(key));
    if (!same) syncAgentPresence();
    else drawViewAnchors(inView);
  });
  immediate = false;
}

/** What the shell shows right now, for agent-entries.js `entryAnchor`. */
function entryContext() {
  return {
    view: currentView,
    navTab,
    currentScreen,
    currentMockup,
    comparing: compare.isOn() && currentView === "screens" && currentMockup === null,
    screenNames: screens.map((s) => s.name),
    mockupNames: mockups.map((m) => m.name),
    boardHasTile: (name) => currentView === "board" && board.commentGeometry().tiles.some((tile) => tile.screen === name),
    useCases: useCasesReady && currentView === "usecases" ? useCases.presence() : null,
  };
}

/** Holds `event` (or clears the hold for null) until the lists catch up — the next change/list refresh calls flushHeldFollowEvent; after WRITE_RERENDER_GRACE_MS it is dropped. */
function holdFollowEvent(event) {
  clearTimeout(heldFollowTimer);
  heldFollowEvent = event;
  if (event) heldFollowTimer = setTimeout(() => (heldFollowEvent = null), WRITE_RERENDER_GRACE_MS);
}

/** Called after a screens/mockups list refresh: a held event whose target has arrived navigates now (through the same throttle as a live one). */
function flushHeldFollowEvent() {
  const event = heldFollowEvent;
  if (!event || !activityIsNavigable(event, currentActivityLists())) return;
  holdFollowEvent(null);
  throttledActivityNavigate(event);
}

/**
 * Trailing 300ms throttle on follow-mode navigation (ADR-005) — within a
 * burst, only the LAST event still navigates, once the window closes.
 *
 * Calls `resolveFollowNavigation` (activity.js) at BOTH decision points —
 * the immediate-elapsed branch and the delayed timer-fire branch — instead
 * of re-deriving "is follow even on right now" itself at either one
 * (review fix 1/8): every one of review round 1's three bugs came from
 * exactly that kind of scattered, untested re-derivation. Whatever pauses
 * or turns off follow during the open window (a human sidebar click, an
 * agent Board presentation via handleBoardStateEvent's own pauseFollow
 * call) is picked up by the SAME check the timer-fire branch runs, not a
 * separate one that could drift from it.
 *
 * `lastActivityNavigateAt` only advances on an ACTUAL navigate, in either
 * branch — never merely because a check ran — so a burst that never
 * results in a navigate (follow off/paused the whole time) never
 * artificially throttles a later one once follow turns back on.
 */
function throttledActivityNavigate(event) {
  const now = Date.now();
  const elapsed = now - lastActivityNavigateAt;
  if (elapsed >= ACTIVITY_NAVIGATE_THROTTLE_MS) {
    if (resolveFollowNavigation(event, followState, currentActivityLists())) {
      lastActivityNavigateAt = now;
      navigateToActivity(event);
    }
    return;
  }
  throttledActivityEvent = event;
  if (activityNavigateThrottleTimer) return;
  activityNavigateThrottleTimer = setTimeout(() => {
    activityNavigateThrottleTimer = null;
    const pending = throttledActivityEvent;
    throttledActivityEvent = null;
    if (pending && resolveFollowNavigation(pending, followState, currentActivityLists())) {
      lastActivityNavigateAt = Date.now();
      navigateToActivity(pending);
    }
  }, ACTIVITY_NAVIGATE_THROTTLE_MS - elapsed);
}

/**
 * Navigates to (and schedules a highlight for) an activity event's target —
 * shared by live follow (handleActivityEvent, gated on actually following)
 * and the Agent bar's feed click (a later slice, unconditional). Uses
 * activityIsNavigable, not the bare activityNavigationTarget (review fix
 * 2) — a write whose own target has already vanished by the time this
 * fires (`delete_entity`, most notably) must not jump to an error render.
 * A broad read, a component/pattern target, or a vanished target all fall
 * through to the same `!target` branch below — a component/pattern still
 * gets a best-effort cue in the Design System view instead of a silent
 * no-op; the other two are silent no-ops, correctly.
 * @param {object} event
 */
async function navigateToActivity(event) {
  const target = activityIsNavigable(event, currentActivityLists());
  pendingDesignSystemCue = null;
  // CHR-1349: a use case, persona or data object takes the view to Use Cases (programmatic, like the Design System below: it does not pause follow); a call on the use cases in general just shows the view.
  const useCase = useCaseNavigationTarget(event);
  if (useCase) {
    setView("usecases");
    await useCases.showTarget(useCase);
    return;
  }
  if (!target) {
    if (event.target?.kind === "component" || event.target?.kind === "pattern") {
      // The cue is applied by loadDesignSystem once the card actually exists — see applyPendingDesignSystemCue
      pendingDesignSystemCue = { target: event.target, kind: event.kind, expires: Date.now() + WRITE_RERENDER_GRACE_MS };
      setView("design-system");
    }
    return;
  }
  // Follow's own view switch is programmatic — setView, unlike a tab click, does not pause follow (CHR-779).
  if (currentView !== "screens") setView("screens");
  if (target.kind === "mockup") {
    selectMockup(target.name); // navigation-only, per the design spec — a mockup has no nodes to box
    cueMockupSidebarEntry(target.name, event.kind);
    return;
  }
  // selectScreen clears any still-pending highlight for the screen it's
  // leaving (clearActivityHighlights) — schedule THIS highlight only after
  // that call returns, so its own clear can't wipe what we just asked for.
  if (currentScreen !== target.name) {
    selectScreen(target.name); // the resulting `load` event applies the pending highlight — see applyPendingActivityHighlight
    scheduleActivityHighlight(target.name, event);
  } else if (event.kind === "write") {
    // Already showing the target screen — the write itself is already on
    // disk (the daemon only broadcasts `activity` after the tool handler
    // returns), but THIS document was rendered before it landed. Force a
    // fresh render rather than hoping the `change` SSE event's own
    // loadCurrentScreen() call wins the race against this one — see
    // scheduleActivityHighlight's own comment on why the highlight itself
    // still waits for the resulting `load` event (or the grace timer).
    scheduleActivityHighlight(target.name, event);
    loadCurrentScreen();
  } else {
    scheduleActivityHighlight(target.name, event);
    applyPendingActivityHighlight(); // a read on the already-current screen — nothing to reload, apply now
  }
}

/**
 * Records which screen/event a highlight is waiting for. A write always
 * gets a WRITE_RERENDER_GRACE_MS fallback timer — the write's own re-render
 * normally arrives well within that (loadCurrentScreen resolves and its
 * `load` event fires), but if it somehow doesn't (a slow/failed fetch),
 * the highlight still lands rather than silently never appearing. A read
 * needing navigation has no such fallback: selectScreen's own fetch always
 * completes and fires `load`, so there's nothing to fall back from.
 * @param {string} screenName
 * @param {object} event
 */
function scheduleActivityHighlight(screenName, event) {
  clearTimeout(activityHighlightGraceTimer);
  pendingActivityHighlight = { screen: screenName, event, appliedAt: null };
  if (event.kind === "write") {
    activityHighlightGraceTimer = setTimeout(applyPendingActivityHighlight, WRITE_RERENDER_GRACE_MS);
  }
}

/**
 * Applies the pending highlight (see scheduleActivityHighlight) if one is
 * still waiting AND still targets the currently displayed screen — a later
 * switch/event moving on in the meantime makes this a no-op, never a
 * highlight landing on the wrong (or stale) document. Called from the
 * iframe's `load` handler and, for a same-screen read, immediately.
 *
 * Deliberately does NOT clear `pendingActivityHighlight` on a normal apply
 * (only on expiry, or a screen switch elsewhere) — the SSE `change` event
 * for the very write that scheduled this highlight often triggers ITS OWN
 * redundant reload a moment after ours (handleChangeEvent's own
 * loadCurrentScreen, once `event.name === currentScreen`), which replaces
 * the iframe document wholesale and would otherwise wipe an already-applied
 * highlight with nothing left to reapply it. Re-running the same
 * highlightNodes/highlightScreen call on every such `load` (restarting its
 * own timer) keeps it visible through that; letting it restart rather than
 * counting down exactly is an acceptable approximation for something
 * described as "brief" rather than precisely timed.
 */
function applyPendingActivityHighlight() {
  clearTimeout(activityHighlightGraceTimer);
  const pending = pendingActivityHighlight;
  if (!pending || pending.screen !== currentScreen) return;
  if (pending.appliedAt !== null && Date.now() - pending.appliedAt >= highlightDurationMs(pending.event.kind)) {
    pendingActivityHighlight = null; // already fully faded — nothing left for a later redundant reload to reapply
    return;
  }
  const doc = getRenderedDocForScreen(currentScreen);
  if (!doc) return;
  activityNodeHighlightCleanup();
  activityScreenHighlightCleanup();
  pending.appliedAt = Date.now();
  if (pending.event.tool === "write_html") {
    activityScreenHighlightCleanup = highlightScreen(activityScreenHighlightEl, "write");
    return;
  }
  const bareIds = pending.event.nodes.map((ref) => bareNodeId(ref)).filter((id) => doc.getElementById(id));
  if (bareIds.length === 0) {
    // No specific node (get_screen/get_mockup, or nothing resolved) — the
    // whole-screen overlay, not an outline on the iframe's own root
    // element, which would sit exactly on the iframe's edge and get
    // clipped by its nested browsing context (see highlightScreen's doc).
    activityScreenHighlightCleanup = highlightScreen(activityScreenHighlightEl, pending.event.kind);
  } else {
    activityNodeHighlightCleanup = highlightNodes(doc, bareIds, pending.event.kind);
  }
}

/** Clears both highlight kinds early — used on a screen/mockup switch and on project reset, so an old highlight never lingers over a document it no longer describes. */
function clearActivityHighlights() {
  activityNodeHighlightCleanup();
  activityNodeHighlightCleanup = () => {};
  activityScreenHighlightCleanup();
  activityScreenHighlightCleanup = () => {};
}

// Cancel handles for the two sidebar/design-system "cue" flashes below
// (review fix 7) — same pattern as activityNodeHighlightCleanup/
// activityScreenHighlightCleanup: a bare setTimeout with no handle means a
// SECOND cue on the same element cuts the first one's timer short (both
// add/remove the identical class, so the earlier timer's removal fires
// while the later cue still wants it showing) or, after a refreshSidebar/
// loadDesignSystem rebuild, keeps a reference to an element already
// detached from the DOM. Clearing the previous one before starting a new
// one fixes both — the class add is always paired with the matching timer
// that will eventually remove it, never an orphaned one from a prior call.
let mockupCueCleanup = () => {};
let designSystemCueCleanup = () => {};

/** Transient left-border cue on a mockup's sidebar row (CHR-631) — a mockup target gets navigation-only otherwise, since it has no nodes for the node-box highlight. */
function cueMockupSidebarEntry(name, kind) {
  mockupCueCleanup();
  mockupCueCleanup = () => {};
  const button = [...mockupListEl.querySelectorAll(".mockup-item")].find((el) => el.dataset.mockupName === name);
  if (!button) return;
  const cls = kind === "write" ? "activity-cue-write" : "activity-cue-read";
  button.classList.add(cls);
  const timer = setTimeout(() => button.classList.remove(cls), highlightDurationMs(kind));
  mockupCueCleanup = () => {
    clearTimeout(timer);
    button.classList.remove(cls);
  };
}

/**
 * Best-effort Design System cue for a component/pattern activity target
 * (CHR-631) — scrolls to and briefly cues the whole component/pattern
 * card (or, when a variant is named, that one variant cell), rather than
 * the exact per-node outline inside its standalone-variant render: this
 * project's design-system view renders each variant in its own separate
 * iframe with no addressable node-highlight surface today, so a card-level
 * cue is what's actually feasible here — see the module's own follow-up
 * note for the full per-node treatment the design spec describes.
 * @param {{ name: string, variant?: string }} target
 * @param {"read" | "write"} kind
 */
function cueDesignSystemEntry(target, kind) {
  designSystemCueCleanup();
  designSystemCueCleanup = () => {};
  const block = [...designSystemViewEl.querySelectorAll(".ds-component")].find((el) => el.dataset.componentName === target.name);
  if (!block) return;
  const cell = target.variant ? [...block.querySelectorAll(".ds-variant-cell")].find((el) => el.dataset.variantName === target.variant) : null;
  const cueEl = cell ?? block;
  cueEl.scrollIntoView({ block: "center", behavior: "smooth" });
  const cls = kind === "write" ? "activity-cue-write" : "activity-cue-read";
  cueEl.classList.add(cls);
  const timer = setTimeout(() => cueEl.classList.remove(cls), highlightDurationMs(kind));
  designSystemCueCleanup = () => {
    clearTimeout(timer);
    cueEl.classList.remove(cls);
  };
}

function reconnectSse(project) {
  eventSource?.close();
  eventSource = connectEvents({
    project,
    onChange: handleChangeEvent,
    onLifecycle: handleLifecycleEvent,
    onBoardState: handleBoardStateEvent,
    onActivity: handleActivityEvent,
    onAgents: (event) => {
      workspaceView.setAgents(event.agents);
      branchUi.setAgents(event.agents);
    },
    onOpen: (isReconnect) => {
      renderConnectionStatus(true);
      // The `agents` event only carries changes: the workspace reads the presence again on every (re)connect (`list_repos.agents`).
      void workspaceView.resync();
      // The SSE gap while disconnected is invisible to us — EventSource only
      // replays events sent after it reopens, not what happened during the
      // drop — so resync from scratch on reconnect.
      if (isReconnect) resyncCurrentProject();
    },
    onDisconnect: () => renderConnectionStatus(false),
    onResume: handleLifecycleEvent, // released meanwhile: projects may have been opened or closed
  });
}

/** The Live chip in the Agent bar head: dot + "Live" / "Offline"; the status box says it too. Informational, never a button. */
function renderConnectionStatus(connected) {
  eventsConnected = connected;
  renderAgentBar();
}

// Bumped on every loadCurrentScreen()/loadComments() call; a fetch only
// applies its result if it's still the most recently requested one.
// Without this, two quick screen switches (or an SSE-triggered refetch
// racing a screen switch) can let a slower, stale response overwrite a
// newer one — iframe shows screen A while the sidebar marks B as selected,
// or the comment panel/markers show screen A's comments under screen B.
let renderRequestId = 0;
let commentsRequestId = 0;
let inspectorRequestId = 0;
let mockupRequestId = 0;

/** Pause precedence rule 1 (ADR-005) — a manual sidebar screen pick is human navigation, so it pauses follow before selecting, unlike navigateToActivity's own (unwrapped) calls to selectScreen. */
function selectScreenHuman(screen) {
  branchUi?.humanPicked();
  pauseFollow();
  if (currentView === "board") board.focusScreen(screen); // CHR-1364 — on the Board a pick in the side pane brings the tile into view and selects it
  return selectScreen(screen);
}

/** Same as selectScreenHuman, for a manual sidebar mockup pick. */
function selectMockupHuman(name) {
  branchUi?.humanPicked();
  pauseFollow();
  if (currentView === "board") board.setSelected(null); // the Board shows screens only: a mockup pick clears the selected tile
  return selectMockup(name);
}

/** A variant row of the mockup tree: opens its mockup (when another one is open) with that variant selected; within the open mockup it only moves the selection. */
function selectMockupVariantHuman(name, variantId) {
  pauseFollow();
  if (name !== currentMockup) return selectMockup(name, variantId);
  setMockupVariant(variantId);
  return Promise.resolve();
}

/** A press on a variant frame or its label: selects the variant, like its row in the tree. */
function selectMockupVariantOnCanvas(variantId) {
  pauseFollow();
  setMockupVariant(variantId);
}

/** Moves the selected variant of the open mockup — tree row and canvas ring follow. */
function setMockupVariant(variantId) {
  if (currentMockupVariant === variantId) return;
  currentMockupVariant = variantId;
  markSelectedColumn(mockupColumns, currentMockupVariant);
  refreshSidebar();
}

/** Expands the open mockup's variant tree so the selected variant's row is visible. */
function revealMockupInSidebar(name) {
  const expanded = currentExpandedScreens();
  if (expanded.has(mockupExpandKey(name))) return;
  expanded.add(mockupExpandKey(name));
  saveExpandedScreens();
}

// CHR-731 — sidebar tree view state, per browser (never sent to the daemon).
// The expanded set is per project and loaded lazily the first time the
// sidebar renders for a project root, so no project-switch hook is needed.
const SIDEBAR_TAGS_KEY = "artisign.sidebarTags";
let showSidebarTags = readBoolPref(prefsStorage, SIDEBAR_TAGS_KEY, true);
let expandedScreens = new Set();
let expandedScreensRoot = null;

function sidebarExpandedKey(projectRoot) {
  return `artisign.sidebarExpanded:${projectRoot}`;
}

function currentExpandedScreens() {
  if (expandedScreensRoot !== activeProjectRoot) {
    expandedScreensRoot = activeProjectRoot;
    expandedScreens = activeProjectRoot
      ? readStringSetPref(prefsStorage, sidebarExpandedKey(activeProjectRoot))
      : new Set();
  }
  return expandedScreens;
}

function saveExpandedScreens() {
  if (activeProjectRoot)
    writeStringSetPref(prefsStorage, sidebarExpandedKey(activeProjectRoot), expandedScreens);
}

function toggleScreenExpanded(screen) {
  const expanded = currentExpandedScreens();
  if (!expanded.delete(screen)) expanded.add(screen);
  saveExpandedScreens();
  refreshSidebar();
}

/** Expands the ancestor path of `screen` so its row is visible — every selection route (list, flow, follow, board) ends in selectScreen. */
function revealScreenInSidebar(screen) {
  const expanded = currentExpandedScreens();
  const missing = ancestorNames(buildScreenTree(screens), screen).filter(
    (name) => !expanded.has(name),
  );
  if (missing.length === 0) return;
  for (const name of missing) expanded.add(name);
  saveExpandedScreens();
}

/** The group the card still has to scroll to and light up (CHR-1297): set by a Board expand, done once the Screens list is on screen. */
let pendingTreeReveal = null;
const TREE_FLASH_MS = 1200;

/**
 * CHR-1297 — one-way sync Board -> card tree. The Board's `expanded` names went from `before` to `after`: a group expanded there opens in the tree with its parents, a group collapsed there closes with everything below it (Shift+G collapses them all). The tree never writes back: toggling it is navigation and leaves the Board alone. The state is shared (`expandedScreens`), so it also holds while the card is folded or shows Mockups; only the scroll and the highlight wait for the Screens list to be visible.
 */
function syncBoardExpandedToTree(before, after) {
  const was = new Set(before);
  const now = new Set(after);
  const added = after.filter((name) => !was.has(name));
  const removed = before.filter((name) => !now.has(name));
  if (added.length === 0 && removed.length === 0) return;
  const tree = buildScreenTree(screens);
  const expanded = currentExpandedScreens();
  for (const name of removed) {
    const node = tree.nodes.get(name);
    if (node) for (const member of subtreeNames(node)) expanded.delete(member);
    else expanded.delete(name);
  }
  let reveal = null;
  for (const name of added) {
    if (!tree.nodes.has(name)) continue;
    for (const ancestor of ancestorNames(tree, name)) expanded.add(ancestor);
    expanded.add(name);
    reveal ??= name;
  }
  saveExpandedScreens();
  if (reveal) pendingTreeReveal = reveal;
}

/** Scrolls the pending group into view inside the card (`nearest`: no move when it is already visible) and lights it up briefly. Waits while the Screens list is not on screen; call again when it is. */
function revealPendingTreeGroup() {
  if (!pendingTreeReveal) return;
  const listShown = navTab === "screens" && !sidebarScreensEl.hidden && sidebarScreensEl.dataset.collapsed !== "true";
  if (!listShown) return;
  const name = pendingTreeReveal;
  pendingTreeReveal = null;
  const row = [...screenListEl.querySelectorAll("li.screen-item-row")].find((li) => li.dataset.screen === name);
  if (!row) return; // a filter hides it
  row.scrollIntoView({ block: "nearest" });
  row.classList.add("tree-reveal");
  setTimeout(() => row.classList.remove("tree-reveal"), TREE_FLASH_MS);
}

// CHR-1334 — comments coloured by author: a per-browser setting, off by default. On, `.comment-colours` on <html> rebinds the --comment-* and --chrome-comment-* variables (style.css); no component markup changes.
const COMMENT_COLOURS_KEY = "artisign.commentColours";
let commentColoursOn = readBoolPref(prefsStorage, COMMENT_COLOURS_KEY, false);
document.documentElement.classList.toggle("comment-colours", commentColoursOn);
function setCommentColours(on) {
  commentColoursOn = on;
  document.documentElement.classList.toggle("comment-colours", on);
  writeBoolPref(prefsStorage, COMMENT_COLOURS_KEY, on);
}

screenTagsToggle.setAttribute("aria-pressed", String(showSidebarTags));
/** Tags in the sidebar on/off, shared by the Tags button and the settings menu (CHR-926). */
function setSidebarTags(on) {
  showSidebarTags = on;
  screenTagsToggle.setAttribute("aria-pressed", String(showSidebarTags));
  writeBoolPref(prefsStorage, SIDEBAR_TAGS_KEY, showSidebarTags);
  refreshSidebar();
}
screenTagsToggle.addEventListener("click", () => setSidebarTags(!showSidebarTags));

// Which list the left card shows — a mockup selection switches it to Mockups, a screen selection back to Screens (selectScreen / selectMockup); the tabs set it by hand.
/** @type {"changed" | "screens" | "mockups"} */
let navTab = "screens";
const navTabOf = () => ({ changed: navTabChanged, screens: navTabScreens, mockups: navTabMockups });

/** Switches the card's tab (Changed, Screens, Mockups) and re-renders; `focus` moves keyboard focus onto the chosen tab. */
function setNavTab(tab, focus = false) {
  navTab = tab;
  refreshSidebar();
  if (focus) navTabOf()[tab].focus();
}

/** A tab picked by hand: from then on an opened branch moves nothing by itself. */
function pickNavTab(tab, focus = false) {
  branchUi?.humanPicked();
  setNavTab(tab, focus);
}

navTabChanged.addEventListener("click", () => pickNavTab("changed"));
navTabScreens.addEventListener("click", () => pickNavTab("screens"));
navTabMockups.addEventListener("click", () => pickNavTab("mockups"));
// Roving tabs: arrows and Home/End move between the tabs there are.
document.getElementById("nav-tabs").addEventListener("keydown", (evt) => {
  const tabs = Object.keys(navTabOf()).filter((tab) => !navTabOf()[tab].hidden);
  const at = tabs.indexOf(navTab);
  const next = { ArrowLeft: tabs[Math.max(0, at - 1)], ArrowRight: tabs[Math.min(tabs.length - 1, at + 1)], Home: tabs[0], End: tabs.at(-1) }[evt.key];
  if (!next) return;
  evt.preventDefault();
  pickNavTab(next, true);
});

/** The card's find-field hint under the field: what the filter matched, empty while there is no filter. */
function filterHintText(filteredMockupCount) {
  if (screenFilter.trim() === "") return "";
  if (navTab === "mockups") return `${filteredMockupCount} of ${mockups.length} mockup${mockups.length === 1 ? "" : "s"}`;
  const { matchCount, contextCount } = flattenTree(buildScreenTree(screens), { filter: screenFilter });
  return `${matchCount} match${matchCount === 1 ? "" : "es"}${contextCount > 0 ? `, ${contextCount} for context` : ""}, of ${screens.length} screen${screens.length === 1 ? "" : "s"}`;
}

/** Re-renders the card (tabs with counts, the screen tree or the mockup tree — both filtered by the same find field), plus everything derived from them/the current selection: the breadcrumb, and the board toolbar's status text/Clear pins (CHR-624 — cheap and pure, so it's simplest to always keep in sync here rather than gate it on the Board tab actually showing). */
function refreshSidebar() {
  const showScreens = navTab === "screens";
  for (const [tab, el] of Object.entries(navTabOf())) {
    el.setAttribute("aria-selected", String(tab === navTab));
    el.tabIndex = tab === navTab ? 0 : -1;
  }
  navScrollEl.setAttribute("aria-labelledby", showScreens ? "nav-tab-screens" : "nav-tab-mockups");
  // The Changed tab has its own list and no find field.
  navScrollEl.hidden = navTab === "changed";
  document.getElementById("screen-filter").hidden = navTab === "changed";
  navCountScreens.textContent = String(screens.length);
  navCountMockups.textContent = String(mockups.length);
  screenListEl.hidden = !showScreens;
  mockupListEl.hidden = navTab !== "mockups";
  // The Board's card groups the same rows under Matches / Pinned (or Pinned / All screens) and always shows the pin toggles.
  (currentView === "board" ? renderBoardScreenList : renderScreenList)(screenListEl, screens, currentScreen, selectScreenHuman, screenFilter, {
    pinned: new Set(pinnedScreens),
    onTogglePin: toggleScreenPin,
    expanded: currentExpandedScreens(),
    onToggleExpand: toggleScreenExpanded,
    showTags: showSidebarTags,
    viewports: screenViewports,
    compare: compare.isOn() ? { ...compare.state(), onToggle: compare.toggle } : undefined,
  });
  const filteredMockups = filterMockups(mockups, screenFilter);
  renderMockupList(mockupListEl, filteredMockups, {
    activeName: currentMockup,
    activeVariant: currentMockupVariant,
    onSelect: selectMockupHuman,
    onSelectVariant: selectMockupVariantHuman,
    showTags: showSidebarTags,
    expanded: currentExpandedScreens(),
    onToggleExpand: toggleScreenExpanded,
  });
  // The Board's list says what a filter without a match means by itself (renderBoardScreenList).
  if (!(showScreens && currentView === "board" && screens.length > 0)) appendNavEmpty(showScreens ? screenListEl : mockupListEl, showScreens ? screens.length : mockups.length, showScreens ? filterScreens(screens, screenFilter).length : filteredMockups.length);
  screenFilterHint.textContent = filterHintText(filteredMockups.length);
  screenFilterClear.hidden = screenFilter === "";
  refreshVariantUI();
  updateNotesPanel();
  syncPanelContext();
  renderBoardStatus();
  branchUi?.render();
  renderAgentBar(); // a feed row's target may have appeared or gone, and the Board's screen count moves with the list
  syncAgentPresence(); // the rows are new: their avatars hang on them again
  revealPendingTreeGroup();
}

/** Fills the Notes panel for the open screen: its notes as Markdown, its tag chips, the notes of the tags it carries (collapsible), the use cases that map to it. */
function updateNotesPanel() {
  const screen = screens.find((s) => s.name === currentScreen);
  const notes = screen?.notes ?? "";
  const screenTags = screen?.tags ?? [];
  // setMarkdown replaces its element's children wholesale, so the tag sections render into their own sibling element.
  setMarkdown(notesPanelText, notes);
  notesPanelText.hidden = notes.length === 0;
  renderScreenChips(notesPanelChipsEl, screenTags);
  renderTagNotes(notesPanelTagsEl, screenTags, tagNotes, expandedTagNotes, screens);
  syncNotesEmpty();
}

/** The line shown when the open screen has no notes, no tag chips, no tag notes and no use cases (the use cases arrive on their own). */
function syncNotesEmpty() {
  notesPanelEmptyEl.hidden = !(notesPanelText.hidden && notesPanelChipsEl.childElementCount === 0 && notesPanelTagsEl.childElementCount === 0 && screenUseCasesEl.hidden);
}

let screenUseCasesRequest = 0;

/** Reverse entry (Use Cases): the use cases whose steps map to the screen shown. One read per screen, independent of the Use Cases tab; hidden when nothing maps to it or the project has no usecases/ folder. */
async function updateScreenUseCases() {
  const request = ++screenUseCasesRequest;
  screenUseCasesEl.hidden = true;
  syncNotesEmpty();
  if (!currentScreen || currentMockup !== null) return; // no screen shown (a mockup, another project): nothing to list
  const screen = currentScreen;
  const { total, items } = await useCases.forScreen(screen);
  if (request !== screenUseCasesRequest || screen !== currentScreen) return;
  renderScreenUseCases(screenUseCasesEl, {
    total,
    items,
    screen,
    onOpen: (id) => {
      pauseFollow();
      setView("usecases");
      useCases.showCase(id);
    },
    onShowAll: () => {
      pauseFollow();
      setView("usecases");
      useCases.showScreen(screen);
    },
  });
  syncNotesEmpty();
}

/** The line a list shows instead of rows: nothing exists yet, or the filter matches nothing. */
function appendNavEmpty(listEl, total, matching) {
  if (matching > 0) return;
  const item = document.createElement("li");
  item.className = "nav-empty";
  item.setAttribute("role", "none");
  const noun = listEl === screenListEl ? "screens" : "mockups";
  item.textContent = total === 0 ? `No ${noun} yet. They show up here as soon as the agent writes one.` : `No ${noun} match “${screenFilter.trim()}”.`;
  listEl.appendChild(item);
}

// CHR-624/ADR-005: the sidebar (and, via refreshSidebar's renderBoardStatus,
// the toolbar status text) filters locally and instantly on every
// keystroke — `screenFilter` itself is the single source of truth for
// rendering, updated synchronously here. The WRITE to the daemon (which is
// what actually moves the Board's tile set, and what every other tab sees)
// is debounced: each write fans out an SSE broadcast to every connected
// client and costs the daemon one meta read per screen, both wasted if
// re-run on every single keystroke.
const BOARD_FILTER_WRITE_DEBOUNCE_MS = 200;
let boardFilterWriteTimer;
screenFilterInput.addEventListener("input", () => {
  screenFilter = screenFilterInput.value;
  refreshSidebar();
  clearTimeout(boardFilterWriteTimer);
  boardFilterWriteTimer = setTimeout(() => {
    if (activeProjectRoot) reportBoardStateFailure(setBoardState(activeProjectRoot, { filter: screenFilter }));
  }, BOARD_FILTER_WRITE_DEBOUNCE_MS);
});

screenFilterClear.addEventListener("click", () => {
  screenFilterInput.value = "";
  screenFilterInput.dispatchEvent(new Event("input", { bubbles: true }));
  screenFilterInput.focus();
});

// The nav tree's desktop / mobile icons (CHR-1267) come from get_project, which reads every screen: one read at a time, a change that lands meanwhile asks for one more afterwards.
let viewportsInFlight = false;
let viewportsAgain = false;

async function refreshViewports() {
  if (viewportsInFlight) {
    viewportsAgain = true;
    return;
  }
  viewportsInFlight = true;
  const project = activeProjectRoot;
  try {
    const sizes = await fetchScreenViewports(project);
    if (project === activeProjectRoot) {
      screenViewports = sizes;
      board.setViewports(screenViewports);
      refreshSidebar();
    }
  } finally {
    viewportsInFlight = false;
  }
  if (viewportsAgain) {
    viewportsAgain = false;
    void refreshViewports();
  }
}

async function loadScreens() {
  // A failed flows read only leaves the variant UI without "also reached from".
  const project = activeProjectRoot;
  const [list, flows] = await Promise.all([fetchScreens(project), fetchFlows(project).catch(() => [])]);
  // A project that is gone (its folder, or another branch switched in) answers with an error body: an empty list, and whatever follows still runs.
  screens = list ?? [];
  screenFlows = flows;
  compare.reconcile(); // a deleted member leaves the selection, a deleted reference ends compare
  refreshSidebar();
  void refreshViewports(); // the tree's desktop / mobile icons follow a moment later, never holding the list back
  const empty = screens.length === 0;
  emptyGuideEl.hidden = !empty;
  screenHolderEl.hidden = empty; // no white frame while the guide shows on the bare canvas
  screenFrame.hidden = empty;
  if (empty) {
    // The last screen is gone: drop its document, so the stale one neither lingers nor sizes the next frame.
    if (iframeRenderedScreen !== null) {
      screenFrame.srcdoc = "";
      iframeRenderedScreen = null;
    }
    currentScreen = null; // a later first screen must be picked up as a fresh selection (handleChangeEvent)
    frameCaptionEl.hidden = true;
    syncGuidePrompt();
  }
}

/** CHR-890 — names the active project (as the picker shows it) in the guide's prompt. */
function syncGuidePrompt() {
  emptyGuidePromptEl.textContent = `Design a login screen in my artisign project ${projectButtonName.textContent}`;
}

const emptyGuideCopyLabel = document.getElementById("empty-guide-copy-label");
// Copy: "Copied" on success, "Copy failed" (and the prompt stays selectable text) when the clipboard refuses (clipboard.js).
emptyGuideCopyBtn.addEventListener("click", () => void copyWithLabel(emptyGuidePromptEl.textContent, emptyGuideCopyLabel));

async function selectScreen(screen) {
  if (compare.isOn() && !compare.inFamily(screen)) compare.leave(); // compare belongs to one variant family (CHR-738)
  // Node ids are only unique within one screen: the previous screen's pins and popover must not survive onto this one, even where a same-named id exists here too.
  commentCanvas.setHost(screenHost);
  commentCanvas.setData({ scope: `screen:${screen}`, comments: [], threads: [] });
  latestComments = { comments: [], threads: [] }; // the previous screen's list must not show under this screen's name
  renderCommentsList();
  clearActivityHighlights(); // CHR-631 — an old highlight must never linger over a screen it no longer describes; navigateToActivity schedules THIS screen's own highlight only after this call returns (see its own comment)
  pendingActivityHighlight = null;
  clearTimeout(activityHighlightGraceTimer);
  currentScreen = screen;
  currentMockup = null; // screens and mockups are never selected at the same time
  currentMockupVariant = null;
  if (navTab !== "changed") navTab = "screens";
  if (activeProjectRoot) writeStringPref(prefsStorage, lastScreenKey(activeProjectRoot), screen);
  revealScreenInSidebar(screen);
  refreshSidebar();
  applyMainVisibility();
  await Promise.all([loadCurrentScreen(), loadComments(), loadInspectorEntries()]);
  updateScreenUseCases();
}

/**
 * Selects a mockup: mutually exclusive with selectScreen (see currentMockup)
 * — turns off any active flow/comment/inspect mode (none of them apply to
 * the mockup view) via the same toggle-off path their own buttons use, and
 * clears the screen selection highlight.
 * @param {string} name
 * @param {string} [variantId] the variant to select; without one, the same mockup keeps its selection and another mockup starts on its first variant
 */
async function selectMockup(name, variantId) {
  compare.leave();
  if (activeMode !== "none" && activeMode !== "comment") setMode(activeMode); // flow and inspect have no mockup counterpart; comment mode carries over (CHR-1263). Passing the CURRENT mode always resolves to "none" — see setMode
  clearInspectFocus();
  clearActivityHighlights(); // CHR-631 — no screen highlight applies to the mockup view
  pendingActivityHighlight = null;
  clearTimeout(activityHighlightGraceTimer);
  currentScreen = null;
  if (name === currentMockup) {
    // The open mockup is selected again (tree row, follow): its re-render empties the pane, which would throw the scroll away — keep it for the frames to come back.
    if (pendingMockupScroll === null) pendingMockupScroll = { left: mockupViewEl.scrollLeft, top: mockupViewEl.scrollTop };
  } else {
    rememberMockupView(); // the mockup we leave keeps its zoom and pan
    // The one we open gets its own back — only a mockup without a remembered view opens in Fit (CHR-1357).
    const saved = mockupViews.get(name);
    mockupZoom = saved?.zoom ?? "fit";
    mockupPan = saved?.pan ?? { x: 0, y: 0 };
    pendingMockupScroll = saved ? saved.scroll : null;
    mockupFramesMeasured = new Set();
    if (!saved) canvasInsets = null; // a first fit measures the free area as the cards are now
  }
  const variants = mockups.find((m) => m.name === name)?.variants ?? [];
  const wanted = variantId ?? (name === currentMockup ? currentMockupVariant : null);
  currentMockupVariant = variants.some((v) => v.id === wanted) ? wanted : (variants[0]?.id ?? null);
  currentMockup = name;
  if (navTab !== "changed") navTab = "mockups";
  revealMockupInSidebar(name);
  commentCanvas.setHost(mockupHost);
  commentCanvas.setData({ scope: `mockup:${name}`, comments: [], threads: [] });
  latestComments = { comments: [], threads: [] };
  renderCommentsList();
  mockupThreads = [];
  mockupColumns = [];
  if (activeProjectRoot) writeStringPref(prefsStorage, lastScreenKey(activeProjectRoot), `mockup:${name}`);
  // Discards whatever the PREVIOUS screen's loadCurrentScreen()/loadInspectorEntries()
  // may still have in flight — neither is re-run here (there's no screen to
  // render/inspect anymore), so their own guards would otherwise let a late
  // result land after we've already switched away. loadComments() below
  // bumps commentsRequestId itself, but bumping it up front too means the
  // invalidation doesn't depend on that call happening to run first.
  renderRequestId++;
  commentsRequestId++;
  inspectorRequestId++;
  refreshSidebar();
  applyMainVisibility();
  updateScreenUseCases(); // a mockup has no use cases of its own: hides the reverse entry
  await Promise.all([loadCurrentMockup(), loadComments()]); // loadComments() clears the panel to the previous screen's threads otherwise
}

/** HTML-escapes text for safe interpolation into an srcdoc HTML string. */
function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

async function loadCurrentScreen() {
  if (!currentScreen) return;
  const requestId = ++renderRequestId;
  const result = await fetchRender(currentScreen, activeProjectRoot);
  if (requestId !== renderRequestId) return; // a newer request has since started — drop this stale result
  pendingRenderOk = result.ok;
  pendingRenderScreen = currentScreen; // read by the `load` handler below once this srcdoc assignment actually lands
  screenFrame.srcdoc = result.ok
    ? result.html
    : `<p style="font-family: system-ui, sans-serif; color: #900; padding: 16px;">${escapeHtml(result.message)}</p>`;
}

async function loadComments() {
  const requestId = ++commentsRequestId;
  const screen = currentScreen;
  const mockup = currentMockup;
  const result = screen
    ? await fetchComments(screen, activeProjectRoot)
    : mockup
      ? await fetchMockupComments(mockup, activeProjectRoot)
      : { comments: [], threads: [] };
  if (requestId !== commentsRequestId) return; // a newer request has since started — drop this stale result
  commentCanvas.setData({ scope: screen ? `screen:${screen}` : mockup ? `mockup:${mockup}` : null, comments: result.comments, threads: result.threads });
  latestComments = { comments: result.comments, threads: result.threads };
  if (currentView === "usecases") syncUseCaseCommentsView(); // the badge and the pane show the cards' threads there, not this screen's
  else {
    renderCommentCount(result.threads);
    renderCommentsList();
  }
  if (mockup) {
    mockupThreads = result.threads;
    renderMockupChips();
  }
  syncPanelContext();
}

/** A thread row of the Comments card: on a mockup the canvas first pans so the thread's pin (and the popover beside it) lies in the free area, then the popover opens (CHR-1357). @param {string} id */
function openCanvasThread(id) {
  if (currentMockup !== null) revealMockupPin(id);
  commentCanvas.openThread(id);
}

/** Pans the Mockups canvas just far enough to bring a pin into the area the cards leave free, with room to its right and below for the popover. @param {string} id */
function revealMockupPin(id) {
  const pin = mockupCommentLayerEl.querySelector(`.comment-pin[data-thread="${CSS.escape(id)}"]`);
  if (!pin || !canvasInsets || mockupViewEl.hidden) return;
  const pinRect = pin.getBoundingClientRect();
  const view = mockupViewEl.getBoundingClientRect();
  const POPOVER_ROOM = { right: 340, bottom: 200 };
  const margin = 24;
  const bounds = { left: view.left + canvasInsets.left + margin, right: view.right - canvasInsets.right - POPOVER_ROOM.right, top: view.top + canvasInsets.top + margin, bottom: view.bottom - canvasInsets.bottom - POPOVER_ROOM.bottom };
  const x = pinRect.left + pinRect.width / 2;
  const y = pinRect.top + pinRect.height / 2;
  const dx = x < bounds.left ? bounds.left - x : x > bounds.right ? bounds.right - x : 0;
  const dy = y < bounds.top ? bounds.top - y : y > bounds.bottom ? bounds.bottom - y : 0;
  if (dx === 0 && dy === 0) return;
  pendingMockupScroll = null; // the view moves by this pan now; no stale restore over it
  moveCanvasFrame(mockupSubject, dx, dy);
}

/** The count chips of every column header, from the mockup's current threads (CHR-1263). */
function renderMockupChips() {
  if (mockupColumns.length === 0) return;
  const { showResolved } = commentCanvas.prefs();
  const activeId = commentCanvas.activeThread();
  const active = mockupThreads.find((t) => t.id === activeId) ?? null;
  for (const column of mockupColumns) {
    // A thread whose variant is gone sits in the first column's detached stack.
    const mine = mockupThreads.filter((t) => (mockupColumns.some((c) => c.variantId === t.variant) ? t.variant : mockupColumns[0].variantId) === column.variantId);
    const count = (kind) => mine.filter((t) => threadKind(t) === kind).length;
    renderColumnChips(column.countsEl, { open: count("open"), detached: count("detached"), resolved: count("resolved") }, {
      showResolved,
      activeKind: active && mine.includes(active) ? threadKind(active) : null,
      onOpen: (kind) => {
        if (activeMode !== "comment") setMode("comment");
        commentCanvas.openFirst(column.variantId, kind);
      },
    });
  }
  commentCanvas.layout(); // a chip row can change the header's height
}

/** CHR-1268 — the open-thread count: the badge on the Comments tool and its accessible name. */
function renderCommentCount(threads) {
  openCommentCount = countRow(threads).open;
  resolvedThreadCount = threads.filter((t) => t.status === "resolved").length;
  syncToolStates(); // the badge and the tool's name follow
}

/** Marks the open thread's row in place — rebuilding the list on every open or close would remove the very row a press is on before its click lands. */
function markActiveCommentRow() {
  const active = (currentView === "board" ? boardCanvas : currentView === "usecases" ? useCaseComments.canvas : commentCanvas).activeThread();
  for (const row of document.querySelectorAll("#comments-list .comment-row")) {
    const on = row.dataset.thread === active;
    row.classList.toggle("is-active", on);
    row.setAttribute("aria-current", String(on));
  }
}

/** A row of the Comments panel on the Board: the thread's tile comes into view (at a zoom where writing works) and its popover opens; a screen with no tile here opens in the Screens view. @param {string} id */
function openBoardThread(id) {
  const screen = boardComments.screenOf(id);
  if (screen === null) return;
  if (!board.revealTile(screen, TOOL_MIN_ZOOM)) {
    void openScreenThread(screen, id);
    return;
  }
  boardCanvas.openThread(id);
  boardComments.layout();
}

/** The Comments panel's list: the shown scope's threads, the tab's half of them; a row opens its pin's popover. */
function renderCommentsList() {
  const onBoard = currentView === "board";
  const onCards = currentView === "usecases";
  commentsPinsRowEl.hidden = !onBoard;
  commentsPinsToggleEl.checked = boardCommentsOn;
  renderCommentsPanel(
    {
      tabOpenEl: document.getElementById("comments-tab-open"),
      tabResolvedEl: document.getElementById("comments-tab-resolved"),
      countOpenEl: document.getElementById("comments-count-open"),
      countResolvedEl: document.getElementById("comments-count-resolved"),
      listEl: document.getElementById("comments-list"),
      emptyEl: document.getElementById("comments-empty"),
      footEl: document.getElementById("comments-foot"),
    },
    {
      threads: onCards ? useCaseComments.shown().threads : onBoard ? latestBoardComments.threads : latestComments.threads,
      comments: onCards ? useCaseComments.shown().comments : onBoard ? latestBoardComments.comments : latestComments.comments,
      tab: commentsTab,
      activeId: (onCards ? useCaseComments.canvas : onBoard ? boardCanvas : commentCanvas).activeThread(),
      variantLabel: currentMockup === null || onBoard || onCards ? undefined : (variant) => mockupColumns.find((c) => c.variantId === variant)?.letter ?? variant,
      perScreen: onBoard,
      nodeLabel: onCards ? (ref) => useCaseComments.labelOf(ref) : undefined,
      onOpen: onCards ? (id) => useCaseComments.openThread(id) : onBoard ? openBoardThread : (id) => openCanvasThread(id),
    },
  );
}

/** Rebuilds the Elements panel's list from the current screen's nodes (see fetchScreenNodes/buildEntries). */
async function loadInspectorEntries() {
  const requestId = ++inspectorRequestId;
  const screen = inspectedScreen();
  if (!screen) {
    inspectorPanel.setEntries([], null);
    inspectorCountEl.textContent = "";
    syncInspectOverlay();
    return;
  }
  const result = await fetchScreenNodes(screen, activeProjectRoot);
  if (requestId !== inspectorRequestId) return; // a newer request has since started — drop this stale result
  if (result.ok) {
    const entries = buildEntries(result.nodes);
    inspectorPanel.setEntries(entries, screen);
    inspectorCountEl.textContent = `${entries.length} node${entries.length === 1 ? "" : "s"}`;
  } else {
    inspectorPanel.setError(result.message);
    inspectorCountEl.textContent = "";
  }
  syncInspectOverlay();
}

/** Clears inspect mode's list focus and canvas overlay — used whenever the underlying selection is no longer valid. */
function clearInspectFocus() {
  inspectorPanel.clearFocus();
  updateInspectOverlay(inspectOverlayEl, null, null);
  syncBoardInspectOverlay();
}

/** Keeps the canvas overlay in agreement with whatever the panel currently has focused (or hides it when nothing is) — called after anything that can change either side: a click, a list rebuild, or an iframe reload. */
function syncInspectOverlay() {
  if (currentView === "board") {
    syncBoardInspectOverlay();
    return;
  }
  const domId = inspectorPanel.getFocusedDomId();
  updateInspectOverlay(inspectOverlayEl, domId ? getRenderedDocForScreen(currentScreen) : null, domId, inspectorPanel.getFocusedLabel());
}

/**
 * Posts one thread action for the canvas popover, then reloads the screen's
 * comments (the SSE "comments" event would too, a moment later).
 * @param {Parameters<typeof postComment>[0]} input
 */
async function commentAction(input) {
  const result = await postComment(input, activeProjectRoot);
  if (result.ok) await loadComments();
  return result;
}

/** The canvas comment layer (CHR-1248): pins, popover, comment mode's hover/click, the floating toolbar. */
const screenHost = createScreenHost({
  canvasEl,
  holderEl: screenHolderEl,
  layerEl: commentLayerEl,
  stageEl: screensStageEl,
  getDoc: () => (iframeRenderedScreen === currentScreen ? screenFrame.contentDocument : null),
});
/** The mockup columns' host: its frames are the rendered columns (CHR-1263). */
const mockupHost = createMockupHost({
  layerEl: mockupCommentLayerEl,
  stageEl: mainEl,
  getColumns: () => mockupColumns,
});
/** @type {{ variantId: string, letter: string, iframe: HTMLIFrameElement, countsEl: HTMLElement }[]} */
let mockupColumns = [];
let mockupThreads = [];
const commentCanvas = createCommentCanvas({
  host: screenHost,
  bannerEl: commentBannerEl,
  onActiveChange: () => {
    renderMockupChips();
    markActiveCommentRow();
  },
  // Resolved pins show while the Comments panel's Resolved tab is open (CHR-1268), never otherwise: nothing is persisted.
  onPrefsChange: () => {
    if (currentMockup !== null) renderMockupChips(); // the resolved chip comes and goes with the tab
  },
  // A resolve or delete takes its pin with it: focus goes to the row the thread was opened from, else the Comments tool while its panel is open, else the Comment tool.
  fallbackFocus: (threadId) => {
    const row = threadId ? document.querySelector(`#comments-list .comment-row[data-thread="${CSS.escape(threadId)}"]`) : null;
    if (row) return row;
    return toolPanels.isOpen("comments") ? commentsToolToggle : commentModeToggle;
  },
  actions: {
    setMode: (on) => {
      if (on !== (activeMode === "comment")) setMode("comment");
    },
    create: (nodeId, text, variant, offsets) => {
      const extra = offsets ? { offsets } : {};
      if (currentMockup !== null && variant !== null) return commentAction({ mockup: currentMockup, variant, node_id: nodeId, text, ...extra });
      if (!currentScreen) return Promise.resolve({ ok: false, message: "No screen is open." });
      return commentAction({ screen: currentScreen, node_id: nodeId, text, ...extra });
    },
    reply: (rootId, text) => commentAction({ parent_id: rootId, text }),
    resolve: (rootId) => commentAction({ parent_id: rootId, text: "", resolved: true }),
    reopen: (rootId) => commentAction({ action: "reopen", comment_id: rootId }),
    remove: (rootId) => commentAction({ action: "delete", comment_id: rootId }),
    reanchor: (rootId, domId, variant, offsets) =>
      currentMockup !== null && variant !== null
        ? commentAction({ action: "reanchor", comment_id: rootId, mockup: currentMockup, variant, node_id: domId, ...(offsets ? { offsets } : {}) })
        : commentAction({ action: "reanchor", comment_id: rootId, screen: currentScreen ?? "", node_id: domId, ...(offsets ? { offsets } : {}) }),
    copy: (text) => {
      void navigator.clipboard?.writeText(text).catch(() => {});
    },
  },
});

// --- CHR-1328: comments on the cards of the four Use Cases views. One request serves them all (GET /api/comments?scope=usecases); the view on screen takes its share. ---
let useCaseCommentsRequestId = 0;
/** Posts one thread action from a card's popover; the threads reload at once (the SSE "comments" event would a moment later). @param {Parameters<typeof postComment>[0]} input */
async function useCaseCommentAction(input) {
  const result = await postComment(input, activeProjectRoot);
  if (result.ok) await loadUseCaseComments();
  return result;
}

const useCaseComments = createUseCaseComments({
  rootEl: usecasesViewEl,
  layerEl: usecasesCommentLayerEl,
  bannerEl: usecasesCommentBannerEl,
  section: () => useCases.comments.section(),
  scale: () => useCases.zoom.state()?.scale ?? 1,
  // The view runs under the right column; a popover stays left of it.
  freeRight: () => {
    const column = document.getElementById("agent-bar")?.getBoundingClientRect();
    return column && column.width > 0 ? column.left : null;
  },
  // ... and below the top bar and the view switch.
  freeTop: () => {
    const bar = document.getElementById("uc-view-switch")?.getBoundingClientRect();
    return bar && bar.height > 0 ? bar.bottom : null;
  },
  focusCard: (el) => useCases.comments.focusCard(el),
  onActiveChange: () => markActiveCommentRow(),
  // The pane lists what the view shows: it, the badge and the panel's scope follow the threads of the view on screen.
  onChange: () => syncUseCaseCommentsView(),
  fallbackFocus: (threadId) => {
    const row = threadId ? document.querySelector(`#comments-list .comment-row[data-thread="${CSS.escape(threadId)}"]`) : null;
    if (row) return row;
    return toolPanels.isOpen("comments") ? commentsToolToggle : commentModeToggle;
  },
  actions: {
    setMode: (on) => {
      if (on !== (activeMode === "comment")) setMode("comment");
    },
    create: (anchor, text) => (anchor === null ? Promise.resolve({ ok: false, message: "Pick a card." }) : useCaseCommentAction({ item: itemOf(anchor), node_id: anchor, text })),
    reply: (rootId, text) => useCaseCommentAction({ parent_id: rootId, text }),
    resolve: (rootId) => useCaseCommentAction({ parent_id: rootId, text: "", resolved: true }),
    reopen: (rootId) => useCaseCommentAction({ action: "reopen", comment_id: rootId }),
    remove: (rootId) => useCaseCommentAction({ action: "delete", comment_id: rootId }),
    reanchor: (rootId, anchor) => (anchor === null ? Promise.resolve({ ok: false, message: "Pick a card." }) : useCaseCommentAction({ action: "reanchor", comment_id: rootId, item: itemOf(anchor), node_id: anchor })),
    copy: (text) => {
      void navigator.clipboard?.writeText(text).catch(() => {});
    },
  },
});

async function loadUseCaseComments() {
  const requestId = ++useCaseCommentsRequestId;
  const project = activeProjectRoot;
  if (!project) return;
  const result = await fetchUseCaseComments(project);
  if (requestId !== useCaseCommentsRequestId || project !== activeProjectRoot) return; // a newer request or a project switch moved on
  useCaseComments.setData(result);
}

/** The Comments tool, its badge and its panel follow the threads of the Use Cases view on screen. */
function syncUseCaseCommentsView() {
  if (currentView !== "usecases") return;
  renderCommentCount(useCaseComments.shown().threads);
  if (toolPanels.isShown("comments")) renderCommentsList();
  syncPanelContext();
}

// --- CHR-1268: the side tool bar and the right column's panel ---------------------------------

const toolBar = createToolBar({
  barEl: document.getElementById("tool-bar"),
  toolsEl: document.getElementById("tool-bar-tools"),
  foldEl: document.getElementById("tool-bar-fold"),
  gripEl: document.getElementById("tool-bar-grip"),
  liveEl: document.getElementById("tool-bar-live"),
  storage: prefsStorage,
  mac: macPlatform,
  dock: { pillEl: document.getElementById("canvas-controls"), wrapEl: document.getElementById("zoom-pill-wrap"), panelEls: () => [sidebarScreensEl, document.getElementById("agent-bar"), ...document.querySelectorAll(".tool-shell")] },
});

/** The tool button that opens each panel. */
const PANEL_TOOLS = { inspect: inspectModeToggle, notes: notesToolToggle, comments: commentsToolToggle, coverage: document.getElementById("coverage-tool-toggle") };

// CHR-1269 — the Agent bar. It folds above whichever tool panel takes the right column (the panel's onChange below).
const agentBar = createAgentBar({
  barEl: document.getElementById("agent-bar"),
  topbarEl: document.getElementById("topbar-agent"),
  storage: prefsStorage,
  onFollow: (on) => applyFollowToggleAction(on ? "toggle-on" : "toggle-off"),
  onResume: () => applyFollowToggleAction("resume"),
  onSelect: handleActivityFeedSelect,
  // CHR-1303: unfolding the Agent bar closes the step drawer that folded it.
  onUnfoldWhileAutoFolded: () => {
    if (!toolPanels.isOpen("drawer")) return false;
    toolPanels.closeOne("drawer", false);
    return true;
  },
});
// The status goes idle on its own, and the feed's relative times move on.
setInterval(() => {
  if (activityFeed.length > 0) renderAgentBar();
}, Math.min(IDLE_AFTER_MS, 15_000));

const toolPanels = createToolPanels({
  panelEl: document.getElementById("tool-panel"),
  sections: {
    inspect: document.getElementById("inspect-panel"),
    notes: document.getElementById("notes-panel"),
    comments: document.getElementById("comments-panel"),
    coverage: document.getElementById("coverage-panel"),
    drawer: document.getElementById("step-drawer-panel"),
    compare: comparePanelEl,
  },
  storage: prefsStorage,
  onClose: (id, returnFocus) => {
    // Inspect's panel is inspect mode's: closing it leaves the mode (setMode has already moved on when the mode itself closed the panel).
    if (id === "inspect" && activeMode === "inspect") setMode("inspect");
    // The step drawer is the use-case view's: it clears the selection and hands the focus back to the step card.
    if (id === "drawer") useCases.closeDrawer({ restoreFocus: returnFocus });
    else if (returnFocus) PANEL_TOOLS[id].focus();
  },
  onLeaveCompare: () => leaveCompare(),
  onChange: (shown) => {
    const has = (id) => shown.includes(id);
    appEl.dataset.panelOpen = String(shown.length > 0);
    appEl.dataset.panel = ["coverage", "drawer"].find(has) ?? shown[0] ?? ""; // CHR-1311: the wide Coverage panel changes what the Use Cases view reserves
    syncPanelContext();
    useCases.setCoverageShown(has("coverage")); // CHR-1311: the use-case view draws the matrix into its section
    useCases.setDrawerShown(has("drawer")); // CHR-1303: and the step drawer into its own
    agentBar.setAutoFolded(has("coverage") || has("drawer")); // the Agent bar folds to its head while the wide panel takes the column
    if (has("notes")) updateNotesPanel();
    if (has("comments")) renderCommentsList();
    syncResolvedPins();
    syncToolStates();
    refitActivePane(); // the column takes width from the canvas
  },
});

createRightColumn({ appEl, agentEl: document.getElementById("agent-bar"), panelEls: toolPanels.shellEls() });
// CHR-1332: a docked tool bar makes way for the panes beside it. The tool bar (created above) saw no panel shell yet, so the shells are observed here: opening, closing or resizing a pane moves the bar's free span.
if (typeof ResizeObserver === "function") {
  const shellObserver = new ResizeObserver(() => toolBar.syncDock());
  for (const el of toolPanels.shellEls()) shellObserver.observe(el);
}

/** Whether a native popover is open (false where the browser has no Popover API). @param {HTMLElement} el */
function isPopoverOpen(el) {
  try {
    return el.matches(":popover-open");
  } catch {
    return false;
  }
}

/** "home, default": the screen a panel is about, the way the frame label names it. */
function screenContext(name) {
  const chain = [];
  for (let n = buildScreenTree(screens).nodes.get(name); n; n = n.parent) chain.unshift(n);
  if (chain.length === 0) return name;
  return [chain[0].name, ...chain.slice(1).map((n) => displayName(n))].join(", ");
}

/** The right-hand side of the panel's title line. */
function syncPanelContext() {
  for (const shown of toolPanels.shownIds()) {
    if (shown === "coverage") {
      toolPanels.setContext(shown, useCases.openCaseId() ?? "");
    } else if (shown === "compare") {
      const { reference, selected } = compare.state();
      toolPanels.setContext(shown, reference ? `${selected.join(", ")} vs. ${reference}` : "");
    } else if (currentView === "usecases" && shown === "comments") {
      toolPanels.setContext(shown, { cases: useCases.comments.caseId() ?? "", personas: "Personas", world: "World", objects: "Data objects" }[useCases.comments.section()]); // the pane's scope: the open use case, or the pool
    } else if (currentView === "board") {
      toolPanels.setContext(shown, shown === "inspect" && boardInspectScreen !== null ? screenContext(boardInspectScreen) : ""); // the Inspect panel names the inspected tile's screen
    } else if (currentMockup !== null) {
      toolPanels.setContext(shown, `${mockupColumns.length} variant${mockupColumns.length === 1 ? "" : "s"}`); // design: the card's scope reads "3 variants"
    } else if (currentScreen !== null) {
      toolPanels.setContext(shown, shown === "notes" ? currentScreen : screenContext(currentScreen));
    } else toolPanels.setContext(shown, "");
  }
}

/** The tools' names outside the Board (the Board names its own, in the design's words). */
const TOOL_NAMES = { comment: "Comment", inspect: "Inspect", notes: "Notes", flow: "Flow" };

/** The tool bar's buttons by tool key (tool-states.js, TOOLS). */
const TOOL_BUTTONS = { comment: commentModeToggle, inspect: inspectModeToggle, flow: flowModeToggle, clusters: boardClustersToggleBtn, collapseAll: boardCollapseAllBtn, notes: notesToolToggle, comments: commentsToolToggle, showResolved: resolvedToggleBtn, coverage: document.getElementById("coverage-tool-toggle") };

/** Every tool's pressed state, availability and name, from the current view and modes. A panel whose tool no longer applies closes. */
function syncToolStates() {
  const onBoard = currentView === "board";
  const showMockup = currentView === "screens" && currentMockup !== null;
  const comparing = compare.isOn() && currentView === "screens" && !showMockup;
  const boardNow = onBoard ? computeBoardVisibility(screens, screenFilter, pinnedScreens) : null;
  const states = toolStates({
    view: currentView,
    showMockup,
    comparing,
    hasScreen: currentScreen !== null,
    coverageAvailable: useCases.coverageAvailable(),
    board: boardNow
      ? { commentsOn: boardCommentsOn, tileCount: boardNow.shownCount, openCount: boardComments.summary(boardNow.visibleNames).open, edgesOn: boardEdgesVisible, clustersOn: boardClustersOn, anyExpanded: expandedClusters.length > 0 }
      : undefined,
  });
  document.getElementById("tool-bar").setAttribute("aria-label", onBoard ? "Board tools" : showMockup ? "Mockup tools" : currentView === "usecases" ? "Use case tools" : currentView === "analysis" ? "Analysis tools" : "Screen tools"); // design: the bar is named for what it works on
  // CHR-1283: a tool without a function in this view is hidden, not greyed (tool-states.js, TOOLS); the bar shrinks with it and the roving tab stop follows what shows. The divider stays only between two groups that both have a tool.
  for (const [key, el] of Object.entries(TOOL_BUTTONS)) el.hidden = !toolShown(key, currentView);
  // A divider sits in front of a group that shows, when an earlier group shows too (CHR-1327: the tab's section tools are the last group).
  const groupShown = (group) => TOOLS.some((t) => t.group === group && toolShown(t.key, currentView));
  toolGroupSepEl.hidden = !(groupShown("canvas") && groupShown("panel"));
  toolSectionSepEl.hidden = !(groupShown("section") && (groupShown("canvas") || groupShown("panel")));
  const named = (key, extra = {}) => ({ ...states[key], name: states[key].name ?? TOOL_NAMES[key], ...extra });
  toolBar.setState(commentModeToggle, { ...named("comment"), pressed: activeMode === "comment" });
  toolBar.setState(inspectModeToggle, { ...named("inspect"), pressed: activeMode === "inspect" });
  toolBar.setState(notesToolToggle, { ...named("notes"), pressed: toolPanels.isOpen("notes") });
  const boardCommentCount = boardNow ? boardComments.summary(boardNow.visibleNames).open : 0;
  toolBar.setState(commentsToolToggle, {
    ...states.comments,
    pressed: toolPanels.isOpen("comments"),
    name: states.comments.name ?? (openCommentCount === 0 ? "Comments" : `Comments, ${openCommentCount} open`),
  });
  // The badge counts open threads; on the Board it shows while the pins are off (design: the pressed tool has none).
  const badgeCount = onBoard ? (boardCommentsOn ? 0 : boardCommentCount) : openCommentCount;
  commentCountBadge.hidden = badgeCount === 0;
  commentCountBadge.textContent = String(badgeCount);
  // The Flow tool is the flow mode of a screen, and the flow arrows on the Board (E there, F elsewhere).
  toolBar.setState(flowModeToggle, onBoard ? { ...named("flow"), pressed: boardEdgesVisible, shortcut: "board-edges" } : { ...named("flow"), pressed: activeMode === "flow", shortcut: "flow" });
  // CHR-1292: the switch is `showResolvedOn`, whatever the data; the tooltip names the state and the count.
  if (toolShown("showResolved", currentView)) {
    const count = resolvedCommentCount();
    toolBar.setState(resolvedToggleBtn, { ...states.showResolved, name: "Show resolved comments", pressed: showResolvedOn, ...(states.showResolved.disabled ? {} : { hint: `${showResolvedOn ? "Hide" : "Show"} resolved comments (${count})` }) });
  }
  toolBar.setState(TOOL_BUTTONS.coverage, { ...states.coverage, name: states.coverage.name ?? "Coverage", pressed: toolPanels.isOpen("coverage") });
  if (onBoard) {
    toolBar.setState(boardClustersToggleBtn, { ...states.clusters, pressed: boardClustersOn });
    toolBar.setState(boardCollapseAllBtn, { ...states.collapseAll });
  }
  analysisKey.setOpenTab(currentView === "analysis", toolBar);
  toolBar.syncRoving();
  for (const id of ["notes", "comments", "coverage"]) if (states[id].disabled && toolPanels.isOpen(id)) toolPanels.closeOne(id, false);
  renderAgentBar();
}

for (const [id, button] of [["notes", notesToolToggle], ["comments", commentsToolToggle], ["coverage", PANEL_TOOLS.coverage]]) {
  button.addEventListener("click", () => {
    // ADR-005 pause rule 1 — opening a panel is the human working on the screen; the same as opening a mode.
    pauseFollow();
    toolPanels.toggle(id);
  });
}

// Comments panel: Open | Resolved (a tablist: arrows and Home/End move between the tabs, like the left card's). Resolved also shows the check pins — only while this panel is open.
const commentTabEls = { open: document.getElementById("comments-tab-open"), resolved: document.getElementById("comments-tab-resolved") };
function setCommentsTab(tab, focus = false) {
  commentsTab = tab;
  syncResolvedPins();
  renderCommentsList();
  if (focus) commentTabEls[tab].focus();
}
function syncResolvedPins() {
  // The Resolved tab shows the pins while it is open; the tool bar's switch shows them whatever tab is up (CHR-1292).
  const on = showResolvedOn || (toolPanels.isShown("comments") && commentsTab === "resolved");
  commentCanvas.setShowResolved(on);
  boardComments.setShowResolved(on);
  useCaseComments.canvas.setShowResolved(toolPanels.isShown("comments") && commentsTab === "resolved"); // the Use Cases views have no Show resolved tool: only the open Resolved tab
}
for (const tab of ["open", "resolved"]) commentTabEls[tab].addEventListener("click", () => setCommentsTab(tab));
document.getElementById("comments-tabs").addEventListener("keydown", (evt) => {
  const next = { ArrowLeft: "open", ArrowRight: "resolved", Home: "open", End: "resolved" }[evt.key];
  if (!next) return;
  evt.preventDefault();
  setCommentsTab(next, true);
});
commentsPinsToggleEl.addEventListener("change", () => toggleBoardComments());
syncResolvedPins(); // a stored Show resolved choice reaches the Screens view
syncToolStates(); // the initial state: nothing is open yet


// The iframe document is replaced wholesale on every srcdoc assignment, so
// flow/comment-mode listeners and outlines have to be reapplied after each
// load, and any selection tied to the old document no longer applies.
function applyActiveMode() {
  modeCleanup();
  const doc = screenFrame.contentDocument;
  if (!doc) {
    modeCleanup = () => {};
  } else if (activeMode === "flow") {
    modeCleanup = applyFlowMode(doc, true, selectScreenHuman, { onHover: (el, target) => updateFlowOverlay(flowOverlayEl, el, target) }); // a flow click-through is human navigation too (ADR-005 pause rule 1)
  } else if (activeMode === "comment") {
    modeCleanup = () => {}; // comment-canvas.js listens on the document itself (attachDoc) and gates on its own mode flag
  } else if (activeMode === "inspect") {
    modeCleanup = applyInspectMode(doc, true, {
      getModelIds: () => inspectorPanel.getModelIds(),
      onSelect: handleInspectSelect,
      onDeselect: clearInspectFocus,
      onScroll: syncInspectOverlay,
      hasFocus: () => inspectorPanel.getFocusedDomId() !== null,
    });
  } else {
    modeCleanup = () => {};
  }
}

/** @param {string} modelId @param {string} clickedDomId */
function handleInspectSelect(modelId, clickedDomId) {
  inspectorPanel.focusEntry(modelId, clickedDomId);
  syncInspectOverlay();
}

const FRAME_CAPTION_BAND = 28;
const VARIANT_BAR_BAND = 52; // the breadcrumb pill takes the label's place and a little more room (CHR-1267)

/** The label above the frame (design `frame-label`): the viewport icon, the screen's name and — for a variant — its path under the main screen, then the frame size. */
function renderFrameLabel(width, height) {
  const name = iframeRenderedScreen;
  const node = buildScreenTree(screens).nodes.get(name);
  const chain = [];
  for (let n = node; n; n = n.parent) chain.unshift(n);
  const root = chain[0]?.name ?? name;
  const detail = chain.slice(1).map((n) => displayName(n)).join(", ");
  const nameEl = document.createElement("span");
  nameEl.className = "frame-label-name";
  nameEl.textContent = root;
  const detailEl = document.createElement("span");
  detailEl.className = "frame-label-detail";
  detailEl.textContent = `${detail ? `${detail} · ` : ""}${width} × ${height}`;
  frameCaptionEl.replaceChildren(icon(viewportIconName(screenViewports.get(name) ?? { width }), "frame-label-icon"), nameEl, detailEl, ...(branchUi ? [branchUi.chipEl] : []));
}

/** The gap kept between a card and the content (`--space-xl`). */
const CARD_GAP = 16;

/** What the floating cards cover of the window right now (canvas-insets.js). A folded Screens card covers only its head, which sits where the tool bar slides to, so it counts only while open. */
function measureCanvasInsets() {
  const cards = [];
  let dockedTop = null; // CHR-1287: a bar docked at the bottom takes from the bottom inset, not from a side
  for (const el of [sidebarScreensEl.dataset.collapsed === "true" ? null : sidebarScreensEl, document.getElementById("tool-bar"), document.getElementById("agent-bar"), ...toolPanels.shellEls()]) {
    if (!el || el.hidden) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) continue;
    if (el.id === "tool-bar" && toolBar.orientation() === "horizontal") dockedTop = rect.top;
    else cards.push({ left: rect.left, right: rect.right });
  }
  const style = getComputedStyle(appEl);
  const insets = computeCanvasInsets(appEl.clientWidth, cards, { top: parseFloat(style.getPropertyValue("--shell-top")) || 0, bottom: parseFloat(style.getPropertyValue("--shell-bottom")) || 0, gap: CARD_GAP });
  if (dockedTop !== null) insets.bottom = Math.max(insets.bottom, appEl.getBoundingClientRect().bottom - dockedTop + CARD_GAP);
  return insets;
}

// CHR-1299 — the insets the Screens canvas fits and centres in. A snapshot, taken when a fit is asked for (first fit, a view or project switch, a window resize, the Fit control) and kept otherwise: folding or opening a card never moves the frame.
let canvasInsets = null;
let canvasTopInset = 0; // the band above the frame (caption or breadcrumb) the last updateCanvas reserved

/** The variant breadcrumb is centred over the displayed screen (the compare area while comparing) and kept inside the constant area the open cards leave free (CHR-1280); folding a card never moves it. */
function syncVariantBar() {
  if (variantBarEl.hidden) return;
  const viewRect = screensViewEl.getBoundingClientRect();
  // The constant open-card area (#screens-view's padding), not the snapshot or a live card: the bar is never under an open card and never moves on fold or unfold.
  const style = getComputedStyle(screensViewEl);
  // A panel dragged wider than its default reaches into that area: the bar keeps out of the extra too (CHR-1281). The extra is only read here, and syncVariantBar runs when a resize is done, so a drag never moves the bar.
  const extra = (name) => Math.max(0, parseFloat(appEl.style.getPropertyValue(name)) || 0);
  const freeLeft = (parseFloat(style.paddingLeft) || 0) + extra("--panel-left-extra");
  const freeWidth = Math.max(0, viewRect.width - freeLeft - (parseFloat(style.paddingRight) || 0) - extra("--panel-right-extra"));
  variantBarEl.style.setProperty("--bar-max", `${freeWidth}px`);
  variantUI.refit(); // CHR-1365: the stage (all named, icon-only ancestors, folded path) is chosen by fit to this width
  const target = compare.isOn() ? compareViewEl.getBoundingClientRect() : screenHolderEl.getBoundingClientRect();
  const center = target.left + target.width / 2 - viewRect.left;
  variantBarEl.style.setProperty("--bar-center", `${clampBarCenter(center, variantBarEl.offsetWidth, freeLeft, freeLeft + freeWidth)}px`);
}

function updateCanvas() {
  canvasInsets ??= measureCanvasInsets();
  // "<screen> <variant> · <w> × <h>" above the frame, in a reserved band; not while the how-to-start guide replaces the frame, and the variant breadcrumb takes its place on a variant family.
  // Name and size come from the same rendered document: while a newly selected screen is still loading, the frame (and so its size) is the previous one, and a failed render shows an error note, not a screen.
  const rendered = iframeRenderedScreen !== null && iframeRenderOk && !screenHolderEl.hidden;
  const showBar = variantLayoutShown && !screenHolderEl.hidden;
  const showCaption = rendered && !showBar;
  canvasTopInset = showBar ? VARIANT_BAR_BAND : showCaption ? FRAME_CAPTION_BAND : 0;
  const { width, height, pan } = applyCanvas({ canvasEl, holderEl: screenHolderEl, iframeEl: screenFrame, zoom, topInset: canvasTopInset, insets: canvasInsets, pan: canvasPan });
  canvasPan = pan;
  frameCaptionEl.hidden = !showCaption;
  if (showCaption) renderFrameLabel(width, height);
  // The label sits above the frame's top-left corner.
  frameCaptionEl.style.left = screenHolderEl.style.left || "0px";
  frameCaptionEl.style.top = `${Math.max(0, parseFloat(screenHolderEl.style.top || "0") - FRAME_CAPTION_BAND + 4)}px`;
  syncVariantBar();
  commentCanvas.layout(); // pins follow zoom, resize and every re-render
  syncAgentPresence(); // so do the avatars
  syncZoomUI();
}

/** Takes a hand-moved canvas back to its centred place (Fit, a different screen). */
function resetCanvasMove() {
  canvasPan = { x: 0, y: 0 };
  canvasEl.scrollLeft = 0;
  canvasEl.scrollTop = 0;
}

/**
 * What the canvas input moves and zooms: the screen's frame on the Screens canvas, the open mockup's row of frames on the Mockups canvas (CHR-1357). Both run the same pan and zoom code below; they differ only in the pane, the holder and where zoom and pan are kept.
 * @typedef {{
 *   surfaceEl: HTMLElement,
 *   holderEl: () => HTMLElement | null,
 *   getZoom: () => "fit" | number,
 *   setZoomValue: (value: number) => void,
 *   getPan: () => { x: number, y: number },
 *   setPan: (pan: { x: number, y: number }) => void,
 *   topInset: () => number,
 *   update: () => void,
 *   zoomChanged: () => void,
 * }} CanvasSubject
 */

/** The Screens canvas's subject. @type {CanvasSubject} */
const screenSubject = {
  surfaceEl: canvasEl,
  holderEl: () => (screenHolderEl.hidden ? null : screenHolderEl),
  getZoom: () => zoom,
  setZoomValue: (value) => (zoom = value),
  getPan: () => canvasPan,
  setPan: (pan) => (canvasPan = pan),
  topInset: () => canvasTopInset,
  update: () => updateCanvas(),
  zoomChanged: () => {
    clearTimeout(canvasZoomPrefTimer);
    canvasZoomPrefTimer = setTimeout(() => writeStringPref(prefsStorage, "artisign.zoom", String(zoom)), 200);
  },
};

/** The Mockups canvas's subject: the row of the open mockup's frames. @type {CanvasSubject} */
const mockupSubject = {
  surfaceEl: mockupViewEl,
  holderEl: () => mockupViewEl.querySelector(".mockup-columns-wrap"),
  getZoom: () => mockupZoom,
  setZoomValue: (value) => (mockupZoom = value),
  getPan: () => mockupPan,
  setPan: (pan) => (mockupPan = pan),
  topInset: () => FRAME_CAPTION_BAND,
  update: () => updateMockupCanvas(),
  zoomChanged: () => {},
};

/** Whether the holder overflows the pane on an axis (then that axis scrolls) or fits it (then it is moved by the pan offset). @param {CanvasSubject} subject @param {"x" | "y"} axis */
function frameOverflows(subject, axis) {
  const holderEl = subject.holderEl();
  if (!holderEl) return false;
  canvasInsets ??= measureCanvasInsets(); // a window resize at a fixed zoom clears the snapshot without re-fitting
  const { surfaceEl } = subject;
  const scale = parseFloat(holderEl.style.getPropertyValue("--zoom")) || 1;
  return axis === "x" ? (parseFloat(holderEl.style.width) || 0) * scale > surfaceEl.clientWidth - canvasInsets.left - canvasInsets.right : (parseFloat(holderEl.style.height) || 0) * scale > surfaceEl.clientHeight - canvasInsets.top - canvasInsets.bottom - subject.topInset();
}

/** Pans by the pointer's delta (a drag, or a trackpad two-finger scroll): per axis the canvas scrolls the other way where the frame overflows, and the frame moves with the pointer where it fits. @param {CanvasSubject} subject */
function moveCanvasFrame(subject, dx, dy) {
  if (!subject.holderEl()) return;
  if (frameOverflows(subject, "x")) subject.surfaceEl.scrollLeft -= dx;
  else subject.setPan({ ...subject.getPan(), x: subject.getPan().x + dx });
  if (frameOverflows(subject, "y")) subject.surfaceEl.scrollTop -= dy;
  else subject.setPan({ ...subject.getPan(), y: subject.getPan().y + dy });
  subject.update();
}

let canvasZoomPrefTimer = null;
/** Wheel zoom: scales the frame by `factor` (5-200 %) and keeps the point under the pointer where it is. @param {CanvasSubject} subject */
function zoomCanvasAt(subject, factor, clientX, clientY) {
  const holderEl = subject.holderEl();
  if (!holderEl) return;
  const { surfaceEl } = subject;
  const oldScale = parseFloat(holderEl.style.getPropertyValue("--zoom")) || 1;
  const nextScale = Math.min(MAX_ZOOM_PERCENT, Math.max(MIN_ZOOM_PERCENT, oldScale * factor * 100)) / 100;
  if (nextScale === oldScale) return;
  const rect = surfaceEl.getBoundingClientRect();
  const pointerX = clientX - rect.left;
  const pointerY = clientY - rect.top;
  // The frame's edge in pane coordinates (scroll taken off), before the zoom; where it must sit after.
  const oldLeft = (parseFloat(holderEl.style.left) || 0) - surfaceEl.scrollLeft;
  const oldTop = (parseFloat(holderEl.style.top) || 0) - surfaceEl.scrollTop;
  const wantedLeft = anchoredPosition({ pointer: pointerX, position: oldLeft, oldScale, newScale: nextScale });
  const wantedTop = anchoredPosition({ pointer: pointerY, position: oldTop, oldScale, newScale: nextScale });
  subject.setZoomValue(nextScale);
  subject.update(); // the new scale, its centring and its scroll range
  // Per axis: a frame that still fits is placed by the pan offset, an overflowing one by the scroll position.
  const left = parseFloat(holderEl.style.left) || 0;
  const top = parseFloat(holderEl.style.top) || 0;
  const overflowX = frameOverflows(subject, "x");
  const overflowY = frameOverflows(subject, "y");
  if (!overflowX) subject.setPan({ ...subject.getPan(), x: subject.getPan().x + wantedLeft - left });
  if (!overflowY) subject.setPan({ ...subject.getPan(), y: subject.getPan().y + wantedTop - top });
  if (!overflowX || !overflowY) subject.update();
  if (overflowX) surfaceEl.scrollLeft = left - wantedLeft;
  if (overflowY) surfaceEl.scrollTop = top - wantedTop;
  commentCanvas.layout();
  subject.zoomChanged();
}

// CHR-1290/CHR-1291 — left-drag pan, wheel zoom at the pointer, pinch and trackpad scroll on the Screens canvas, and (CHR-1357) the same controller on the Mockups canvas. The screen's own document forwards through attachDoc (re-attached after every load).
/** @param {CanvasSubject} subject */
function createSubjectInput(subject, extra = {}) {
  return createCanvasInput({
    surfaceEl: subject.surfaceEl,
    isToolActive: () => activeMode !== "none",
    onManual: () => {
      pendingMockupScroll = null; // the human took the view: nothing is put back over it
      pauseFollow();
    },
    onPan: (dx, dy) => moveCanvasFrame(subject, dx, dy),
    onWheelPan: (dx, dy) => moveCanvasFrame(subject, dx, dy),
    onZoom: (factor, x, y) => zoomCanvasAt(subject, factor, x, y),
    canHandle: () => subject.holderEl() !== null, // the empty guide scrolls with the wheel
    ...extra,
  });
}
const canvasInput = createSubjectInput(screenSubject, { ignoreSelector: "#comment-layer *" });
canvasInput.mount();
const mockupInput = createSubjectInput(mockupSubject);
mockupInput.mount();
let canvasInputDocCleanup = () => {};
/** Teardown of the forwarded documents of the open mockup's frames. @type {(() => void)[]} */
let mockupDocCleanups = [];

/** Whether the zoom buttons currently control the mockup row instead of the screen canvas — see applyMainVisibility. */
function isMockupZoomActive() {
  return currentView === "screens" && currentMockup !== null;
}

/** Remembers the open mockup's view (zoom, pan, scroll) for this session. Not while a restore is still waiting for the frames: the scroll then is not the human's. */
function rememberMockupView() {
  if (currentMockup === null || pendingMockupScroll !== null || mockupViewEl.hidden) return;
  mockupViews.set(currentMockup, { zoom: mockupZoom, pan: mockupPan, scroll: { left: mockupViewEl.scrollLeft, top: mockupViewEl.scrollTop } });
}

/**
 * Lays the open mockup's row of frames out on the canvas from the current zoom and pan (the same applyCanvas as the Screens canvas). A no-op while no row is rendered yet — safe to call eagerly from applyMainVisibility() right after a view/selection switch.
 */
function updateMockupCanvas() {
  if (currentMockup === null || mockupViewEl.hidden) return;
  canvasInsets ??= measureCanvasInsets();
  const applied = applyMockupCanvas({ paneEl: mockupViewEl, zoom: mockupZoom, topInset: FRAME_CAPTION_BAND, insets: canvasInsets, pan: mockupPan });
  if (applied) mockupPan = applied.pan;
  const wanted = pendingMockupScroll;
  if (wanted) {
    mockupViewEl.scrollLeft = wanted.left;
    mockupViewEl.scrollTop = wanted.top;
    // Put back for good once every frame has its size (an empty or failed row never will measure more).
    const expected = mockups.find((m) => m.name === currentMockup)?.variants.length ?? 0;
    if (mockupFramesMeasured.size >= expected) pendingMockupScroll = null;
  }
  rememberMockupView();
  commentCanvas.layout(); // pins follow the zoomed and re-fitted frames
  syncAgentPresence(); // so do the avatars
  syncZoomUI();
}

/** Re-fits whichever of the screen canvas / mockup row is actually showing — shared by every trigger whose available space can change without a view/selection switch of its own (pane resize, side-panel collapse). */
function refitActivePane() {
  if (compare.isOn()) {
    compare.relayout();
    syncVariantBar();
  } else if (isMockupZoomActive()) updateMockupCanvas();
  else updateCanvas();
}

/**
 * Wires the left card's fold control: applies the persisted state up front, then toggles + persists + re-fits the canvas on every click. The DOM (`panelEl.dataset.collapsed`) is the single source of truth — no parallel module-level boolean to keep in sync. The Screens canvas and the Board fill the window and the card floats over them (CHR-1299): folding does not touch them. The Mockups canvas is the same full-window layer (CHR-1357).
 */
function setupCardFold(panelEl, collapseBtn, prefKey) {
  const iconEl = collapseBtn.querySelector(".side-panel-collapse-icon");
  function apply(collapsed) {
    panelEl.dataset.collapsed = String(collapsed);
    appEl.dataset.cardFolded = String(collapsed);
    collapseBtn.setAttribute("aria-expanded", String(!collapsed));
    applyPanelLabel(panelEl, collapseBtn);
    iconEl.textContent = collapsed ? "expand_more" : "expand_less";
  }
  apply(readBoolPref(prefsStorage, prefKey, false));
  collapseBtn.addEventListener("click", () => {
    const collapsed = panelEl.dataset.collapsed !== "true";
    apply(collapsed);
    writeBoolPref(prefsStorage, prefKey, collapsed);
    revealPendingTreeGroup();
  });
}

setupCardFold(sidebarScreensEl, sidebarScreensCollapseBtn, "artisign.sidebar-screens.collapsed");
// The grip moves the card; where it was left is remembered per viewer.
makeCardDraggable({ cardEl: sidebarScreensEl, gripEl: sidebarScreensGripEl, storage: prefsStorage, key: "artisign.sidebar-screens.position", label: "Screens card", liveEl: document.getElementById("sidebar-screens-live") });
// CHR-1305: the Use Cases tab's list card moves and resizes like it (its own remembered place, the one shared width).
for (const card of analysis.cards()) makeCardDraggable({ ...card, storage: prefsStorage, key: "artisign.analysis-card.position" });
makeCardDraggable({ cardEl: useCases.listCard.cardEl, gripEl: useCases.listCard.gripEl, storage: prefsStorage, key: "artisign.uc-list-card.position", label: "Use cases card", liveEl: useCases.listCard.liveEl });

// CHR-1281 — the panels' widths. The width is a CSS variable on #app; only the cards and the tool bar beside the left card follow it. The Screens, Mockups and Board canvases keep their constant pad (style.css `--canvas-pad-left`), so a resize never moves them or the breadcrumb: a wider panel simply floats over more of the canvas until the next Fit, which measures the cards as they are.
const setPanelVar = (name, value) => (value === null ? appEl.style.removeProperty(name) : appEl.style.setProperty(name, `${value}px`));
const afterPanelResize = () => {
  syncVariantBar();
};
let leftPanel = null;
let rightPanel = null;
/** What a panel may take: the window minus the other panel and the room the canvas keeps. Unlimited before the first layout. */
const panelRoom = (other, otherDefault) => (appEl.clientWidth > 0 ? appEl.clientWidth - (other?.getWidth() ?? otherDefault) - MIN_CANVAS_SPACE : Infinity);
rightPanel = makePanelResizable({
  handleEls: [document.getElementById("agent-bar-resize"), ...toolPanels.shellEls().map((el) => el.querySelector(".panel-resize"))],
  cardEls: [document.getElementById("agent-bar"), ...toolPanels.shellEls()],
  edge: "left",
  ...RIGHT_PANEL,
  storage: prefsStorage,
  key: "artisign.panel.right.width",
  label: "Right panels",
  liveEl: document.getElementById("agent-bar-live"),
  availableMax: () => panelRoom(leftPanel, LEFT_PANEL.defaultWidth),
  apply: (width) => {
    setPanelVar("--panel-right-w", width === RIGHT_PANEL.defaultWidth ? null : width);
    setPanelVar("--panel-right-extra", width > RIGHT_PANEL.defaultWidth ? width - RIGHT_PANEL.defaultWidth : null);
  },
  onCommit: afterPanelResize,
});
leftPanel = makePanelResizable({
  handleEls: [document.getElementById("sidebar-screens-resize"), useCases.listCard.resizeEl],
  cardEls: [sidebarScreensEl, useCases.listCard.cardEl],
  edge: "right",
  ...LEFT_PANEL,
  storage: prefsStorage,
  key: "artisign.panel.left.width",
  label: "Screens panel",
  liveEl: document.getElementById("sidebar-screens-live"),
  availableMax: () => panelRoom(rightPanel, RIGHT_PANEL.defaultWidth),
  apply: (width) => {
    setPanelVar("--size-nav-card", width === LEFT_PANEL.defaultWidth ? null : width);
    setPanelVar("--panel-left-extra", width > LEFT_PANEL.defaultWidth ? width - LEFT_PANEL.defaultWidth : null);
  },
  onCommit: afterPanelResize,
});

zoom = parseZoomPref(readStringPref(prefsStorage, "artisign.zoom", null), zoom);

// CHR-631 — follow's `enabled` bit is the one per-browser preference here
// (off by default); `paused` never persists — see the module-level doc.
followState = { enabled: readBoolPref(prefsStorage, "artisign.followEnabled", false), paused: false };
renderFollowUI();
updateCanvas();

screenFrame.addEventListener("load", () => {
  // An SSE-triggered change event reloads the iframe every time the
  // watched project's files change while the human is looking — often every
  // few seconds while an agent is actively editing. The comment layer keeps
  // its open popover across a same-screen reload and re-measures its pins
  // against the fresh document (attachDoc + updateCanvas's layout). The
  // Elements panel's inspect-mode focus survives on its own via
  // createInspectorPanel.setEntries' same-screen carry-over (see its own
  // comment) — nothing to redo for it here.
  const doc = screenFrame.contentDocument;
  canvasInputDocCleanup();
  canvasInputDocCleanup = canvasInput.attachDoc(doc, screenFrame); // drag, wheel and Space inside the screen's own document (CHR-1290/CHR-1291)
  // The screen document is same-origin (srcdoc) and replaced on every load: forward its keys into the same shortcut path (the typing guard looks at the frame's own target, so inputs inside a user screen keep their keys).
  doc?.addEventListener("keydown", onShortcutKeydown);
  doc?.addEventListener("pointerdown", closeOverlaysOnFramePress, true);
  doc?.addEventListener("click", closeOverlaysOnFramePress, true);
  // Which screen this document actually is — see the module comment on
  // iframeRenderedScreen. Setting it before refreshExpanded()/
  // syncInspectOverlay() below lets both correctly read this (now current)
  // document instead of treating it as still-loading.
  if (pendingRenderScreen !== iframeRenderedScreen) resetCanvasMove(); // another screen opens centred; a reload of the same one keeps the view
  iframeRenderedScreen = pendingRenderScreen;
  iframeRenderOk = pendingRenderOk;
  inspectorPanel.refreshExpanded(); // re-reads computed values for whatever's still expanded against the fresh document
  syncInspectOverlay(); // repositions the overlay if something's still focused on this same screen, hides it otherwise
  applyPendingActivityHighlight(); // CHR-631 — the re-render a pending write/navigate highlight was waiting for has now landed
  applyActiveMode();
  commentCanvas.attachDoc(null, iframeRenderOk ? doc : null);
  updateCanvas();
  warningBadgeCleanup();
  const badgeUpdate = updateWarningBadge(warningBadge, screenFrame.contentDocument);
  warningBadgeCleanup = badgeUpdate.cleanup;
  warningCount = badgeUpdate.count;
  // Routed through applyMainVisibility() (rather than setting warningBadge.hidden
  // directly here) so a `load` event that lands late — e.g. a stale
  // loadCurrentScreen() resolving after the human has since switched to the
  // mockup view — can't un-hide the badge behind it; applyMainVisibility()
  // re-derives every #main/toolbar hidden-toggle from the CURRENT
  // currentView/currentMockup, not from whatever was true when this srcdoc
  // load was kicked off.
  applyMainVisibility();
});

// Only "fit" needs to react to the pane resizing — a fixed zoom level keeps
// its scale regardless of the available space.
canvasEl.addEventListener("scroll", () => syncVariantBar(), { passive: true }); // the bar follows the screen when the canvas is panned
// The bar's own width (its content changes) and the compare area (shown, hidden, resized) move its centre too.
const variantBarObserver = new ResizeObserver(() => syncVariantBar());
variantBarObserver.observe(variantBarEl);
variantBarObserver.observe(compareViewEl);
mockupViewEl.addEventListener(
  "scroll",
  () => {
    commentCanvas.layout(); // the layer is not part of the scrolled content: pins are re-placed per scroll
    syncAgentPresence();
    rememberMockupView();
  },
  { passive: true },
);
window.addEventListener("resize", () => {
  canvasInsets = null; // a new window size is a new fit: measure the free area again
  if (compare.isOn()) {
    if (compare.getZoom() === "fit") compare.relayout();
    return;
  }
  if (isMockupZoomActive() ? mockupZoom === "fit" : zoom === "fit") refitActivePane();
});

/** The scale the zoom controls' target is drawn at right now, with "fit" resolved to its number. */
function effectiveZoomScale() {
  if (currentView === "board") return boardZoom / 100;
  if (currentView === "usecases") return useCases.zoom.state()?.scale ?? 1;
  const current = isMockupZoomActive() ? mockupZoom : zoom;
  if (current !== "fit") return current;
  const drawn = isMockupZoomActive() ? mockupViewEl.querySelector(".mockup-columns-wrap") : screenHolderEl;
  return parseFloat(drawn?.style.getPropertyValue("--zoom") ?? "") || 1;
}

/** The pill's % value, the slider and the presets follow the zoom the controls currently target (the screen canvas or the mockup row). */
function syncZoomUI() {
  // Use Cases: the pill zooms the storyboard's flow, and is only there while a case shows one (CHR-1307).
  const flow = currentView === "usecases" ? useCases.zoom.state() : null;
  if (currentView === "usecases") {
    canvasControlsEl.hidden = flow === null;
    if (flow === null) zoomPill?.close();
    zoomHintEl.hidden = true; // CHR-1319: no hint line on Use Cases any more (design chr-1329), the pill is the Screens and Board one
    if (flow !== null) zoomPill?.sync({ zoom: flow.zoom, scale: flow.scale });
    if (zoomFitLabel.textContent !== "Fit") zoomFitLabel.textContent = "Fit";
    return;
  }
  zoomHintEl.hidden = true;
  const onBoard = currentView === "board";
  // On the Board "fit" is a one-off value: the pill reads Fit only while the zoom is exactly what Fit all computed.
  const current = onBoard ? (lastFitAllZoom !== null && boardZoom === lastFitAllZoom ? "fit" : boardZoom / 100) : isMockupZoomActive() ? mockupZoom : zoom;
  zoomPill?.sync({ zoom: current, scale: effectiveZoomScale() });
  const fitLabel = onBoard ? "Fit all" : "Fit";
  if (zoomFitLabel.textContent !== fitLabel) zoomFitLabel.textContent = fitLabel; // the pill's own button; the presets in the menu keep "Fit"
  const hint = onBoard ? "Drag, or Ctrl + scroll" : "Drag the slider";
  if (zoomPopHint.textContent !== hint) zoomPopHint.textContent = hint;
}

// The zoom pill (CHR-1267): − / % / + / Fit; the % opens the slider popover.
zoomPill = createZoomPill({
  pillEl: canvasControlsEl,
  triggerEl: zoomTrigger,
  menuEl: zoomMenu,
  labelEl: zoomLabel,
  rangeEl: zoomRange,
  presetEls: [...zoomButtons],
  onZoom: (value) => setZoom(value),
});

// A press inside a Board tile's document never reaches this one (no listener goes into a tile): the focus moving into the iframe is how it shows up here, and a native popover's light dismiss does not see it.
window.addEventListener("blur", () => {
  if (document.activeElement?.tagName !== "IFRAME") return;
  if (zoomPill?.isOpen()) zoomPill.close();
  settingsMenu.close();
});

// Capture + stopImmediatePropagation: this Escape only closes the popover, so inspect mode's Escape (clears its focus) must not also fire.
document.addEventListener(
  "keydown",
  (evt) => {
    if (evt.key === "Escape" && zoomPill?.isOpen()) {
      evt.stopImmediatePropagation();
      zoomPill.close();
      zoomTrigger.focus();
    }
  },
  true,
);

/** Sets the zoom level for whichever the buttons currently target — the Board, the mockup row or the screen canvas (see isMockupZoomActive) — each remembered under its own pref key. */
function setZoom(next) {
  pauseFollow(); // the zoom controls are human navigation (ADR-005 pause rule 1)
  if (currentView === "usecases") useCases.zoom.set(next);
  else if (currentView === "board") {
    // The Board keeps its zoom in percent; Fit all is the board's own computation.
    if (next === "fit") board.fitAll();
    else board.setZoom(Math.round(next * 100));
  } else if (isMockupZoomActive()) {
    mockupZoom = next;
    if (next === "fit") {
      mockupPan = { x: 0, y: 0 };
      mockupViewEl.scrollLeft = 0;
      mockupViewEl.scrollTop = 0;
      canvasInsets = null; // Fit fits the area the cards leave free right now
    }
    pendingMockupScroll = null;
    updateMockupCanvas();
  } else {
    zoom = next;
    if (next === "fit") resetCanvasMove();
    writeStringPref(prefsStorage, "artisign.zoom", String(next));
    if (next === "fit") canvasInsets = null; // Fit fits the area the cards leave free right now
    updateCanvas();
  }
}

for (const button of zoomButtons) {
  button.addEventListener("click", () => {
    const value = button.dataset.zoom;
    setZoom(value === "fit" ? "fit" : Number(value));
  });
}

/** The levels the − / + buttons and the +/- keys walk, ascending ("fit" is not a level). The slider reaches every value between 5 % and 200 %; the steps skip through them in useful strides. */
const ZOOM_STEPS = [0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];

/** One step along the ladder from the effective scale (also from Fit); out of Fit never zooms in, nor in out. */
function stepZoom(direction) {
  if (currentView === "board") {
    pauseFollow();
    return board.setZoom(direction > 0 ? stepZoomUp(boardZoom) : stepZoomDown(boardZoom));
  }
  const target = nextZoomLevel(effectiveZoomScale(), direction, ZOOM_STEPS);
  if (target !== undefined) setZoom(target);
}

for (const button of document.querySelectorAll(".zoom-step-button")) {
  button.addEventListener("click", () => stepZoom(button.dataset.zoomStep === "in" ? 1 : -1));
}

/** Flow/comment/inspect modes are mutually exclusive — picking one turns whichever other was active off. Clicking the active mode's button turns it off. */
function setMode(next) {
  // Compare against the RESULTING mode, not `next` — clicking the already-
  // active mode's own button passes `next === activeMode` too (that's how
  // it turns off), so gating on `next` alone would never clean up state
  // for a self-toggle-off, only for switching to a *different* mode.
  const resulting = activeMode === next ? "none" : next;
  if (activeMode === "inspect" && resulting !== "inspect") clearInspectFocus();
  // ADR-005 pause rule 1 — an open comment or inspect mode pauses follow.
  if (resulting === "comment" || resulting === "inspect") pauseFollow();
  activeMode = resulting;
  // Inspect mode and the Inspect panel are one thing: the panel is the mode's list.
  if (activeMode === "inspect") toolPanels.open("inspect");
  else if (toolPanels.isOpen("inspect")) toolPanels.closeOne("inspect", false);
  syncToolStates();
  syncCommentModes();
  applyActiveMode();
  board.setFlowMode(activeMode === "flow");
}

flowModeToggle.addEventListener("click", () => {
  // On the Board the Flow tool is the flow arrows, not the flow mode.
  if (currentView === "board") return setBoardEdges(!boardEdgesVisible);
  if (compare.isOn()) leaveCompare(); // flow mode navigates, and only Single navigates (CHR-738)
  setMode("flow");
});
commentModeToggle.addEventListener("click", () => setMode("comment"));
inspectModeToggle.addEventListener("click", () => setMode("inspect"));

/**
 * @returns {Promise<boolean>} false on a fetch error (network/5xx) — the
 *   `mockups` array is left untouched in that case (never reset to `[]`),
 *   since callers use "the selected mockup is missing from `mockups`" to
 *   mean "it was deleted"; a transient fetch error must never be misread
 *   as a deletion (see fetchMockups).
 */
async function loadMockups() {
  const result = await fetchMockups(activeProjectRoot);
  if (!result.ok) {
    console.error(result.message);
    return false;
  }
  mockups = result.mockups;
  refreshSidebar();
  return true;
}

/** Re-renders the mockup view from the already-loaded `mockups` array — callers that need fresher data call loadMockups() first (see handleChangeEvent/resyncCurrentProject). The request id is threaded into each variant's render fetch (not just checked once synchronously here, which would never actually catch anything) so a column whose fetch resolves after a NEWER loadCurrentMockup() call has already started renders nothing instead of writing a stale result. */
async function loadCurrentMockup() {
  if (!currentMockup) return;
  const requestId = ++mockupRequestId;
  const mockup = mockups.find((m) => m.name === currentMockup);
  if (!mockup) return; // vanished — the SSE mockup handler/resync fall back themselves
  const mockupName = currentMockup;
  const projectRoot = activeProjectRoot;
  // Re-rendering the open mockup (a file change) empties the pane, which would throw its scroll away: put it back once the frames are measured again.
  if (pendingMockupScroll === null && mockupColumns.length > 0) pendingMockupScroll = { left: mockupViewEl.scrollLeft, top: mockupViewEl.scrollTop };
  mockupFramesMeasured = new Set();
  for (const cleanup of mockupDocCleanups) cleanup();
  mockupDocCleanups = [];
  mockupColumns = renderMockupView(mockupViewEl, mockup, {
    fetchRenderFor: async (variantId) => {
      const result = await fetchMockupRender(mockupName, variantId, projectRoot);
      return requestId === mockupRequestId ? result : { ok: false, message: "stale mockup selection" };
    },
    onColumnMeasured: (variantId, settled) => {
      if (requestId !== mockupRequestId) return; // a frame of a render that was replaced since: it measures nothing of the current one
      if (settled) mockupFramesMeasured.add(variantId);
      updateMockupCanvas();
    },
    onSelect: selectMockupVariantOnCanvas,
    onFrameLoad: (variantId, iframe) => {
      commentCanvas.attachDoc(variantId, iframe.contentDocument);
      commentCanvas.layout();
      const doc = iframe.contentDocument;
      if (!doc) return;
      // The frame's own document takes part in the canvas: a drag, the wheel and Space inside it pan and zoom the canvas, and a plain press on it selects the variant (while a tool is on, a press belongs to the tool).
      const detach = mockupInput.attachDoc(doc, iframe);
      const onPress = () => {
        if (activeMode === "none") selectMockupVariantOnCanvas(variantId);
      };
      doc.addEventListener("click", onPress);
      doc.addEventListener("keydown", onShortcutKeydown);
      mockupDocCleanups.push(() => {
        detach();
        doc.removeEventListener("click", onPress);
        doc.removeEventListener("keydown", onShortcutKeydown);
      });
    },
  });
  // A rewrite may have dropped the selected variant: fall back to the first one.
  if (!mockup.variants.some((v) => v.id === currentMockupVariant)) currentMockupVariant = mockup.variants[0]?.id ?? null;
  markSelectedColumn(mockupColumns, currentMockupVariant);
  refreshSidebar();
  renderMockupChips(); // the new header's chips, from the threads already loaded
  updateMockupCanvas(); // initial pass — the frames start at their CSS default size, before any iframe has measured its variant
}

let designSystemRequestId = 0;
async function loadDesignSystem() {
  const requestId = ++designSystemRequestId;
  const data = await fetchDesignSystem(activeProjectRoot);
  if (requestId !== designSystemRequestId) return; // a newer load is in flight and will render (and cue) instead
  renderDesignSystem(designSystemViewEl, data);
  applyPendingDesignSystemCue();
}

/** Cues the pending component/pattern card once the view has re-rendered. A read cues once; a write stays armed until its grace expires, so the `change` re-render right behind it re-applies the cue. */
function applyPendingDesignSystemCue() {
  const pending = pendingDesignSystemCue;
  if (!pending) return;
  if (pending.kind === "read" || Date.now() > pending.expires) pendingDesignSystemCue = null;
  if (Date.now() > pending.expires) return; // expired: a later re-render must not pull the view back to an old card
  if (currentView !== "design-system") return;
  cueDesignSystemEntry(pending.target, pending.kind);
}

/** Builds the board from scratch — screens + flows. Only called once, lazily; SSE handlers keep it in sync afterward (see connectEvents below). */
async function loadBoard() {
  // Captured up front and re-checked after the await (CHR-651, same pattern
  // as loadBoardState) — a project switch landing mid-fetch would otherwise
  // pair the NEW project's screens/root with the OLD project's flows below.
  const project = activeProjectRoot;
  const flows = await fetchFlows(project);
  if (project !== activeProjectRoot) return;
  // CHR-624: the board's tile set is filter matches ∪ pinned, not every
  // screen — renderBoardStatus() (called by refreshSidebar, which every
  // caller of loadBoard already runs first) recomputes the identical
  // visibility, but board.setScreens also needs the pin/outside-filter
  // classification per tile, not just the counts renderBoardStatus keeps.
  const visibility = computeBoardVisibility(screens, screenFilter, pinnedScreens);
  const commentsLoaded = loadBoardComments(); // one request, in parallel with the tiles' renders
  await board.setScreens(visibility.visibleNames, flows, project, {
    pinned: visibility.pinnedNames,
    outsideFilter: visibility.outsideFilterNames,
    filter: screenFilter,
    screens,
    expanded: expandedClusters,
    clusters: boardClustersOn,
    viewports: screenViewports,
  });
  boardBuilt = true;
  await commentsLoaded;
  boardComments.layout(); // the tiles' documents are loading: measure what is there now
}

// Whether the previous applyMainVisibility() showed compare — leaving it re-fits the screen canvas, which was measured while hidden.
let wasComparing = false;

/**
 * Reconciles every hidden-toggle in #main and the toolbar for the current
 * view + mockup selection. The mockup view only ever shows within the
 * "screens" tab, replacing the canvas — everything canvas-specific (zoom
 * controls, inspector, warning badge, flow/comment/inspect toggles) goes
 * with it, since none of those apply to a mockup comparison.
 * @returns {boolean} whether the mockup view is the one now showing — callers
 *   (setView) use this to decide whether an active mode needs turning off.
 */
function applyMainVisibility() {
  const showMockup = currentView === "screens" && currentMockup !== null;
  const comparing = compare.isOn() && currentView === "screens" && !showMockup;
  screensViewEl.hidden = currentView !== "screens" || showMockup;
  screensStageEl.hidden = comparing;
  compareViewEl.hidden = !comparing;
  mockupViewEl.hidden = !showMockup;
  designSystemViewEl.hidden = currentView !== "design-system";
  boardViewEl.hidden = currentView !== "board";
  usecasesViewEl.hidden = currentView !== "usecases";
  analysisViewEl.hidden = currentView !== "analysis";
  // The Use Cases and Analysis tabs bring their own list panel: the Screens card makes way for it.
  sidebarScreensEl.hidden = currentView === "usecases" || currentView === "analysis";
  // The shell lays the canvas and the full-height views out per view and per compare state (style.css).
  appEl.dataset.shellView = currentView;
  appEl.dataset.comparing = String(comparing);
  // The zoom group stays visible over the mockup view too — it
  // scales the whole comparison row instead of the screen canvas.
  canvasControlsEl.hidden = (currentView !== "screens" && currentView !== "board" && currentView !== "usecases") || comparing; // compare has its own zoom in its chip row; Use Cases hides it again in syncZoomUI while no flow shows
  warningBadge.hidden = currentView !== "screens" || showMockup || warningCount === 0;
  // The side tool bar: which tools apply here (comment/inspect have no board counterpart, none of the modes a mockup's, Compare its own set).
  toolPanels.setComparing(comparing); // Compare's Differences show in the right column until a tool panel takes its place
  syncToolStates();
  syncPanelContext();
  // The comment layer and its banner belong to the single-screen canvas and the mockup columns.
  commentCanvas.setLayerHidden(currentView !== "screens" || comparing || (showMockup ? false : !currentScreen));
  if (comparing || (currentView !== "screens" && currentView !== "board" && currentView !== "usecases")) zoomPill?.close();
  syncZoomUI();
  if (showMockup) updateMockupCanvas();
  if (comparing) {
    compare.show(); // renders held back while another tab was showing
    compare.relayout();
  }
  else if (wasComparing && currentView === "screens" && !showMockup) updateCanvas(); // the canvas was measured while hidden
  wasComparing = comparing;
  syncAgentPresence(); // the avatars belong to the view that shows
  return showMockup;
}

function setView(view) {
  if (view !== currentView) zoomPill?.close(); // the menu belongs to the zoom it was opened for
  const wasBoard = currentView === "board";
  if (view !== currentView) branchUi?.viewChanged();
  currentView = view;
  writeStringPref(prefsStorage, "artisign.view", view);
  for (const tab of viewTabs) tab.setAttribute("aria-pressed", String(tab.dataset.view === view));
  const showMockup = applyMainVisibility();
  refreshSidebar(); // the Board's card lists and counts the screens its own way
  // Flow mode has no mockup-view counterpart either, but (unlike comment/
  // inspect) it's still armable from the Board tab — entering the mockup
  // state with it already on would otherwise leave it stuck active behind
  // a now-disabled toggle. Same self-toggle-off path as its own button.
  if (showMockup && activeMode === "flow") setMode("flow");
  // Comment and inspect mode carry over to the Board (CHR-1295, CHR-1296); the Design System has no counterpart to either.
  if (view === "design-system" && activeMode === "comment") setMode("comment");
  // The Inspect panel lists the Screens view's open screen or, on the Board, the inspected tile's screen: nothing carries over either way.
  if (wasBoard !== (view === "board")) {
    boardInspectScreen = null;
    clearInspectFocus();
    void loadInspectorEntries();
    refreshInspectorVariant();
    syncPanelContext();
  }
  syncCommentModes();
  if (toolPanels.isShown("comments")) renderCommentsList();
  // The Flow tool is the flow arrows on the Board: the flow mode does not come along.
  if (view === "board" && activeMode === "flow") setMode("flow");
  // None of the three modes has a Use Cases or Design System counterpart either (their tools are greyed out there): leaving them also closes inspect's panel.
  if ((view === "usecases" && activeMode !== "none" && activeMode !== "comment") || ((view === "design-system" || view === "analysis") && activeMode !== "none")) setMode(activeMode);
  if (view === "design-system") loadDesignSystem();
  if (view === "usecases") useCases.show();
  else useCases.hide();
  if (view !== "usecases") renderCommentCount(latestComments.threads); // the badge follows the view it was left for
  useCaseComments.setHidden(view !== "usecases"); // the layer and its banner belong to the Use Cases views
  if (view === "usecases") {
    void loadUseCaseComments();
    syncUseCaseCommentsView();
  } else useCaseComments.canvas.dismiss();
  if (view === "analysis") void analysis.show();
  else {
    clearTimeout(analysisRefreshTimer);
    analysis.hide();
  }
  if (view === "usecases" || view === "analysis") syncRoute({ replace: true });
  else clearRoute();
  if (view === "screens") updateScreenUseCases(); // the reverse entry may have use cases to show now
  if (view === "board") commentCanvas.dismiss(); // the Screens popover must not stay open (and take Esc) behind the Board
  if (view !== "board") {
    // A list or popover must not outlive the board (its Esc handling is the board's).
    boardComments.close();
    boardCanvas.dismiss();
  }
  if (view === "board" && !boardBuilt) loadBoard();
  // CHR-623 review finding 5: an already-built board was `hidden` (clientWidth
  // 0) while another tab showed, so any relayout that ran while hidden used
  // a zero-viewport computeBoardColumns and would otherwise stay wrong until
  // the next scheduleRelayout trigger fires — relayout immediately instead
  // of waiting on that.
  if (view === "board" && boardBuilt) board.relayout();
  // A sidebar toggle while another view was active runs against a
  // display:none canvas (clientWidth 0) — re-fit now that it's visible
  // again, in case its available width changed while we were away.
  canvasInsets = null;
  if (view === "screens" && currentMockup === null) updateCanvas();
  else if (view === "screens") updateMockupCanvas();
}

/**
 * CHR-1327: the Use Cases view is in the URL (`#/usecases`, `#/usecases/personas`, `#/usecases/world`, `#/usecases/data-objects`), so a reload or a shared link opens it.
 * @param {{ replace?: boolean }} [opts] `replace`: a view change of the tabs above, not a step of its own in the history
 */
function syncRoute({ replace = false } = {}) {
  const next = currentView === "analysis" ? analysisRouteFor(analysis.view(), analysis.filters()) : routeFor(useCases.section());
  if (location.hash === next) return;
  history[replace ? "replaceState" : "pushState"](null, "", location.pathname + location.search + next);
}

/** Leaving the Use Cases or Analysis tab takes its route out of the URL. */
function clearRoute() {
  if (sectionFromRoute(location.hash) === null && analysisFromRoute(location.hash) === null) return;
  history.replaceState(null, "", location.pathname + location.search);
}

// Back and forward between the Use Cases views. An entry that is not a Use Cases route (the one a tab switch replaced) leaves the tab where it is and writes its own route back into the URL, so the address always names what is on screen.
window.addEventListener("popstate", () => {
  const analysisRoute = analysisFromRoute(location.hash);
  if (analysisRoute !== null) {
    if (currentView !== "analysis") pauseFollow();
    analysis.setView(analysisRoute.view, analysisRoute.filters);
    if (currentView !== "analysis") setView("analysis");
    else void analysis.refresh(); // a view that loads or is drawn on refresh() only would otherwise stay as it was left
    return;
  }
  const section = sectionFromRoute(location.hash);
  if (section === null) {
    if (currentView === "usecases" || currentView === "analysis") syncRoute({ replace: true });
    return;
  }
  if (currentView !== "usecases") pauseFollow(); // ADR-005 pause rule 1: a human navigation, like a tab click
  useCases.setSection(section, { focus: false });
  if (currentView !== "usecases") setView("usecases");
});

for (const tab of viewTabs) {
  tab.addEventListener("click", () => {
    pauseFollow(); // ADR-005 pause rule 1 — a manual tab switch is human navigation, unlike handleBoardStateEvent's own agent-triggered setView("board")
    setView(tab.dataset.view);
  });
}

// --- Keyboard shortcuts (CHR-916) -------------------------------------------
// One keydown handler. shortcuts.js decides WHAT a key means (mapping, modifier / typing / IME / overlay guards); this only runs the matching action, through the control the click would use, so a disabled or hidden control makes the key a no-op. The handler listens on the top document and on each screen frame's document (same-origin srcdoc, re-attached on every load), so keys keep working once focus is inside the screen; the typing guard then looks at the frame's own target, so inputs in a user screen keep their keys. Inspect mode's own in-frame Escape (deselect) runs first (capture) and marks the event handled.

const shortcutsDialog = createShortcutsDialog({
  dialogEl: document.getElementById("shortcuts-dialog"),
  gridEl: document.getElementById("shortcuts-columns"),
  closeEl: document.getElementById("shortcuts-close"),
  mac: macPlatform,
  fallbackFocusEl: projectButton,
});
const mcpDialog = createMcpDialog({
  dialogEl: document.getElementById("mcp-dialog"),
  commandEl: document.getElementById("mcp-command"),
  clientsEl: document.getElementById("mcp-clients"),
  summaryEl: document.getElementById("mcp-summary"),
  closeEl: document.getElementById("mcp-close"),
  doneEl: document.getElementById("mcp-done"),
  fallbackFocusEl: projectButton,
});
const whatsNewDialog = createWhatsNewDialog({
  dialogEl: document.getElementById("whats-new-dialog"),
  bodyEl: document.getElementById("whats-new-body"),
  summaryEl: document.getElementById("whats-new-summary"),
  closeEl: document.getElementById("whats-new-close"),
  doneEl: document.getElementById("whats-new-done"),
  fallbackFocusEl: projectButton,
});

/** Every released section, from the settings menu (CHR-928). */
async function openWhatsNew() {
  const notes = await fetchWhatsNew();
  if (notes) whatsNewDialog.show(notes.releases, { running: notes.version });
}

/** Once after an update: the releases since the last seen version; closing records the running one. Nothing stored yet → only record it (CHR-928). */
async function showWhatsNewAfterUpdate() {
  const about = await fetchAbout();
  if (!about) return;
  const seen = readStringPref(prefsStorage, WHATS_NEW_SEEN_KEY, null);
  const action = whatsNewAction(seen, about.version);
  if (action === "none") return;
  const record = () => writeStringPref(prefsStorage, WHATS_NEW_SEEN_KEY, about.version);
  if (action === "record") {
    record();
    return;
  }
  // The server reads `since` as plain x.y.z; a stored prerelease is compared by its release part.
  const notes = await fetchWhatsNew(seen?.split("-")[0]);
  if (!notes) return; // a failed request leaves the version unseen, so the next start tries again
  if (notes.releases.length === 0) {
    record();
    return;
  }
  whatsNewDialog.show(notes.releases, { running: notes.version, onClose: record });
}

const settingsMenu = createSettingsMenu({
  controlsEl: document.getElementById("settings-controls"),
  triggerEl: document.getElementById("settings-trigger"),
  menuEl: document.getElementById("settings-menu"),
  getTheme: () => themePref,
  setTheme: setThemePref,
  // Each setter is the one the control of the same name already uses, so that control follows the menu (CHR-926).
  toggles: {
    follow: {
      get: () => followState.enabled,
      set: (on) => {
        if (on !== followState.enabled) applyFollowToggleAction(followToggleClickAction(followState));
      },
    },
    clusters: { get: () => boardClustersOn, set: setBoardClusters },
    edges: { get: () => boardEdgesVisible, set: setBoardEdges },
    "sidebar-tags": { get: () => showSidebarTags, set: setSidebarTags },
    "comment-colours": { get: () => commentColoursOn, set: setCommentColours },
  },
  onOpenMcp: () => mcpDialog.show(),
  onOpen: refreshAbout,
  onOpenWhatsNew: () => void openWhatsNew(),
});

// CHR-927 — the daemon checks for a newer release once a day; this tab reads the result at boot and hourly (a version found later, or a notice dismissed yesterday, shows up without a reload).
const updateNotice = createUpdateNotice({
  toastEl: document.getElementById("update-toast"),
  titleEl: document.getElementById("update-toast-title"),
  commandEl: document.getElementById("update-toast-command"),
  closeEl: document.getElementById("update-toast-close"),
  liveEl: document.getElementById("update-live"),
  storage: prefsStorage,
  fallbackFocusEl: document.getElementById("settings-trigger"),
});
const ABOUT_REFRESH_MS = 60 * 60 * 1000;

/** Re-reads /api/about and shows it in the update notice and the About group of the settings menu; a failed read keeps what is shown. The dismissal day is read from the daemon too, so a notice closed in another tab or browser goes away here at the next read. */
async function refreshAbout() {
  const [about, settings] = await Promise.all([fetchAbout(), fetchSettings()]);
  if (settings) prefsStorage.setFromDaemon(UPDATE_DISMISSED_KEY, settings.prefs[UPDATE_DISMISSED_KEY] ?? null);
  if (!about) return;
  updateNotice.render(about);
  settingsMenu.renderAbout(about);
}

void refreshAbout();
setInterval(refreshAbout, ABOUT_REFRESH_MS);
const topbarEl = document.getElementById("topbar");

/** Clicks `el` unless it is disabled or sits inside a hidden container; true when it acted. */
function pressControl(el) {
  if (!el || el.disabled || el.getAttribute("aria-disabled") === "true" || el.closest("[hidden]")) return false;
  el.click();
  return true;
}

/** The open menu / dialog / popover, if any — while one is open only its own keys act. */
function openOverlay() {
  // Any open modal: the shortcut list, the MCP and What's New dialogs, the project dialogs, the Use Cases forms.
  if (document.querySelector("dialog.float-dialog[open], dialog.uc-dialog[open]")) return "other";
  if (workspaceView.isMenuOpen()) return "other";
  if (zoomPill?.isOpen()) return "zoom-menu";
  // A native popover menu (the Use Cases filter and sort menus) is open or not by :popover-open, never by `hidden`.
  if (settingsMenu.isOpen()) return "other";
  const menus = [...document.querySelectorAll(".chrome-menu")];
  return menus.some((menu) => (menu.hasAttribute("popover") ? isPopoverOpen(menu) : !menu.hidden)) ? "other" : null;
}

/** The control a shortcut id belongs to: the element carrying `data-shortcut-id`, or the button a menu hint sits in. */
function controlFor(id) {
  const carriers = [...document.querySelectorAll(`[data-shortcut-id="${id}"]`)];
  const control = carriers.find((el) => !el.classList.contains("chrome-menu-hint"));
  return control ?? carriers[0]?.closest("button") ?? null;
}

/** Still available with no project open: the workspace and its search, the theme and the reference. */
const NO_PROJECT_SHORTCUTS = new Set(["workspace", "filter", "theme", "help"]);
/** While the workspace covers the project, only these act (Escape is the workspace's own). */
const WORKSPACE_SHORTCUTS = new Set(["workspace", "filter", "theme", "help"]);

/** The Agent bar shows in every view but the Design System, which carries Follow and the Live chip in the top bar. */
function agentBarShown() {
  return currentView !== "design-system";
}

/** @param {string} id a SHORTCUTS id (shortcuts.js) */
function runShortcut(id) {
  const def = shortcutById(id);
  if (def?.target) return pressControl([...viewTabs].find((tab) => tab.dataset.view === def.target));
  if (def?.zoom !== undefined) {
    // The zoom controls themselves must be showing; the level goes straight to the setter (the preset button's click would also move focus to the trigger).
    if (canvasControlsEl.hidden) return false;
    const menuWasOpen = zoomPill.isOpen();
    setZoom(def.zoom);
    zoomPill.close();
    if (menuWasOpen) zoomTrigger.focus(); // as the preset button's click does; a key with the menu closed leaves focus alone
    return true;
  }
  switch (id) {
    case "theme":
      setThemePref(nextThemePref(themePref));
      settingsMenu.sync();
      return true;
    case "follow":
      // A paused follow has no switch on screen (Resume stands in its place): the key still turns follow off.
      if (followState.paused) applyFollowToggleAction(followToggleClickAction(followState));
      else if (!pressControl(document.getElementById(agentBarShown() ? "follow-label" : "topbar-follow-label"))) return false;
      return true;
    case "follow-resume": return followState.paused && pressControl(document.getElementById(agentBarShown() ? "follow-resume" : "topbar-follow-resume"));
    case "panel-agent": return agentBarShown() && pressControl(document.getElementById("agent-bar-fold")); // no Agent bar in the Design System view: nothing to fold, nothing to store
    case "zoom-in":
    case "zoom-out":
      if (canvasControlsEl.hidden) return false;
      stepZoom(id === "zoom-in" ? 1 : -1);
      return true;
    case "filter":
      if (workspaceView.isShown()) return workspaceView.focusSearch(); // the same key finds a branch
      if (topbarEl.classList.contains("is-empty")) return false;
      if (currentView === "usecases") return useCases.focusSearch(); // the same key searches the use cases
      if (currentView === "analysis") return analysis.focusSearch(); // and the findings; a view without a search takes no key
      if (navTab === "changed") pickNavTab("screens"); // the find field is with the screens
      if (sidebarScreensEl.dataset.collapsed === "true") pressControl(sidebarScreensCollapseBtn);
      screenFilterInput.focus();
      screenFilterInput.select();
      return true;
    case "help":
      shortcutsDialog.show();
      return true;
    case "leave":
      // The comment layer's Escape first cancels a re-anchor pick or closes the popover; the next one leaves comment mode.
      if ((currentView === "board" ? boardCanvas : currentView === "usecases" ? useCaseComments.canvas : commentCanvas).handleEscape()) return true;
      // Inspect mode's Escape first clears the focused element, the next one leaves the mode.
      if (activeMode === "inspect" && inspectorPanel.getFocusedDomId()) clearInspectFocus();
      else if (activeMode !== "none") setMode(activeMode);
      else if (!toolPanels.close(true)) return false; // then the Notes or Comments panel
      return true;
    default:
      // Everything else is "click its control": modes, status bar, follow, panels, the workspace and branch buttons, the Board toolbar.
      return pressControl(controlFor(id));
  }
}

function onShortcutKeydown(evt) {
  // An Escape (or any key) that an overlay's own handler consumed is spent.
  if (evt.defaultPrevented) return;
  const overlay = openOverlay();
  // Inspect mode with a focused element: Escape in a text field still clears that focus (it never leaves the mode, nor touches the comment compose).
  if (evt.key === "Escape" && !overlay && activeMode === "inspect" && inspectorPanel.getFocusedDomId() && isTypingTarget(evt.target) && !evt.isComposing && evt.keyCode !== 229) {
    clearInspectFocus();
    return;
  }
  // Escape pressed inside the screen frame while a top-document overlay is open: the overlay's own Escape handlers listen on the top document, so hand the key over to them. It closes that overlay and nothing else.
  if (evt.key === "Escape" && overlay && evt.target?.ownerDocument && evt.target.ownerDocument !== document) {
    evt.preventDefault();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return;
  }
  const id = resolveShortcut(evt, { view: currentView, overlay, mac: macPlatform });
  if (!id) return;
  if (topbarEl.classList.contains("is-empty") && !NO_PROJECT_SHORTCUTS.has(id)) return;
  if (workspaceView.isShown() && !WORKSPACE_SHORTCUTS.has(id)) return;
  if (runShortcut(id) && id !== "leave") evt.preventDefault();
}

document.addEventListener("keydown", onShortcutKeydown);

/** A press inside the screen frame never reaches the top document, where the open menus and popovers listen for "outside" clicks: replay it on the body so they close like for any outside click. Dialogs are modal and stay. */
function closeOverlaysOnFramePress(evt) {
  const overlay = openOverlay();
  if (!overlay || document.querySelector("dialog.float-dialog[open]")) return; // dialogs are modal and stay
  // A native popover's light dismiss never sees a press inside the frame's document.
  if (overlay === "zoom-menu") zoomPill.close();
  settingsMenu.close();
  document.body.dispatchEvent(new (evt.type === "click" ? MouseEvent : Event)(evt.type, { bubbles: true }));
}

/**
 * Boots the whole preview: loads the daemon's project registry state first
 * (works even with zero projects open — see server.ts), shows the empty
 * state or the normal screen/board/design-system UI accordingly, and opens
 * the single /events connection everything else reacts to.
 */
async function boot() {
  void showWhatsNewAfterUpdate(); // project-independent; started first so a What's New opened from the menu cannot beat it
  const state = await fetchProjects();
  activeProjectRoot = state.active;
  renderProjects(state);
  reconnectSse(activeProjectRoot ?? undefined);
  if (activeProjectRoot) {
    await bootScreens();
    const allowedViews = [...viewTabs].map((tab) => tab.dataset.view);
    // A Use Cases route in the URL (a reload on a view, a shared link) wins over the last viewed tab.
    const routed = sectionFromRoute(location.hash);
    if (routed !== null) useCases.setSection(routed, { focus: false });
    const analysisRoute = analysisFromRoute(location.hash);
    if (analysisRoute !== null) analysis.setView(analysisRoute.view, analysisRoute.filters);
    const persistedView = routed !== null ? "usecases" : analysisRoute !== null ? "analysis" : parseEnumPref(readStringPref(prefsStorage, "artisign.view", null), allowedViews, currentView);
    if (persistedView !== currentView) setView(persistedView);
    restoreCompare();
    branchUi.booted();
  }
}

boot();
