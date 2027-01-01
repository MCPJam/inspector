import { describe, expect, it } from "vitest";
import {
  modernHeaders,
  modernRequestBody,
} from "../../mcp-conformance/raw-http.js";
import { buildMock, MOCK_AUTH_META_KEY, NO_REAL_SERVER } from "../index.js";
import type { MockAuthHost, MockCallEvent, MockDefinition } from "../index.js";
import { runCase } from "../case-steps.js";
import { finishCase } from "../saved-answers.js";
import { ADA, LAZY, ORDERS, RM, text } from "./auth-fixture.js";
import { createMemoryRecordStore } from "./memory-record-store.js";
import { isModern, useProtocolHarness } from "./protocol-harness.js";
import type { Revision } from "./protocol-harness.js";

describe("buildMock behind the gate", () => {
  const h = useProtocolHarness();
  const events: MockCallEvent[] = [];
  const connect = (
    revision: Revision,
    auth: MockAuthHost,
    definition = ORDERS
  ) =>
    h.connect(definition, {
      revision,
      backed: true,
      build: {
        auth,
        observer: (event) => events.push(event),
        records: {
          store: createMemoryRecordStore(definition.seed),
          context: { scope: "version" },
        },
      },
    });

  it("is never served open: a definition that asks for sign-in needs the host's answer", () => {
    expect(() => buildMock(ORDERS, NO_REAL_SERVER)).toThrow(/options\.auth/);
  });

  describe.each<Revision>(["2025-06-18", "2026-07-28"])("on %s", (revision) => {
    it("lists each tool's securitySchemes", async () => {
      const { handler } = await connect(revision, {
        caller: undefined,
        resourceMetadata: RM,
      });
      // On the wire: the client's schema drops the top-level field, hence the `_meta` copy.
      const tools = (await h.rpc(handler, revision, "tools/list")).result
        ?.tools as Array<{
        name: string;
        securitySchemes?: unknown;
        _meta?: unknown;
      }>;
      const schemes = Object.fromEntries(
        tools.map((tool) => [tool.name, tool.securitySchemes])
      );
      expect(schemes).toMatchObject({
        list_products: [{ type: "noauth" }],
        echo: [{ type: "noauth" }],
        cancel_order: [{ type: "oauth2", scopes: ["orders:write"] }],
        add: [{ type: "oauth2", scopes: ["orders:read"] }],
      });
      expect(tools.find((t) => t.name === "echo")?._meta).toMatchObject({
        securitySchemes: [{ type: "noauth" }],
      });
    });

    it("answers an anonymous public call from a saved answer, then with the miss, and never reaches the real server unasked", async () => {
      const allowed: string[] = [];
      const { client } = await connect(revision, {
        caller: undefined,
        resourceMetadata: RM,
        anonymousLiveCallAllowed: (tool) => {
          allowed.push(tool);
          return false;
        },
      });
      expect(
        await client.callTool({ name: "echo", arguments: { message: "hi" } })
      ).toMatchObject(text("saved hi"));
      const miss = await client.callTool({
        name: "echo",
        arguments: { message: "bye" },
      });
      expect(miss).toMatchObject({
        isError: true,
        content: [
          {
            text: "echo answers anonymous callers only from saved answers, and none matched this call. Sign in, or ask an editor of the mock to save an answer or turn on live calls for echo.",
          },
        ],
      });
      expect(allowed).toEqual(["echo"]);
      expect(h.state.calls).toEqual([]);
      expect(events.at(-1)).toMatchObject({
        tool: "echo",
        source: "unmatched",
      });
    });

    it("makes the live call for a listed public tool when the host allows it", async () => {
      const { client } = await connect(revision, {
        caller: undefined,
        resourceMetadata: RM,
        anonymousLiveCallAllowed: () => true,
      });
      expect(
        await client.callTool({ name: "echo", arguments: { message: "bye" } })
      ).toMatchObject(text("echo: bye"));
      expect(h.state.calls).toEqual([
        { name: "echo", args: { message: "bye" } },
      ]);
    });

    it("refuses an anonymous call to a protected tool over HTTP, before the handler", async () => {
      const { handler } = await connect(revision, {
        caller: undefined,
        resourceMetadata: RM,
      });
      const modern = isModern(revision);
      const params = { name: "cancel_order", arguments: {} };
      const response = await handler.fetch(
        new Request("http://mock.local/mcp", {
          method: "POST",
          headers: modern
            ? modernHeaders({
                protocolVersion: revision,
                method: "tools/call",
                name: "cancel_order",
              })
            : {
                "Content-Type": "application/json",
                Accept: "application/json, text/event-stream",
                "MCP-Protocol-Version": revision,
              },
          body: JSON.stringify(
            modern
              ? modernRequestBody({
                  id: 7,
                  method: "tools/call",
                  params,
                  protocolVersion: revision,
                })
              : { jsonrpc: "2.0", id: 7, method: "tools/call", params }
          ),
        })
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toBe(
        `Bearer scope="orders:write", resource_metadata="${RM}"`
      );
    });

    it("fills {{auth.*}} in a saved answer from the signed-in identity", async () => {
      const definition: MockDefinition = {
        ...ORDERS,
        tools: {
          ...ORDERS.tools,
          cancel_order: {
            inputSchema: { type: "object", properties: {} },
            answer: {
              from: "saved",
              cases: [
                {
                  result: text(
                    "Orders for {{auth.email}} ({{auth.name}}): #42"
                  ),
                },
              ],
            },
          },
        },
      };
      const { client } = await connect(
        revision,
        { caller: { ...ADA, scopes: ["orders:write"] }, resourceMetadata: RM },
        definition
      );
      expect(
        await client.callTool({ name: "cancel_order", arguments: {} })
      ).toMatchObject(text("Orders for ada@example.com (Ada): #42"));
    });

    it("leaves {{auth.*}} as written in an anonymous call to a public tool", async () => {
      const definition: MockDefinition = {
        ...ORDERS,
        tools: {
          ...ORDERS.tools,
          list_products: {
            inputSchema: { type: "object", properties: {} },
            answer: {
              from: "saved",
              cases: [{ result: text("Green tea for {{auth.name}}") }],
            },
          },
        },
      };
      const { client } = await connect(
        revision,
        { caller: undefined, resourceMetadata: RM },
        definition
      );
      expect(
        await client.callTool({ name: "list_products", arguments: {} })
      ).toMatchObject(text("Green tea for {{auth.name}}"));
    });

    it("answers a tool-result mock's anonymous protected call with the challenge in _meta", async () => {
      const definition = {
        ...ORDERS,
        auth: { ...LAZY, challenge: "tool-result" as const },
      };
      const { client } = await connect(
        revision,
        { caller: undefined, resourceMetadata: RM },
        definition
      );
      const result = await client.callTool({
        name: "cancel_order",
        arguments: {},
      });
      expect(result).toMatchObject({ isError: true });
      expect(
        (result._meta as Record<string, unknown>)[MOCK_AUTH_META_KEY]
      ).toEqual([expect.stringContaining('scope="orders:write"')]);
    });

    it("fills {{auth.*}} from the signed-in identity, so each person sees their own records", async () => {
      const { client } = await connect(revision, {
        caller: ADA,
        resourceMetadata: RM,
      });
      const result = await client.callTool({
        name: "my_orders",
        arguments: {},
      });
      expect(result.structuredContent).toEqual({
        who: "Ada",
        item: "tea",
      });
    });

    it("names a sign-in field the identity lacks", async () => {
      const { client } = await connect(revision, {
        caller: { scopes: ["orders:read"], subject: "sub-grace" },
        resourceMetadata: RM,
      });
      const result = await client.callTool({
        name: "my_orders",
        arguments: {},
      });
      expect(result).toMatchObject({
        isError: true,
        content: [{ text: expect.stringContaining("{{auth.name}}") }],
      });
      const [content] = result.content as { text: string }[];
      expect(content?.text).toContain("sign in as an identity that has it");
      expect(content?.text).not.toContain("argument");
    });
  });
});

describe("{{auth.*}} in a saved case's error and steps", () => {
  const auth = { subject: "sub-ada", email: "ada@example.com", name: "Ada" };

  it("fills the error message and data", () => {
    const chosen = {
      error: {
        code: -32602,
        message: "No orders for {{auth.email}}",
        data: { who: "{{auth.name}}" },
      },
    };
    let thrown: { message?: string; data?: unknown } | undefined;
    try {
      finishCase(chosen, {}, {}, auth);
    } catch (error) {
      thrown = error as typeof thrown;
    }
    expect(thrown?.message).toContain("No orders for ada@example.com");
    expect(thrown?.data).toEqual({ who: "Ada" });
  });

  it("fills progress, log and resource steps", async () => {
    const sent: unknown[] = [];
    const host = {
      progress: async (p: unknown) => void sent.push(p),
      log: async (_level: string, data: unknown) => void sent.push(data),
      listChanged: async () => undefined,
      resourceUpdated: async (uri: string) => void sent.push(uri),
      sleep: async () => undefined,
    };
    const chosen = {
      steps: [
        {
          kind: "progress" as const,
          progress: 1,
          message: "For {{auth.name}}",
        },
        {
          kind: "log" as const,
          level: "info" as const,
          data: "{{auth.email}}",
        },
        { kind: "resourceUpdated" as const, uri: "orders://{{auth.subject}}" },
      ],
      result: text("done"),
    };
    await runCase(chosen, { input: {}, auth }, host, () => ({
      content: [{ type: "text", text: "done" }],
    }));
    expect(sent).toEqual([
      { progress: 1, message: "For Ada" },
      "ada@example.com",
      "orders://sub-ada",
    ]);
  });
});
