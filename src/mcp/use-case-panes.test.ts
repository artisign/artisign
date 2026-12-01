import { describe, it, expect, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { setupProject, type ProjectFixture } from "../tools/test-fixtures.js";
import type { ActivityEvent } from "./activity.js";
import { createMcpServer } from "./server.js";

const step = (id: string, action: string) => ({ id, actor: "reader", action });
const book = (extra: Record<string, unknown> = {}) => ({
  id: "borrow-book",
  title: "Borrow a book",
  goal: "Take a book home",
  inputs: [{ object: "loan", example: { status: "none" } }],
  outputs: [{ object: "loan", example: { status: "open" } }],
  steps: [step("find", "Finds the book"), step("scan", "Scans the card"), step("leave", "Leaves")],
  ...extra,
});

describe("use case panes on the activity event (CHR-1349)", () => {
  let fx: ProjectFixture;
  let client: Client | undefined;
  let events: ActivityEvent[];
  afterEach(async () => {
    await client?.close();
    await fx.cleanup();
  });

  async function connect(withSink = true): Promise<void> {
    fx = await setupProject();
    events = [];
    const server = createMcpServer(fx.store, undefined, withSink ? { broadcastActivity: (e) => events.push(e) } : undefined);
    const [c, s] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([client.connect(c), server.connect(s)]);
  }
  const set = (args: Record<string, unknown>) => client!.callTool({ name: "set_use_cases", arguments: args });
  const last = () => events[events.length - 1]!;

  it("names the one step a whole-array rewrite really changed", async () => {
    await connect();
    await set({ use_cases: [book()] });
    expect(last().nodes).toEqual(["use_case:borrow-book.header"]); // a new case: its header
    await set({ use_cases: [book({ steps: [step("find", "Finds the book"), step("scan", "Scans the card and the book"), step("leave", "Leaves")] })] });
    expect(last()).toMatchObject({ tool: "set_use_cases", ok: true, target: { kind: "use_case", name: "borrow-book" }, nodes: ["use_case:borrow-book.step:scan"] });
  });

  it("names the panes of the fields in storyboard order, every changed pane once", async () => {
    await connect();
    await set({ use_cases: [book()] });
    await set({ use_cases: [book({ title: "Borrow", goal: "Leave with a book", outputs: [{ object: "loan", example: { status: "late" } }], steps: [step("find", "Finds it"), step("scan", "Scans the card"), step("leave", "Leaves")] })] });
    expect(last().nodes).toEqual(["use_case:borrow-book.header", "use_case:borrow-book.goal", "use_case:borrow-book.step:find", "use_case:borrow-book.outputs"]);
  });

  it("names branch steps and the branch itself", async () => {
    await connect();
    const branch = (note: string, title = "Card unreadable") => ({ id: "no-card", title, from: "find", when: [{ subject: "card", property: "state", value: "broken" }], steps: [{ id: "desk", actor: "reader", action: "Asks the desk", note }] });
    const first = await set({ use_cases: [book({ branches: [branch("a")] })] });
    expect(first.isError, JSON.stringify(first.content)).not.toBe(true);
    await set({ use_cases: [book({ branches: [branch("b")] })] });
    expect(last().nodes).toEqual(["use_case:borrow-book.step:desk"]);
    await set({ use_cases: [book({ branches: [branch("b", "Card broken")] })] });
    expect(last().nodes).toEqual(["use_case:borrow-book.branch:no-card"]);
  });

  it("says header for a change with no pane of its own (a removed step) and names nothing when nothing changed", async () => {
    await connect();
    await set({ use_cases: [book()] });
    await set({ use_cases: [book({ steps: [step("find", "Finds the book"), step("leave", "Leaves")] })] });
    expect(last().nodes).toEqual(["use_case:borrow-book.header"]);
    await set({ use_cases: [book({ steps: [step("find", "Finds the book"), step("leave", "Leaves")] })] });
    expect(last().nodes).toEqual([]);
  });

  it("names every changed item of a multi-item write, and a persona or data object by id", async () => {
    await connect();
    await set({ personas: [{ id: "reader", name: "Reader" }, { id: "clerk", name: "Clerk" }], data_objects: [{ id: "loan", name: "Loan", fields: [{ name: "status", type: "string" }] }], use_cases: [book(), book({ id: "return-book", title: "Return a book" })] });
    expect(last().target).toBeNull();
    expect(last().nodes).toEqual(["use_case:borrow-book.header", "use_case:return-book.header", "persona:reader", "persona:clerk", "data_object:loan"]);
    await set({ personas: [{ id: "reader", name: "Reader", role: "Member" }, { id: "clerk", name: "Clerk" }], use_cases: [book({ goal: "Go home" }), book({ id: "return-book", title: "Return a book" })] });
    expect(last().nodes).toEqual(["use_case:borrow-book.goal", "persona:reader"]);
  });

  it("puts the starting state on the World pane, where the storyboard shows it", async () => {
    await connect();
    await set({ data_objects: [{ id: "loan", name: "Loan", fields: [{ name: "status", type: "string" }] }], use_cases: [book()] });
    await set({ use_cases: [book({ state: [{ subject: "loan", property: "status", value: "none" }] })] });
    expect(last().ok, JSON.stringify(last())).toBe(true);
    expect(last().nodes).toEqual(["use_case:borrow-book.world"]);
  });

  it("names the panes of a variant", async () => {
    await connect();
    const variant = (goal: string) => ({ id: "late", title: "Late", when: { speed: ["slow"] }, goal, steps: [{ op: "replace", step_id: "scan", step: step("scan", goal) }] });
    await set({ personas: [{ id: "reader", name: "Reader" }], dimensions: [{ id: "speed", name: "Speed", values: [{ id: "slow", label: "Slow" }] }], use_cases: [book({ variants: [variant("a")] })] });
    expect(last().ok, JSON.stringify(last())).toBe(true);
    await set({ use_cases: [book({ variants: [variant("b")] })] });
    expect(last().nodes).toEqual(["use_case:borrow-book#late.goal", "use_case:borrow-book#late.step:scan"]);
  });

  it("names the personas a generate_personas call created, and nothing for a dry run", async () => {
    await connect();
    await set({ dimensions: [{ id: "tech", name: "Tech", values: [{ id: "low", label: "Low" }, { id: "high", label: "High" }] }] });
    await client!.callTool({ name: "generate_personas", arguments: { dry_run: true } });
    expect(last()).toMatchObject({ tool: "generate_personas", kind: "read", nodes: [] });
    const made = await client!.callTool({ name: "generate_personas", arguments: {} });
    expect(made.isError, JSON.stringify(made.content)).not.toBe(true);
    expect(last().kind).toBe("write");
    expect(last().nodes.length).toBeGreaterThan(0);
    expect(last().nodes.every((n) => n.startsWith("persona:"))).toBe(true);
  });

  it("names no pane for a failed call", async () => {
    await connect();
    await set({ use_cases: [book()] });
    const bad = await set({ use_cases: [{ id: "borrow-book", steps: "nope" }] });
    expect(bad.isError).toBe(true);
    expect(last()).toMatchObject({ ok: false, nodes: [] });
  });

  it("leaves responses byte-identical and the stored files untouched by the comparison", async () => {
    const calls = [
      { name: "set_use_cases", arguments: { use_cases: [book()] } },
      { name: "set_use_cases", arguments: { use_cases: [book({ goal: "Go home" })] } },
      { name: "get_use_case", arguments: { id: "borrow-book" } },
    ];
    await connect();
    const seen: string[] = [];
    for (const c of calls) seen.push(JSON.stringify(await client!.callTool(c)));
    await client!.close();
    await fx.cleanup();
    await connect(false);
    for (const [i, c] of calls.entries()) expect(JSON.stringify(await client!.callTool(c))).toBe(seen[i]);
    expect(events).toEqual([]);
  });
});
