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

function grade(...messages: unknown[]) {
  return gradeMetaPrefixLabelEdges(
    metadata,
    messages.map((message) => ({
      message,
      origin: "POST tools/list",
      requestMethod: "tools/list",
    })),
    { era: "legacy", protocolVersion: VERSION }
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
    expect(grade({ params: bad }).status).toBe("failed");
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
        { params: { data } }
      )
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
        [{ message, origin: "POST tools/call" }],
        {
          era: "modern",
          protocolVersion: "2026-07-28",
        }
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
            message: { result: { _meta: { "1bad/x": true } } },
          },
        ],
        { era: "legacy", protocolVersion: VERSION }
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
    login?: boolean;
    failPing?: boolean;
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
      if (method === "ping" && options.failPing)
        return new Response(null, { status: 503 });
      const capabilities = { tools: {} };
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
        },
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
      const { check } = await run(version, { login: true });
      expect(check).toMatchObject({
        status: "skipped",
        skipReason:
          version === "2025-03-26" ? "not-applicable" : "could-not-run",
      });
    }
  );

  it("reuses a selected ping", async () => {
    const { check, methods } = await run(VERSION, { withPing: true });
    expect(methods.filter((m) => m === "ping")).toHaveLength(1);
    expect(check?.status).toBe("passed");
  });

  it("shares one ping and grades separators and label edges independently", async () => {
    const { methods, check, format } = await run(VERSION, {
      withFormat: true,
      badList: true,
    });
    expect(methods.filter((m) => m === "ping")).toHaveLength(1);
    expect(format?.status).toBe("passed");
    expect(check?.status).toBe("failed");
  });

  it("shares a failed ping between the two metadata checks", async () => {
    const { methods, check, format } = await run(VERSION, {
      withFormat: true,
      failPing: true,
    });
    expect(methods.filter((m) => m === "ping")).toHaveLength(1);
    expect(format?.skipReason).toBe("could-not-run");
    expect(check?.skipReason).toBe("could-not-run");
  });

  it("keeps a bad list key when the selected ping times out first", async () => {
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
  });

  it("keeps a known violation when a different reply is missing", async () => {
    const partial = await run(VERSION, { failPing: true });
    expect(partial.check?.skipReason).toBe("could-not-run");
    const bad = await run(VERSION, { badList: true, failPing: true });
    expect(bad.check?.status).toBe("failed");
  });
});
