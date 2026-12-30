// CHR-651: every project-scoped call in this module must carry the caller's
// own `project` explicitly on the request URL — never rely on the daemon's
// active-project fallback (a real gap with two tabs open on different
// projects). Same idiom as sse.test.js's "includes ?project= in the URL"
// test for connectEvents — one assertion per wrapper on the exact URL
// `fetch` was called with, so a wrapper later reworked to drop the
// parameter fails here, not just in review.
import { describe, it, expect, afterEach, vi } from "vitest";
import {
  fetchScreens,
  fetchRender,
  fetchMockups,
  fetchMockupRender,
  fetchTags,
  fetchFlows,
  fetchDesignSystem,
  fetchComments,
  fetchScreenNodes,
  fetchCompare,
  postComment,
  fetchBoardState,
  setBoardState,
  fetchProjects,
  openProject,
  initProject,
  fetchFsDirs,
  fetchSetup,
  fetchScreenViewports,
} from "./api.js";

const PROJECT = "/Users/example/my-project";
const P = encodeURIComponent(PROJECT);

function okJson(body = {}) {
  return { ok: true, json: async () => body, text: async () => "" };
}

describe("api.js project scoping (CHR-651)", () => {
  afterEach(() => {
    delete globalThis.fetch;
  });

  it("fetchScreens", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ screens: [] }));
    await fetchScreens(PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/screens?project=${P}`);
  });

  it("fetchRender", async () => {
    globalThis.fetch = vi.fn(async () => okJson());
    await fetchRender("home", PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/render/home?project=${P}`);
  });

  it("fetchMockups", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ mockups: [] }));
    await fetchMockups(PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/mockups?project=${P}`);
  });

  it("fetchMockupRender", async () => {
    globalThis.fetch = vi.fn(async () => okJson());
    await fetchMockupRender("checkout", "v1", PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/render/mockup/checkout/v1?project=${P}`);
  });

  it("fetchTags", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ tags: [] }));
    await fetchTags(PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/tags?project=${P}`);
  });

  it("fetchFlows", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ flows: [] }));
    await fetchFlows(PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/flows?project=${P}`);
  });

  it("fetchDesignSystem", async () => {
    globalThis.fetch = vi.fn(async () => okJson({}));
    await fetchDesignSystem(PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/design-system?project=${P}`);
  });

  it("fetchComments", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ comments: [] }));
    await fetchComments("home", PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/comments?screen=home&project=${P}`);
  });

  it("fetchScreenNodes", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ nodes: [] }));
    await fetchScreenNodes("home", PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/tools/get_screen?project=${P}`, expect.objectContaining({ method: "POST" }));
  });

  it("fetchCompare carries base, others and the project", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ base: "home", members: [] }));
    const result = await fetchCompare("home", ["home-empty", "home-error"], PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/compare?base=home&others=home-empty%2Chome-error&project=${P}`);
    expect(result).toEqual({ ok: true, compare: { base: "home", members: [] } });
  });

  it("fetchCompare reports a rejected request", async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 404, statusText: "Not Found", json: async () => ({ message: "no such screen" }) }));
    expect(await fetchCompare("home", ["x"], PROJECT)).toEqual({ ok: false, status: 404, message: "no such screen" });
  });

  it("postComment", async () => {
    globalThis.fetch = vi.fn(async () => okJson());
    await postComment({ screen: "home", node_id: null, text: "hi" }, PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/comments?project=${P}`, expect.objectContaining({ method: "POST" }));
  });

  it("fetchBoardState", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ filter: null, pinned: [] }));
    await fetchBoardState(PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/board-state?project=${P}`);
  });

  it("setBoardState", async () => {
    globalThis.fetch = vi.fn(async () => okJson());
    await setBoardState(PROJECT, { filter: "x" });
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/tools/set_board_state?project=${P}`, expect.objectContaining({ method: "POST" }));
  });

  // Registry calls — daemon-wide by nature (they work with zero projects
  // open), correctly carry no `?project=` at all.
  it("fetchProjects carries no ?project=", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ active: null, open: [], recent: [] }));
    await fetchProjects();
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/projects");
  });

  it("openProject carries no ?project=", async () => {
    globalThis.fetch = vi.fn(async () => okJson({}));
    await openProject("/tmp/some-dir");
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/projects/open", expect.objectContaining({ method: "POST" }));
  });

  it("initProject carries no ?project=", async () => {
    globalThis.fetch = vi.fn(async () => okJson({}));
    await initProject("/tmp/some-dir");
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/projects/init", expect.objectContaining({ method: "POST" }));
  });

  it("initProject asks for no git only when told to, and reports the status of a refusal", async () => {
    globalThis.fetch = vi.fn(async () => okJson({}));
    await initProject("/tmp/some-dir", "notes", { git: false });
    await initProject("/tmp/some-dir", "notes");
    const bodies = globalThis.fetch.mock.calls.map((call) => JSON.parse(call[1].body));
    expect(bodies).toEqual([{ dir: "/tmp/some-dir", name: "notes", git: false }, { dir: "/tmp/some-dir", name: "notes" }]);
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 409, statusText: "Conflict", json: async () => ({ message: "exists" }), text: async () => "" }));
    expect(await initProject("/tmp/some-dir")).toMatchObject({ ok: false, status: 409 });
  });

  it("fetchFsDirs carries no ?project=", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ path: "/", parent: null, entries: [], home: "/" }));
    await fetchFsDirs();
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/fs/dirs");
  });
});

describe("fetchSetup (CHR-1048)", () => {
  const client = { name: "Cursor", found: true, connected: false, manual: { kind: "command", text: "x" } };

  it("returns the skill part and keeps only well-formed tool entries", async () => {
    const skill = { command: "artisign setup --skill", content: "# T", clients: [{ name: "Cursor", status: "outdated", path: "~/a" }, { name: "Odd", status: "bogus" }, { status: "installed" }] };
    globalThis.fetch = vi.fn(async () => okJson({ command: "artisign setup", clients: [client], skill }));
    const setup = await fetchSetup();
    expect(setup.skill.command).toBe("artisign setup --skill");
    expect(setup.skill.clients).toEqual([{ name: "Cursor", status: "outdated", path: "~/a", error: undefined }]);
  });

  it("skill is null for an older daemon or a malformed skill, and the rest still loads", async () => {
    globalThis.fetch = vi.fn(async () => okJson({ command: "artisign setup", clients: [client] }));
    expect((await fetchSetup()).skill).toBeNull();
    globalThis.fetch = vi.fn(async () => okJson({ command: "artisign setup", clients: [client], skill: { command: 1 } }));
    const setup = await fetchSetup();
    expect(setup.skill).toBeNull();
    expect(setup.clients).toHaveLength(1);
  });
});

describe("fetchScreenViewports (CHR-1267)", () => {
  afterEach(() => {
    delete globalThis.fetch;
  });

  it("reads every screen's frame size from get_project's tree view, scoped to the project", async () => {
    globalThis.fetch = vi.fn(async () =>
      okJson({
        screens: [
          { screen: "home", viewport: { width: 1280, height: 800, declared: true } },
          { screen: "checkout", viewport: { width: 390, height: 844, declared: false } },
          { screen: "odd", viewport: { width: "wide" } },
          { screen: "none" },
        ],
      }),
    );
    const sizes = await fetchScreenViewports(PROJECT);
    expect(globalThis.fetch).toHaveBeenCalledWith(`/api/tools/get_project?project=${P}`, expect.objectContaining({ method: "POST", body: JSON.stringify({ view: "tree" }) }));
    expect([...sizes]).toEqual([
      ["home", { width: 1280, height: 800 }],
      ["checkout", { width: 390, height: 844 }],
    ]);
  });

  it("answers an empty map when the read fails, so the tree falls back to the phone icon", async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
    expect((await fetchScreenViewports(PROJECT)).size).toBe(0);
    globalThis.fetch = vi.fn(async () => {
      throw new Error("down");
    });
    expect((await fetchScreenViewports(PROJECT)).size).toBe(0);
  });
});
