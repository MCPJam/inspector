import { describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import {
  REGION_TOOL,
  regionServerFetch,
} from "../support/region-tool-server.js";

const ID = "modern-param-header-not-expected-when-absent";
const FIXTURE = { toolName: REGION_TOOL };

async function run(
  options: {
    required?: boolean;
    listUnauthorized?: boolean;
    integerZone?: boolean;
    args?: Record<string, unknown>;
    refusal?: { status: number; code?: number };
    gatewayResult?: boolean;
    toolReply?: (requestId: number) => unknown;
    streamReply?: (requestId: number) => string;
    noFixture?: boolean;
    hangs?: boolean;
    skipFixtures?: boolean;
  } = {}
) {
  const requests: string[] = [];
  const calls: { headers: Headers; args: unknown }[] = [];
  const server = regionServerFetch({ missingHeader: "serve" }, []);
  const run = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: "2026-07-28",
    checkIds: [ID],
    readinessIds: [],
    ...(options.hangs ? { checkTimeout: 50 } : {}),
    ...(options.skipFixtures ? { absentParamHeaderProbe: null } : {}),
    fixtures: {
      toolCalls: options.noFixture
        ? []
        : [{ ...FIXTURE, arguments: options.args }],
    },
    customHeaders: { "mCp-PaRaM-rEgIoN": "configured" },
    __suppressTelemetry: true,
    fetchFn: async (input, init) => {
      const body = JSON.parse(String(init?.body));
      requests.push(body.method);
      if (body.method === "tools/list") {
        if (options.listUnauthorized)
          return new Response(null, { status: 401 });
        const listing = await (await server(input, init)).json();
        const schema = listing.result.tools[0].inputSchema;
        schema.properties.zone = {
          type: options.integerZone ? "integer" : "string",
          "x-mcp-header": "Zone",
        };
        if (options.required) schema.required = ["region", "zone"];
        return Response.json(listing);
      }
      if (body.method === "tools/call") {
        calls.push({
          headers: new Headers(init?.headers),
          args: body.params.arguments,
        });
        if (options.hangs) {
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(
                new DOMException("The operation was aborted.", "AbortError")
              )
            );
          });
        }
        if (options.refusal) {
          const { status, code } = options.refusal;
          return code === undefined
            ? new Response("Unavailable", { status })
            : Response.json(
                {
                  jsonrpc: "2.0",
                  id: body.id,
                  error: { code, message: "Header missing" },
                },
                { status }
              );
        }
        if (options.gatewayResult) {
          return Response.json(
            { result: { message: "Bad Gateway" } },
            { status: 502 }
          );
        }
        if (options.streamReply) {
          return new Response(options.streamReply(body.id), {
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        if (options.toolReply) return Response.json(options.toolReply(body.id));
      }
      return server(input, init);
    },
  }).run();
  return { check: run.checks.find(({ id }) => id === ID), requests, calls };
}

describe("S488: absent tool parameter headers", () => {
  it("P1: calls once without a header for the absent optional argument", async () => {
    const { check, requests, calls } = await run({ args: { zone: "eu" } });
    expect(check?.status).toBe("passed");
    expect(requests).toEqual(["server/discover", "tools/list", "tools/call"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual({ zone: "eu" });
    expect(calls[0]?.headers.get("Mcp-Param-Region")).toBeNull();
    expect(calls[0]?.headers.get("Mcp-Param-Zone")).toBe("eu");
    expect(calls[0]?.headers.get("Mcp-Name")).toBe(REGION_TOOL);
  });

  it.each([400, 200])(
    "F1: fails a HeaderMismatch at HTTP %i without retrying",
    async (status) => {
      const { check, calls } = await run({
        args: { zone: "eu" },
        refusal: { status, code: -32020 },
      });
      expect(check?.status).toBe("failed");
      expect(check?.error?.message).toContain("no Mcp-Param-Region header");
      expect(check?.error?.message).toContain("-32020");
      expect(check?.details?.sentHeaders).toEqual(["Mcp-Param-Zone"]);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.headers.get("Mcp-Param-Region")).toBeNull();
      expect(calls[0]?.headers.get("Mcp-Param-Zone")).toBe("eu");
    }
  );

  it("S1: skips when the mirrored arguments cannot be omitted", async () => {
    const { check, calls } = await run({ required: true });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(calls).toHaveLength(0);
  });

  it("asks for login when tools/list returns 401", async () => {
    const { check, calls } = await run({ listUnauthorized: true });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "login", httpStatus: 401 },
    });
    expect(calls).toHaveLength(0);
  });

  it("skips a fixture when a supplied integer cannot be mirrored", async () => {
    const { check, calls } = await run({
      integerZone: true,
      args: { zone: Number.MAX_SAFE_INTEGER + 1 },
    });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "absentParamHeaderProbe" },
    });
    expect(calls).toHaveLength(0);
  });

  it("W1: a 401 from the tool endpoint is not a server failure", async () => {
    const { check, calls } = await run({ refusal: { status: 401 } });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "login" },
    });
    expect(calls).toHaveLength(1);
  });

  it.each([{ status: 400, code: -32602 }, { status: 502 }])(
    "cannot infer header enforcement from an unrelated refusal: %o",
    async (refusal) => {
      const { check, calls } = await run({ refusal });
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
      expect(check?.error?.message).toContain(`HTTP ${refusal.status}`);
      expect(calls).toHaveLength(1);
    }
  );

  it("leaves the rule untested without a tool selection", async () => {
    const { check, calls } = await run({ noFixture: true });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "absentParamHeaderProbe" },
    });
    expect(calls).toHaveLength(0);
  });

  it("does not accept a gateway's bare result as a tool result", async () => {
    const { check, calls } = await run({ gatewayResult: true });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(check?.error?.message).toContain("HTTP 502");
    expect(calls).toHaveLength(1);
  });

  it.each([
    [
      "both a result and a header error",
      (id: number) => ({
        jsonrpc: "2.0",
        id,
        result: {},
        error: { code: -32020, message: "Header missing" },
      }),
    ],
    [
      "a result with a null error",
      (id: number) => ({
        jsonrpc: "2.0",
        id,
        result: {},
        error: null,
      }),
    ],
    ["a bare result", () => ({ result: {} })],
    ["a result without an id", () => ({ jsonrpc: "2.0", result: {} })],
    [
      "a result with the wrong id",
      (id: number) => ({ jsonrpc: "2.0", id: id + 1, result: {} }),
    ],
    ["a null result", (id: number) => ({ jsonrpc: "2.0", id, result: null })],
    [
      "a bare error",
      () => ({ error: { code: -32020, message: "Header missing" } }),
    ],
    [
      "a HeaderMismatch without an error message",
      (id: number) => ({
        jsonrpc: "2.0",
        id,
        error: { code: -32020 },
      }),
    ],
    [
      "an error with the wrong id",
      (id: number) => ({
        jsonrpc: "2.0",
        id: id + 1,
        error: { code: -32020, message: "Header missing" },
      }),
    ],
  ] as const)("does not grade %s at HTTP 200", async (_label, toolReply) => {
    const { check, calls } = await run({ toolReply });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(calls).toHaveLength(1);
  });

  it.each(["unterminated", "custom event"])(
    "ignores a %s SSE reply",
    async (kind) => {
      const { check } = await run({
        streamReply: (id) => {
          const data =
            "data: " + JSON.stringify({ jsonrpc: "2.0", id, result: {} });
          return kind === "unterminated"
            ? data + "\n"
            : "event: custom\n" + data + "\n\n";
        },
      });
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
    }
  );

  it("passes a matching result with an extra top-level member", async () => {
    const { check, calls } = await run({
      toolReply: (id) => ({
        jsonrpc: "2.0",
        id,
        result: {},
        traceId: "trace-1",
      }),
    });
    expect(check?.status).toBe("passed");
    expect(calls).toHaveLength(1);
  });

  it("fails a matching HeaderMismatch with an extra top-level member", async () => {
    const { check, calls } = await run({
      toolReply: (id) => ({
        jsonrpc: "2.0",
        id,
        error: { code: -32020, message: "Header missing" },
        traceId: "trace-1",
      }),
    });
    expect(check).toMatchObject({
      status: "failed",
      details: { jsonRpcCode: -32020 },
    });
    expect(check?.details).not.toHaveProperty("jsonRpcMessage");
    expect(calls).toHaveLength(1);
  });

  it("warns when the one tool call times out", async () => {
    const { check, calls } = await run({ hangs: true });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(check?.error?.message).toContain("The server did not answer within");
    expect(calls).toHaveLength(1);
  });

  it("does not call a fixture when scoped setup opts out of using fixtures", async () => {
    const { check, calls } = await run({ skipFixtures: true });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "absentParamHeaderProbe" },
    });
    expect(calls).toHaveLength(0);
  });
});
