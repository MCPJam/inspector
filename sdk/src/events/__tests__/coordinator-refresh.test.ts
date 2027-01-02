import { describe, expect, it } from "vitest";
import { EventsCoordinator } from "../coordinator.js";
import { computeRetryAt } from "../coordinator-policy.js";
import { MemoryEventInbox } from "../memory-inbox.js";
import { DRAFT_PROFILE_ID } from "../profiles.js";
import { buildWebhookHeaders } from "../standard-webhooks.js";
import { generateWebhookSecret } from "../../mcp-client-manager/events-ext.js";
import type { EventsRpcPort, SubscriptionRecord } from "../types.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/**
 * Drives the coordinator the way the runtimes do: apply the patch, wait until
 * `nextActionAt`, step again for two grant lengths. Every grant lasts
 * `grantMs`, the server is unreachable for `outageMs` from the first refresh
 * attempt, and each successful response takes `responseDelayMs` to arrive.
 */
async function driveWebhook(
  outageMs: number,
  grantMs = HOUR,
  responseDelayMs = 0
) {
  let now = 0;
  let outageStart: number | undefined;
  const attempts: Array<{ at: number; ok: boolean }> = [];
  const rpc = {
    subscribe: async () => {
      if (attempts.length > 0 && outageStart === undefined) outageStart = now;
      const down = outageStart !== undefined && now < outageStart + outageMs;
      attempts.push({ at: now, ok: !down });
      if (down) throw new Error("fetch failed: ECONNRESET");
      const refreshBefore = new Date(now + grantMs).toISOString();
      now += responseDelayMs;
      return { id: "srv_sub", refreshBefore, cursor: null };
    },
  } as unknown as EventsRpcPort;
  const inbox = new MemoryEventInbox({ publicOrigin: "https://h" });
  const coordinator = new EventsCoordinator({
    rpc: async () => rpc,
    inbox: async () => inbox,
    clock: { now: () => now },
  });
  let record: SubscriptionRecord = {
    id: "esub_refresh",
    projectId: "p",
    environmentId: null,
    bindingKey: "b",
    serverId: "srv_1",
    profile: DRAFT_PROFILE_ID,
    eventName: "thing.happened",
    arguments: {},
    mode: "webhook",
    desiredState: "active",
    observedState: "pending",
    generation: 1,
    nextActionAt: 0,
    consecutiveFailures: 0,
  };
  let grantedUntil = 0;
  let lapsed = false;
  while (now < 2 * grantMs) {
    const outcome = await coordinator.step(record);
    record = {
      ...record,
      ...outcome.patch,
      nextActionAt: outcome.nextActionAt,
    };
    if (attempts[attempts.length - 1]!.ok) grantedUntil = record.refreshBefore!;
    if (outcome.nextActionAt >= grantedUntil) lapsed = true;
    now = Math.max(now, outcome.nextActionAt);
  }
  return { attempts, lapsed };
}

describe("webhook refresh before refreshBefore", () => {
  it("refreshes ahead of every grant while the server is healthy", async () => {
    const { attempts, lapsed } = await driveWebhook(0);
    expect(lapsed).toBe(false);
    expect(attempts.every((attempt) => attempt.ok)).toBe(true);
  });

  it("refreshes a grant shorter than the 1 s floor before it expires", async () => {
    const { attempts, lapsed } = await driveWebhook(0, 500);
    expect(lapsed).toBe(false);
    expect(attempts.length).toBeGreaterThan(2);
    expect(attempts.every((attempt) => attempt.ok)).toBe(true);
  });

  it("refreshes a 60 s grant twice per grant, even when responses take 2 s", async () => {
    // Before the fix the 60 s lead covered the whole grant, so each refresh
    // was due 1 s after its step started. A 2 s response made the next one
    // due on arrival: 60 subscribe calls in two grants.
    const { attempts, lapsed } = await driveWebhook(0, MINUTE, 2_000);
    expect(lapsed).toBe(false);
    expect(attempts.every((attempt) => attempt.ok)).toBe(true);
    expect(attempts.map((attempt) => attempt.at)).toEqual([
      0, 30_000, 60_000, 90_000,
    ]);
  });

  it("keeps retrying before refreshBefore through an outage that ends in time", async () => {
    // The first refresh is due at 54 min. Before the fix the backoff jumped
    // from 59.25 to 64.58 min and the 1 h grant lapsed.
    const { attempts, lapsed } = await driveWebhook(5.5 * MINUTE);
    expect(lapsed).toBe(false);
    const recovered = attempts.find((attempt, i) => i > 0 && attempt.ok)!;
    expect(recovered.at).toBeGreaterThanOrEqual(54 * MINUTE + 5.5 * MINUTE);
    expect(recovered.at).toBeLessThan(HOUR);
  });
});

describe("computeRetryAt", () => {
  it("cuts a backoff that would pass refreshBefore to half the remaining grant", () => {
    expect(
      computeRetryAt({
        now: 0,
        backoffMs: 10 * MINUTE,
        refreshBefore: 4 * MINUTE,
      })
    ).toBe(2 * MINUTE);
  });

  it("keeps the backoff when it already lands before refreshBefore", () => {
    expect(
      computeRetryAt({ now: 0, backoffMs: 5_000, refreshBefore: HOUR })
    ).toBe(5_000);
  });

  it("keeps the backoff past the deadline or for a grant with no expiry", () => {
    expect(
      computeRetryAt({ now: HOUR, backoffMs: 5_000, refreshBefore: HOUR })
    ).toBe(HOUR + 5_000);
    expect(
      computeRetryAt({ now: 0, backoffMs: 5_000, refreshBefore: null })
    ).toBe(5_000);
    expect(computeRetryAt({ now: 0, backoffMs: 5_000 })).toBe(5_000);
  });

  it("keeps every retry before refreshBefore as the deadline nears", () => {
    const refreshBefore = 4_000;
    const retries: number[] = [];
    let now = 0;
    for (;;) {
      const next = computeRetryAt({ now, backoffMs: 60_000, refreshBefore });
      if (next >= refreshBefore) break;
      retries.push(next);
      now = next;
    }
    expect(retries.length).toBeGreaterThan(0);
    expect(retries.length).toBeLessThanOrEqual(Math.ceil(Math.log2(4_000)));
    expect(retries.every((at) => at < refreshBefore)).toBe(true);
  });

  it("keeps the backoff once under 2 ms of the grant remain", () => {
    expect(computeRetryAt({ now: 0, backoffMs: 5_000, refreshBefore: 1 })).toBe(
      5_000
    );
  });
});

describe("MemoryEventInbox with a fixed webhook secret", () => {
  const FIXED = generateWebhookSecret();
  const baseRecord: SubscriptionRecord = {
    id: "esub_fixed",
    projectId: "p",
    environmentId: null,
    bindingKey: "b",
    serverId: "srv_1",
    profile: DRAFT_PROFILE_ID,
    eventName: "thing.happened",
    arguments: {},
    mode: "webhook",
    desiredState: "active",
    observedState: "pending",
    generation: 1,
    nextActionAt: 0,
    consecutiveFailures: 0,
  };

  function harness(webhookSecret: string | undefined) {
    const sent: string[] = [];
    const rpc = {
      subscribe: async (params: { delivery: { secret: string } }) => {
        sent.push(params.delivery.secret);
        return {
          id: "srv_sub",
          refreshBefore: new Date(60_000).toISOString(),
          cursor: null,
        };
      },
    } as unknown as EventsRpcPort;
    const inbox = new MemoryEventInbox({
      publicOrigin: "https://h",
      webhookSecret,
    });
    const coordinator = new EventsCoordinator({
      rpc: async () => rpc,
      inbox: async () => inbox,
      clock: { now: () => 0 },
    });
    return { sent, inbox, coordinator };
  }

  it("subscribes with the given secret and verifies deliveries signed with it", async () => {
    const { sent, inbox, coordinator } = harness(FIXED);
    const outcome = await coordinator.step(baseRecord);
    expect(outcome.patch.observedState).toBe("active");
    expect(sent).toEqual([FIXED]);

    const slotId = outcome.patch.slotId!;
    const body = JSON.stringify({
      eventId: "evt_1",
      name: "thing.happened",
      timestamp: "2026-12-01T00:00:00Z",
      data: {},
      cursor: null,
    });
    const sign = (secret: string, webhookId: string) =>
      buildWebhookHeaders({
        secrets: [secret],
        webhookId,
        timestampSeconds: Math.floor(Date.now() / 1000),
        body,
        subscriptionId: "srv_sub",
      });
    const signed = await sign(FIXED, "evt_1");
    // No challenge ever reached this slot: a gateway answered it upstream.
    expect(
      (await inbox.receive({ slotId, headers: signed, body })).status
    ).toBe(200);

    const other = await sign(generateWebhookSecret(), "evt_2");
    expect((await inbox.receive({ slotId, headers: other, body })).status).toBe(
      401
    );
  });

  it("keeps the same secret across refreshes", async () => {
    const { sent, coordinator } = harness(FIXED);
    let record = baseRecord;
    for (let i = 0; i < 3; i += 1) {
      const outcome = await coordinator.step(record);
      record = {
        ...record,
        ...outcome.patch,
        nextActionAt: outcome.nextActionAt,
      };
    }
    expect(sent).toEqual([FIXED, FIXED, FIXED]);
  });

  it("refuses to rotate rather than silently replace the secret", async () => {
    const { sent, inbox, coordinator } = harness(FIXED);
    const first = await coordinator.step(baseRecord);
    await expect(inbox.rotate(first.patch.slotId!)).rejects.toThrow(
      /fixed webhook secret/
    );
    // A requested rotation surfaces as a failed step, never a new secret.
    const requested = await coordinator.step({
      ...baseRecord,
      ...first.patch,
      observedState: "active",
      rotation: { phase: "requested", at: 0 },
    });
    expect(String(requested.patch.lastError?.message)).toMatch(
      /fixed webhook secret/
    );
    expect(sent).toEqual([FIXED]);
  });

  it("gives a replacement slot the same secret after the first one expires", async () => {
    // A first subscribe that keeps failing past the pending TTL makes the
    // coordinator allocate a new slot: the one path where a generated secret
    // would differ, so the one that proves the fixed secret is used.
    let now = 0;
    let down = true;
    const sent: string[] = [];
    const rpc = {
      subscribe: async (params: { delivery: { secret: string } }) => {
        sent.push(params.delivery.secret);
        if (down) throw new Error("fetch failed: ECONNRESET");
        return {
          id: "srv_sub",
          refreshBefore: new Date(now + HOUR).toISOString(),
          cursor: null,
        };
      },
    } as unknown as EventsRpcPort;
    const inbox = new MemoryEventInbox({
      publicOrigin: "https://h",
      webhookSecret: FIXED,
      pendingTtlMs: MINUTE,
      clock: { now: () => now },
    });
    const coordinator = new EventsCoordinator({
      rpc: async () => rpc,
      inbox: async () => inbox,
      clock: { now: () => now },
    });
    const failed = await coordinator.step(baseRecord);
    const firstSlot = failed.patch.slotId;
    // Without a first slot, the "replacement differs" check below would pass trivially.
    expect(firstSlot).toBeDefined();
    now += 2 * MINUTE;
    down = false;
    const recovered = await coordinator.step({
      ...baseRecord,
      ...failed.patch,
      nextActionAt: now,
    });
    expect(recovered.patch.observedState).toBe("active");
    expect(recovered.patch.slotId).toBeDefined();
    expect(recovered.patch.slotId).not.toBe(firstSlot);
    expect(sent).toEqual([FIXED, FIXED]);
    expect((await inbox.getSecret(recovered.patch.slotId!)).secret).toBe(FIXED);
  });

  it("rejects a malformed secret up front", () => {
    expect(
      () =>
        new MemoryEventInbox({
          publicOrigin: "https://h",
          webhookSecret: "whsec_short",
        })
    ).toThrow(/webhookSecret/);
  });
});
