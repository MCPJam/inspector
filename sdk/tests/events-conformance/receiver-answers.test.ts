/** `answerEvents`: a slot that answers event deliveries with an error. */
import { describe, expect, it } from "vitest";
import {
  createEventsConformanceInbox,
  startEventsConformanceReceiver,
  type ReceiverAnswerScope,
} from "../../src/events-conformance/receiver.js";
import { buildWebhookHeaders } from "../../src/events/standard-webhooks.js";

const NOW = () => Math.floor(Date.now() / 1000);

async function openSlot() {
  const inbox = createEventsConformanceInbox("https://hooks.example.test");
  const slot = await inbox.allocateSlot({
    logicalSubscriptionId: "s",
    idempotencyKey: "k",
  });
  const signed = async (
    body: string,
    { id = "msg_1", timestampSeconds = NOW(), secret = slot.secret } = {}
  ) => ({
    slotId: slot.slotId,
    headers: new Headers(
      await buildWebhookHeaders({
        secrets: [secret],
        webhookId: id,
        timestampSeconds,
        body,
        subscriptionId: "sub",
      })
    ),
    body: new TextEncoder().encode(body),
  });
  return { inbox, slot, signed };
}

const event = (eventId: string) =>
  JSON.stringify({
    eventId,
    name: "fixture.changed",
    timestamp: "2026-12-26T00:00:00Z",
    data: {},
    cursor: "c",
  });

describe("a receiver slot with a scripted answer", () => {
  const cases: Array<[ReceiverAnswerScope, number[]]> = [
    ["first-attempt", [410, 200, 200, 200]],
    ["first-event", [410, 410, 200, 410]],
    ["every-event", [410, 410, 410, 410]],
  ];
  it.each(cases)("answers %s", async (scope, statuses) => {
    const { inbox, slot, signed } = await openSlot();
    await inbox.answerEvents!(slot.slotId, { status: 410 }, scope);
    const got: number[] = [];
    for (const id of ["evt_1", "evt_1", "evt_2", "evt_1"]) {
      const { status } = await inbox.receive(
        await signed(event(id), { id: `msg_${id}` })
      );
      got.push(status);
    }
    expect(got).toEqual(statuses);
  });

  it("still answers the challenge, and other slots, as usual", async () => {
    const { inbox, slot, signed } = await openSlot();
    await inbox.answerEvents!(slot.slotId, { status: 500 }, "every-event");
    const body = JSON.stringify({ type: "verification", challenge: "echo-me" });
    const challenge = await inbox.receive(await signed(body));
    expect(challenge).toMatchObject({
      status: 200,
      body: { challenge: "echo-me" },
    });
    const other = await inbox.allocateSlot({
      logicalSubscriptionId: "t",
      idempotencyKey: "l",
    });
    const delivery = await signed(event("evt_1"), { secret: other.secret });
    const { status } = await inbox.receive({
      ...delivery,
      slotId: other.slotId,
    });
    expect(status).toBe(200);
  });

  it("notes the timestamp and whether the signature fits, whatever its age", async () => {
    const { inbox, slot, signed } = await openSlot();
    const old = NOW() - 3600;
    const right = await signed(event("evt_1"), { timestampSeconds: old });
    await inbox.receive(right);
    const moved = new Headers(right.headers);
    moved.set("webhook-timestamp", String(NOW()));
    await inbox.receive({ ...right, headers: moved });
    await inbox.receive({ ...right, headers: new Headers() });
    expect(
      (await inbox.getObservations(slot.slotId)).map(
        ({ webhookTimestamp, signatureValid }) => [
          webhookTimestamp === String(old),
          signatureValid,
        ]
      )
    ).toEqual([
      [true, true],
      [false, false],
      [false, false],
    ]);
  });

  it("answers only the challenge with a scripted redirect", async () => {
    const { inbox, slot, signed } = await openSlot();
    const location = await inbox.trapUrl!(slot.slotId);
    const redirect = { status: 302, headers: { location } };
    await inbox.answerChallenge!(slot.slotId, redirect);
    const body = JSON.stringify({ type: "verification", challenge: "echo-me" });
    expect(await inbox.receive(await signed(body))).toEqual(redirect);
    expect(await inbox.receive(await signed(event("evt_1")))).toMatchObject({
      status: 200,
    });
    expect(await inbox.getRedirectHits(slot.slotId)).toEqual([]);
  });

  it.each(["GET", "POST"])(
    "sees a %s to the trap of a slot",
    async (method) => {
      const receiver = await startEventsConformanceReceiver({});
      try {
        const [slot, other] = await Promise.all(
          ["k", "l"].map((idempotencyKey) =>
            receiver.allocateSlot({
              logicalSubscriptionId: "s",
              idempotencyKey,
            })
          )
        );
        const trap = await receiver.trapUrl!(slot!.slotId);
        expect((await fetch(trap, { method })).status).toBe(200);
        expect(await receiver.getRedirectHits(slot!.slotId)).toHaveLength(1);
        expect(await receiver.getRedirectHits(other!.slotId)).toEqual([]);
      } finally {
        await receiver.close();
      }
    }
  );

  it("says that it sends its own words only when nothing forwards to it", async () => {
    for (const [options, expected] of [
      [{}, true],
      [{ publicOrigin: "https://proxy.example" }, false],
    ] as const) {
      const receiver = await startEventsConformanceReceiver(options);
      expect(receiver.sendsStatusText).toBe(expected);
      await receiver.close();
    }
  });

  it("sends its own words in the status line over HTTP", async () => {
    const receiver = await startEventsConformanceReceiver({});
    try {
      const slot = await receiver.allocateSlot({
        logicalSubscriptionId: "s",
        idempotencyKey: "k",
      });
      await receiver.answerEvents!(
        slot.slotId,
        {
          status: 500,
          statusText: "own-words",
          headers: { "x-marker": "in-a-header" },
          body: { error: "in-the-body" },
        },
        "every-event"
      );
      const response = await fetch(slot.callbackUrl, {
        method: "POST",
        body: event("evt_1"),
      });
      expect(response.status).toBe(500);
      expect(response.statusText).toBe("own-words");
      expect(response.headers.get("x-marker")).toBe("in-a-header");
      expect(await response.json()).toEqual({ error: "in-the-body" });
    } finally {
      await receiver.close();
    }
  });
});
