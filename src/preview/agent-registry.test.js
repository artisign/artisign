// CHR-1342 — the agent registry and the group arithmetic behind the avatars (design CHR-1340, tag note `chr-1340`).
import { describe, it, expect } from "vitest";
import { IDLE_AFTER_MS } from "./agent-bar.js";
import { READ_HIGHLIGHT_MS, WRITE_HIGHLIGHT_MS, WRITE_RERENDER_GRACE_MS } from "./activity.js";
import { agentKey, agentName, agentInitial, agentClientLine, createAgentRegistry, agentView, nextViewChange, describeStack, buildSpots, AGENT_SLOTS } from "./agent-registry.js";

const ev = (agent, over = {}) => ({ tool: "get_node", kind: "read", ok: true, target: { kind: "screen", name: "home" }, nodes: [], at: 1000, agent, ...over });

describe("identity", () => {
  it("tells agents apart by bridge id, else by name, and has one unnamed agent for events without any", () => {
    expect(agentKey({ id: "b1", name: "ux" })).toBe("id:b1");
    expect(agentKey({ name: "ux", client: "Claude Code" })).toBe("name:ux");
    expect(agentKey({ client: "Claude Code" })).toBe("name:Claude Code");
    expect(agentKey(undefined)).toBe("unnamed");
    expect(agentKey({})).toBe("unnamed");
  });

  it("goes by the role, else the client, else Agent", () => {
    expect(agentName({ name: "builder", client: "Claude Code" })).toBe("builder");
    expect(agentName({ client: "Claude Code" })).toBe("Claude Code");
    expect(agentName(undefined)).toBe("Agent");
  });

  it("shows the first letter, upper-cased", () => {
    expect(agentInitial("ux")).toBe("U");
    expect(agentInitial("Claude Code")).toBe("C");
    expect(agentInitial("  builder")).toBe("B");
    expect(agentInitial("")).toBe("A");
  });
});

describe("colour slots", () => {
  it("gives the first free slot in connection order and keeps it for the session", () => {
    const registry = createAgentRegistry();
    const slots = ["ux", "builder", "pm"].map((name) => registry.record(ev({ name })).slot);
    expect(slots).toEqual([1, 2, 3]);
    expect(registry.record(ev({ name: "ux" }, { at: 2000 })).slot).toBe(1);
    expect(registry.record(ev({ name: "pm" }, { at: 2000 })).slot).toBe(3);
    expect(registry.entries()).toHaveLength(3);
  });

  it("wraps the 6th agent to slot 1", () => {
    const registry = createAgentRegistry();
    const slots = ["a", "b", "c", "d", "e", "f", "g"].map((name) => registry.record(ev({ name })).slot);
    expect(slots).toEqual([1, 2, 3, 4, 5, 1, 2]);
    expect(AGENT_SLOTS).toBe(5);
  });

  it("starts over after a reset", () => {
    const registry = createAgentRegistry();
    registry.record(ev({ name: "ux" }));
    registry.record(ev({ name: "pm" }));
    registry.reset();
    expect(registry.entries()).toEqual([]);
    expect(registry.record(ev({ name: "pm" })).slot).toBe(1);
  });

  it("one agent never shows twice: the same id with another name is still one entry", () => {
    const registry = createAgentRegistry();
    registry.record(ev({ id: "b1", name: "ux" }));
    const entry = registry.record(ev({ id: "b1", name: "designer" }, { at: 2000 }));
    expect(registry.entries()).toHaveLength(1);
    expect(entry.name).toBe("designer");
  });

  it("an event without an agent is one unnamed agent", () => {
    const registry = createAgentRegistry();
    registry.record(ev(undefined));
    const entry = registry.record(ev(undefined, { at: 2000 }));
    expect(registry.entries()).toHaveLength(1);
    expect(entry.name).toBe("Agent");
    expect(agentView(entry, 2000).initial).toBe("A");
  });
});

describe("agentView", () => {
  const entry = (over) => ({ key: "name:ux", name: "ux", slot: 1, order: 0, last: ev({ name: "ux" }, over) });

  it("shows the reading badge for as long as the read highlight shows, then rests", () => {
    expect(agentView(entry(), 1000 + READ_HIGHLIGHT_MS - 1).variant).toBe("reading");
    expect(agentView(entry(), 1000 + READ_HIGHLIGHT_MS).variant).toBe("present");
  });

  it("shows the writing badge for as long as the write highlight shows", () => {
    const write = entry({ kind: "write" });
    expect(agentView(write, 1000 + WRITE_HIGHLIGHT_MS - 1).variant).toBe("writing");
    expect(agentView(write, 1000 + WRITE_HIGHLIGHT_MS).variant).toBe("present");
  });

  it("keeps the failed badge until the agent's next call", () => {
    const failed = entry({ ok: false, kind: "write" });
    expect(agentView(failed, 1000 + 30_000).variant).toBe("failed");
  });

  it("is idle after the Agent bar's idle time, not before", () => {
    expect(agentView(entry(), 1000 + IDLE_AFTER_MS).idle).toBe(false);
    expect(agentView(entry(), 1000 + IDLE_AFTER_MS + 1).idle).toBe(true);
  });
});

describe("nextViewChange", () => {
  const entries = (...ats) => ats.map((at, i) => ({ key: `k${i}`, name: "x", slot: 1, order: i, last: ev({}, { at }) }));

  it("is the next badge expiry, write grace end or idle moment after now, earliest first", () => {
    expect(nextViewChange(entries(1000), 1100)).toBe(1000 + WRITE_RERENDER_GRACE_MS);
    expect(nextViewChange(entries(1000), 1000 + WRITE_RERENDER_GRACE_MS)).toBe(1000 + READ_HIGHLIGHT_MS);
    expect(nextViewChange(entries(1000), 1000 + READ_HIGHLIGHT_MS)).toBe(1000 + IDLE_AFTER_MS + 1);
    const write = [{ key: "k", name: "x", slot: 1, order: 0, last: ev({}, { kind: "write" }) }];
    expect(nextViewChange(write, 1000 + WRITE_RERENDER_GRACE_MS)).toBe(1000 + WRITE_HIGHLIGHT_MS);
    expect(nextViewChange(write, 1000 + WRITE_HIGHLIGHT_MS)).toBe(1000 + IDLE_AFTER_MS + 1);
  });

  it("takes the earliest over all agents and ignores the ones already idle", () => {
    expect(nextViewChange(entries(1000, 1500), 1100)).toBe(2000);
    expect(nextViewChange(entries(1000), 1000 + IDLE_AFTER_MS + 1)).toBeNull();
    expect(nextViewChange([], 0)).toBeNull();
  });
});

const view = (name, over = {}) => ({ key: `name:${name}`, name, initial: name[0].toUpperCase(), slot: 1, order: 0, variant: "present", idle: false, event: ev({ name }), ...over });

describe("describeStack", () => {
  it("one agent: its name on the flag and a full sentence", () => {
    const stack = describeStack([view("ux", { variant: "writing" })], "new-order on home");
    expect(stack).toMatchObject({ more: 0, flag: "ux", label: "ux is writing new-order on home" });
    expect(describeStack([view("ux", { variant: "reading" })], "the whole screen of home").label).toBe("ux is reading the whole screen of home");
    expect(describeStack([view("ux", { variant: "failed" })], "home").label).toBe("ux's last call failed at home");
    expect(describeStack([view("ux")], "home").label).toBe("ux is at home");
  });

  it("two or three agents: all shown, the flag counts the others, one label lists them newest first", () => {
    const two = describeStack([view("pm"), view("ux", { variant: "reading" })], "home");
    expect(two.shown.map((a) => a.name)).toEqual(["pm", "ux"]);
    expect(two).toMatchObject({ more: 0, flag: "ux and 1 more", label: "2 agents on home: ux reading and pm" });
    const three = describeStack([view("a"), view("b"), view("c")], "home");
    expect(three.label).toBe("3 agents on home: c, b and a");
  });

  it("more than three: the newest three show, the rest are a +n, the newest stays rightmost", () => {
    const four = describeStack([view("a"), view("b"), view("c"), view("d", { variant: "reading" })], "home");
    expect(four.shown.map((x) => x.name)).toEqual(["b", "c", "d"]);
    expect(four.more).toBe(1);
    expect(four.flag).toBe("d and 3 more");
    expect(four.label).toBe("4 agents on home: d reading, c, b and 1 more");
    expect(describeStack([1, 2, 3, 4, 5, 6].map((n) => view(`n${n}`)), "home").more).toBe(3);
  });
});

describe("buildSpots", () => {
  const at = (name, when, over = {}) => ({ view: view(name, { event: ev({ name }, { at: when }) }), surface: "canvas:home", anchorId: "home#btn", x: 10, y: 20, where: "btn on home", ...over });

  it("groups agents at one anchor into a stack, oldest call first", () => {
    const [spot] = buildSpots([at("b", 2000), at("a", 1000), at("c", 3000)]);
    expect(spot.agents.map((a) => a.name)).toEqual(["a", "b", "c"]);
    expect(spot).toMatchObject({ key: "stack:canvas:home|home#btn", x: 10, y: 20, align: "start" });
  });

  it("carries noFlag from the placement (CHR-1345: a persona's or data object's line shows the avatars alone)", () => {
    expect(buildSpots([at("a", 1000)])[0].noFlag).toBe(false);
    expect(buildSpots([at("a", 1000, { noFlag: true })])[0].noFlag).toBe(true);
  });

  it("keeps an agent that is alone as one element across its moves, and puts two anchors apart", () => {
    const first = buildSpots([at("a", 1000)]);
    const moved = buildSpots([at("a", 2000, { anchorId: "home#other", x: 50 })]);
    expect(first[0].key).toBe("agent:name:a");
    expect(moved[0].key).toBe(first[0].key);
    expect(moved[0].anchorId).not.toBe(first[0].anchorId);
    expect(buildSpots([at("a", 1000), at("b", 2000, { anchorId: "home#other" })])).toHaveLength(2);
  });

  it("separates surfaces: the same anchor id on two surfaces is two spots", () => {
    expect(buildSpots([at("a", 1000), at("b", 1000, { surface: "board" })])).toHaveLength(2);
  });

  it("carries the end alignment of a placement", () => {
    expect(buildSpots([at("a", 1000, { align: "end" })])[0].align).toBe("end");
  });
});

describe("agentClientLine", () => {
  const entries = (...agents) => {
    const registry = createAgentRegistry();
    for (const agent of agents) registry.record(ev(agent));
    return registry.entries();
  };

  it("a role shows its client after the name", () => {
    const [ux] = entries({ id: "b1", name: "ux", client: "Claude Code" });
    expect(agentClientLine(ux, [ux])).toBe("Claude Code");
  });

  it("an agent that goes by its client has no second line, unless another agent goes by the same name: then its session id tells them apart", () => {
    const alone = entries({ id: "3f2a1111", name: "Claude Code", client: "Claude Code" });
    expect(agentClientLine(alone[0], alone)).toBe("");
    const both = entries({ id: "3f2a1111", name: "Claude Code", client: "Claude Code" }, { id: "9c0b2222", name: "Claude Code", client: "Claude Code" });
    expect(both.map((e) => agentClientLine(e, both))).toEqual(["session 3f2a", "session 9c0b"]);
  });

  it("says nothing for an agent without an identity", () => {
    const [none] = entries(undefined);
    expect(agentClientLine(none, [none])).toBe("");
  });
});
