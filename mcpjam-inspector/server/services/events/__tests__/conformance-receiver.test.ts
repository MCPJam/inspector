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
    expect(receiver.observationPollIntervalMs).toBe(500);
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

it("resumes the isolated admin stream and closes it on the first delivery", async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream({
    start(controller) {
      for (const part of ["retry: 500\n\n: keepalive\n\nid: 9\nda", 'ta: {"seq":9}\n\n']) {
        controller.enqueue(new TextEncoder().encode(part));
      }
    }, cancel,
  });
  const transport = vi.fn().mockResolvedValue(new Response(stream));
  const receiver = createHostedEventsConformanceReceiver({
    baseUrl:"https://hooks.example",inboxId:"inbox",adminToken:"admin",fetch:transport,
  });
  await receiver.waitForObservation!("slot",7,Date.now()+60_000);
  expect(transport).toHaveBeenCalledWith(
    "https://hooks.example/admin/i/inbox/slots/slot/conformance-stream?after=7",
    expect.objectContaining({redirect:"manual",headers:expect.objectContaining({accept:"text/event-stream"})}),
  );
  expect(cancel).toHaveBeenCalledOnce();
});
