import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { missingInputMessage } from "../../src/conformance-input.js";
import { LOGIN_NEEDED_MESSAGE } from "../../src/conformance-login.js";
import { scoreFromProtocolResult } from "../../src/conformance-score.js";
import { toNodeHandler } from "@modelcontextprotocol/node";
import type { McpHttpHandler } from "@modelcontextprotocol/server";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import { drainFrames } from "../../src/mcp-conformance/raw-capture.js";
import {
  createMisbehavingSubscriptionHandler,
  createSubscriptionFixtureHandler,
  SUBSCRIPTION_FIXTURE_CLOSE_AFTER_MS,
  SUBSCRIPTION_FIXTURE_SERVER_REQUEST_ID,
  SUBSCRIPTION_FIXTURE_UNREQUESTED_URI,
} from "../support/subscription-fixture.js";

const MODERN = "2026-07-28" as const;

const CLOSE_ADVICE = "readiness-subscription-graceful-close";
const NO_REQUESTS = "modern-no-requests-on-listen-stream";
const SUBSCRIPTION_CHECK_IDS = [
  "modern-subscription-ack-precedes-notifications",
  "modern-subscription-filter-and-tagging",
  NO_REQUESTS,
] as const satisfies readonly MCPCheckId[];

const closers: Array<() => Promise<void>> = [];

async function serve(handler: McpHttpHandler): Promise<string> {
  const httpServer = http.createServer(toNodeHandler(handler));
  await new Promise<void>((resolve) =>
    httpServer.listen(0, "127.0.0.1", resolve)
  );
  const { port } = httpServer.address() as AddressInfo;
  closers.push(async () => {
    await handler.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  });
  return `http://127.0.0.1:${port}/mcp`;
}

function byId(checks: MCPCheckResult[], id: MCPCheckId): MCPCheckResult {
  const found = checks.find((check) => check.id === id);
  if (!found) {
    throw new Error(`check ${id} not found in results`);
  }
  return found;
}

async function runSubscriptionChecks(
  serverUrl: string,
  protocolVersion: "2026-07-28" | "2025-11-25" = MODERN
) {
  return await new MCPConformanceTest({
    serverUrl,
    protocolVersion,
    checkIds: [...SUBSCRIPTION_CHECK_IDS],
    readinessIds: [CLOSE_ADVICE],
    checkTimeout: 10_000,
  }).run();
}

/**
 * A fetch that breaks the listen stream right after the first whole frame
 * whose message matches. The frame is passed on before the break.
 */
function breakListenStreamAfter(
  match: (message: Record<string, unknown>) => boolean
): typeof fetch {
  return async (url, init) => {
    const response = await fetch(url, init);
    const isListen =
      new Headers(init?.headers).get("Mcp-Method") === "subscriptions/listen";
    if (!isListen || !response.body) return response;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let forwardedMatch = false;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (forwardedMatch) {
          await reader.cancel();
          controller.error(new TypeError("terminated"));
          return;
        }
        const chunk = await reader.read();
        if (chunk.done) {
          controller.close();
          return;
        }
        controller.enqueue(chunk.value);
        const drained = drainFrames(
          buffer + decoder.decode(chunk.value, { stream: true })
        );
        buffer = drained.rest;
        forwardedMatch = drained.frames.some((frame) => {
          const message = frame.json;
          return (
            message !== null &&
            typeof message === "object" &&
            match(message as Record<string, unknown>)
          );
        });
      },
    });
    return new Response(body, {
      status: response.status,
      headers: response.headers,
    });
  };
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

describe("subscription checks against a conforming listen stream", () => {
  it("proves ack-before-notification and per-message tagging on a live stream", async () => {
    const serverUrl = await serve(createSubscriptionFixtureHandler());
    const result = await runSubscriptionChecks(serverUrl);

    const ack = byId(
      result.checks,
      "modern-subscription-ack-precedes-notifications"
    );
    expect([ack.id, ack.status]).toEqual([ack.id, "passed"]);
    // The acknowledgement is the FIRST frame, and real notifications followed.
    expect(ack.details).toMatchObject({ ackIndex: 0 });
    expect(Number(ack.details?.notificationCount)).toBeGreaterThan(0);

    const filtering = byId(
      result.checks,
      "modern-subscription-filter-and-tagging"
    );
    expect([filtering.id, filtering.status]).toEqual([filtering.id, "passed"]);
    expect(filtering.details).toMatchObject({ untaggedMessages: [] });
    expect(filtering.details?.notificationMethods).toContain(
      "notifications/tools/list_changed"
    );
    // The server acknowledged exactly the filter the probe asked for.
    for (const check of [ack, filtering]) {
      expect(check.details?.acknowledgedFilter).toEqual(
        check.details?.requestedFilter
      );
      expect(check.details).toMatchObject({
        notAcknowledged: {},
        acknowledgedNotRequested: {},
      });
    }

    expect(result.readiness).toEqual([]);
    expect(result.passedAdvice ?? []).toEqual([]);
  });

  it("proves the graceful close returns the completion result", async () => {
    const serverUrl = await serve(
      createSubscriptionFixtureHandler({
        gracefulCloseAfterMs: SUBSCRIPTION_FIXTURE_CLOSE_AFTER_MS,
      })
    );
    const result = await runSubscriptionChecks(serverUrl);

    for (const id of SUBSCRIPTION_CHECK_IDS) {
      expect([id, byId(result.checks, id).status]).toEqual([id, "passed"]);
    }
    expect(result.readiness).toEqual([]);
    expect(result.passedAdvice).toMatchObject([
      { id: CLOSE_ADVICE, specStrength: "SHOULD" },
    ]);
    // Each of the three checks counts; the advice adds no points.
    expect(scoreFromProtocolResult(result).applicable).toBe(3);
    expect(result.passed).toBe(true);
  });
});

describe("subscription checks and advice against misbehaving streams", () => {
  it("fails the ordering check when a notification precedes the acknowledgement", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("notification-before-ack")
    );
    const result = await runSubscriptionChecks(serverUrl);

    const ack = byId(
      result.checks,
      "modern-subscription-ack-precedes-notifications"
    );
    expect(ack.status).toBe("failed");
    expect(ack.error?.message).toMatch(
      /before notifications\/subscriptions\/acknowledged/
    );
    expect(ack.details).toMatchObject({
      ackIndex: 1,
      firstNotificationIndex: 0,
    });
    // The tagging MUST is untouched by the ordering violation.
    expect(
      byId(result.checks, "modern-subscription-filter-and-tagging").status
    ).toBe("passed");
    expect(result.passed).toBe(false);
  });

  it("fails the filtering check when the stream carries an unrequested type", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("unrequested-type")
    );
    const result = await runSubscriptionChecks(serverUrl);

    const filtering = byId(
      result.checks,
      "modern-subscription-filter-and-tagging"
    );
    expect(filtering.status).toBe("failed");
    expect(filtering.error?.message).toMatch(/never requested/);
    expect(
      byId(result.checks, "modern-subscription-ack-precedes-notifications")
        .status
    ).toBe("passed");
    expect(result.passed).toBe(false);
  });

  it.each([
    ["log-on-stream", "notifications/message"],
    ["progress-on-stream", "notifications/progress"],
    ["cancel-other-request", "notifications/cancelled"],
  ] as const)(
    "fails a correctly tagged %s notification",
    async (mode, method) => {
      const serverUrl = await serve(createMisbehavingSubscriptionHandler(mode));
      const result = await runSubscriptionChecks(serverUrl);
      const check = byId(
        result.checks,
        "modern-subscription-filter-and-tagging"
      );
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain(method);
      expect(check.details?.notificationMethods).toContain(method);
      expect(check.details?.untaggedMessages).toEqual([]);
    }
  );

  it("allows cancellation of the listen request", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("cancel-listen")
    );
    const result = await runSubscriptionChecks(serverUrl);
    expect(
      byId(result.checks, "modern-subscription-filter-and-tagging").status
    ).toBe("passed");
  });

  it("fails the tagging check when messages carry no subscription id", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("untagged")
    );
    const result = await runSubscriptionChecks(serverUrl);

    const filtering = byId(
      result.checks,
      "modern-subscription-filter-and-tagging"
    );
    expect(filtering.status).toBe("failed");
    expect(filtering.error?.message).toMatch(
      /not tagged with the subscription id/
    );
    expect(
      (filtering.details?.untaggedMessages as unknown[]).length
    ).toBeGreaterThan(0);
    expect(result.passed).toBe(false);
  });

  it("reports only zero-point advice when a stream closes without a final result", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("close-without-completion")
    );
    const result = await runSubscriptionChecks(serverUrl);
    expect(result.readiness).toMatchObject([
      {
        id: CLOSE_ADVICE,
        specStrength: "SHOULD",
        severity: "warning",
        details: { streamOutcome: "stream-ended" },
      },
    ]);
    expect(result.passed).toBe(true);
    expect(scoreFromProtocolResult(result)).toMatchObject({
      passed: 3,
      applicable: 3,
      failed: 0,
      advicePointsLost: 0,
      advisories: [{ id: CLOSE_ADVICE, tier: "should" }],
    });
  });

  it("runs the replacement advice for a saved selection of the retired check", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("close-without-completion")
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: ["modern-subscription-graceful-close"],
      readinessIds: [],
    }).run();
    expect(result.checks).toEqual([]);
    expect(result.readiness.map((item) => item.id)).toEqual([CLOSE_ADVICE]);
  });
});

describe("subscription checks compare the acknowledged filter with the requested one", () => {
  it("passes and reports what a narrower acknowledgement left out", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("ack-narrowed")
    );
    const result = await runSubscriptionChecks(serverUrl);

    // A server may honor only part of the request, so nothing fails.
    for (const id of [
      "modern-subscription-ack-precedes-notifications",
      "modern-subscription-filter-and-tagging",
    ] as const) {
      const check = byId(result.checks, id);
      expect([id, check.status]).toEqual([id, "passed"]);
      expect(check.details?.requestedFilter).toMatchObject({
        promptsListChanged: true,
      });
      expect(check.details?.acknowledgedFilter).not.toHaveProperty(
        "promptsListChanged"
      );
      expect(check.details).toMatchObject({
        notAcknowledged: { promptsListChanged: true },
        acknowledgedNotRequested: {},
      });
    }
  });

  it("passes and reports what a wider acknowledgement added", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("ack-widened")
    );
    const result = await runSubscriptionChecks(serverUrl);

    // The stream itself carried nothing unrequested, so nothing fails.
    for (const id of [
      "modern-subscription-ack-precedes-notifications",
      "modern-subscription-filter-and-tagging",
    ] as const) {
      const check = byId(result.checks, id);
      expect([id, check.status]).toEqual([id, "passed"]);
      expect(check.details).toMatchObject({
        notAcknowledged: {},
        acknowledgedNotRequested: {
          resourceSubscriptions: [SUBSCRIPTION_FIXTURE_UNREQUESTED_URI],
        },
      });
    }
  });
});

describe("S493 no server requests on the listen stream", () => {
  it("passes a stream with only notifications", async () => {
    const serverUrl = await serve(createSubscriptionFixtureHandler());
    const result = await runSubscriptionChecks(serverUrl);
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("passed");
    expect(check.details).toMatchObject({ serverRequests: [] });
    expect(Number(check.details?.messageCount)).toBeGreaterThan(0);
  });

  it("fails a tagged elicitation/create request on the stream", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("server-request")
    );
    const result = await runSubscriptionChecks(serverUrl);
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("elicitation/create");
    expect(check.details?.serverRequests).toEqual([
      {
        method: "elicitation/create",
        id: SUBSCRIPTION_FIXTURE_SERVER_REQUEST_ID,
        answering: "subscriptions/listen",
      },
    ]);
    // The request carries the subscription id, so only S493 breaks.
    expect(
      byId(result.checks, "modern-subscription-filter-and-tagging").status
    ).toBe("passed");
    expect(
      byId(result.checks, "modern-subscription-ack-precedes-notifications")
        .status
    ).toBe("passed");
  });

  it("ignores a request sent under a custom SSE event type", async () => {
    // A client dispatches only the default `message` type as JSON-RPC.
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("server-request-named-event")
    );
    const result = await runSubscriptionChecks(serverUrl);
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("passed");
    expect(check.details).toMatchObject({ serverRequests: [] });
  });

  it("keeps reading past a closing result sent under a custom event type", async () => {
    // A client ignores that frame, so the request after it is still live.
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("named-completion-then-request")
    );
    const result = await runSubscriptionChecks(serverUrl);
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("elicitation/create");
  });

  it("fails a request read before the stream broke", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("server-request")
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [...SUBSCRIPTION_CHECK_IDS],
      readinessIds: [],
      checkTimeout: 10_000,
      fetchFn: breakListenStreamAfter(
        (message) => message.method === "elicitation/create"
      ),
    }).run();
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("failed");
    expect(check.details).toMatchObject({ streamOutcome: "stream-error" });
    // The other listen checks still treat a broken stream as could not run.
    expect(
      byId(result.checks, "modern-subscription-filter-and-tagging").skipReason
    ).toBe("could-not-run");
  });

  it("skips a server that answers subscriptions/listen with -32601", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("method-not-found")
    );
    const result = await runSubscriptionChecks(serverUrl);
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("not-applicable");
    expect(check.error?.message).toMatch(/-32601/);
    expect(check.details).toMatchObject({
      httpStatus: 404,
      jsonRpcCode: -32601,
    });
    expect(
      byId(result.checks, "modern-subscription-filter-and-tagging").skipReason
    ).toBe("could-not-run");
  });

  it.each([
    ["method-not-found-on-stream", -32601, "not-applicable"],
    ["invalid-params-on-stream", -32602, "could-not-run"],
  ] as const)(
    "skips a %s error answer sent as an SSE event",
    async (mode, code, skipReason) => {
      const serverUrl = await serve(createMisbehavingSubscriptionHandler(mode));
      const result = await runSubscriptionChecks(serverUrl);
      const check = byId(result.checks, NO_REQUESTS);
      expect(check.status).toBe("skipped");
      expect(check.skipReason).toBe(skipReason);
      expect(check.details).toMatchObject({
        jsonRpcCode: code,
        serverRequests: [],
      });
    }
  );

  it("skips a -32601 SSE event even when the stream then breaks", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("method-not-found-on-stream")
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [NO_REQUESTS],
      readinessIds: [],
      checkTimeout: 10_000,
      fetchFn: breakListenStreamAfter((message) => "error" in message),
    }).run();
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("not-applicable");
    expect(check.details).toMatchObject({
      streamOutcome: "stream-error",
      jsonRpcCode: -32601,
    });
  });

  it("reads the stream when its headers arrive after the watch window", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("server-request")
    );
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [NO_REQUESTS],
      readinessIds: [],
      checkTimeout: 10_000,
      // Headers come later than the 2-second watch window.
      fetchFn: async (url, init) => {
        if (
          new Headers(init?.headers).get("Mcp-Method") ===
          "subscriptions/listen"
        ) {
          await new Promise((resolve) => setTimeout(resolve, 2_200));
        }
        return await fetch(url, init);
      },
    }).run();
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("elicitation/create");
  });

  it("does not fail when the listen request never gets an answer", async () => {
    const serverUrl = await serve(createSubscriptionFixtureHandler());
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [NO_REQUESTS],
      readinessIds: [],
      checkTimeout: 10_000,
      // The connection drops before any response header arrives.
      fetchFn: async (url, init) => {
        if (
          new Headers(init?.headers).get("Mcp-Method") ===
          "subscriptions/listen"
        ) {
          throw new TypeError("fetch failed");
        }
        return await fetch(url, init);
      },
    }).run();
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(check.error?.message).toContain("fetch failed");
  });

  it("names a 401 stream carrying an error as a login gap", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("unauthorized-error-on-stream")
    );
    const result = await runSubscriptionChecks(serverUrl);
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(missingInputMessage(check)).toBe(LOGIN_NEEDED_MESSAGE);
    expect(check.details).toMatchObject({
      httpStatus: 401,
      jsonRpcCode: -32602,
    });
  });

  it("does not pass an event stream sent with an error status", async () => {
    const serverUrl = await serve(
      createMisbehavingSubscriptionHandler("error-status-stream")
    );
    const result = await runSubscriptionChecks(serverUrl);
    const check = byId(result.checks, NO_REQUESTS);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(check.details).toMatchObject({
      httpStatus: 503,
      streamOutcome: "stream-ended",
    });
  });
});

describe("subscription checks when no stream can be observed", () => {
  it("bounds a listen request that never returns headers", async () => {
    const serverUrl = await serve(createSubscriptionFixtureHandler());
    let listenSignal: AbortSignal | null | undefined;
    const result = await new MCPConformanceTest({
      serverUrl,
      protocolVersion: MODERN,
      checkIds: [...SUBSCRIPTION_CHECK_IDS],
      readinessIds: [CLOSE_ADVICE],
      checkTimeout: 500,
      fetchFn: (url, init) => {
        if (
          new Headers(init?.headers).get("Mcp-Method") ===
          "subscriptions/listen"
        ) {
          listenSignal = init?.signal;
          return new Promise<Response>(() => {});
        }
        return fetch(url, init);
      },
    }).run();

    expect(listenSignal?.aborted).toBe(true);
    for (const check of result.checks) {
      expect(check.skipReason).toBe("could-not-run");
      expect(check.details?.timedOut).toBe(true);
    }
    expect(result.readiness).toEqual([]);
    expect(result.passedAdvice ?? []).toEqual([]);
  });

  it("skips (never fails) against a server that advertises nothing subscribable", async () => {
    const serverUrl = await serve(
      createSubscriptionFixtureHandler({
        capabilities: {
          toolsListChanged: false,
          promptsListChanged: false,
          resourcesListChanged: false,
          resourcesSubscribe: false,
        },
      })
    );
    const result = await runSubscriptionChecks(serverUrl);

    expect(result.readiness).toEqual([]);
    for (const id of SUBSCRIPTION_CHECK_IDS) {
      const check = byId(result.checks, id);
      expect([id, check.status]).toEqual([id, "skipped"]);
      expect(check.error?.message).toMatch(/no subscribable notification type/);
    }
    expect(result.passed).toBe(true);
  });

  it("era-skips on a legacy pin without opening any stream", async () => {
    const serverUrl = await serve(createSubscriptionFixtureHandler());
    const result = await runSubscriptionChecks(serverUrl, "2025-11-25");

    expect(result.readiness).toEqual([]);
    for (const id of SUBSCRIPTION_CHECK_IDS) {
      const check = byId(result.checks, id);
      expect([id, check.status]).toEqual([id, "skipped"]);
      expect(check.error?.message).toMatch(/Not applicable to the legacy era/);
    }
    expect(result.passed).toBe(true);
  });
});
