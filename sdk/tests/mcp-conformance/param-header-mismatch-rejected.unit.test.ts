/**
 * What S124 (`modern-param-header-mismatch-rejected`) puts on the wire.
 *
 * The check sends the `tools/call` MCPJam's own client would send, with one
 * thing changed on purpose: the value of one `Mcp-Param-*` header. Every other
 * client rule has to hold, or a server could refuse the call for another
 * reason and the check would pass for it. Each rule below is pinned on every
 * request of a run that picks only this check:
 *
 *   - C022 "Requests MUST include a string or integer ID."
 *   - C029 every POST carries exactly one JSON-RPC message, never a batch.
 *   - C033 every modern POST carries `MCP-Protocol-Version` and `Mcp-Method`,
 *     plus `Mcp-Name` when it names a target.
 *   - C034 after `server/discover`, every request uses a version it listed.
 *   - C048 `Mcp-Name` is visible ASCII and decodes to the name in the body.
 *   - C064 "the ID MUST NOT be `null`".
 *   - C065 no request id is used twice.
 *   - C066 / C067 no request declares the deprecated `roots` or `sampling`
 *     capability.
 *
 * A 401 is a missing login, not a server fault, so the check could not run.
 */

import { describe, expect, it } from "vitest";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/client";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import { mismatchedParamHeaderValue } from "../../src/mcp-conformance/checks/param-header-mismatch-rejected.js";
import { decodeMcpHeaderValue } from "../../src/mcp-client-manager/mcp-header-mirror.js";
import {
  REGION_TOOL,
  regionServerFetch,
} from "../support/region-tool-server.js";

const ID: MCPCheckId = "modern-param-header-mismatch-rejected";
const LISTED_VERSIONS = ["2026-07-28"];
/** A tool name that cannot go into a header as it is. */
const NON_ASCII_TOOL = "héllo-région";

interface SeenRequest {
  httpMethod: string;
  headers: Headers;
  /** The parsed body, whatever its shape. */
  body: unknown;
}

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const meta = (request: SeenRequest) =>
  record(record(record(request.body).params)._meta);

/**
 * One run of the check alone against a conforming server, with every request
 * it made. `toolName` renames the listed tool, to carry a name that needs
 * encoding. `status` answers every request (or only the tool call) with a
 * bare HTTP status, as a login wall does.
 */
async function run(
  options: {
    toolName?: string;
    status?: { code: number; only?: "tools/call" };
  } = {}
): Promise<{ check: MCPCheckResult; seen: SeenRequest[] }> {
  const toolName = options.toolName ?? REGION_TOOL;
  const seen: SeenRequest[] = [];
  const server = regionServerFetch({}, []);
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: "2026-07-28",
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: 5_000,
    fixtures: { toolCalls: [{ toolName, arguments: { region: "eu" } }] },
    fetchFn: async (input, init) => {
      const headers = new Headers(init?.headers);
      const method = headers.get("Mcp-Method");
      seen.push({
        httpMethod: String(init?.method ?? "GET").toUpperCase(),
        headers,
        body: JSON.parse(String(init?.body)),
      });
      if (
        options.status &&
        (!options.status.only || options.status.only === method)
      ) {
        return Response.json(
          { error: "unauthorized" },
          { status: options.status.code }
        );
      }
      if (method === "tools/list") {
        const answer = await (await server(input, init)).json();
        for (const tool of answer.result.tools) tool.name = toolName;
        return Response.json(answer);
      }
      return server(input, init);
    },
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`check ${ID} not found`);
  return { check, seen };
}

const toolCalls = (seen: SeenRequest[]) =>
  seen.filter((request) => record(request.body).method === "tools/call");

describe("the requests S124 sends", () => {
  it("changes only the Mcp-Param header: the body keeps the operator's value", async () => {
    const { check, seen } = await run();
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    const calls = toolCalls(seen);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers.get("Mcp-Param-Region")).toBe("mcpjam-mismatch");
    expect(record(calls[0]!.body).params).toMatchObject({
      name: REGION_TOOL,
      arguments: { region: "eu" },
    });
  });

  it("C022: every request id is a string or an integer", async () => {
    const { seen } = await run();
    expect(seen.length).toBeGreaterThan(0);
    for (const request of seen) {
      const id = record(request.body).id;
      expect(typeof id === "string" || Number.isInteger(id)).toBe(true);
    }
  });

  it("C029: every POST carries exactly one JSON-RPC message, never a batch", async () => {
    const { seen } = await run();
    for (const request of seen) {
      expect(request.httpMethod).toBe("POST");
      expect(Array.isArray(request.body)).toBe(false);
      expect(record(request.body).jsonrpc).toBe("2.0");
    }
  });

  it("C033: every request carries MCP-Protocol-Version and Mcp-Method, and the tool call Mcp-Name", async () => {
    const { seen } = await run();
    for (const request of seen) {
      expect(request.headers.get("MCP-Protocol-Version")).toBe("2026-07-28");
      expect(request.headers.get("Mcp-Method")).toBe(
        record(request.body).method
      );
    }
    const [call] = toolCalls(seen);
    expect(call!.headers.get("Mcp-Name")).toBe(REGION_TOOL);
  });

  it("C034: after server/discover, every request uses a version it listed", async () => {
    const { seen } = await run();
    const discover = seen.findIndex(
      (request) => record(request.body).method === "server/discover"
    );
    expect(discover).toBeGreaterThanOrEqual(0);
    const later = seen.slice(discover + 1);
    expect(later.length).toBeGreaterThan(0);
    for (const request of later) {
      expect(LISTED_VERSIONS).toContain(
        request.headers.get("MCP-Protocol-Version")
      );
      expect(LISTED_VERSIONS).toContain(
        meta(request)[PROTOCOL_VERSION_META_KEY]
      );
    }
  });

  it.each([REGION_TOOL, NON_ASCII_TOOL])(
    "C048: Mcp-Name for %s is visible ASCII and decodes to the name in the body",
    async (toolName) => {
      const { check, seen } = await run({ toolName });
      expect(check.status).toBe("passed");
      const [call] = toolCalls(seen);
      // `Headers` cannot hold a non-ASCII value, so read what was sent.
      const sent = call!.headers.get("Mcp-Name")!;
      expect(sent).toMatch(/^[\x21-\x7e]+$/);
      const decoded = decodeMcpHeaderValue(sent);
      expect(decoded.decodeError).toBeUndefined();
      expect(decoded.value).toBe(toolName);
      expect(record(record(call!.body).params).name).toBe(toolName);
    }
  );

  it("C064: no request id is null", async () => {
    const { seen } = await run();
    for (const request of seen) {
      expect(record(request.body).id).not.toBeNull();
      expect(record(request.body).id).toBeDefined();
    }
  });

  it("C065: no request id is used twice", async () => {
    const { seen } = await run();
    const ids = seen.map((request) => record(request.body).id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("C066: no request declares the deprecated roots capability", async () => {
    const { seen } = await run();
    for (const request of seen) {
      const capabilities = meta(request)[CLIENT_CAPABILITIES_META_KEY];
      expect(capabilities).toBeDefined();
      expect(record(capabilities)).not.toHaveProperty("roots");
    }
  });

  it("C067: no request declares the deprecated sampling capability", async () => {
    const { seen } = await run();
    for (const request of seen) {
      const capabilities = meta(request)[CLIENT_CAPABILITIES_META_KEY];
      expect(capabilities).toBeDefined();
      expect(record(capabilities)).not.toHaveProperty("sampling");
    }
  });
});

describe("S124 behind a login", () => {
  it("could not run when the server answers every request with 401", async () => {
    const { check, seen } = await run({ status: { code: 401 } });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
    // No tool is called without a login.
    expect(toolCalls(seen)).toEqual([]);
  });

  it("could not run when only the tool call answers 401", async () => {
    const { check, seen } = await run({
      status: { code: 401, only: "tools/call" },
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
    expect(toolCalls(seen)).toHaveLength(1);
  });
});

describe("mismatchedParamHeaderValue", () => {
  it.each([
    ["true", "boolean", "false"],
    ["false", "boolean", "true"],
    ["5", "integer", "6"],
    ["-1", "integer", "0"],
    [
      String(Number.MAX_SAFE_INTEGER),
      "integer",
      String(Number.MAX_SAFE_INTEGER - 1),
    ],
    // Past the safe range, 1 more rounds back to the same number.
    ["100000000000000000000", "integer", "0"],
    ["eu", "string", "mcpjam-mismatch"],
    ["mcpjam-mismatch", "string", "mcpjam-mismatch-2"],
    // "São Paulo", encoded: a plain value never equals it once decoded.
    ["=?base64?U8OjbyBQYXVsbw==?=", "string", "mcpjam-mismatch"],
  ])("gives %s (%s) the other value %s", (value, type, other) => {
    const sent = mismatchedParamHeaderValue(value, type);
    expect(sent).toBe(other);
    expect(decodeMcpHeaderValue(sent).value).not.toBe(
      decodeMcpHeaderValue(value).value
    );
  });
});
