// Live reload: subscribes to /events and dispatches each change event to a
// handler. Heartbeat/comment lines (anything not starting with "data: ")
// are ignored by EventSource itself — it only fires onmessage for the
// `data:` field. Also carries project lifecycle events — daemon-wide,
// broadcast to every connected client regardless of which project (or none)
// it resolved to.
//
// CHR-1623: the browser allows six connections per host, and each tab holds one here. So a tab that
// is hidden gives its connection back and takes a new one on return (which resyncs like after a drop).

/** How long a tab has to be hidden before its connection is released. */
const RELEASE_AFTER_HIDDEN_MS = 5000;

/**
 * @param {{
 *   project?: string, // the project root currently displayed, so the server resolves
 *     the right project's change stream (falls back to the daemon's active project when omitted)
 *   onChange: (event: { type: "change", kind: string, name: string }) => void,
 *   onLifecycle?: (event: { type: "project-switched" | "project-opened" | "project-closed", root: string }) => void,
 *   onBoardState?: (event: { type: "board_state", filter: string | null, pinned: string[], source: "agent" | "human" }) => void,
 *     // CHR-624/ADR-005 — the Board's shared filter/pinned state changed, from EITHER door
 *     // (POST /api/tools/set_board_state, i.e. this browser or another tab, or an MCP agent's
 *     // set_board_state). No event for a no-op patch or a pure read. `source` distinguishes
 *     // "agent" (CHR-625's tab-switch/banner, not this ticket) from "human" — always re-render
 *     // from the event regardless of which; there's no cheaper way to tell "another tab" apart
 *     // from "this one, echoed back", and trying to suppress the echo isn't worth the complexity.
 *   onActivity?: (event: { type: "activity", tool: string, kind: "read" | "write", target: object | null, nodes: string[], ok: boolean, at: number }) => void,
 *     // CHR-630/CHR-631/ADR-005 — one per MCP tool call (src/mcp/activity.ts), regardless of
 *     // follow mode's own on/off/paused state — the activity feed fills even while follow is
 *     // off; only navigation/highlighting is gated on follow state, and that gating lives in
 *     // the caller (app.js), not here.
 *   onAgents?: (event: { type: "agents", agents: object[] }) => void,
 *     // CHR-1453/ADR-016 §6 — the daemon-level agent presence: a FULL snapshot (without `active`) whenever
 *     // something changed, at most once a second, on every connection whether or not a project is open.
 *     // Only changes are sent: the first state and every resync after a drop come from `list_repos.agents`.
 *   onOpen?: (isReconnect: boolean) => void, // fires on every successful (re)connect;
 *     `isReconnect` is false for the very first connect and true for every one after a drop, so
 *     the caller can resync state it may have missed while disconnected (EventSource itself only
 *     replays messages sent after it re-opens, never the gap)
 *   onDisconnect?: () => void,
 * }} options
 *   A release on purpose (hidden tab, page left) never calls `onDisconnect`.
 * @returns {{ close: () => void }} `close()` ends the connection, its timer and its page listeners
 */
export function connectEvents({ project, onChange, onLifecycle, onBoardState, onActivity, onAgents, onOpen, onDisconnect }) {
  const url = project ? `/events?project=${encodeURIComponent(project)}` : "/events";
  let source = null; // null while released
  let releaseTimer = null;
  let hasOpenedBefore = false; // across releases: the first open after one resyncs, as after a drop

  const dispatch = (evt) => {
    try {
      const parsed = JSON.parse(evt.data);
      if (parsed.type === "change") onChange(parsed);
      else if (parsed.type === "board_state") onBoardState?.(parsed);
      else if (parsed.type === "activity") onActivity?.(parsed);
      else if (parsed.type === "agents") onAgents?.(parsed);
      else if (
        parsed.type === "project-switched" ||
        parsed.type === "project-opened" ||
        parsed.type === "project-closed"
      )
        onLifecycle?.(parsed);
    } catch {
      // Non-JSON messages (e.g. the initial ":ok" comment) never reach
      // onmessage, but ignore anything unparseable defensively.
    }
  };

  const connect = () => {
    if (source) return;
    source = new EventSource(url);
    source.onopen = () => {
      onOpen?.(hasOpenedBefore);
      hasOpenedBefore = true;
    };
    source.onerror = () => onDisconnect?.();
    source.onmessage = dispatch;
  };

  const keep = () => {
    clearTimeout(releaseTimer);
    releaseTimer = null;
  };
  const release = () => {
    keep();
    source?.close();
    source = null;
  };
  const releaseWhileHidden = () => {
    if (document.visibilityState === "hidden")
      releaseTimer ??= setTimeout(release, RELEASE_AFTER_HIDDEN_MS);
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") return releaseWhileHidden();
    keep();
    connect();
  };
  // Leaving the page: a page kept in the back/forward cache must not hold a connection.
  const onPageShow = (evt) => {
    if (!evt.persisted) return;
    connect();
    releaseWhileHidden();
  };

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", release);
  window.addEventListener("pageshow", onPageShow);
  connect();
  releaseWhileHidden();

  return {
    close() {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", release);
      window.removeEventListener("pageshow", onPageShow);
      release();
    },
  };
}
