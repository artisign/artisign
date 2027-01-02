// Live reload: subscribes to /events and dispatches each change event to a
// handler. Heartbeat/comment lines (anything not starting with "data: ")
// are ignored by EventSource itself — it only fires onmessage for the
// `data:` field. Also carries project lifecycle events — daemon-wide,
// broadcast to every connected client regardless of which project (or none)
// it resolved to.
//
// CHR-1623: each page holds one of the browser's six connections per host here. A hidden page gives it back
// when other pages need it (live-pages.js) and takes a new one on return, which resyncs like after a drop.

import { sharePages } from "./live-pages.js";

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
 *   onResume?: () => void, // once each time a released page connects again: lifecycle events were missed
 * }} options
 *   A release on purpose (hidden page making room, page left) never calls `onDisconnect`.
 * @returns {{ close: () => void }} `close()` ends the connection and its page listeners
 */
export function connectEvents({ project, onChange, onLifecycle, onBoardState, onActivity, onAgents, onOpen, onDisconnect, onResume }) {
  const url = project ? `/events?project=${encodeURIComponent(project)}` : "/events";
  let source = null; // null while released
  let hasOpenedBefore = false;
  let released = false; // from then on every connect is a return: its first open resyncs, as after a drop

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

  const release = () => {
    if (!source) return;
    pages.leave();
    source.close();
    source = null;
    released = true;
  };
  const pages = sharePages(release);

  const connect = () => {
    if (source) return;
    pages.join(); // announced before the connection is opened, so that another page can make room
    source = new EventSource(url);
    source.onopen = () => {
      onOpen?.(hasOpenedBefore);
      hasOpenedBefore = true;
    };
    source.onerror = () => onDisconnect?.();
    source.onmessage = dispatch;
    if (released) {
      hasOpenedBefore = true;
      onResume?.();
    }
  };

  const onVisibilityChange = () => {
    if (source) pages.turned();
    else if (document.visibilityState !== "hidden") connect();
  };
  // Leaving the page: a page kept in the back/forward cache must not hold a connection.
  const onPageShow = (evt) => {
    if (evt.persisted) connect();
  };

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", release);
  window.addEventListener("pageshow", onPageShow);
  connect();

  return {
    close() {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", release);
      window.removeEventListener("pageshow", onPageShow);
      release();
      pages.close();
    },
  };
}
