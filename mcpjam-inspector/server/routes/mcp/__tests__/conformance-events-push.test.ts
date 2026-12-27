/**
 * `conformance-events-push` on the local Events conformance route. MCPJam's
 * Events have no push delivery, so the rule checks that can only read a push
 * stream wait for that flag. A check with another mode does not.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { EVENTS_PUSH_CHECK_IDS, runEventsConformance } from "@mcpjam/sdk";
import {
  CONFORMANCE_EVENTS_FLAG,
  CONFORMANCE_EVENTS_PUSH_FLAG,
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

it("refuses a push-only rule check while the push flag is off", async () => {
  const response = await post({ checkIds: ["events-3", "events-1"] });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    success: false,
    error:
      "Push-only Events checks are not enabled. Turn on the conformance-events-push feature flag to run them in Inspector.",
  });
  expect(runEventsConformance).not.toHaveBeenCalled();
});

it("leaves the push-only checks out of a run that names none", async () => {
  expect((await post({})).status).toBe(200);
  expect(ran()).toMatchObject({ ruleChecks: true, pushChecks: false });
  expect(ran()).not.toHaveProperty("checkIds");

  // Push as a mode still means the checks that have another mode too.
  expect((await post({ modes: ["push"] })).status).toBe(200);
  expect(ran()?.checkIds).toEqual(["events-3", "events-4", "events-5"]);
});

it("runs a check with another mode without the push flag", async () => {
  expect((await post({ checkIds: ["events-5", "events-6"] })).status).toBe(200);
  expect(ran()).toMatchObject({
    pushChecks: false,
    checkIds: ["events-5", "events-6"],
  });
});

it("runs the push-only checks once the push flag is on", async () => {
  flags.add(CONFORMANCE_EVENTS_PUSH_FLAG);
  expect((await post({ checkIds: ["events-1", "events-2"] })).status).toBe(200);
  expect(ran()).toMatchObject({
    ruleChecks: true,
    pushChecks: true,
    checkIds: ["events-1", "events-2"],
  });

  expect((await post({ modes: ["push"] })).status).toBe(200);
  expect(ran()?.checkIds).toEqual([
    "events-1",
    "events-2",
    "events-3",
    "events-4",
    "events-5",
  ]);
});

it("does not gate the original push checks", async () => {
  const [original] = EVENTS_PUSH_CHECK_IDS;
  expect((await post({ checkIds: [original] })).status).toBe(200);
  expect(ran()).toMatchObject({ ruleChecks: false, checkIds: [original] });
});

it("stays closed while Events conformance itself is off", async () => {
  flags.clear();
  flags.add(CONFORMANCE_EVENTS_PUSH_FLAG);
  const response = await post({});
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({
    error: expect.stringContaining("conformance-events-enabled"),
  });
  expect(runEventsConformance).not.toHaveBeenCalled();
});
