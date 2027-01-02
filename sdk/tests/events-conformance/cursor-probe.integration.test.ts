/**
 * The raw requests of events-3 and events-4, read off the wire.
 *
 * They break one thing on purpose: `cursor` is left out (client rule C203).
 * The first tests hold them to the Lean probe model, the next one to MCPJam's
 * normal client, and the last ones to the client rules the rubric lists for
 * raw probes, whose texts are in `tests/client-rules/rules.ts`.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { subscribeWith } from "../../src/events-conformance/rules/cursor-probe.js";
import { events4 } from "../../src/events-conformance/rules/events-4.js";
import { decodeWebhookSecret } from "../../src/mcp-client-manager/events-ext.js";
import type { WireRequest } from "../client-rules/harness.js";
import { FIXTURE_EVENT_NAME } from "../support/dual-era-events.js";
import {
  answering,
  runRulesOnFixture,
  withEventsFixture,
} from "../support/events-rule-run.js";
import {
  itKeepsTheClientRules,
  methodOf,
  paramsOf,
} from "../support/events-raw-requests.js";
import { LeanCursorProbes } from "../verification/events-rule-table.js";
import { loadFixtureTable } from "../verification/lean-table.js";

const TRUSTED = "?eventsCaller=trusted";
const EVENT = { name: FIXTURE_EVENT_NAME, arguments: {} };

/** Every request each check sent, and the normal client's for comparison. */
const wire: Record<"events-3" | "events-4" | "normal", WireRequest[]> = {
  "events-3": [],
  "events-4": [],
  normal: [],
};

beforeAll(async () => {
  await Promise.all([
    ...(["events-3", "events-4"] as const).map((id) =>
      runRulesOnFixture({
        query: TRUSTED,
        sent: wire[id],
        config: { checkIds: [id] },
      })
    ),
    withEventsFixture(
      { query: TRUSTED, sent: wire.normal },
      async ({ manager, serverId, receiver }) => {
        const slot = await receiver!.allocateSlot({
          logicalSubscriptionId: "normal",
          idempotencyKey: "normal",
        });
        const params = { ...EVENT, cursor: null };
        await manager.pollServerEvents(serverId, params);
        await manager.subscribeServerEvents(serverId, {
          ...params,
          delivery: { url: slot.callbackUrl, secret: slot.secret! },
        });
        const controller = new AbortController();
        const stream = manager.openEventsStream(serverId, params, {
          signal: controller.signal,
          timeout: 5_000,
          onRequestId: () => controller.abort(),
          onRequestStreamEnd: () => {},
        });
        await expect(stream).rejects.toThrow();
      }
    ),
  ]);
}, 40_000);

/** A request as the Lean model describes it. */
function described(request: WireRequest) {
  const { _meta, cursor, ...rest } = paramsOf(request);
  return {
    method: methodOf(request),
    params: Object.keys(rest).sort(),
    cursor: cursor === undefined ? "absent" : cursor === null ? "null" : "set",
  };
}

/** What may differ between two sends of one request. */
function normalized(request: WireRequest) {
  const { cursor, delivery, ...params } = paramsOf(request);
  const { "content-length": _length, ...headers } = request.headers;
  return {
    headers,
    params: {
      ...params,
      ...(delivery
        ? { delivery: { ...delivery, url: "<url>", secret: "<secret>" } }
        : {}),
    },
  };
}

const starting = (requests: readonly WireRequest[]) =>
  requests.filter(
    (request) =>
      ["events/poll", "events/stream", "events/subscribe"].includes(
        methodOf(request) ?? ""
      ) && described(request).cursor !== "set"
  );

describe.each(["events-3", "events-4"] as const)("%s", (id) => {
  const model = loadFixtureTable(
    `${id}.json`,
    z.object({ probes: LeanCursorProbes })
  ).probes;

  it("sends the control and the probe of the Lean model in every mode", () => {
    const sent = starting(wire[id]).map(described);
    for (const { control, probe } of model) {
      expect(sent).toContainEqual(control);
      expect(sent).toContainEqual(probe);
    }
    const allowed = model.flatMap(({ control, probe }) => [control, probe]);
    for (const request of sent) expect(allowed).toContainEqual(request);
  });

  it("differs from the normal client's request only by the cursor", () => {
    for (const { control } of model) {
      const normal = wire.normal.find(
        (request) => methodOf(request) === control.method
      );
      expect(described(normal!)).toEqual(control);
      for (const request of starting(wire[id])) {
        if (methodOf(request) !== control.method) continue;
        expect(normalized(request)).toEqual(normalized(normal!));
      }
    }
  });

  itKeepsTheClientRules(id, wire[id]);

  it("C204, C205: every subscribe carries a whsec_ secret of 24 to 64 bytes", () => {
    const secrets = starting(wire[id])
      .filter((request) => methodOf(request) === "events/subscribe")
      .map((request) => paramsOf(request).delivery as { secret: string })
      .map(({ secret }) => decodeWebhookSecret(secret)?.length);
    expect(secrets.length).toBeGreaterThanOrEqual(2);
    for (const bytes of secrets) {
      expect(bytes).toBeGreaterThanOrEqual(24);
      expect(bytes).toBeLessThanOrEqual(64);
    }
  });
});

it("renews a webhook subscription again after a renewal that failed", async () => {
  const leaseMs = 1_000;
  let asked = 0;
  let received = 0;
  await runRulesOnFixture({
    query: TRUSTED,
    events: { ttlMs: leaseMs, autoEmitMs: 100 },
    connection: answering(({ method }) => {
      if (method !== "events/subscribe") return undefined;
      asked += 1;
      return asked === 2
        ? { error: { code: -32603, message: "busy" } }
        : undefined;
    }),
    checks: [
      {
        ...events4,
        modes: ["webhook"],
        async observe(ctx) {
          const { events } = await subscribeWith(ctx, { cursor: null });
          const ended = Date.now() + 3 * leaseMs;
          // The server stops when the lease it granted first is over.
          while (Date.now() < ended) {
            await ctx.sleep(50);
            received = (await events()).length;
          }
          return { legs: [] };
        },
      },
    ],
  });
  expect(asked).toBeGreaterThan(3);
  // One lease holds 10 events, and three hold about 30.
  expect(received).toBeGreaterThan(15);
}, 15_000);
