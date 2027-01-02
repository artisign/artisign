import type { Store } from "../store/index.js";

/**
 * A queue per store object for read-modify-write sections: the MCP server runs
 * tool calls in parallel, and two of them would otherwise lose one update.
 * In-process only (the daemon holds one store per project). A failing section
 * does not block the ones behind it. A section must never enter its own queue
 * again, it would wait for itself. Each call of this factory is an independent
 * queue.
 */
export function createSerializer(): <T>(store: Store, run: () => Promise<T>) => Promise<T> {
  const chains = new WeakMap<Store, Promise<unknown>>();
  return <T>(store: Store, run: () => Promise<T>): Promise<T> => {
    const next = (chains.get(store) ?? Promise.resolve()).then(run, run);
    chains.set(store, next.catch(() => undefined));
    return next;
  };
}
