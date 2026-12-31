/**
 * `conformance-events-push-and-shoulds` on the local Events conformance route.
 * The rule checks that can only read a push stream wait for that flag, and so
 * do the ones for a SHOULD rule. The other rule checks do not.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { EVENTS_PUSH_CHECK_IDS, runEventsConformance } from "@mcpjam/sdk";
import {
  CONFORMANCE_EVENTS_FLAG,
  CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG,
} from "../../../../shared/client-feature-flags.js";
import eventsConformanceLocal from "../conformance-events.js";

const { flags } = vi.hoisted(() => ({ flags: new Set<string>() }));

vi.mock("../../../utils/conformance-events-rollout.js", () => ({
  resolveConformanceEventsRollout: async (
    _authorization: unknown,
    flag: string = "conformance-events-enabled",
  ) => flags.has(flag),
}));
vi.mock("@mcpjam/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mcpjam/sdk")>()),
  runEventsConformance: vi.fn(async () => ({ checks: [] })),
}));

const app = new Hono();
app.use("*", async (c, next) => {
  c.mcpClientManager = {} as typeof c.mcpClientManager;
  await next();
});
app.route("/", eventsConformanceLocal);

const post = (body: object) =>
  app.request("/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ serverId: "srv", ...body }),
  });
const ran = () => vi.mocked(runEventsConformance).mock.lastCall?.[0];

beforeEach(() => {
  flags.clear();
  flags.add(CONFORMANCE_EVENTS_FLAG);
  vi.mocked(runEventsConformance).mockClear();
});

it.each(["events-1", "events-22"])(
  "refuses %s, push-only or SHOULD, while the flag is off",
  async (id) => {
    const response = await post({ checkIds: ["events-3", id] });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      success: false,
      error:
        "Push-only and SHOULD Events checks are not enabled. Turn on the conformance-events-push-and-shoulds feature flag to run them in Inspector.",
    });
    expect(runEventsConformance).not.toHaveBeenCalled();
  },
);

it("leaves them out of a run that names no check", async () => {
  expect((await post({})).status).toBe(200);
  expect(ran()).toMatchObject({ ruleChecks: true, pushAndShoulds: false });
  expect(ran()).not.toHaveProperty("checkIds");

  // Push as a mode still means the checks that have another mode too.
  expect((await post({ modes: ["push"] })).status).toBe(200);
  expect(ran()?.checkIds).toEqual(["events-3", "events-4"]);
});

it("runs the other checks without the flag", async () => {
  expect((await post({ checkIds: ["events-5", "events-6"] })).status).toBe(200);
  expect(ran()).toMatchObject({
    pushAndShoulds: false,
    checkIds: ["events-5", "events-6"],
  });
});

it("runs them once the flag is on", async () => {
  flags.add(CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG);
  const checkIds = ["events-1", "events-2", "events-22", "events-23"];
  expect((await post({ checkIds })).status).toBe(200);
  expect(ran()).toMatchObject({
    ruleChecks: true,
    pushAndShoulds: true,
    checkIds,
  });

  expect((await post({ modes: ["push"] })).status).toBe(200);
  expect(ran()?.checkIds).toEqual([
    "events-1",
    "events-2",
    "events-3",
    "events-4",
  ]);
});

it("does not gate the original push checks", async () => {
  const [original] = EVENTS_PUSH_CHECK_IDS;
  expect((await post({ checkIds: [original] })).status).toBe(200);
  expect(ran()).toMatchObject({ ruleChecks: false, checkIds: [original] });
});

it("stays closed while Events conformance itself is off", async () => {
  flags.clear();
  flags.add(CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_FLAG);
  const response = await post({});
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({
    error: expect.stringContaining("conformance-events-enabled"),
  });
  expect(runEventsConformance).not.toHaveBeenCalled();
});

it("passes the remaining run budget to local Events and aborts an overdue check", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(runEventsConformance).mockImplementationOnce(() => new Promise(() => {}));
    const response = post({ checkIds: ["events-3"], runTimeoutSeconds: 10, remainingRunTimeoutMs: 300 });
    await vi.advanceTimersByTimeAsync(299);
    const args = ran();
    expect(args).toMatchObject({ runTimeoutSeconds: 10, remainingRunTimeoutMs: 300 });
    expect(args?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(args?.signal?.aborted).toBe(true);
    expect(await (await response).json()).toMatchObject({
      success: true, result: { outcome: "incomplete", timedOut: true },
    });
  } finally {
    vi.useRealTimers();
  }
});
