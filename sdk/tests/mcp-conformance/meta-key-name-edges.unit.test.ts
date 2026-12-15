import { describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import {
  META_KEY_NAME_CHECK,
  withRecordedMetaKeys,
} from "../../src/mcp-conformance/checks/meta-key-name-edges.js";

const ID = "meta-key-name-edges";
const collected = {
  ...META_KEY_NAME_CHECK,
  status: "passed" as const,
  durationMs: 0,
};

async function run(
  listing: Record<string, unknown>,
  protocolVersion: "2025-03-26" | "2025-06-18" | "2025-11-25" = "2025-11-25",
  refused?: "tools/list" | "resources/templates/list" | "prompts/list"
) {
  const result = await new MCPConformanceTest({
    checkIds: [ID],
    protocolVersion,
    serverUrl: "https://example.test/mcp",
    async fetchFn(input, init) {
      const request = new Request(input, init);
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { id, method }: { id?: number | string; method: string } =
        await request.json();
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === refused) {
        if (method === "resources/templates/list") {
          return new Response(null, { status: 401 });
        }
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Method not found" },
        });
      }
      const replies: Record<string, unknown> = {
        ping: {},
        initialize: {
          protocolVersion,
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "metadata", version: "1" },
        },
        "tools/list": { tools: [], ...listing },
        "resources/list": { resources: [] },
        "resources/templates/list": { resourceTemplates: [] },
        "prompts/list": { prompts: [] },
      };
      return Response.json({ jsonrpc: "2.0", id, result: replies[method] });
    },
  }).run();
  expect(result.checks).toHaveLength(1);
  return result.checks[0]!;
}

describe(ID, () => {
  it("grades only the first and last characters of a nonempty name", async () => {
    const keys = [
      "",
      "com.example/",
      "a",
      "7",
      "com.example/A-_.9",
      "-prefix/x",
      "a!b",
    ];
    const _meta = Object.fromEntries(keys.map((key) => [key, true]));
    expect(await run({ _meta }, "2025-06-18")).toMatchObject({
      status: "passed",
      details: { keysChecked: keys.length },
    });
  });

  it.each(["com.example/-x_", "-x", "a.", "x_", "é1", "1中", "x\n"])(
    "identifies the offending key %j even beside a valid key",
    async (key) => {
      expect(await run({ _meta: { ui: {}, [key]: true } })).toMatchObject({
        status: "failed",
        details: { key, method: "tools/list" },
      });
    }
  );

  it("checks tool metadata without treating schema properties or metadata values as MCP fields", async () => {
    const tool = {
      name: "example",
      inputSchema: { type: "object", properties: { _meta: { "-x": {} } } },
      _meta: { ui: { _meta: { "-x": 1 } } },
    };
    expect(await run({ tools: [tool] })).toMatchObject({
      status: "passed",
      details: { keysChecked: 1 },
    });
    expect(
      await run({ tools: [{ ...tool, _meta: { "-x": 1 } }] })
    ).toMatchObject({
      status: "failed",
      details: { key: "-x" },
    });
  });

  it("skips a run without keys and checks later prompt content when present", async () => {
    const check = await run({ _meta: {} });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    const later = {
      origin: "POST prompts/get",
      requestMethod: "prompts/get",
      message: {
        jsonrpc: "2.0",
        id: 2,
        result: {
          messages: [{ content: { resource: { _meta: { "x-": 1 } } } }],
        },
      },
    };
    expect(withRecordedMetaKeys(collected, [later])).toMatchObject({
      status: "failed",
      details: { key: "x-", method: "prompts/get" },
    });
  });

  it("skips 2025-03-26 even when the reply contains a bad name", async () => {
    expect(await run({ _meta: { "-x": true } }, "2025-03-26")).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("warns for a refused declared list and accepts a missing optional one", async () => {
    expect(await run({}, "2025-11-25", "tools/list")).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(await run({}, "2025-11-25", "prompts/list")).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("retains the login marker for a template list behind a login wall", async () => {
    const check = await run({}, "2025-11-25", "resources/templates/list");
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "login" },
    });
  });

  it("checks URL elicitation parameters only in the defined error and revision", () => {
    const data = { elicitations: [{ _meta: { "com.example/_order": true } }] };
    const reply = (code: number, version: string) =>
      withRecordedMetaKeys(
        collected,
        [
          {
            origin: "POST tools/call",
            requestMethod: "tools/call",
            message: { jsonrpc: "2.0", id: 1, error: { code, data } },
          },
        ],
        version
      );
    expect(reply(-32042, "2025-11-25")).toMatchObject({
      status: "failed",
      details: { key: "com.example/_order" },
    });
    expect(reply(-32603, "2025-11-25").skipReason).toBe("not-applicable");
    expect(reply(-32042, "2026-07-28").skipReason).toBe("not-applicable");
  });

  it("keeps a violation seen before a timeout, while preserving setup skips", async () => {
    const base = await run({});
    const blocked = {
      ...base,
      skipReason: "could-not-run" as const,
      details: { blockedBy: "ping" },
    };
    const observations = [
      {
        origin: "POST initialize",
        requestMethod: "initialize",
        message: { jsonrpc: "2.0", id: 1, result: { _meta: { "x-": true } } },
      },
    ];
    expect(withRecordedMetaKeys(blocked, observations).status).toBe("failed");
    expect(withRecordedMetaKeys(blocked, [])).toBe(blocked);
    const login = { ...blocked, details: { missingInput: "login" } };
    expect(withRecordedMetaKeys(login, observations)).toBe(login);
  });

  it.each([false, true])(
    "shares one ping across audits 4–7 with Ping selected = %s",
    async (includePing) => {
      let pings = 0;
      const result = await new MCPConformanceTest({
        serverUrl: "https://example.test/mcp",
        protocolVersion: "2025-11-25",
        checkIds: [
          ...(includePing ? ["ping" as const] : []),
          "meta-key-prefix-format",
          "meta-key-prefix-label-edges",
          "meta-key-prefix-label-chars",
          ID,
        ],
        readinessIds: [],
        __suppressTelemetry: true,
        async fetchFn(input, init) {
          const request = new Request(input, init);
          if (request.method !== "POST")
            return new Response(null, { status: 405 });
          const { id, method } = await request.json();
          if (id === undefined) return new Response(null, { status: 202 });
          if (method === "ping") pings++;
          const result =
            method === "initialize"
              ? {
                  protocolVersion: "2025-11-25",
                  capabilities: {},
                  serverInfo: { name: "metadata", version: "1" },
                }
              : method === "ping"
                ? { _meta: { "com.exa_mple/-x_": true } }
                : {};
          return Response.json({ jsonrpc: "2.0", id, result });
        },
      }).run();
      expect(pings).toBe(1);
      expect(
        Object.fromEntries(result.checks.map((c) => [c.id, c.status]))
      ).toMatchObject({
        "meta-key-prefix-format": "passed",
        "meta-key-prefix-label-edges": "passed",
        "meta-key-prefix-label-chars": "failed",
        [ID]: "failed",
      });
    }
  );

  it.each(["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"] as const)(
    "respects the version gate at a login wall on %s",
    async (protocolVersion) => {
      const result = await new MCPConformanceTest({
        serverUrl: "https://example.test/mcp",
        protocolVersion,
        checkIds: [ID],
        fetchFn: async () => new Response(null, { status: 401 }),
      }).run();
      if (protocolVersion === "2025-03-26") {
        expect(result.checks[0]?.skipReason).toBe("not-applicable");
        return;
      }
      expect(result.checks[0]).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        details: { missingInput: "login" },
      });
    }
  );
});
