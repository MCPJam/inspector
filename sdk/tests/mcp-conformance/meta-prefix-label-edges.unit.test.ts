import { describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import { gradeMetaPrefixLabelEdges } from "../../src/mcp-conformance/checks/meta-prefix-label-edges.js";
import { PROTOCOL_CHECK_CATALOG } from "../../src/conformance-catalog.js";
import {
  MCP_PROTOCOL_VERSIONS,
  type McpProtocolVersion,
} from "../../src/mcp-client-manager/mcp-protocol-version.js";

const ID = "meta-key-prefix-label-edges";
const VERSION = "2025-11-25";
const metadata = {
  id: ID,
  category: "core",
  ...PROTOCOL_CHECK_CATALOG[ID],
  status: "passed",
  durationMs: 1,
} as const;

function grade(...messages: Record<string, unknown>[]) {
  return gradeMetaPrefixLabelEdges(
    metadata,
    messages.map((message) => ({
      message: {
        jsonrpc: "2.0",
        ...("method" in message ? {} : { id: 1 }),
        ...message,
      },
      origin: "POST tools/list",
      ...(!("method" in message) || message.id === 1
        ? { requestMethod: "tools/list" }
        : {}),
    })),
    VERSION
  );
}

describe("audit 5 metadata prefix labels", () => {
  it.each([
    "a/x",
    "com.Example2/pong",
    "ui/resourceUri",
    "a.b-c9/",
    "com.exa_mple/-",
  ])("checks only the edges of each label in %s", (key) => {
    expect(grade({ result: { _meta: { [key]: true } } }).status).toBe("passed");
  });

  it.each([
    ["1com.example-/x", "1com"],
    ["com.example-/x", "example-"],
    ["com.2.example/x", "2"],
    ["com.-abc.example/x", "-abc"],
    ["com.a_/x", "a_"],
  ])("reports the key and offending label in %s", (key, label) => {
    expect(
      grade(
        { result: { _meta: { "com.example/ok": true } } },
        { result: { tools: [{ _meta: { [key]: true } }] } }
      )
    ).toMatchObject({
      status: "failed",
      details: { key, label, method: "tools/list" },
    });
  });

  it("finds server notifications and nested message content", () => {
    const bad = { _meta: { "1bad/x": true } };
    expect(grade({ method: "notifications/example", params: bad }).status).toBe(
      "failed"
    );
    expect(
      grade({ result: { messages: [{ content: { resource: bad } }] } }).status
    ).toBe("failed");
  });

  it("ignores bare keys and arbitrary data, including metadata values", () => {
    const data = { _meta: { "1bad/x": true } };
    expect(
      grade(
        {
          result: {
            _meta: { bare: data },
            tools: [{ inputSchema: data }],
            structuredContent: data,
          },
        },
        { method: "notifications/example", params: { data } }
      )
    ).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
  });

  it.each([
    { id: 1 },
    { result: {} },
    {
      id: 1,
      error: {
        code: -32042,
        data: { elicitations: [{ _meta: { "1bad/x": true } }] },
      },
    },
  ])("ignores malformed notifications with fields %j", (fields) => {
    expect(
      grade({
        method: "notifications/example",
        params: { _meta: { "1bad/x": true } },
        ...fields,
      })
    ).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
  });

  it("checks only the November 2025 URL elicitation parameters in errors", () => {
    const data = { elicitations: [{ _meta: { "1bad/x": true } }] };
    const message = { error: { code: -32042, data } };
    expect(
      grade({ result: { _meta: { "com.example/pong": true } } }, message)
    ).toMatchObject({
      status: "failed",
      details: { key: "1bad/x" },
    });
    expect(grade({ error: { code: -32603, data } }).skipReason).toBe(
      "not-applicable"
    );
    expect(
      gradeMetaPrefixLabelEdges(
        metadata,
        [
          {
            message: { jsonrpc: "2.0", id: 1, ...message },
            origin: "POST tools/call",
            requestMethod: "tools/call",
          },
        ],
        "2026-07-28"
      ).skipReason
    ).toBe("not-applicable");
  });

  it("ignores messages from probes sent with a different protocol version", () => {
    expect(
      gradeMetaPrefixLabelEdges(
        metadata,
        [
          {
            origin: "POST server/discover",
            requestProtocolVersion: "2099-01-01",
            requestMethod: "server/discover",
            message: {
              jsonrpc: "2.0",
              id: 1,
              result: { _meta: { "1bad/x": true } },
            },
          },
        ],
        VERSION
      )
    ).toMatchObject({ skipReason: "not-applicable" });
  });
});

async function run(
  protocolVersion: McpProtocolVersion,
  options: {
    withPing?: boolean;
    withFormat?: boolean;
    badList?: boolean;
    validList?: boolean;
    login?: boolean;
    failPing?: 503 | -32603;
    pingReply?: (id: string | number) => Response;
    templateError?: 401 | "method-not-found";
    timeoutPing?: boolean;
  } = {}
) {
  const methods: string[] = [];
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion,
    checkIds: [
      ...(options.withPing ? ["ping" as const] : []),
      ...(options.withFormat ? ["meta-key-prefix-format" as const] : []),
      ID,
    ],
    readinessIds: [],
    ...(options.timeoutPing ? { checkTimeout: 500 } : {}),
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      if (options.login) return new Response(null, { status: 401 });
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { method, id }: { method: string; id?: number | string } =
        await request.json();
      methods.push(method);
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === "ping" && options.pingReply) return options.pingReply(id);
      if (method === "ping" && options.timeoutPing) {
        return new Promise<Response>((_, reject) => {
          request.signal.throwIfAborted();
          request.signal.addEventListener(
            "abort",
            () => reject(request.signal.reason),
            { once: true }
          );
        });
      }
      if (method === "ping" && options.failPing === 503)
        return new Response(null, { status: 503 });
      if (method === "ping" && options.failPing === -32603)
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message: "Internal error" },
        });
      if (method === "resources/templates/list" && options.templateError) {
        if (options.templateError === 401)
          return new Response(null, { status: 401 });
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Method not found" },
        });
      }
      const capabilities = {
        tools: {},
        ...(options.templateError ? { resources: {} } : {}),
      };
      const replies: Record<string, unknown> = {
        initialize: {
          protocolVersion,
          capabilities,
          serverInfo: { name: "test", version: "1" },
        },
        "server/discover": {
          resultType: "complete",
          supportedVersions: [protocolVersion],
          capabilities,
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "test",
              version: "1",
            },
          },
        },
        "tools/list": {
          tools: [],
          ...(protocolVersion === "2026-07-28"
            ? { resultType: "complete", ttlMs: 0, cacheScope: "private" }
            : {}),
          ...(options.badList ? { _meta: { "1com.example-/x": true } } : {}),
          ...(options.validList ? { _meta: { "com.example/ok": true } } : {}),
        },
        "resources/list": { resources: [] },
        ping: { _meta: { "com.example/pong": true } },
      };
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: replies[method] ?? {},
      });
    },
  }).run();
  return {
    format: result.checks.find(
      (entry) => entry.id === "meta-key-prefix-format"
    ),
    check: result.checks.find((entry) => entry.id === ID),
    methods,
    passed: result.passed,
  };
}

describe("audit 5 in the protocol runner", () => {
  it.each(MCP_PROTOCOL_VERSIONS)(
    "grades ordinary replies on %s",
    async (version) => {
      const { check, methods } = await run(version);
      const early = version === "2025-03-26";
      expect(check?.status, check?.error?.message).toBe(
        early ? "skipped" : "passed"
      );
      expect(methods.filter((m) => m === "ping")).toHaveLength(
        early || version === "2026-07-28" ? 0 : 1
      );
      const bad = await run(version, { badList: true });
      expect(bad.check?.status).toBe(early ? "skipped" : "failed");
      expect(bad.passed).toBe(early);
    }
  );

  it.each(MCP_PROTOCOL_VERSIONS)(
    "handles a login wall on %s",
    async (version) => {
      const { check, passed } = await run(version, {
        login: true,
        withPing: true,
      });
      expect(passed).toBe(false);
      expect(check).toMatchObject({
        status: "skipped",
        skipReason:
          version === "2025-03-26" ? "not-applicable" : "could-not-run",
      });
    }
  );

  it.each(["2025-06-18", "2025-11-25"] as const)(
    "handles a bare ping 401 as a login skip on %s",
    async (version) => {
      const { check, methods } = await run(version, {
        pingReply: () => new Response(null, { status: 401 }),
      });
      expect(methods).toContain("tools/list");
      expect(methods.filter((method) => method === "ping")).toHaveLength(1);
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        details: { missingInput: "login" },
      });
    }
  );

  it("keeps the login refusal when this is the only selected check on March 2025", async () => {
    const { check, passed } = await run("2025-03-26", { login: true });
    expect(passed).toBe(false);
    expect(check).toMatchObject({
      skipReason: "could-not-run",
      details: { missingInput: "login" },
    });
  });

  it("distinguishes a protected template list from an unsupported one", async () => {
    const denied = await run(VERSION, { templateError: 401 });
    expect(denied.check).toMatchObject({
      skipReason: "could-not-run",
      details: { missingInput: "login", unlisted: ["resourceTemplates"] },
    });
    const absent = await run(VERSION, { templateError: "method-not-found" });
    expect(absent.check?.status).toBe("passed");
  });

  it("reuses a selected ping", async () => {
    const { check, methods } = await run(VERSION, { withPing: true });
    expect(methods.filter((m) => m === "ping")).toHaveLength(1);
    expect(check?.status).toBe("passed");
  });

  it("grades separators and label edges independently without a fallback ping", async () => {
    const { methods, check, format } = await run(VERSION, {
      withFormat: true,
      badList: true,
    });
    expect(methods).not.toContain("ping");
    expect(format?.status).toBe("passed");
    expect(check?.status).toBe("failed");
  });

  it("shares a failed ping between the two metadata checks", async () => {
    const { methods, check, format } = await run(VERSION, {
      withFormat: true,
      failPing: 503,
    });
    expect(methods.filter((m) => m === "ping")).toHaveLength(1);
    expect(format?.skipReason).toBe("could-not-run");
    expect(check?.skipReason).toBe("could-not-run");
  });

  it.each([
    ["gateway", { status: "skipped", skipReason: "could-not-run" }],
    ["uncorrelated", { status: "skipped", skipReason: "could-not-run" }],
    ["1com/x", { status: "failed" }],
    ["com/x", { status: "passed" }],
    ["bare", { status: "skipped", skipReason: "not-applicable" }],
  ] as const)(
    "grades only MCP ping evidence on HTTP 400: %s",
    async (scenario, expected) => {
      const { check, methods } = await run(VERSION, {
        withFormat: true,
        pingReply: (id) => {
          const gateway = scenario === "gateway";
          const correlated = scenario !== "uncorrelated";
          return Response.json(
            {
              ...(gateway
                ? {}
                : { jsonrpc: "2.0", id: correlated ? id : "other" }),
              result: {
                _meta: { [gateway || !correlated ? "1com/x" : scenario]: true },
              },
            },
            { status: 400 }
          );
        },
      });
      expect(check).toMatchObject(expected);
      expect(methods.filter((method) => method === "ping")).toHaveLength(1);
    }
  );

  describe.each(["2025-06-18", "2025-11-25"] as const)("on %s", (version) => {
    it.each([503, -32603] as const)(
      "uses valid list labels without a fallback ping that would fail (%s)",
      async (failPing) => {
        const { check, methods } = await run(version, {
          validList: true,
          failPing,
        });
        expect(check).toMatchObject({
          status: "passed",
          details: { labelsChecked: 2 },
        });
        expect(methods).not.toContain("ping");

        const selected = await run(version, {
          validList: true,
          failPing,
          withPing: true,
        });
        expect(selected.check).toMatchObject({
          status: "passed",
          details: { labelsChecked: 2 },
        });
        expect(
          selected.methods.filter((method) => method === "ping")
        ).toHaveLength(1);
      }
    );
  });

  it("grades observed labels when the selected ping times out", async () => {
    const options = { withPing: true, timeoutPing: true };
    const partial = await run(VERSION, options);
    expect(partial.check).toMatchObject({
      skipReason: "could-not-run",
      details: { blockedBy: "ping" },
    });
    const bad = await run(VERSION, { ...options, badList: true });
    expect(bad.check).toMatchObject({
      status: "failed",
      details: { key: "1com.example-/x" },
    });
    const valid = await run(VERSION, { ...options, validList: true });
    expect(valid.check).toMatchObject({
      status: "passed",
      details: { labelsChecked: 2 },
    });
  });

  it("keeps a known violation when a different reply is missing", async () => {
    const partial = await run(VERSION, { failPing: 503 });
    expect(partial.check?.skipReason).toBe("could-not-run");
    const bad = await run(VERSION, { badList: true, failPing: 503 });
    expect(bad.check?.status).toBe("failed");
  });
});
