/**
 * Conformance checks whose expected verdicts follow from a Lean model of the
 * spec text, and which the SDK was shown to reach.
 *
 * WHAT "VERIFIED" CLAIMS. For each fixture in the check's table, Lean proves
 * the expected verdict follows from the model of the quoted rule, and the
 * SDK's check reaches that verdict when it is run against the fixture
 * (`sdk/tests/verification`). It says nothing about answers outside the
 * fixtures, and a person still has to read the model against the excerpt.
 *
 * SHIPPED WITH THE RELEASE, NOT STORED PER RUN. The list is part of each SDK
 * version, so a report finds out whether a check was verified by looking up
 * its id in the list of the version that produced it (the profile stamp's
 * `checkerVersion`). It is separate from the profile's scored list: marking a
 * check verified changes nothing about what is scored, so it doesn't bump the
 * profile version.
 *
 * The data is generated: `node scripts/verified-checks.mjs --write` in
 * `sdk/verification` rebuilds `conformance-verified-checks.json` from the
 * fixture tables, and a test fails when it is stale. Pure data, browser-safe.
 */

import verified from "./conformance-verified-checks.json" with { type: "json" };

export interface VerifiedConformanceCheck {
  /** A protocol or Tasks check id, or a readiness advice id. */
  checkId: string;
  /** A SHOULD graded as advice, which never fails a run. */
  advice: boolean;
  /** The Lean module that models the rule, from the repository root. */
  model: string;
  /** The fixture table the SDK replays, and its sha256. */
  table: string;
  tableSha256: string;
  /** How many fixtures the table has. */
  fixtures: number;
  /** Fixtures the two readings of a spec ruling grade differently, whether it is open or decided. */
  contested: number;
  /** The open ruling those fixtures await, when there is one. */
  awaitingRuling?: string;
  /** Ids of the rules the model quotes, from the rule inventory. */
  rules: readonly string[];
}

export const VERIFIED_CONFORMANCE_CHECKS: readonly VerifiedConformanceCheck[] =
  verified.checks;

/** The check's entry, or `undefined` when no Lean model verifies it. */
export function verifiedConformanceCheck(
  checkId: string
): VerifiedConformanceCheck | undefined {
  return VERIFIED_CONFORMANCE_CHECKS.find((entry) => entry.checkId === checkId);
}
