// CHR-1268 — which tools of the side tool bar apply where. A tool that is meant for the current view but cannot act right now is greyed out (`aria-disabled`, still focusable) and its hint says why. A tool that has no function in the view at all is hidden (CHR-1283: `views`). Pure: app.js hands in the view state and applies the answer.

/**
 * The tool bar's config (CHR-1283, CHR-1288), in display order. `group: "canvas"` is for tools that act on the elements of the canvas (the top section), `group: "panel"` for tools that open a panel or switch what a panel shows, `group: "section"` for the tools of the current tab's own section, at the bottom after a separator (CHR-1327: Coverage on Use Cases; the Use Cases views are no tools, they live in the view switch under the view tabs); a divider sits between the groups. `views` lists the views a tool shows in; without it the tool shows everywhere (greyed where it cannot act). A new tool goes into one of the two groups by the same rule.
 * @typedef {"comment" | "inspect" | "flow" | "clusters" | "collapseAll" | "notes" | "comments" | "showResolved" | "coverage"} ToolKey
 * @type {readonly { key: ToolKey, group: "canvas" | "panel" | "section", views?: readonly string[] }[]}
 */
export const TOOLS = [
  { key: "comment", group: "canvas" },
  { key: "inspect", group: "canvas" },
  { key: "flow", group: "canvas" },
  { key: "clusters", group: "canvas", views: ["board"] },
  { key: "collapseAll", group: "canvas", views: ["board"] },
  { key: "notes", group: "panel" },
  { key: "comments", group: "panel" },
  { key: "showResolved", group: "panel", views: ["screens", "board"] },
  { key: "coverage", group: "section" },
];

/**
 * Whether a tool shows in a view; a hidden tool takes no space and no key.
 * @param {ToolKey} key
 * @param {string} view "screens" | "board" | "design-system" | "usecases"
 */
export function toolShown(key, view) {
  const tool = TOOLS.find((t) => t.key === key);
  return tool !== undefined && (tool.views === undefined || tool.views.includes(view));
}

/**
 * @typedef {{ disabled: boolean, reason: string, name?: string, hint?: string }} ToolState `name` replaces the tool's accessible name and `hint` its tooltip text, for the tools whose words the design spells out (the Board's).
 * @typedef {{ commentsOn: boolean, tileCount: number, openCount: number, edgesOn: boolean, clustersOn: boolean, anyExpanded: boolean }} BoardToolView `commentsOn`: the tile pins are on; `tileCount`: screens on the board; `openCount`: open threads on them; `edgesOn`: flow arrows; `anyExpanded`: a cluster is expanded
 */

const OK = { disabled: false, reason: "" };
const no = (reason, hint) => (hint === undefined ? { disabled: true, reason } : { disabled: true, reason, name: reason, hint });

/** The Board's tools, in the design's words (`board-view*`, `board-comments*`): which apply, and what each says. */
function boardToolStates({ tileCount, openCount, clustersOn, anyExpanded }) {
  const nothing = "Nothing on the board";
  const unavailable = (tool) => no(`${tool}, not available on the Board`, `${tool}, not available on the Board`);
  const empty = tileCount === 0;
  return {
    // CHR-1295, CHR-1296: both act on the tiles' elements, so they need a tile.
    comment: empty ? no("Comment, nothing on the board", nothing) : OK,
    inspect: empty ? no("Inspect, nothing on the board", nothing) : OK,
    notes: unavailable("Notes"),
    comments: empty
      ? no("Comments, nothing on the board", nothing)
      : { ...OK, name: openCount === 0 ? "Comments" : `Comments, ${openCount} open` },
    // The toggle is a switch on its own: on or off whatever the data (CHR-1292). Its tooltip (state and count) is app.js's.
    showResolved: { ...OK, name: "Show resolved comments" },
    flow: { ...OK, name: "Flow arrows" },
    clusters: { ...OK, name: "Clusters" },
    collapseAll: empty
      ? no("Collapse all clusters, nothing on the board", nothing)
      : !clustersOn
        ? no("Collapse all clusters, clusters are off", "Clusters are off")
        : !anyExpanded
          ? no("Collapse all clusters, all are collapsed", "All clusters are collapsed")
          : { ...OK, name: "Collapse all clusters" },
  };
}

/**
 * CHR-1311: Coverage is the Use Cases view's panel (the matrix of the open case); everywhere else it is greyed out with the design's words.
 * @param {{ view: string, coverageAvailable?: boolean }} where `coverageAvailable`: a use case is open in the storyboard
 * @returns {ToolState}
 */
function coverageToolState({ view, coverageAvailable = false }) {
  if (view !== "usecases") return no("Coverage, only on Use Cases", "Coverage, only on Use Cases");
  return coverageAvailable ? OK : no("Coverage, open a use case first", "Coverage, open a use case first");
}

/**
 * @param {{ view: string, showMockup: boolean, comparing: boolean, hasScreen: boolean, board?: BoardToolView, coverageAvailable?: boolean }} where `showMockup`: a mockup shows in the Screens view; `comparing`: Compare is on; `hasScreen`: a screen is open; `board`: the Board's state (only read there); `coverageAvailable`: a use case is open in the storyboard (only read in Use Cases)
 * @returns {Record<"comment" | "inspect" | "notes" | "comments" | "flow" | "coverage", ToolState> & Partial<Record<"showResolved" | "clusters" | "collapseAll", ToolState>>}
 */
export function toolStates(where) {
  return { ...viewToolStates(where), coverage: coverageToolState(where) };
}

function viewToolStates({ view, showMockup, comparing, hasScreen, board }) {
  if (view === "analysis") {
    // CHR-1226: none of the canvas or panel tools has a counterpart in the Analysis views.
    const off = (tool) => no(`${tool}, not available on Analysis`, `${tool}, not available on Analysis`);
    return { comment: off("Comment"), inspect: off("Inspect"), notes: off("Notes"), comments: off("Comments"), flow: off("Flow arrows") };
  }
  if (view === "usecases") {
    // CHR-1328: the cards of the four Use Cases views take comments; the other tools have no counterpart there.
    const reason = "Not available in this view";
    return { comment: OK, inspect: no(reason), notes: no(reason), comments: OK, flow: no(reason) };
  }
  if (view === "design-system") {
    const reason = "Not available in this view";
    return { comment: no(reason), inspect: no(reason), notes: no(reason), comments: no(reason), flow: no(reason) };
  }
  if (view === "board") return boardToolStates(board ?? { commentsOn: false, tileCount: 0, openCount: 0, edgesOn: true, clustersOn: true, anyExpanded: false });
  if (showMockup) {
    const reason = "Not available for mockups";
    return { comment: OK, inspect: no(reason), notes: no(reason), comments: OK, flow: no(reason), showResolved: OK };
  }
  if (comparing) {
    const reason = "Not available while comparing variants";
    return { comment: no(reason), inspect: no(reason), notes: OK, comments: no(reason), flow: OK, showResolved: no(reason) };
  }
  if (!hasScreen) {
    const reason = "No screen is open";
    return { comment: no(reason), inspect: no(reason), notes: no(reason), comments: no(reason), flow: no(reason), showResolved: no(reason) };
  }
  return { comment: OK, inspect: OK, notes: OK, comments: OK, flow: OK, showResolved: OK };
}
