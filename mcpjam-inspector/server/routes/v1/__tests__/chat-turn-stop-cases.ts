import { checkProperty, type Property } from "@mcpjam/testing/property";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, vi, type Mock } from "vitest";
import { itWithClock } from "../../../../client/src/test/clock.js";
import * as config from "../../../config.js";
import { requestLogContextMiddleware } from "../../../middleware/request-log-context.js";
import chatSessions from "../chat-sessions.js";
import { v1OnError } from "../envelope.js";

type Row = Record<string, unknown>;
type Advance = (ms: number) => Promise<void>;
const route = "/api/v1/chat-sessions/messages";
const marker = "private-turn.invalid";

function setup() {
  beforeEach(() => {
    vi.spyOn(config, "HOSTED_MODE", "get").mockReturnValue(true);
    vi.stubEnv("AXIOM_TOKEN", "fixture");
    vi.stubEnv("DO_NOT_TRACK", "0");
    vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
    vi.stubEnv("ENVIRONMENT", "prod");
    vi.stubEnv("NODE_ENV", "production");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });
}

async function request(
  rows: Row[],
  body: Row,
  signal: AbortSignal,
  timeout?: number,
) {
  rows.length = 0;
  const app = new Hono();
  app.onError(v1OnError);
  app.use("/api/*", requestLogContextMiddleware);
  app.route("/api/v1", chatSessions);
  const response = await app.request(route, {
    method: "POST",
    body: JSON.stringify({ ...body, message: marker, idempotencyKey: marker }),
    headers: {
      "content-type": "application/json",
      "x-chat-stop-source": marker,
    },
    signal,
  });
  const answer = await response.json();
  expect(response.status, JSON.stringify(answer)).toBe(timeout ? 504 : 200);
  if (timeout)
    expect(answer).toMatchObject({
      code: "TIMEOUT",
      message: `The turn exceeded the ${timeout / 1000}s limit.`,
      details: { reason: "TURN_TIMEOUT" },
    });
  expect(JSON.stringify(answer)).not.toContain("chatStop");
  const terminal = rows.filter(
    (row) =>
      row.event === "http.request.failed" ||
      row.event === "http.request.completed",
  );
  expect(terminal).toHaveLength(1);
  expect(terminal[0]).toMatchObject({
    route,
    method: "POST",
    requestId: response.headers.get("x-request-id"),
    trace_id: expect.stringMatching(/^[a-f0-9]{32}$/),
    statusCode: response.status,
    ...(timeout ? { errorCode: "TIMEOUT" } : {}),
  });
  expect(terminal[0]).not.toHaveProperty("origin");
  expect(JSON.stringify(rows)).not.toContain(marker);
  return Object.fromEntries(
    Object.entries(terminal[0]).filter(([key]) => key.startsWith("chat")),
  );
}

function delivered() {
  return {
    messages: [],
    assistantMessages: [
      { role: "assistant", content: [{ type: "text", text: "ok" }] },
    ],
    toolCalls: [],
    toolResults: [],
    turnTrace: { turnId: "turn_1", spans: [] },
    usage: { inputTokens: 1, outputTokens: 2 },
    finishReason: "stop",
    aborted: false,
  };
}

export function registerChatStopCases(f: {
  rows: Row[];
  engine: Mock;
  prepare: Mock;
  tools: Mock;
  runtime: Mock;
  connection: Mock;
  firstTurn: (overrides: Row) => Row;
  harness: () => Row;
}) {
  describe("chat stop evidence", () => {
    setup();
    const rule =
      (advance: Advance): Property =>
      async (draw) => {
        const stop = draw.pick([
          "caller-first",
          "deadline-first",
          "deadline",
          "caller",
          "success",
          "drain",
          "pre-aborted",
        ] as const);
        const phase =
          stop === "pre-aborted"
            ? "setup"
            : stop === "caller"
              ? draw.pick([
                  "connect",
                  "list_tools",
                  "prepare",
                  "engine",
                  "finalize",
                ])
              : "engine";
        const controller = new AbortController();
        const abort = () => controller.abort(new Error(marker));
        if (phase === "setup") abort();
        if (phase === "list_tools")
          f.tools.mockImplementationOnce(async () => {
            abort();
            return [];
          });
        if (phase === "connect")
          f.connection.mockImplementationOnce(async () => {
            abort();
            return {
              manager: {
                getTools: f.tools,
                disconnectAllServers: async () => {},
              },
            };
          });
        if (phase === "prepare")
          f.prepare.mockImplementationOnce(async () => {
            abort();
            return { allTools: {}, enhancedSystemPrompt: "system" };
          });
        if (phase === "finalize")
          f.runtime.mockResolvedValueOnce({
            runtime: { kind: "hosted", endpointPath: "/stream" },
            modelSource: "mcpjam",
            finalizeUsage: async () => abort(),
          });
        f.engine.mockImplementationOnce(
          async ({ abortSignal }: { abortSignal: AbortSignal }) => {
            if (stop === "caller" && phase === "engine") abort();
            if (stop === "caller-first") abort();
            if (
              stop === "deadline" ||
              stop.endsWith("first") ||
              stop === "drain"
            ) {
              await advance(89_999);
              expect(abortSignal.aborted).toBe(stop === "caller-first");
              await advance(1);
              expect(abortSignal.aborted).toBe(true);
              if (stop === "deadline-first") abort();
            }
            return { ...delivered(), backgroundDrainEnded: stop === "drain" };
          },
        );
        const body =
          stop === "drain"
            ? f.harness()
            : f.firstTurn({ serverIds: ["srv_1"] });
        const success = stop === "drain" || stop === "success";
        const evidence = await request(
          f.rows,
          body,
          controller.signal,
          success ? undefined : 90_000,
        );
        const source = stop.startsWith("deadline")
          ? "turn_deadline"
          : "request_aborted";
        expect(evidence).toEqual(
          success
            ? {}
            : {
                chatStopSource: source,
                chatStopPhase: phase,
                ...(phase === "setup" ? {} : { chatBudgetMs: 90_000 }),
              },
        );
        if (!success) draw.saw(source);
        draw.saw(stop);
      };
    itWithClock(
      "captures the first abort and its phase on the existing terminal",
      async ({ advance }) => {
        const result = await checkProperty(rule(advance), {
          everyCase: true,
          maxCases: 11,
        });
        expect(result.cases).toBe(11);
        expect(result.saw).toEqual({
          request_aborted: 7,
          turn_deadline: 2,
          "deadline-first": 1,
          "caller-first": 1,
          deadline: 1,
          caller: 5,
          "pre-aborted": 1,
          drain: 1,
          success: 1,
        });
      },
    );
  });
}

export function registerBrowserStop(
  rows: Row[],
  browser: () => Row,
  engine: Mock,
) {
  describe("chat stop evidence", () => {
    setup();
    itWithClock("uses the browser's actual wall timer", async ({ advance }) => {
      engine.mockImplementationOnce(
        async ({ abortSignal }: { abortSignal: AbortSignal }) => {
          await advance(149_999);
          expect(abortSignal.aborted).toBe(false);
          await advance(1);
          expect(abortSignal.aborted).toBe(true);
          return delivered();
        },
      );
      const evidence = await request(
        rows,
        browser(),
        new AbortController().signal,
        150_000,
      );
      expect(evidence).toEqual({
        chatStopSource: "turn_deadline",
        chatStopPhase: "engine",
        chatBudgetMs: 150_000,
      });
    });
  });
}
