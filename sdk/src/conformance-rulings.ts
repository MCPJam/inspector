/**
 * Spec rulings: the places where the spec does not settle how a check should
 * grade an answer, and MCPJam decides.
 *
 * Each entry names the check, the question, the reading the check grades by
 * today and the reading a ruling could choose instead. The reading names match
 * the Lean models under `sdk/verification`, whose fixture tables mark the
 * answers the two readings grade differently (`contested`).
 *
 * WHILE A RULING IS OPEN, an answer the two readings grade differently is
 * graded by today's reading and left out of the score: the check runs, its
 * result records what the server sent, and the profile stamp lists it as
 * pending ({@link ConformanceProfile.openRulings}). Every other answer to the
 * same check is scored as usual.
 *
 * TO RECORD A RULING: set `decision`, change the check to grade by the chosen
 * reading and stop marking answers with the ruling, and remove the id from the
 * profile's `openRulings` in a new profile version. `decision.profileVersion`
 * names that version, so a report says which rulings it was graded under.
 *
 * Pure data, no Node built-ins: exported from the browser entry.
 */

export interface ConformanceRulingDecision {
  /** ISO date the ruling was made. */
  decidedOn: string;
  /** The reading chosen: `currentReading`, `alternative`, or a new one. */
  reading: string;
  /** Why, in one or two sentences. */
  reason: string;
  /** The first profile version that grades by this decision. */
  profileVersion: string;
}

export interface ConformanceRuling {
  id: string;
  /** The check whose verdict the ruling decides. */
  checkId: string;
  /** The question the spec leaves open, in one sentence. */
  question: string;
  /** The reading the check grades by until the ruling is made. */
  currentReading: string;
  /** The reading a ruling could choose instead. */
  alternative: string;
  /** Unset while the ruling is open. */
  decision?: ConformanceRulingDecision;
}

export const CONFORMANCE_RULINGS = [
  {
    id: "PVH-A1",
    checkId: "modern-protocol-version-header-mismatch",
    question:
      "When the MCP-Protocol-Version header names 2025-11-25 and the request body names 2026-07-28, may a server that supports only 2026-07-28 answer -32022 (unsupported version) instead of -32020 (header mismatch)?",
    currentReading: "mismatch-first",
    alternative: "either-code",
  },
  {
    id: "SUB-A1",
    checkId: "modern-subscription-ack-precedes-notifications",
    question:
      "Does a log or progress message carrying the subscription's ID before the acknowledgement break the rule, or only a change notification?",
    currentReading: "changes-only",
    alternative: "strict",
  },
] as const satisfies readonly ConformanceRuling[];

export type ConformanceRulingId = (typeof CONFORMANCE_RULINGS)[number]["id"];

export function conformanceRuling(id: ConformanceRulingId): ConformanceRuling {
  const ruling = CONFORMANCE_RULINGS.find((entry) => entry.id === id);
  if (!ruling) {
    throw new Error(`Unknown conformance ruling ${id}`);
  }
  return ruling;
}
