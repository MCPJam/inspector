import { afterEach, describe, expect, it, vi } from "vitest";
import { readTraceRequestPayloads } from "../../../shared/live-chat-trace.js";
import { persistChatSessionToConvex } from "../chat-ingestion.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("generic synthetic saved-Raw codec coverage", () => {
  const originalFetch = global.fetch;
  const originalConvexHttpUrl = process.env.CONVEX_HTTP_URL;

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalConvexHttpUrl === undefined) {
      delete process.env.CONVEX_HTTP_URL;
    } else {
      process.env.CONVEX_HTTP_URL = originalConvexHttpUrl;
    }
  });

  it("round-trips synthetic saved-Raw codec shapes", async () => {
    const legacyTrace: unknown = {
      turnId: "synthetic-legacy-turn",
      promptIndex: 0,
      startedAt: 1,
      endedAt: 2,
      spans: [],
      requestPayloadsJson: JSON.stringify([
        {
          turnId: "synthetic-legacy-turn",
          promptIndex: 0,
          stepIndex: 0,
        },
      ]),
    };
    expect(isRecord(legacyTrace)).toBe(true);
    if (isRecord(legacyTrace)) {
      expect(legacyTrace.modelId).toBeUndefined();
    }
    expect(readTraceRequestPayloads(legacyTrace)).toEqual([]);

    let persistedBody: unknown;
    process.env.CONVEX_HTTP_URL = "https://synthetic-convex.invalid";
    global.fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        persistedBody = JSON.parse(String(init?.body));
        return new Response(
          JSON.stringify({
            ok: true,
            version: 1,
            sessionId: "synthetic-session",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    );

    await persistChatSessionToConvex({
      chatSessionId: "synthetic-session",
      modelId: "synthetic-model",
      modelSource: "mcpjam",
      authHeader: "Bearer synthetic-test-token",
      origin: "playground",
      sourceType: "swarm",
      startedAt: 1,
      turnTrace: {
        turnId: "synthetic-current-turn",
        promptIndex: 0,
        startedAt: 1,
        endedAt: 2,
        spans: [],
        modelId: "synthetic-model-current",
        requestPayloads: [
          {
            turnId: "synthetic-current-turn",
            promptIndex: 0,
            stepIndex: 0,
            payload: {
              system:
                "Synthetic request payload only; no provider request was made.",
              tools: {},
              messages: [],
            },
          },
        ],
      },
    });

    expect(isRecord(persistedBody)).toBe(true);
    if (!isRecord(persistedBody) || !isRecord(persistedBody.turnTrace)) {
      throw new Error("Synthetic saved-Raw producer body was not captured");
    }
    const trace = persistedBody.turnTrace;
    expect(trace.modelId).toBe("synthetic-model-current");
    expect(readTraceRequestPayloads(trace)).toMatchObject([
      {
        turnId: "synthetic-current-turn",
        payload: {
          system:
            "Synthetic request payload only; no provider request was made.",
          tools: {},
          messages: [],
        },
      },
    ]);
  });
});
