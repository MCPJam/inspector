import { describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import { isAuthorizationRequiredCheck } from "../../src/conformance-authorization.js";
import {
  MCP_PROTOCOL_VERSIONS,
  type McpProtocolVersion,
} from "../../src/mcp-client-manager/mcp-protocol-version.js";
import {
  createCapturingFetch,
  parseSseEvents,
} from "../../src/mcp-conformance/raw-capture.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";
import { WireObservationRecorder } from "../../src/mcp-conformance/wire-observations.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";
import { observeListenStream } from "../../src/mcp-conformance/raw-listen.js";
import {
  rawRequest,
  resumePolledStream,
} from "../../src/mcp-conformance/raw-http.js";
import { createNegotiationProbeHold } from "../../src/mcp-conformance/negotiation-probes.js";
import {
  UTF8_CHECK,
  withRecordedUtf8,
} from "../../src/mcp-conformance/checks/messages-utf8.js";
import { couldNotRunResult } from "../../src/mcp-conformance/checks/helpers.js";

const ID = "messages-utf8-encoded";
const encoder = new TextEncoder();

async function run(
  protocolVersion: McpProtocolVersion,
  change: (message: string) => Response
) {
  const handler = createFixtureHandler();
  let listings = 0;
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion,
    checkIds: [ID],
    readinessIds: [],
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      const body =
        request.method === "POST" ? await request.clone().json() : null;
      const response = await handler.fetch(request);
      if (body?.method !== "tools/list") return response;
      listings++;
      const text = await response.text();
      const message = response.headers
        .get("content-type")
        ?.includes("text/event-stream")
        ? parseSseEvents(text).find((frame) => frame.data)?.data
        : text;
      if (!message) throw new Error("Expected a JSON-RPC message");
      return change(message);
    },
  }).run();
  expect(listings).toBe(1);
  expect(result.checks).toHaveLength(1);
  return result.checks[0];
}

// Split inside the multibyte character, never on a character boundary.
function reply(text: string, sse: boolean, bytes: number[]) {
  const payload = sse ? `event: message\ndata: ${text}\n\n` : text;
  const [before, after] = payload.split('"echo"');
  if (after === undefined) throw new Error("Expected the echo tool");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(before + '"hello-'));
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.enqueue(encoder.encode('"' + after));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": sse ? "text/event-stream" : "application/json" },
  });
}

describe.each(MCP_PROTOCOL_VERSIONS)("audit-8 on %s", (version) => {
  it.each([false, true])(
    "accepts ñ, emoji and a literal � (SSE %s)",
    async (sse) => {
      const check = await run(version, (message) =>
        reply(message, sse, [...encoder.encode("ñ🙂�")])
      );
      expect(check).toMatchObject({ id: ID, status: "passed" });
    }
  );

  it.each([false, true])("rejects a Latin-1 ñ (SSE %s)", async (sse) => {
    const check = await run(version, (message) => reply(message, sse, [0xf1]));
    expect(check).toMatchObject({
      status: "failed",
      details: { method: "tools/list" },
    });
  });

  it("reports a login wall as could-not-run", async () => {
    const { checks } = await new MCPConformanceTest({
      serverUrl: "http://localhost/mcp",
      protocolVersion: version,
      checkIds: [ID],
      readinessIds: [],
      fetchFn: async () => new Response("Sign in", { status: 401 }),
    }).run();
    expect(checks[0]).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(isAuthorizationRequiredCheck(checks[0]!)).toBe(true);
  });
});

it.each([
  [0xc0, 0xaf],
  [0xed, 0xa0, 0x80],
])("rejects malformed UTF-8 starting with %i", async (...bytes) => {
  const check = await run("2026-07-28", (message) =>
    reply(message, false, bytes)
  );
  expect(check?.status).toBe("failed");
});

it("keeps the original bytes and reports a partial character at stream EOF", async () => {
  const bytes = Uint8Array.of(0x61, 0xe2, 0x82);
  const capture = createCapturingFetch(
    async () =>
      new Response(bytes, { headers: { "content-type": "text/event-stream" } })
  );
  const response = await capture.fetch("http://localhost/mcp");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  expect(capture.exchanges[0]?.response).toMatchObject({
    utf8: { invalid: true },
    bodyText: "a�",
  });
});

it("does not call a connection failure an encoding violation", async () => {
  const { checks } = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: "2025-11-25",
    checkIds: [ID],
    readinessIds: [],
    fetchFn: async () => {
      throw new Error("offline");
    },
  }).run();
  expect(checks[0]).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
    error: { message: expect.stringContaining("offline") },
  });
});

// The connect fails after a good reply: HTTP 500 on the initialized
// notification, or an incomplete discovery result on 2026-07-28.
async function brokenConnect(
  protocolVersion: McpProtocolVersion,
  initialize = async (response: Response) => response
) {
  const handler = createFixtureHandler();
  const { checks } = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion,
    checkIds: [ID],
    readinessIds: [],
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      const body =
        request.method === "POST" ? await request.clone().json() : null;
      if (body?.method === "notifications/initialized") {
        return new Response("down", { status: 500 });
      }
      if (body?.method === "server/discover") {
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { resultType: "complete" },
        });
      }
      const response = await handler.fetch(request);
      return body?.method === "initialize" ? initialize(response) : response;
    },
  }).run();
  return checks[0];
}

it.each([
  ["2025-03-26", "Failed to connect"],
  ["2025-06-18", "Failed to connect"],
  ["2025-11-25", "Failed to connect"],
  ["2026-07-28", "server/discover result is incomplete"],
] as const)(
  "keeps the connect error on %s instead of passing",
  async (version, error) => {
    expect(await brokenConnect(version)).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: { message: expect.stringContaining(error) },
    });
  }
);

it("fails bad bytes that arrived before the connect failed", async () => {
  const check = await brokenConnect(
    "2025-11-25",
    async (response) =>
      new Response(
        Buffer.from(
          (await response.text()).replace('"name":"', '"name":"ñ'),
          "latin1"
        ),
        response
      )
  );
  expect(check).toMatchObject({
    status: "failed",
    details: { method: "initialize" },
  });
});

it("ignores a gateway error page with invalid bytes", async () => {
  const check = await run(
    "2026-07-28",
    () =>
      new Response(Uint8Array.of(0xf1), {
        status: 502,
        headers: { "content-type": "text/html" },
      })
  );
  expect(check?.status).toBe("passed");
});

it("does not grade a non-JSON-RPC JSON reply from a gateway", async () => {
  const { checks } = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: "2026-07-28",
    checkIds: [ID],
    readinessIds: [],
    fetchFn: async () =>
      new Response(Buffer.from('{"error":"proxy ñ"}', "latin1"), {
        headers: { "content-type": "application/json" },
      }),
  }).run();
  expect(checks[0]).toMatchObject({
    id: ID,
    status: "skipped",
    skipReason: "could-not-run",
  });
});

it.each(["utf8", "latin1"] as const)(
  "grades a held %s discovery error when Auto fallback cannot connect",
  async (encoding) => {
    const methods: string[] = [];
    const { checks } = await new MCPConformanceTest({
      serverUrl: "http://localhost/mcp",
      checkIds: [ID],
      readinessIds: [],
      fetchFn: async (input, init) => {
        const request = new Request(input, init);
        if (request.method !== "POST") {
          return new Response("down", { status: 500 });
        }
        const { id, method } = await request.json();
        methods.push(method);
        if (method === "server/discover") {
          return new Response(
            Buffer.from(
              JSON.stringify({
                jsonrpc: "2.0",
                id,
                error: { code: -32601, message: "No discovery ñ" },
              }),
              encoding
            ),
            { headers: { "content-type": "application/json" } }
          );
        }
        return new Response("down", { status: 500 });
      },
    }).run();
    expect(methods).toEqual(["server/discover", "initialize"]);
    expect(checks[0]).toMatchObject(
      encoding === "latin1"
        ? {
            id: ID,
            status: "failed",
            error: {
              message:
                "The server sent invalid UTF-8 in its reply to server/discover.",
            },
            details: { method: "server/discover" },
          }
        : { id: ID, status: "skipped", skipReason: "could-not-run" }
    );
  }
);

it("includes a later reply from another check", async () => {
  const handler = createFixtureHandler();
  const { checks } = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: "2026-07-28",
    checkIds: [ID, "protocol-invalid-method-error"],
    readinessIds: [],
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      const response = await handler.fetch(request);
      if (
        request.headers.get("Mcp-Method") !==
        "nonexistent/method_that_does_not_exist"
      )
        return response;
      const text = await response.text();
      return new Response(
        Buffer.from(text.replace('"message":"', '"message":"ñ'), "latin1"),
        response
      );
    },
  }).run();
  expect(checks.find((check) => check.id === ID)?.status).toBe("failed");
  expect(
    checks.find((check) => check.id === "protocol-invalid-method-error")?.status
  ).toBe("passed");
});

function context(protocolVersion: McpProtocolVersion, fetchFn: typeof fetch) {
  const serverUrl = "http://localhost/mcp";
  const config = normalizeMCPConformanceConfig({
    serverUrl,
    protocolVersion,
    fetchFn,
  });
  return {
    config,
    serverUrl,
    fetchFn,
    recorder: new WireObservationRecorder(),
  };
}

function grade(recorder: WireObservationRecorder) {
  return withRecordedUtf8(
    couldNotRunResult(UTF8_CHECK, "Ping timed out"),
    recorder,
    true
  );
}

const eventHeaders = { "content-type": "text/event-stream" };
const badEvent =
  'data: {"jsonrpc":"2.0","id":1,"result":{"resultType":"complete","name":"ñ"}}\n\n';

it("uses valid replies even when a ping timeout later skips the check", async () => {
  const ctx = context("2025-11-25", async () =>
    Response.json({ jsonrpc: "2.0", id: 1, result: {} })
  );
  expect(grade(ctx.recorder).skipReason).toBe("could-not-run");
  await rawRequest(ctx, {
    body: { jsonrpc: "2.0", id: 1, method: "initialize" },
  });
  expect(grade(ctx.recorder).status).toBe("passed");
});

it("checks a JSON-RPC error inside a later HTTP 401", async () => {
  const check = await run(
    "2026-07-28",
    (message) =>
      new Response(
        Buffer.from(
          JSON.stringify({
            jsonrpc: "2.0",
            id: JSON.parse(message).id,
            error: { code: -32001, message: "ñ" },
          }),
          "latin1"
        ),
        { status: 401, headers: { "content-type": "application/json" } }
      )
  );
  expect(check?.status).toBe("failed");
});

it("keeps discovery byte evidence out of legacy schema validation", async () => {
  const recorder = new WireObservationRecorder();
  const hold = createNegotiationProbeHold(recorder, true);
  const capture = createCapturingFetch(
    async () =>
      new Response(
        Buffer.from(
          '{"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"ñ"}}',
          "latin1"
        ),
        { status: 404, headers: { "content-type": "application/json" } }
      )
  );
  await capture.fetch("http://localhost/mcp", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover" }),
  });
  expect(hold.hold(capture.exchanges[0]!)).toBe(true);
  hold.settle("legacy");
  expect(recorder.size).toBe(0);
  expect(grade(recorder)).toMatchObject({
    status: "failed",
    details: { method: "server/discover" },
  });
});

it("checks subscription bytes before the listener decodes the reply", async () => {
  const ctx = context(
    "2026-07-28",
    async () =>
      new Response(Buffer.from(badEvent, "latin1"), { headers: eventHeaders })
  );
  const observation = await observeListenStream(ctx, {
    id: 1,
    filter: { toolsListChanged: true },
    protocolVersion: "2026-07-28",
  });
  expect(observation.outcome).toBe("completed");
  expect(grade(ctx.recorder)).toMatchObject({
    status: "failed",
    details: { method: "subscriptions/listen" },
  });
});

it("checks the bytes of a resumed GET against its original request", async () => {
  const ctx = context(
    "2025-11-25",
    async (_, init) =>
      new Response(
        init?.method === "GET"
          ? Buffer.from(badEvent, "latin1")
          : "id: first\nretry: 0\ndata:\n\n",
        { headers: eventHeaders }
      )
  );
  const first = await rawRequest(ctx, {
    body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  const answer = await resumePolledStream(ctx, first);
  expect(answer.resumed?.gotResponse).toBe(true);
  expect(grade(ctx.recorder)).toMatchObject({
    status: "failed",
    details: { method: "tools/list" },
  });
});
