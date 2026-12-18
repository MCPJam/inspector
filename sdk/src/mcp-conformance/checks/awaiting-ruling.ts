/**
 * Answers that fall where an open spec ruling decides the verdict.
 *
 * While a ruling is open (`conformance-rulings.ts`), a check grades such an
 * answer by today's reading and marks it with `markAwaitingRuling`; the
 * profile then leaves it out of the score. Which answers those are comes from
 * the rule's Lean model: the fixtures `contested_iff_readings_differ` names.
 */

import {
  conformanceRuling,
  type ConformanceRulingId,
} from "../../conformance-rulings.js";
import type { MCPCheckResult } from "../types.js";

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
