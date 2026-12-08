import { describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import { REGION_TOOL, regionServerFetch } from "../support/region-tool-server.js";

const ID = "modern-param-header-not-expected-when-absent";
const FIXTURE = { toolName: REGION_TOOL };

async function run(options: {
  required?: boolean;
  nestedRegion?: Record<string, unknown>;
  args?: Record<string, unknown>;
  refusal?: { status: number; code?: number };
  gatewayResult?: boolean;
  noFixture?: boolean;
  hangs?: boolean;
  skipFixtures?: boolean;
} = {}) {
  const requests: string[] = [];
  const calls: { headers: Headers; args: unknown }[] = [];
  const server = regionServerFetch({ missingHeader: "serve" }, []);
  const run = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: "2026-07-28",
    checkIds: [ID],
    readinessIds: [],
    ...(options.hangs ? { checkTimeout: 50 } : {}),
    ...(options.skipFixtures ? { absentParamHeaderProbe: null } : {}),
    fixtures: {
      toolCalls: options.noFixture ? [] : [{ ...FIXTURE, arguments: options.args }],
    },
    customHeaders: { "mCp-PaRaM-rEgIoN": "configured" },
    __suppressTelemetry: true,
    fetchFn: async (input, init) => {
      const body = JSON.parse(String(init?.body));
      requests.push(body.method);
      if (body.method === "tools/list") {
        const listing = await (await server(input, init)).json();
        const schema = listing.result.tools[0].inputSchema;
        schema.properties.zone = { type: "string", "x-mcp-header": "Zone" };
        if (options.required) schema.required = ["region", "zone"];
        if (options.nestedRegion) {
          schema.properties.location = {
            type: ["object", "null"],
            properties: { region: schema.properties.region },
            required: ["region"],
            ...options.nestedRegion,
          };
          delete schema.properties.region;
          schema.required = ["location", "zone"];
        }
        return Response.json(listing);
      }
      if (body.method === "tools/call") {
        calls.push({ headers: new Headers(init?.headers), args: body.params.arguments });
        if (options.hangs) {
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("The operation was aborted.", "AbortError"))
            );
          });
        }
        if (options.refusal) {
          const { status, code } = options.refusal;
          return code === undefined
            ? new Response("Unavailable", { status })
            : Response.json(
                { jsonrpc: "2.0", id: body.id, error: { code, message: "Header missing" } },
                { status }
              );
        }
        if (options.gatewayResult) {
          return Response.json(
            { result: { message: "Bad Gateway" } },
            { status: 502 },
          );
        }
      }
      return server(input, init);
    },
  }).run();
  return { check: run.checks.find(({ id }) => id === ID), requests, calls };
}

describe("S488: absent tool parameter headers", () => {
  it("P1: calls once without a header for the absent optional argument", async () => {
    const { check, requests, calls } = await run({ args: { zone: "eu" } });
    expect(check?.status).toBe("passed");
    expect(requests).toEqual(["server/discover", "tools/list", "tools/call"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual({ zone: "eu" });
    expect(calls[0]?.headers.get("Mcp-Param-Region")).toBeNull();
    expect(calls[0]?.headers.get("Mcp-Param-Zone")).toBe("eu");
    expect(calls[0]?.headers.get("Mcp-Name")).toBe(REGION_TOOL);
  });

  it.each([400, 200])("F1: fails a HeaderMismatch at HTTP %i without retrying", async (status) => {
    const { check, calls } = await run({ args: { zone: "eu" }, refusal: { status, code: -32020 } });
    expect(check?.status).toBe("failed");
    expect(check?.error?.message).toContain("no Mcp-Param-Region header");
    expect(check?.error?.message).toContain("-32020");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get("Mcp-Param-Region")).toBeNull();
  });

  it("S1: skips when the mirrored arguments cannot be omitted", async () => {
    const { check, calls } = await run({ required: true });
    expect(check).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
    expect(calls).toHaveLength(0);
  });

  it("omits the header for a required child of a null parent", async () => {
    const args = { location: null, zone: "eu" };
    const { check, calls } = await run({ nestedRegion: {}, args });
    expect(check?.status).toBe("passed");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(args);
    expect(calls[0]?.headers.get("Mcp-Param-Region")).toBeNull();
    expect(calls[0]?.headers.get("Mcp-Param-Zone")).toBe("eu");
  });

  it.each([
    { not: { type: "null" } },
    { enum: [{ region: "eu" }] },
    { const: { region: "eu" } },
    { anyOf: [{ type: "object" }] },
  ])("skips when a parent constraint rules out null: %o", async (nestedRegion) => {
    const { check, calls } = await run({ nestedRegion, noFixture: true });
    expect(check).toMatchObject({ status: "skipped", skipReason: "not-applicable" });
    expect(calls).toHaveLength(0);
  });

  it("W1: a 401 from the tool endpoint is not a server failure", async () => {
    const { check, calls } = await run({ refusal: { status: 401 } });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "login" },
    });
    expect(calls).toHaveLength(1);
  });

  it.each([{ status: 400, code: -32602 }, { status: 502 }])(
    "cannot infer header enforcement from an unrelated refusal: %o",
    async (refusal) => {
      const { check, calls } = await run({ refusal });
      expect(check).toMatchObject({ status: "skipped", skipReason: "could-not-run" });
      expect(check?.error?.message).toContain(`HTTP ${refusal.status}`);
      expect(calls).toHaveLength(1);
    }
  );

  it("leaves the rule untested without a tool selection", async () => {
    const { check, calls } = await run({ noFixture: true });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "absentParamHeaderProbe" },
    });
    expect(calls).toHaveLength(0);
  });

  it("does not accept a gateway's bare result as a tool result", async () => {
    const { check, calls } = await run({ gatewayResult: true });
    expect(check).toMatchObject({ status: "skipped", skipReason: "could-not-run" });
    expect(check?.error?.message).toContain("HTTP 502");
    expect(calls).toHaveLength(1);
  });

  it("warns when the one tool call times out", async () => {
    const { check, calls } = await run({ hangs: true });
    expect(check).toMatchObject({ status: "skipped", skipReason: "could-not-run" });
    expect(check?.error?.message).toContain("The server did not answer within");
    expect(calls).toHaveLength(1);
  });

  it("does not call a fixture when scoped setup opts out of using fixtures", async () => {
    const { check, calls } = await run({ skipFixtures: true });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "absentParamHeaderProbe" },
    });
    expect(calls).toHaveLength(0);
  });
});
