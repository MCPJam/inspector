/**
 * S123 (`modern-param-header-mismatch`): a server must refuse a call whose
 * `Mcp-Param-*` header does not match the body.
 *
 * 2026-07-28 basic/transports/streamable-http.mdx, Server Behavior for Custom
 * Headers: "Any server that processes the message body MUST validate that
 * encoded header values, after decoding if Base64-encoded, match the
 * corresponding values in the request body", rejected with HTTP 400 and
 * JSON-RPC `-32020` (`HeaderMismatch`). The check needs the operator's tool
 * call that sets an `x-mcp-header` argument; without one there is no header
 * to change.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import { mismatchedHeaderValue } from "../../src/mcp-conformance/checks/param-header-mismatch.js";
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

const ID: MCPCheckId = "modern-param-header-mismatch";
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
  /** The tool call answers this status and JSON body instead of the server. */
  call?: { status: number; body: (id: unknown) => unknown };
  customHeaders?: Record<string, string>;
  /** Replace server/discover's capabilities with this value. */
  capabilities?: unknown;
  /** Declare the region argument with this JSON Schema type in tools/list. */
  regionType?: string;
  /** Headers the tool call carried, by lower-case name. */
  sent?: Array<Record<string, string>>;
  /** The tool call never answers, so the check's timer ends it. */
  callHangs?: boolean;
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
        log.push("tools/call (hangs)");
        return await new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError"))
          );
        });
      }
      if (options.call && method === "tools/call") {
        log.push(
          `tools/call (scripted) Mcp-Param-Region=${headers.get("mcp-param-region")}`
        );
        const id = JSON.parse(String(init?.body)).id;
        return Response.json(options.call.body(id), {
          status: options.call.status,
        });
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

/** A server that does not compare: it runs the tool whatever the header says. */
const RUNS_THE_TOOL = {
  status: 200,
  body: (id: unknown) => ({
    jsonrpc: "2.0",
    id,
    result: { resultType: "complete", content: [{ type: "text", text: "hi" }] },
  }),
};

describe("mismatchedHeaderValue", () => {
  it.each([
    ["eu", "string", "mcpjam-mismatch"],
    ["mcpjam-mismatch", "string", "mcpjam-mismatch-2"],
    ["=?base64?w7E=?=", "string", "mcpjam-mismatch"],
    ["true", "boolean", "false"],
    ["false", "boolean", "true"],
    ["5", "integer", "6"],
    [
      String(Number.MAX_SAFE_INTEGER),
      "integer",
      String(Number.MAX_SAFE_INTEGER - 1),
    ],
  ])("turns %j (%s) into %j", (value, type, expected) => {
    expect(mismatchedHeaderValue(value, type)).toBe(expected);
  });
});

describe("S123 an Mcp-Param header that does not match the body is rejected (2026-07-28)", () => {
  it("P1: passes when the server refuses the call with HTTP 400 and -32020", async () => {
    const { check, log } = await run({ toolCalls: EU });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(calls(log)).toEqual(["tools/call Mcp-Param-Region=mcpjam-mismatch"]);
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

  it("F1: fails when the server runs the tool with a header that does not match", async () => {
    const { check, log } = await run({ call: RUNS_THE_TOOL, toolCalls: EU });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      `tools/call ${REGION_TOOL} with Mcp-Param-Region: mcpjam-mismatch, which does not match arguments.region in the body (a client sends Mcp-Param-Region: eu)`
    );
    expect(check.error?.message).toContain(
      "answered it with HTTP 200 and no error, so the tool ran"
    );
    expect(calls(log)).toEqual([
      "tools/call (scripted) Mcp-Param-Region=mcpjam-mismatch",
    ]);
  });

  it("fails when the server refuses with another code than -32020", async () => {
    const { check } = await run({
      call: {
        status: 400,
        body: (id) => ({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "bad header" },
        }),
      },
      toolCalls: EU,
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "refused it with HTTP 400 and -32602"
    );
  });

  it("fails a -32020 refusal sent with HTTP 200: the rule asks for 400", async () => {
    const { check } = await run({
      call: {
        status: 200,
        body: (id) => ({
          jsonrpc: "2.0",
          id,
          error: { code: -32020, message: "mismatch" },
        }),
      },
      toolCalls: EU,
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "refused it with HTTP 200 and -32020"
    );
  });

  it("keeps the kind of an integer argument: sends the next integer", async () => {
    const { check, log } = await run({
      regionType: "integer",
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: 5 } }],
    });
    expect(check.status).toBe("passed");
    expect(calls(log)).toEqual(["tools/call Mcp-Param-Region=6"]);
  });

  it("keeps the kind of a boolean argument: sends the other boolean", async () => {
    const { check, log } = await run({
      regionType: "boolean",
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: true } }],
    });
    expect(check.status).toBe("passed");
    expect(calls(log)).toEqual(["tools/call Mcp-Param-Region=false"]);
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

  it("sends the changed value even when the operator sets the header as a custom header", async () => {
    const sent: Array<Record<string, string>> = [];
    const { check } = await run({
      toolCalls: EU,
      customHeaders: { "mcp-param-REGION": "eu", "X-Team": "qa" },
      sent,
    });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(sent[0]?.["mcp-param-region"]).toBe("mcpjam-mismatch");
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

  it("is not applicable when the server does not advertise tools, and sends no call", async () => {
    const { check, log } = await run({ toolCalls: EU, capabilities: {} });
    expect(verdict(check)).toBe("not-applicable");
    expect(calls(log)).toEqual([]);
  });

  it("fails a 400 with no JSON-RPC error without claiming the tool ran", async () => {
    const { check } = await run({ callGateway: 400, toolCalls: EU });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "answered it with HTTP 400 and no JSON-RPC error."
    );
    expect(check.error?.message).not.toContain("the tool ran");
  });

  it("could not run when a 200 answer is an HTML page: it does not show the tool ran", async () => {
    const { check } = await run({ callGateway: 200, toolCalls: EU });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("HTTP 200 with no JSON-RPC message");
    expect(check.error?.message).not.toContain("the tool ran");
  });

  it("could not run when the tool call does not answer in time", async () => {
    const { check, log } = await run({
      callHangs: true,
      checkTimeout: 300,
      toolCalls: EU,
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("did not answer within");
    expect(calls(log)).toEqual(["tools/call (hangs)"]);
  });

  it("S1: says why a tool with a number x-mcp-header argument is left out", async () => {
    const { check } = await run({
      regionType: "number",
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: 5 } }],
    });
    expect(check.error?.message).toContain(
      `${REGION_TOOL} marks a number argument with x-mcp-header`
    );
    expect(check.error?.message).not.toContain("gives a value to");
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
