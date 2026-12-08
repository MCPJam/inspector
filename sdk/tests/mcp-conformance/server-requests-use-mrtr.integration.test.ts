/**
 * S501 (`modern-server-requests-use-mrtr`), 2026-07-28
 * basic/patterns/mrtr.mdx:10: "Servers **MUST** send server-to-client requests
 * (such as `roots/list`, `sampling/createMessage`, or `elicitation/create`)
 * using the MRTR pattern."
 *
 * The MRTR fixture's `confirm` tool answers `input_required` with one
 * elicitation. The failing cases send the answer as an SSE stream with a
 * request of the server's own in front of it.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import { runServerRequestsUseMrtrCheck } from "../../src/mcp-conformance/checks/server-requests-use-mrtr.js";
import type { RawHttpResult } from "../../src/mcp-conformance/raw-http.js";
import { createMrtrFixtureHandler } from "../support/mrtr-fixture.js";

const ID: MCPCheckId = "modern-server-requests-use-mrtr";
const MODERN = "2026-07-28";
const PROBE = { toolName: "confirm", arguments: { topic: "conformance" } };
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";

const ELICIT = {
  jsonrpc: "2.0",
  id: "srv-1",
  method: "elicitation/create",
  params: {
    mode: "form",
    message: "What is your name?",
    requestedSchema: { type: "object", properties: {} },
  },
};
const LOG = {
  jsonrpc: "2.0",
  method: "notifications/message",
  params: { level: "info", data: "Working on it" },
};

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

const event = (message: unknown) =>
  `event: message\ndata: ${JSON.stringify(message)}\n\n`;

type Json = Record<string, unknown>;

/** How the answer to one `tools/call` round goes back as an SSE stream. */
interface Stream {
  /** Messages sent ahead of the answer; a string goes out as a raw SSE event. */
  before?: unknown[];
  /** Leave the answer out and close the stream. */
  noAnswer?: boolean;
  /** Leave the answer out and keep the stream open, as a server awaiting a reply does. */
  hold?: boolean;
  /** Answer with this JSON-RPC error and HTTP status instead of the result. */
  refuse?: { status: number; code: number; message: string };
  /** Close the stream before the blank line that ends the answer's event. */
  cutAnswer?: boolean;
  /** HTTP status of the stream answer (default 200). */
  httpStatus?: number;
}

/**
 * Run S501 against the MRTR fixture. `rewrite` changes the result of every
 * `tools/call`; `stream` sends a round's answer as SSE (round 0 is the first
 * call); `error` answers every `tools/call` with that JSON-RPC error;
 * `status` answers everything with that HTTP status and no JSON-RPC body;
 * `hangFrom` leaves every `tools/call` from that round on unanswered.
 */
async function run(
  options: {
    probe?: typeof PROBE | null;
    /** S501's own tool, sent next to the shared `probe`. */
    ownProbe?: typeof PROBE;
    rewrite?: (result: Json, round: number) => Json;
    stream?: (round: number) => Stream | undefined;
    error?: { code: number; message: string; status: number };
    status?: number;
    protocolVersion?: string;
    noTools?: boolean;
    hang?: "tools/call";
    hangFrom?: number;
    checkTimeout?: number;
    /** Requests with this method never reach the server. */
    unreachable?: "tools/call" | "server/discover";
  } = {}
): Promise<{ check: MCPCheckResult; calls: Json[] }> {
  const handler = createMrtrFixtureHandler();
  const calls: Json[] = [];
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? MODERN,
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: options.checkTimeout ?? 5_000,
    ...(options.probe === null
      ? {}
      : { inputRequiredProbe: options.probe ?? PROBE }),
    ...(options.ownProbe ? { serverRequestsProbe: options.ownProbe } : {}),
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      if (options.status) {
        return new Response("Authentication required", {
          status: options.status,
        });
      }
      const method = request.headers.get("Mcp-Method");
      const round = calls.length;
      if (method === "tools/call") {
        calls.push((await request.clone().json()).params);
      }
      const hangs =
        (options.hang && method === options.hang) ||
        (method === "tools/call" &&
          options.hangFrom !== undefined &&
          round >= options.hangFrom);
      if (hangs) {
        return await new Promise<Response>((_, reject) => {
          const abort = () =>
            reject(
              new DOMException("This operation was aborted", "AbortError")
            );
          if (init?.signal?.aborted) abort();
          init?.signal?.addEventListener("abort", abort);
        });
      }
      if (method === options.unreachable) {
        throw new TypeError("fetch failed");
      }
      if (method === "tools/call" && options.error) {
        const id = (await request.clone().json()).id;
        const { status, ...error } = options.error;
        return Response.json({ jsonrpc: "2.0", id, error }, { status });
      }
      const response = await handler.fetch(request);
      if (method === "server/discover" && options.noTools) {
        const answer = await response.json();
        delete answer.result.capabilities.tools;
        return Response.json(answer, { headers: response.headers });
      }
      if (method !== "tools/call") return response;
      const answer = await response.json();
      if (answer.result && options.rewrite) {
        answer.result = options.rewrite(answer.result, round);
      }
      const stream = options.stream?.(round);
      if (!stream) return Response.json(answer, { headers: response.headers });
      const frames = (stream.before ?? [])
        .map((message) =>
          typeof message === "string" ? message : event(message)
        )
        .join("");
      const sse = { "content-type": "text/event-stream" };
      if (stream.hold) {
        const signal = init?.signal;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(frames));
            const abort = () =>
              controller.error(signal?.reason ?? new Error("aborted"));
            if (signal?.aborted) abort();
            signal?.addEventListener("abort", abort);
          },
        });
        return new Response(body, { headers: sse });
      }
      const { refuse } = stream;
      const reply = refuse
        ? {
            jsonrpc: "2.0",
            id: answer.id,
            error: { code: refuse.code, message: refuse.message },
          }
        : answer;
      const answerEvent = stream.cutAnswer
        ? event(reply).trimEnd()
        : event(reply);
      const body = stream.noAnswer ? frames : frames + answerEvent;
      return new Response(body, {
        status: refuse?.status ?? stream.httpStatus,
        headers: sse,
      });
    },
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`check ${ID} not found`);
  return { check, calls };
}

const completes = () => ({
  resultType: "complete",
  content: [{ type: "text", text: "Hello, Ada!" }],
});

describe("S501: the server asks for input inside an input_required answer", () => {
  it("P1: passes input_required with an elicitation, and declares every kind on the call", async () => {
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

  it("calls its own serverRequestsProbe instead of the shared inputRequiredProbe", async () => {
    const { check, calls } = await run({
      probe: { toolName: "not-this-one", arguments: { topic: "x" } },
      ownProbe: PROBE,
    });
    expect(verdict(check)).toBe("passed");
    expect(calls.map((call) => call.name)).toEqual(["confirm"]);
  });

  it("runs with its own tool alone, with no shared inputRequiredProbe", async () => {
    const { check, calls } = await run({ probe: null, ownProbe: PROBE });
    expect(verdict(check)).toBe("passed");
    expect(calls.map((call) => call.name)).toEqual(["confirm"]);
  });

  it("passes an SSE answer with a notification in front of input_required", async () => {
    const { check } = await run({ stream: () => ({ before: [LOG] }) });
    expect(verdict(check)).toBe("passed");
  });

  it("F1: fails an elicitation/create request on the stream before the answer", async () => {
    const { check } = await run({
      rewrite: completes,
      stream: () => ({ before: [ELICIT] }),
    });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toBe(
      'MCPJam called tool "confirm", declaring elicitation (form and URL), sampling (with tools) and roots. The server sent its own JSON-RPC request (elicitation/create) while answering the call. On 2026-07-28 a server asks the client for input only inside an input_required answer, in inputRequests.'
    );
    expect(check.details?.serverRequests).toEqual([
      { method: "elicitation/create", id: "srv-1" },
    ]);
  });

  it("fails a request on the stream even when input_required follows it", async () => {
    const { check } = await run({ stream: () => ({ before: [ELICIT] }) });
    expect(verdict(check)).toBe("failed");
  });

  it("fails a request on a stream held open for its reply", async () => {
    const { check } = await run({
      stream: () => ({ before: [ELICIT], hold: true }),
      checkTimeout: 300,
    });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.serverRequests).toEqual([
      { method: "elicitation/create", id: "srv-1" },
    ]);
  });

  it("fails a request on the retry after a requestState-only answer, naming each", async () => {
    const roots = { jsonrpc: "2.0", id: 7, method: "roots/list" };
    const { check, calls } = await run({
      rewrite: (result, round) =>
        round === 0
          ? { resultType: "input_required", requestState: "only-state" }
          : completes(),
      stream: (round) =>
        round === 1 ? { before: [ELICIT, roots] } : undefined,
    });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "sent 2 JSON-RPC requests of its own (elicitation/create, roots/list)"
    );
    expect(calls[1]?.requestState).toBe("only-state");
  });

  it("fails at a request before a requestState-only answer, without the retry", async () => {
    const { check, calls } = await run({
      rewrite: () => ({ resultType: "input_required", requestState: "s-1" }),
      stream: (round) => (round === 0 ? { before: [ELICIT] } : undefined),
      hangFrom: 1,
      checkTimeout: 300,
    });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.serverRequests).toEqual([
      { method: "elicitation/create", id: "srv-1" },
    ]);
    // The grade is known, so the tool is not called again.
    expect(calls).toHaveLength(1);
  });

  it("fails at a request on an answer refused for its headers, without a header retry", async () => {
    const { check, calls } = await run({
      stream: (round) =>
        round === 0
          ? {
              before: [ELICIT],
              refuse: { status: 400, code: -32020, message: "Header mismatch" },
            }
          : undefined,
    });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.serverRequests).toEqual([
      { method: "elicitation/create", id: "srv-1" },
    ]);
    // The grade is known, so the tool is not called again.
    expect(calls).toHaveLength(1);
  });

  it("could not run when the stream ends before its answer and carried no request", async () => {
    const { check } = await run({
      stream: () => ({ before: [LOG], noAnswer: true }),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("ended before its final response");
  });

  it("could not run when the stream is cut before its answer's event ends", async () => {
    // SSE drops an event the stream never finished, so no client gets this
    // input_required answer.
    const { check } = await run({
      stream: () => ({ before: [LOG], cutAnswer: true }),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("ended before its final response");
  });

  it("does not retry a requestState-only answer the stream never finished", async () => {
    const { check, calls } = await run({
      rewrite: (result, round) =>
        round === 0
          ? { resultType: "input_required", requestState: "cut-state" }
          : result,
      stream: (round) => (round === 0 ? { cutAnswer: true } : undefined),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(calls).toHaveLength(1);
  });

  it("passes when a request-shaped frame is a named non-message event", async () => {
    // The client SDK reads only default and `message` events.
    const { check } = await run({
      stream: () => ({
        before: [`event: ping\ndata: ${JSON.stringify(ELICIT)}\n\n`],
      }),
    });
    expect(verdict(check)).toBe("passed");
  });

  it("does not count a gateway's own JSON frame as a server request", async () => {
    // No `jsonrpc` envelope: something in front of the server sent it.
    const { check } = await run({
      stream: () => ({
        before: [{ method: "POST", id: "gateway-trace" }],
        noAnswer: true,
        httpStatus: 502,
      }),
    });
    expect(verdict(check)).toBe("could-not-run");
  });

  it.each(["tools/call", "server/discover"] as const)(
    "could not run, not failed, when %s cannot reach the server",
    async (unreachable) => {
      const { check } = await run({ unreachable });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain("could not be reached");
    }
  );

  it("could not run on an input_required answer that is a tool error", async () => {
    const { check } = await run({
      rewrite: (result) => ({ ...result, isError: true }),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details).toMatchObject({ toolError: true });
  });

  it("could not run when a held-open stream carried no request", async () => {
    const { check } = await run({
      stream: () => ({ before: [LOG], hold: true }),
      checkTimeout: 300,
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("ended before its final response");
  });

  it("could not run when the tool answers with a JSON-RPC error", async () => {
    const { check } = await run({
      error: {
        code: -32021,
        message: "Missing required client capability: elicitation",
        status: 400,
      },
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("JSON-RPC -32021");
  });

  it("could not run, as a setup gap, without an inputRequiredProbe", async () => {
    const { check, calls } = await run({ probe: null });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.missingInput).toBe("inputRequiredProbe");
    expect(calls).toEqual([]);
  });

  it("could not run, as a setup gap, when the tool completes without asking", async () => {
    const { check } = await run({ rewrite: completes });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.missingInput).toBe("inputRequiredProbe");
  });

  it("could not run when the tool returns a tool error", async () => {
    const { check } = await run({
      rewrite: () => ({ ...completes(), isError: true }),
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.toolError).toBe(true);
  });

  it("S1: is not applicable when the answers carry only requestState", async () => {
    const { check } = await run({
      rewrite: (result) => ({
        resultType: "input_required",
        requestState: String(result.requestState ?? "state"),
      }),
    });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("only requestState");
  });

  it("is not applicable when the server advertises no tools", async () => {
    const { check, calls } = await run({ noTools: true });
    expect(verdict(check)).toBe("not-applicable");
    expect(calls).toEqual([]);
  });

  it("W1: could not run behind a login wall", async () => {
    const { check } = await run({ status: 401 });
    expect(verdict(check)).toBe("could-not-run");
  });

  it("could not run, not failed, when tools/call times out", async () => {
    const { check } = await run({ hang: "tools/call", checkTimeout: 300 });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details).toMatchObject({ timeoutMs: 300 });
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
    "is not applicable on %s",
    async (protocolVersion) => {
      const { check, calls } = await run({ protocolVersion });
      expect(verdict(check)).toBe("not-applicable");
      expect(calls).toEqual([]);
    }
  );

  it("ends without a grade when the run is cancelled after a request was seen", async () => {
    const controller = new AbortController();
    const sent = {
      status: 200,
      sse: [{ terminated: true, data: JSON.stringify(ELICIT), json: ELICIT }],
    } as unknown as RawHttpResult;
    const grading = runServerRequestsUseMrtrCheck(
      {
        id: ID,
        category: "protocol",
        title: "S501",
        description: "S501",
      } as Parameters<typeof runServerRequestsUseMrtrCheck>[0],
      Date.now(),
      {
        probe: PROBE,
        capabilities: { tools: {} },
        signal: controller.signal,
        seen: [sent],
        send: async () => {
          controller.abort();
          throw new DOMException("This operation was aborted", "AbortError");
        },
        badArgs: async () => undefined,
      }
    );
    await expect(grading).rejects.toThrow(/abort/i);
  });
});
