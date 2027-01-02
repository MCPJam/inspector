import { describe, expect, it } from "vitest";
import { runEventsConformance } from "../../src/events-conformance/runner.js";
import { BETA_PROFILE_ID } from "../../src/events/profiles.js";
import {
  FIXTURE_EMIT_TOOL,
  FIXTURE_EVENT_NAME,
} from "../support/dual-era-events.js";
import {
  deliverToReceiver,
  withEventsFixture,
} from "../support/events-rule-run.js";

const first = "events-delivery-signature";
const emit = {
  eventName: FIXTURE_EVENT_NAME,
  trigger: { kind: "tool", toolName: FIXTURE_EMIT_TOOL },
} as const;

describe.concurrent("original Events delivery checks", () => {
  it.each([
    "events-poll-delivery",
    "events-push-delivery",
    "events-delivery-content-type",
  ] as const)(
    "a repeated webhook cannot satisfy %s",
    async (second) => {
      const result = await withEventsFixture(
        { query: "?eventsCaller=trusted&eventsDuplicateMs=500" },
        (fixture) =>
          runEventsConformance({
            ...fixture,
            ruleChecks: false,
            profile: BETA_PROFILE_ID,
            runTimeoutSeconds: 2,
            checkIds: [first, second],
            checkInputs: {
              [first]: emit,
              [second]: {
                eventName: FIXTURE_EVENT_NAME,
                trigger: { kind: "wait" },
              },
            },
          })
      );
      expect(result.checks.find((check) => check.id === first)?.status).toBe(
        "passed"
      );
      expect(result.checks.find((check) => check.id === second)).toMatchObject({
        status: "skipped",
        details: { interruption: "interrupted" },
      });
      expect(result.timedOut).toBe(true);
    },
    10_000
  );

  it("keeps waiting after a repeat and grades the new delivery", async () => {
    const second = "events-delivery-content-type";
    const posts: Array<{ id: string; url: string }> = [];
    const result = await withEventsFixture(
      {
        query: "?eventsCaller=trusted&eventsDelayMs=900&eventsDuplicateMs=400",
        events: {
          deliveryFetch: async (input, init) => {
            const { eventId } = JSON.parse(String(init?.body));
            if (eventId) posts.push({ id: eventId, url: String(input) });
            return deliverToReceiver(input, init);
          },
        },
      },
      (fixture) =>
        runEventsConformance({
          ...fixture,
          ruleChecks: false,
          profile: BETA_PROFILE_ID,
          runTimeoutSeconds: 4,
          checkIds: [first, second],
          checkInputs: { [first]: emit, [second]: emit },
        })
    );
    expect(posts[1]?.id).toBe(posts[0]?.id);
    expect(posts[1]?.url).not.toBe(posts[0]?.url);
    expect(posts[2]?.url).toBe(posts[1]?.url);
    expect(posts[2]?.id).not.toBe(posts[0]?.id);
    expect(result.checks.map((check) => check.status)).toEqual([
      "passed",
      "passed",
    ]);
    expect(result.byCheck?.[first]?.delivery?.eventId).toBe(posts[0]?.id);
    expect(result.byCheck?.[second]?.delivery?.eventId).toBe(posts[2]?.id);
  }, 10_000);
});
