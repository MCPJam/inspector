import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
} from "../../src/mcp-conformance/index.js";

const ID: MCPCheckId = "progress-only-while-in-progress";
const VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;
type Version = (typeof VERSIONS)[number];
type Frame =
  | "progress"
  | "custom-progress"
  | "answer"
  | "error"
  | "tool-error"
  | "foreign-progress"
  | "foreign-answer"
  | "partial";

function sse(body: BodyInit) {
  return new Response(body, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function run(
  version: Version,
  frames:
    | (Frame | Frame[])[]
    | { jsonBatch: Frame[] }
    | "login"
    | "refused"
    | "polled"
    | "polled-error"
    | "polled-foreign-answer"
    | "polled-string-id"
    | "json-batch"
    | "slow"
    | "wait-too-long"
    | "null-id-refusal",
  checkTimeout?: number,
  ownProbe?: { toolName: string } | null
) {
  const calls: Array<{ headers: Headers; params: Record<string, unknown> }> =
    [];
  const methods: string[] = [];
  let gets = 0;
  let callBack: Response | undefined;
  const modern = version === "2026-07-28";
  const complete = (result: Record<string, unknown>) =>
    modern
      ? { resultType: "complete", ttlMs: 0, cacheScope: "public", ...result }
      : result;
  const run = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: version,
    checkIds: [ID],
    readinessIds: [],
    progressProbe: { toolName: "work" },
    ...(ownProbe === undefined
      ? {}
      : { progressOnlyWhileInProgressProbe: ownProbe }),
    __suppressTelemetry: true,
    ...(checkTimeout === undefined ? {} : { checkTimeout }),
    fetchFn: async (_input, init) => {
      if (init?.method === "GET") gets += 1;
      if (
        init?.method === "GET" &&
        new Headers(init.headers).get("last-event-id") === "progress-1" &&
        callBack
      ) {
        return callBack;
      }
      if (init?.method !== "POST")
        return new Response(null, {
          status: init?.method === "DELETE" ? 200 : 405,
        });
      const { id, method, params } = JSON.parse(String(init.body));
      methods.push(method);
      if (frames === "login") return new Response("Sign in", { status: 401 });
      if (id === undefined) return new Response(null, { status: 202 });
      const reply = (result: Record<string, unknown>) => ({
        jsonrpc: "2.0",
        id,
        result: complete(result),
      });
      const capabilities = { tools: {} };
      switch (method) {
        case "initialize":
          return Response.json(
            reply({
              protocolVersion: version,
              capabilities,
              serverInfo: { name: "progress-fixture", version: "1.0.0" },
            }),
            { headers: { "mcp-session-id": "session-1" } }
          );
        case "server/discover":
          return Response.json(
            reply({ supportedVersions: [version], capabilities })
          );
        case "tools/list":
          return Response.json(
            reply({
              tools: [{ name: "work", inputSchema: { type: "object" } }],
            })
          );
        case "tools/call": {
          calls.push({ headers: new Headers(init.headers), params });
          const answer = reply({ content: [{ type: "text", text: "Done" }] });
          if (frames === "json-batch")
            return Response.json([
              { ...answer, id: "another request" },
              answer,
            ]);
          if (frames === "null-id-refusal") {
            return Response.json(
              {
                jsonrpc: "2.0",
                id: null,
                error: { code: -32600, message: "Bad session" },
              },
              { status: 400 }
            );
          }
          if (frames === "wait-too-long")
            return sse("id: progress-1\nretry: 600000\ndata: \n\n");
          if (frames === "slow") {
            // One progress event with an ID, then the stream stays open past the check's deadline.
            const first = `id: progress-1\nretry: 0\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              method: "notifications/progress",
              params: {
                progressToken: params._meta.progressToken,
                progress: 1,
              },
            })}\n\n`;
            const signal = init.signal;
            return sse(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode(first));
                  signal?.addEventListener("abort", () =>
                    controller.error(signal?.reason)
                  );
                },
              })
            );
          }
          if (frames === "refused") {
            return Response.json(
              {
                jsonrpc: "2.0",
                id,
                error: { code: -32020, message: "Header mismatch" },
              },
              { status: 400 }
            );
          }
          if (frames === "polled-error") {
            const error = {
              jsonrpc: "2.0",
              id,
              error: { code: -32000, message: "Work failed" },
            };
            const foreignAnswer = { ...answer, id: "another request" };
            callBack = sse(
              `data: ${JSON.stringify(error)}\n\ndata: ${JSON.stringify(foreignAnswer)}\n\n`
            );
            return sse("id: progress-1\nretry: 0\ndata: \n\n");
          }
          if (
            frames === "polled" ||
            frames === "polled-foreign-answer" ||
            frames === "polled-string-id"
          ) {
            const progressEvent = (progress: number) =>
              `data: ${JSON.stringify({
                jsonrpc: "2.0",
                method: "notifications/progress",
                params: { progressToken: params._meta.progressToken, progress },
              })}\n\n`;
            const encoder = new TextEncoder();
            const chunks = [
              `data: ${JSON.stringify(answer)}\n\n`,
              progressEvent(2),
            ];
            callBack = sse(
              new ReadableStream<Uint8Array>({
                pull(controller) {
                  const chunk = chunks.shift();
                  if (chunk === undefined) controller.close();
                  else controller.enqueue(encoder.encode(chunk));
                },
              })
            );
            const unrelated =
              frames === "polled"
                ? ""
                : `data: ${JSON.stringify({
                    ...answer,
                    id:
                      frames === "polled-string-id"
                        ? String(id)
                        : "another request",
                  })}\n\n`;
            return sse(
              `id: progress-1\nretry: 0\n${progressEvent(1)}${unrelated}`
            );
          }
          let progress = 0;
          const message = (frame: Frame) => {
            switch (frame) {
              case "answer":
                return answer;
              case "foreign-answer":
                return { ...answer, id: "another request" };
              case "error":
                return {
                  jsonrpc: "2.0",
                  id,
                  error: { code: -32000, message: "Work failed" },
                };
              case "tool-error":
                return reply({
                  isError: true,
                  content: [{ type: "text", text: "Work failed" }],
                });
              case "partial":
                return undefined;
              case "progress":
              case "custom-progress":
              case "foreign-progress":
                return {
                  jsonrpc: "2.0",
                  method: "notifications/progress",
                  params: {
                    progressToken:
                      frame === "foreign-progress"
                        ? "foreign"
                        : params._meta.progressToken,
                    progress: ++progress,
                  },
                };
            }
          };
          if (!Array.isArray(frames))
            return Response.json(frames.jsonBatch.map(message));
          if (!frames.length) return Response.json(answer);
          const events = frames.map((frame) =>
            Array.isArray(frame) ? frame.map(message) : message(frame)
          );
          return sse(
            events
              .map((event, index) =>
                event === undefined
                  ? 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/prog'
                  : `event: ${frames[index] === "custom-progress" ? "custom" : "message"}\ndata: ${JSON.stringify(event)}\n\n`
              )
              .join("")
          );
        }
        default:
          return Response.json({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: "Method not found" },
          });
      }
    },
  }).run();
  return {
    check: run.checks.find(({ id }) => id === ID),
    calls,
    methods,
    gets,
  };
}

describe.each(VERSIONS)("audit-23b progress ordering (%s)", (version) => {
  it("P1: passes progress for the request before its answer", async () => {
    const { check, calls, methods } = await run(version, [
      "progress",
      "progress",
      "answer",
    ]);
    expect(check?.status).toBe("passed");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.params).toMatchObject({
      name: "work",
      _meta: { progressToken: expect.any(String) },
    });
    expect(calls[0]?.headers.get("mcp-protocol-version")).toBe(version);
    if (version === "2026-07-28") {
      expect(calls[0]?.headers.get("mcp-method")).toBe("tools/call");
      expect(calls[0]?.headers.get("mcp-name")).toBe("work");
      expect(methods.indexOf("server/discover")).toBeLessThan(
        methods.indexOf("tools/call")
      );
    } else {
      expect(calls[0]?.headers.get("mcp-session-id")).toBe("session-1");
      expect(methods.lastIndexOf("notifications/initialized")).toBeLessThan(
        methods.indexOf("tools/call")
      );
    }
  });

  it("calls its own tool, not the shared progress tool", async () => {
    const { check, calls } = await run(
      version,
      ["progress", "answer"],
      undefined,
      { toolName: "own" }
    );
    expect(check?.status).toBe("passed");
    expect(calls.map((call) => call.params.name)).toEqual(["own"]);
  });

  it("is a gray setup gap when its own tool is Not set, even with a shared tool", async () => {
    const { check, calls } = await run(
      version,
      ["progress", "answer"],
      undefined,
      null
    );
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "progressProbe" },
    });
    expect(calls).toHaveLength(0);
  });

  it("F1: fails progress for the same token after the answer", async () => {
    const { check, calls } = await run(version, [
      "progress",
      "answer",
      "progress",
    ]);
    expect(check?.status).toBe("failed");
    expect(check?.error?.message).toContain(
      "sent 1 progress notification after answering tools/call work"
    );
    expect(calls).toHaveLength(1);
  });

  it("S1: skips a tool that completes without reporting progress", async () => {
    const { check, calls } = await run(version, []);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
    expect(calls).toHaveLength(1);
  });

  it("W1: treats a login wall as a gray setup gap", async () => {
    const { check, calls } = await run(version, "login");
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { missingInput: "login" },
      error: { message: expect.stringMatching(/authoriz|login|sign in/i) },
    });
    expect(calls).toHaveLength(0);
  });
});

it("fails late progress even after the first and only answer is an error", async () => {
  const { check } = await run("2026-07-28", ["error", "progress"]);
  expect(check?.status).toBe("failed");
});

it("reports a matching tool error without progress as could not run", async () => {
  const { check } = await run("2026-07-28", ["tool-error"]);
  expect(check).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
    details: { toolError: true },
    error: { message: expect.stringContaining("reported a tool error") },
  });
});

it("fails when late progress arrives in a separate resumed chunk after the answer", async () => {
  const { check, calls } = await run("2025-11-25", "polled");
  expect(check).toMatchObject({
    status: "failed",
    details: { beforeAnswer: 1, afterAnswer: 1 },
  });
  expect(calls).toHaveLength(1);
});

it.each(["polled-foreign-answer", "polled-string-id"] as const)(
  "resumes despite an unrelated response on the initial stream (%s)",
  async (scenario) => {
    const { check, calls } = await run("2025-11-25", scenario);
    expect(check).toMatchObject({
      status: "failed",
      details: { beforeAnswer: 1, afterAnswer: 1 },
    });
    expect(calls).toHaveLength(1);
  }
);

it("ignores a custom SSE event containing late progress", async () => {
  const { check } = await run("2026-07-28", [
    "progress",
    "answer",
    "custom-progress",
  ]);
  expect(check).toMatchObject({
    status: "passed",
    details: { beforeAnswer: 1, afterAnswer: 0 },
  });
});

it("recognizes a matching answer in a March 2025 application/json batch", async () => {
  const { check } = await run("2025-03-26", "json-batch");
  expect(check).toMatchObject({
    status: "skipped",
    skipReason: "not-applicable",
  });
});

it.each([
  ["progress", "answer"],
  ["answer", "progress"],
] as const)(
  "cannot order a March 2025 JSON batch with %s then %s",
  async (first, second) => {
    const { check } = await run("2025-03-26", { jsonBatch: [first, second] });
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { beforeAnswer: 0, afterAnswer: 0, unorderedProgress: 1 },
      error: { message: expect.stringContaining("one JSON batch") },
    });
  }
);

it("skips a March 2025 JSON batch with progress for only a foreign token", async () => {
  const { check } = await run("2025-03-26", {
    jsonBatch: ["answer", "foreign-progress"],
  });
  expect(check).toMatchObject({
    status: "skipped",
    skipReason: "not-applicable",
  });
});

it("reports the matching error in a March 2025 JSON batch without selected-token progress", async () => {
  const { check } = await run("2025-03-26", {
    jsonBatch: ["foreign-answer", "error", "foreign-progress"],
  });
  expect(check).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
    error: { message: expect.stringContaining("-32000 (Work failed)") },
  });
});

it("recognizes a batched answer and progress on March 2025 SSE", async () => {
  const { check } = await run("2025-03-26", [
    ["progress", "progress"],
    ["answer"],
    "progress",
  ]);
  expect(check).toMatchObject({
    status: "failed",
    details: { beforeAnswer: 2, afterAnswer: 1 },
  });
});

it.each([
  ["progress", "answer"],
  ["answer", "progress"],
] as const)(
  "cannot order a March 2025 SSE frame with %s then %s",
  async (first, second) => {
    const { check } = await run("2025-03-26", ["progress", [first, second]]);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: { beforeAnswer: 1, afterAnswer: 0, unorderedProgress: 1 },
      error: { message: expect.stringContaining("one JSON batch") },
    });
  }
);

it("fails when a later March 2025 SSE frame proves progress continued after a batched answer", async () => {
  const { check } = await run("2025-03-26", [
    ["answer", "progress"],
    "progress",
  ]);
  expect(check).toMatchObject({
    status: "failed",
    details: { beforeAnswer: 0, afterAnswer: 1 },
  });
});

it("reports the matching error rather than a foreign success on a resumed stream", async () => {
  const { check } = await run("2025-11-25", "polled-error");
  expect(check).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
    error: { message: expect.stringContaining("-32000 (Work failed)") },
  });
});

it("skips a successful March 2025 batched answer with no progress", async () => {
  const { check } = await run("2025-03-26", [["answer"]]);
  expect(check).toMatchObject({
    status: "skipped",
    skipReason: "not-applicable",
  });
});

it("cannot judge ordering when the stream ends mid-event after the answer", async () => {
  const { check } = await run("2026-07-28", ["progress", "answer", "partial"]);
  expect(check).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
    details: { beforeAnswer: 1, afterAnswer: 0 },
    error: {
      message: expect.stringContaining(
        "response stream could not be read to the end"
      ),
    },
  });
});

it("does not treat a response for a different request as completion", async () => {
  const { check } = await run("2025-11-25", [
    "foreign-answer",
    "progress",
    "answer",
  ]);
  expect(check?.status).toBe("passed");
});

it("leaves a foreign token to the active-request token check", async () => {
  const { check } = await run("2026-07-28", [
    "progress",
    "answer",
    "foreign-progress",
  ]);
  expect(check?.status).toBe("passed");
});

it("cannot judge ordering without a matching answer", async () => {
  const { check } = await run("2026-07-28", ["foreign-answer", "progress"]);
  expect(check).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
    error: {
      message: expect.stringContaining(
        "no JSON-RPC response for its request ID"
      ),
    },
  });
});

it("does not retry the modern tool call after a header refusal", async () => {
  const { check, calls } = await run("2026-07-28", "refused");
  expect(check).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
  });
  expect(calls).toHaveLength(1);
});

it.each(["2025-11-25", "2026-07-28"] as const)(
  "reports a call the check's deadline cut off as timed out, without calling back (%s)",
  async (version) => {
    const { check, calls, gets } = await run(version, "slow", 250);
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      details: {
        beforeAnswer: 1,
        afterAnswer: 0,
        timedOut: true,
        timeoutMs: 250,
      },
      error: { message: expect.stringContaining("did not answer within") },
    });
    expect(calls).toHaveLength(1);
    expect(gets).toBe(0);
  }
);

it("says how long the server asked to wait when the call-back does not fit the check's time", async () => {
  const { check, calls, gets } = await run("2025-11-25", "wait-too-long");
  expect(check).toMatchObject({
    status: "skipped",
    skipReason: "could-not-run",
    error: {
      message: expect.stringContaining(
        "asked to be called back after 600000 ms"
      ),
    },
  });
  expect(calls).toHaveLength(1);
  expect(gets).toBe(0);
});

it.each(["2025-11-25", "2026-07-28"] as const)(
  "reports a refusal without the request ID as the server's own error (%s)",
  async (version) => {
    const { check, calls } = await run(version, "null-id-refusal");
    expect(check).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
      error: { message: expect.stringContaining("-32600 (Bad session)") },
    });
    expect(calls).toHaveLength(1);
  }
);
