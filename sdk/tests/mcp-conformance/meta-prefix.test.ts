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
  checkIds: MCPCheckId[] = [ID]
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
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: {
          ...(version === MODERN
            ? { resultType: "complete", ttlMs: 0, cacheScope: "private" }
            : {}),
          ...results[method],
        },
      });
    },
  }).run();
  return { check: result.checks.find((check) => check.id === ID), methods };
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

  it("shares the ping reply with Ping", async () => {
    const { check, methods } = await run(
      "2025-11-25",
      { ping: { _meta: { "a.B-23/with_under": true } } },
      ["ping", ID]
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
      [{ message, origin: "test" }],
      MODERN
    );
  }

  it.each(["a.b+c.d/x", "bad name/x", "a.ñame/"])(
    "rejects %s on a listed tool",
    (key) => {
      expect(
        grade({ result: { tools: [{ _meta: { [key]: true } }] } }).status
      ).toBe("failed");
    }
  );

  it("checks notification metadata and embedded resource metadata", () => {
    const _meta = { "bad_label/x": true };
    expect(
      grade({ method: "notifications/message", params: { _meta } }).status
    ).toBe("failed");
    expect(
      grade({ result: { messages: [{ content: { resource: { _meta } } }] } })
        .status
    ).toBe("failed");
  });

  it("leaves label edges, empty labels, key names and arbitrary payloads to their own rules", () => {
    const data = { _meta: { "bad_label/x": true } };
    expect(
      grade({
        result: {
          _meta: { "1com..example-/a_b": data },
          tools: [{ inputSchema: data }],
          structuredContent: data,
        },
      })
    ).toMatchObject({ status: "passed", details: { prefixedKeys: 1 } });
  });
});
