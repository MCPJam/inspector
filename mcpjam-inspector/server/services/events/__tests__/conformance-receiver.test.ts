import { describe, expect, it, vi } from "vitest";
import { createHostedEventsConformanceReceiver } from "../conformance-receiver.js";

describe("createHostedEventsConformanceReceiver", () => {
  it("allocates isolated conformance slots, configures probes, reads observations, and cleans up", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });

      if (url.endsWith("/slots")) {
        return new Response(
          JSON.stringify({
            slotId: "aaaaaaaaaaaaaaaaaaaaaaaaaa",
            callbackUrl: "https://hooks.mcpjam.com/i/testinbox/s/aaaaaaaaaaaaaaaaaaaaaaaaaa",
            secret: "whsec_testsecret",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/conformance-observations")) {
        return new Response(
          JSON.stringify({
            observations: [
              {
                slotId: "aaaaaaaaaaaaaaaaaaaaaaaaaa",
                at: 1000,
                bodyKind: "event",
                status: 200,
                contentType: "application/json",
                bodyBytes: 42,
                webhookId: "evt_1",
                subscriptionIdHeader: "sub_1",
                eventId: "evt_1",
                eventName: "comment.created",
              },
            ],
            rejections: [],
            redirectHits: ["/i/testinbox/redirect-target/aaaaaaaaaaaaaaaaaaaaaaaaaa"],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const receiver = createHostedEventsConformanceReceiver({
      baseUrl: "https://hooks.mcpjam.com",
      adminToken: "admin-token-01234567890123456789012345678901",
      inboxId: "abcdefghijklmnopqrstuvwxyz",
      fetch: mockFetch as unknown as typeof fetch,
    });

    expect(receiver.insecure).toBe(false);
    const slot = await receiver.allocateSlot({
      logicalSubscriptionId: "conf_1",
      idempotencyKey: "key_1",
    });
    expect(slot.slotId).toBe("aaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(calls[0]?.body).toMatchObject({
      dispatch: false,
      conformance: true,
    });

    await receiver.reconcile(slot.slotId, "srv_sub_1");
    await receiver.refuseChallenge(slot.slotId);
    await receiver.redirect(slot.slotId);

    const obs = await receiver.getObservations(slot.slotId);
    expect(obs).toHaveLength(1);
    expect(obs[0]?.eventName).toBe("comment.created");

    const hits = await receiver.getRedirectHits(slot.slotId);
    expect(hits).toHaveLength(1);

    await receiver.close();
    expect(calls.some((c) => c.url.endsWith("/remove"))).toBe(true);
  });
});
