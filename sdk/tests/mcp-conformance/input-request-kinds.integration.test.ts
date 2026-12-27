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
    /** Drop `capabilities` from the server/discover result. */
    noCapabilities?: boolean;
    /** Never answer this method; the check's timer ends it. */
    hang?: "tools/call" | "server/discover";
    checkTimeout?: number;
    /** The check's own tool: absent uses `inputRequiredProbe`, `null` none. */
    ownProbe?: typeof PROBE | null;
  } = {}
): Promise<{ check: MCPCheckResult; calls: Array<Record<string, unknown>> }> {
  const handler = createMrtrFixtureHandler();
  const calls: Array<Record<string, unknown>> = [];
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? MODERN,
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: options.checkTimeout ?? 5_000,
    ...(options.probe === null
      ? {}
      : { inputRequiredProbe: options.probe ?? PROBE }),
    ...(options.ownProbe !== undefined
      ? { inputRequestKindsProbe: options.ownProbe }
      : {}),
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
      if (options.hang && method === options.hang) {
        return await new Promise<Response>((_, reject) => {
          const abort = () =>
            reject(
              new DOMException("This operation was aborted", "AbortError")
            );
          if (init?.signal?.aborted) abort();
          init?.signal?.addEventListener("abort", abort);
        });
      }
      const response = await handler.fetch(request);
      const discover =
        (options.noTools || options.noCapabilities) &&
        method === "server/discover";
      if ((method !== "tools/call" || !options.rewrite) && !discover) {
        return response;
      }
      const answer = await response.json();
      if (discover && options.noCapabilities) delete answer.result.capabilities;
      else if (discover) delete answer.result.capabilities.tools;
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
      [CLIENT_CAPABILITIES]: {
        elicitation: { form: {}, url: {} },
        sampling: { tools: {} },
        roots: {},
      },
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
      'MCPJam called tool "confirm", declaring elicitation (form and URL), sampling (with tools) and roots. The server answered input_required, and in its inputRequests "q" is a ping request. Each input request must be an elicitation/create, sampling/createMessage or roots/list request.'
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

  it("could not run when inputRequests is not a map: its shape is the schema's", async () => {
    const { check } = await run({
      rewrite: asking([{ method: "elicitation/create" }]),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain(
      "not a map of requests, so no request method could be read"
    );
  });

  it("grades only the method, not the request's params", async () => {
    const { check } = await run({
      rewrite: asking({ q: { method: "elicitation/create", params: {} } }),
    });
    expect(verdict(check)).toBe("passed");
  });

  it("could not run, as a setup gap, without an inputRequiredProbe", async () => {
    const { check, calls } = await run({ probe: null });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("No inputRequiredProbe was given");
    expect(check.details?.missingInput).toBe("inputRequiredProbe");
    expect(calls).toEqual([]);
  });

  it("calls its own tool, not the shared input tool", async () => {
    const { check, calls } = await run({
      probe: { toolName: "shared", arguments: { topic: "x" } },
      ownProbe: PROBE,
    });
    expect(verdict(check)).toBe("passed");
    expect(calls.map((params) => params.name)).toContain("confirm");
    expect(calls.map((params) => params.name)).not.toContain("shared");
  });

  it("could not run, as a setup gap, when its own tool is Not set, even with a shared tool", async () => {
    const { check, calls } = await run({ ownProbe: null });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.missingInput).toBe("inputRequiredProbe");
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

  it("could not run when the retry after a requestState-only answer is a tool error", async () => {
    let round = 0;
    const { check } = await run({
      rewrite: () =>
        round++ === 0
          ? { resultType: "input_required", requestState: "only-state" }
          : { resultType: "complete", isError: true, content: [] },
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.toolError).toBe(true);
  });

  it("could not run when the retry carries inputRequests but no resultType", async () => {
    let round = 0;
    const { check } = await run({
      rewrite: () =>
        round++ === 0
          ? { resultType: "input_required", requestState: "only-state" }
          : { inputRequests: { q: { method: "ping" } } },
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("Modern Result Type grades");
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
    expect(check.error?.message).not.toContain("Check 23");
    expect(check.details?.missingInput).toBeUndefined();
  });

  it("W1: could not run behind a login wall", async () => {
    const { check } = await run({ status: 401 });
    expect(verdict(check)).toBe("could-not-run");
  });

  it.each(["tools/call", "server/discover"] as const)(
    "could not run, not failed, when %s times out",
    async (hang) => {
      const { check } = await run({ hang, checkTimeout: 300 });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.details).toMatchObject({ timeoutMs: 300 });
    }
  );

  it("could not run when server/discover has no capabilities object", async () => {
    const { check, calls } = await run({ noCapabilities: true });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("no capabilities object");
    expect(calls).toEqual([]);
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
      const { check, calls } = await run({ protocolVersion });
      expect(verdict(check)).toBe("not-applicable");
      expect(calls).toEqual([]);
    }
  );
});
