import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_MRTR_ROUNDS } from "../../src/mcp-client-manager/mrtr-driver.js";
import { runModernChecks } from "../../src/mcp-conformance/checks/modern.js";
import { CLIENT_CAPABILITIES_META_KEY } from "../../src/mcp-conformance/raw-http.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";

const CHECK = "modern-undeclared-capability-error";
const tool = { name: "confirm", arguments: { subject: "conformance" } };
const opaqueState = "  opaque\nstate 🧪  ";

type ProbeRequest = {
  id: number;
  method: string;
  params: Record<string, unknown>;
};

async function runProbe(
  toolReply: (round: number) => {
    body: Record<string, unknown>;
    status?: number;
  }
) {
  const calls: ProbeRequest[] = [];
  const config = normalizeMCPConformanceConfig({
    serverUrl: "https://mrtr.example.test/mcp",
    protocolVersion: "2026-07-28",
    inputRequiredProbe: { toolName: tool.name, arguments: tool.arguments },
    fetchFn: async (_url, init) => {
      const request: ProbeRequest = JSON.parse(String(init?.body));
      const response = { jsonrpc: "2.0", id: request.id };
      if (request.method === "tools/list") {
        return Response.json({
          ...response,
          result: { resultType: "complete", tools: [] },
        });
      }
      expect(request.method).toBe("tools/call");
      const { body, status = 200 } = toolReply(calls.length);
      calls.push(request);
      return Response.json({ ...response, ...body }, { status });
    },
  });
  const [check] = await runModernChecks(
    { config, serverUrl: config.serverUrl, fetchFn: config.fetchFn },
    new Set([CHECK])
  );
  return { calls, check };
}

function stateOnly(requestState: string) {
  return { body: { result: { resultType: "input_required", requestState } } };
}

describe(CHECK, () => {
  it("retries state-only replies with fresh IDs, the latest state, and no client capabilities", async () => {
    const replies = [
      stateOnly(opaqueState),
      stateOnly(""),
      { body: { result: { resultType: "complete", content: [] } } },
    ];
    const { calls, check } = await runProbe((round) => replies[round]);

    expect(new Set(calls.map(({ id }) => id)).size).toBe(3);
    const meta = expect.objectContaining({
      [CLIENT_CAPABILITIES_META_KEY]: {},
    });
    expect(calls.map(({ params }) => params)).toEqual([
      { ...tool, _meta: meta },
      { ...tool, _meta: meta, requestState: opaqueState },
      { ...tool, _meta: meta, requestState: "" },
    ]);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { retries: 2 },
    });
  });

  it.each([
    {
      status: 400,
      body: {
        error: {
          code: -32021,
          message: "Elicitation required",
          data: { requiredCapabilities: { elicitation: {} } },
        },
      },
      verdict: "passed",
    },
    {
      status: 200,
      body: {
        result: {
          resultType: "input_required",
          inputRequests: { q: { method: "elicitation/create" } },
          requestState: "state",
        },
      },
      verdict: "failed",
    },
  ])(
    "grades the response that follows a state-only reply as $verdict",
    async ({ status, body, verdict }) => {
      const { calls, check } = await runProbe((round) =>
        round === 0 ? stateOnly(opaqueState) : { status, body }
      );
      expect(calls).toHaveLength(2);
      expect(check.status).toBe(verdict);
    }
  );

  it("fails a malformed input_required reply without retrying it", async () => {
    const { calls, check } = await runProbe(() => ({
      body: { result: { resultType: "input_required" } },
    }));
    expect(calls).toHaveLength(1);
    expect(check.status).toBe("failed");
  });

  it("warns when state-only retries reach the client round limit", async () => {
    const { calls, check } = await runProbe(() => stateOnly(opaqueState));
    expect(calls).toHaveLength(DEFAULT_MAX_MRTR_ROUNDS + 1);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });
});
