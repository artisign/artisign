// CHR-1623: the browser allows six connections per host, and every preview page holds one for /events.
// The pages of one origin therefore count each other: at most MOST of them stay connected as long as enough
// are hidden, the longest hidden giving up first. Up to that number nothing is released, because a window
// that is merely covered also counts as hidden and would miss the Activity entries and Follow.
//
// A connected page holds one Web Lock, whose name says who it is and since when it is hidden; the browser
// frees it when the page closes or crashes. A BroadcastChannel tells the others to count again.

const PREFIX = "artisign-live";
const MOST = 4; // of six: two stay free for requests

const pageId = Math.random().toString(36).slice(2);
let sequence = 0; // while a lock replaces another both are held for a moment: the higher number counts

let hiddenSince = null; // of the page, not of one connection: a project change must not make it look newly hidden

const isHidden = () => document.visibilityState === "hidden";

/**
 * @param {() => void} release closes this page's connection; called when another page needs the place
 * @returns {{ join: () => void, turned: () => void, leave: () => void, close: () => void }}
 *   `join` before this page connects, `turned` when its visibility changes while connected, `leave` when it
 *   disconnects, `close` for good. Where the browser cannot count pages, none of them does anything.
 */
export function sharePages(release) {
  if (!navigator.locks || typeof BroadcastChannel !== "function") {
    const nothing = () => {};
    return { join: nothing, turned: nothing, leave: nothing, close: nothing };
  }

  const channel = new BroadcastChannel(PREFIX);
  let unlock = null; // null while not connected
  let heldHidden = false;

  /** Takes the lock for the page as it is now; `then` runs once the others can see it. */
  const hold = (then) => {
    const previous = unlock;
    let done;
    const until = new Promise((resolve) => (done = resolve));
    unlock = done;
    heldHidden = isHidden();
    hiddenSince = heldHidden ? (hiddenSince ?? Date.now()) : null;
    navigator.locks.request(`${PREFIX}:${pageId}:${++sequence}:${hiddenSince ?? ""}`, () => {
      previous?.();
      if (unlock === done) then();
      return until;
    });
  };

  /** Releases this page if it is among the longest hidden ones that are too many; `except` has just connected. */
  const count = async (except) => {
    if (!unlock || !isHidden()) return;
    const { held } = await navigator.locks.query();
    const pages = new Map();
    for (const { name } of held) {
      const [prefix, id, number, since] = name.split(":");
      if (prefix !== PREFIX || pages.get(id)?.number > Number(number)) continue;
      pages.set(id, { id, number: Number(number), since });
    }
    const leaving = [...pages.values()]
      .filter((page) => page.since && page.id !== except)
      .sort((a, b) => a.since - b.since || a.id.localeCompare(b.id))
      .slice(0, Math.max(0, pages.size - MOST));
    if (unlock && isHidden() && leaving.some((page) => page.id === pageId)) release();
  };

  channel.onmessage = ({ data }) => void count(data.connected);

  const leave = () => {
    unlock?.();
    unlock = null;
  };

  return {
    join: () => hold(() => channel.postMessage({ connected: pageId })),
    turned() {
      if (!unlock || heldHidden === isHidden()) return;
      hold(() => {
        channel.postMessage({}); // also when shown: a page chosen to make room may be the one shown, so the next one must
        void count();
      });
    },
    leave,
    close() {
      leave();
      channel.close();
    },
  };
}
