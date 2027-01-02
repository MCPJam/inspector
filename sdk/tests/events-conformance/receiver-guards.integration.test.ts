/**
 * What the checks that need a wrong answer do with a receiver that does not
 * give it, such as an older `hooks.mcpjam.com`, or with one whose clock is off.
 * Neither may change what a check says about a server.
 */
import { describe, expect, it } from "vitest";
import { BETA_PROFILE_ID } from "../../src/events/profiles.js";
import type { EventsConformanceReceiverPort } from "../../src/events-conformance/receiver.js";
import type { EventsRuleCheckId } from "../../src/events-conformance/rule-checks.js";
import { runEventsRuleConformance } from "../../src/events-conformance/rule-runner.js";
import { rubricStatus, withEventsFixture } from "../support/events-rule-run.js";

const TRUSTED = "?eventsCaller=trusted";

async function runWith(
  id: EventsRuleCheckId,
  change: (
    receiver: EventsConformanceReceiverPort
  ) => Partial<EventsConformanceReceiverPort>,
  webhook?: string
) {
  return withEventsFixture(
    { query: webhook ? `${TRUSTED}&webhook=${webhook}` : TRUSTED },
    async ({ manager, serverId, receiver }) => {
      const { checks } = await runEventsRuleConformance({
        manager,
        serverId,
        profile: BETA_PROFILE_ID,
        receiver: { ...receiver!, ...change(receiver!) },
        checkIds: [id],
      });
      expect(checks).toHaveLength(1);
      return { status: rubricStatus(checks[0]!), message: checks[0]!.message };
    }
  );
}

describe.concurrent("a receiver that says OK and then accepts", () => {
  it.each([
    ["events-11", "an event", 410],
    ["events-12", "an event", 500],
    ["events-13", "an event", 500],
    ["events-14", "an event", 503],
    ["events-15", "an event", 413],
    ["events-16", "an event", 302],
    ["events-18", "a challenge", 302],
  ] as const)(
    "%s is a Warning",
    async (id, what, asked) => {
      const { status, message } = await runWith(id, () => ({
        answerEvents: () => {},
        answerChallenge: () => {},
      }));
      expect(message).toMatch(
        new RegExp(`answered ${what} with 200, not with the ${asked} `)
      );
      expect(status).toBe("Warning");
    },
    30_000
  );

  it.each(["events-11", "events-15"] as const)(
    "%s is a Warning when only its second URL accepts",
    async (id) => {
      const { status, message } = await runWith(id, (receiver) => ({
        answerEvents: (slotId, answer, scope) =>
          answer.status === 503
            ? undefined
            : receiver.answerEvents!(slotId, answer, scope),
      }));
      expect(message).toMatch(/answered an event with 200, not with the 503 /);
      expect(status).toBe("Warning");
    },
    30_000
  );
});

describe.concurrent("a receiver whose clock is off", () => {
  const ROWS: Array<[EventsRuleCheckId, string | undefined, string]> = [
    ["events-11", undefined, "Pass"],
    ["events-11", "retry-410", "Fail"],
    ["events-11", "drop-410", "Fail"],
    ["events-11", "no-retry", "Skip"],
    ["events-14", undefined, "Pass"],
    ["events-14", "retry-stale", "Fail"],
    ["events-15", undefined, "Pass"],
    ["events-15", "retry-413", "Fail"],
  ];
  it.each(
    ROWS.flatMap((row) => [-5_000, 5_000].map((ms) => [...row, ms] as const))
  )(
    "%s with webhook=%s is a %s when it is off by %s ms",
    async (id, webhook, expected, ms) => {
      const { status } = await runWith(
        id,
        (receiver) => ({
          getObservations: async (slotId) =>
            (await receiver.getObservations(slotId)).map((seen) => ({
              ...seen,
              at: seen.at + ms,
            })),
        }),
        webhook
      );
      expect(status).toBe(expected);
    },
    45_000
  );
});

it.each([-5_000, 5_000])(
  "sees a late retry of a refused event with a clock that is off by %s ms",
  async (ms) => {
    const { status, message } = await runWith(
      "events-11",
      (receiver) => {
        let refused = "";
        let retried = Number.POSITIVE_INFINITY;
        return {
          answerEvents: (slotId, answer, scope) => {
            if (answer.status === 410) refused = slotId;
            return receiver.answerEvents!(slotId, answer, scope);
          },
          // The refused event comes again, but only a while after the one
          // that got a 503. The check has to wait for it.
          getObservations: async (slotId) => {
            const seen = await receiver.getObservations(slotId);
            const late = Date.now() < retried + 600;
            const events = seen.filter(({ bodyKind }) => bodyKind === "event");
            if (slotId !== refused && events.length > 1) {
              retried = Math.min(retried, Date.now());
            }
            return (slotId === refused && late ? events.slice(0, 1) : seen).map(
              (event) => ({ ...event, at: event.at + ms })
            );
          },
        };
      },
      "retry-410"
    );
    expect(message).toMatch(/410.*sent that event again/);
    expect(status).toBe("Fail");
  },
  30_000
);

it("events-13 names only what the receiver could mark", async () => {
  const messages = await Promise.all(
    [true, undefined].map(async (sendsStatusText) => {
      const { status, message } = await runWith("events-13", () => ({
        sendsStatusText,
      }));
      expect(status).toBe("Pass");
      return message;
    })
  );
  expect(messages).toEqual([
    "lastError holds nothing of the endpoint's body, header or status line",
    "lastError holds nothing of the endpoint's body or header",
  ]);
}, 30_000);

it("says so when the server cannot reach the webhook URL", async () => {
  const { status, message } = await runWith("events-21", (receiver) => ({
    allocateSlot: async (args) => ({
      ...(await receiver.allocateSlot(args)),
      // Nothing listens on port 1.
      callbackUrl: "https://127.0.0.1:1/i/a/s/b",
    }),
  }));
  expect(status).toBe("Warning");
  expect(message).toBe(
    "a normal events/subscribe was refused with -32027. The server could not reach the webhook URL, or could not verify it"
  );
}, 30_000);
