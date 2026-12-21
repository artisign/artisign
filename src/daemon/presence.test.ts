import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ACTIVE_WINDOW_MS, EXPIRY_MS, MAX_ENTRIES, LOCATE_TTL_MS, agentKey, createPresenceRegistry, type AgentPresence } from "./presence.js";
import type { LocatedRepo } from "../workspace/types.js";

const ID_A = "a8d9fcc5-1111-4222-8333-444455556666";
const ID_B = "b8d9fcc5-1111-4222-8333-444455556666";
const call = (tool = "get_project") => ({ tool, kind: "read" as const, ok: true });
const found = (repo: string, branch: string): LocatedRepo => ({ kind: "workspace", repo, branch, worktree: "/w" });

describe("presence registry (ADR-016 §6)", () => {
  let clock: number;
  beforeEach(() => {
    vi.useFakeTimers();
    clock = 1_000_000;
  });
  afterEach(() => vi.useRealTimers());
  const now = (): number => clock;

  it("keys like the preview: bridge id, else name or client, else one shared unnamed", () => {
    expect(agentKey({ id: ID_A, name: "ux" })).toBe(`id:${ID_A}`);
    expect(agentKey({ name: "ux" })).toBe("name:ux");
    expect(agentKey({ client: "claude-code" })).toBe("name:claude-code");
    expect(agentKey(undefined)).toBe("unnamed");
    expect(agentKey({})).toBe("unnamed");
  });

  it("lists two bridges with one name twice and a caller without identity once", () => {
    const reg = createPresenceRegistry({ now });
    reg.record({ id: ID_A, name: "ux" }, call());
    reg.record({ id: ID_B, name: "ux" }, call());
    reg.record(undefined, call());
    reg.record({}, call());
    const agents = reg.snapshot(false);
    expect(agents).toHaveLength(3);
    expect(agents.filter((a) => a.agent === undefined)).toHaveLength(1);
  });

  it("moves the location only on a successful call; a failed one keeps it and refreshes last_at", () => {
    const reg = createPresenceRegistry({ now });
    reg.record({ name: "a" }, { ...call("open_branch"), kind: "write", place: { kind: "repo", repo: "lib", branch: "main" } });
    clock += 5_000;
    reg.record({ name: "a" }, { tool: "push_branch", kind: "write", ok: false, place: { kind: "repo", repo: "other", branch: "x" } });
    expect(reg.snapshot(false)[0]).toMatchObject({ tool: "push_branch", ok: false, repo: "lib", branch: "main", project: null, last_at: clock });
  });

  it("leaves the location alone for a call without a place (list_repos overview)", () => {
    const reg = createPresenceRegistry({ now });
    reg.record({ name: "a" }, { ...call("list_repos"), place: { kind: "repo", repo: "lib", branch: null } });
    reg.record({ name: "a" }, call("list_repos"));
    expect(reg.snapshot(false)[0]).toMatchObject({ repo: "lib", branch: null });
  });

  it("marks active within 60 s, idle after, and drops entries after 30 min", () => {
    const reg = createPresenceRegistry({ now });
    reg.record({ name: "a" }, call());
    clock += ACTIVE_WINDOW_MS;
    expect(reg.snapshot(true)[0]?.active).toBe(true);
    clock += 1;
    expect(reg.snapshot(true)[0]?.active).toBe(false);
    expect(reg.snapshot(false)[0]).not.toHaveProperty("active");
    clock += EXPIRY_MS;
    expect(reg.snapshot(true)).toEqual([]);
  });

  it("holds at most 32 entries, evicting the least recent", () => {
    const reg = createPresenceRegistry({ now });
    for (let i = 0; i < MAX_ENTRIES + 3; i++) {
      reg.record({ name: `agent-${i}` }, call());
      clock += 1;
    }
    const names = reg.snapshot(false).map((a) => a.agent?.name);
    expect(names).toHaveLength(MAX_ENTRIES);
    expect(names).not.toContain("agent-0");
    expect(names).toContain(`agent-${MAX_ENTRIES + 2}`);
  });

  it("locates a project root asynchronously, caches it for 30 s and keeps the previous place until it settles", async () => {
    const locate = vi.fn(async (dir: string) => (dir === "/plain" ? null : found("lib", "feature")));
    const reg = createPresenceRegistry({ now, locate });
    reg.record({ name: "a" }, { ...call("open_branch"), place: { kind: "repo", repo: "old", branch: "b" } });
    reg.record({ name: "a" }, { ...call(), place: { kind: "project", root: "/w/lib/design" } });
    expect(reg.snapshot(false)[0]).toMatchObject({ project: "/w/lib/design", repo: "old", branch: "b" });
    await vi.advanceTimersByTimeAsync(0);
    expect(reg.snapshot(false)[0]).toMatchObject({ project: "/w/lib/design", repo: "lib", branch: "feature" });
    reg.record({ name: "a" }, { ...call(), place: { kind: "project", root: "/w/lib/design" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(locate).toHaveBeenCalledTimes(1);
    clock += LOCATE_TTL_MS + 1;
    reg.record({ name: "a" }, { ...call(), place: { kind: "project", root: "/w/lib/design" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(locate).toHaveBeenCalledTimes(2);
    reg.record({ name: "a" }, { ...call(), place: { kind: "project", root: "/plain" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(reg.snapshot(false)[0]).toMatchObject({ project: "/plain", repo: null, branch: null });
  });

  it("gives every agent that came to the root during a locate its result, and waits for the locate on close", async () => {
    let release!: (value: LocatedRepo) => void;
    const locate = vi.fn(() => new Promise<LocatedRepo>((resolve) => (release = resolve)));
    const reg = createPresenceRegistry({ now, locate });
    reg.record({ name: "first" }, { ...call(), place: { kind: "project", root: "/w/lib/design" } });
    reg.record({ name: "second" }, { ...call(), place: { kind: "project", root: "/w/lib/design" } });
    expect(locate).toHaveBeenCalledTimes(1);
    let closed = false;
    const closing = reg.close().then(() => (closed = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toBe(false);
    release(found("lib", "feature"));
    await closing;
    expect(reg.snapshot(false).map((a) => [a.agent?.name, a.repo, a.branch]).sort()).toEqual([["first", "lib", "feature"], ["second", "lib", "feature"]]);
  });

  it("starts no locate after close", async () => {
    const locate = vi.fn(async () => found("lib", "x"));
    const reg = createPresenceRegistry({ now, locate });
    await reg.close();
    reg.record({ name: "a" }, { ...call(), place: { kind: "project", root: "/x" } });
    expect(locate).not.toHaveBeenCalled();
  });

  it("keeps the previous repo and branch when locate throws", async () => {
    const reg = createPresenceRegistry({ now, locate: async () => Promise.reject(new Error("timeout")) });
    reg.record({ name: "a" }, { ...call("open_branch"), place: { kind: "repo", repo: "lib", branch: "main" } });
    reg.record({ name: "a" }, { ...call(), place: { kind: "project", root: "/x" } });
    await vi.advanceTimersByTimeAsync(0);
    expect(reg.snapshot(false)[0]).toMatchObject({ project: "/x", repo: "lib", branch: "main" });
  });

  it("treats a project root as a folder when there is no locate", () => {
    const reg = createPresenceRegistry({ now });
    reg.record({ name: "a" }, { ...call(), place: { kind: "project", root: "/x" } });
    expect(reg.snapshot(false)[0]).toMatchObject({ project: "/x", repo: null, branch: null });
  });

  it("broadcasts at most one snapshot per second (latest wins), never to nobody, and without `active`", async () => {
    const sent: AgentPresence[][] = [];
    let listening = false;
    const reg = createPresenceRegistry({ now: Date.now, broadcast: (a) => sent.push(a), hasClients: () => listening });
    reg.record({ name: "a" }, call());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toHaveLength(0);
    listening = true;
    reg.record({ name: "a" }, call());
    for (let i = 0; i < 10; i++) reg.record({ name: `b${i}` }, call());
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toHaveLength(11);
    expect(sent[1]![0]).not.toHaveProperty("active");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toHaveLength(2);
    await reg.close();
  });
});
