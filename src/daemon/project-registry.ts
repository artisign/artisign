import { resolve } from "node:path";
import { realpathSync } from "node:fs";
import { access, stat } from "node:fs/promises";
import { pathIdentity } from "../store/paths.js";
import { FsStore } from "../store/index.js";
import { watchAndReindex, type WatchAndReindexHandle } from "../model/index.js";
import { clearFontMemo } from "../model/fonts.js";
import { createSseHub, createLifecycleHub, type SseHub, type LifecycleHub } from "../http/sse.js";
import { createBoardStateStore, type BoardStateStore } from "./board-state.js";
import { readGlobalConfig, writeGlobalConfig } from "./global-config.js";
import type { ArtisignConfig } from "../init/artisign-config.js";
import { CONFIG_FILENAME } from "../init/artisign-config.js";

export type ProjectHandle = {
  root: string;
  store: FsStore;
  sseHub: SseHub;
  /** Board filter/pinned-screens (CHR-624/ADR-005) — daemon memory only, a sibling of `sseHub`, not owned by it. Starts at `{filter: null, pinned: []}`; dropped when the handle closes. */
  boardState: BoardStateStore;
  /** Cached from `artisign.json`, kept live via `watchAndReindex`'s `onChange` hook — see `openNew()` — so routes that list open projects (`GET /api/projects`) never re-read the file per request. */
  name: string;
};

const RECENT_PROJECTS_CAP = 10;
/** How long `open()` waits for all the folder checks of a full recent list together. */
const FOLDER_CHECK_TIMEOUT_MS = 1000;
/** A check of a dead network drive never ends and keeps one of Node's four file system threads. */
const MAX_FOLDER_CHECKS = 2;

type OpenProject = {
  handle: ProjectHandle;
  index: WatchAndReindexHandle;
};

/**
 * Holds every project the daemon currently has open, keyed by resolved
 * project root. One concrete class (no speculative interface — ADR-001
 * permits only the `Store` abstraction on spec); route-level project
 * selection (`?project=`, `/api/projects`) is layered on top of it.
 */
export class ProjectRegistry {
  private readonly projects = new Map<string, OpenProject>();
  // In-flight open() calls per root, so two concurrent opens of the same
  // (not-yet-open) root share one build instead of each constructing its
  // own Store/watcher/SSE hub — the loser would otherwise leak all three,
  // since only the winner's handle ends up in `projects`.
  private readonly pending = new Map<string, Promise<ProjectHandle>>();
  // Serializes recentProjects' read-modify-write of the global config.json
  // — concurrent opens racing an unserialized read-modify-write would
  // silently drop entries.
  private recentChain: Promise<void> = Promise.resolve();
  // Folder checks still waiting for the file system, by path: never a second one for the same path.
  private readonly folderChecks = new Map<string, Promise<boolean>>();
  private active: string | undefined;
  // Evictions start from a watcher callback, with nothing above them to
  // await the teardown. Holding them here makes "this project is gone" and
  // "this project has finished letting go of its files" two separate,
  // observable facts — see settled().
  private readonly evictions = new Set<Promise<void>>();
  /** Daemon-wide project lifecycle broadcaster (project-opened/-switched) — see http/sse.ts. */
  readonly lifecycle: LifecycleHub = createLifecycleHub();

  /** `statFolder` replaces the file system check of recent folders; tests only. */
  constructor(private readonly statFolder: (path: string) => Promise<unknown> = stat) {}

  /**
   * Opens `dir` as a project: validates `artisign.json`, builds/refreshes
   * `.artisign/index.json` and keeps it live, and starts the project's SSE
   * hub.
   * Idempotent — re-opening an already-open root returns the existing
   * handle without touching the watcher or SSE hub. Sets `activeProject` if
   * nothing is active yet.
   */
  async open(dir: string): Promise<ProjectHandle> {
    const root = resolve(dir);
    const existing = this.findEntry(root);
    if (existing) {
      // Re-remember the *existing* handle's root, not the caller's spelling
      // of it — two callers opening the same folder through different
      // spellings (a symlink and its target) must not push two different
      // strings to the front of recentProjects for one folder.
      await this.rememberProject(existing.entry.handle.root);
      return existing.entry.handle;
    }

    const key = mapKey(root);
    const inFlight = this.pending.get(key);
    if (inFlight) return inFlight;

    const openPromise = this.openNew(root, key).finally(() => {
      this.pending.delete(key);
    });
    this.pending.set(key, openPromise);
    return openPromise;
  }

  private async openNew(root: string, key: string): Promise<ProjectHandle> {
    const config = await validateProjectRoot(root);

    const store = new FsStore(root);
    // sseHub has its own store.watch() subscription (src/http/sse.ts) and
    // doesn't depend on the index, so it's fine to build ahead of it — doing
    // so here lets `handle` exist, with a real `sseHub`, before
    // watchAndReindex's `onChange` closure (below) can possibly fire.
    const sseHub = createSseHub(store);
    const handle: ProjectHandle = { root, store, sseHub, boardState: createBoardStateStore(), name: config.name };

    // Builds .artisign/index.json (absent, or stale from a previous daemon
    // run) and keeps it live from then on — see src/model/live-index.ts.
    // Reuses that same watcher subscription (via `onChange`) to also keep
    // `handle.name` live across an on-disk rename of artisign.json's "name"
    // field, rather than opening a third recursive chokidar watcher over the
    // same project tree just for that. A broken artisign.json (bad hand
    // edit) must never invalidate the cached name or reject anything — it
    // just keeps showing the last-known good name until the file is fixed.
    let nameSeq = 0;
    const index = watchAndReindex(
      store,
      undefined,
      (err) => {
        console.error(`index rebuild failed (${root}):`, err instanceof Error ? err.message : err);
      },
      (event) => {
        if (event.category !== "config") return;
        // Two edits far enough apart to survive the watcher debounce start
        // two independent reads; without this token an out-of-order
        // resolution would leave the older name in place until the next
        // edit, since nothing here re-reads on its own.
        const seq = ++nameSeq;
        store
          .readArtisignConfig()
          .then((cfg) => {
            if (seq !== nameSeq) return;
            handle.name = cfg.name;
          })
          .catch((err) => {
            // Same staleness guard as the success path above, and for the
            // same reason: two config edits close enough together start two
            // independent reads that can resolve out of order (e.g. the
            // older read's ENOENT lands after a newer read already
            // succeeded, under libuv threadpool contention during a large
            // index rebuild). Without it, a stale ENOENT here would evict a
            // project whose config file demonstrably still exists.
            if (seq !== nameSeq) return;
            // artisign.json is written atomically (temp file, then rename),
            // so a normal in-place edit never makes it briefly ENOENT — this
            // means the project root (or at least artisign.json) is
            // genuinely gone, e.g. the directory was deleted out from under
            // the daemon. Any other error (a broken hand-edit) keeps showing
            // the last-known-good name, unchanged from before.
            if ((err as NodeJS.ErrnoException).code === "ENOENT") {
              // Runs in a watcher callback, with no request handler above it
              // to catch a rejection — index.stop() or sseHub.close() (via
              // res.end() on an already-broken socket) failing here would
              // otherwise be an unhandled rejection and, on Node >= 15, kill
              // the daemon: exactly the crash class this eviction path
              // exists to prevent.
              this.startEviction(root);
              return;
            }
            console.error(`failed to refresh project name (${root}):`, err instanceof Error ? err.message : err);
          });
      },
    );
    await index.ready;

    this.projects.set(key, { handle, index });
    this.lifecycle.broadcast({ type: "project-opened", root });
    // Routed through the public setter (not a direct field write) so the
    // very first project a daemon opens also broadcasts project-switched —
    // it just became the default for a freshly opened preview tab. Open tabs
    // do not follow the event (CHR-775).
    if (this.active === undefined) this.activeProject = root;

    await this.rememberProject(root);

    return handle;
  }

  private rememberProject(root: string): Promise<void> {
    const next = this.recentChain.then(async () => {
      try {
        const config = await readGlobalConfig();
        const recentProjects = await this.capRecent([root, ...(config.recentProjects ?? []).filter((p) => p !== root)]);
        // An idempotent re-open of an already-open root recomputes the same
        // front-of-list result every time; skip the atomic write for it
        // rather than costing an I/O round trip on every repeated open().
        // First write after the upgrade seeds from the legacy recent list, which
        // is capped and would otherwise lose its oldest entries from both lists.
        // Stored as the canonical key so one folder never appears under two spellings.
        const known = config.knownProjects ?? config.recentProjects ?? [];
        const key = projectKey(root);
        const knownProjects = known.some((k) => pathIdentity(k) === pathIdentity(key)) ? known : [...known, key];
        const unchanged =
          config.recentProjects !== undefined &&
          config.recentProjects.length === recentProjects.length &&
          config.recentProjects.every((p, i) => p === recentProjects[i]) &&
          config.knownProjects !== undefined &&
          knownProjects === known;
        if (unchanged) return;
        await writeGlobalConfig({ ...config, recentProjects, knownProjects });
      } catch (err) {
        // Best-effort metadata — never breaks the chain for the next open(),
        // and never fails open() itself over a recentProjects write.
        console.error(`failed to update recentProjects/knownProjects for ${root}:`, err instanceof Error ? err.message : err);
      }
    });
    this.recentChain = next;
    return next;
  }

  /**
   * The first `RECENT_PROJECTS_CAP` of `roots` (the one just opened first). When they do not all fit, deleted folders
   * give up their places before an existing one falls out; with room they stay, so one that comes back is listed again.
   * Every `open()` waits for this, so a folder whose check does not answer in time counts as present.
   */
  private async capRecent(roots: string[]): Promise<string[]> {
    if (roots.length <= RECENT_PROJECTS_CAP) return roots;
    const deleted = new Set<string>();
    // A check left from an earlier call still holds its place: its folder counts as present, and only the free
    // places get a worker, so none runs through the queue without checking.
    const queue = roots.slice(1).filter((path) => !this.folderChecks.has(path));
    let expired = false;
    const worker = async (): Promise<void> => {
      for (let path = queue.shift(); path !== undefined && !expired; path = queue.shift()) {
        if (await this.isDeleted(path)) deleted.add(path);
      }
    };
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(Array.from({ length: MAX_FOLDER_CHECKS - this.folderChecks.size }, worker)),
      new Promise<void>((done) => (timer = setTimeout(done, FOLDER_CHECK_TIMEOUT_MS))),
    ]);
    expired = true;
    clearTimeout(timer);
    return roots.filter((path) => !deleted.has(path)).slice(0, RECENT_PROJECTS_CAP);
  }

  /**
   * Only a path that is certainly not there; one that cannot be checked (no permission) counts as present.
   */
  private isDeleted(path: string): Promise<boolean> {
    const running = this.folderChecks.get(path);
    if (running) return running;
    const check = this.statFolder(path)
      .then(
        () => false,
        (err: NodeJS.ErrnoException) => err.code === "ENOENT" || err.code === "ENOTDIR",
      )
      .finally(() => this.folderChecks.delete(path));
    this.folderChecks.set(path, check);
    return check;
  }

  get(root: string): ProjectHandle | undefined {
    return this.findEntry(root)?.entry.handle;
  }

  /**
   * Looks up the open project matching `root`, regardless of spelling
   * (CHR-650). The map is keyed by `projectKey()`, which is exact for the
   * common case — but a project's directory can vanish between open() and
   * a later call (eviction runs *after* the directory it's evicting is
   * already gone), and at that point `realpath` can no longer reproduce the
   * key computed while the directory still existed; it falls back to a
   * bare `resolve()` instead, a spelling that only matches the original key
   * by chance. The scan fallback below covers that case by matching on the
   * handle's own root, which is fixed at open() and never recomputed.
   */
  private findEntry(root: string): { key: string; entry: OpenProject } | undefined {
    const key = mapKey(root);
    const direct = this.projects.get(key);
    if (direct) return { key, entry: direct };

    const resolved = resolve(root);
    for (const [k, entry] of this.projects) {
      if (pathIdentity(entry.handle.root) === pathIdentity(resolved)) return { key: k, entry };
    }
    return undefined;
  }

  /**
   * Every project the daemon ever opened or created (`knownProjects` in the
   * global config plus the older `recentProjects`), open or not. A root whose `artisign.json` is gone or
   * unreadable is left out but stays in the config, so a remounted folder
   * reappears. An open project reports its live cached name.
   */
  async listKnown(): Promise<{ name: string; root: string; open: boolean }[]> {
    const config = await readGlobalConfig();
    // `recentProjects` predates `knownProjects`; folding it in keeps the
    // list populated for configs written before the upgrade.
    // Deduped by canonical key: entries stored before keys were canonical may name one folder twice.
    const byKey = new Map<string, string>();
    for (const root of [...(config.knownProjects ?? []), ...(config.recentProjects ?? [])]) {
      if (!byKey.has(mapKey(root))) byKey.set(mapKey(root), root);
    }
    const roots = [...byKey.values()];
    const entries = await Promise.all(
      roots.map(async (root) => {
        const open = this.findEntry(root);
        if (open) return { name: open.entry.handle.name, root, open: true };
        try {
          return { name: (await new FsStore(root).readArtisignConfig()).name, root, open: false };
        } catch {
          return undefined;
        }
      }),
    );
    return entries.filter((e) => e !== undefined);
  }

  /**
   * The open projects and the `recentProjects` that still exist on disk (the capped list, not `listKnown()`), for
   * `GET /api/projects`.
   */
  async listFolders(): Promise<{ open: { root: string; name: string }[]; recent: string[] }> {
    const open = this.list().map((handle) => ({ root: handle.root, name: handle.name }));
    const candidates = (await readGlobalConfig()).recentProjects ?? [];
    const checks = await Promise.all(candidates.map((dir) => access(dir).then(() => true, () => false)));
    return { open, recent: candidates.filter((_dir, i) => checks[i]) };
  }

  /**
   * The workspace's Folders set (ADR-018 §4): the open projects, then every other known project whose `artisign.json`
   * can be read, each folder once. No cap; what cannot be read is left out and stays in the config.
   */
  async listFolderRoots(): Promise<string[]> {
    const known = await this.listKnown();
    const byKey = new Map<string, string>();
    for (const root of [...this.list().map((p) => p.root), ...known.map((p) => p.root)]) {
      if (!byKey.has(mapKey(root))) byKey.set(mapKey(root), root);
    }
    return [...byKey.values()];
  }

  list(): ProjectHandle[] {
    return [...this.projects.values()].map((p) => p.handle);
  }

  /** The project root the preview UI currently shows, or undefined if none is open. */
  get activeProject(): string | undefined {
    return this.active;
  }

  set activeProject(root: string | undefined) {
    if (root === undefined) {
      this.active = undefined;
      return;
    }
    const found = this.findEntry(root);
    if (!found) {
      throw new Error(`cannot set active project: not open: ${resolve(root)}`);
    }
    // Stored as the handle's own root, not the caller's spelling of it —
    // two spellings of the same folder must always show the same active
    // root, whichever one was used to set it.
    const canonicalRoot = found.entry.handle.root;
    const changed = this.active !== canonicalRoot;
    this.active = canonicalRoot;
    // Broadcasts to every connected /events client regardless of which
    // project's change stream it's on — a client watching project A still
    // needs to learn the daemon switched to B, since that's not a file
    // change inside any one project's own SseHub.
    if (changed) this.lifecycle.broadcast({ type: "project-switched", root: canonicalRoot });
  }

  /**
   * Closes `root`, if open — stops its index watcher, then closes its SSE
   * hub (same ordering `src/daemon/start.ts`'s `stop()` used for the single
   * project it managed: an open SSE connection never ends on its own, so
   * anything that waits on "no more activity" must close it explicitly
   * rather than let it linger). A no-op for a root that isn't open.
   */
  async close(root: string): Promise<void> {
    const found = this.findEntry(root);
    if (!found) return;
    const { key, entry } = found;

    this.projects.delete(key);
    await entry.index.stop();
    entry.handle.sseHub.close();
    // The font memo is keyed by store.projectDir, i.e. handle.root — not
    // the (possibly realpath'd) lookup key — so clearing it must use the
    // same value the store itself was constructed with.
    clearFontMemo(entry.handle.root);

    if (this.active === entry.handle.root) {
      this.active = undefined;
    }
  }

  async closeAll(): Promise<void> {
    // Before the map walk: an eviction already past `projects.delete()` is
    // invisible to it, and its index watcher would outlive this call.
    await this.settled();
    await Promise.all([...this.projects.keys()].map((root) => this.close(root)));
    // And again after it: the await above yields, so a watcher callback for
    // some *other* project can land in that window and start an eviction
    // that removes its entry before the walk reads the keys. By now every
    // watcher is stopped, so nothing can start a further one.
    await this.settled();
  }

  /**
   * Resolves once every in-flight eviction has finished tearing down.
   *
   * `close()` deletes the map entry before awaiting `index.stop()`, so a
   * project stops being *listed* well before it stops *writing*: the index
   * can still be flushing `.artisign/index.json` at that point. Anything
   * that acts on the project's directory once it disappears from the
   * registry — a shutdown, a test's cleanup — has to wait on this instead.
   */
  async settled(): Promise<void> {
    await Promise.all([...this.evictions]);
  }

  /**
   * Starts an eviction and keeps hold of it. Callers are watcher callbacks
   * with no request handler above them, so a rejection here would be an
   * unhandled one and, on Node >= 15, kill the daemon — exactly the crash
   * class this eviction path exists to prevent.
   */
  private startEviction(root: string): void {
    const eviction: Promise<void> = this.evict(root)
      .catch((err: unknown) => {
        console.error(`failed to evict ${root}:`, err instanceof Error ? err.message : err);
      })
      .finally(() => {
        this.evictions.delete(eviction);
      });
    this.evictions.add(eviction);
  }

  /**
   * Evicts `root` because it disappeared from disk (its config file is gone —
   * see the `onChange` hook in `openNew()`), rather than because a caller
   * asked to close it. Broadcasts `project-closed` first, then tears down
   * via `close()` — `SseHub.close()` ends every attached `/events` response,
   * so the lifecycle event must go out before that happens, not after. A
   * no-op if `root` was already closed/evicted (guards double eviction).
   */
  private async evict(root: string): Promise<void> {
    const found = this.findEntry(root);
    if (!found) return;
    const canonicalRoot = found.entry.handle.root;

    const wasActive = this.active === canonicalRoot;
    // Re-seat the active slot synchronously, before "project-closed" goes
    // out — close() below doesn't clear `this.active` until after
    // `index.stop()`'s real filesystem work (tens of ms on a large
    // project), and a client reacting to "project-closed" with an
    // immediate GET /api/projects (as the frontend does) must never
    // observe `active` naming a root that's already gone. Assigned
    // directly, not through the public setter — "project-closed" already
    // carries the active-slot change (every client refreshes /api/projects
    // off it and switches to whatever `active` now is), so a second,
    // separate "project-switched" here would just double every client's
    // project-switch handling for the same state transition.
    if (wasActive) {
      const next = this.list().find((h) => h.root !== canonicalRoot);
      this.active = next?.root;
    }

    this.lifecycle.broadcast({ type: "project-closed", root: canonicalRoot });

    // `this.active` is no longer `canonicalRoot` by this point (either
    // replaced above, or never was), so close()'s own "if (this.active ===
    // entry.handle.root) reset" is a no-op here — the value we just set
    // survives it.
    await this.close(canonicalRoot);
  }
}

/**
 * Canonical identity for a project root (CHR-650) — `realpath` collapses a
 * symlink and its target, or macOS's `/tmp` vs. `/private/tmp`, onto the
 * same key, so opening one folder under two spellings finds the same
 * `ProjectHandle` instead of building a second watcher/`sseHub`/board state
 * for it. Falls back to a plain `resolve()` when the path doesn't exist yet
 * — `init_project` legitimately names a directory before it's scaffolded,
 * and lookups like `get()` must not throw for a path that simply isn't
 * open. Used only to key the registry's internal map; `ProjectHandle.root`
 * itself stays whatever `resolve()` produced for the root's first caller,
 * so callers keep seeing the same spelling back that they're used to.
 */
function projectKey(dir: string): string {
  const root = resolve(dir);
  try {
    return realpathSync(root);
  } catch {
    return root;
  }
}

/** Lookup key for the registry's maps: the canonical spelling, case-folded on Windows. Never stored or shown. */
function mapKey(dir: string): string {
  return pathIdentity(projectKey(dir));
}

/**
 * `FsStore.readArtisignConfig()` already shape-validates `artisign.json`
 * (non-null object, string `name`, object `settings` — review fix 2) and
 * names the path in its error; this just translates a missing/invalid
 * config into the "not an Artisign project" framing `open()`'s callers
 * expect, without duplicating the read+parse logic here. Returns the parsed
 * config so `openNew()` can seed `handle.name` without a second read of the
 * same file.
 */
async function validateProjectRoot(root: string): Promise<ArtisignConfig> {
  const configPath = resolve(root, CONFIG_FILENAME);
  try {
    return await new FsStore(root).readArtisignConfig();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`not an artisign project: ${CONFIG_FILENAME} not found at ${configPath}`);
    }
    throw new Error(`not an artisign project: ${err instanceof Error ? err.message : String(err)}`);
  }
}
