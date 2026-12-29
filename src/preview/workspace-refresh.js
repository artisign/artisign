// How the workspace learns about changes while it is open (ADR-017 §6): it asks again while the view and the tab are
// visible, with at most one call in flight. The next call follows 10 s after the previous answer, or 20 times that answer's
// duration if this is longer; while names are still pending, after a pause as long as the answer took.

const MIN_INTERVAL = 10_000;
const FACTOR = 20;
const PENDING_FLOOR = 100;
const POKE_GAP = 3000;

/**
 * @param {{ run: () => Promise<{ pending?: boolean } | void>, visible: () => boolean, now?: () => number }} options
 */
export function createRefreshLoop({ run, visible, now = () => Date.now() }) {
  let started = false;
  let inFlight = false;
  let again = false;
  /** @type {ReturnType<typeof setTimeout> | null} */ let timer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */ let pokeTimer = null;
  let lastPoke = -Infinity;

  function clear() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function clearPoke() {
    if (pokeTimer !== null) clearTimeout(pokeTimer);
    pokeTimer = null;
  }

  async function trigger() {
    if (!started || !visible()) return;
    if (inFlight) {
      again = true;
      return;
    }
    clear();
    inFlight = true;
    const began = now();
    let result;
    try {
      result = await run();
    } catch (err) {
      console.error(err);
    }
    inFlight = false;
    if (!started || !visible()) return;
    if (again) {
      again = false;
      void trigger();
      return;
    }
    const took = now() - began;
    clear();
    timer = setTimeout(() => void trigger(), result?.pending ? Math.max(PENDING_FLOOR, took) : Math.max(MIN_INTERVAL, FACTOR * took));
  }

  return {
    start() {
      started = true;
      void trigger();
    },
    stop() {
      started = false;
      again = false;
      clear();
      clearPoke();
    },
    /** The tab was hidden: nothing is scheduled until the next `trigger`. */
    pause() {
      again = false;
      clear();
      clearPoke();
    },
    trigger: () => void trigger(),
    /** An agent wrote: ask at once, but at most once every 3 s. */
    poke() {
      if (!started || !visible() || pokeTimer !== null) return;
      const wait = lastPoke + POKE_GAP - now();
      if (wait <= 0) {
        lastPoke = now();
        void trigger();
        return;
      }
      pokeTimer = setTimeout(() => {
        pokeTimer = null;
        lastPoke = now();
        void trigger();
      }, wait);
    },
  };
}
