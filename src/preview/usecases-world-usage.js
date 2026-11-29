// Use Cases tab — the usage counts of the constellation cards (CHR-1313): "In N use cases" is one read per constellation
// (`list_use_cases { constellation, limit: 1 }`), so the reads are paid for only when a card is wanted. A loader keeps at most `limit`
// reads in flight, queues the rest, keeps a count while the world stays the same, and forgets everything (queue and late answers) when
// the world is read again.

/**
 * @param {{ read: (id: string) => Promise<number | null>, limit?: number }} options
 */
export function createUsageLoader({ read, limit = 4 }) {
  let generation = 0;
  let cache = new Map();
  let inflight = new Set(); // ids read for the current world
  let queue = [];
  let active = 0; // reads in flight, those of an older world included: the connection limit is the browser's, not the world's
  let waiting = new Map(); // id -> callbacks of the cards that want it

  function pump() {
    while (active < limit && queue.length > 0) {
      const id = queue.shift();
      const mine = generation;
      active++;
      inflight.add(id);
      read(id)
        .catch(() => null)
        .then((count) => {
          active--;
          if (mine === generation) {
            cache.set(id, count);
            inflight.delete(id);
            const callbacks = waiting.get(id);
            waiting.delete(id);
            for (const callback of callbacks ?? []) callback(count);
          }
          pump();
        });
    }
  }

  return {
    /** Gives `callback` the count of `id`: at once when it is known, else after a read (queued behind the ones in flight). */
    request(id, callback) {
      if (cache.has(id)) return callback(cache.get(id));
      if (!waiting.has(id)) waiting.set(id, new Set());
      waiting.get(id).add(callback);
      if (!inflight.has(id) && !queue.includes(id)) queue.push(id);
      pump();
    },
    /** A card that is gone or out of view no longer wants its count; a read that has not started is dropped, one that has still lands in the cache. */
    release(id, callback) {
      const callbacks = waiting.get(id);
      callbacks?.delete(callback);
      if (callbacks?.size === 0) {
        waiting.delete(id);
        queue = queue.filter((queued) => queued !== id);
      }
    },
    /** Every card of a page is rebuilt: nobody waits any more, the counts known stay. */
    releaseAll() {
      waiting = new Map();
      queue = [];
    },
    /** The world was read again: counts, queue and answers still on their way belong to the old world. */
    reset() {
      generation++;
      cache = new Map();
      inflight = new Set();
      queue = [];
      waiting = new Map();
    },
    stats: () => ({ active, queued: queue.length, known: cache.size }),
  };
}
