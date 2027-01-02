// @vitest-environment jsdom
// CHR-1246 — the journey adapter between the preview shell, the daemon and the map.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleCommentsRoutes } from "../http/comments-routes.ts";
import { createJourneyView, latestAgentNote } from "./analysis-journey.js";
import { circles } from "./analysis-map.test-helper.js";
import { analysisRouteFor } from "./analysis-route.js";
import { findingsData, project } from "./analysis.test-helper.js";
import { createDaemonStorage } from "./daemon-prefs.js";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the agent note from GET /api/comments?scope=usecases", () => {
  const item = "use_case:register";
  const question = {
    item,
    node_id: item + "/join",
    id: "question",
    parent_id: null,
    resolved: false,
    author: "human",
    text: "Which circle?",
    ts: "2027-01-01T10:00:00Z",
  };
  const reply = {
    ...question,
    id: "answer",
    parent_id: question.id,
    author: "agent",
    agent: "Library",
    text: "The Saturday circle.",
    ts: "2027-01-01T10:02:00Z",
  };
  const resolve = {
    ...question,
    id: "done",
    parent_id: question.id,
    resolved: true,
    text: "",
    ts: "2027-01-01T10:03:00Z",
  };

  // Feed log lines through the real GET, including its grouping and projection of the root's status.
  async function serve(records) {
    const store = {
      readComments: async () => records.map((record) => JSON.stringify(record)),
      readUseCase: async (id) => ({
        id,
        steps: [{ id: "join", actor: "reader", action: "Join a circle" }],
      }),
    };
    const url = "/api/comments?scope=usecases&project=" + encodeURIComponent(project);
    const res = { writeHead: vi.fn(), end: vi.fn() };
    await handleCommentsRoutes({ method: "GET", url }, res, store);
    expect(res.writeHead.mock.calls[0][0]).toBe(200);
    const body = JSON.parse(res.end.mock.calls[0][0]);
    vi.stubGlobal("fetch", async (input) => {
      const { pathname, searchParams } = new URL(input, location.href);
      return Response.json(
        pathname === "/api/comments" && searchParams.get("scope") === "usecases" ? body : {},
      );
    });
    return body.comments;
  }

  it("uses the newest agent message by ts across open threads, including a reply to a human", async () => {
    const earlier = {
      ...reply,
      id: "earlier",
      parent_id: null,
      node_id: item,
      text: "Check the schedule.",
      ts: "2027-01-01T10:01:00Z",
    };
    // The GET groups the reply with the first root, ahead of the older agent message.
    await serve([
      question,
      earlier,
      reply,
      {
        ...question,
        id: "thanks",
        parent_id: question.id,
        text: "Thanks.",
        ts: "2027-01-01T10:04:00Z",
      },
      {
        ...earlier,
        id: "other",
        item: "use_case:register-host",
        node_id: "use_case:register-host",
        text: "Choose a host.",
        ts: "2027-01-01T10:05:00Z",
      },
    ]);
    expect(await latestAgentNote(project, "register")).toEqual({
      text: reply.text,
      by: reply.agent,
      at: reply.ts,
    });
  });

  it("drops the agent reply when its root is resolved and restores it on reopen", async () => {
    const records = [question, reply, resolve];
    const comments = await serve(records);
    expect(comments).toMatchObject([
      { resolved: true },
      { parent_id: question.id, resolved: false },
    ]);
    expect(await latestAgentNote(project, "register")).toBeNull();
    await serve([
      ...records,
      { ...resolve, id: "again", event: "reopen", resolved: false, ts: "2027-01-01T10:04:00Z" },
    ]);
    expect(await latestAgentNote(project, "register")).toEqual({
      text: reply.text,
      by: reply.agent,
      at: reply.ts,
    });
  });

  it("keeps an open agent root when a newer reply belongs to a resolved thread", async () => {
    const root = {
      ...reply,
      id: "welcome",
      parent_id: null,
      node_id: item,
      text: "Readers can join.",
      ts: "2027-01-01T09:00:00Z",
    };
    await serve([root, question, reply, resolve]);
    expect(await latestAgentNote(project, "register")).toEqual({
      text: root.text,
      by: root.agent,
      at: root.ts,
    });
  });

  it("includes the agent reply that resolved a thread once the thread has been reopened", async () => {
    await serve([
      question,
      { ...reply, resolved: true },
      { ...resolve, event: "reopen", resolved: false },
    ]);
    expect(await latestAgentNote(project, "register")).toEqual({
      text: reply.text,
      by: reply.agent,
      at: reply.ts,
    });
  });
});

describe("journey mode in routes and preferences", () => {
  let prefs, write;

  beforeEach(() => {
    prefs = createDaemonStorage({}, null);
    write = vi.spyOn(prefs, "setItem");
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.stubGlobal("fetch", async (input) => {
      const { pathname, searchParams } = new URL(input, location.href);
      if (pathname === "/api/journeys") return Response.json(circles());
      if (searchParams.get("part") === "findings") return Response.json(findingsData([]));
      if (searchParams.get("part") === "graph") return Response.json({ nodes: [], edges: [] });
      if (pathname === "/api/comments") return Response.json({ comments: [], threads: [] });
      return Response.json({ personas: [] });
    });
  });

  async function load(filters) {
    const view = createJourneyView({
      project: () => project,
      prefs,
      onGo: vi.fn(),
      onFilters: vi.fn(),
    });
    if (filters) view.setFilters(filters);
    document.body.replaceChildren(view.el);
    await view.load();
    return view;
  }

  const pressed = () =>
    document.querySelector('[data-map-mode][aria-pressed="true"]').dataset.mapMode;

  it("stores the switch choice and reports it in filters on a fresh load without a route", async () => {
    const first = await load();
    first.el.querySelector('[data-map-mode="split"]').click();
    expect(write).toHaveBeenCalled();
    first.hide();
    const next = await load();
    expect(pressed()).toBe("split");
    expect(analysisRouteFor("journey", next.filters())).toBe("#/analysis?view=split");
  });

  it.each([
    ["bare route", {}],
    ["stage link", { stage: "register" }],
    ["visit link", { visit: "organiser/register" }],
  ])("reads the stored mode without writing it for a %s", async (_name, filters) => {
    const first = await load();
    first.el.querySelector('[data-map-mode="split"]').click();
    first.hide();
    write.mockClear();
    const next = await load(filters);
    expect.soft(pressed()).toBe("split");
    expect.soft(next.filters().view).toBe("split");
    expect(write).not.toHaveBeenCalled();
  });

  it("applies an explicit split route without replacing the stored merged choice", async () => {
    const first = await load();
    for (const mode of ["split", "merged"])
      first.el.querySelector(`[data-map-mode="${mode}"]`).click();
    first.hide();
    write.mockClear();
    const routed = await load({ view: "split" });
    expect(pressed()).toBe("split");
    expect(routed.filters().view).toBe("split");
    expect.soft(write).not.toHaveBeenCalled();
    routed.hide();
    await load();
    expect(pressed()).toBe("merged");
  });
});
