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
