import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { ConformanceDeadlineError } from "../../shared/conformance-deadline.js";
import { taskGroupFailure } from "@mcpjam/sdk/browser";
import conformanceWeb from "../conformance.js";

/**
 * The hosted tasks route has to answer inside the hosted call budget. Capping
 * only the poll window is not enough — connect, `tools/list` and the provoking
 * `tools/call` each carry their own timeout — so the route also pins a
 * per-call ceiling and races the whole run against a wall-clock deadline.
 */

const runTasksConformanceMock = vi.hoisted(() => vi.fn());
const authorizeServerMock = vi.hoisted(() => vi.fn());
const clientToken = vi.hoisted(() => vi.fn());
const consume = vi.hoisted(() => vi.fn());
const limit = vi.hoisted(() => vi.fn());
vi.mock("../../../services/evals/route-helpers.js", () => ({
  createConvexClient: (token: string) => {
    clientToken(token);
    return { mutation: consume };
  },
}));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: () => "test",
  getBackgroundRunBearerForRequest: async () => async () => "renewed",
}));
vi.mock("../../../middleware/conformance-run-rate-limit.js", () => ({
  conformanceStartLimitMessage: limit,
}));

// The route authorizes a saved mock as the caller; these cases use ordinary servers.
vi.mock("../mock-dial.js", () => ({ mockDialForRequest: () => undefined }));

vi.mock("../auth.js", async () => {
  const { z } = await import("zod");
  return {
    handleRoute: async (c: any, handler: () => Promise<any>) => {
      try {
        return c.json(await handler(), 200);
      } catch (error: any) {
        return c.json(
          { code: error?.code ?? "INTERNAL_ERROR", message: error?.message },
          error?.status ?? 500,
        );
      }
    },
    projectServerSchema: z.object({}).passthrough(),
    authorizeServer: authorizeServerMock,
    toHttpConfig: (_auth: unknown, timeoutMs: number) => ({
      url: "https://example.test/mcp",
      requestInit: { headers: {} },
      timeout: timeoutMs,
    }),
  };
});

// Path is relative to this test file: the route imports `../shared/conformance`
// from routes/web, which is routes/shared/conformance from routes/web/__tests__.
vi.mock("../../shared/conformance", () => ({
  runTasksConformance: runTasksConformanceMock,
  runAppsConformance: vi.fn(),
  runProtocolConformance: vi.fn(),
  startOAuthConformance: vi.fn(),
  completeOAuthConformance: vi.fn(),
  submitOAuthConformanceCode: vi.fn(),
  UnsupportedTransportError: class extends Error {},
  OAuthConformanceSessionNotFoundError: class extends Error {},
  OAuthConformanceSessionFailedError: class extends Error {},
}));

const post = async (body: Record<string, unknown>) => {
  return conformanceWeb.request("/tasks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test-token",
    },
    body: JSON.stringify(body),
  });
};

describe("POST /api/web/conformance/tasks — hosted budget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authorizeServerMock.mockResolvedValue({
      serverConfig: { url: "https://example.test/mcp" },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("charges starts but not claimed reads against the run limit", async () => {
    const target = { projectId: "p1", serverId: "s1" };
    const taskClaim = { runId: "r1", version: 2 };
    const resume = { wire: "extension", taskId: "t", nextPollAt: 100, parked: 0, answered: [], timeline: [] };
    const step = { checkIds: ["tasks-inline-result"], taskStep: { resume } };
    consume.mockResolvedValueOnce({ request: JSON.stringify(step), remaining: 5000 })
      .mockResolvedValueOnce({ request: "{}", remaining: 4000 });
    runTasksConformanceMock.mockResolvedValueOnce({ result: { checks: [] } });
    limit.mockReturnValue("Too many runs");
    try {
      expect((await post({ ...target, taskClaim })).status).toBe(200);
      expect(limit).not.toHaveBeenCalled();
      expect((await post({ ...target, taskClaim, ...step })).status).toBe(429);
      expect((await post(target)).status).toBe(429);
      expect((await post({ ...target, ...step })).status).toBe(400);
      expect(runTasksConformanceMock).toHaveBeenCalledTimes(1);
    } finally {
      limit.mockReset();
    }
  });

  it("uses renewed credentials to checkpoint a claimed Tasks step", async () => {
    const checkIds = ["tasks-inline-result"] as const;
    const resume = { wire: "extension", taskId: "t", nextPollAt: 100, parked: 0, answered: [], timeline: [] };
    consume.mockResolvedValueOnce({
      request: JSON.stringify({ checkIds, taskStep: { resume } }),
      remaining: 5000,
      state: JSON.stringify({
        inFlight: true, results: [], options: { checkIds }, index: 0,
        started: 0, deadline: 5000, seconds: 5,
      }),
    }).mockResolvedValueOnce(true);
    runTasksConformanceMock.mockResolvedValueOnce({
      result: taskGroupFailure([...checkIds], "Unavailable", "server"),
    });
    const response = await post({
      projectId: "p1", serverId: "s1", taskClaim: { runId: "r1", version: 2 },
    });
    expect(response.status).toBe(200);
    expect(clientToken.mock.calls).toEqual([["test"], ["renewed"]]);
    expect(consume).toHaveBeenCalledTimes(2);
  });

  it("reports an expired run as a timeout on the final step", async () => {
    runTasksConformanceMock.mockRejectedValueOnce(new ConformanceDeadlineError());
    const response = await post({ projectId: "p1", serverId: "s1", remainingRunTimeoutMs: 500 });
    expect(response.status).toBe(504);
    expect(await response.json()).toMatchObject({ code: "TIMEOUT" });
  });

  it("forwards per-check overrides on the hosted path", async () => {
    runTasksConformanceMock.mockResolvedValue({ result: { checks: [] } });
    const checkOverrides = {
      "tasks-inline-result": {
        toolName: "finish",
        toolArguments: { fast: true },
      },
    };
    expect(
      (await post({ projectId: "p1", serverId: "s1", checkOverrides })).status,
    ).toBe(200);
    expect(runTasksConformanceMock).toHaveBeenCalledWith(
      expect.objectContaining({ checkOverrides }),
    );
  });
  it.each([
    { unknown: { toolName: "job" } },
    { "tasks-inline-result": { toolName: "" } },
  ])("rejects malformed overrides before executing", async (checkOverrides) => {
    const response = await post({
      projectId: "p1",
      serverId: "s1",
      checkOverrides,
    });
    expect(response.status).toBe(400);
    expect(runTasksConformanceMock).not.toHaveBeenCalled();
  });

  it("clamps the poll window and pins a per-call timeout under the budget", async () => {
    runTasksConformanceMock.mockResolvedValue({
      result: { outcome: "passed", checks: [] },
    });

    const res = await post({
      projectId: "p1",
      serverId: "s1",
      pollTimeoutMs: 120_000,
    });

    expect(res.status).toBe(200);
    const config = runTasksConformanceMock.mock.calls[0][0];
    // Caller asked for two minutes; the hosted cap wins.
    expect(config.pollTimeoutMs).toBe(20_000);
    // And each MCP leg is bounded well below WEB_CALL_TIMEOUT_MS (30s), so
    // three slow legs cannot compose past the request budget.
    expect(config.timeout).toBe(10_000);
  });

  it("forwards the tool, its arguments and the input answers", async () => {
    runTasksConformanceMock.mockResolvedValue({
      result: { outcome: "passed", checks: [] },
    });
    const inputResponses = { confirm: { action: "accept" } };

    const res = await post({
      projectId: "p1",
      serverId: "s1",
      toolName: "long-job",
      toolArguments: { seconds: 2 },
      inputResponses,
    });

    expect(res.status).toBe(200);
    const config = runTasksConformanceMock.mock.calls[0][0];
    expect(config.toolName).toBe("long-job");
    expect(config.toolArguments).toEqual({ seconds: 2 });
    expect(config.inputResponses).toEqual(inputResponses);
  });

  it.each([
    [{}, 28000],
    [{ runTimeoutSeconds: 120, remainingRunTimeoutMs: 120000, pollTimeoutMs: 120000 }, 90000],
  ] as const)("answers 504 when the request exceeds its budget (%j)", async (options, budget) => {
    vi.useFakeTimers();
    let cleanedUp = false;
    runTasksConformanceMock.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              setTimeout(() => {
                cleanedUp = true;
                reject(signal.reason);
              }, 100);
            },
            { once: true },
          );
        }),
    );

    const pending = post({ projectId: "p1", serverId: "s1", ...options });
    let answered = false;
    void pending.then(() => {
      answered = true;
    });
    await vi.advanceTimersByTimeAsync(budget);
    expect(runTasksConformanceMock.mock.calls[0][0].signal.aborted).toBe(true);
    expect(answered).toBe(false);
    expect(cleanedUp).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    const res = await pending;
    expect(cleanedUp).toBe(true);

    expect(res.status).toBe(504);
    expect(runTasksConformanceMock.mock.calls[0][0].signal.aborted).toBe(true);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe("TIMEOUT");
    expect(body.message).toMatch(/hosted request budget/);
  });
});
