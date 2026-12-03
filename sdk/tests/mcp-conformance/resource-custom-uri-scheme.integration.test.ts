import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import type { MCPCheckId, MCPCheckResult } from "../../src/mcp-conformance/types.js";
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

async function serveLegacy(
  version: (typeof VERSIONS)[number] & ("2025-03-26" | "2025-06-18" | "2025-11-25"),
  options: FixtureOptions,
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
      const result: Record<string, unknown> = {
        initialize: {
          protocolVersion: version,
          capabilities: { resources: {} },
          serverInfo: { name: "resource-scheme-fixture", version: "1.0.0" },
        },
        "tools/list": { tools: [] },
        "prompts/list": { prompts: [] },
        "resources/list": { resources: options.resources ?? [] },
        "resources/templates/list": { resourceTemplates: options.templates ?? [] },
        ping: {},
      }[method] ?? {};
      const listing = method === "resources/list"
        ? "resources"
        : method === "resources/templates/list"
          ? "resourceTemplates"
          : undefined;
      const error = listing !== undefined && options.failedListing === listing;
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify(
          error
            ? {
                jsonrpc: "2.0",
                id: request.id,
                error: { code: -32603, message: "List unavailable" },
              }
            : { jsonrpc: "2.0", id: request.id, result },
        ),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${port}/mcp`;
}

async function modernFetch(options: FixtureOptions): Promise<typeof fetch> {
  const handler = createFixtureHandler();
  return async (input, init) => {
    const request = new Request(input, init);
    const requestBody = request.method === "POST"
      ? (await request.clone().json()) as RpcRequest
      : undefined;
    const method = request.headers.get("mcp-method") ?? requestBody?.method;
    const response = await handler.fetch(request);
    if (method !== "resources/list" && method !== "resources/templates/list") {
      return response;
    }

    const original = await response.json() as RpcResponse;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    const listing = method === "resources/list" ? "resources" : "resourceTemplates";
    if (options.failedListing === listing) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: original.id,
          error: { code: -32603, message: "List unavailable" },
        }),
        { status: response.status, headers },
      );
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
      { status: response.status, headers },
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
  checkIds: MCPCheckId[] = [CHECK],
) {
  const serverUrl = version === "2026-07-28"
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
  it.each(VERSIONS)("passes hello://greeting on %s only when the rule applies", async (version) => {
    const result = await run(version, {
      resources: [{ uri: "hello://greeting", name: "greeting" }],
    });
    expect(byId(result.checks).status).toBe(
      version === "2025-03-26" ? "skipped" : "passed",
    );
    if (version === "2025-03-26") {
      expect(byId(result.checks).skipReason).toBe("not-applicable");
    }
  });

  it.each(VERSIONS)("fails 1hello_x://greeting on %s only when the rule applies", async (version) => {
    const result = await run(version, {
      resources: [{ uri: "1hello_x://greeting", name: "greeting" }],
    });
    expect(byId(result.checks).status).toBe(
      version === "2025-03-26" ? "skipped" : "failed",
    );
  });

  it.each(VERSIONS)("skips when resources and templates are empty on %s", async (version) => {
    const result = await run(version);
    expect(byId(result.checks)).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it.each([
    ["hello://{greeting}", "passed"],
    ["1hello_x://{greeting}", "failed"],
    ["{scheme:2}://{greeting}", "skipped"],
  ] as const)("checks only a literal template scheme in %s", async (uriTemplate, status) => {
    const result = await run("2025-11-25", {
      templates: [{ name: "greeting", uriTemplate }],
    });
    expect(byId(result.checks).status).toBe(status);
    if (status === "skipped") {
      expect(byId(result.checks).skipReason).toBe("not-applicable");
    }
  });

  it.each(["resources", "resourceTemplates"] as const)(
    "does not treat a failed %s listing as an empty surface",
    async (failedListing) => {
      const result = await run("2025-11-25", { failedListing });
      expect(byId(result.checks)).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
    },
  );

  it("does not change Resources List grading for a malformed scheme", async () => {
    const result = await run(
      "2025-11-25",
      { resources: [{ uri: "1hello_x://greeting", name: "greeting" }] },
      ["resources-list", CHECK],
    );
    expect(result.checks.find((check) => check.id === "resources-list")?.status)
      .toBe("passed");
    expect(byId(result.checks).status).toBe("failed");
  });

  it.each(VERSIONS)("keeps a pre-rule auth block not-applicable on %s", async (version) => {
    const result = await new MCPConformanceTest({
      serverUrl: "http://127.0.0.1:1234/mcp",
      protocolVersion: version,
      fetchFn: async () => new Response("Authentication required", { status: 401 }),
      checkIds: [CHECK],
      readinessIds: [],
      __suppressTelemetry: true,
    }).run();
    expect(byId(result.checks)).toMatchObject(
      version === "2025-03-26"
        ? { status: "skipped", skipReason: "not-applicable" }
        : { status: "skipped", skipReason: "could-not-run" },
    );
    expect(result.outcome).toBe(version === "2025-03-26" ? "passed" : "incomplete");
  });

  it("uses the negotiated version when an auto run selects audit-36", async () => {
    const serverUrl = await serveLegacy("2025-03-26", {});
    const result = await new MCPConformanceTest({
      serverUrl,
      checkIds: [CHECK],
      readinessIds: [],
      checkTimeout: 5_000,
      __suppressTelemetry: true,
    }).run();
    expect(result.protocolVersion).toBe("2025-03-26");
    expect(byId(result.checks)).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("preserves auth results for other checks in a mixed selection", async () => {
    const result = await new MCPConformanceTest({
      serverUrl: "http://127.0.0.1:1234/mcp",
      protocolVersion: "2025-03-26",
      fetchFn: async () => new Response("Authentication required", { status: 401 }),
      checkIds: [CHECK, "resources-list"],
      readinessIds: [],
      __suppressTelemetry: true,
    }).run();
    expect(byId(result.checks)).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(result.checks.find((check) => check.id === "resources-list")).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });

  it("keeps the existing output-schema minimum-version gate", async () => {
    const otherCheck: MCPCheckId = "modern-tool-output-schema-conformant";
    const result = await new MCPConformanceTest({
      serverUrl: "http://127.0.0.1:1234/mcp",
      protocolVersion: "2025-03-26",
      fetchFn: async () => new Response("Authentication required", { status: 401 }),
      checkIds: [otherCheck],
      readinessIds: [],
      __suppressTelemetry: true,
    }).run();
    expect(result.checks.find((check) => check.id === otherCheck)).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });
});
