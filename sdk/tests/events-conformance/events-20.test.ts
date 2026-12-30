/** events-20: what counts as an `eventId` inside a `webhook-id`. */
import { describe, expect, it } from "vitest";
import {
  eventIdIn,
  events20,
} from "../../src/events-conformance/rules/events-20.js";

const UUID = "3f0c8a52-91d4-4b7e-8c1a-5d2e7f9b6a10";

function verdict(eventId: string, ...webhookIds: [string, string]) {
  return events20.grade({
    ...eventIdIn(webhookIds, eventId),
    sameWebhookId: webhookIds[0] === webhookIds[1],
  }).verdict;
}

describe("events-20: the eventId inside the webhook-id", () => {
  it.each([
    ["as it is", UUID, UUID],
    ["without its dashes", UUID, UUID.replaceAll("-", "")],
    ["in capitals", UUID, UUID.toUpperCase()],
    ["with : and . changed to _", "evt:order.1042", "evt_order_1042"],
    ["with dashes that count as length", "1-2-3-4", "1-2-3-4"],
  ])("fails an eventId %s", (_how, eventId, inside) => {
    expect(verdict(eventId, `${inside}_sub1`, `${inside}_sub2`)).toBe("failed");
  });

  it.each([
    ["random ids", UUID, "msg_Zk3vQ9xT1bLr", "msg_p0WmYd7HsAeN"],
    ["only a part of the eventId", UUID, "msg_3f0c8a52_x", "msg_3f0c8a52_y"],
    ["an eventId with no letter or digit", "::::::", "msg_a", "msg_b"],
    ["a short eventId that is there by chance", "#7", "msg_a7x", "msg_7bq"],
  ])("passes %s", (_what, eventId, a, b) => {
    expect(verdict(eventId, a, b)).toBe("passed");
  });

  it("cannot tell when a short eventId is there as it is", () => {
    expect(verdict("7", "7_sub1", "7_sub2")).toBe("could-not-run");
  });
});
