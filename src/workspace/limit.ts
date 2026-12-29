/** Git processes all workspace reads of the daemon may run at once (ADR-017 §5). */
const MAX_READS = 8;

/** Commands that only read; fetch, push, clone and commit are not limited, so a slow one never holds a read slot. */
const READ_COMMANDS = new Set(["cat-file", "check-ignore", "check-ref-format", "config", "diff", "for-each-ref", "log", "ls-files", "ls-tree", "merge-base", "rev-list", "rev-parse", "show", "status", "symbolic-ref"]);

export function isReadCommand(args: string[]): boolean {
  let i = 0;
  while (args[i]?.startsWith("-")) i += args[i] === "-c" ? 2 : 1;
  const command = args[i] ?? "";
  if (command === "worktree") return args[i + 1] === "list";
  if (command === "remote") return args[i + 1] === "get-url";
  return READ_COMMANDS.has(command);
}

let running = 0;
const waiting: (() => void)[] = [];

/** Runs `fn` once one of the `MAX_READS` slots is free. `fn` must not ask for a second slot. */
export async function withReadSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (running < MAX_READS) running++;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await fn();
  } finally {
    // A waiting call takes the slot over, so `running` only drops when nobody waits.
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** `Promise.all` that settles only when every call has: no git process outlives the answer or the repository queue. */
export async function settleAll<T>(promises: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(promises);
  return results.map((r) => {
    if (r.status === "rejected") throw r.reason;
    return r.value;
  });
}

/** `settleAll` for two calls with results of their own types. */
export async function settleBoth<A, B>(a: Promise<A>, b: Promise<B>): Promise<[A, B]> {
  await Promise.allSettled([a, b]);
  return Promise.all([a, b]);
}
