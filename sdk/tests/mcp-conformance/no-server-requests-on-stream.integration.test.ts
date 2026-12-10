/**
 * S233 (`modern-no-server-requests-on-stream`), 2026-07-28
 * basic/transports/streamable-http.mdx, Receiving Messages: "The server
 * **MUST NOT** send independent JSON-RPC _requests_ on this stream." It may
 * send notifications before the final response.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import { withRecordedServerRequestsOnStream } from "../../src/mcp-conformance/checks/server-requests-on-stream.js";
import {
  couldNotRunResult,
  notApplicableResult,
  passedResult,
} from "../../src/mcp-conformance/checks/helpers.js";
import { isAuthorizationRequiredCheck } from "../../src/conformance-authorization.js";
import { missingInputMessage } from "../../src/conformance-input.js";
import { LOGIN_NEEDED_MESSAGE } from "../../src/conformance-login.js";
import { WireObservationRecorder } from "../../src/mcp-conformance/wire-observations.js";
import { PROTOCOL_CHECK_INTRUSIVENESS } from "../../src/server-features/check-intrusiveness.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const ID: MCPCheckId = "modern-no-server-requests-on-stream";
const VERSION = "2026-07-28";

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

type Json = Record<string, unknown>;

interface Sent {
  method: string;
  accept: string | null;
}

const PROGRESS = {
  jsonrpc: "2.0",
  method: "notifications/message",
  params: { level: "info", data: "Working on it" },
};
const ELICIT = {
  jsonrpc: "2.0",
  id: "srv-1",
  method: "elicitation/create",
  params: {
    message: "Which name?",
    requestedSchema: { type: "object", properties: {} },
  },
};

const event = (message: unknown) =>
  `event: message\ndata: ${JSON.stringify(message)}\n\n`;

/**
 * Run S233 (and `others`) against the dual-era fixture. `stream` turns the
 * answers to these methods into SSE streams; `before` is what each stream
 * carries ahead of the answer, and `noAnswer` drops the answer itself.
 */
async function run(
  options: {
    stream?: string[];
    before?: Record<string, unknown[]>;
    noAnswer?: string[];
    /** Keep these streams open after `before`, as a server awaiting a reply does. */
    holdOpen?: string[];
    /** Hold only the first of these streams open; answer later calls with JSON. */
    holdOpenOnce?: string[];
    /** Answer these methods under an id the client never sent. */
    wrongId?: string[];
    /** Send `before` on these methods' streams, then break the stream. */
    breakAfter?: string[];
    /** Merged into the capabilities `server/discover` advertises. */
    capabilities?: Json;
    /** End every line of these methods' streams with a bare CR. */
    crOnly?: string[];
    status?: number;
    hang?: string;
    checkTimeout?: number;
    protocolVersion?: string;
    others?: MCPCheckId[];
  } = {}
): Promise<{ check: MCPCheckResult; sent: Sent[]; checks: MCPCheckResult[] }> {
  const handler = createFixtureHandler();
  const sent: Sent[] = [];
  const heldOnce = new Set<string>();
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? VERSION,
    checkIds: [ID, ...(options.others ?? [])],
    readinessIds: [],
    checkTimeout: options.checkTimeout ?? 5_000,
    fetchFn: async (input, init) => {
      const request = new Request(input, init);
      const method = request.headers.get("Mcp-Method") ?? "";
      sent.push({ method, accept: request.headers.get("accept") });
      if (options.status) {
        return new Response("<html>Sign in</html>", {
          status: options.status,
          headers: { "content-type": "text/html" },
        });
      }
      if (method === options.hang) {
        return new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          const abort = () => reject(signal?.reason ?? new Error("aborted"));
          if (signal?.aborted) abort();
          signal?.addEventListener("abort", abort);
        });
      }
      if (options.breakAfter?.includes(method)) {
        const frames = (options.before?.[method] ?? []).map(event).join("");
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(frames));
            setTimeout(
              () => controller.error(new Error("connection reset")),
              20
            );
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      let response = await handler.fetch(request);
      if (method === "server/discover" && options.capabilities) {
        const answer = (await response.json()) as Json;
        const result = answer.result as Json;
        result.capabilities = {
          ...(result.capabilities as Json),
          ...options.capabilities,
        };
        response = Response.json(answer, { status: response.status });
      }
      if (!options.stream?.includes(method)) return response;
      const holdOnce = options.holdOpenOnce?.includes(method);
      if (holdOnce && heldOnce.has(method)) return response;
      if (holdOnce) heldOnce.add(method);
      const answer = (await response.json()) as Json;
      if (options.wrongId?.includes(method)) answer.id = "not-the-request";
      if (holdOnce || options.holdOpen?.includes(method)) {
        const frames = (options.before?.[method] ?? []).map(event).join("");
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
        return new Response(body, {
          status: response.status,
          headers: { "content-type": "text/event-stream" },
        });
      }
      const lines = [
        ...(options.before?.[method] ?? []).map(event),
        ...(options.noAnswer?.includes(method) ? [] : [event(answer)]),
      ].join("");
      const body = options.crOnly?.includes(method)
        ? lines.replace(/\n/g, "\r")
        : lines;
      return new Response(body, {
        status: response.status,
        headers: { "content-type": "text/event-stream" },
      });
    },
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`check ${ID} not found`);
  return { check, sent, checks: result.checks };
}

describe("S233: no independent server requests on an SSE answer stream", () => {
  it("P1: passes an SSE answer that carries a notification and the final response", async () => {
    const { check, sent } = await run({
      stream: ["server/discover"],
      before: { "server/discover": [PROGRESS] },
    });
    expect([verdict(check), check.error?.message]).toEqual([
      "passed",
      undefined,
    ]);
    expect(check.details).toMatchObject({
      sseAnswersSeen: 1,
      serverRequests: [],
    });
    const discovers = sent.filter(
      (entry) => entry.method === "server/discover"
    );
    expect(discovers).toHaveLength(1);
    expect(discovers[0]!.accept).toContain("text/event-stream");
    expect(discovers[0]!.accept).toContain("application/json");
  });

  it("F1: fails an elicitation/create request sent before the answer", async () => {
    const { check } = await run({
      stream: ["server/discover"],
      before: { "server/discover": [PROGRESS, ELICIT] },
    });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toBe(
      "The server sent 1 JSON-RPC request (elicitation/create) on the SSE stream answering server/discover. A 2026-07-28 server may send only notifications and the final response on an SSE answer stream; it asks the client for input inside an input_required result instead."
    );
    expect(check.details?.serverRequests).toEqual([
      {
        method: "elicitation/create",
        id: "srv-1",
        answering: "server/discover",
      },
    ]);
  });

  it("fails a request on another check's SSE answer the run recorded", async () => {
    const { check } = await run({
      stream: ["server/discover", "tools/list"],
      before: { "tools/list": [ELICIT] },
      others: ["modern-result-type-present"],
    });
    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      "(elicitation/create) on the SSE stream answering tools/list"
    );
    expect(check.details?.serverRequests).toEqual([
      { method: "elicitation/create", id: "srv-1", answering: "tools/list" },
    ]);
  });

  it("turns a JSON-only skip into a pass when another SSE answer was clean", async () => {
    const { check } = await run({
      stream: ["tools/list"],
      before: { "tools/list": [PROGRESS] },
      others: ["modern-result-type-present"],
    });
    expect(verdict(check)).toBe("passed");
    expect(check.details).toMatchObject({
      sseAnswersSeen: 1,
      serverRequests: [],
    });
  });

  it("S1: skips a server that answers with JSON, not SSE", async () => {
    const { check } = await run();
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toBe(
      "The server answered with JSON, not an SSE stream, so there was no stream to check for server requests"
    );
  });

  it.each(["2025-03-26", "2025-06-18", "2025-11-25"])(
    "S1: skips a %s run, where servers could send requests on SSE streams",
    async (protocolVersion) => {
      const { check, sent } = await run({ protocolVersion });
      expect(verdict(check)).toBe("not-applicable");
      expect(sent.some((entry) => entry.method === "server/discover")).toBe(
        false
      );
    }
  );

  it("W1: does not grade a login wall", async () => {
    const { check } = await run({ status: 401 });
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
    // A login wall is the gray setup gap, not a Warning.
    expect(isAuthorizationRequiredCheck(check)).toBe(true);
    expect(missingInputMessage(check)).toBe(LOGIN_NEEDED_MESSAGE);
  });

  it("could not run when a gateway answers in front of the server", async () => {
    const { check } = await run({ status: 502 });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toBe(
      "server/discover returned HTTP 502 with no JSON-RPC error body, so something in front of the server answered and no MCP-layer response was observed to judge"
    );
  });

  it("could not run when the stream ends before its answer", async () => {
    const { check } = await run({
      stream: ["server/discover"],
      before: { "server/discover": [PROGRESS] },
      noAnswer: ["server/discover"],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toBe(
      "The SSE stream answering server/discover ended before its final response, so the rest of the stream could not be checked"
    );
  });

  it("still fails a request on a stream that ends before its answer", async () => {
    const { check } = await run({
      stream: ["server/discover"],
      before: { "server/discover": [ELICIT] },
      noAnswer: ["server/discover"],
    });
    expect(verdict(check)).toBe("failed");
  });

  it("fails a request on a stream held open awaiting the client's reply", async () => {
    const { check } = await run({
      stream: ["server/discover"],
      before: { "server/discover": [PROGRESS, ELICIT] },
      holdOpen: ["server/discover"],
      checkTimeout: 300,
    });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.serverRequests).toEqual([
      {
        method: "elicitation/create",
        id: "srv-1",
        answering: "server/discover",
      },
    ]);
  });

  it("fails a request seen only on a first stream held open, when the server later answers JSON", async () => {
    const { check } = await run({
      stream: ["server/discover"],
      before: { "server/discover": [ELICIT] },
      holdOpenOnce: ["server/discover"],
      checkTimeout: 300,
    });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.serverRequests).toEqual([
      {
        method: "elicitation/create",
        id: "srv-1",
        answering: "server/discover",
      },
    ]);
  });

  it("fails a request on another check's SSE answer held open awaiting the reply", async () => {
    const { check } = await run({
      stream: ["tools/list"],
      before: { "tools/list": [ELICIT] },
      holdOpen: ["tools/list"],
      others: ["modern-result-type-present"],
      checkTimeout: 300,
    });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.serverRequests).toEqual([
      { method: "elicitation/create", id: "srv-1", answering: "tools/list" },
    ]);
  });

  it("fails a request on the official client's SSE answer to tools/list", async () => {
    const { check } = await run({
      stream: ["tools/list"],
      before: { "tools/list": [ELICIT] },
      others: ["tools-list"],
    });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.serverRequests).toEqual([
      { method: "elicitation/create", id: "srv-1", answering: "tools/list" },
    ]);
  });

  it("fails a request on an SSE answer whose lines end with a bare CR", async () => {
    const { check } = await run({
      stream: ["server/discover", "tools/list"],
      crOnly: ["tools/list"],
      before: { "tools/list": [ELICIT] },
      others: ["tools-list"],
      checkTimeout: 1_500,
    });
    expect(verdict(check)).toBe("failed");
    expect(check.details?.serverRequests).toEqual([
      { method: "elicitation/create", id: "srv-1", answering: "tools/list" },
    ]);
  }, 15_000);

  it("leaves a request on the subscriptions/listen stream to S493", async () => {
    const { check, checks } = await run({
      capabilities: { tools: { listChanged: true } },
      breakAfter: ["subscriptions/listen"],
      before: { "subscriptions/listen": [ELICIT] },
      others: ["modern-no-requests-on-listen-stream"],
    });
    // One request costs one point: S493 owns the listen stream.
    expect(verdict(check)).not.toBe("failed");
    expect(check.details?.serverRequests ?? []).toEqual([]);
    const listen = checks.find(
      (entry) => entry.id === "modern-no-requests-on-listen-stream"
    );
    expect(listen?.status).toBe("failed");
    expect(listen?.details?.serverRequests).toEqual([
      {
        method: "elicitation/create",
        id: "srv-1",
        answering: "subscriptions/listen",
      },
    ]);
  });

  it("could not run when another SSE answer closes before any frame", async () => {
    const { check } = await run({
      stream: ["tools/list"],
      noAnswer: ["tools/list"],
      others: ["modern-result-type-present"],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toBe(
      "The SSE stream answering tools/list ended before its final response, so no complete SSE answer could be checked for server requests"
    );
  });

  it("could not run when the stream answers under another request's id", async () => {
    const { check } = await run({
      stream: ["server/discover"],
      before: { "server/discover": [PROGRESS] },
      wrongId: ["server/discover"],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toBe(
      "The SSE stream answering server/discover ended before its final response, so the rest of the stream could not be checked"
    );
  });

  it("could not run (Warning) when server/discover times out", async () => {
    const { check } = await run({ hang: "server/discover", checkTimeout: 300 });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.serverRequests).toBeUndefined();
  });

  it("is read-only", () => {
    expect(PROTOCOL_CHECK_INTRUSIVENESS[ID]).toBe("read-only");
  });
});

describe("withRecordedServerRequestsOnStream", () => {
  const meta = {
    id: ID,
    category: "protocol" as const,
    title: "t",
    description: "d",
  };
  const own = passedResult(meta, 1, { sseAnswersSeen: 0, serverRequests: [] });

  function record(
    version: string | undefined,
    messages: unknown[],
    method = "tools/list"
  ) {
    const recorder = new WireObservationRecorder();
    recorder.recordExchange({
      request: {
        method: "POST",
        url: "http://localhost/mcp",
        headers: version ? { "mcp-protocol-version": version } : {},
        bodyText: "",
        json: { jsonrpc: "2.0", id: 9, method },
      },
      response: {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "text/event-stream" },
        bodyText: "",
        sse: messages.map((json) => ({
          data: JSON.stringify(json),
          json,
          terminated: true,
        })),
      },
    } as never);
    return recorder.observations;
  }

  it("ignores a stream answering a 2025 request in a modern run", () => {
    const observations = record("2025-11-25", [ELICIT]);
    const [check] = withRecordedServerRequestsOnStream(
      [own],
      observations,
      VERSION
    );
    expect(check!.status).toBe("passed");
  });

  it("ignores a notification and a response on the stream", () => {
    const observations = record(VERSION, [
      PROGRESS,
      { jsonrpc: "2.0", id: 9, result: {} },
    ]);
    const [check] = withRecordedServerRequestsOnStream(
      [own],
      observations,
      VERSION
    );
    expect(check!.status).toBe("passed");
    expect(check!.details).toMatchObject({
      sseAnswersSeen: 1,
      serverRequests: [],
    });
  });

  function listen(messages: unknown[]) {
    const recorder = new WireObservationRecorder();
    recorder.recordStreamMessages(messages, {
      origin: "subscriptions/listen stream",
      requestMethod: "subscriptions/listen",
      requestId: 9,
      sseStream: {
        requestMethod: "subscriptions/listen",
        protocolVersion: VERSION,
      },
    });
    return recorder.observations;
  }

  it("leaves a request on the subscriptions/listen stream to S493", () => {
    const [check] = withRecordedServerRequestsOnStream(
      [own],
      listen([ELICIT]),
      VERSION
    );
    expect(check).toBe(own);
  });

  it("keeps the JSON-only skip when only the listen stream was SSE", () => {
    const skipped = notApplicableResult(meta, "json", {
      sseAnswersSeen: 0,
      serverRequests: [],
    });
    const [check] = withRecordedServerRequestsOnStream(
      [skipped],
      listen([{ jsonrpc: "2.0", id: 9, result: {} }]),
      VERSION
    );
    expect(check).toBe(skipped);
  });

  const jsonOnly = notApplicableResult(meta, "json", {
    sseAnswersSeen: 0,
    serverRequests: [],
  });

  it.each([
    [
      "a gateway answer",
      couldNotRunResult(meta, "gateway", { httpStatus: 502 }),
    ],
    ["a timeout", couldNotRunResult(meta, "timed out")],
  ])("fails a recorded request when discover got %s", (_, ownResult) => {
    const observations = record(VERSION, [
      ELICIT,
      { jsonrpc: "2.0", id: 9, result: {} },
    ]);
    const [check] = withRecordedServerRequestsOnStream(
      [ownResult],
      observations,
      VERSION
    );
    expect(check!.status).toBe("failed");
    expect(check!.details).toEqual({
      sseAnswersSeen: 1,
      serverRequests: [
        {
          method: "elicitation/create",
          id: ELICIT.id,
          answering: "tools/list",
        },
      ],
    });
  });

  it("keeps discover's could-not-run when the recorded streams were clean", () => {
    const ownResult = couldNotRunResult(meta, "timed out");
    const observations = record(VERSION, [
      PROGRESS,
      { jsonrpc: "2.0", id: 9, result: {} },
    ]);
    const [check] = withRecordedServerRequestsOnStream(
      [ownResult],
      observations,
      VERSION
    );
    expect(check).toBe(ownResult);
  });

  it.each([
    [
      "answers under another request's id",
      [PROGRESS, { jsonrpc: "2.0", id: "other", result: {} }],
    ],
    ["ends before its answer", [PROGRESS]],
  ])("could not run when the only SSE answer %s", (_, messages) => {
    const [check] = withRecordedServerRequestsOnStream(
      [jsonOnly],
      record(VERSION, messages),
      VERSION
    );
    expect(verdict(check!)).toBe("could-not-run");
    expect(check!.error?.message).toBe(
      "The SSE stream answering tools/list ended before its final response, so no complete SSE answer could be checked for server requests"
    );
  });

  it("could not run when the only SSE answer carried no frame", () => {
    const recorder = new WireObservationRecorder();
    recorder.recordExchange({
      request: {
        method: "POST",
        url: "http://localhost/mcp",
        headers: { "mcp-protocol-version": VERSION },
        bodyText: "",
        json: { jsonrpc: "2.0", id: 9, method: "tools/list" },
      },
      response: {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "text/event-stream" },
        bodyText: "",
        sse: [],
      },
    } as never);
    const [check] = withRecordedServerRequestsOnStream(
      [jsonOnly],
      recorder.observations,
      VERSION,
      recorder.sseStreams
    );
    expect(verdict(check!)).toBe("could-not-run");
  });

  it("leaves a check it did not grade alone", () => {
    const other = passedResult(meta, 1, {});
    const observations = record(VERSION, [ELICIT]);
    expect(
      withRecordedServerRequestsOnStream([other], observations, VERSION)
    ).toEqual([other]);
  });
});
