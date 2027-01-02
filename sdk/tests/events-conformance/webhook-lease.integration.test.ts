import { describe, expect, it } from "vitest";
import {
  FIXTURE_EMIT_TOOL,
  FIXTURE_EVENT_NAME,
} from "../support/dual-era-events.js";
import { answering, runRulesOnFixture } from "../support/events-rule-run.js";

const EMIT = {
  eventName: FIXTURE_EVENT_NAME,
  trigger: { kind: "tool", toolName: FIXTURE_EMIT_TOOL },
} as const;

describe.concurrent("webhook delivery leases", () => {
  it("requests the remaining run time, leaving the lease probes unchanged", async () => {
    const ttl: unknown[] = [];
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted&eventsTool=manual",
      connection: answering(({ method, params }) => {
        if (method === "events/subscribe") ttl.push(params?.ttlMs);
        return undefined;
      }),
      config: {
        checkIds: ["events-7", "events-19", "events-22"],
        checkInputs: { "events-19": EMIT },
      },
    });
    expect(result.checks.map(({ status }) => status)).toEqual([
      "passed",
      "passed",
      "passed",
    ]);
    expect(ttl).toHaveLength(4);
    expect(ttl).toEqual(expect.arrayContaining([undefined, 60_000, 3_600_000]));
    expect(
      ttl.filter(
        (value) =>
          typeof value === "number" && value > 290_000 && value <= 300_000
      )
    ).toHaveLength(1);
  });

  it.each(["trigger", "delivery"])(
    "renews a short grant during a slow %s",
    async (phase) => {
      const calls: string[] = [];
      const result = await runRulesOnFixture({
        query:
          "?eventsCaller=trusted&eventsTool=manual" +
          (phase === "delivery" ? "&eventsDelayMs=1600" : ""),
        connection: {
          baseFetch: async (input, init) => {
            const request = JSON.parse(String(init?.body ?? "{}"));
            if (request.method === "events/subscribe") {
              calls.push(request.method);
              // The fixture normally honors the requested TTL. Clamp the grant.
              request.params.ttlMs = 1000;
              return fetch(input, { ...init, body: JSON.stringify(request) });
            }
            if (request.method === "events/unsubscribe")
              calls.push(request.method);
            if (phase === "trigger" && request.method === "tools/call") {
              await new Promise((resolve) => setTimeout(resolve, 1600));
            }
            return fetch(input, init);
          },
        },
        config: {
          checkIds: ["events-21"],
          checkInputs: { "events-21": EMIT },
          runTimeoutSeconds: 4,
        },
      });
      expect(result.checks[0]?.status).toBe("passed");
      expect(
        calls.filter((method) => method === "events/subscribe").length
      ).toBeGreaterThan(1);
      expect(calls.at(-1)).toBe("events/unsubscribe");
      expect(result.cleanupErrors).toBeUndefined();
    }
  );

  it("cancels an in-flight renewal before unsubscribing", async () => {
    const order: string[] = [];
    const result = await runRulesOnFixture({
      query: "?eventsCaller=trusted&eventsDelayMs=1450",
      connection: {
        baseFetch: async (input, init) => {
          const request = JSON.parse(String(init?.body ?? "{}"));
          if (request.method === "events/subscribe") {
            if (order.length === 0) {
              order.push("subscribed");
              request.params.ttlMs = 2000;
              return fetch(input, { ...init, body: JSON.stringify(request) });
            }
            return new Promise<Response>((_, reject) => {
              init?.signal?.addEventListener(
                "abort",
                () => {
                  order.push("renewal cancelled");
                  reject(init.signal?.reason);
                },
                { once: true }
              );
            });
          }
          if (request.method === "events/unsubscribe")
            order.push("unsubscribed");
          return fetch(input, init);
        },
      },
      config: {
        checkIds: ["events-19"],
        checkInputs: { "events-19": EMIT },
        runTimeoutSeconds: 4,
      },
    });
    expect(result.checks[0]?.status).toBe("passed");
    expect(order).toEqual(["subscribed", "renewal cancelled", "unsubscribed"]);
    expect(result.cleanupErrors).toBeUndefined();
  });
});
