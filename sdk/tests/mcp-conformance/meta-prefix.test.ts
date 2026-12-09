import { describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import {
  gradeMetaPrefixes,
  META_PREFIX_CHECK,
} from "../../src/mcp-conformance/checks/meta-prefix.js";
import type { MCPCheckId } from "../../src/mcp-conformance/types.js";

const ID = META_PREFIX_CHECK.id;
const MODERN = "2026-07-28";
const VERSIONS = ["2025-06-18", "2025-11-25", MODERN] as const;
type Version = (typeof VERSIONS)[number] | "2025-03-26";

async function run(
  version: Version,
  replies: Record<string, object>,
  checkIds: MCPCheckId[] = [ID],
  failure?: "ping" | "timeout" | "tools/list" | "ping-http-400"
) {
  const methods: string[] = [];
  const results: Record<string, object> = {
    initialize: {
      protocolVersion: version,
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1" },
    },
    "server/discover": {
      supportedVersions: [version],
      capabilities: { tools: {} },
    },
    "tools/list": { tools: [] },
    ...replies,
  };
  const result = await new MCPConformanceTest({
    serverUrl: "http://127.0.0.1:1234/mcp",
    protocolVersion: version,
    checkIds,
    readinessIds: [],
    ...(failure === "timeout" ? { checkTimeout: 500 } : {}),
    __suppressTelemetry: true,
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { method, id } = (await request.json()) as {
        method: string;
        id?: number;
      };
      methods.push(method);
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === "ping" && failure === "timeout") {
        return new Promise<Response>((_, reject) => {
          request.signal.throwIfAborted();
          request.signal.addEventListener(
            "abort",
            () => reject(request.signal.reason),
            { once: true }
          );
        });
      }
      if (method === failure) {
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Method not found" },
        });
      }
      return Response.json(
        {
          jsonrpc: "2.0",
          id,
          result: {
            ...(version === MODERN
              ? { resultType: "complete", ttlMs: 0, cacheScope: "private" }
              : {}),
            ...results[method],
          },
        },
        { status: method === "ping" && failure === "ping-http-400" ? 400 : 200 }
      );
    },
  }).run();
  return {
    checks: result.checks,
    check: result.checks.find((check) => check.id === ID),
    methods,
  };
}

describe("audit 6 metadata prefix labels", () => {
  it.each(VERSIONS)(
    "uses ping or discovery when selected alone on %s",
    async (version) => {
      const { check, methods } = await run(version, {
        ping: { _meta: { "com.example/pong": true } },
        "server/discover": {
          supportedVersions: [version],
          capabilities: {},
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "fixture",
              version: "1",
            },
          },
        },
      });
      expect(check).toMatchObject({ status: "passed" });
      expect(methods.filter((method) => method === "ping")).toHaveLength(
        version === MODERN ? 0 : 1
      );
    }
  );

  const prefixChecks: MCPCheckId[] = [
    "meta-key-prefix-format",
    "meta-key-prefix-label-edges",
    ID,
  ];

  it("grades the same ping independently across all prefix checks", async () => {
    const { methods, checks } = await run(
      "2025-11-25",
      {
        ping: { _meta: { "com.exa_mple/x": true } },
      },
      prefixChecks
    );
    expect(methods.filter((m) => m === "ping")).toHaveLength(1);
    expect(checks.map((c) => c.status)).toEqual(["passed", "passed", "failed"]);
  });

  it("leaves an invalid trailing character to Audit 5", async () => {
    const { checks } = await run(
      "2025-11-25",
      { "tools/list": { tools: [], _meta: { "com.a-0_/x": true } } },
      ["meta-key-prefix-label-edges", ID]
    );
    expect(checks).toMatchObject([
      {
        id: "meta-key-prefix-label-edges",
        status: "failed",
        details: { key: "com.a-0_/x" },
      },
      { id: ID, status: "passed" },
    ]);
  });

  it("keeps the observed format and edge grades when the shared Ping fails", async () => {
    const { methods, checks } = await run(
      "2025-11-25",
      {
        "tools/list": { tools: [], _meta: { "com.example/x": true } },
      },
      ["ping", ...prefixChecks],
      "ping"
    );
    expect(methods.filter((m) => m === "ping")).toHaveLength(1);
    expect(checks.find((c) => c.id === "meta-key-prefix-format")?.status).toBe(
      "passed"
    );
    expect(
      checks.find((c) => c.id === "meta-key-prefix-label-edges")?.status
    ).toBe("passed");
    expect(checks.find((c) => c.id === ID)?.skipReason).toBe("could-not-run");
  });

  it("warns when a declared list refuses the request", async () => {
    const { check } = await run("2025-11-25", {}, [ID], "tools/list");
    expect(check?.skipReason).toBe("could-not-run");
  });

  it("keeps a bad list key when Ping times out", async () => {
    const { check } = await run(
      "2025-11-25",
      {
        "tools/list": { tools: [], _meta: { "bad_label/x": true } },
      },
      ["ping", ID],
      "timeout"
    );
    expect(check).toMatchObject({
      status: "failed",
      details: { key: "bad_label/x" },
    });
  });

  it("shares the ping reply with Ping", async () => {
    const { check, methods } = await run(
      "2025-11-25",
      { ping: { _meta: { "a.B-23/with_under": true } } },
      ["ping", ID]
    );
    expect(check?.status).toBe("passed");
    expect(methods.filter((method) => method === "ping")).toHaveLength(1);
  });

  it("grades a recorded JSON-RPC ping result even at HTTP 400", async () => {
    const { check, methods } = await run(
      "2025-11-25",
      { ping: { _meta: { "com.example/pong": true } } },
      [ID],
      "ping-http-400"
    );
    expect(check?.status).toBe("passed");
    expect(methods.filter((method) => method === "ping")).toHaveLength(1);
  });

  it.each(VERSIONS)(
    "fails for a bad list key on %s even alongside valid keys",
    async (version) => {
      const { check } = await run(version, {
        "tools/list": {
          tools: [],
          _meta: { "a.b/ok": 1, "com.exa_mple/x": true },
        },
      });
      expect(check).toMatchObject({
        status: "failed",
        error: {
          message:
            'The _meta key "com.exa_mple/x" in tools/list has an invalid character inside the prefix label "exa_mple". Use only letters, digits and hyphens between the first and last characters.',
        },
        details: {
          method: "tools/list",
          key: "com.exa_mple/x",
          label: "exa_mple",
        },
      });
    }
  );

  it("skips the March revision even for a bad key", async () => {
    const { check, methods } = await run("2025-03-26", {
      "tools/list": { tools: [], _meta: { "bad_label/x": true } },
    });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(methods).not.toContain("ping");
  });

  it.each(VERSIONS)(
    "skips when only unprefixed keys are present on %s",
    async (version) => {
      const { check } = await run(version, {
        "tools/list": {
          tools: [],
          _meta: { unprefixed: { _meta: { "bad_label/x": 1 } } },
        },
      });
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
    }
  );

  it.each(["2025-03-26", ...VERSIONS] as const)(
    "gates a login wall by protocol version on %s",
    async (protocolVersion) => {
      const result = await new MCPConformanceTest({
        serverUrl: "http://127.0.0.1:1234/mcp",
        protocolVersion,
        checkIds: [ID],
        readinessIds: [],
        __suppressTelemetry: true,
        fetchFn: async () => new Response("Login required", { status: 401 }),
      }).run();
      if (protocolVersion === "2025-03-26") {
        expect(result.checks[0]).toMatchObject({
          status: "skipped",
          skipReason: "not-applicable",
        });
        return;
      }
      expect(result.checks[0]).toMatchObject({
        id: ID,
        status: "skipped",
        skipReason: "could-not-run",
        details: { missingInput: "login" },
      });
    }
  );

  function grade(message: unknown) {
    return gradeMetaPrefixes(
      { ...META_PREFIX_CHECK, status: "passed", durationMs: 0 },
      [{ message, origin: "test", requestMethod: "tools/list" }],
      MODERN
    );
  }

  it.each(["a.b+c.d/x", "bad name/x", "a.eñame/"])(
    "rejects %s on a listed tool",
    (key) => {
      expect(
        grade({
          jsonrpc: "2.0",
          id: 1,
          result: { tools: [{ _meta: { [key]: true } }] },
        }).status
      ).toBe("failed");
    }
  );

  it("checks notification metadata and embedded resource metadata", () => {
    const _meta = { "bad_label/x": true };
    expect(
      grade({
        jsonrpc: "2.0",
        method: "notifications/message",
        params: { _meta },
      }).status
    ).toBe("failed");
    expect(
      grade({
        jsonrpc: "2.0",
        id: 1,
        result: { messages: [{ content: { resource: { _meta } } }] },
      }).status
    ).toBe("failed");
  });

  it("does not grade metadata in a non-JSON-RPC gateway body", () => {
    expect(grade({ result: { _meta: { "bad_label/x": true } } })).toMatchObject(
      { status: "skipped", skipReason: "not-applicable" }
    );
  });

  it("leaves label edges, empty labels, key names and arbitrary payloads to their own rules", () => {
    const data = { _meta: { "bad_label/x": true } };
    expect(
      grade({
        jsonrpc: "2.0",
        id: 1,
        result: {
          _meta: {
            "1com..example-/a_b": data,
            "a.ñame/": true,
            "a-0\u{1F642}/x": true,
          },
          tools: [{ inputSchema: data }],
          structuredContent: data,
        },
      })
    ).toMatchObject({ status: "passed", details: { prefixedKeys: 3 } });
  });
});
