import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
} from "../../src/mcp-conformance/index.js";
import { withRecordedMetaPrefixes } from "../../src/mcp-conformance/checks/meta-key-prefix-format.js";
import { parseSseEvents } from "../../src/mcp-conformance/raw-capture.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const ID = "meta-key-prefix-format";
const versions = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;

async function run(
  protocolVersion: (typeof versions)[number],
  modify: (method: string, result: Record<string, unknown>) => void,
  checkIds: MCPCheckId[] = [ID],
  pingReply?: (id: unknown) => Response
) {
  const handler = createFixtureHandler();
  const methods: string[] = [];
  const report = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    checkIds,
    protocolVersion,
    readinessIds: [],
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      const rpc =
        request.method === "POST" ? await request.clone().json() : undefined;
      const method = rpc?.method;
      if (method === "ping" && pingReply) {
        methods.push(method);
        return pingReply(rpc.id);
      }
      const response = await handler.fetch(request);
      if (!method || response.status !== 200) return response;
      methods.push(method);
      const sse = response.headers
        .get("content-type")
        ?.includes("text/event-stream");
      const body = sse
        ? JSON.parse(
            parseSseEvents(await response.text()).find((event) => event.data)
              ?.data ?? ""
          )
        : await response.json();
      if (body.result) {
        delete body.result._meta;
        modify(method, body.result);
      }
      return sse
        ? new Response(
            "event: message\ndata: " + JSON.stringify(body) + "\n\n",
            response
          )
        : Response.json(body, { headers: response.headers });
    },
  }).run();
  return { check: report.checks.find((check) => check.id === ID), methods };
}

describe(ID, () => {
  it.each(versions)("grades list metadata on %s", async (version) => {
    const { check } = await run(version, (method, result) => {
      if (method === "tools/list") {
        result._meta = { "com.example/x": true, "com..example/x": true };
      }
    });
    if (version === "2025-03-26") {
      expect(check?.skipReason).toBe("not-applicable");
    } else {
      expect(check).toMatchObject({
        status: "failed",
        details: { key: "com..example/x" },
      });
    }
  });

  it.each(["/x", ".example/x", "com./x"])(
    "rejects %s on a listed item",
    async (key) => {
      const { check } = await run("2025-11-25", (method, result) => {
        if (method === "prompts/list")
          result.prompts = [{ name: "hello", _meta: { [key]: 1 } }];
      });
      expect(check).toMatchObject({ status: "failed", details: { key } });
    }
  );

  it.each([false, true])(
    "uses one legacy ping when the ping check is selected=%s",
    async (includePing) => {
      const { check, methods } = await run(
        "2025-06-18",
        (method, result) => {
          if (method === "ping")
            result._meta = { "com.example/pong": true, "ui/": {} };
        },
        includePing ? ["ping", ID] : [ID]
      );
      expect(methods.filter((method) => method === "ping")).toHaveLength(1);
      expect(check).toMatchObject({
        status: "passed",
        details: { prefixCount: 2 },
      });
    }
  );

  it("keeps a valid prefix without a fallback ping and still grades later replies", async () => {
    const { check, methods } = await run("2025-11-25", (method, result) => {
      if (method === "initialize") result._meta = { "com.example/x": true };
    });
    expect(methods).not.toContain("ping");
    expect(check).toMatchObject({
      status: "passed",
      details: { prefixCount: 1 },
    });
    const [final] = withRecordedMetaPrefixes(
      [check!],
      [
        {
          origin: "tools/list",
          requestMethod: "tools/list",
          message: {
            jsonrpc: "2.0",
            id: 1,
            result: { _meta: { "com..example/x": true } },
          },
        },
      ]
    );
    expect(final).toMatchObject({
      status: "failed",
      details: { key: "com..example/x" },
    });
  });

  it.each([
    ["a gateway body", {}],
    ["an uncorrelated result", { jsonrpc: "2.0", id: "not-the-ping" }],
  ])("does not grade %s on HTTP 400", async (_label, envelope) => {
    const { check, methods } = await run(
      "2025-11-25",
      () => {},
      [ID],
      () =>
        Response.json(
          { ...envelope, result: { _meta: { "a..b/x": true } } },
          { status: 400 }
        )
    );
    expect(methods.filter((method) => method === "ping")).toHaveLength(1);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(check?.error?.message).toBe(
      "The server did not return a usable ping reply to check for metadata."
    );
  });

  it.each([
    ["a mixed result with the ping id", (id: unknown) => ({ id, result: {} })],
    ["a mixed result with no id", () => ({ result: {} })],
    [
      "a mixed error with no id",
      () => ({ error: { code: -32600, message: "Invalid Request" } }),
    ],
    ["a notification with the ping id", (id: unknown) => ({ id })],
  ] as const)("does not grade %s on HTTP 400", async (_label, fields) => {
    const { check, methods } = await run(
      "2025-11-25",
      () => {},
      [ID],
      (id) =>
        Response.json(
          {
            jsonrpc: "2.0",
            method: "notifications/tools/list_changed",
            params: { _meta: { "a..b/x": true } },
            ...fields(id),
          },
          { status: 400 }
        )
    );
    expect(methods.filter((method) => method === "ping")).toHaveLength(1);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(check?.error?.message).toBe(
      "The server did not return a usable ping reply to check for metadata."
    );
  });

  it.each([
    [
      "a genuine uncorrelated notification",
      { method: "notifications/tools/list_changed" },
    ],
    ["a server request with an id", { method: "ping", id: "server-ping" }],
  ] as const)("grades metadata from %s", async (_label, fields) => {
    const { check } = await run(
      "2025-11-25",
      () => {},
      [ID],
      () =>
        Response.json(
          { jsonrpc: "2.0", params: { _meta: { "a..b/x": true } }, ...fields },
          { status: 400 }
        )
    );
    expect(check).toMatchObject({
      status: "failed",
      details: { key: "a..b/x" },
    });
  });

  it.each([
    ["com.example/pong", { status: "passed", details: { prefixCount: 1 } }],
    [
      "com..example/pong",
      { status: "failed", details: { key: "com..example/pong" } },
    ],
    ["unprefixed", { status: "skipped", skipReason: "not-applicable" }],
  ])(
    "grades a correlated ping result with %s on HTTP 400",
    async (key, expected) => {
      const { check, methods } = await run(
        "2025-11-25",
        () => {},
        [ID],
        (id) =>
          Response.json(
            { jsonrpc: "2.0", id, result: { _meta: { [key]: true } } },
            { status: 400 }
          )
      );
      expect(methods.filter((method) => method === "ping")).toHaveLength(1);
      expect(check).toMatchObject(expected);
    }
  );

  it("credits a valid prefix observed after a failed ping", async () => {
    const { check } = await run(
      "2025-11-25",
      () => {},
      [ID],
      () => new Response("Bad Request", { status: 400 })
    );
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    const [final] = withRecordedMetaPrefixes(
      [check!],
      [
        {
          origin: "tools/list",
          requestMethod: "tools/list",
          message: {
            jsonrpc: "2.0",
            id: 1,
            result: { _meta: { "com.example/x": true } },
          },
        },
      ]
    );
    expect(final).toMatchObject({
      status: "passed",
      details: { prefixCount: 1 },
    });
  });

  it("reads discovery before client normalization and never pings a modern server", async () => {
    const { check, methods } = await run("2026-07-28", (method, result) => {
      if (method === "server/discover")
        result._meta = { "com.example/x": true };
    });
    expect(methods).not.toContain("ping");
    expect(check?.status).toBe("passed");
  });

  it("ignores bare keys, metadata values and application schemas", async () => {
    const { check } = await run("2025-11-25", (method, result) => {
      if (method !== "tools/list") return;
      const data = { _meta: { "a..b/x": true } };
      result._meta = { traceparent: data, "bare.name": true };
      result.tools = [
        { name: "hello", inputSchema: { type: "object", ...data } },
      ];
    });
    expect(check?.skipReason).toBe("not-applicable");
  });

  it("leaves label and name character rules to their own checks", async () => {
    const { check } = await run("2025-11-25", (method, result) => {
      if (method === "ping") result._meta = { "1com.ex_ample-/-x": true };
    });
    expect(check?.status).toBe("passed");
  });
});
