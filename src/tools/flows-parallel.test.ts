import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FlowRecord } from "../store/index.js";
import { deleteEntity } from "./lifecycle.js";
import { getNode } from "./reads.js";
import { setupProject, type ProjectFixture } from "./test-fixtures.js";
import { ToolError } from "./types.js";
import { patchHtml, setFlow, writeHtml } from "./writes.js";

type Store = ProjectFixture["store"];
type Write = () => Promise<Record<string, unknown>>;

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function holdNextFlowWrite(store: Store) {
  const started = signal();
  const resume = signal();
  const writeFlows = store.writeFlows.bind(store);
  store.writeFlows = async (flows) => {
    store.writeFlows = writeFlows;
    started.resolve();
    await resume.promise;
    await writeFlows(flows);
  };
  return { started: started.promise, release: resume.resolve };
}

// Hold the first computed update until the other screens are on disk. Give their
// continuations a turn to start reads, then drain only reads already started.
// Unprotected reads see the old file, while serialized reads can wait safely.
async function overlapScreenWrites(store: Store, first: Write, others: Write[]): Promise<void> {
  const hold = holdNextFlowWrite(store);
  const pending = first();
  await Promise.race([hold.started, pending]);

  const ready = signal();
  let remaining = others.length;
  const writeScreen = store.writeScreen.bind(store);
  store.writeScreen = async (name, html) => {
    await writeScreen(name, html);
    if (--remaining === 0) ready.resolve();
  };
  const reads: Promise<FlowRecord[]>[] = [];
  const readFlows = store.readFlows.bind(store);
  store.readFlows = () => {
    const read = readFlows();
    reads.push(read);
    return read;
  };

  const rest = Promise.all(others.map((write) => write()));
  try {
    await Promise.race([ready.promise, rest]);
    await setImmediate();
    await Promise.all(reads);
  } finally {
    hold.release();
  }
  await Promise.all([pending, rest]);
}

const link = `<a id="browse" data-flow-target="library">Browse</a>`;
const edge = (screen: string, node = "browse"): FlowRecord =>
  ({ from: `${screen}.${node}`, event: "tap", to: "library", to_kind: "screen" });

function createScreen(store: Store, screen: string, body = link): Promise<Record<string, unknown>> {
  return writeHtml(store, { screen, mode: "create", title: screen, html_aug: `<main id="root">${body}</main>` });
}

async function expectFlows(store: Store, expected: FlowRecord[]): Promise<void> {
  const bySource = (a: FlowRecord, b: FlowRecord) => a.from.localeCompare(b.from);
  expect((await store.readFlows()).sort(bySource)).toEqual(expected.sort(bySource));
}

describe("parallel updates to flows.json (CHR-1620)", () => {
  let fx: ProjectFixture;

  beforeEach(async () => {
    fx = await setupProject();
    await createScreen(fx.store, "library", "Library");
  });
  afterEach(() => fx.cleanup());

  it("keeps every edge from parallel write_html calls", async () => {
    const sections = Array.from({ length: 10 }, (_, i) => `shelf-${i}`);
    await overlapScreenWrites(
      fx.store,
      () => createScreen(fx.store, "catalog"),
      sections.map((name) => () => createScreen(fx.store, name)),
    );
    await expectFlows(fx.store, [edge("catalog"), ...sections.map((name) => edge(name))]);
  });

  it("keeps every edge from parallel patch_html and set_flow calls", async () => {
    const screens = ["books", "music", "films", "journals", "maps", "archives"];
    for (const name of screens) await createScreen(fx.store, name, `<a id="browse">Browse</a>`);
    const patch = (screen: string) => () =>
      patchHtml(fx.store, { target: { kind: "node", node: `${screen}.browse` }, operation: "replace", html_aug: link });
    const set = (screen: string) => () =>
      setFlow(fx.store, { node: `${screen}.browse`, flow: { from: "", event: "tap", to: "library", to_kind: "screen" } });
    const others = screens.slice(1).map((name, i) => i % 2 === 0 ? set(name) : patch(name));
    await overlapScreenWrites(fx.store, patch("books"), others);
    await expectFlows(fx.store, screens.map((name) => edge(name)));
  });

  it("keeps each component instance edge and each concurrent screen edge exactly once", async () => {
    const nav = (mode: "create" | "replace", body: string) =>
      writeHtml(fx.store, { screen: "nav", kind: "component", mode, html_aug: `<nav id="nav">${body}</nav>` });
    await nav("create", `<a id="browse">Browse</a>`);
    for (const name of ["books", "music"]) await createScreen(fx.store, name, `<div class="$nav" id="bar"></div>`);

    await overlapScreenWrites(fx.store, () => nav("replace", link), [
      () => createScreen(fx.store, "films"),
      () => createScreen(fx.store, "maps"),
    ]);
    await expectFlows(fx.store, [edge("books", "bar--browse"), edge("music", "bar--browse"), edge("films"), edge("maps")]);
  });

  it("delete_entity removes only the deleted screen's edges during parallel writes", async () => {
    await createScreen(fx.store, "books");
    await createScreen(fx.store, "music");
    await expectFlows(fx.store, [edge("books"), edge("music")]);
    await overlapScreenWrites(fx.store, () => deleteEntity(fx.store, { kind: "screen", name: "books" }), [
      () => createScreen(fx.store, "films"),
      () => createScreen(fx.store, "maps"),
    ]);
    await expectFlows(fx.store, [edge("music"), edge("films"), edge("maps")]);
  });

  const deleteCases = ["git conflict", "{}", "null", "[{}]", "[null]"].flatMap((input) =>
    [false, true].map((cascade) => ({ input, cascade })),
  );
  it.each(deleteCases)("delete_entity preserves screen files until flows.json is repaired ($input, cascade=$cascade)", async ({ input, cascade }) => {
    const screens = cascade ? ["books", "details", "preview"] : ["books"];
    for (const [index, screen] of screens.entries()) {
      await createScreen(fx.store, screen);
      await fx.store.writeScreenMeta(screen, {
        notes: screen, tags: [],
        ...(index > 0 ? { variant_of: screens[index - 1], variant_kind: "state" } : {}),
      });
    }
    const files = screens.flatMap((screen) => ["html", "meta.json"].map((ext) => join(fx.dir, "screens", `${screen}.${ext}`)));
    const before = await Promise.all(files.map((file) => readFile(file, "utf8")));
    const flows = join(fx.dir, "flows.json");
    const valid = await readFile(flows, "utf8");
    const invalid = input === "git conflict" ? `<<<<<<< HEAD\n${valid}=======\n[]\n>>>>>>> other\n` : input;
    await writeFile(flows, invalid);

    const remove = () => deleteEntity(fx.store, { kind: "screen", name: "books", cascade });
    await expect(remove()).rejects.toThrow();
    expect(await readFile(flows, "utf8")).toBe(invalid);
    for (const [index, file] of files.entries()) {
      await expect(readFile(file, "utf8")).resolves.toBe(before[index]);
    }

    await writeFile(flows, valid);
    await expect(remove()).resolves.toMatchObject({ removed_flow_count: screens.length });
    for (const file of files) await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
    await expectFlows(fx.store, []);
  });

  it("set_flow rejects a text node and points to its parent without changing HTML or flows.json", async () => {
    await createScreen(fx.store, "a", `<p id="p">hi</p>`);
    const parent = await getNode(fx.store, { node: "a.p", view: "tree" });
    const [text] = parent.children as string[];
    const html = await fx.store.readScreen("a");
    const flows = join(fx.dir, "flows.json");
    const before = await readFile(flows, "utf8");
    const flow = { from: "", event: "tap", to: "library", to_kind: "screen" } as const;

    const attempt = setFlow(fx.store, { node: text!, flow });
    await expect(attempt).rejects.toBeInstanceOf(ToolError);
    await expect(attempt).rejects.toMatchObject({
      code: "validation_failed",
      message: expect.stringMatching(/\ba\.p\b/),
    });
    expect(await readFile(flows, "utf8")).toBe(before);
    expect(await fx.store.readScreen("a")).toBe(html);

    await setFlow(fx.store, { node: "a.p", flow });
    await expectFlows(fx.store, [edge("a", "p")]);
    expect(await fx.store.readScreen("a")).toContain('data-flow-target="library"');
  });

  it("rejects only the unknown-node patch between successful writes", async () => {
    await Promise.all([
      expect(createScreen(fx.store, "books")).resolves.toMatchObject({ screen: "books", root_node_id: "root" }),
      expect(patchHtml(fx.store, { target: { kind: "node", node: "library.missing" }, operation: "delete" }))
        .rejects.toMatchObject({ code: "not_found", message: expect.stringContaining("library.missing") }),
      expect(createScreen(fx.store, "music")).resolves.toMatchObject({ screen: "music", root_node_id: "root" }),
    ]);
    await createScreen(fx.store, "films");
    expect(await fx.store.readFlows()).toContainEqual(edge("films"));
  });

  it("lets a second project finish while the first project's flow write is paused", async () => {
    const other = await setupProject();
    const hold = holdNextFlowWrite(fx.store);
    const pending = createScreen(fx.store, "books");
    try {
      await Promise.race([hold.started, pending]);
      await createScreen(other.store, "library", "Library");
      await createScreen(other.store, "music");
      await expectFlows(other.store, [edge("music")]);
      await expectFlows(fx.store, []);
    } finally {
      hold.release();
      await Promise.all([pending, other.cleanup()]);
    }
    await expectFlows(fx.store, [edge("books")]);
  });
});
