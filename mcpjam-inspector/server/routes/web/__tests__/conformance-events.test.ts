import { afterEach, expect, it, vi } from "vitest";
import { createEventsConformanceWebRoute } from "../conformance-events.js";
import { DRAFT_PROFILE_ID } from "@mcpjam/sdk/events";
import { getFunctionName } from "convex/server";
import { executeHostedEventsConformance } from "../../shared/conformance-events.js";
import { CONFORMANCE_EVENTS_FLAG } from "../../../../shared/client-feature-flags.js";

vi.mock("../../../utils/conformance-events-rollout.js", () => ({
  resolveConformanceEventsRollout: (...args: unknown[]) => enabled(...args),
}));
vi.mock("../../shared/conformance-events.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../shared/conformance-events.js")
  >()),
  executeHostedEventsConformance: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const { query, limit } = vi.hoisted(() => ({ query: vi.fn(), limit: vi.fn() }));
vi.mock("../../../middleware/conformance-run-rate-limit.js", () => ({
  conformanceStartLimitMessage: limit,
}));
const { mutation, action, authorized, enabled } = vi.hoisted(() => ({
  mutation: vi.fn(),
  action: vi.fn(),
  authorized: vi.fn(),
  enabled: vi.fn(),
}));
vi.mock("../../../services/evals/route-helpers.js", () => ({
  createConvexClient: () => ({ query, mutation, action }),
}));
vi.mock("../../../utils/v1-convex-token.js", async (original) => ({
  ...(await original<typeof import("../../../utils/v1-convex-token.js")>()),
  getBackgroundRunBearerForRequest: async () => async () => "renewed",
}));
vi.mock("../auth.js", async (original) => ({
  ...(await original<typeof import("../auth.js")>()),
  authorizeServerAs: authorized,
}));
const execute = vi.mocked(executeHostedEventsConformance);
const launchId = "0c617d85-9d63-4164-885e-2a0bef3d124d";
function setup(baseFetch?: typeof fetch) {
  vi.useFakeTimers();
  enabled.mockResolvedValue(true);
  const url = "https://test.example/mcp";
  authorized.mockResolvedValue({
    oauthCredentialId: "account",
    oauthAccessToken: "renewed",
    serverConfig: { url },
  });
  let started = false;
  let stopped = false;
  mutation.mockImplementation(async (ref) => {
    if (getFunctionName(ref) === "conformanceRuns:startRun") {
      const reused = started;
      started = true;
      return { runId: "shared", reused };
    }
    return stopped ? { ok: false, error: "terminal" } : { ok: true };
  });
  const route = createEventsConformanceWebRoute({
    resolveHostedServerConfig: async (_c, _t, _b, setAccount) => {
      setAccount("account");
      return { url, baseFetch };
    },
  });
  const request = (signal?: AbortSignal, overrides = {}) =>
    route.request("/", {
      method: "POST",
      signal,
      headers: {
        authorization: "Bearer test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        launchId,
        projectId: "project",
        serverId: "server",
        otherSuites: ["protocol"],
        checkIds: ["events-poll-delivery"],
        checkInputs: {},
        ...overrides,
      }),
    });
  return {
    request,
    stop: () => {
      stopped = true;
    },
  };
}

it("returns a shared receipt, survives disconnect within its budget, and deduplicates replay", async () => {
  const { request, stop } = setup();
  execute.mockImplementationOnce(
    ({ signal }) =>
      new Promise((_, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason)),
      ),
  );
  const controller = new AbortController();
  const response = await request(controller.signal);
  expect(await response.json()).toMatchObject({
    runId: "shared",
    reused: false,
  });
  controller.abort();
  expect(await (await request()).json()).toMatchObject({
    runId: "shared",
    reused: true,
  });
  await vi.advanceTimersByTimeAsync(299999);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(mutation.mock.calls[0][1]).toMatchObject({
    requestedSuites: ["protocol", "events"],
    backgroundEvents: true,
  });
  expect(mutation.mock.calls.filter(([, args]) => args.events)).toHaveLength(
    299,
  );
  const job = execute.mock.calls[0][0];
  expect(job.signal?.aborted).toBe(false);
  await job.beforeTrigger!();
  expect(authorized).toHaveBeenCalledWith(
    expect.anything(),
    "renewed",
    "project",
    "server",
    expect.objectContaining({ connectionId: "account" }),
  );
  stop();
  await expect(job.beforeTrigger!()).rejects.toThrow();
  expect(job.signal?.aborted).toBe(true);
});

it("aborts in-flight work on backend cancellation before a short deadline", async () => {
  const { request, stop } = setup();
  execute.mockImplementationOnce(
    ({ signal }) => new Promise((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason));
    }),
  );
  await request(undefined, { runTimeoutSeconds: 10, otherSuites: [] });
  await vi.advanceTimersByTimeAsync(250);
  const job = execute.mock.calls[0][0];
  expect(job.signal?.aborted).toBe(false);
  stop();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(job.signal?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(mutation.mock.calls.filter(([, args]) => args.events)).toHaveLength(1);
  expect(action.mock.calls.map(([, args]) => args.status)).toEqual(["running"]);
});

it.each([
  { otherSuites: [], runTimeoutSeconds: 1 },
  { otherSuites: ["protocol"], runTimeoutSeconds: 1 },
  { otherSuites: [], runTimeoutSeconds: undefined },
])("stops Events at the run deadline and keeps earlier checks ($otherSuites, $runTimeoutSeconds)", async ({ otherSuites, runTimeoutSeconds }) => {
  const { request } = setup();
  const seconds = runTimeoutSeconds ?? 300;
  execute.mockImplementationOnce(async (job) => {
    await job.onCheckComplete!({
      profile: DRAFT_PROFILE_ID, target: "server", overrides: [],
      outcome: "passed", passed: true, durationMs: 10,
      summary: { passed: 1, failed: 0, warned: 0, skipped: 0 },
      checks: [{ id: "events-3", title: "First", strength: "MUST", status: "passed", message: "Passed", durationMs: 10 }],
    });
    job.onCheckStart!("events-4");
    return new Promise(() => {});
  });
  expect((await request(undefined, { checkIds: ["events-3", "events-4", "events-5"], otherSuites, runTimeoutSeconds })).status).toBe(200);
  expect(mutation.mock.calls[0][1].runTimeoutSeconds).toBe(seconds);
  await vi.advanceTimersByTimeAsync(seconds * 1000 - 1);
  const job = execute.mock.calls[0][0];
  expect(job.signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(job.signal?.aborted).toBe(true);
  await expect(job.beforeTrigger!()).rejects.toThrow(/timed out/i);
  expect(authorized).not.toHaveBeenCalled();
  const final = action.mock.lastCall?.[1];
  expect(final).toMatchObject({ status: "completed", report: { passed: false, outcome: "incomplete" } });
  const cases = final.report.groups.flatMap((group: { cases: unknown[] }) => group.cases);
  expect(cases).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "events-3", status: "passed" }),
    expect.objectContaining({ id: "events-4", status: "skipped", skipReason: "could-not-run",
      details: expect.objectContaining({ interruption: "interrupted" }) }),
    expect.objectContaining({ id: "events-5", status: "skipped", skipReason: "could-not-run",
      details: expect.objectContaining({ interruption: "not started" }) }),
  ]));
});

it("includes hosted setup in the 10 second budget and never starts a late trigger", async () => {
  const { request } = setup();
  action.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 3_000)));
  const send = vi.fn();
  execute.mockImplementationOnce(async (job) => {
    await new Promise((resolve) => setTimeout(resolve, 8_000));
    await job.beforeTrigger!();
    send();
    return new Promise(() => {});
  });
  const controller = new AbortController();
  expect((await request(controller.signal, { runTimeoutSeconds: 10 })).status).toBe(200);
  controller.abort();
  await vi.advanceTimersByTimeAsync(3_000);
  const job = execute.mock.calls[0][0];
  expect(job.body.remainingRunTimeoutMs).toBe(7_000);
  await vi.advanceTimersByTimeAsync(7_000);
  expect(job.signal?.aborted).toBe(true);
  const saved = action.mock.lastCall?.[1];
  expect(saved.report.outcome).toBe("incomplete");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(send).not.toHaveBeenCalled();
  expect(action.mock.lastCall?.[1]).toBe(saved);
});

it("returns an authorized replay even when the new-run budget is exhausted", async () => {
  const { request } = setup();
  const prior = { _id: "old", serverId: "server", requestedSuites: ["events", "protocol"] };
  query.mockResolvedValueOnce(prior).mockResolvedValueOnce(prior);
  limit.mockReturnValueOnce("No more starts");
  expect(await (await request()).json()).toMatchObject({ runId: "old", reused: true });
  expect((await request(undefined, { otherSuites: [] })).status).toBe(409);
  expect(limit).not.toHaveBeenCalled();
  expect((await request()).status).toBe(429);
  expect(mutation).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});

it.each<[string, (job: Parameters<typeof execute>[0]) => Promise<unknown>]>([
  ["a trigger", (job) => job.beforeTrigger!()],
  ["30 seconds", () => vi.advanceTimersByTimeAsync(30_000)],
])("after %s, renews a login and adds none to a request without one", async (_, wait) => {
  const send = vi.fn<typeof fetch>(async () => new Response());
  const { request } = setup(send);
  await request();
  await vi.advanceTimersByTimeAsync(0);
  const job = execute.mock.calls[0][0];
  await wait(job);
  const url = "https://test.example/mcp";
  await job.mcpFetch!(url, { headers: { Authorization: "Bearer first" } });
  await job.mcpFetch!(url, { headers: { Accept: "application/json" } });
  await job.mcpFetch!(new Request(url));
  expect(
    send.mock.calls.map(([, init]) =>
      new Headers(init?.headers).get("authorization"),
    ),
  ).toEqual(["Bearer renewed", null, null]);
  await expect(job.mcpFetch!("https://other.example/mcp")).rejects.toThrow(
    "limited to the selected server",
  );
});

it("persists a checkpoint before marking an interrupted job incomplete", async () => {
  const { request } = setup();
  execute.mockImplementationOnce(async (job) => {
    await job.onCheckComplete!({
      profile: DRAFT_PROFILE_ID,
      outcome: "passed",
      passed: true,
      summary: { passed: 0, failed: 0, warned: 0, skipped: 0 },
      durationMs: 100,
      checks: [],
      target: "server",
      overrides: [],
    });
    throw new Error("interrupted");
  });
  await request();
  await vi.advanceTimersByTimeAsync(0);
  expect(action.mock.calls.map(([, args]) => args.status)).toEqual([
    "running",
    "running",
  ]);
  expect(getFunctionName(mutation.mock.calls.at(-1)![0])).toBe(
    "conformanceRuns:cancelRun",
  );
});

it("refuses push and disabled launches before starting a run", async () => {
  const { request } = setup();
  expect(
    (await request(undefined, { checkIds: ["events-push-delivery"] })).status,
  ).toBe(400);
  enabled.mockResolvedValue(false);
  expect((await request()).status).toBe(403);
  expect(mutation).not.toHaveBeenCalled();
});

it("starts no run with a SHOULD check while conformance-events-push-and-shoulds is off", async () => {
  const { request } = setup();
  enabled.mockImplementation(
    async (_bearer, flag = CONFORMANCE_EVENTS_FLAG) =>
      flag === CONFORMANCE_EVENTS_FLAG,
  );
  const refused = await request(undefined, {
    checkIds: ["events-6", "events-22"],
  });
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({
    message: expect.stringContaining("conformance-events-push-and-shoulds"),
  });
  expect(mutation).not.toHaveBeenCalled();

  // The other checks need no second flag.
  const started = await request(undefined, { checkIds: ["events-6"] });
  expect(started.status).toBe(200);
  await vi.advanceTimersByTimeAsync(0);
  expect(execute.mock.lastCall?.[0].pushAndShoulds).toBe(false);
});

it("runs a SHOULD check once that flag is on, but no push-only one", async () => {
  const { request } = setup();
  expect((await request(undefined, { checkIds: ["events-1"] })).status).toBe(
    400,
  );
  expect((await request(undefined, { checkIds: ["events-22"] })).status).toBe(
    200,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.lastCall?.[0]).toMatchObject({
    pushAndShoulds: true,
    body: { checkIds: ["events-22"] },
  });
});
