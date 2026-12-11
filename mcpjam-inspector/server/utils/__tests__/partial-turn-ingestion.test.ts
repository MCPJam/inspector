import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { persistPartialTurnToConvex } from "../partial-turn-ingestion";
import type { PersistPartialTurnOptions } from "../partial-turn-ingestion";

const TRACE = {
  turnId: "turn-1",
  promptIndex: 1,
  startedAt: 10_000,
  endedAt: 12_000,
  outcome: "stopped" as const,
  modelId: "test-model",
  spans: [
    {
      id: "step",
      name: "Step 1",
      category: "step" as const,
      startMs: 0,
      endMs: 2_000,
    },
  ],
};

function options(
  extra: Partial<PersistPartialTurnOptions> = {},
): PersistPartialTurnOptions {
  return {
    chatSessionId: "cs-1",
    sourceType: "direct",
    projectId: "project-1",
    authHeader: "Bearer token",
    turnTrace: TRACE,
    ...extra,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe("persistPartialTurnToConvex", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubEnv("CONVEX_HTTP_URL", "https://convex.example.com");
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("posts the trace alone: no transcript, no usage", async () => {
    fetchMock.mockResolvedValue(json({ ok: true, saved: true }));

    expect(
      await persistPartialTurnToConvex(options({ scenarioId: "sc-1" })),
    ).toEqual({
      outcome: "saved",
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://convex.example.com/ingest-partial-turn");
    expect(init.headers).toMatchObject({ authorization: "Bearer token" });
    expect(JSON.parse(init.body)).toEqual({
      chatSessionId: "cs-1",
      sourceType: "direct",
      projectId: "project-1",
      scenarioId: "sc-1",
      turnTrace: TRACE,
    });
  });

  it("scrubs secrets from the serialized body", async () => {
    fetchMock.mockResolvedValue(json({ ok: true, saved: true }));
    const scrubSerializedJson = vi.fn((raw: string) =>
      raw.replaceAll("sk-live-123", "[redacted]"),
    );

    await persistPartialTurnToConvex(
      options({
        secretScrubber: { scrubSerializedJson } as never,
        turnTrace: { ...TRACE, modelId: "sk-live-123" },
      }),
    );

    expect(scrubSerializedJson).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1].body).not.toContain("sk-live-123");
  });

  it.each(["no_session", "turn_already_saved", "disabled"])(
    "reports the backend's %s as skipped, without retrying",
    async (reason) => {
      fetchMock.mockResolvedValue(json({ ok: true, saved: false, reason }));
      expect(await persistPartialTurnToConvex(options())).toEqual({
        outcome: "skipped",
        reason,
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("reads a backend without the route as unsupported", async () => {
    fetchMock.mockResolvedValue(new Response("Not found", { status: 404 }));
    expect(await persistPartialTurnToConvex(options())).toEqual({
      outcome: "skipped",
      reason: "unsupported",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a 5xx once", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(json({ ok: true, saved: true }));
    expect(await persistPartialTurnToConvex(options())).toEqual({
      outcome: "saved",
    });

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response("busy", { status: 503 }));
    expect(await persistPartialTurnToConvex(options())).toEqual({
      outcome: "failed",
      failureKind: "http_error",
      status: 503,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry a refusal", async () => {
    fetchMock.mockResolvedValue(json({ ok: false, error: "Forbidden" }, 403));
    expect(await persistPartialTurnToConvex(options())).toEqual({
      outcome: "failed",
      failureKind: "http_error",
      status: 403,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a network error once, then reports it", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    expect(await persistPartialTurnToConvex(options())).toEqual({
      outcome: "failed",
      failureKind: "exception",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives up within its 3 second budget", async () => {
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () =>
            reject(init.signal!.reason),
          );
        }),
    );
    const started = Date.now();
    expect(await persistPartialTurnToConvex(options())).toEqual({
      outcome: "failed",
      failureKind: "timeout",
    });
    expect(Date.now() - started).toBeLessThan(3_500);
  });

  it.each([
    [
      "no backend URL",
      () => vi.stubEnv("CONVEX_HTTP_URL", ""),
      "no-convex-url",
    ],
    ["no conversation id", () => {}, "no-session-id"],
    ["no authorization", () => {}, "no-auth"],
  ])("does not post with %s", async (_label, setup, reason) => {
    setup();
    const extra =
      reason === "no-session-id"
        ? { chatSessionId: undefined }
        : reason === "no-auth"
          ? { authHeader: undefined }
          : {};
    expect(await persistPartialTurnToConvex(options(extra))).toEqual({
      outcome: "not-attempted",
      reason,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws", async () => {
    const scrubSerializedJson = () => {
      throw new Error("scrubber broke");
    };
    await expect(
      persistPartialTurnToConvex(
        options({ secretScrubber: { scrubSerializedJson } as never }),
      ),
    ).resolves.toEqual({ outcome: "failed", failureKind: "exception" });
  });
});
