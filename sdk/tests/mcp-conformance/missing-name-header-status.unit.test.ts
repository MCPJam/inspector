/**
 * S129 (`modern-missing-name-header-status`): a server that refuses a request
 * for a missing `Mcp-Name` header must answer HTTP 400.
 *
 * 2026-07-28 basic/transports/streamable-http.mdx, Server Validation: "When
 * rejecting a request due to header validation failure, servers MUST return
 * HTTP status `400 Bad Request`", and the conditions under it include "A
 * required standard header (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`)
 * is missing."
 *
 * The check sends the operator's `tools/call` the way a conforming client
 * does, with only `Mcp-Name` left out. The second half of this file pins the
 * client rules that request still has to keep, one test per rule.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import type { MCPConformanceConfig } from "../../src/mcp-conformance/types.js";
import {
  PROTOCOL_CHECK_INTRUSIVENESS,
  isBackgroundSafeCheck,
} from "../../src/server-features/check-intrusiveness.js";
import { checkRef } from "../../src/server-features/check-map/index.js";

const ID: MCPCheckId = "modern-missing-name-header-status";
const VERSION = "2026-07-28";
const HELLO = "hello";
const REGION = "hello-region";
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";

const TOOLS = [
  { name: HELLO, inputSchema: { type: "object", properties: {} } },
  {
    name: REGION,
    inputSchema: {
      type: "object",
      properties: { region: { type: "string", "x-mcp-header": "Region" } },
      required: ["region"],
    },
  },
];

interface Seen {
  httpMethod: string;
  headers: Headers;
  /** The parsed body: an object for one message, an array for a batch. */
  body: unknown;
}

interface Rpc {
  jsonrpc?: unknown;
  id?: unknown;
  method?: string;
  params?: {
    name?: string;
    arguments?: Record<string, unknown>;
    _meta?: Record<string, unknown>;
  };
}

const rpc = (seen: Seen) => seen.body as Rpc;

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const ok = (id: unknown, result: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id,
  result: { resultType: "complete", ttlMs: 0, cacheScope: "public", ...result },
});

const refusal = (seen: Seen, status: number, code: number) =>
  json(
    {
      jsonrpc: "2.0",
      id: rpc(seen).id,
      error: { code, message: "Refused" },
    },
    status
  );

const served = (seen: Seen, status = 200) =>
  json(
    ok(rpc(seen).id, { content: [{ type: "text", text: "Hello" }] }),
    status
  );

/** A conforming server: no `Mcp-Name`, no tool call. */
const conforming = (seen: Seen) =>
  seen.headers.has("mcp-name") ? served(seen) : refusal(seen, 400, -32020);

/**
 * A 2026-07-28 server as a scripted `fetch`. `call` answers `tools/call`;
 * `wall` answers every request with that status, as a login wall does.
 */
function server(
  options: {
    call?: (seen: Seen, init?: RequestInit) => Response | Promise<Response>;
    capabilities?: unknown;
    /** The answer to `tools/list`, instead of the whole `TOOLS` list. */
    list?: (seen: Seen) => Response;
    wall?: number;
  } = {}
) {
  const seen: Seen[] = [];
  const fetchFn: typeof fetch = async (_input, init) => {
    const entry: Seen = {
      httpMethod: String(init?.method ?? "GET").toUpperCase(),
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    seen.push(entry);
    if (options.wall) {
      return json({ error: "unauthorized" }, options.wall);
    }
    const { id, method } = rpc(entry);
    if (method === "server/discover") {
      return json(
        ok(id, {
          supportedVersions: [VERSION],
          capabilities: options.capabilities ?? { tools: {} },
        })
      );
    }
    if (method === "tools/list") {
      return options.list?.(entry) ?? json(ok(id, { tools: TOOLS }));
    }
    if (method === "tools/call") {
      return await (options.call ?? conforming)(entry, init);
    }
    return json(
      { jsonrpc: "2.0", id, error: { code: -32601, message: "Not found" } },
      404
    );
  };
  const calls = () =>
    seen.filter((entry) => rpc(entry).method === "tools/call");
  return { fetchFn, seen, calls };
}

async function run(
  fetchFn: typeof fetch,
  options: Partial<MCPConformanceConfig> = {}
): Promise<MCPCheckResult> {
  const outcome = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: VERSION,
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: 5_000,
    fixtures: { toolCalls: [{ toolName: HELLO }] },
    fetchFn,
    ...options,
  }).run();
  const check = outcome.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`check ${ID} not found`);
  return check;
}

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

describe("S129 a missing Mcp-Name header answers 400 (2026-07-28)", () => {
  it("P1: passes when the server refuses the call with HTTP 400", async () => {
    const { fetchFn, calls } = server();
    const check = await run(fetchFn);
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(calls()).toHaveLength(1);
    expect(check.details).toMatchObject({
      probedTool: HELLO,
      omittedHeader: "Mcp-Name",
      httpStatus: 400,
      jsonRpcCode: -32020,
    });
  });

  it("passes an HTTP 400 with another code: only the status is graded here", async () => {
    const { fetchFn } = server({ call: (seen) => refusal(seen, 400, -32600) });
    const check = await run(fetchFn);
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details).toMatchObject({
      httpStatus: 400,
      jsonRpcCode: -32600,
    });
  });

  it("passes a bare HTTP 400 with no JSON-RPC error", async () => {
    const { fetchFn } = server({
      call: () => new Response("Bad Request", { status: 400 }),
    });
    expect((await run(fetchFn)).status).toBe("passed");
  });

  it("F1: fails when the server refuses with -32020 but HTTP 200", async () => {
    const { fetchFn, calls } = server({
      call: (seen) => refusal(seen, 200, -32020),
    });
    const check = await run(fetchFn);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      `tools/call ${HELLO} with no Mcp-Name header`
    );
    expect(check.error?.message).toContain(
      "refused it with HTTP 200 and -32020"
    );
    expect(check.error?.message).toContain("must answer HTTP 400");
    expect(calls()).toHaveLength(1);
  });

  it.each([404, 422, 500])(
    "fails a -32020 refusal at HTTP %i",
    async (status) => {
      const { fetchFn } = server({
        call: (seen) => refusal(seen, status, -32020),
      });
      const check = await run(fetchFn);
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain(
        `refused it with HTTP ${status} and -32020`
      );
    }
  );

  it("S2: is not applicable when the server runs the call without the header", async () => {
    const { fetchFn, calls } = server({ call: (seen) => served(seen) });
    const check = await run(fetchFn);
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("refused nothing");
    expect(calls()).toHaveLength(1);
  });

  it("is not applicable when a tool result comes at HTTP 400: the tool ran", async () => {
    const { fetchFn } = server({ call: (seen) => served(seen, 400) });
    expect(verdict(await run(fetchFn))).toBe("not-applicable");
  });

  it("S1: is not applicable without the tools capability, and sends no call", async () => {
    const { fetchFn, calls } = server({ capabilities: {} });
    const check = await run(fetchFn);
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("tools capability");
    expect(calls()).toEqual([]);
  });

  it("S1: asks for a tool when none is given, and sends no call", async () => {
    const { fetchFn, calls } = server();
    const check = await run(fetchFn, { fixtures: { toolCalls: [] } });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details).toMatchObject({ missingInput: "toolCallProbe" });
    expect(calls()).toEqual([]);
  });

  it("W1: could not run behind a login wall", async () => {
    const { fetchFn, calls } = server({ wall: 401 });
    const check = await run(fetchFn);
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
    expect(calls()).toEqual([]);
  });

  it("W1: could not run when the call itself answers 401", async () => {
    const { fetchFn } = server({
      call: () => json({ error: "unauthorized" }, 401),
    });
    const check = await run(fetchFn);
    expect(verdict(check)).toBe("could-not-run");
    expect(check.status).not.toBe("failed");
    expect(check.details?.httpStatus).toBe(401);
  });

  it("W1: could not run, and keeps the 401, when only the tools listing answers 401", async () => {
    const { fetchFn, calls } = server({
      list: () => json({ error: "unauthorized" }, 401),
    });
    const check = await run(fetchFn);
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
    expect(calls()).toHaveLength(0);
  });

  it("could not run when something in front of the server answers the call", async () => {
    const { fetchFn } = server({
      call: () =>
        new Response("<html>Bad gateway</html>", {
          status: 502,
          headers: { "Content-Type": "text/html" },
        }),
    });
    const check = await run(fetchFn);
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("HTTP 502");
  });

  it.each([
    [200, -32602],
    [200, -32000],
    [404, -32601],
    [500, -32603],
  ])(
    "could not run on HTTP %i with %i: the refusal may not be about the header",
    async (status, code) => {
      const { fetchFn } = server({
        call: (seen) => refusal(seen, status, code),
      });
      const check = await run(fetchFn);
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain(
        `refused it with HTTP ${status} and ${code}`
      );
      expect(check.error?.message).toContain("may be about the tool");
    }
  );

  it("asks for other arguments when the refused call does not fit the tool", async () => {
    // `hello-region` requires `region`, so this refusal is about the call.
    const { fetchFn } = server({ call: (seen) => refusal(seen, 400, -32602) });
    const check = await run(fetchFn, {
      fixtures: { toolCalls: [{ toolName: REGION, arguments: {} }] },
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details).toMatchObject({
      probedTool: REGION,
      missingInput: "toolCallProbe",
    });
  });

  it("could not run, and sends no call, when the tools listing cannot be read", async () => {
    // Without the listing, the Mcp-Param headers a client sends are unknown,
    // so a 400 could be about them and not about Mcp-Name.
    const { fetchFn, calls } = server({
      list: (seen) => refusal(seen, 200, -32603),
    });
    const check = await run(fetchFn);
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("tools listing could not be read");
    expect(calls()).toHaveLength(0);
  });

  it("still sends the call for a tool a complete listing does not name", async () => {
    const { fetchFn, calls } = server();
    const check = await run(fetchFn, {
      fixtures: { toolCalls: [{ toolName: "hidden" }] },
    });
    expect(check.status).toBe("passed");
    expect(calls()).toHaveLength(1);
    expect(rpc(calls()[0]).params?.name).toBe("hidden");
  });

  /** One SSE `message` event, closed by its blank line unless `cut`. */
  const sse = (seen: Seen, status: number, cut: boolean) =>
    new Response(
      `event: message\ndata: ${JSON.stringify({
        jsonrpc: "2.0",
        id: rpc(seen).id,
        error: { code: -32020, message: "mismatch" },
      })}\n${cut ? "" : "\n"}`,
      { status, headers: { "Content-Type": "text/event-stream" } }
    );

  it("could not run when the -32020 SSE event is cut off before its blank line", async () => {
    // A client never dispatches an event its blank line did not close, so the
    // refusal was never delivered.
    const { fetchFn } = server({ call: (seen) => sse(seen, 422, true) });
    const check = await run(fetchFn);
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("could not be read in full");
  });

  it("fails on a whole -32020 SSE event at HTTP 422", async () => {
    const { fetchFn } = server({ call: (seen) => sse(seen, 422, false) });
    const check = await run(fetchFn);
    expect(check.status).toBe("failed");
    expect(check.details).toMatchObject({
      httpStatus: 422,
      jsonRpcCode: -32020,
    });
  });

  it("could not run when the call gets no answer before the check's timer ends", async () => {
    const { fetchFn, calls } = server({
      call: (_seen, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted.", "AbortError"))
          );
        }),
    });
    const check = await run(fetchFn, { checkTimeout: 200 });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.status).not.toBe("failed");
    // The side-effecting call is sent once, not retried.
    expect(calls()).toHaveLength(1);
  });

  it("calls its own tool instead of the fixture when given", async () => {
    const { fetchFn, calls } = server();
    const check = await run(fetchFn, {
      missingNameHeaderStatusProbe: {
        toolName: REGION,
        arguments: { region: "eu" },
      },
    });
    expect(check.status).toBe("passed");
    expect(calls().map((call) => rpc(call).params?.name)).toEqual([REGION]);
    expect(check.details).toMatchObject({ probedTool: REGION });
  });

  it("leaves out only Mcp-Name: the Mcp-Param headers still go", async () => {
    const { fetchFn, calls } = server();
    await run(fetchFn, {
      fixtures: {
        toolCalls: [{ toolName: REGION, arguments: { region: "eu" } }],
      },
    });
    const [call] = calls();
    expect(call.headers.get("mcp-param-region")).toBe("eu");
    expect(call.headers.has("mcp-name")).toBe(false);
    expect(rpc(call).params).toMatchObject({
      name: REGION,
      arguments: { region: "eu" },
    });
  });

  it("never sends Mcp-Name, even when the operator sets it as a custom header", async () => {
    const { fetchFn, calls } = server();
    const check = await run(fetchFn, {
      customHeaders: { "mcp-NAME": HELLO, "X-Team": "qa" },
    });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    const [call] = calls();
    expect(call.headers.has("mcp-name")).toBe(false);
    expect(call.headers.get("x-team")).toBe("qa");
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
    "is not applicable on %s, and sends no call",
    async (protocolVersion) => {
      const { fetchFn, calls } = server();
      const check = await run(fetchFn, { protocolVersion });
      expect(verdict(check)).toBe("not-applicable");
      expect(calls()).toEqual([]);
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

/**
 * The request is a raw probe: what MCPJam's normal client sends, with one
 * thing changed. Each test names the client rule it pins.
 */
describe("S129's request keeps the client rules", () => {
  async function probe() {
    const { fetchFn, seen, calls } = server();
    const check = await run(fetchFn);
    expect(check.status).toBe("passed");
    const [call] = calls();
    return { call, seen };
  }

  it("C022: the request id is a string or an integer", async () => {
    const { call } = await probe();
    const { id } = rpc(call);
    expect(typeof id === "string" || Number.isInteger(id)).toBe(true);
  });

  it("C029: the POST carries exactly one JSON-RPC message, not a batch", async () => {
    const { call } = await probe();
    expect(call.httpMethod).toBe("POST");
    expect(Array.isArray(call.body)).toBe(false);
    expect(rpc(call)).toMatchObject({ jsonrpc: "2.0", method: "tools/call" });
  });

  it("C033: MCP-Protocol-Version and Mcp-Method are there; only Mcp-Name is left out", async () => {
    const { call } = await probe();
    expect(call.headers.get("mcp-protocol-version")).toBe(VERSION);
    expect(call.headers.get("mcp-method")).toBe("tools/call");
    // The one thing the check changes.
    expect(call.headers.has("mcp-name")).toBe(false);
  });

  it("C034: the request uses a version server/discover listed", async () => {
    const { call, seen } = await probe();
    const discovered = seen.findIndex(
      (entry) => rpc(entry).method === "server/discover"
    );
    expect(discovered).toBeGreaterThanOrEqual(0);
    expect(seen.indexOf(call)).toBeGreaterThan(discovered);
    // The scripted server lists exactly this one version.
    expect([VERSION]).toContain(call.headers.get("mcp-protocol-version"));
    expect([VERSION]).toContain(rpc(call).params?._meta?.[VERSION_KEY]);
  });

  it("C064: the request id is not null", async () => {
    const { call } = await probe();
    expect(rpc(call).id).not.toBeNull();
    expect(rpc(call).id).toBeDefined();
  });

  it("C065: the request id repeats no other id of the run", async () => {
    const { call, seen } = await probe();
    const others = seen
      .filter((entry) => entry !== call)
      .map((entry) => rpc(entry).id);
    expect(others).not.toContain(rpc(call).id);
    expect(new Set(seen.map((entry) => rpc(entry).id)).size).toBe(seen.length);
  });

  it("C066: the request declares no roots capability", async () => {
    const { call } = await probe();
    const capabilities = rpc(call).params?._meta?.[CAPABILITIES_KEY];
    expect(capabilities).toBeTypeOf("object");
    expect(capabilities).not.toHaveProperty("roots");
  });

  it("C067: the request declares no sampling capability", async () => {
    const { call } = await probe();
    const capabilities = rpc(call).params?._meta?.[CAPABILITIES_KEY];
    expect(capabilities).toBeTypeOf("object");
    expect(capabilities).not.toHaveProperty("sampling");
  });
});
