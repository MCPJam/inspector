/**
 * S124 (`modern-param-header-mismatch-rejected`): a server must compare each
 * `Mcp-Param-*` header with the same argument in the request body.
 *
 * 2026-07-28 basic/transports/streamable-http.mdx, Server Behavior for Custom
 * Headers: "Any server that processes the message body MUST validate that
 * encoded header values, after decoding if Base64-encoded, match the
 * corresponding values in the request body." Server Validation: servers "MUST
 * reject requests where the values specified in the headers do not match the
 * corresponding values in the request body."
 *
 * The check sends one call whose header and body differ. A refusal passes,
 * whatever its shape (HTTP 400 and `-32020` is S123's rule). A result means
 * the tool ran, so the server did not compare.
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

const ID: MCPCheckId = "modern-param-header-mismatch-rejected";
const EU = [{ toolName: REGION_TOOL, arguments: { region: "eu" } }];
const SENT = "Mcp-Param-Region=mcpjam-mismatch";

type ToolCall = { toolName: string; arguments?: Record<string, unknown> };

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

async function run(options: {
  server?: RegionServerOptions;
  toolCalls?: ToolCall[];
  /** The check's own tool call. */
  probe?: ToolCall;
  protocolVersion?: string;
  /** Every request answers this status with a JSON body (a login wall). */
  status?: number;
  /** The tool call answers this status with an HTML page. */
  callPage?: number;
  /** The tool call answers this status with this JSON-RPC error code. */
  callError?: { status: number; code: number };
  /** The tool call answers this status with a tool result (the tool ran). */
  callResult?: number;
  /** The tool call never answers, so the check's timer ends it. */
  callHangs?: boolean;
  /** The tool call opens a stream that breaks before any reply, with this status. */
  callStreamBreaks?: number;
  /** The tool call answers this status with this JSON body. */
  callJson?: { status: number; body: unknown };
  /** The tool call answers with one SSE event, finished or cut off before its blank line. */
  callSse?: { status: number; finished: boolean };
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
    ...(options.probe
      ? { paramHeaderMismatchRejectedProbe: options.probe }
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
      const isCall = method === "tools/call";
      if (isCall) options.sent?.push(Object.fromEntries(headers.entries()));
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
      if (!isCall) return server(input, init);
      const region = headers.get("mcp-param-region") ?? "(none)";
      if (options.callHangs) {
        log.push("tools/call (no answer)");
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted.", "AbortError"))
          );
        });
      }
      if (options.callStreamBreaks) {
        log.push("tools/call (broken stream)");
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": open\n\n"));
            controller.error(new Error("connection reset"));
          },
        });
        return new Response(body, {
          status: options.callStreamBreaks,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (options.callSse) {
        log.push("tools/call (sse)");
        const { id } = JSON.parse(String(init?.body));
        const reply = JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: { code: -32020, message: "Header mismatch" },
        });
        const { finished } = options.callSse;
        let sent = false;
        // The stream ends a moment after the event, so the reader has the
        // event before the stream breaks, as on a real connection.
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (!sent) {
              sent = true;
              controller.enqueue(
                new TextEncoder().encode(
                  `data: ${reply}\n${finished ? "\n" : ""}`
                )
              );
              return;
            }
            await new Promise((resolve) => setTimeout(resolve, 20));
            if (finished) controller.close();
            else controller.error(new Error("connection reset"));
          },
        });
        return new Response(body, {
          status: options.callSse.status,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (options.callJson) {
        log.push("tools/call (scripted body)");
        return Response.json(options.callJson.body, {
          status: options.callJson.status,
        });
      }
      if (options.callResult) {
        log.push(`tools/call (scripted result) Mcp-Param-Region=${region}`);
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
      if (options.callError) {
        log.push("tools/call (scripted error)");
        const { id } = JSON.parse(String(init?.body));
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            error: { code: options.callError.code, message: "Header mismatch" },
          },
          { status: options.callError.status }
        );
      }
      if (options.callPage) {
        log.push("tools/call (page)");
        return new Response("<html>Not JSON-RPC</html>", {
          status: options.callPage,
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

describe("S124 an Mcp-Param header is compared with the body (2026-07-28)", () => {
  it("P1: passes when the server refuses the call whose header and body differ", async () => {
    const { check, log } = await run({ toolCalls: EU });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    // One call, with the body's "eu" and another value in the header.
    expect(calls(log)).toEqual([`tools/call ${SENT}`]);
    expect(check.details).toMatchObject({
      probedTool: REGION_TOOL,
      header: "Mcp-Param-Region",
      sent: "mcpjam-mismatch",
      bodyArgument: "arguments.region",
      expectedHeader: "Mcp-Param-Region: eu",
      httpStatus: 400,
      jsonRpcCode: -32020,
    });
  });

  it.each([
    [200, -32020],
    [400, -32600],
    [422, -32602],
    [500, -32603],
  ])(
    "P1: passes a refusal with HTTP %i and %i: the shape of the refusal is S123's rule",
    async (status, code) => {
      const { check, log } = await run({
        callError: { status, code },
        toolCalls: EU,
      });
      expect([check.status, check.error?.message]).toEqual([
        "passed",
        undefined,
      ]);
      expect(check.details).toMatchObject({
        httpStatus: status,
        jsonRpcCode: code,
      });
      expect(calls(log)).toEqual(["tools/call (scripted error)"]);
    }
  );

  it("P1: passes a bare HTTP 400, the status the spec names for this refusal", async () => {
    const { check } = await run({ callPage: 400, toolCalls: EU });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details).toMatchObject({ httpStatus: 400 });
  });

  it("F1: fails when the server runs the tool with the mismatched header", async () => {
    const { check, log } = await run({ callResult: 200, toolCalls: EU });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      `tools/call ${REGION_TOOL} with Mcp-Param-Region: mcpjam-mismatch, which does not match arguments.region in the body (a client sends Mcp-Param-Region: eu)`
    );
    expect(check.error?.message).toContain(
      "answered it with HTTP 200 and a result, so the tool ran"
    );
    expect(calls(log)).toEqual([`tools/call (scripted result) ${SENT}`]);
  });

  it("fails a tool result at HTTP 400: the tool ran, so the call was not refused", async () => {
    const { check } = await run({ callResult: 400, toolCalls: EU });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "answered it with HTTP 400 and a result, so the tool ran"
    );
  });

  it.each([403, 429])(
    "fails a tool result at HTTP %i: the tool ran, whatever the status",
    async (status) => {
      const { check } = await run({ callResult: status, toolCalls: EU });
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain(
        `answered it with HTTP ${status} and a result, so the tool ran`
      );
    }
  );

  it("fails a 200 with no JSON-RPC answer without claiming the tool ran", async () => {
    const { check } = await run({ callPage: 200, toolCalls: EU });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "answered it with HTTP 200 and no JSON-RPC reply to the call."
    );
    expect(check.error?.message).not.toContain("the tool ran");
  });

  it.each([
    ["no JSON-RPC envelope", { error: { code: 123, message: "unavailable" } }],
    [
      "another request's id",
      {
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32020, message: "Header mismatch" },
      },
    ],
    [
      "a notification",
      {
        jsonrpc: "2.0",
        method: "notifications/message",
        params: { level: "info", data: "hi" },
      },
    ],
  ])(
    "fails a 200 whose only error-like body has %s: it is not a reply to the call",
    async (_label, body) => {
      const { check, log } = await run({
        callJson: { status: 200, body },
        toolCalls: EU,
      });
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain("no JSON-RPC reply to the call");
      expect(calls(log)).toEqual(["tools/call (scripted body)"]);
    }
  );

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

  it.each([
    ["integer", 5, "6"],
    ["boolean", true, "false"],
    ["string", "mcpjam-mismatch", "mcpjam-mismatch-2"],
  ])(
    "sends another value of the same kind for a %s argument",
    async (regionType, value, sent) => {
      const { check, log } = await run({
        regionType,
        toolCalls: [{ toolName: REGION_TOOL, arguments: { region: value } }],
      });
      expect(check.status).toBe("passed");
      expect(calls(log)).toEqual([`tools/call Mcp-Param-Region=${sent}`]);
    }
  );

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
    expect(check.details).toMatchObject({
      expectedHeader: "Mcp-Param-Region: eu",
    });
  });

  it("uses the check's own tool call instead of the shared tool calls", async () => {
    const { check, log } = await run({
      probe: { toolName: REGION_TOOL, arguments: { region: "ap" } },
      toolCalls: EU,
    });
    expect(check.status).toBe("passed");
    expect(calls(log)).toHaveLength(1);
    expect(check.details).toMatchObject({
      expectedHeader: "Mcp-Param-Region: ap",
    });
  });

  it("does not fall back to the shared tool calls when its own sets no header argument", async () => {
    const { check, log } = await run({
      probe: { toolName: REGION_TOOL, arguments: {} },
      toolCalls: EU,
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(calls(log)).toEqual([]);
  });

  it("sends the changed value even when the operator sets the header as a custom header", async () => {
    const sent: Array<Record<string, string>> = [];
    const { check } = await run({
      toolCalls: EU,
      customHeaders: { "mcp-param-REGION": "eu", "X-Team": "qa" },
      sent,
    });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.["mcp-param-region"]).toBe("mcpjam-mismatch");
    expect(sent[0]?.["x-team"]).toBe("qa");
  });

  it("does not run, and sends no call, when the arguments do not fit the tool's schema", async () => {
    // Such a call is refused for its arguments, which shows nothing about
    // the header.
    const { check, log } = await run({
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: 5 } }],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details).toMatchObject({
      probedTool: REGION_TOOL,
      missingInput: "toolCallProbe",
    });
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

  it.each([[[]], [null], ["tools"]])(
    "could not run when server/discover's capabilities is %j, not an object",
    async (capabilities) => {
      const { check, log } = await run({ toolCalls: EU, capabilities });
      expect(verdict(check)).toBe("could-not-run");
      expect(calls(log)).toEqual([]);
    }
  );

  it("is not applicable when the server does not advertise tools", async () => {
    const { check, log } = await run({ toolCalls: EU, capabilities: {} });
    expect(verdict(check)).toBe("not-applicable");
    expect(calls(log)).toEqual([]);
  });

  it("could not run when the tool call gets no answer before the check's timer ends", async () => {
    const { check, log } = await run({
      callHangs: true,
      toolCalls: EU,
      checkTimeout: 200,
    });
    expect(verdict(check)).toBe("could-not-run");
    // The side-effecting call is sent once, not retried.
    expect(calls(log)).toEqual(["tools/call (no answer)"]);
  });

  it.each([200, 400])(
    "could not run when an HTTP %i answer stream breaks before any reply",
    async (status) => {
      const { check, log } = await run({
        callStreamBreaks: status,
        toolCalls: EU,
      });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain("ended before a JSON-RPC reply");
      expect(calls(log)).toEqual(["tools/call (broken stream)"]);
    }
  );

  it("passes a refusal sent as a finished SSE event", async () => {
    const { check, log } = await run({
      callSse: { status: 200, finished: true },
      toolCalls: EU,
    });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details).toMatchObject({ jsonRpcCode: -32020 });
    expect(calls(log)).toEqual(["tools/call (sse)"]);
  });

  it("could not run when the stream breaks before the refusal's SSE event is finished", async () => {
    // A client never dispatches an event cut off before its blank line.
    const { check, log } = await run({
      callSse: { status: 200, finished: false },
      toolCalls: EU,
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("ended before a JSON-RPC reply");
    expect(calls(log)).toEqual(["tools/call (sse)"]);
  });

  it.each([401, 403, 429])(
    "could not run when the call is answered HTTP %i with a JSON-RPC error: the header was never judged",
    async (status) => {
      const { check, log } = await run({
        callError: { status, code: -32001 },
        toolCalls: EU,
      });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.details).toMatchObject({
        httpStatus: status,
        jsonRpcCode: -32001,
      });
      expect(calls(log)).toEqual(["tools/call (scripted error)"]);
    }
  );

  it("reports the missing login when the call is answered 401 with a JSON-RPC error", async () => {
    const { check } = await run({
      callError: { status: 401, code: -32001 },
      toolCalls: EU,
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details).toMatchObject({
      httpStatus: 401,
      authorizationRequired: true,
    });
  });

  it("could not run when a 502 carries only a JSON-RPC notification, not a reply", async () => {
    const { check } = await run({
      callJson: {
        status: 502,
        body: {
          jsonrpc: "2.0",
          method: "notifications/message",
          params: { level: "error", data: "down" },
        },
      },
      toolCalls: EU,
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("HTTP 502");
  });

  it.each([401, 502])(
    "could not run when something in front of the server answers the call with HTTP %i",
    async (status) => {
      const { check } = await run({ callPage: status, toolCalls: EU });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain(`HTTP ${status}`);
    }
  );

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
