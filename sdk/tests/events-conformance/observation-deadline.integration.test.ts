import { describe, expect, it } from "vitest";
import {
  FIXTURE_EMIT_TOOL,
  FIXTURE_EVENT_NAME,
} from "../support/dual-era-events.js";
import {
  answering,
  deliverToReceiver,
  runRulesOnFixture,
} from "../support/events-rule-run.js";

const EMIT = {
  eventName: FIXTURE_EVENT_NAME,
  trigger: { kind: "tool", toolName: FIXTURE_EMIT_TOOL },
  // Old clients still send this. Only the overall run limits delivery.
  waitForEventMs: 100,
} as const;

describe.concurrent("Events delivery within a run", () => {
  it("retries a failed explicit unsubscribe during cleanup", async () => {
    let attempts = 0;
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted&eventsTool=manual",
      connection: answering(({ method }) => {
        if (method === "events/unsubscribe" && ++attempts === 1) {
          return { error: { code: -32603, message: "try again" } };
        }
        return undefined;
      }),
      config: {
        checkIds: ["events-3"],
        deliveryModes: ["webhook"],
        checkInputs: { "events-3": EMIT },
        runTimeoutSeconds: 3,
      },
    });
    expect(result.checks[0]?.message).toMatch(/unsubscribe failed/);
    expect(attempts).toBe(2);
    expect(result.cleanupErrors).toBeUndefined();
  });

  it("unsubscribes when cancellation interrupts the subscribe reply", async () => {
    const controller = new AbortController();
    let removed = 0;
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted&eventsTool=manual",
      connection: {
        baseFetch: async (input, init) => {
          const { method } = JSON.parse(String(init?.body ?? "{}"));
          const reply = await fetch(input, init);
          if (method === "events/subscribe") controller.abort();
          if (method === "events/unsubscribe" && reply.ok) removed++;
          return reply;
        },
      },
      config: {
        checkIds: ["events-19"],
        checkInputs: { "events-19": EMIT },
        runTimeoutSeconds: 3,
        signal: controller.signal,
      },
    });
    expect(result.cancelled).toBe(true);
    expect(result.triggers).toBeUndefined();
    expect(removed).toBe(1);
    expect(result.cleanupErrors).toBeUndefined();
  });

  it("events-17 waits seven seconds for delivery, then watches for two more", async () => {
    const start = Date.now();
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted&eventsDelayMs=7000",
      config: {
        checkIds: ["events-17"],
        checkInputs: { "events-17": EMIT },
        waitForEventMs: 100,
        runTimeoutSeconds: 10,
      },
    });
    expect(result.checks[0]?.status).toBe("passed");
    expect(Date.now() - start).toBeGreaterThanOrEqual(9_000);
  }, 20_000);

  it("events-17 fails on a forbidden delivery even if the control never arrives", async () => {
    let confirmed: string | undefined;
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted&eventsTool=manual&webhook=ignore-challenge",
      events: {
        deliveryFetch: async (input, init) => {
          confirmed ??= String(input);
          if (
            confirmed === String(input) &&
            JSON.parse(String(init?.body)).eventId
          ) {
            return new Response(null, { status: 202 });
          }
          return deliverToReceiver(input, init);
        },
      },
      config: {
        checkIds: ["events-17"],
        checkInputs: { "events-17": EMIT },
        runTimeoutSeconds: 3,
      },
    });
    expect(result.checks[0]?.status).toBe("failed");
    expect(result.checks[0]?.message).toMatch(/wrong answer/);
  });

  it("events-17 catches a forbidden delivery during the observation window", async () => {
    const result = await runRulesOnFixture({
      query:
        "?eventsCaller=trusted&webhook=ignore-challenge&eventsForbiddenDelayMs=500",
      config: {
        checkIds: ["events-17"],
        checkInputs: { "events-17": EMIT },
        runTimeoutSeconds: 3,
      },
    });
    expect(result.checks[0]?.status).toBe("failed");
  });

  it.each(["events-16", "events-17", "events-18"] as const)(
    "%s cannot pass after only part of its observation window",
    async (id) => {
      const result = await runRulesOnFixture({
        query: "?eventsCaller=trusted&eventsTool=manual",
        config: {
          checkIds: [id],
          checkInputs: { [id]: EMIT },
          runTimeoutSeconds: 1,
        },
      });
      expect(result.timedOut).toBe(true);
      expect(result.checks[0]).toMatchObject({
        status: "skipped",
        details: { interruption: "interrupted" },
      });
    }
  );

  it("events-2 cannot fail before three quiet heartbeat periods", async () => {
    const result = await runRulesOnFixture({
      query: "?eventsStream=no-heartbeat",
      config: { checkIds: ["events-2"], remainingRunTimeoutMs: 400 },
    });
    expect(result.timedOut).toBe(true);
    expect(result.checks[0]?.status).toBe("skipped");
  });

  it.each([false, true])(
    "a repeat from events-19 cannot satisfy events-21 (new trigger: %s)",
    async (fresh) => {
      const deliveries: Array<{ url: string; id: string }> = [];
      const result = await runRulesOnFixture({
        query: "?eventsCaller=trusted&eventsDelayMs=900&eventsDuplicateMs=400",
        events: {
          deliveryFetch: async (input, init) => {
            const { eventId } = JSON.parse(String(init?.body));
            if (eventId) deliveries.push({ url: String(input), id: eventId });
            return deliverToReceiver(input, init);
          },
        },
        config: {
          checkIds: ["events-19", "events-21"],
          checkInputs: {
            "events-19": EMIT,
            ...(fresh ? { "events-21": EMIT } : {}),
          },
          runTimeoutSeconds: 3,
        },
      });
      // The old ID really did reach the second check on its own URL.
      expect(deliveries[1]?.id).toBe(deliveries[0]?.id);
      expect(deliveries[1]?.url).not.toBe(deliveries[0]?.url);
      expect(result.checks[0]?.status).toBe("passed");
      if (fresh) {
        expect(deliveries[2]?.url).toBe(deliveries[1]?.url);
        expect(deliveries[2]?.id).not.toBe(deliveries[0]?.id);
        expect(result.checks[1]?.status).toBe("passed");
      } else {
        expect(result.timedOut).toBe(true);
        expect(result.checks[1]?.details).toMatchObject({
          interruption: "interrupted",
        });
      }
    },
    10_000
  );
});
