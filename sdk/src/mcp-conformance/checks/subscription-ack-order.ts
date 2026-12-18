/**
 * SUB-A1 (ruled 18 Dec, strict): the acknowledgement must be "the first
 * message carrying the subscription's ID", so any such message before it
 * breaks the rule, not only a change notification.
 */

import { subscriptionTagOf, type ListenObservation } from "../raw-listen.js";

/**
 * The first message before the acknowledgement at `ackIndex` that carries
 * the subscription's ID (as a number or its string form), or `undefined`.
 * An untagged message carries no ID, so it is another check's concern.
 */
export function firstTaggedBeforeAck(
  observation: ListenObservation,
  ackIndex: number
): { index: number; method: string } | undefined {
  for (const [index, message] of observation.messages
    .slice(0, Math.max(ackIndex, 0))
    .entries()) {
    const tag = subscriptionTagOf(message);
    if (
      tag !== undefined &&
      String(tag) === String(observation.subscriptionId)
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
