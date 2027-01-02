/**
 * Batch 3, "failed deliveries": every row of the rubric for events-11 to
 * events-15, run the way the CLI runs it against the row's switch URL.
 */
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { BETA_PROFILE_ID } from "../../src/events/profiles.js";
import type { EventsRuleCheckId } from "../../src/events-conformance/rule-checks.js";
import { runEventsRuleConformance } from "../../src/events-conformance/rule-runner.js";
import { events12 } from "../../src/events-conformance/rules/events-12.js";
import { FIXTURE_EMIT_TOOL } from "../support/dual-era-events.js";
import {
  deliverToReceiver,
  rubricStatus,
  runRulesOnFixture,
  withEventsFixture,
} from "../support/events-rule-run.js";

type Row = [
  id: EventsRuleCheckId,
  row: string,
  query: string,
  expected: "Pass" | "Fail" | "Skip" | "Warning",
  message: RegExp,
];

const BATCH: EventsRuleCheckId[] = [
  "events-11",
  "events-12",
  "events-13",
  "events-14",
  "events-15",
];
const TRUSTED = "?eventsCaller=trusted";
const broken = (how: string) => `${TRUSTED}&webhook=${how}`;
/** The whole message of events-12, so none of the server's words fit in. */
const HIDDEN =
  /^lastError is not one of connection_refused, timeout, tls_error, http_4xx, http_5xx, challenge_failed\. Its value is hidden, because it may hold a secret$/;

const ROWS: Row[] = [
  [
    "events-11",
    "P1",
    TRUSTED,
    "Pass",
    /not send the event again after a 410, .*; the next event came$/,
  ],
  [
    "events-11",
    "F1",
    broken("retry-410"),
    "Fail",
    /410.*sent that event again/,
  ],
  ["events-11", "F2", broken("drop-410"), "Fail", /got no more events/],
  ["events-12", "P1", TRUSTED, "Pass", /^lastError is "http_5xx"$/],
  ["events-12", "F1", broken("error-other-word"), "Fail", HIDDEN],
  ["events-12", "S2", broken("no-status"), "Skip", /has no deliveryStatus/],
  ["events-13", "P1", TRUSTED, "Pass", /holds nothing/],
  ["events-13", "F1", broken("error-raw-body"), "Fail", /endpoint's body$/],
  [
    "events-13",
    "F2",
    broken("error-status-line"),
    "Fail",
    /endpoint's status line$/,
  ],
  ["events-13", "S2", broken("no-status"), "Skip", /has no deliveryStatus/],
  ["events-14", "P1", TRUSTED, "Pass", /new webhook-timestamp/],
  ["events-14", "F1", broken("retry-stale"), "Fail", /same webhook-timestamp/],
  [
    "events-14",
    "F2",
    broken("retry-old-signature"),
    "Fail",
    /signature of a retry is wrong/,
  ],
  ["events-14", "S2", broken("no-retry"), "Skip", /not send the event again/],
  ["events-15", "P1", TRUSTED, "Pass", /not send the event again after a 413/],
  [
    "events-15",
    "F1",
    broken("retry-413"),
    "Fail",
    /413.*sent that event again/,
  ],
  ...([11, 12, 13, 14, 15] as const).flatMap((n): Row[] => [
    [`events-${n}`, "S1", "?off=events", "Skip", /does not declare/],
    [`events-${n}`, "W1", "?error=events/list", "Warning", /-32603/],
  ]),
];

describe.concurrent("batch 3 of the Events rule checks", () => {
  it.each(ROWS)(
    "%s %s: %s is a %s",
    async (id, _row, query, expected, message) => {
      const result = await runRulesOnFixture({
        query,
        config: { checkIds: [id] },
      });
      expect(result.checks).toHaveLength(1);
      const [check] = result.checks;
      expect(check!.message).toMatch(message);
      expect(rubricStatus(check!)).toBe(expected);
      expect(result.cleanupErrors).toBeUndefined();
    },
    45_000
  );

  it.each([
    ["HTTP/1.1 500 ", "Fail"],
    ["HTTP/1.0 500 Internal Server Error", "Fail"],
    ["HTTP/1.1 503 Service Unavailable", "Pass"],
    ["http_5xx", "Pass"],
    ["HTTP 500", "Pass"],
    ["HTTP/1.1 5000", "Pass"],
  ] as const)(
    "events-13 without a status marker: %s",
    async (lastError, expected) => {
      const result = await runRulesOnFixture({
        query: broken("error-raw-body"),
        config: { checkIds: ["events-13"] },
        events: {
          deliveryFetch: async (input, init) => {
            const response = await deliverToReceiver(input, init);
            if (response.status !== 500) return response;
            await response.body?.cancel();
            return new Response(lastError, { status: 500 });
          },
        },
      });
      const check = result.checks[0]!;
      expect(rubricStatus(check)).toBe(expected);
      if (expected === "Fail") {
        expect(check.message).toMatch(/endpoint's status line$/);
        expect(check.message).not.toContain(lastError);
      }
    }
  );

  it.each(["events-11", "events-15"] as const)(
    "%s: a server that never retries shows nothing",
    async (id) => {
      const result = await runRulesOnFixture({
        query: broken("no-retry"),
        config: { checkIds: [id] },
      });
      expect(result.checks).toHaveLength(1);
      const [check] = result.checks;
      expect(check!.message).toMatch(/after a 503 either/);
      expect(rubricStatus(check!)).toBe("Skip");
    },
    45_000
  );

  it("events-11 does not blame the server for an event from before its subscription", async () => {
    let publish = async (_note: string): Promise<unknown> => undefined;
    let subscribes = 0;
    await withEventsFixture(
      {
        query: TRUSTED,
        events: {
          autoEmitMs: 0,
          // This event is slow: it arrives after the endpoint sent its 410.
          deliveryFetch: async (input, init) => {
            if (String(init?.body).includes('"early"')) await delay(1_000);
            return deliverToReceiver(input, init);
          },
        },
        connection: {
          baseFetch: async (input, init) => {
            const second =
              String(init?.body).includes('"events/subscribe"') &&
              (subscribes += 1) === 2;
            if (second) await publish("early");
            return fetch(input, init);
          },
        },
      },
      async ({ manager, serverId, receiver }) => {
        publish = (note) =>
          manager.executeTool(serverId, FIXTURE_EMIT_TOOL, { note });
        let triggered = false;
        const result = await runEventsRuleConformance({
          manager,
          serverId,
          profile: BETA_PROFILE_ID,
          receiver,
          checkIds: ["events-11"],
          waitForEventMs: 1_000,
          // Only the event that gets the 410: no other one comes after it.
          triggerEvent: async () => {
            if (!triggered) await publish("refused");
            triggered = true;
          },
        });
        expect(result.checks).toHaveLength(1);
        expect(subscribes).toBeGreaterThanOrEqual(2);
        expect(result.checks[0]).toMatchObject({ status: "passed" });
      }
    );
  }, 30_000);

  it.each([
    "no delivery for the login token eyJhbGciOi",
    "http_5xx: Bearer eyJhbGciOi",
    { error: "eyJhbGciOi" },
  ])("events-12 shows nothing of the lastError %j", (lastError) => {
    const { verdict, message } = events12.grade({ kind: "error", lastError });
    expect(verdict).toBe("failed");
    expect(message).toMatch(HIDDEN);
  });

  it("is a Warning when no event is delivered", async () => {
    const result = await runRulesOnFixture({
      query: TRUSTED,
      events: { autoEmitMs: 60_000 },
      config: { checkIds: BATCH, runTimeoutSeconds: 1 },
    });
    expect(result.checks).toHaveLength(BATCH.length);
    expect(result.timedOut).toBe(true);
    for (const [index, check] of result.checks.entries()) {
      expect(check.details).toMatchObject({
        interruption: index === 0 ? "interrupted" : "not started",
      });
      expect(rubricStatus(check)).toBe("Warning");
    }
  }, 30_000);

  it("is a Warning with a receiver that can only accept deliveries", async () => {
    await withEventsFixture(
      { query: TRUSTED },
      async ({ manager, serverId, receiver }) => {
        const result = await runEventsRuleConformance({
          manager,
          serverId,
          profile: BETA_PROFILE_ID,
          receiver: { ...receiver!, answerEvents: undefined },
          checkIds: BATCH,
        });
        expect(result.checks).toHaveLength(BATCH.length);
        for (const check of result.checks) {
          expect(check.message).toMatch(/can only accept deliveries/);
          expect(rubricStatus(check)).toBe("Warning");
        }
      }
    );
  }, 30_000);
});
