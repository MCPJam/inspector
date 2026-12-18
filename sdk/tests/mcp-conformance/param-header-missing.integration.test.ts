/**
 * S126 (`modern-param-header-missing-rejected`): a server must refuse a call
 * whose `Mcp-Param-*` header is missing while the body has the value.
 *
 * 2026-07-28 basic/transports/streamable-http.mdx, Server Behavior for Custom
 * Headers: "Client omits header but value is in body" → "Server MUST reject
 * the request", and the same section requires HTTP 400 and JSON-RPC `-32020`
 * (`HeaderMismatch`) for any header validation failure. The check needs the operator's tool call that sets an `x-mcp-header` argument;
 * without one there is no header to leave out.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import {
  REGION_TOOL,
  regionServerFetch,
  type RegionServerLog,
  type RegionServerOptions,
} from "../support/region-tool-server.js";
import {
  PROTOCOL_CHECK_INTRUSIVENESS,
  isBackgroundSafeCheck,
} from "../../src/server-features/check-intrusiveness.js";
import { checkRef } from "../../src/server-features/check-map/index.js";

const ID: MCPCheckId = "modern-param-header-missing-rejected";
const EU = [{ toolName: REGION_TOOL, arguments: { region: "eu" } }];

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

async function run(options: {
  server?: RegionServerOptions;
  toolCalls?: Array<{ toolName: string; arguments?: Record<string, unknown> }>;
  protocolVersion?: string;
  /** Every request answers this status with a JSON body (a login wall). */
  status?: number;
  /** The tool call answers this status with an HTML page (a gateway). */
  callGateway?: number;
  /** The tool call answers this status with this JSON-RPC error code. */
  callError?: { status: number; code: number };
  /** The tool call answers this status with a tool result (the tool ran). */
  callResult?: number;
  /** The tool call never answers, so the check's timer ends it. */
  callHangs?: boolean;
  /** The tool call answers with this response, built from the call's id. */
  callAnswer?: (id: unknown) => Response;
  customHeaders?: Record<string, string>;
  /** Replace server/discover's capabilities with this value. */
  capabilities?: unknown;
  /** Declare the region argument with this JSON Schema type in tools/list. */
  regionType?: string;
  /** Headers the tool call carried, by lower-case name. */
  sent?: Array<Record<string, string>>;
  checkTimeout?: number;
}): Promise<{ check: MCPCheckResult; log: RegionServerLog }> {
  const log: RegionServerLog = [];
  const server = regionServerFetch(options.server ?? {}, log);
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? "2026-07-28",
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: options.checkTimeout ?? 5_000,
    ...(options.toolCalls
      ? { fixtures: { toolCalls: options.toolCalls } }
      : {}),
    ...(options.customHeaders ? { customHeaders: options.customHeaders } : {}),
    fetchFn: async (input, init) => {
      if (options.status) {
        return Response.json(
          { error: "unauthorized" },
          { status: options.status }
        );
      }
      const headers = new Headers(init?.headers);
      const method = headers.get("Mcp-Method");
      if (method === "tools/call") {
        options.sent?.push(Object.fromEntries(headers.entries()));
      }
      if (options.capabilities !== undefined && method === "server/discover") {
        const answer = await (await server(input, init)).json();
        answer.result.capabilities = options.capabilities;
        return Response.json(answer);
      }
      if (options.regionType && method === "tools/list") {
        const answer = await (await server(input, init)).json();
        for (const tool of answer.result.tools ?? []) {
          tool.inputSchema.properties.region.type = options.regionType;
        }
        return Response.json(answer);
      }
      if (options.callHangs && method === "tools/call") {
        log.push("tools/call (no answer)");
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted.", "AbortError"))
          );
        });
      }
      if (options.callAnswer && method === "tools/call") {
        log.push("tools/call (scripted answer)");
        return options.callAnswer(JSON.parse(String(init?.body)).id);
      }
      if (options.callResult && method === "tools/call") {
        log.push("tools/call (scripted result)");
        const { id } = JSON.parse(String(init?.body));
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: "ran" }] },
          },
          { status: options.callResult }
        );
      }
      if (options.callError && method === "tools/call") {
        log.push("tools/call (scripted error)");
        const { id } = JSON.parse(String(init?.body));
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            error: { code: options.callError.code, message: "Missing header" },
          },
          { status: options.callError.status }
        );
      }
      if (options.callGateway && method === "tools/call") {
        log.push("tools/call (gateway)");
        return new Response("<html>Bad gateway</html>", {
          status: options.callGateway,
          headers: { "Content-Type": "text/html" },
        });
      }
      return server(input, init);
    },
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`check ${ID} not found`);
  return { check, log };
}

const calls = (log: RegionServerLog) =>
  log.filter((line) => line.startsWith("tools/call"));

describe("S126 a missing Mcp-Param header is rejected (2026-07-28)", () => {
  it("P1: passes when the server refuses the call with HTTP 400 and -32020", async () => {
    const { check, log } = await run({ toolCalls: EU });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(calls(log)).toEqual(["tools/call Mcp-Param-Region=(none)"]);
    expect(check.details).toMatchObject({
      probedTool: REGION_TOOL,
      omittedHeader: "Mcp-Param-Region",
      bodyArgument: "arguments.region",
      expectedHeader: "Mcp-Param-Region: eu",
      httpStatus: 400,
      jsonRpcCode: -32020,
    });
  });

  it("S1: skips a tool whose x-mcp-header argument is a number, and sends no call", async () => {
    // 2026-07-28 does not permit x-mcp-header on a number argument, so a
    // conforming client drops the tool and never calls it.
    const { check, log } = await run({
      regionType: "number",
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: 5 } }],
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(calls(log)).toEqual([]);
  });

  it("still probes an integer x-mcp-header argument", async () => {
    const { check, log } = await run({
      regionType: "integer",
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: 5 } }],
    });
    expect(check.status).toBe("passed");
    expect(calls(log)).toEqual(["tools/call Mcp-Param-Region=(none)"]);
  });

  it("F1: fails when the server runs the tool without the header", async () => {
    const { check, log } = await run({
      server: { missingHeader: "serve" },
      toolCalls: EU,
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      `tools/call ${REGION_TOOL} with arguments.region in the body and no Mcp-Param-Region header (a client sends Mcp-Param-Region: eu)`
    );
    expect(check.error?.message).toContain(
      "answered it with HTTP 200 and no error, so the tool ran"
    );
    expect(calls(log)).toEqual(["tools/call Mcp-Param-Region=(none)"]);
  });

  it("fails when the server refuses with another code than -32020", async () => {
    const { check } = await run({
      server: { missingHeader: "invalid-params" },
      toolCalls: EU,
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "refused it with HTTP 400 and -32602"
    );
  });

  it.each([
    [200, -32020],
    [200, -32602],
    [422, -32600],
    [422, -32020],
  ])(
    "fails when the server refuses with HTTP %i and %i: only 400 with -32020 passes",
    async (status, code) => {
      const { check, log } = await run({
        callError: { status, code },
        toolCalls: EU,
      });
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain(
        `refused it with HTTP ${status} and ${code}`
      );
      expect(check.error?.message).toContain("with HTTP 400 and -32020");
      expect(calls(log)).toEqual(["tools/call (scripted error)"]);
    }
  );

  it("passes a scripted HTTP 400 with -32020", async () => {
    const { check } = await run({
      callError: { status: 400, code: -32020 },
      toolCalls: EU,
    });
    expect(check.status).toBe("passed");
  });

  it("calls only the first tool call that sets an x-mcp-header argument", async () => {
    const { check, log } = await run({
      toolCalls: [
        { toolName: REGION_TOOL, arguments: {} },
        { toolName: REGION_TOOL, arguments: { region: "eu" } },
        { toolName: REGION_TOOL, arguments: { region: "us" } },
      ],
    });
    expect(check.status).toBe("passed");
    expect(calls(log)).toHaveLength(1);
  });

  it("S1: is not applicable without a tool call, and sends none", async () => {
    const { check, log } = await run({});
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("fixtures.toolCalls");
    expect(calls(log)).toEqual([]);
  });

  it("S1: is not applicable when the tool call does not set the argument", async () => {
    const { check, log } = await run({
      toolCalls: [{ toolName: REGION_TOOL, arguments: {} }],
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain(
      "gives a value to an x-mcp-header argument"
    );
    expect(calls(log)).toEqual([]);
  });

  it("S1: is not applicable when the tool declares no x-mcp-header", async () => {
    const { check, log } = await run({
      server: { listingsWithoutTheMark: 99 },
      toolCalls: EU,
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(calls(log)).toEqual([]);
  });

  it.each(["malformed", "unreachable"] as const)(
    "could not run when the tools listing is %s, so the header is unknown",
    async (how) => {
      const { check, log } = await run({
        server: { brokenListing: { nth: 1, how } },
        toolCalls: EU,
      });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain("tools listing");
      expect(calls(log)).toEqual([]);
    }
  );

  it("W1: could not run behind a login wall", async () => {
    const { check } = await run({ status: 401, toolCalls: EU });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
  });

  it("never sends the left-out header, even when the operator sets it as a custom header", async () => {
    const sent: Array<Record<string, string>> = [];
    const { check, log } = await run({
      toolCalls: EU,
      customHeaders: { "mcp-param-REGION": "eu", "X-Team": "qa" },
      sent,
    });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(calls(log)).toEqual(["tools/call Mcp-Param-Region=(none)"]);
    expect(sent[0]?.["mcp-param-region"]).toBeUndefined();
    expect(sent[0]?.["x-team"]).toBe("qa");
  });

  it.each([[[]], [null], ["tools"]])(
    "could not run when server/discover's capabilities is %j, not an object",
    async (capabilities) => {
      const { check, log } = await run({ toolCalls: EU, capabilities });
      expect(verdict(check)).toBe("could-not-run");
      expect(calls(log)).toEqual([]);
    }
  );

  it("fails a 400 with no JSON-RPC error without claiming the tool ran", async () => {
    const { check } = await run({ callGateway: 400, toolCalls: EU });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "answered it with HTTP 400 and no JSON-RPC error."
    );
    expect(check.error?.message).not.toContain("the tool ran");
  });

  it("fails a 400 that carries a tool result: the tool ran", async () => {
    const { check } = await run({ callResult: 400, toolCalls: EU });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "answered it with HTTP 400 and no error, so the tool ran"
    );
  });

  it("could not run when the tool call gets no answer before the check's timer ends", async () => {
    const { check, log } = await run({
      callHangs: true,
      toolCalls: EU,
      checkTimeout: 200,
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.status).not.toBe("failed");
    // The side-effecting call is sent once, not retried.
    expect(calls(log)).toEqual(["tools/call (no answer)"]);
  });

  it("fails a 200 with no JSON-RPC answer without claiming the tool ran from the body", async () => {
    const { check } = await run({ callGateway: 200, toolCalls: EU });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "answered it with HTTP 200 and no error"
    );
  });

  it("could not run when a -32020 SSE event is cut off before its blank line", async () => {
    // A client never dispatches an event its blank line did not close, so the
    // refusal was never delivered.
    const { check } = await run({
      toolCalls: EU,
      callAnswer: (id) =>
        new Response(
          `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32020, message: "Missing header" },
          })}\n`,
          { status: 400, headers: { "Content-Type": "text/event-stream" } }
        ),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("could not be read in full");
  });

  it("could not run when the 200 answer breaks before any JSON-RPC reply", async () => {
    // A body that breaks mid-read shows nothing about whether the tool ran.
    const { check } = await run({
      toolCalls: EU,
      callAnswer: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("connection reset"));
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        ),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("could not be read in full");
  });

  it("could not run when something in front of the server answers the call", async () => {
    const { check } = await run({ callGateway: 502, toolCalls: EU });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("HTTP 502");
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
    "is not applicable on %s",
    async (protocolVersion) => {
      const { check } = await run({ protocolVersion, toolCalls: EU });
      expect(verdict(check)).toBe("not-applicable");
    }
  );

  it("is not run in the background: it calls the operator's tool", () => {
    const backgroundSafe = (
      Object.keys(PROTOCOL_CHECK_INTRUSIVENESS) as MCPCheckId[]
    ).filter((id) => isBackgroundSafeCheck(checkRef("protocol", id)));
    expect(backgroundSafe).not.toContain(ID);
    expect(
      PROTOCOL_CHECK_INTRUSIVENESS[
        ID as keyof typeof PROTOCOL_CHECK_INTRUSIVENESS
      ]
    ).toBe("side-effecting");
  });
});
