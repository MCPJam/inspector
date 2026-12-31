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

const post = (body: object, accept = "application/json", signal?: AbortSignal) =>
  app.request("/", {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", accept },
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

it("streams local progress without waiting for the last Events check", async () => {
  vi.useFakeTimers();
  try {
    vi.mocked(runEventsConformance).mockImplementationOnce(async (job) => {
      job.onCheckStart!("events-3");
      await job.onCheckComplete!({
        profile: job.profile, target: "srv", overrides: [],
        outcome: "passed", passed: true, durationMs: 10,
        summary: { passed: 1, failed: 0, warned: 0, skipped: 0 },
        checks: [{ id: "events-3", title: "First", strength: "MUST", status: "passed", message: "Passed", durationMs: 10 }],
      });
      job.onCheckStart!("events-4");
      const first = {
        groupId: "events-4_1", eventName: "order", modes: ["poll" as const],
        triggerKind: "tool" as const, label: "trigger", status: "completed" as const,
      };
      job.onTriggerUpdate!([first]);
      job.onTriggerUpdate!([first, { ...first, groupId: "events-4_2", status: "started" }]);
      return new Promise(() => {});
    });
    const response = await post({
      checkIds: ["events-3", "events-4", "events-5"],
      runTimeoutSeconds: 1,
    }, "text/event-stream");
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    const read = async () => JSON.parse(
      new TextDecoder().decode((await reader.read()).value).replace(/^data: /, ""),
    );
    expect(await read()).toEqual({ started: "events-3" });
    expect(await read()).toMatchObject({ partial: { checks: [{ id: "events-3", status: "passed" }] } });
    expect(await read()).toEqual({ started: "events-4" });
    expect(await read()).toMatchObject({ triggers: [{ groupId: "events-4_1" }] });
    expect(await read()).toMatchObject({ triggers: [{ groupId: "events-4_2" }] });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await read()).toMatchObject({
      result: { timedOut: true, triggers: [
        { groupId: "events-4_1", status: "completed" },
        { groupId: "events-4_2", status: "cancelled" },
      ], checks: [
        { id: "events-3", status: "passed" },
        { id: "events-4", details: { interruption: "interrupted" } },
        { id: "events-5", details: { interruption: "not started" } },
      ] },
    });
  } finally {
    vi.useRealTimers();
  }
});

it.each(["tool", "url"] as const)("reports early cancellation of a stalled %s trigger", async (triggerKind) => {
  vi.useFakeTimers();
  try {
    const cancel = new AbortController();
    vi.mocked(runEventsConformance).mockImplementationOnce(async (job) => {
      job.onCheckStart!("events-3");
      job.onTriggerUpdate!([{
        groupId: "events-3", eventName: "order", modes: ["poll"],
        triggerKind, label: "trigger", status: "started",
      }]);
      return new Promise(() => {});
    });
    const response = post({ checkIds: ["events-3"] }, "application/json", cancel.signal);
    await vi.advanceTimersByTimeAsync(100);
    cancel.abort();
    const result = await response;
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      success: true,
      result: {
        cancelled: true, durationMs: 100, outcome: "incomplete", passed: false,
        triggers: [{ status: "cancelled", note: expect.stringContaining("unknown") }],
        checks: [{ id: "events-3", message: "Run cancelled (interrupted)" }],
      },
    });
  } finally {
    vi.useRealTimers();
  }
});
