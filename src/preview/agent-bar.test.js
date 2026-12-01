import { describe, it, expect } from "vitest";
import { agentStatus, writingScreen, rosterRows, IDLE_AFTER_MS } from "./agent-bar.js";
import { createAgentRegistry, agentView } from "./agent-registry.js";

const NOW = 1_000_000;
const write = { tool: "write_html", kind: "write", ok: true, target: { kind: "screen", name: "home" }, nodes: [], at: NOW - 1000 };
const status = (over = {}) => {
  const s = agentStatus({ feed: [write], follow: { enabled: true, paused: false }, connected: true, now: NOW, exists: () => true, ...over });
  return { ...s, said: `${s.text.before}${s.text.name ?? ""}${s.text.after}` };
};

describe("agentStatus", () => {
  it("says what the agent is doing now from the newest feed entry", () => {
    expect(status()).toMatchObject({ look: "active", said: "Writing home", detail: "Following: the canvas shows each screen the agent touches" });
  });

  it("is idle with an empty feed, and idle once the newest entry is older than the timeout", () => {
    expect(status({ feed: [] })).toMatchObject({ look: "idle", said: "Idle", detail: "No agent call in this session yet" });
    const old = { ...write, at: NOW - IDLE_AFTER_MS - 1000 };
    expect(status({ feed: [old] })).toMatchObject({ look: "idle", said: "Idle", detail: "Last activity 1 min ago" });
    expect(status({ feed: [{ ...write, at: NOW - IDLE_AFTER_MS + 1000 }] }).look).toBe("active");
  });

  it("waits for the connection while the live connection is down, even with a fresh entry", () => {
    expect(status({ connected: false })).toMatchObject({ look: "active", said: "Waiting for the connection", detail: "Last activity now" });
    expect(status({ connected: false, feed: [] }).detail).toBe("No agent call in this session yet");
  });

  it("explains a paused follow and a follow that is off", () => {
    expect(status({ follow: { enabled: true, paused: true } }).detail).toBe("You moved away, so the canvas stays where you are");
    expect(status({ follow: { enabled: false, paused: false } }).detail).toBe("Follow is off, the canvas stays where you are");
  });

  it("names the mockup row cue while following a mockup", () => {
    const mockup = { ...write, tool: "write_mockup", target: { kind: "mockup", name: "orders-layout" } };
    expect(status({ feed: [mockup] })).toMatchObject({ said: "Writing mockup orders-layout", detail: "Following: mockups have no node ids, so the row lights up" });
  });

  it("says a failed call and a gone target as they are", () => {
    expect(status({ feed: [{ ...write, ok: false }] }).said).toBe("Could not write home");
    expect(status({ exists: () => false, feed: [{ ...write, tool: "get_screen", kind: "read" }] }).said).toBe("Reading home, which no longer exists");
  });
});

describe("writingScreen", () => {
  const state = (over = {}) => ({ feed: [write], connected: true, now: NOW, ...over });
  it("is the screen of the newest feed entry when it is a recent screen write that worked", () => {
    expect(writingScreen(state())).toBe("home");
  });
  it("is nobody once the agent went idle, while the connection is down, or for a read", () => {
    expect(writingScreen(state({ now: NOW + IDLE_AFTER_MS + 5000 }))).toBeNull();
    expect(writingScreen(state({ connected: false }))).toBeNull();
    expect(writingScreen(state({ feed: [{ ...write, kind: "read", tool: "get_screen" }] }))).toBeNull();
    expect(writingScreen(state({ feed: [] }))).toBeNull();
  });
  it("is nobody for a failed write, a delete, or a write that is not on a screen", () => {
    expect(writingScreen(state({ feed: [{ ...write, ok: false }] }))).toBeNull();
    expect(writingScreen(state({ feed: [{ ...write, tool: "delete_entity" }] }))).toBeNull();
    expect(writingScreen(state({ feed: [{ ...write, target: { kind: "mockup", name: "m" } }] }))).toBeNull();
  });
});

describe("agentStatus naming the agent (CHR-1343)", () => {
  const ux = { name: "ux" };
  const said = (s) => `${s.text.agent ? `${s.text.agent} ` : ""}${s.text.before}${s.text.name ?? ""}${s.text.after}`;
  const named = (over = {}) => {
    const s = agentStatus({ feed: [write], follow: { enabled: false, paused: false }, connected: true, now: NOW, exists: () => true, agent: ux, ...over });
    return { ...s, said: said(s) };
  };

  it("Follow on: 'Following ux', and the line under it says what the agent does", () => {
    expect(named({ follow: { enabled: true, paused: false } })).toMatchObject({ look: "active", said: "Following ux", detail: "Writing home" });
  });

  it("Follow off: 'ux is writing home', and the line under it is the node, else the follow note", () => {
    expect(named()).toMatchObject({ said: "ux is writing home", detail: "Follow is off, the canvas stays where you are" });
    expect(named({ feed: [{ ...write, tool: "patch_html", nodes: ["home.btn"] }] }).detail).toBe("btn");
  });

  it("Follow paused: the agent is named, the note says why the canvas stays", () => {
    expect(named({ follow: { enabled: true, paused: true } })).toMatchObject({ said: "ux is writing home", detail: "You moved away, so the canvas stays where you are" });
  });

  it("a failed call and a target that is gone", () => {
    expect(named({ feed: [{ ...write, ok: false }] }).said).toBe("ux could not write home");
    expect(named({ exists: () => false }).said).toBe("ux is writing home, which no longer exists");
  });

  it("idle and offline say what they said before, whoever the agent is", () => {
    expect(named({ feed: [{ ...write, at: NOW - IDLE_AFTER_MS - 1000 }] })).toMatchObject({ look: "idle", said: "Idle" });
    expect(named({ connected: false }).said).toBe("Waiting for the connection");
  });
});

describe("rosterRows (CHR-1343)", () => {
  const registry = createAgentRegistry();
  const event = (agent, over) => ({ tool: "get_screen", kind: "read", ok: true, target: { kind: "screen", name: "home" }, nodes: [], at: NOW - 1000, agent, ...over });
  registry.record(event({ id: "b1", name: "ux", client: "Claude Code" }));
  registry.record(event({ id: "b2", name: "builder", client: "Claude Code" }, { ok: false, target: { kind: "screen", name: "cart" } }));
  registry.record(event({ id: "b3", name: "pm", client: "Claude Code" }, { at: NOW - IDLE_AFTER_MS - 120_000, target: null, tool: "get_design_system" }));
  const entries = registry.entries();
  const agents = entries.map((entry) => ({ view: agentView(entry, NOW), place: "on the canvas" }));

  it("one row per agent in connection order: the dashed seat while it works, its avatar once it is idle", () => {
    const rows = rosterRows({ agents, entries, followedKey: null, now: NOW });
    expect(rows.map((r) => [r.name, r.client, r.variant, r.seat.variant, r.status, r.label])).toEqual([
      ["ux", "Claude Code", "default", "away", "Reading home", "ux, on the canvas"],
      ["builder", "Claude Code", "failed", "away", "Could not read cart", "builder, on the canvas"],
      ["pm", "Claude Code", "idle", "present", "Idle for 3 min", "pm, idle"],
    ]);
  });

  it("the followed agent's row is followed; a failed idle agent keeps the '!'", () => {
    const rows = rosterRows({ agents, entries, followedKey: agents[0].view.key, now: NOW });
    expect(rows[0].variant).toBe("followed");
    const failedIdle = agents.map((a) => (a.view.key === agents[1].view.key ? { ...a, view: { ...a.view, idle: true } } : a));
    const row = rosterRows({ agents: failedIdle, entries, followedKey: null, now: NOW })[1];
    expect([row.variant, row.seat.variant]).toEqual(["failed", "failed"]);
  });
});
