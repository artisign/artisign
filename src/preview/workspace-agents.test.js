// CHR-1453 — the presence rules of the Open view, from the use cases see-agent-presence and see-all-agents (ADR-016 §6): which
// agent is active or idle, when one drops out, which row it belongs to, and the words that describe it.
import { describe, it, expect } from "vitest";
import { IDLE_AFTER_MS } from "./agent-bar.js";
import { ageText, countText, createWorkspaceAgents, describeAgents, HIDE_AFTER_MS, inBranch, inFolder, inRepo, placeText, stateWord, clientLine } from "./workspace-agents.js";

const NOW = 1_800_000_000_000;
const presence = (over = {}) => ({ agent: { id: "b1", name: "Dex", client: "Claude Code" }, last_at: NOW - 1000, tool: "write_html", kind: "write", ok: true, project: "/ws/library-app/feature%2Floan/design", repo: "library-app", branch: "feature/loan-reminders", ...over });
const entriesOf = (list, now = NOW) => {
  const reg = createWorkspaceAgents();
  reg.set(list);
  return reg.entries(now);
};

describe("use case see-agent-presence: active and idle", () => {
  it("an agent is active up to IDLE_AFTER_MS after its last call and idle after that, still shown", () => {
    const [a] = entriesOf([presence({ last_at: NOW - IDLE_AFTER_MS })]);
    expect(a.active).toBe(true);
    const [b] = entriesOf([presence({ last_at: NOW - IDLE_AFTER_MS - 1 })]);
    expect(b.active).toBe(false);
    expect(b.variant).toBe("present");
  });

  it("computes active from last_at, not from the field the daemon sent", () => {
    const [a] = entriesOf([presence({ last_at: NOW - 5 * 60_000, active: true })]);
    expect(a.active).toBe(false);
  });

  it("hides an agent 30 minutes after its last call", () => {
    expect(entriesOf([presence({ last_at: NOW - HIDE_AFTER_MS })])).toHaveLength(1);
    expect(entriesOf([presence({ last_at: NOW - HIDE_AFTER_MS - 1 })])).toHaveLength(0);
  });

  it("maps the last call to the avatar: write is writing, read is reading, a failed call is failed, idle is plain", () => {
    expect(entriesOf([presence({ kind: "write" })])[0].variant).toBe("writing");
    expect(entriesOf([presence({ kind: "read", tool: "get_screen" })])[0].variant).toBe("reading");
    expect(entriesOf([presence({ ok: false })])[0].variant).toBe("failed");
    expect(entriesOf([presence({ ok: false, last_at: NOW - 120_000 })])[0].variant).toBe("present");
  });

  it("tells when the picture changes by itself: the next idle or drop-out", () => {
    const reg = createWorkspaceAgents();
    expect(reg.nextChange(NOW)).toBeNull();
    reg.set([presence({ last_at: NOW - 10_000 })]);
    expect(reg.nextChange(NOW)).toBe(IDLE_AFTER_MS - 10_000 + 1);
    reg.set([presence({ last_at: NOW - 2 * IDLE_AFTER_MS })]);
    expect(reg.nextChange(NOW)).toBe(HIDE_AFTER_MS - 2 * IDLE_AFTER_MS + 1);
    reg.set([presence({ last_at: NOW - HIDE_AFTER_MS - 5 })]);
    expect(reg.nextChange(NOW)).toBeNull();
  });

  it("a snapshot replaces the list: an agent that is gone from it is gone", () => {
    const reg = createWorkspaceAgents();
    reg.set([presence(), presence({ agent: { id: "b2", name: "Coda", client: "Codex" } })]);
    expect(reg.entries(NOW)).toHaveLength(2);
    reg.set([presence()]);
    expect(reg.entries(NOW).map((e) => e.name)).toEqual(["Dex"]);
    reg.set(undefined);
    expect(reg.entries(NOW)).toEqual([]);
  });
});

describe("use case see-all-agents: the list", () => {
  it("lists active agents first, each group with the most recent call first", () => {
    const list = [
      presence({ agent: { id: "idle", name: "Rook" }, last_at: NOW - 4 * 60_000 }),
      presence({ agent: { id: "a", name: "Coda" }, kind: "read", last_at: NOW - 40_000 }),
      presence({ agent: { id: "b", name: "Dex" }, last_at: NOW - 2000 }),
    ];
    expect(entriesOf(list).map((e) => e.name)).toEqual(["Dex", "Coda", "Rook"]);
  });

  it("calls a caller without identity Agent, says no name was sent, and keeps two sessions with one name apart by client", () => {
    const entries = entriesOf([presence({ agent: undefined }), presence({ agent: { id: "x1y2z3", name: "Dex", client: "Codex" } }), presence({ agent: { id: "b1", name: "Dex", client: "Claude Code" } })]);
    const unnamed = entries.find((e) => e.key === "unnamed");
    expect(unnamed.name).toBe("Agent");
    expect(unnamed.initial).toBe("A");
    expect(clientLine(unnamed, entries)).toBe("no name sent");
    const dexes = entries.filter((e) => e.name === "Dex");
    expect(dexes.map((e) => clientLine(e, entries)).sort()).toEqual(["Claude Code", "Codex"]);
  });

  it("an agent known only by its client has no client line, unless another agent goes by the same name", () => {
    const solo = entriesOf([presence({ agent: { id: "q1w2e3", client: "Codex" } })]);
    expect(solo[0].name).toBe("Codex");
    expect(clientLine(solo[0], solo)).toBe("");
    const twins = entriesOf([presence({ agent: { id: "q1w2e3", client: "Codex" } }), presence({ agent: { id: "r4t5y6", client: "Codex" } })]);
    expect(twins.map((e) => clientLine(e, twins)).sort()).toEqual(["session q1w2", "session r4t5"]);
  });

  it("gives the first free of five colour slots in order of first appearance, and keeps it", () => {
    const reg = createWorkspaceAgents();
    const a = presence({ agent: { id: "a" }, last_at: NOW - 3000 });
    const b = presence({ agent: { id: "b" }, last_at: NOW - 2000 });
    reg.set([b, a]);
    const slots = Object.fromEntries(reg.entries(NOW).map((e) => [e.key, e.slot]));
    expect(slots).toEqual({ "id:a": 1, "id:b": 2 });
    const c = presence({ agent: { id: "c" }, last_at: NOW - 1000 });
    reg.set([c, b]); // a left
    reg.set([c, b, a]);
    const again = Object.fromEntries(reg.entries(NOW).map((e) => [e.key, e.slot]));
    expect(again["id:b"]).toBe(2);
    expect(again["id:c"]).toBe(1);
    expect(again["id:a"]).toBe(3);
  });

  it("wraps after five agents", () => {
    const reg = createWorkspaceAgents();
    reg.set(Array.from({ length: 6 }, (_, i) => presence({ agent: { id: `x${i}` }, last_at: NOW - (6 - i) * 1000 })));
    expect(reg.entries(NOW).map((e) => e.slot).sort()).toEqual([1, 1, 2, 3, 4, 5]);
  });

  it("words: state, age, counts", () => {
    const [w, r, f, i] = entriesOf([presence(), presence({ agent: { id: "r" }, kind: "read" }), presence({ agent: { id: "f" }, ok: false }), presence({ agent: { id: "i" }, last_at: NOW - 4 * 60_000 })]).sort((a, b) => a.key.localeCompare(b.key));
    expect([stateWord(i, NOW), stateWord(r, NOW), stateWord(f, NOW), stateWord(w, NOW)].sort()).toEqual(["Idle for 4 min", "Last call failed", "Reading", "Writing"].sort());
    expect(ageText(1000)).toBe("just now");
    expect(ageText(20_000)).toBe("20 s ago");
    expect(ageText(4 * 60_000)).toBe("4 min ago");
    expect(ageText(3 * 3_600_000)).toBe("3 h ago");
    expect(countText(entriesOf([presence(), presence({ agent: { id: "i" }, last_at: NOW - 4 * 60_000 })]))).toBe("1 active · 1 idle");
    expect(countText([])).toBe("None");
    expect(countText(entriesOf([presence()]))).toBe("1 active");
  });
});

describe("which row an agent belongs to", () => {
  const dex = entriesOf([presence()])[0];
  const folderAgent = entriesOf([presence({ agent: { id: "p" }, repo: null, branch: null, project: "/home/me/Sites/portfolio/web" })])[0];
  const repoOnly = entriesOf([presence({ agent: { id: "r" }, branch: null, project: null, tool: "list_repos", kind: "read" })])[0];

  it("a repository row takes every agent of that repository; a branch row only those in that branch", () => {
    expect(inRepo(dex, "library-app")).toBe(true);
    expect(inRepo(dex, "marketing-site")).toBe(false);
    expect(inBranch(dex, "library-app", "feature/loan-reminders")).toBe(true);
    expect(inBranch(dex, "library-app", "main")).toBe(false);
  });

  it("an agent that read the repository without a branch is on the repository row only", () => {
    expect(inRepo(repoOnly, "library-app")).toBe(true);
    expect(inBranch(repoOnly, "library-app", "main")).toBe(false);
  });

  it("an agent outside git belongs to the folder group that holds its project", () => {
    const group = (path, ...roots) => ({ path, projects: roots.map((root) => ({ root })) });
    expect(inFolder(folderAgent, group("/home/me/Sites/portfolio", folderAgent.project))).toBe(true);
    expect(inFolder(folderAgent, group("/home/me/Sites/other", "/home/me/Sites/other/web"))).toBe(false);
    expect(inFolder(dex, group("/ws/library-app", "/ws/library-app/design"))).toBe(false);
  });

  it("a folder group claims only the exact project roots it lists, never the projects of a nested group", () => {
    const outer = { path: "/home/me/Sites", projects: [{ root: "/home/me/Sites/shop" }] };
    const nested = { path: "/home/me/Sites/shop/apps", projects: [{ root: "/home/me/Sites/shop/apps/admin" }] };
    const inNested = { ...folderAgent, project: "/home/me/Sites/shop/apps/admin" };
    expect(inFolder(inNested, nested)).toBe(true);
    expect(inFolder(inNested, outer)).toBe(false);
  });

  it("says where in words", () => {
    const names = { repoName: (id) => (id === "/home/me/code/cafe-website" ? "cafe-website" : id), folderName: () => "portfolio" };
    expect(placeText(dex, names)).toBe("library-app › feature/loan-reminders");
    expect(placeText(repoOnly, names)).toBe("library-app");
    expect(placeText(folderAgent, names)).toBe("portfolio");
    expect(placeText({ ...dex, repo: "/home/me/code/cafe-website", branch: "design/menu-page" }, names)).toBe("cafe-website › design/menu-page");
  });
});

describe("describeAgents: the avatars of one row", () => {
  const four = entriesOf([1, 2, 3, 4].map((n) => presence({ agent: { id: `a${n}`, name: ["Ann", "Bo", "Cy", "Di"][n - 1] }, last_at: NOW - (5 - n) * 1000 })));

  it("shows at most three avatars, newest rightmost, and a +n for the rest", () => {
    const stack = describeAgents(four, "library-app");
    expect(stack.shown.map((a) => a.name)).toEqual(["Bo", "Cy", "Di"]);
    expect(stack.more).toBe(1);
  });

  it("names every agent and what it does in one label", () => {
    expect(describeAgents(four, "library-app").label).toBe("Di is writing, Cy is writing, Bo is writing and Ann is writing in library-app");
    const coda = entriesOf([presence({ agent: { id: "c", name: "Coda" }, kind: "read" })]);
    expect(describeAgents(coda, "design/login").label).toBe("Coda is reading in design/login");
  });

  it("says idle for an idle agent and failed for a failed call", () => {
    const list = entriesOf([presence({ agent: { id: "i", name: "Agent" }, last_at: NOW - 4 * 60_000 }), presence({ agent: { id: "f", name: "Mira" }, ok: false })]);
    expect(describeAgents(list, "portfolio").label).toBe("Mira's last call failed and Agent is idle in portfolio");
  });

  it("adds the client when two agents share a name", () => {
    const list = entriesOf([presence({ agent: { id: "1", name: "Dex", client: "Claude Code" } }), presence({ agent: { id: "2", name: "Dex", client: "Codex" } })]);
    expect(describeAgents(list, "x").label).toContain("Dex (Claude Code)");
    expect(describeAgents(list, "x").label).toContain("Dex (Codex)");
  });
});
