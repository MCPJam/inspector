import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../utils/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { logger } from "../../../utils/logger.js";
import { buildOnPartialTurn } from "../partial-turn-save.js";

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

describe("buildOnPartialTurn", () => {
  const originalUrl = process.env.CONVEX_HTTP_URL;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    process.env.CONVEX_HTTP_URL = "https://convex.test";
    fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ saved: true })));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    if (originalUrl === undefined) delete process.env.CONVEX_HTTP_URL;
    else process.env.CONVEX_HTTP_URL = originalUrl;
  });

  it("gives up within its 3 seconds when authorization is still pending", async () => {
    const hook = buildOnPartialTurn({
      chatSessionId: "cs-1",
      // Verification can wait up to 10 seconds; the save's bound includes it.
      getAuthorization: () => new Promise<string>(() => {}),
    })!;
    let settled = false;
    void hook(TRACE).then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(3_000);

    expect(settled).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      "[partial-turn] trace save finished",
      expect.objectContaining({ result: "failed", failureKind: "timeout" }),
    );
  });

  it("posts with the authorization that arrives in time", async () => {
    const hook = buildOnPartialTurn({
      chatSessionId: "cs-1",
      getAuthorization: async () => "Bearer fresh",
    })!;

    await hook(TRACE);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1].headers.authorization).toBe(
      "Bearer fresh",
    );
  });
});
