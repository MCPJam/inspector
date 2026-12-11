/**
 * S128 (`modern-missing-name-header-error-code`): a `tools/call` that names a
 * tool and has no `Mcp-Name` header must get JSON-RPC error `-32020`.
 *
 * The scripted server answers `server/discover` and `tools/list` like a
 * 2026-07-28 server, and answers `tools/call` with whatever the test gives.
 * Every request is recorded, headers and body, so the tests can read the
 * exact request the check sent.
 */

import { describe, expect, it } from "vitest";
import { runModernChecks } from "../../src/mcp-conformance/checks/modern.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";
import type { MCPConformanceConfig } from "../../src/mcp-conformance/types.js";

const CHECK = "modern-missing-name-header-error-code";
const VERSION = "2026-07-28";
const CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";

interface Sent {
  headers: Headers;
  /** The parsed body, exactly as it went out. */
  body: unknown;
}

type Call = {
  id?: unknown;
  method?: string;
  params?: {
    name?: string;
    arguments?: unknown;
    _meta?: Record<string, unknown>;
  };
};

function json(message: unknown, status = 200): Response {
  return new Response(JSON.stringify(message), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const refusal =
  (code: number, status = 400) =>
  (call: Call) =>
    json(
      { jsonrpc: "2.0", id: call.id, error: { code, message: "refused" } },
      status
    );

const served = (call: Call) =>
  json({
    jsonrpc: "2.0",
    id: call.id,
    result: { resultType: "complete", content: [{ type: "text", text: "hi" }] },
  });

const TOOLS = [
  { name: "hello", inputSchema: { type: "object", properties: {} } },
  {
    name: "hello-region",
    inputSchema: {
      type: "object",
      properties: { region: { type: "string", "x-mcp-header": "Region" } },
    },
  },
];

function server(
  answer: (call: Call) => Response | Promise<Response>,
  options: {
    capabilities?: Record<string, unknown>;
    /** The answer to `tools/list`, instead of the whole `TOOLS` list. */
    listTools?: (call: Call) => Response;
  } = {}
) {
  const sent: Sent[] = [];
  const fetchFn: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as Call;
    sent.push({ headers: new Headers(init?.headers), body });
    const result = (payload: Record<string, unknown>) =>
      json({
        jsonrpc: "2.0",
        id: body.id,
        result: { resultType: "complete", ...payload },
      });
    if (body.method === "server/discover") {
      return result({
        supportedVersions: [VERSION],
        capabilities: options.capabilities ?? { tools: {} },
        serverInfo: { name: "scripted", version: "1.0.0" },
      });
    }
    if (body.method === "tools/list") {
      return options.listTools?.(body) ?? result({ tools: TOOLS });
    }
    return await answer(body);
  };
  return { fetchFn, sent };
}

async function runCheck(
  fetchFn: typeof fetch,
  options: Partial<MCPConformanceConfig> = {}
) {
  const config = normalizeMCPConformanceConfig({
    serverUrl: "https://name-header.example.test/mcp",
    protocolVersion: VERSION,
    missingNameHeaderErrorCodeProbe: { toolName: "hello" },
    fetchFn,
    ...options,
  });
  const results = await runModernChecks(
    { config, serverUrl: config.serverUrl, fetchFn: config.fetchFn },
    new Set([CHECK])
  );
  return results[0];
}

function toolCalls(sent: Sent[]): Array<Sent & { body: Call }> {
  return sent.filter(
    (request): request is Sent & { body: Call } =>
      (request.body as Call).method === "tools/call"
  );
}

/** The one `tools/call` the check sent to a conforming server. */
async function probeRequest(options: Partial<MCPConformanceConfig> = {}) {
  const { fetchFn, sent } = server(refusal(-32020));
  await runCheck(fetchFn, options);
  const calls = toolCalls(sent);
  expect(calls).toHaveLength(1);
  return { call: calls[0], sent };
}

describe("S128 missing Mcp-Name header error code", () => {
  it("passes when the server refuses with -32020", async () => {
    const { fetchFn, sent } = server(refusal(-32020));
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("passed");
    expect(check.details).toMatchObject({
      probedTool: "hello",
      omittedHeader: "Mcp-Name",
      httpStatus: 400,
      jsonRpcCode: -32020,
    });
    // The call is sent once: a refusal is the answer, not a reason to retry.
    expect(toolCalls(sent)).toHaveLength(1);
  });

  it("passes on -32020 at another HTTP status, which is S129's to grade", async () => {
    const { fetchFn } = server(refusal(-32020, 200));
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("passed");
    expect(check.details?.httpStatus).toBe(200);
  });

  it("fails when the server refuses with another code", async () => {
    const { fetchFn } = server(refusal(-32600));
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("JSON-RPC error -32600");
    expect(check.error?.message).toContain("-32020");
    expect(check.details?.jsonRpcCode).toBe(-32600);
  });

  it("fails when the server serves the call", async () => {
    const { fetchFn } = server(served);
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("served the call");
  });

  it("fails on a 400 with no JSON-RPC error", async () => {
    const { fetchFn } = server(
      () => new Response("Bad Request", { status: 400 })
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("no JSON-RPC error");
  });

  it("is not applicable when no tool call was given", async () => {
    const { fetchFn, sent } = server(refusal(-32020));
    const check = await runCheck(fetchFn, {
      missingNameHeaderErrorCodeProbe: undefined,
    });
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("not-applicable");
    expect(toolCalls(sent)).toHaveLength(0);
  });

  it("is not applicable when the server has no tools", async () => {
    const { fetchFn, sent } = server(refusal(-32020), { capabilities: {} });
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("not-applicable");
    expect(toolCalls(sent)).toHaveLength(0);
  });

  it("is not applicable on a 2025 version, and sends nothing", async () => {
    const { fetchFn, sent } = server(refusal(-32020));
    const check = await runCheck(fetchFn, { protocolVersion: "2025-11-25" });
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("not-applicable");
    expect(sent).toHaveLength(0);
  });

  it("could not run when the server answers 401", async () => {
    const fetchFn: typeof fetch = async () =>
      new Response("Unauthorized", { status: 401 });
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
  });

  it("could not run when only the tool call answers 401", async () => {
    const { fetchFn } = server(
      () => new Response("Unauthorized", { status: 401 })
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
  });

  it("could not run when something in front of the server answers", async () => {
    const { fetchFn } = server(
      () => new Response("<html>Bad Gateway</html>", { status: 502 })
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
  });

  it.each([200, 400])(
    "could not run when the HTTP %i answer is cut off before any JSON-RPC reply",
    async (status) => {
      const { fetchFn } = server(
        () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new Error("connection reset"));
              },
            }),
            { status, headers: { "Content-Type": "application/json" } }
          )
      );
      const check = await runCheck(fetchFn);
      expect(check.status).toBe("skipped");
      expect(check.skipReason).toBe("could-not-run");
      expect(check.error?.message).toContain("could not be read in full");
    }
  );

  it("could not run when a -32020 SSE event is cut off before its blank line", async () => {
    // A client never dispatches an event its blank line did not close, so the
    // refusal was never delivered.
    const { fetchFn } = server(
      (call) =>
        new Response(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: call.id,
            error: { code: -32020, message: "refused" },
          })}\n`,
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        )
    );
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(check.error?.message).toContain("could not be read in full");
  });

  it("could not run when the call throws", async () => {
    const { fetchFn } = server(() => {
      throw new TypeError("connection reset");
    });
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
  });

  it("could not run, and sends no tool call, when the tools listing cannot be read", async () => {
    // Without the listing, the Mcp-Param headers a client sends are unknown,
    // so a -32020 could be about them and not about Mcp-Name.
    const { fetchFn, sent } = server(refusal(-32020), {
      listTools: refusal(-32603, 200),
    });
    const check = await runCheck(fetchFn);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(check.error?.message).toContain("tools listing could not be read");
    expect(toolCalls(sent)).toHaveLength(0);
  });

  it("still sends the call for a tool a complete listing does not name", async () => {
    const { fetchFn, sent } = server(refusal(-32020));
    const check = await runCheck(fetchFn, {
      missingNameHeaderErrorCodeProbe: { toolName: "hidden" },
    });
    expect(check.status).toBe("passed");
    const calls = toolCalls(sent);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.params?.name).toBe("hidden");
    expect(calls[0].headers.has("mcp-name")).toBe(false);
  });

  it("refuses a tool pick whose arguments are not an object", () => {
    expect(() =>
      normalizeMCPConformanceConfig({
        serverUrl: "https://name-header.example.test/mcp",
        protocolVersion: VERSION,
        missingNameHeaderErrorCodeProbe: {
          toolName: "hello",
          arguments: [] as never,
        },
      })
    ).toThrow(
      "missingNameHeaderErrorCodeProbe.arguments must be an object mapping argument names to values, got array"
    );
  });

  it("uses the first tool call fixture when the check has no tool of its own", async () => {
    const { call } = await probeRequest({
      missingNameHeaderErrorCodeProbe: undefined,
      fixtures: {
        toolCalls: [{ toolName: "hello-region", arguments: { region: "eu" } }],
      },
    });
    expect(call.body.params?.name).toBe("hello-region");
    expect(call.body.params?.arguments).toEqual({ region: "eu" });
  });

  it("uses its own tool over the tool call fixtures", async () => {
    const { call } = await probeRequest({
      fixtures: { toolCalls: [{ toolName: "hello-region" }] },
    });
    expect(call.body.params?.name).toBe("hello");
  });

  it("keeps the Mcp-Param headers a client sends for the tool", async () => {
    const { call } = await probeRequest({
      missingNameHeaderErrorCodeProbe: {
        toolName: "hello-region",
        arguments: { region: "eu" },
      },
    });
    expect(call.headers.get("Mcp-Param-Region")).toBe("eu");
    expect(call.headers.has("Mcp-Name")).toBe(false);
  });

  it("does not let a custom header put Mcp-Name back", async () => {
    const { call } = await probeRequest({
      customHeaders: { "mcp-name": "hello", "X-Team": "qa" },
    });
    expect(call.headers.has("Mcp-Name")).toBe(false);
    expect(call.headers.get("X-Team")).toBe("qa");
  });
});

/**
 * The probe is the request MCPJam's client sends, minus `Mcp-Name`. Each test
 * below holds it to one client rule from the rubric's S128 row.
 */
describe("S128 probe follows the client rules", () => {
  it("C022: the request id is a string or an integer", async () => {
    const { call } = await probeRequest();
    const id = call.body.id;
    expect(typeof id === "string" || Number.isInteger(id)).toBe(true);
  });

  it("C029: the POST carries one JSON-RPC message, not a batch", async () => {
    const { call } = await probeRequest();
    expect(Array.isArray(call.body)).toBe(false);
    expect(call.body).toMatchObject({ jsonrpc: "2.0", method: "tools/call" });
  });

  it("C033: MCP-Protocol-Version and Mcp-Method are sent, and only Mcp-Name is left out", async () => {
    const { call } = await probeRequest();
    expect(call.headers.get("MCP-Protocol-Version")).toBe(VERSION);
    expect(call.headers.get("Mcp-Method")).toBe("tools/call");
    expect(call.headers.has("Mcp-Name")).toBe(false);
    // The body still names the tool: the header is the one thing missing.
    expect(call.body.params?.name).toBe("hello");
  });

  it("C034: the request uses a version server/discover listed", async () => {
    const { call, sent } = await probeRequest();
    const discover = sent.find(
      (request) => (request.body as Call).method === "server/discover"
    );
    expect(discover).toBeDefined();
    // The scripted server lists exactly this version.
    expect([VERSION]).toContain(call.headers.get("MCP-Protocol-Version"));
    expect([VERSION]).toContain(call.body.params?._meta?.[VERSION_KEY]);
  });

  it("C064: the request id is not null", async () => {
    const { call } = await probeRequest();
    expect(call.body.id).not.toBeNull();
    expect(call.body.id).toBeDefined();
  });

  it("C065: no request id repeats in the run", async () => {
    const { sent } = await probeRequest({
      missingNameHeaderErrorCodeProbe: { toolName: "not-listed" },
    });
    const ids = sent.map((request) => (request.body as Call).id);
    // Discovery, the tools listing and the call: three requests, three ids.
    expect(ids.length).toBeGreaterThanOrEqual(3);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("C066: the request does not declare the roots capability", async () => {
    const { call } = await probeRequest();
    const capabilities = call.body.params?._meta?.[CAPABILITIES_KEY];
    expect(capabilities).toBeDefined();
    expect(capabilities).not.toHaveProperty("roots");
  });

  it("C067: the request does not declare the sampling capability", async () => {
    const { call } = await probeRequest();
    const capabilities = call.body.params?._meta?.[CAPABILITIES_KEY];
    expect(capabilities).toBeDefined();
    expect(capabilities).not.toHaveProperty("sampling");
  });
});
