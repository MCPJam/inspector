/**
 * SUB-A1 (ruled 18 Dec, strict): the acknowledgement must be "the first
 * message carrying the subscription's ID", so any such message before it
 * breaks the rule, not only a change notification. A tagged message seen
 * before any acknowledgement already breaks it: the acknowledgement can no
 * longer be first, however late the server sends it.
 */

import { subscriptionTagOf, type ListenObservation } from "../raw-listen.js";

/**
 * Whether a message's tag is this subscription's ID. A server may stamp the ID
 * as a number or as its string form. Any other value is a different one and
 * is never coerced: `String()` on a server-chosen object, such as
 * `{"toString":0}`, throws.
 */
export function tagMatchesSubscription(
  tag: unknown,
  subscriptionId: number
): boolean {
  return (
    (typeof tag === "string" || typeof tag === "number") &&
    String(tag) === String(subscriptionId)
  );
}

/**
 * The first message before the acknowledgement at `ackIndex` that carries the
 * subscription's ID, or `undefined`. An `ackIndex` of -1 means no
 * acknowledgement arrived, so every message came before it. An untagged
 * message carries no ID, so it is another check's concern.
 */
export function firstTaggedBeforeAck(
  observation: ListenObservation,
  ackIndex: number
): { index: number; method: string } | undefined {
  const before =
    ackIndex === -1
      ? observation.messages
      : observation.messages.slice(0, ackIndex);
  for (const [index, message] of before.entries()) {
    if (
      tagMatchesSubscription(
        subscriptionTagOf(message),
        observation.subscriptionId
      )
    ) {
      return {
        index,
        method:
          typeof message.method === "string" ? message.method : "(result)",
      };
    }
  }
  return undefined;
}
