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
 * STANDING RULINGS that need no entry here, because no check grades an answer
 * differently under them, are recorded in the Lean models: R0 (an answer from
 * a login wall, gateway or proxy in front of the server gives no verdict),
 * S237-A1, CACHE-A1 and TASK-A1, all ruled on 18 Dec.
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
    decision: {
      decidedOn: "2026-12-18",
      reading: "either-code",
      reason:
        "A server that supports only the envelope's revision meets both MUSTs at once and the spec gives no order, so either code at HTTP 400 passes.",
      profileVersion: "2026-12-18.1",
    },
  },
  {
    id: "SUB-A1",
    checkId: "modern-subscription-ack-precedes-notifications",
    question:
      "Does a log or progress message carrying the subscription's ID before the acknowledgement break the rule, or only a change notification?",
    currentReading: "changes-only",
    alternative: "strict",
    decision: {
      decidedOn: "2026-12-18",
      reading: "strict",
      reason:
        "The sentence says the first message carrying the subscription's ID, and request-scoped notifications belong on the request's own stream.",
      profileVersion: "2026-12-18.1",
    },
  },
  {
    id: "CQT-185-B",
    checkId: "tasks-undeclared-unknown-task-rejected",
    question:
      "When a client that did not declare the Tasks extension asks for a task id the server does not have, must tasks/get, tasks/update and tasks/cancel answer -32021 (missing capability) or -32602 (invalid params)?",
    currentReading: "capability-first",
    alternative: "either-on-get",
    decision: {
      decidedOn: "2026-12-18",
      reading: "either-on-get",
      reason:
        "tasks/get has two MUSTs the spec does not order, so -32021 or -32602 passes there. On tasks/update and tasks/cancel -32602 is only a SHOULD and -32021 a MUST, so -32021 is required.",
      profileVersion: "2026-12-18.1",
    },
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
