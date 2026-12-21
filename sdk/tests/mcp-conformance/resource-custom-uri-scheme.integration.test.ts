import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import type {
  MCPCheckId,
  MCPCheckResult,
} from "../../src/mcp-conformance/types.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const CHECK: MCPCheckId = "resource-custom-uri-scheme-rfc3986";
const VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

interface FixtureOptions {
  resources?: Array<{ uri: string; name: string }>;
  templates?: Array<{ name: string; uriTemplate: string }>;
  failedListing?: "resources" | "resourceTemplates";
  /** The JSON-RPC code the failed listing answers with. Default -32603. */
  failedCode?: number;
  failedMessage?: string;
  /** The failed listing's HTTP status. Default: the status of a success. */
  failedStatus?: number;
  /** A plain-text body the failed listing answers with instead of JSON-RPC. */
  failedBody?: string;
}

function failedReply(options: FixtureOptions, id: RpcRequest["id"] | null) {
  return options.failedBody !== undefined
    ? { contentType: "text/plain", body: options.failedBody }
    : {
        contentType: "application/json",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          error: {
            code: options.failedCode ?? -32603,
            message: options.failedMessage ?? "List unavailable",
          },
        }),
      };
}

interface RpcRequest {
  id?: string | number;
  method?: string;
}

interface RpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: Record<string, unknown>;
}

/** `version` is what the fixture answers `initialize` with, whatever was asked. */
async function serveLegacy(
  version: string,
  options: FixtureOptions
): Promise<string> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const request = JSON.parse(body) as RpcRequest;
      if (request.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const method = request.method ?? "";
      const result: Record<string, unknown> =
        {
          initialize: {
            protocolVersion: version,
            capabilities: { resources: {} },
            serverInfo: { name: "resource-scheme-fixture", version: "1.0.0" },
          },
          "tools/list": { tools: [] },
          "prompts/list": { prompts: [] },
          "resources/list": { resources: options.resources ?? [] },
          "resources/templates/list": {
            resourceTemplates: options.templates ?? [],
          },
          ping: {},
        }[method] ?? {};
      const listing =
        method === "resources/list"
          ? "resources"
          : method === "resources/templates/list"
            ? "resourceTemplates"
            : undefined;
      if (listing !== undefined && options.failedListing === listing) {
        const reply = failedReply(options, request.id);
        res
          .writeHead(options.failedStatus ?? 200, {
            "content-type": reply.contentType,
          })
          .end(reply.body);
        return;
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  );
  return `http://127.0.0.1:${port}/mcp`;
}

async function modernFetch(options: FixtureOptions): Promise<typeof fetch> {
  const handler = createFixtureHandler();
  return async (input, init) => {
    const request = new Request(input, init);
    const requestBody =
      request.method === "POST"
        ? ((await request.clone().json()) as RpcRequest)
        : undefined;
    const method = request.headers.get("mcp-method") ?? requestBody?.method;
    const response = await handler.fetch(request);
    if (method !== "resources/list" && method !== "resources/templates/list") {
      return response;
    }

    const original = (await response.json()) as RpcResponse;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    const listing =
      method === "resources/list" ? "resources" : "resourceTemplates";
    if (options.failedListing === listing) {
      const reply = failedReply(options, original.id);
      headers.set("content-type", reply.contentType);
      return new Response(reply.body, {
        status: options.failedStatus ?? response.status,
        headers,
      });
    }
    return new Response(
      JSON.stringify({
        ...original,
        result: {
          ...original.result,
          ...(method === "resources/list"
            ? { resources: options.resources ?? [] }
            : { resourceTemplates: options.templates ?? [] }),
        },
      }),
      { status: response.status, headers }
    );
  };
}

function byId(checks: MCPCheckResult[]): MCPCheckResult {
  const check = checks.find((result) => result.id === CHECK);
  if (!check) throw new Error(`check ${CHECK} not found`);
  return check;
}

async function run(
  version: (typeof VERSIONS)[number],
  options: FixtureOptions = {},
  checkIds: MCPCheckId[] = [CHECK]
) {
  const serverUrl =
    version === "2026-07-28"
      ? "http://localhost/mcp"
      : await serveLegacy(version, options);
  return new MCPConformanceTest({
    serverUrl,
    protocolVersion: version,
    fetchFn: version === "2026-07-28" ? await modernFetch(options) : undefined,
    checkIds,
    readinessIds: [],
    checkTimeout: 5_000,
    __suppressTelemetry: true,
  }).run();
}

describe("resource custom URI scheme RFC 3986", () => {
  it.each(VERSIONS)(
    "passes hello://greeting on %s only when the rule applies",
    async (version) => {
      const result = await run(version, {
        resources: [{ uri: "hello://greeting", name: "greeting" }],
      });
      expect(byId(result.checks).status).toBe(
        version === "2025-03-26" ? "skipped" : "passed"
      );
      if (version === "2025-03-26") {
        expect(byId(result.checks).skipReason).toBe("not-applicable");
      }
    }
  );

  it.each(VERSIONS)(
    "fails 1hello_x://greeting on %s only when the rule applies",
    async (version) => {
      const result = await run(version, {
        resources: [{ uri: "1hello_x://greeting", name: "greeting" }],
      });
      expect(byId(result.checks).status).toBe(
        version === "2025-03-26" ? "skipped" : "failed"
      );
    }
  );

  it.each(VERSIONS)(
    "skips when resources and templates are empty on %s",
    async (version) => {
      const result = await run(version);
      expect(byId(result.checks)).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
    }
  );

  it.each([
    ["hello://{greeting}", "passed"],
    ["1hello_x://{greeting}", "failed"],
    ["{scheme:2}://{greeting}", "skipped"],
  ] as const)(
    "checks only a literal template scheme in %s",
    async (uriTemplate, status) => {
      const result = await run("2025-11-25", {
        templates: [{ name: "greeting", uriTemplate }],
      });
      expect(byId(result.checks).status).toBe(status);
      if (status === "skipped") {
        expect(byId(result.checks).skipReason).toBe("not-applicable");
      }
    }
  );

  it.each(["resources", "resourceTemplates"] as const)(
    "does not treat a failed %s listing as an empty surface",
    async (failedListing) => {
      const result = await run("2025-11-25", { failedListing });
      expect(byId(result.checks)).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
    }
  );

  // No revision requires resources/templates/list, so "method not found"
  // there means the server has no templates.
  it.each(["2025-11-25", "2026-07-28"] as const)(
    "passes on %s when the server does not implement resources/templates/list",
    async (version) => {
      const result = await run(version, {
        resources: [{ uri: "hello://greeting", name: "greeting" }],
        failedListing: "resourceTemplates",
        failedCode: -32601,
      });
      expect(byId(result.checks).status).toBe("passed");
      expect(result.outcome).toBe("passed");
    }
  );

  // 2026-07-28 answers an unknown method with HTTP 404 and -32601. The code
  // decides, not the words.
  it.each(["2025-11-25", "2026-07-28"] as const)(
    "passes on %s when templates/list is an HTTP 404 -32601 in other words",
    async (version) => {
      const result = await run(version, {
        resources: [{ uri: "hello://greeting", name: "greeting" }],
        failedListing: "resourceTemplates",
        failedStatus: 404,
        failedCode: -32601,
        failedMessage: "No such operation",
      });
      expect(byId(result.checks).status).toBe("passed");
    }
  );

  it.each(["2025-11-25", "2026-07-28"] as const)(
    "keeps a plain HTTP 415 on templates/list as could-not-run on %s",
    async (version) => {
      const result = await run(version, {
        resources: [{ uri: "hello://greeting", name: "greeting" }],
        failedListing: "resourceTemplates",
        failedStatus: 415,
        failedBody: "Unsupported Media Type",
      });
      expect(byId(result.checks)).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
    }
  );

  it.each<[string, FixtureOptions]>([
    [
      "resources/list",
      {
        resources: [{ uri: "1hello_x://greeting", name: "greeting" }],
        failedListing: "resourceTemplates",
      },
    ],
    [
      "resources/templates/list",
      {
        templates: [{ name: "greeting", uriTemplate: "1hello_x://{greeting}" }],
        failedListing: "resources",
      },
    ],
  ])(
    "fails a bad scheme in %s even when the other listing failed",
    async (_listing, options) => {
      const result = await run("2025-11-25", options);
      expect(byId(result.checks).status).toBe("failed");
    }
  );

  it("does not change Resources List grading for a malformed scheme", async () => {
    const result = await run(
      "2025-11-25",
      { resources: [{ uri: "1hello_x://greeting", name: "greeting" }] },
      ["resources-list", CHECK]
    );
    expect(
      result.checks.find((check) => check.id === "resources-list")?.status
    ).toBe("passed");
    expect(byId(result.checks).status).toBe("failed");
  });

  // A run that tested nothing must never read as passed: on 2025-03-26 the
  // check itself carries the login wall, as an era-skipped selection does.
  it.each(VERSIONS)(
    "never lets a login wall pass the run on %s",
    async (version) => {
      const result = await new MCPConformanceTest({
        serverUrl: "http://127.0.0.1:1234/mcp",
        protocolVersion: version,
        fetchFn: async () =>
          new Response("Authentication required", { status: 401 }),
        checkIds: [CHECK],
        readinessIds: [],
        __suppressTelemetry: true,
      }).run();
      expect(byId(result.checks)).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
      expect(result.outcome).toBe("incomplete");
    }
  );

  it.each([
    ["2025-03-26", "2025-03-26"],
    ["2024-11-05", undefined],
  ] as const)(
    "skips an Auto run whose server negotiated %s",
    async (negotiated, reported) => {
      const serverUrl = await serveLegacy(negotiated, {
        resources: [{ uri: "1hello_x://greeting", name: "greeting" }],
      });
      const result = await new MCPConformanceTest({
        serverUrl,
        checkIds: [CHECK],
        readinessIds: [],
        checkTimeout: 5_000,
        __suppressTelemetry: true,
      }).run();
      expect(result.protocolVersion).toBe(reported);
      expect(byId(result.checks)).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
        error: {
          message:
            "This check applies from protocol version 2025-06-18 onward.",
        },
      });
    }
  );

  it("preserves auth results for other checks in a mixed selection", async () => {
    const result = await new MCPConformanceTest({
      serverUrl: "http://127.0.0.1:1234/mcp",
      protocolVersion: "2025-03-26",
      fetchFn: async () =>
        new Response("Authentication required", { status: 401 }),
      checkIds: [CHECK, "resources-list"],
      readinessIds: [],
      __suppressTelemetry: true,
    }).run();
    expect(byId(result.checks)).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(
      result.checks.find((check) => check.id === "resources-list")
    ).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });

  it("keeps the check not-applicable when the server refuses a 2025-03-26 pin", async () => {
    const serverUrl = await serveLegacy("2025-11-25", {});
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: "2025-03-26",
      checkIds: [CHECK, "resources-list"],
      readinessIds: [],
      checkTimeout: 5_000,
      __suppressTelemetry: true,
    }).run();
    expect(byId(result.checks)).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
      error: {
        message: "This check applies from protocol version 2025-06-18 onward.",
      },
    });
    expect(
      result.checks.find((check) => check.id === "resources-list")
    ).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });

  it("leaves a failed connect on Resources List, not on this check", async () => {
    const result = await new MCPConformanceTest({
      serverUrl: "http://127.0.0.1:1234/mcp",
      protocolVersion: "2025-11-25",
      fetchFn: async () => {
        throw new TypeError("fetch failed");
      },
      checkIds: [CHECK, "resources-list"],
      readinessIds: [],
      __suppressTelemetry: true,
    }).run();
    expect(
      result.checks.find((check) => check.id === "resources-list")?.status
    ).toBe("failed");
    expect(byId(result.checks)).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });
});
