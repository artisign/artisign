import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import { createRequire } from "node:module";
import { NO_BROWSER_MESSAGE, selectBrowser } from "../tools/browser.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { setupProject, type ProjectFixture } from "../tools/test-fixtures.js";
import { createMcpServer } from "./server.js";
import { TOOLS } from "../tools/index.js";
import { __setBrowserForTests, __resetBrowserForTests } from "../tools/browser.js";
import { INSTRUCTIONS } from "./instructions.js";

/**
 * Exercises the MCP server the same way Claude Desktop (stdio) or Claude
 * Code would: list the tools, then call each one. This is the closest a
 * unit test gets to the "Claude Desktop and Claude Code list and
 * successfully call every tool" acceptance criterion — an in-process MCP
 * client/server pair over the SDK's InMemoryTransport, exercising the real
 * protocol (schema validation, JSON-RPC framing) without a real subprocess.
 */
describe("MCP server — protocol-level", () => {
  let fx: ProjectFixture;
  let client: Client;

  beforeEach(async () => {
    fx = await setupProject();

    const server = createMcpServer(fx.store);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  });

  afterEach(async () => {
    await client.close();
    await fx.cleanup();
  });

  // The version an MCP client displays. It lived as a second, hand-maintained
  // copy next to package.json and would have been left behind by the next
  // release; this pins the two together so a bump cannot silently miss one.
  it("reports the installed package version to the client", async () => {
    const { version } = createRequire(import.meta.url)("../../package.json") as { version: string };
    expect(client.getServerVersion()).toMatchObject({ name: "artisign", version });
  });

  // CHR-1216 (ADR-019): analyze joins the palette: 37 to 38 tools.
  it("lists all 38 tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS.map((t) => t.name).sort());
    expect(tools).toHaveLength(38);
  });

  it("successfully calls every one of the 27 tools that don't need a browser or daemon board-state context (get_screenshot/inspect_node/set_board_state excluded)", async () => {
    async function call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, `${name} returned an error: ${JSON.stringify(result.content)}`).not.toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      return JSON.parse(content[0]!.text) as Record<string, unknown>;
    }

    // init_project targets its own fresh directory (it scaffolds a project
    // from scratch), so it can't share `fx`'s already-initialized one.
    const initDir = await mkdtemp(join(tmpdir(), "artisign-mcp-init-"));
    try {
      await call("init_project", { dir: initDir, seed: { kind: "empty" } });
    } finally {
      await rm(initDir, { recursive: true, force: true });
    }

    // Lifecycle / writes first, to build up state the reads then inspect.
    await call("write_html", {
      screen: "home",
      mode: "create",
      title: "Home",
      html_aug: `<section id="n1" style="color: #3366ff"><button id="n2" data-flow-target="checkout">Go</button></section>`,
    });

    await call("patch_html", {
      target: { kind: "node", node: "home.n2" },
      operation: "set_attr",
      attr: { name: "data-testid", value: "cta" },
    });

    await call("update_refs", { node: "home.n1", refs: { token_refs: { color: null } } });

    await call("set_tokens", { tokens: { "color.primary": "#3366ff" }, mode: "patch" });

    await call("set_flow", { node: "home.n2", flow: { from: "home.n2", event: "tap", to: "checkout", to_kind: "screen" } });

    await call("set_meta", { target: { kind: "screen", screen: "home" }, notes: "hero copy still placeholder", tags: ["wip"] });

    await call("import_html", { source: { kind: "html", html_aug: `<div id="n1">Imported</div>`, screen: "imported" } });

    await call("promote_to_system", { node: "home.n2", kind: "component", name: "btn-primary" });

    await call("write_html", {
      screen: "card-grid",
      mode: "create",
      kind: "pattern",
      html_aug: `<div id="p1"><div id="p2">Card</div></div>`,
    });
    await call("delete_entity", { kind: "pattern", name: "card-grid" });

    await call("write_mockup", { mockup: "hero-options", variant: "a", mode: "create", html: `<div>Option A</div>` });
    await call("promote_mockup", { mockup: "hero-options", variant: "a", screen: "hero-a" });
    await call("delete_entity", { kind: "mockup", name: "hero-options" });

    await fx.store.appendComment(
      JSON.stringify({ id: "cmt_x1", parent_id: null, screen: "home", node_id: "home.n1", author: "human", text: "hi", resolved: false, ts: new Date().toISOString() }),
    );
    await call("reply_comment", { comment_id: "cmt_x1", body: "on it" });
    await call("create_comment", { screen: "home", node: "home.n1", body: "spacing looks off" });

    // Reads.
    await call("get_project", {});
    await call("get_screen", { screen: "home" });
    await call("get_node", { node: "home.n1" });
    await call("get_design_system", {});
    await call("find_nodes", { where: [{ kind: "has_flow" }] });
    await call("list_comments", { status: "any" });
    await call("get_guide", {});

    // Use cases: the five new tools, plus the delete_entity kinds.
    await call("set_use_cases", {
      dimensions: [{ id: "membership", name: "Membership", values: [{ id: "student", label: "Student" }, { id: "staff", label: "Staff" }] }],
      personas: [{ id: "member-ana", name: "Ana", traits: { membership: "student" } }],
      data_objects: [{ id: "loan", name: "Loan", fields: [{ name: "status", type: "string" }] }],
      use_cases: [
        {
          id: "borrow-book",
          title: "Borrow a book",
          personas: ["member-ana"],
          inputs: [{ object: "loan", example: { status: "available" } }],
          outputs: [{ object: "loan", example: { status: "on-loan" } }],
          steps: [{ id: "tap", actor: "member-ana", action: "Taps the book", target: { screen: "home", node: "n2" } }],
        },
      ],
    });
    await call("list_use_cases", {});
    await call("get_use_case", { id: "borrow-book" });
    await call("suggest_use_case_variants", { id: "borrow-book" });
    await call("generate_personas", { dry_run: true });
    await call("delete_entity", { kind: "use_case", name: "borrow-book" });

    // A second mockup for the get_mockup smoke call (the first was already
    // deleted above by the delete_entity smoke call).
    await call("write_mockup", { mockup: "hero-options-2", variant: "a", mode: "create", html: `<div>Option A</div>` });
    await call("get_mockup", { mockup: "hero-options-2" });
  });

  it("surfaces a not_found tool error as an MCP tool-level error, not a protocol crash", async () => {
    const result = await client.callTool({ name: "get_screen", arguments: { screen: "does-not-exist" } });
    expect(result.isError).toBe(true);
  });

  // CHR-624: `createMcpServer(fx.store)` above is built with no `ctx` at
  // all — exactly what the stdio transport does (no registry, no board
  // state to compose a ViewState over). set_board_state has no fallback
  // the way init_project's ctx.openProject has one; it reports a clean
  // error instead of silently pretending a filter/pin took effect.
  it("set_board_state reports invalid_state over a context with no board state (stdio-equivalent)", async () => {
    const result = await client.callTool({ name: "set_board_state", arguments: { filter: "checkout" } });
    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content[0]!.text)).toMatchObject({ code: "invalid_state" });
  });

  it("advertises the augmentation-grammar instructions to the connected client", () => {
    expect(client.getInstructions()).toBe(INSTRUCTIONS);
  });

  // The remedy is only worth anything if it survives the trip to the
  // agent. The tool-level tests cover the ToolError itself; this one covers
  // what a connected client actually reads out of the response.
  it("hands the agent the no-browser remedy as the tool error message", async () => {
    await fx.store.writeScreen("home", `<div id="n1"></div>`);
    await __resetBrowserForTests();
    __setBrowserForTests({ select: (kind) => selectBrowser(kind, { platform: "linux", env: { PATH: "/usr/bin" }, exists: () => false }) });
    try {
      const result = await client.callTool({ name: "get_screenshot", arguments: { screen: "home" } });
      expect(result.isError).toBe(true);
      const content = result.content as Array<{ type: string; text: string }>;
      expect(JSON.parse(content[0]!.text)).toEqual({
        code: "io_error",
        message: NO_BROWSER_MESSAGE,
      });
    } finally {
      __setBrowserForTests(undefined);
      await __resetBrowserForTests();
    }
  });
});

describe("MCP server — instructions budget", () => {
  // The WORKFLOW block raised the budget from 600 to 750 — still a cheat
  // sheet, not the methodology guide itself (that's get_guide's
  // docs/agent-guide.md). Later dropping the get_guide mandate from that
  // block left the text further below the ceiling; the ceiling stays
  // where it is because it guards against the instructions growing into a
  // manual, not against anyone editing them. The MOCKUPS block (~4 lines)
  // raised the budget from 750 to 850 for the same reason WORKFLOW did — a
  // new, genuinely separate workflow the cheat sheet has to name, not scope
  // creep on an existing block. One line added to the COMPONENT INSTANCE
  // block (ceiling 850 → 870): styling a data-slot element is silently
  // discarded, and the slot syntax it traps sits right there. The
  // write_html warning is the primary teacher; this line is what an agent
  // sees before it makes the mistake, since get_guide is optional. The
  // METADATA block's tag target + Markdown-rendering note (CHR-596) raised
  // the budget from 870 to 910 — a documentation entity above the screen is
  // a new place metadata can live, and an agent that doesn't know it exists
  // duplicates the spec into every screen instead; measured at 907 when this
  // line was added. The RENDER ENVIRONMENT screen-size sentence (CHR-766)
  // raised it from 910 to 950: an agent that never learns a screen's frame
  // comes from its root width designs a desktop product as a 390px phone
  // stack — a user-reported failure, and get_screenshot's width (mockups
  // only) actively misleads toward it. Measured at 943 when this was added.
  // The PROJECTS lines (CHR-829) raised it from 950 to 985: with one global
  // MCP entry an agent must know how to find and name a project. CHR-832
  // moved that block to the top and made `project` a required input of every
  // call (no implicit fallback any more): 985 to 995, measured at 992.
  // CHR-884 moved tool-local content (set_meta targets, delete_entity detail)
  // into the tool descriptions and added the NODE REFS block: tightened from
  // 995 to 975, measured at 956 (NODE REFS block included).
  // CHR-957 stated the icon font precisely (family, predefined .icon, outline
  // only, full-document mockups): 975 to 995, measured at 992. CHR-956 added
  // the mockup: node ref form and the "small edits" line: 995 to 1040,
  // measured at 1035. CHR-959 said where image assets must live: 1040 to
  // 1065, measured at 1064. CHR-987 made "change the design only through
  // these tools" a general FILES rule (it was mockup-only; the demo recording
  // had to pass it as an extra system prompt): 1065 to 1110, measured at 1105.
  // CHR-1065: a two-line USE CASES pointer and use cases named in the FILES
  // rule: 1110 to 1148, measured at 1147.75 (ADR-010 caps this at 1150; the
  // limit may only go down from here). CHR-1070 left it unchanged: still 1147.75.
  // CHR-1105 named the four use-case kinds of delete_entity in LIFECYCLE and
  // paid for them inside the text (the FILES assets sentence duplicated the
  // Local images line; the USE CASES pointer got shorter): 1148 to 1147.25,
  // measured at 1147.25. The USE CASES block still points to get_guide for
  // shapes instead of naming more tools: each of the other use-case tools
  // carries its own description.
  // CHR-1142 (ADR-011): the LIFECYCLE line names the three world kinds of
  // delete_entity (entity/constellation/relationship_type, +39 chars): 1147.25
  // to 1157, measured at 1157. The caps are gone (Christian, 2026-11-19): this
  // value is information, not a limit; a PR that grows it updates the pin and
  // states the delta in its description. The pin is exact (CHR-1143), so any
  // change, up or down, shows here and has to be stated.
  // CHR-1262 (ADR-012): the mockup node ref is also taken by the comment tools
  // (+15 chars): 1161.25 to 1165, measured at 1165.
  // CHR-1348: the FLOWS block says a definition's flow shows as an edge from every
  // instance (+208 chars): 1165 to 1217, measured at 1217.
  // CHR-1411 (ADR-015): the WORKSPACE block and the PROJECT line naming the workspace tools
  // (+412 chars): 1217 to 1320.5, measured at 1320.5.
  // CHR-1450 (ADR-016): the WORKSPACE block names external repositories (+108 chars): 1320.5 to 1347.5, measured at 1347.5.
  // CHR-1451 (ADR-016): the WORKSPACE block names get_branch_diff (+66 chars): 1347.5 to 1364, measured at 1364.
  // CHR-1538 (ADR-018): external repositories take open_branch too: 1364 to 1363.5 (-2 chars).
  // CHR-1243 (ADR-019): stages and journeys join the LIFECYCLE delete kinds: 1363.5 to 1367.25 (+15 chars).
  // CHR-1216 (ADR-019): USE CASES points to analyze for gaps and contradictions: 1367.25 to 1377.5 (+41 chars).
  // CHR-1218 (ADR-019): the LIFECYCLE line names the acknowledgement kind of delete_entity: 1377.5 to 1381.5 (+16 chars).
  // CHR-1217 (ADR-019): the USE CASES block names the findings a write returns: 1381.5 to 1409.25 (+111 chars).
  // CHR-1619 (ADR-019): the LIFECYCLE line names the validation kind of delete_entity: 1409.25 to 1412 (+11 chars).
  // CHR-1224: the USE CASES block names the two task skills: 1412 to 1428 (+64 chars, one line).
  it("pins the measured instructions size as information, not a limit (~1428 tokens, chars/4 heuristic)", () => {
    expect(INSTRUCTIONS.length / 4).toBe(1428);
  });
});

describe("MCP server — advertised tool-definition overhead (CHR-884)", () => {
  // Measured on what a client actually receives from tools/list, in the
  // daemon's project-bound shape (every tool but three takes `project`).
  let client: Client;
  let tools: Awaited<ReturnType<Client["listTools"]>>["tools"];

  beforeAll(async () => {
    const resolver = async () => {
      throw new Error("not called");
    };
    const server = createMcpServer(undefined, undefined, undefined, resolver);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    tools = (await client.listTools()).tools;
  });

  afterAll(async () => {
    await client.close();
  });

  // 21,500 before the five use-case tools (CHR-1065: ~3,600 chars together, with
  // `priority` gone); measured at 24,001. CHR-1070: rename +1 char, offset by a
  // one-word trim (list_use_cases description lost "and"): 24,001 to 23,999,
  // measured at 23,999. CHR-1142 (ADR-011): set_use_cases gains entities,
  // relationship_types, constellations; delete_entity gains three kinds:
  // 23,999 to 24,490 (+491), measured at 24,490. The caps are gone
  // (Christian, 2026-11-19): this value is information, not a limit; a PR
  // that grows it updates the pin and states the delta in its description.
  // CHR-1150: list_use_cases gains the constellation and entity filters:
  // 24,780 to 24,879 (+99).
  // CHR-1122: delete_entity description says variant is mockup-only:
  // 24,879 to 24,886 (+7).
  // CHR-1123: delete_entity description names the mapping_stale warning:
  // 24,886 to 24,938 (+52).
  // CHR-1125: delete_entity gains the force input; the description is reworded
  // and shorter (499 to 475 chars): 24,938 to 24,941 (+3).
  // CHR-1129: "use case spec" in four descriptions: 24,941 to 24,976 (+35).
  // CHR-1168: set_use_cases advertises the typed shapes of all seven pools,
  // derived from the strict schemas: 24,976 to 41,778 (+16,802 chars, ~+4,200 tokens; set_use_cases entry 18,164 chars).
  // CHR-1175: promote_to_system gains the property input and a longer token description: 41,778 to 41,919 (+141).
  // CHR-1176: get_screenshot takes a full node ref alone (longer description, SCREEN_FIELDS enum on get_screen): 41,919 to 42,093 (+174).
  // CHR-1254: comment anchor model — create_comment is new, list_comments and reply_comment
  // describe node anchors, detached threads, reopen and reanchor: 42,093 to 43,375 (+1,282).
  // CHR-1262 (ADR-012): comments on mockup variants — list_comments gains mockup and variant,
  // create_comment takes screen or mockup + variant, reply_comment names the same-kind re-anchor:
  // 43,375 to 43,683 (+308 chars, ~+77 tokens).
  // CHR-1337 (ADR-013): comments on use-case cards — list_comments gains use_case and kind, create_comment
  // the item input, reply_comment and create_comment name the use-case anchor refs: 43,683 to 44,113 (+430 chars, ~+108 tokens).
  // CHR-1348: set_flow also takes a component definition node: 44,113 to 44,339 (+226 chars, ~+56 tokens).
  // CHR-1411 (ADR-015): the five workspace tools (list_repos, clone_repo, open_branch, commit_branch, push_branch): 44,339 to 46,256 (+1,917 chars, ~+479 tokens).
  // CHR-1412: list_repos names last_fetched_at and changes: 46,256 to 46,308 (+52 chars, ~+13 tokens).
  // CHR-1450 (ADR-016): list_repos names external repositories, open_branch says workspace repositories only: 46,308 to 46,512 (+204 chars, ~+51 tokens).
  // CHR-1450 review: commit_branch names the external project-folder scope: 46,512 to 46,593 (+81 chars, ~+20 tokens).
  // CHR-1451 (ADR-016): the new tool get_branch_diff: 46,593 to 47,121 (+528 chars, ~+132 tokens).
  // CHR-1452 (ADR-016): list_repos names the agents it carries: 47,121 to 47,174 (+53 chars, ~+13 tokens).
  // CHR-1519 (ADR-017): get_branch_diff gains compare, list_repos says "files": 47,174 to 47,361 (+187 chars, ~+47 tokens).
  // CHR-1520 (ADR-017): list_repos gains recent, its description is shortened: 47,361 to 47,374 (+13 chars, ~+3 tokens).
  // CHR-1524 (ADR-017): get_branch_diff gains pushed: 47,374 to 47,467 (+93 chars, ~+23 tokens).
  // CHR-1536 (ADR-018): list_repos says "known" project instead of "recent": 47,467 to 47,466 (-1 char).
  // CHR-1538 (ADR-018): open_branch describes external repositories: 47,466 to 47,586 (+120 chars, ~+30 tokens).
  // CHR-1216 (ADR-019): frequency and cross_cutting on a use case: 47,586 to 47,761 (+175 chars, ~+44 tokens).
  // CHR-1219 (ADR-019): flow_role on set_meta and in the get_screen fields: 47,761 to 47,829 (+68 chars, ~+17 tokens).
  // CHR-1243 (ADR-019): stages and journeys in the use-case tools and delete_entity: 47,829 to 49,926 (+2,097 chars, ~+524 tokens).
  // CHR-1216 (ADR-019): the new tool analyze: 49,926 to 51,738 (+1,812 chars, ~+453 tokens).
  // CHR-1218 (ADR-019): acknowledgements on set_use_cases and delete_entity: 51,738 to 52,106 (+368 chars, ~+92 tokens).
  // CHR-1217 (ADR-019): set_use_cases says it returns findings: 52,106 to 52,144 (+38 chars, ~+10 tokens).
  // CHR-1619 (ADR-019): validations on set_use_cases and delete_entity, reference fields of stages and journeys
  // advertised as plain strings: 52,144 to 52,359 (+215 chars, ~+54 tokens).
  // CHR-1221 (ADR-019 C36.6): analyze rename.ref uses state:<object>.<property>: 52,359 to 52,358 (-1 char).
  // CHR-1221 (ADR-019 C46): analyze cursor says it applies to impact too: 52,358 to 52,432 (+74 chars, ~+19 tokens).
  // The pin is exact (CHR-1143): any change, up or down, shows here.
  it("pins the measured tools/list size as information, not a limit (52,432 chars, ~13,108 tokens)", () => {
    expect(JSON.stringify(tools).length).toBe(52_432);
  });

  // CHR-1168: set_use_cases carries every entity shape on purpose, so it has an exact size pin of its own
  // (information, not a limit) instead of the 2,000 char guard of the other tools.
  // CHR-1243 (ADR-019): stages and journeys added to set_use_cases: 18,339 to 20,469 (+2,130 chars, ~+533 tokens).
  // CHR-1218 (ADR-019): acknowledgements added to set_use_cases: 20,469 to 20,789 (+320 chars, ~+80 tokens).
  // CHR-1217 (ADR-019): set_use_cases says it returns findings: 20,789 to 20,827 (+38 chars, ~+10 tokens).
  // CHR-1619 (ADR-019): validations added, reference fields of stages and journeys advertised as plain strings:
  // 20,827 to 20,988 (+161 chars, ~+40 tokens).
  it("keeps every other advertised tool entry within 2,000 chars and pins the set_use_cases entry", () => {
    for (const tool of tools.filter((t) => t.name !== "set_use_cases")) {
      expect(JSON.stringify(tool).length, tool.name).toBeLessThanOrEqual(2_000);
    }
    expect(JSON.stringify(tools.find((t) => t.name === "set_use_cases")).length).toBe(20_988);
  });

  it("keeps every description within 500 chars", () => {
    for (const tool of tools) {
      expect((tool.description ?? "").length, tool.name).toBeLessThanOrEqual(500);
    }
  });

  it("advertises no $schema key on any inputSchema", () => {
    // CHR-1216 (ADR-019): analyze adds one input schema: 37 to 38 tools.
    expect(tools).toHaveLength(38);
    for (const tool of tools) {
      expect(tool.inputSchema, tool.name).not.toHaveProperty("$schema");
    }
  });

  it("keeps the slot-styling clauses in the advertised descriptions", () => {
    expect(tools.find((t) => t.name === "write_html")!.description).toMatch(/never style the data-slot element/);
    expect(tools.find((t) => t.name === "patch_html")!.description).toMatch(/never style the slot element/);
  });

  it("states the write_html title rule in the advertised description (CHR-776)", () => {
    expect(tools.find((t) => t.name === "write_html")!.description).toMatch(
      /title: required to create a screen, rejected for a component\/pattern/,
    );
  });
});

describe("MCP server — slot-styling rule on the tool surface", () => {
  // CHR-578: the rule already lived in INSTRUCTIONS and the agent guide, but
  // neither is guaranteed to be read before a first `kind: "component"`
  // write — the tool description is. Pinning it here so a future edit can't
  // silently trim the clause back out.
  it("tells the agent not to style a data-slot element before it writes a definition", () => {
    const writeHtml = TOOLS.find((t) => t.name === "write_html")!;
    expect(writeHtml.description).toMatch(/never style the data-slot element/);
  });

  it("points patch_html at the same rule for definition patches", () => {
    const patchHtml = TOOLS.find((t) => t.name === "patch_html")!;
    expect(patchHtml.description).toMatch(/never style the slot element/);
  });
});
