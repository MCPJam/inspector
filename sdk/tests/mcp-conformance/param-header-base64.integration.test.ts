/**
 * S120 (`modern-param-header-base64-decoded`): a server that compares an
 * `Mcp-Param-*` header with the body must decode a Base64 value first.
 *
 * 2026-07-28 basic/transports/streamable-http.mdx, Value Encoding: "servers
 * **MUST** decode an encoded `Mcp-Name` or `Mcp-Param-{Name}` value before
 * comparing it to the corresponding request body value". A client sends the
 * `=?base64?…?=` form only for a value that cannot ride as plain ASCII (a
 * non-ASCII letter, a control character, leading or trailing spaces, or text
 * that looks like the marker), so the check needs the operator's tool call
 * with such a value. Without one there is nothing to send.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import { MISMATCHED_VALUE } from "../../src/mcp-conformance/checks/param-header-base64.js";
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

const ID: MCPCheckId = "modern-param-header-base64-decoded";
/** "ñ" as a client sends it: UTF-8, then Base64, inside the marker. */
const ENCODED_N = "=?base64?w7E=?=";

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

async function run(options: {
  server?: RegionServerOptions;
  toolCalls?: Array<{ toolName: string; arguments?: Record<string, unknown> }>;
  protocolVersion?: string;
  /** Every request answers this status with a JSON body (a login wall). */
  status?: number;
  /** The encoded tool call answers this status with an HTML page (a gateway). */
  callGateway?: number;
  /** The encoded tool call answers this JSON body with HTTP 200. */
  callBody?: (id: unknown) => unknown;
  /** The control call answers this status and JSON body instead of the server. */
  control?: { status: number; body: (id: unknown) => unknown };
  /** The control call answers this status with an HTML page (a gateway). */
  controlGateway?: number;
  /** server/discover answers with this result instead of the server's. */
  discoverResult?: Record<string, unknown>;
  /** Declare the region argument with this JSON Schema type in tools/list. */
  regionType?: string;
}): Promise<{ check: MCPCheckResult; log: RegionServerLog }> {
  const log: RegionServerLog = [];
  const server = regionServerFetch(options.server ?? {}, log);
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? "2026-07-28",
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: 5_000,
    ...(options.toolCalls ? { fixtures: { toolCalls: options.toolCalls } } : {}),
    fetchFn: async (input, init) => {
      if (options.status) {
        return Response.json({ error: "unauthorized" }, { status: options.status });
      }
      const method = new Headers(init?.headers).get("Mcp-Method");
      const id = () => JSON.parse(String(init?.body)).id;
      if (options.discoverResult && method === "server/discover") {
        return Response.json({
          jsonrpc: "2.0",
          id: id(),
          result: options.discoverResult,
        });
      }
      if (options.regionType && method === "tools/list") {
        const answer = await (await server(input, init)).json();
        for (const tool of answer.result.tools ?? []) {
          tool.inputSchema.properties.region.type = options.regionType;
        }
        return Response.json(answer);
      }
      const isControl =
        method === "tools/call" &&
        new Headers(init?.headers).get("mcp-param-region") === MISMATCHED_VALUE;
      if (isControl && options.control) {
        log.push("tools/call (scripted control)");
        return Response.json(options.control.body(id()), {
          status: options.control.status,
        });
      }
      if (isControl && options.controlGateway) {
        log.push("tools/call (control gateway)");
        return new Response("<html>Bad gateway</html>", {
          status: options.controlGateway,
          headers: { "Content-Type": "text/html" },
        });
      }
      // The control reaches the server, which refuses it, so a scripted
      // answer below is for the encoded call.
      if (isControl) return server(input, init);
      if (options.callBody && method === "tools/call") {
        log.push("tools/call (scripted)");
        return Response.json(options.callBody(id()));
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

describe("S120 a Base64 Mcp-Param header is decoded before comparison (2026-07-28)", () => {
  it("P1: passes when the server accepts the encoded header", async () => {
    const { check, log } = await run({
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(calls(log)).toEqual([
      `tools/call Mcp-Param-Region=${MISMATCHED_VALUE}`,
      `tools/call Mcp-Param-Region=${ENCODED_N}`,
    ]);
    expect(check.details).toMatchObject({
      probedTool: REGION_TOOL,
      header: "Mcp-Param-Region",
      sent: ENCODED_N,
      decoded: "ñ",
      control: { sent: MISMATCHED_VALUE, httpStatus: 400, jsonRpcCode: -32020 },
    });
  });

  it("F1: fails when the server compares the raw header and refuses it with -32020", async () => {
    const { check } = await run({
      server: { compareRaw: true },
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      `refused tools/call ${REGION_TOOL} with HTTP 400 and -32020`
    );
    expect(check.error?.message).toContain(
      `Mcp-Param-Region: ${ENCODED_N} decodes to "ñ", the value of arguments.region`
    );
  });

  it("covers the other values a client encodes, like leading spaces", async () => {
    const { check, log } = await run({
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: " us-west1" } }],
    });
    expect(check.status).toBe("passed");
    expect(calls(log)).toEqual([
      `tools/call Mcp-Param-Region=${MISMATCHED_VALUE}`,
      "tools/call Mcp-Param-Region==?base64?IHVzLXdlc3Qx?=",
    ]);
  });

  it("is not applicable when the server accepts a mismatched header: it does not compare, so there is no decoding to judge", async () => {
    const { check, log } = await run({
      control: {
        status: 200,
        body: (id) => ({
          jsonrpc: "2.0",
          id,
          result: { resultType: "complete", content: [] },
        }),
      },
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain(
      `with Mcp-Param-Region: ${MISMATCHED_VALUE}, which does not match arguments.region, and the server accepted it`
    );
    expect(check.error?.message).toContain("Mcp-Param Header Mismatch");
    // The encoded value is never sent.
    expect(calls(log)).toEqual(["tools/call (scripted control)"]);
  });

  it.each([
    [400, -32602],
    [200, -32602],
    [400, -32600],
    [200, -32603],
  ])(
    "goes on to the encoded value when the control is refused with HTTP %i and %i: -32020 is Mcp-Param Header Mismatch's to grade",
    async (status, code) => {
      const { check, log } = await run({
        control: {
          status,
          body: (id) => ({
            jsonrpc: "2.0",
            id,
            error: { code, message: "bad header" },
          }),
        },
        toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
      });
      expect(check.status).toBe("passed");
      expect(check.details?.control).toMatchObject({ httpStatus: status, jsonRpcCode: code });
      expect(calls(log)).toEqual([
        "tools/call (scripted control)",
        `tools/call Mcp-Param-Region=${ENCODED_N}`,
      ]);
    }
  );

  it("fails when the control is refused with another code but the encoded value gets -32020", async () => {
    const { check } = await run({
      control: {
        status: 400,
        body: (id) => ({
          jsonrpc: "2.0",
          id,
          error: { code: -32602, message: "bad header" },
        }),
      },
      callBody: (id) => ({
        jsonrpc: "2.0",
        id,
        error: { code: -32020, message: "Header mismatch" },
      }),
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("-32020 (Header mismatch)");
  });

  it("could not run when both calls get the same other error: it may come from the body, not the header", async () => {
    const refuse = (id: unknown) => ({
      jsonrpc: "2.0",
      id,
      error: { code: -32602, message: "region is not supported" },
    });
    const { check, log } = await run({
      control: { status: 200, body: refuse },
      callBody: refuse,
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("JSON-RPC error -32602");
    expect(calls(log)).toEqual(["tools/call (scripted control)", "tools/call (scripted)"]);
  });

  it("goes on to the encoded value when the control gets a bare 400: the server refused it", async () => {
    const { check, log } = await run({
      controlGateway: 400,
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(check.status).toBe("passed");
    expect(calls(log)).toEqual([
      "tools/call (control gateway)",
      `tools/call Mcp-Param-Region=${ENCODED_N}`,
    ]);
  });

  it("could not run when the control gets a 200 with no JSON-RPC answer", async () => {
    const { check, log } = await run({
      controlGateway: 200,
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("no JSON-RPC result or error");
    expect(calls(log)).toEqual(["tools/call (control gateway)"]);
  });

  it("could not run when something in front of the server answers the control", async () => {
    const { check, log } = await run({
      controlGateway: 502,
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("HTTP 502");
    expect(calls(log)).toEqual(["tools/call (control gateway)"]);
  });

  it("goes on to the encoded value after a -32020 control, whatever its HTTP status: the status is Mcp-Param Header Mismatch's to grade", async () => {
    const { check, log } = await run({
      control: {
        status: 200,
        body: (id) => ({
          jsonrpc: "2.0",
          id,
          error: { code: -32020, message: "mismatch" },
        }),
      },
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(check.status).toBe("passed");
    expect(calls(log)).toEqual([
      "tools/call (scripted control)",
      `tools/call Mcp-Param-Region=${ENCODED_N}`,
    ]);
  });

  it("calls only the first tool call whose value needs Base64", async () => {
    const { check, log } = await run({
      toolCalls: [
        { toolName: REGION_TOOL, arguments: { region: "us-west1" } },
        { toolName: REGION_TOOL, arguments: { region: "ñ" } },
      ],
    });
    expect(check.status).toBe("passed");
    expect(calls(log)).toEqual([
      `tools/call Mcp-Param-Region=${MISMATCHED_VALUE}`,
      `tools/call Mcp-Param-Region=${ENCODED_N}`,
    ]);
  });

  it("S1: is not applicable without a tool call, and sends none", async () => {
    const { check, log } = await run({});
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("fixtures.toolCalls");
    expect(calls(log)).toEqual([]);
  });

  it("S1: is not applicable when every value can ride as plain ASCII", async () => {
    const { check, log } = await run({
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "us-west1" } }],
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("needs Base64");
    expect(calls(log)).toEqual([]);
  });

  it("S1: skips a tool whose x-mcp-header argument is a number, and sends no call", async () => {
    // 2026-07-28 does not permit x-mcp-header on a number argument, so a
    // conforming client drops the tool and never calls it. A number never
    // needs Base64, so the fixture pairs it with a string the run could encode.
    const { check, log } = await run({
      regionType: "number",
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(calls(log)).toEqual([]);
  });

  it("S1: is not applicable when the tool declares no x-mcp-header", async () => {
    const { check, log } = await run({
      server: { listingsWithoutTheMark: 99 },
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(calls(log)).toEqual([]);
  });

  it.each(["malformed", "unreachable"] as const)(
    "could not run when the tools listing is %s, so the header is unknown",
    async (how) => {
      const { check, log } = await run({
        server: { brokenListing: { nth: 1, how } },
        toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
      });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain("tools listing");
      expect(calls(log)).toEqual([]);
    }
  );

  it("W1: could not run behind a login wall", async () => {
    const { check } = await run({
      status: 401,
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
  });

  it("could not run when something in front of the server answers the call", async () => {
    const { check } = await run({
      callGateway: 502,
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("HTTP 502");
  });

  it("could not run when a 200 tool call answer is an HTML page, not JSON-RPC", async () => {
    const { check } = await run({
      callGateway: 200,
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.status).not.toBe("passed");
  });

  it("could not run when a 200 tool call answer is JSON but not JSON-RPC 2.0", async () => {
    const { check } = await run({
      callBody: () => ({ ok: true }),
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("no JSON-RPC result");
  });

  it.each([-32602, -32601, -32603])(
    "could not run when the server answers JSON-RPC error %i: it says nothing about the header",
    async (code) => {
      const { check } = await run({
        callBody: (id) => ({
          jsonrpc: "2.0",
          id,
          error: { code, message: "nope" },
        }),
        toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
      });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain(`JSON-RPC error ${code}`);
      expect(check.details?.jsonRpcCode).toBe(code);
    }
  );

  it("could not run when server/discover has no capabilities object, and sends no call", async () => {
    const { check, log } = await run({
      discoverResult: {
        resultType: "complete",
        ttlMs: 0,
        cacheScope: "public",
        supportedVersions: ["2026-07-28"],
      },
      toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(calls(log)).toEqual([]);
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
    "is not applicable on %s",
    async (protocolVersion) => {
      const { check } = await run({
        protocolVersion,
        toolCalls: [{ toolName: REGION_TOOL, arguments: { region: "ñ" } }],
      });
      expect(verdict(check)).toBe("not-applicable");
    }
  );

  it("is not run in the background: it calls the operator's tool", () => {
    const backgroundSafe = (
      Object.keys(PROTOCOL_CHECK_INTRUSIVENESS) as MCPCheckId[]
    ).filter((id) => isBackgroundSafeCheck(checkRef("protocol", id)));
    expect(backgroundSafe).not.toContain(ID);
    expect(PROTOCOL_CHECK_INTRUSIVENESS[ID as keyof typeof PROTOCOL_CHECK_INTRUSIVENESS]).toBe(
      "side-effecting"
    );
  });
});
