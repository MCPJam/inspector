/**
 * S132 (`modern-input-requests-known-kinds`), 2026-07-28
 * basic/patterns/mrtr.mdx:229: "`inputRequests` values are request objects
 * that **MUST** be one of `ElicitRequest`, `CreateMessageRequest`, or
 * `ListRootsRequest`".
 *
 * The MRTR fixture's `confirm` tool answers `input_required` with one
 * elicitation. The failing cases rewrite that answer on the way back.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import { createMrtrFixtureHandler } from "../support/mrtr-fixture.js";

const ID: MCPCheckId = "modern-input-requests-known-kinds";
const MODERN = "2026-07-28";
const PROBE = { toolName: "confirm", arguments: { topic: "conformance" } };
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

/**
 * Run S132 against the MRTR fixture. `rewrite` changes the result of every
 * `tools/call` before the check reads it; `status` answers everything with
 * that HTTP status and no JSON-RPC body.
 */
async function run(
  options: {
    probe?: typeof PROBE | null;
    rewrite?: (result: Record<string, unknown>) => Record<string, unknown>;
    status?: number;
    protocolVersion?: string;
    noTools?: boolean;
  } = {}
): Promise<{ check: MCPCheckResult; calls: Array<Record<string, unknown>> }> {
  const handler = createMrtrFixtureHandler();
  const calls: Array<Record<string, unknown>> = [];
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? MODERN,
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: 5_000,
    ...(options.probe === null
      ? {}
      : { inputRequiredProbe: options.probe ?? PROBE }),
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      if (options.status) {
        return new Response("Authentication required", {
          status: options.status,
        });
      }
      const method = request.headers.get("Mcp-Method");
      if (method === "tools/call") {
        calls.push((await request.clone().json()).params);
      }
      const response = await handler.fetch(request);
      const discover = options.noTools && method === "server/discover";
      if ((method !== "tools/call" || !options.rewrite) && !discover) {
        return response;
      }
      const answer = await response.json();
      if (discover) delete answer.result.capabilities.tools;
      else if (answer.result) answer.result = options.rewrite!(answer.result);
      return Response.json(answer, { headers: response.headers });
    },
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`check ${ID} not found`);
  return { check, calls };
}

/** Replace the answer's input requests. */
const asking =
  (inputRequests: unknown) => (result: Record<string, unknown>) => ({
    ...result,
    inputRequests,
  });

describe("S132: each input request is elicitation, sampling or roots", () => {
  it("P1: passes an elicitation, and declares every kind on the call", async () => {
    const { check, calls } = await run();
    expect([verdict(check), check.error?.message]).toEqual([
      "passed",
      undefined,
    ]);
    expect(check.details).toMatchObject({
      probedTool: "confirm",
      resultType: "input_required",
      inputRequests: { q: "elicitation/create" },
    });
    expect(calls[0]?._meta).toMatchObject({
      [CLIENT_CAPABILITIES]: { elicitation: {}, sampling: {}, roots: {} },
    });
  });

  it("passes a sampling and a roots request", async () => {
    const { check } = await run({
      rewrite: asking({
        ask: {
          method: "sampling/createMessage",
          params: { messages: [], maxTokens: 10 },
        },
        where: { method: "roots/list" },
      }),
    });
    expect(verdict(check)).toBe("passed");
    expect(check.details?.inputRequests).toEqual({
      ask: "sampling/createMessage",
      where: "roots/list",
    });
  });

  it("F1: fails an input request with another method", async () => {
    const { check } = await run({
      rewrite: asking({ q: { method: "ping" } }),
    });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toBe(
      'MCPJam called tool "confirm", declaring elicitation, sampling and roots. The server answered input_required, and in its inputRequests "q" is a ping request. Each input request must be an elicitation/create, sampling/createMessage or roots/list request.'
    );
    expect(check.details?.inputRequests).toEqual({ q: "ping" });
  });

  it("fails only the bad one among good ones, naming each problem", async () => {
    const { check } = await run({
      rewrite: asking({
        good: { method: "elicitation/create", params: {} },
        call: { method: "tools/call", params: { name: "x" } },
        bare: { params: {} },
        text: "please answer",
      }),
    });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      '"call" is a tools/call request; "bare" has no method; "text" is not a request object.'
    );
    expect(check.error?.message).not.toContain('"good"');
  });

  it("fails inputRequests that is not a map of requests", async () => {
    const { check } = await run({
      rewrite: asking([{ method: "elicitation/create" }]),
    });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "inputRequests is not a map of requests"
    );
  });

  it("S1: is not applicable without an inputRequiredProbe", async () => {
    const { check, calls } = await run({ probe: null });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("No inputRequiredProbe was given");
    expect(calls).toEqual([]);
  });

  it("S1: is not applicable when the answers carry only requestState", async () => {
    const { check, calls } = await run({
      rewrite: (result) => ({
        resultType: "input_required",
        requestState: String(result.requestState ?? "state"),
      }),
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("only requestState");
    // A client retries a state-only answer with the state it got.
    expect(calls.length).toBeGreaterThan(1);
    expect(calls[1]?.requestState).toBe("confirm-state-1");
  });

  it("S1: is not applicable when a requestState-only answer then completes", async () => {
    let round = 0;
    const { check, calls } = await run({
      rewrite: (result) =>
        round++ === 0
          ? { resultType: "input_required", requestState: "only-state" }
          : { ...result, resultType: "complete", content: [] },
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("then finished on the retry");
    expect(calls[1]?.requestState).toBe("only-state");
  });

  it("is not applicable when input_required carries no inputRequests at all", async () => {
    const { check } = await run({
      rewrite: () => ({ resultType: "input_required" }),
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("without any inputRequests");
  });

  it("could not run, with no setup hint, when the answer has inputRequests but no resultType", async () => {
    const { check } = await run({
      rewrite: (result) => {
        const { resultType: _dropped, ...rest } = result;
        return rest;
      },
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("but no resultType");
    expect(check.details?.missingInput).toBeUndefined();
  });

  it("W1: could not run behind a login wall", async () => {
    const { check } = await run({ status: 401 });
    expect(verdict(check)).toBe("could-not-run");
  });

  it("could not run, as a setup gap, when the tool completes without asking", async () => {
    const { check } = await run({
      rewrite: () => ({
        resultType: "complete",
        content: [{ type: "text", text: "done" }],
      }),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.missingInput).toBe("inputRequiredProbe");
  });

  it("could not run when the tool returns a tool error", async () => {
    const { check } = await run({
      rewrite: () => ({
        resultType: "complete",
        isError: true,
        content: [{ type: "text", text: "boom" }],
      }),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.toolError).toBe(true);
  });

  it("is not applicable when the server advertises no tools", async () => {
    const { check, calls } = await run({ noTools: true });
    expect(verdict(check)).toBe("not-applicable");
    expect(calls).toEqual([]);
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
    "is not applicable on %s",
    async (protocolVersion) => {
      const { check } = await run({ protocolVersion, probe: null });
      expect(verdict(check)).toBe("not-applicable");
    }
  );
});
