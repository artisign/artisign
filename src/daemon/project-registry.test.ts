import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { rename, chmod, mkdir, mkdtemp, rm, readFile, writeFile, stat, symlink, utimes } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../init/init-project.js";
import { setupArtisignHome, type ArtisignHomeFixture } from "../tools/test-fixtures.js";
import { ProjectRegistry } from "./project-registry.js";
import { readGlobalConfig, writeGlobalConfig } from "./global-config.js";
import { FsStore } from "../store/index.js";
import { ensureFontsCached, isMaterialSymbolsAvailable, __setFetchForTests, __resetFontMemoForTests } from "../model/fonts.js";
import { LONG_TEST_TIMEOUT_MS } from "../../vitest.timeouts.js";

async function readIndex(root: string): Promise<{ screens: Record<string, { nodeCount: number }> }> {
  const raw = await readFile(join(root, ".artisign", "index.json"), "utf-8");
  return JSON.parse(raw) as { screens: Record<string, { nodeCount: number }> };
}

describe("ProjectRegistry", () => {
  let artisignHome: ArtisignHomeFixture;
  let registry: ProjectRegistry;
  const dirs: string[] = [];

  beforeEach(async () => {
    artisignHome = await setupArtisignHome();
    registry = new ProjectRegistry();
  });

  afterEach(async () => {
    await registry.closeAll();
    await artisignHome.cleanup();
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  /** Waits until the watcher has dropped `dir` from the registry's listing. */
  async function waitUntilUnlisted(dir: string): Promise<void> {
    const start = Date.now();
    await new Promise<void>((resolveWait, reject) => {
      const interval = setInterval(() => {
        if (registry.get(dir) === undefined) {
          clearInterval(interval);
          resolveWait();
        } else if (Date.now() - start > 4000) {
          clearInterval(interval);
          reject(new Error("project was not evicted after artisign.json was deleted"));
        }
      }, 20);
    });
  }

  async function makeProject(screenHtml?: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "artisign-registry-"));
    dirs.push(dir);
    await initProject(dir);
    if (screenHtml !== undefined) {
      await writeFile(join(dir, "screens", "home.html"), screenHtml);
    }
    return dir;
  }

  it("open() builds .artisign/index.json for the project", async () => {
    const dir = await makeProject(`<div id="n1"></div>`);

    await registry.open(dir);

    const index = await readIndex(dir);
    expect(index.screens.home?.nodeCount).toBe(1);
  });

  it("open() is idempotent — re-opening an already-open root returns the same handle", async () => {
    const dir = await makeProject();

    const first = await registry.open(dir);
    const second = await registry.open(dir);

    expect(second).toBe(first);
    expect(second.store).toBe(first.store);
  });

  it("concurrent open() calls for the same not-yet-open root return the same handle, built once", async () => {
    const dir = await makeProject(`<div id="n1"></div>`);

    const [first, second, third] = await Promise.all([registry.open(dir), registry.open(dir), registry.open(dir)]);

    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(registry.list()).toHaveLength(1);
  });

  it("opens the same folder once whether reached through a symlink or its target (CHR-650)", async () => {
    const dir = await makeProject(`<div id="n1"></div>`);
    const linkContainer = await mkdtemp(join(tmpdir(), "artisign-registry-link-"));
    dirs.push(linkContainer);
    const link = join(linkContainer, "via-symlink");
    await symlink(dir, link);

    const viaTarget = await registry.open(dir);
    const viaSymlink = await registry.open(link);

    expect(viaSymlink).toBe(viaTarget);
    expect(registry.list()).toHaveLength(1);

    // Board state and the SSE hub are the whole point of a shared handle
    // (CHR-624/ADR-005 follow mode, pinned screens) — assert on the actual
    // instances, not just reference equality of the handle that wraps them.
    expect(viaSymlink.boardState).toBe(viaTarget.boardState);
    expect(viaSymlink.sseHub).toBe(viaTarget.sseHub);

    const recentProjects = (await readGlobalConfig()).recentProjects ?? [];
    expect(recentProjects.filter((p) => p === viaTarget.root)).toHaveLength(1);
  });

  it("finds an open project by its own root once the directory it was opened through is gone (CHR-650 eviction path)", async () => {
    const dir = await makeProject();
    const linkContainer = await mkdtemp(join(tmpdir(), "artisign-registry-link-"));
    dirs.push(linkContainer);
    const link = join(linkContainer, "via-symlink");
    await symlink(dir, link);

    // Opened via the symlink, so handle.root is the symlink's own spelling
    // — the registry's map key, computed while `dir` still existed, is
    // `dir`'s realpath instead, a different string. That gap is exactly
    // what eviction hits: it runs *after* the directory is already gone,
    // when realpath can no longer reproduce that key at all.
    const handle = await registry.open(link);
    expect(handle.root).toBe(link);

    // Removing the directory is itself what triggers the eviction: the
    // project's watcher sees artisign.json vanish and the registry drops the
    // project on its own, at a moment the test does not control (on a slow
    // runner it can land before `rm` even resolves). So the test must not
    // poll the registry and hope to catch it still listed — it hooks the
    // "project-closed" broadcast instead, which evict() sends after its own
    // lookup and before close() removes the map entry.
    let listedAtProjectClosed: unknown;
    const projectClosed = new Promise<void>((resolveClosed) => {
      const originalBroadcast = registry.lifecycle.broadcast.bind(registry.lifecycle);
      registry.lifecycle.broadcast = (event) => {
        if (event.type === "project-closed") {
          listedAtProjectClosed = registry.get(handle.root);
          resolveClosed();
        }
        originalBroadcast(event);
      };
    });

    await rm(dir, { recursive: true, force: true });
    await projectClosed;

    // realpath on a now-dangling symlink fails, so a lookup by handle.root
    // can no longer hit the map directly — it only succeeds via
    // findEntry()'s scan fallback, matching on the handle's own root. That
    // held twice above: evict() had to find the entry that way to broadcast
    // at all, and get() still returned the handle at that very moment.
    expect(listedAtProjectClosed).toBe(handle);

    await registry.settled();
    expect(registry.get(handle.root)).toBeUndefined();
    await expect(registry.close(handle.root)).resolves.toBeUndefined();
  });

  it("opens two projects in parallel with independent indices", async () => {
    const dirA = await makeProject(`<div id="a1"></div>`);
    const dirB = await makeProject(`<div id="b1"><span id="b2"></span></div>`);

    const [handleA, handleB] = await Promise.all([registry.open(dirA), registry.open(dirB)]);

    expect(handleA.root).toBe(dirA);
    expect(handleB.root).toBe(dirB);
    expect((await readIndex(dirA)).screens.home?.nodeCount).toBe(1);
    expect((await readIndex(dirB)).screens.home?.nodeCount).toBe(2);
  });

  it("an external edit to project A's screen updates only A's index, not B's", async () => {
    const dirA = await makeProject(`<div id="a1"></div>`);
    const dirB = await makeProject(`<div id="b1"></div>`);
    await Promise.all([registry.open(dirA), registry.open(dirB)]);

    // Let chokidar finish its initial scan before making the external edit
    // (same pattern as src/store/watcher.test.ts) — an edit racing ahead of
    // it is silently missed rather than queued.
    await new Promise((resolve) => setTimeout(resolve, 200));

    await writeFile(join(dirA, "screens", "home.html"), `<div id="a1"><span id="a2"></span></div>`);

    const start = Date.now();
    await new Promise<void>((resolve, reject) => {
      const interval = setInterval(async () => {
        const index = await readIndex(dirA).catch(() => ({ screens: {} as Record<string, { nodeCount: number }> }));
        if (index.screens.home?.nodeCount === 2) {
          clearInterval(interval);
          resolve();
        } else if (Date.now() - start > 4000) {
          clearInterval(interval);
          reject(new Error("index A was not refreshed after external edit"));
        }
      }, 20);
    });

    expect((await readIndex(dirB)).screens.home?.nodeCount).toBe(1);
  }, LONG_TEST_TIMEOUT_MS);

  it("close() stops the index watcher — a later external edit is no longer picked up", async () => {
    const dir = await makeProject(`<div id="n1"></div>`);
    await registry.open(dir);
    await new Promise((resolve) => setTimeout(resolve, 200));

    await registry.close(dir);
    expect(registry.get(dir)).toBeUndefined();

    await writeFile(join(dir, "screens", "home.html"), `<div id="n1"></div><div id="n2"></div>`);
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect((await readIndex(dir)).screens.home?.nodeCount).toBe(1);
  });

  it("re-opening after deleting .artisign/ rebuilds an identical index (derived cache)", async () => {
    const dir = await makeProject(`<div id="n1"><span id="n2"></span></div>`);
    await registry.open(dir);
    const before = await readIndex(dir);
    await registry.close(dir);

    await rm(join(dir, ".artisign"), { recursive: true, force: true });

    await registry.open(dir);
    const after = await readIndex(dir);
    expect(after).toEqual(before);
  });

  it("rejects a directory without a readable artisign.json, naming the path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "artisign-registry-invalid-"));
    dirs.push(dir);

    await expect(registry.open(dir)).rejects.toThrow(dir);
  });

  it("rejects a directory whose artisign.json is not valid JSON, naming the path", async () => {
    const dir = await makeProject();
    await writeFile(join(dir, "artisign.json"), "not json");

    await expect(registry.open(dir)).rejects.toThrow(join(dir, "artisign.json"));
  });

  it("rejects a directory whose artisign.json is null, naming the path", async () => {
    const dir = await makeProject();
    await writeFile(join(dir, "artisign.json"), "null");

    await expect(registry.open(dir)).rejects.toThrow(join(dir, "artisign.json"));
    expect(registry.get(dir)).toBeUndefined();
    expect(registry.list()).toEqual([]);
  });

  it("maintains recentProjects: front, dedupe, cap at 10", async () => {
    const dirA = await makeProject();
    const dirB = await makeProject();

    await registry.open(dirA);
    await registry.open(dirB);
    expect((await readGlobalConfig()).recentProjects).toEqual([dirB, dirA]);

    // Re-opening A (already open, idempotent) still bumps it to the front.
    await registry.open(dirA);
    expect((await readGlobalConfig()).recentProjects).toEqual([dirA, dirB]);

    const extraDirs = await Promise.all(Array.from({ length: 10 }, () => makeProject()));
    for (const dir of extraDirs) {
      await registry.open(dir);
    }
    const recentProjects = (await readGlobalConfig()).recentProjects ?? [];
    expect(recentProjects).toHaveLength(10);
    expect(recentProjects[0]).toBe(extraDirs[extraDirs.length - 1]);
    expect(recentProjects).not.toContain(dirA);
  });

  it("persists every opened project in knownProjects, uncapped, without duplicates", async () => {
    const dirs12 = await Promise.all(Array.from({ length: 12 }, () => makeProject()));
    for (const dir of dirs12) await registry.open(dir);
    await registry.open(dirs12[0]!);

    const known = (await readGlobalConfig()).knownProjects ?? [];
    expect(known).toEqual(dirs12.map((d) => realpathSync(d)));
    expect((await readGlobalConfig()).recentProjects).toHaveLength(10);
  });

  it("listKnown() reports name, root and open state", async () => {
    const dirA = await makeProject();
    const dirB = await makeProject();
    await registry.open(dirA);
    await registry.open(dirB);
    await registry.close(dirB);

    const nameOf = async (dir: string): Promise<string> => (await new FsStore(dir).readArtisignConfig()).name;
    expect(await registry.listKnown()).toEqual([
      { name: await nameOf(dirA), root: realpathSync(dirA), open: true },
      { name: await nameOf(dirB), root: realpathSync(dirB), open: false },
    ]);
  });

  it("listKnown() leaves out a project whose artisign.json is gone, but keeps it in the config", async () => {
    const dirA = await makeProject();
    const dirB = await makeProject();
    await registry.open(dirA);
    await registry.open(dirB);
    await registry.close(dirB);
    const dirBKey = realpathSync(dirB);
    await rm(join(dirB, "artisign.json"));

    expect((await registry.listKnown()).map((p) => p.root)).toEqual([realpathSync(dirA)]);
    expect((await readGlobalConfig()).knownProjects).toContain(dirBKey);

    await initProject(dirB);
    expect((await registry.listKnown()).map((p) => p.root)).toEqual([realpathSync(dirA), dirBKey]);
  });

  it("listKnown() includes recentProjects from a config that predates knownProjects", async () => {
    const dirA = await makeProject();
    const dirB = await makeProject();
    await writeGlobalConfig({ recentProjects: [dirA, dirB] });

    expect((await registry.listKnown()).map((p) => [p.root, p.open])).toEqual([
      [dirA, false],
      [dirB, false],
    ]);
  });

  it("the first open after the upgrade keeps all legacy recent projects (cap does not drop the oldest)", async () => {
    const legacy = await Promise.all(Array.from({ length: 10 }, () => makeProject()));
    await writeGlobalConfig({ recentProjects: legacy });
    const fresh = await makeProject();

    await registry.open(fresh);

    const roots = (await registry.listKnown()).map((p) => realpathSync(p.root)).sort();
    expect(roots).toEqual([...legacy, fresh].map((d) => realpathSync(d)).sort());
  });

  it("lists one folder once even when it is stored under two spellings", async () => {
    const dir = await makeProject();
    const linkContainer = await mkdtemp(join(tmpdir(), "artisign-registry-link-"));
    dirs.push(linkContainer);
    const link = join(linkContainer, "via-symlink");
    await symlink(dir, link);
    await writeGlobalConfig({ knownProjects: [link, dir] });

    expect(await registry.listKnown()).toHaveLength(1);

  });

  it("stores a project under its canonical root, whatever spelling opened it", async () => {
    const dir = await makeProject();
    const linkContainer = await mkdtemp(join(tmpdir(), "artisign-registry-link-"));
    dirs.push(linkContainer);
    const link = join(linkContainer, "via-symlink");
    await symlink(dir, link);

    await registry.open(link);

    expect((await readGlobalConfig()).knownProjects).toEqual([realpathSync(dir)]);
  });

  it("listFolderRoots() is open projects plus every known one that still exists, without a cap (ADR-018 §4)", async () => {
    const made = await Promise.all(Array.from({ length: 13 }, () => makeProject()));
    for (const dir of made) await registry.open(dir);
    for (const dir of made) if (dir !== made[1]) await registry.close(dir);
    const [beyondCap, stillOpen, missing] = [made[0]!, made[1]!, made[2]!];
    await rename(missing, `${missing}-away`);

    const roots = await registry.listFolderRoots();
    expect(roots).toHaveLength(12);
    expect(roots[0]).toBe(stillOpen);
    expect(roots.map((r) => realpathSync(r))).toContain(realpathSync(beyondCap));
    expect(new Set(roots.map((r) => realpathSync(r))).size).toBe(12);
    expect((await readGlobalConfig()).knownProjects).toHaveLength(13);
    // GET /api/projects keeps the capped recent list.
    expect((await registry.listFolders()).recent.length).toBeLessThanOrEqual(10);
    expect((await registry.listFolders()).recent).not.toContain(realpathSync(beyondCap));

    await rename(`${missing}-away`, missing);
    expect(await registry.listFolderRoots()).toHaveLength(13);
  });

  it("listKnown() is empty on a fresh home", async () => {
    expect(await registry.listKnown()).toEqual([]);
  });

  it("concurrent opens of two different roots both land in recentProjects (no lost update)", async () => {
    const dirA = await makeProject();
    const dirB = await makeProject();

    await Promise.all([registry.open(dirA), registry.open(dirB)]);

    const recentProjects = (await readGlobalConfig()).recentProjects ?? [];
    expect(recentProjects.sort()).toEqual([dirA, dirB].sort());
  });

  describe("deleted folders in recentProjects", () => {
    /** Folders that exist, listed without opening them: only the list matters here. */
    const folders = (count: number): Promise<string[]> =>
      Promise.all(
        Array.from({ length: count }, async () => {
          const dir = await mkdtemp(join(tmpdir(), "artisign-recent-"));
          dirs.push(dir);
          return dir;
        }),
      );
    const deleted = (count: number): string[] => Array.from({ length: count }, (_, i) => join(tmpdir(), `artisign-deleted-${process.pid}-${i}`));
    const recent = async (): Promise<string[] | undefined> => (await readGlobalConfig()).recentProjects;

    it("give up their place before the oldest existing one falls out; order and cap stay", async () => {
      const [a, b, c, d, e] = await folders(5);
      const [f, g, h, i, j] = deleted(5);
      const list = [f!, a!, g!, b!, h!, c!, i!, d!, j!, e!];
      await writeGlobalConfig({ recentProjects: list, knownProjects: list });
      const opened = await makeProject();

      await registry.open(opened);

      expect(await recent()).toEqual([opened, a, b, c, d, e]);
      expect((await readGlobalConfig()).knownProjects).toEqual([...list, realpathSync(opened)]);
    });

    it("drops only the oldest existing folder when the others still exceed the cap", async () => {
      const existing = await folders(10);
      const [gone] = deleted(1);
      await writeGlobalConfig({ recentProjects: [gone!, ...existing.slice(0, 9)] });
      const first = await makeProject();
      const second = await makeProject();

      await registry.open(first);
      expect(await recent()).toEqual([first, ...existing.slice(0, 9)]);
      await registry.open(second);
      expect(await recent()).toEqual([second, first, ...existing.slice(0, 8)]);
    });

    it("stay while there is room, so a folder that comes back is still listed", async () => {
      const [gone] = deleted(1);
      await writeGlobalConfig({ recentProjects: [gone!] });
      const opened = await makeProject();

      await registry.open(opened);

      expect(await recent()).toEqual([opened, gone]);
    });

    it("count a path below a file as deleted", async () => {
      const existing = await folders(9);
      const file = join(existing[0]!, "notes.txt");
      await writeFile(file, "x");
      await writeGlobalConfig({ recentProjects: [...existing, join(file, "design")] });
      const opened = await makeProject();

      await registry.open(opened);

      expect(await recent()).toEqual([opened, ...existing]);
    });

    // Root reads every folder, and Windows has no such permission bits.
    it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("keep a folder that cannot be checked", async () => {
      const existing = await folders(9);
      const [locked] = await folders(1);
      const hidden = join(locked!, "design");
      await mkdir(hidden);
      await writeGlobalConfig({ recentProjects: [hidden, ...existing] });
      const opened = await makeProject();
      await chmod(locked!, 0o000);
      try {
        await registry.open(opened);
      } finally {
        await chmod(locked!, 0o700);
      }

      expect(await recent()).toEqual([opened, hidden, ...existing.slice(0, 8)]);
    });

    it("give up their places to projects opened at the same time", async () => {
      const existing = await folders(5);
      await writeGlobalConfig({ recentProjects: [...deleted(5), ...existing] });
      const opened = await Promise.all(Array.from({ length: 5 }, () => makeProject()));

      await Promise.all(opened.map((dir) => registry.open(dir)));

      const list = (await recent())!;
      expect(list.slice(0, 5).sort()).toEqual([...opened].sort());
      expect(list.slice(5)).toEqual(existing);
    });

    describe("with a folder check that never answers, as on a dead network drive", () => {
      /** A registry whose check of a `hung` path never settles; `checked` records every check it starts. */
      const hanging = (hung: string[]): { checked: string[] } => {
        const checked: string[] = [];
        registry = new ProjectRegistry((path) => {
          checked.push(path);
          return hung.includes(path) ? new Promise(() => {}) : stat(path);
        });
        return { checked };
      };

      it("lets every open return, keeps the folder and the cap, and checks it only once", async () => {
        const [dead] = deleted(1);
        const [gone] = deleted(2).slice(1);
        const existing = await folders(8);
        await writeGlobalConfig({ recentProjects: [dead!, gone!, ...existing] });
        const { checked } = hanging([dead!]);
        const [one, two, three] = await Promise.all([makeProject(), makeProject(), makeProject()]);

        await registry.open(one!);
        expect(await recent()).toEqual([one, dead, ...existing]);
        await Promise.all([registry.open(two!), registry.open(three!)]);
        await registry.open(one!);

        const list = (await recent())!;
        expect(list).toHaveLength(10);
        // `two` and `three` were opened at the same time, in either order.
        expect(list[0]).toBe(one);
        expect(list.slice(1, 3).sort()).toEqual([two, three].sort());
        expect(list[3]).toBe(dead);
        expect(checked.filter((path) => path === dead)).toHaveLength(1);
      });

      it("still recognises folders deleted afterwards, also for projects opened at the same time", async () => {
        const [dead] = deleted(1);
        const e = await folders(9);
        await writeGlobalConfig({ recentProjects: [...e.slice(0, 5), dead!, ...e.slice(5)] });
        hanging([dead!]);
        const [one, two, three] = await Promise.all([makeProject(), makeProject(), makeProject()]);
        await registry.open(one!);
        expect(await recent()).toEqual([one, ...e.slice(0, 5), dead, ...e.slice(5, 8)]);

        await Promise.all([rm(e[1]!, { recursive: true }), rm(e[2]!, { recursive: true })]);
        await Promise.all([registry.open(two!), registry.open(three!)]);

        const list = (await recent())!;
        expect(list.slice(0, 2).sort()).toEqual([two, three].sort());
        expect(list.slice(2)).toEqual([one, e[0], e[3], e[4], dead, e[5], e[6], e[7]]);
      });

      it("still recognises deleted folders once the hanging one has left the list", async () => {
        const [dead] = deleted(1);
        const e = await folders(9);
        await writeGlobalConfig({ recentProjects: [...e, dead!] });
        hanging([dead!]);
        const [one, two] = await Promise.all([makeProject(), makeProject()]);
        await registry.open(one!);
        expect(await recent()).toEqual([one, ...e]);

        await Promise.all([rm(e[1]!, { recursive: true }), rm(e[2]!, { recursive: true })]);
        await registry.open(two!);

        expect(await recent()).toEqual([two, one, e[0], ...e.slice(3)]);
      });

      it("never has more than two checks waiting, so file system threads stay free", async () => {
        const dead = deleted(10);
        await writeGlobalConfig({ recentProjects: dead });
        const { checked } = hanging(dead);
        const first = await makeProject();
        const second = await makeProject();

        await registry.open(first);
        await registry.open(second);

        expect(checked.filter((path) => dead.includes(path))).toHaveLength(2);
        expect(await recent()).toEqual([second, first, ...dead.slice(0, 8)]);
      });
    });

    it("write nothing when the front project of a full list is opened again", async () => {
      const [gone] = deleted(1);
      const existing = await folders(8);
      const opened = await makeProject();
      await writeGlobalConfig({ recentProjects: [opened, gone!, ...existing], knownProjects: [realpathSync(opened)] });
      const path = join(artisignHome.home, "config.json");
      const written = new Date("2025-01-10T10:00:00Z");
      await utimes(path, written, written);

      await registry.open(opened);

      expect((await stat(path)).mtimeMs).toBe(written.getTime());
    });
  });

  it("activeProject: unset until the first open(), unaffected by a second open()", async () => {
    expect(registry.activeProject).toBeUndefined();

    const dirA = await makeProject();
    await registry.open(dirA);
    expect(registry.activeProject).toBe(dirA);

    const dirB = await makeProject();
    await registry.open(dirB);
    expect(registry.activeProject).toBe(dirA);
  });

  it("activeProject setter validates the root is open", async () => {
    const dirA = await makeProject();
    const dirB = await makeProject();
    await registry.open(dirA);
    await registry.open(dirB);

    registry.activeProject = dirB;
    expect(registry.activeProject).toBe(dirB);

    expect(() => {
      registry.activeProject = join(tmpdir(), "never-opened");
    }).toThrow();
    expect(registry.activeProject).toBe(dirB);
  });

  it("closing the active project clears activeProject", async () => {
    const dir = await makeProject();
    await registry.open(dir);
    expect(registry.activeProject).toBe(dir);

    await registry.close(dir);
    expect(registry.activeProject).toBeUndefined();
  });

  it("list() returns every open project's handle", async () => {
    const dirA = await makeProject();
    const dirB = await makeProject();
    await registry.open(dirA);
    await registry.open(dirB);

    const roots = registry.list().map((h) => h.root);
    expect(roots.sort()).toEqual([dirA, dirB].sort());
  });

  it("open() sets handle.name from artisign.json", async () => {
    const dir = await makeProject();
    const store = new FsStore(dir);
    const config = await store.readArtisignConfig();
    config.name = "Custom Name";
    await store.writeArtisignConfig(config);

    const handle = await registry.open(dir);
    expect(handle.name).toBe("Custom Name");
  });

  it("editing artisign.json externally updates handle.name", async () => {
    const dir = await makeProject();
    const handle = await registry.open(dir);
    // Let chokidar finish its initial scan before the external edit — same
    // pattern as the "external edit" index test above.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const store = new FsStore(dir);
    const config = await store.readArtisignConfig();
    config.name = "Renamed";
    await store.writeArtisignConfig(config);

    const start = Date.now();
    await new Promise<void>((resolve, reject) => {
      const interval = setInterval(() => {
        if (handle.name === "Renamed") {
          clearInterval(interval);
          resolve();
        } else if (Date.now() - start > 4000) {
          clearInterval(interval);
          reject(new Error("handle.name was not refreshed after external edit"));
        }
      }, 20);
    });
  }, LONG_TEST_TIMEOUT_MS);

  it("an invalid artisign.json after open keeps the old name and does not throw", async () => {
    const dir = await makeProject();
    const handle = await registry.open(dir);
    await new Promise((resolve) => setTimeout(resolve, 200));

    await writeFile(join(dir, "artisign.json"), "not json");
    // No good way to await "nothing happened" other than a fixed wait — the
    // debounce + failed re-read both complete well within this window.
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(handle.name).not.toBe("");
    expect(registry.get(dir)).toBeDefined();
  });

  it("re-opening an already-open root does not rewrite the global config", async () => {
    const dir = await makeProject();
    await registry.open(dir);

    const configPath = join(artisignHome.home, "config.json");
    const before = await stat(configPath);
    await new Promise((resolve) => setTimeout(resolve, 20));

    await registry.open(dir);

    const after = await stat(configPath);
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it("evicts a project whose root is deleted out from under the daemon", async () => {
    const dirA = await makeProject();
    const dirB = await makeProject();
    await registry.open(dirA);
    await registry.open(dirB);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(registry.activeProject).toBe(dirA);

    const events: { type: string; root: string }[] = [];
    const originalBroadcast = registry.lifecycle.broadcast.bind(registry.lifecycle);
    registry.lifecycle.broadcast = (event) => {
      if (event.type !== "agents") events.push(event);
      originalBroadcast(event);
    };

    await rm(dirA, { recursive: true, force: true });

    const start = Date.now();
    await new Promise<void>((resolveWait, reject) => {
      const interval = setInterval(() => {
        if (registry.get(dirA) === undefined) {
          clearInterval(interval);
          resolveWait();
        } else if (Date.now() - start > 4000) {
          clearInterval(interval);
          reject(new Error("dirA was not evicted after its root was deleted"));
        }
      }, 20);
    });

    expect(registry.list().map((h) => h.root)).toEqual([dirB]);
    expect(registry.activeProject).toBe(dirB);
    expect(events).toContainEqual({ type: "project-closed", root: dirA });

    // A later close() on the already-evicted root is a no-op, not a crash.
    await expect(registry.close(dirA)).resolves.toBeUndefined();
  }, LONG_TEST_TIMEOUT_MS);

  it("activeProject already names the surviving project at the moment project-closed is broadcast, and no separate project-switched follows", async () => {
    const dirA = await makeProject();
    const dirB = await makeProject();
    await registry.open(dirA);
    await registry.open(dirB);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(registry.activeProject).toBe(dirA);

    // A client reacting to "project-closed" with an immediate GET
    // /api/projects (as the frontend does) must see a consistent `active`
    // — never a root that's already gone. Snapshot activeProject as it was
    // at the exact moment of the broadcast, not at the end of the test
    // (where it's correct even without the fix).
    let activeAtProjectClosed: string | undefined;
    const events: { type: string; root: string }[] = [];
    const originalBroadcast = registry.lifecycle.broadcast.bind(registry.lifecycle);
    registry.lifecycle.broadcast = (event) => {
      if (event.type !== "agents") events.push(event);
      if (event.type === "project-closed") activeAtProjectClosed = registry.activeProject;
      originalBroadcast(event);
    };

    await rm(dirA, { recursive: true, force: true });

    const start = Date.now();
    await new Promise<void>((resolveWait, reject) => {
      const interval = setInterval(() => {
        if (registry.get(dirA) === undefined) {
          clearInterval(interval);
          resolveWait();
        } else if (Date.now() - start > 4000) {
          clearInterval(interval);
          reject(new Error("dirA was not evicted after its root was deleted"));
        }
      }, 20);
    });

    expect(activeAtProjectClosed).toBe(dirB);
    // "project-closed" already carries the active-slot change; a second
    // "project-switched" for the same eviction would make every connected
    // client double its project-switch handling (see review finding 2).
    expect(events.some((e) => e.type === "project-switched")).toBe(false);
  }, LONG_TEST_TIMEOUT_MS);

  it("evicts when only artisign.json is deleted, root directory still present", async () => {
    const dir = await makeProject();
    await registry.open(dir);
    await new Promise((resolve) => setTimeout(resolve, 200));

    await rm(join(dir, "artisign.json"));

    await waitUntilUnlisted(dir);
    expect(registry.activeProject).toBeUndefined();
  }, LONG_TEST_TIMEOUT_MS);

  it("settled() waits until an evicted project has stopped writing its index", async () => {
    const dir = await makeProject(`<div id="n1"></div>`);
    await registry.open(dir);
    await new Promise((resolve) => setTimeout(resolve, 200));

    await rm(join(dir, "artisign.json"));
    await waitUntilUnlisted(dir);
    await registry.settled();

    // Dropping out of the registry only means "no longer listed" — the
    // watcher can still be flushing .artisign/index.json at that point.
    // After settled() it is gone, so nothing rebuilds the derived index.
    await rm(join(dir, ".artisign"), { recursive: true, force: true });
    await writeFile(join(dir, "screens", "home.html"), `<div id="n2"></div>`);
    await new Promise((resolve) => setTimeout(resolve, 500));

    await expect(stat(join(dir, ".artisign", "index.json"))).rejects.toThrow();
  }, LONG_TEST_TIMEOUT_MS);

  it("does not evict when artisign.json is merely broken (hand-edited, not deleted)", async () => {
    const dir = await makeProject();
    await registry.open(dir);
    await new Promise((resolve) => setTimeout(resolve, 200));

    await writeFile(join(dir, "artisign.json"), "not json");
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(registry.get(dir)).toBeDefined();
    expect(registry.activeProject).toBe(dir);
  });

  it("close() clears that project's font memo", async () => {
    __resetFontMemoForTests();
    const dir = await makeProject();
    const store = new FsStore(dir);
    __setFetchForTests((async () => new Response("not found", { status: 404 })) as typeof fetch);

    // The live fetch fails, but Material Symbols Rounded falls back to the
    // package's bundled woff2 (see src/model/fonts.ts), so it still memoizes
    // as available — the point of this test is that close() clears the
    // memoized status either way, not which status it was.
    await ensureFontsCached(store, []);
    expect(isMaterialSymbolsAvailable(dir)).toBe(true);

    await registry.open(dir);
    await registry.close(dir);

    expect(isMaterialSymbolsAvailable(dir)).toBeUndefined();
    __setFetchForTests(undefined);
  });
});
