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
  checkIds: MCPCheckId[] = [ID]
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
      const method =
        request.method === "POST" && (await request.clone().json()).method;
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
    expect(check).toMatchObject({ status: "passed", details: { prefixCount: 1 } });
    const [final] = withRecordedMetaPrefixes([check!], [
      { origin: "tools/list", message: { result: { _meta: { "com..example/x": true } } } },
    ]);
    expect(final).toMatchObject({ status: "failed", details: { key: "com..example/x" } });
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
