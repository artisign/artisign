import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Finding } from "../analysis/index.js";
import { startDaemon } from "../daemon/start.js";
import {
  setupArtisignHome,
  setupProject,
  writeAnalysisPlan,
  type ProjectFixture,
} from "../tools/test-fixtures.js";
import type { ActivityEvent } from "./activity.js";
import { createMcpServer } from "./server.js";

const description =
  "Computed analysis of the use-case plan; read only. mode findings (default): gaps and contradictions, plus not_checkable where data is missing; context: what surrounds a use case or screen; impact: what a proposal or rename would change (nothing is written); validation_plan: steps to check in the running app, recorded via set_use_cases validations. Accept a finding via set_use_cases acknowledgements.";

// Tool-Palette-Schemas v1.25, as advertised to the client.
const schema = z.object({
  mode: z.enum(["findings", "context", "impact", "validation_plan"]).optional(),
  scope: z
    .string()
    .describe(
      "A ref: use_case:<id>, screen:<name>, persona:<id>, data_object:<id>, journey:<persona-id> or stage:<id>; context takes use_case: or screen:, validation_plan use_case:<id>[#<variant>][/branch:<id>] or journey:",
    )
    .optional(),
  checks: z.array(z.string()).describe("findings: check id prefixes, e.g. lifecycle").optional(),
  include: z
    .array(z.enum(["acknowledged", "metrics"]))
    .describe("findings")
    .optional(),
  proposal: z
    .record(z.string(), z.unknown())
    .describe("impact: same shape as set_use_cases, without acknowledgements and validations")
    .optional(),
  rename: z
    .object({
      ref: z.string().describe("data_object:<id>, state:<object>.<property> or screen:<name>"),
      to: z.string().describe("new id, property or screen name"),
    })
    .describe("impact: instead of proposal")
    .optional(),
  cursor: z.string().optional(),
  limit: z
    .number()
    .int()
    .positive()
    .max(100)
    .describe("findings default 25; validation_plan counts steps, default 30")
    .optional(),
});

describe("analyze over MCP", () => {
  let fx: ProjectFixture;
  let client: Client;
  let events: ActivityEvent[];

  beforeEach(async () => {
    fx = await setupProject();
    events = [];
    const server = createMcpServer(fx.store, undefined, {
      broadcastActivity: (event) => events.push(event),
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  });

  afterEach(async () => {
    await client.close();
    await fx.cleanup();
  });

  it("lists analyze after get_use_case with the agreed description and input schema", async () => {
    const { tools } = await client.listTools();
    const index = tools.findIndex((t) => t.name === "analyze");
    expect(index).toBe(tools.findIndex((t) => t.name === "get_use_case") + 1);
    expect(tools[index]?.description).toBe(description);
    const expected = z.toJSONSchema(schema, { target: "draft-7", io: "input" });
    delete expected.$schema;
    // The wording of `cursor` is free; it has to say that impact takes it too (C46).
    const advertised = structuredClone(tools[index]!.inputSchema) as {
      properties: Record<string, { description?: string }>;
    };
    expect(advertised.properties["cursor"]!.description).toContain("impact");
    delete advertised.properties["cursor"]!.description;
    expect(advertised).toEqual(expected);
  });

  it("explains what analyze reports in the server instructions", () => {
    expect(client.getInstructions()).toContain("analyze reports gaps and contradictions");
  });

  it("broadcasts a successful analyze call as a read", async () => {
    const result = await client.callTool({ name: "analyze", arguments: {} });
    expect(result.isError).not.toBe(true);
    expect(events).toMatchObject([{ tool: "analyze", kind: "read", ok: true }]);
  });

  it("returns the same finding ids as the preview for the same project", async () => {
    await writeAnalysisPlan(fx.store, {
      personas: [{ id: "guest" }],
      useCases: [
        { id: "borrow", reads: ["loan"] },
        { id: "renew", reads: ["loan"] },
      ],
    });
    const checks = ["coverage.persona", "lifecycle.data_object.never_created"];
    const result = await client.callTool({
      name: "analyze",
      arguments: { mode: "findings", checks },
    });
    expect(result.isError).not.toBe(true);
    const content = result.content as { type: string; text: string }[];
    const ids = ({ findings }: { findings: Finding[] }) =>
      findings.filter((f) => checks.includes(f.check)).map((f) => f.id);
    const mcp = ids(JSON.parse(content[0]!.text));
    expect(mcp).toEqual([
      "coverage.persona|persona:guest",
      "lifecycle.data_object.never_created|data_object:loan",
    ]);

    const home = await setupArtisignHome();
    try {
      const daemon = await startDaemon({ port: 0, projects: [fx.dir] });
      try {
        const response = await fetch(`http://127.0.0.1:${daemon.port}/api/analysis?part=findings`);
        expect(response.status).toBe(200);
        expect(ids((await response.json()) as { findings: Finding[] })).toEqual(mcp);
      } finally {
        await daemon.stop();
      }
    } finally {
      await home.cleanup();
    }
  });
});
