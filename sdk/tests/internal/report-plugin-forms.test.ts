import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import {
  createMcpHandler,
  InMemoryTransport,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { PlatformApiClient } from "../../src/platform/client.js";
import { createReportsServer } from "../../src/internal/report-plugin.js";

const values = { projectId: "p", reportId: "r", expectedPlanningRevision: 2 };
const capabilities = {
  elicitation: { form: {} },
  extensions: { "openai/elicitation": { form: {} } },
};
const resultSchema = z.object({
  result: z
    .object({
      resultType: z.string().optional(),
      requestState: z.string().optional(),
      isError: z.boolean().optional(),
      inputRequests: z
        .record(
          z.string(),
          z.object({
            method: z.string(),
            params: z.record(z.string(), z.unknown()),
          })
        )
        .optional(),
      structuredContent: z
        .object({
          committed: z.boolean().optional(),
          native: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
  error: z.object({ message: z.string() }).optional(),
});
const closes: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closes.splice(0).map((f) => f()));
});
function serverFixture() {
  const writes: unknown[] = [];
  const c = new PlatformApiClient({
    baseUrl: "https://fixture.invalid/api/v1",
    getAuth: () => "qa",
    fetch: async (uri, init) => {
      if (String(uri).endsWith("/me")) return Response.json({ id: "member" });
      if (init?.method === "POST") writes.push(JSON.parse(String(init.body)));
      return Response.json({
        projectId: "p",
        reportId: "r",
        productName: "CRM",
        step: "inventory_review",
        planningRevision: 2,
        planning: {
          step: "inventory_review",
          inventory: { features: [{ name: "Export" }] },
        },
      });
    },
  });
  return {
    writes,
    server: () =>
      createReportsServer({
        version: "test",
        confirmationKey: "u".repeat(32),
        resolveClient: () => c,
        viewHtml: () => "",
      }),
  };
}
describe("report confirmation on negotiated transports", () => {
  it("binds an extended 2026 MRTR form to its signed state and honors decline", async () => {
    const f = serverFixture();
    const handler = createMcpHandler(f.server, { legacy: "stateless" });
    const call = async (
      extra: Record<string, unknown> = {},
      caps: Record<string, unknown> = capabilities
    ) => {
      const res = await handler.fetch(
        new Request("https://fixture.invalid/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": "approve_inventory",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "approve_inventory",
              arguments: values,
              ...extra,
              _meta: {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": caps,
              },
            },
          }),
        })
      );
      return resultSchema.parse(await res.json());
    };
    const ask = await call();
    expect(ask.result?.resultType).toBe("input_required");
    expect(ask.result?.inputRequests?.approval.method).toBe(
      "elicitation/create"
    );
    expect(ask.result?.inputRequests?.approval.params).toMatchObject({
      requestedSchema: { type: "object", properties: {} },
      _meta: {
        "openai/elicitation": { requestedSchema: { required: ["approve"] } },
      },
    });
    const requestState = ask.result?.requestState;
    expect(requestState).toBeTruthy();
    expect(
      (
        await call({
          requestState,
          inputResponses: { approval: { action: "decline" } },
        })
      ).result?.structuredContent?.committed
    ).toBe(false);
    const accept = {
      requestState,
      inputResponses: {
        approval: { action: "accept", content: { approve: true } },
      },
    };
    expect(
      (await call(accept, {})).result?.structuredContent?.committed
    ).not.toBe(true);
    expect(
      (await call({ ...accept, requestState: "invalid" })).result
        ?.structuredContent?.committed
    ).not.toBe(true);
    expect(f.writes).toEqual([]);
    expect((await call(accept)).result?.structuredContent?.committed).toBe(
      true
    );
    expect(f.writes).toHaveLength(1);
  });
  it("uses the specifically negotiated extension for pre-MRTR hosts", async () => {
    const f = serverFixture(),
      server = f.server();
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: "legacy-report-qa", version: "1" },
      { capabilities: { extensions: { "openai/elicitation": { form: {} } } } }
    );
    const methods: string[] = [];
    client.setRequestHandler(
      "openai/elicitation/create",
      {
        params: z.object({ message: z.string() }),
        result: z.object({ action: z.literal("cancel") }),
      },
      async () => {
        methods.push("openai/elicitation/create");
        return { action: "cancel" as const };
      }
    );
    await server.connect(a);
    await client.connect(b);
    closes.push(async () => {
      await client.close();
      await server.close();
    });
    const out = await client.callTool({
      name: "approve_inventory",
      arguments: values,
    });
    expect(methods).toEqual(["openai/elicitation/create"]);
    expect(out.structuredContent?.committed).toBe(false);
    expect(f.writes).toHaveLength(0);
  });
});
