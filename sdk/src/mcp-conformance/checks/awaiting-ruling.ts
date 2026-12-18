/**
 * Answers that fall where an open spec ruling decides the verdict.
 *
 * Each predicate says exactly when the two readings of a rule grade an answer
 * differently, as the rule's Lean model proves (`readings_differ_only_on_*`
 * and `contested_iff_readings_differ` under `sdk/verification/Conformance`).
 * A check grades such an answer by today's reading and marks it with the
 * ruling; the profile then leaves it out of the score while the ruling is
 * open. See `conformance-rulings.ts`.
 */

import {
  conformanceRuling,
  type ConformanceRulingId,
} from "../../conformance-rulings.js";
import { subscriptionTagOf, type ListenObservation } from "../raw-listen.js";
import type { MCPCheckResult } from "../types.js";

const UNSUPPORTED_PROTOCOL_VERSION = -32022;

/**
 * PVH-A1: the header and the envelope name different revisions. Only an HTTP
 * 400 carrying -32022 is graded differently by the two readings
 * (`HeaderMismatch.readings_differ_only_on_unsupported`).
 */
export function headerMismatchAwaitsRuling(
  httpStatus: number,
  jsonRpcCode: number | undefined
): boolean {
  return httpStatus === 400 && jsonRpcCode === UNSUPPORTED_PROTOCOL_VERSION;
}

/**
 * SUB-A1: the acknowledgement arrived and no change notification came before
 * it, but another message carrying the subscription's ID did. Today's reading
 * passes that stream; the strict reading fails it.
 */
export function subscriptionAckAwaitsRuling(
  observation: ListenObservation,
  ackIndex: number,
  firstChangeIndex: number | undefined
): boolean {
  if (ackIndex === -1) return false;
  if (firstChangeIndex !== undefined && firstChangeIndex < ackIndex) {
    return false;
  }
  return observation.messages.slice(0, ackIndex).some((message) => {
    const tag = subscriptionTagOf(message);
    return (
      tag !== undefined && String(tag) === String(observation.subscriptionId)
    );
  });
}

/**
 * Marks `result` as awaiting `id`: its grade stands, and the result says what
 * the server did and that the answer is left out of the score.
 */
export function markAwaitingRuling(
  result: MCPCheckResult,
  id: ConformanceRulingId,
  observed: string
): MCPCheckResult {
  const ruling = conformanceRuling(id);
  const note = `${observed}. The spec doesn't settle whether that meets the rule (open ruling ${id}), so this answer isn't scored until MCPJam rules.`;
  return {
    ...result,
    awaitingRuling: id,
    ...(result.error
      ? {
          error: {
            ...result.error,
            message: `${result.error.message}. ${note}`,
          },
        }
      : {}),
    details: {
      ...result.details,
      awaitingRuling: {
        id,
        question: ruling.question,
        currentReading: ruling.currentReading,
        alternative: ruling.alternative,
        observed,
      },
    },
  };
}
