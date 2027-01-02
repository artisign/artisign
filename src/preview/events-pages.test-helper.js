// CHR-1623 — in-memory stand-ins for what the pages of one origin share: Web Locks and BroadcastChannel. The pages of one
// `fakeOrigin()` see each other through them; which locks and messages they use is their own business.

const abortError = () =>
  Object.assign(new Error("The lock request was aborted"), { name: "AbortError" });

export function fakeOrigin() {
  let held = [];
  let pending = [];
  const channels = new Set();

  const grantable = (request) =>
    held.every(
      (lock) => lock.name !== request.name || (lock.mode === "shared" && request.mode === "shared"),
    );

  function grant(request) {
    held.push(request);
    queueMicrotask(async () => {
      if (!held.includes(request)) return;
      try {
        const result = await request.callback({ name: request.name, mode: request.mode });
        request.resolve(result);
      } catch (error) {
        request.reject(error);
      }
      held = held.filter((lock) => lock !== request);
      next();
    });
  }

  function next() {
    for (const request of [...pending]) {
      if (!grantable(request)) continue;
      pending = pending.filter((other) => other !== request);
      grant(request);
    }
  }

  /** What one page is given. `announced` is called for everything it tells the others. */
  function forPage(clientId, announced = () => {}) {
    const own = new Set();
    /** Messages for this page that wait, while it is not yet given them. */
    let waiting = null;
    const locks = {
      request(name, options, callback) {
        if (typeof options === "function") [options, callback] = [{}, options];
        announced();
        return new Promise((resolve, reject) => {
          const request = {
            name,
            mode: options.mode ?? "exclusive",
            clientId,
            callback,
            resolve,
            reject,
          };
          if (options.steal) {
            for (const lock of held.filter((other) => other.name === name))
              lock.reject(abortError());
            held = held.filter((other) => other.name !== name);
          }
          if (grantable(request)) return grant(request);
          if (options.ifAvailable) return resolve(callback(null));
          pending.push(request);
          options.signal?.addEventListener("abort", () => {
            if (!pending.includes(request)) return;
            pending = pending.filter((other) => other !== request);
            reject(abortError());
          });
        });
      },
      async query() {
        const seen = ({ name, mode, clientId: by }) => ({ name, mode, clientId: by });
        return { held: held.map(seen), pending: pending.map(seen) };
      },
    };

    class BroadcastChannel {
      constructor(name) {
        this.name = name;
        this.onmessage = null;
        this.listeners = new Set();
        this.deliver = (arrive) => (waiting ? waiting.push(arrive) : arrive());
        channels.add(this);
        own.add(this);
      }
      postMessage(data) {
        announced();
        const sent = structuredClone(data);
        for (const other of channels) {
          if (other === this || other.name !== this.name) continue;
          setTimeout(() => other.receive(structuredClone(sent)), 0);
        }
      }
      receive(data) {
        this.deliver(() => {
          if (!channels.has(this)) return;
          const event = { type: "message", data };
          this.onmessage?.(event);
          for (const listener of this.listeners) listener(event);
        });
      }
      addEventListener(type, listener) {
        if (type === "message") this.listeners.add(listener);
      }
      removeEventListener(type, listener) {
        if (type === "message") this.listeners.delete(listener);
      }
      close() {
        channels.delete(this);
      }
    }

    /** The page is gone without a word: the browser frees its locks and channels. */
    function crash() {
      for (const channel of own) channels.delete(channel);
      held = held.filter((lock) => lock.clientId !== clientId);
      pending = pending.filter((lock) => lock.clientId !== clientId);
      next();
    }

    /** From here on messages to this page are on their way, until the returned function is called. */
    function delayMessages() {
      waiting = [];
      return () => {
        const arrivals = waiting;
        waiting = null;
        for (const arrive of arrivals) arrive();
      };
    }

    return { locks, BroadcastChannel, crash, delayMessages };
  }

  return { forPage };
}
