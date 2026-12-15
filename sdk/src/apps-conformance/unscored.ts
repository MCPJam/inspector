import {
  buildOutcomeSummary,
  decideConformanceOutcome,
  type OutcomeCheckLike,
} from "../conformance-outcome.js";
import type { MCPAppsCheckId, MCPAppsConformanceResult } from "./types.js";

/**
 * Apps checks that run and show their grade but are left out of the run's
 * verdict and score. The Apps suite has no profile manifest, so this list does
 * the job a profile's pending checks do in the protocol and Tasks suites.
 *
 * Empty: every Apps check counts. `ui-tool-result-content-present` was here
 * until every shipped check across the suites was scored.
 */
export const UNSCORED_MCP_APPS_CHECK_IDS: readonly MCPAppsCheckId[] = [];

type AppsVerdict = Pick<
  MCPAppsConformanceResult,
  "passed" | "outcome" | "incompleteReason" | "summary" | "profile"
>;

/**
 * The run's verdict, summary and unscored ids.
 *
 * An unscored check ({@link UNSCORED_MCP_APPS_CHECK_IDS}) still runs and still
 * shows its grade in `checks`, but it cannot pass or fail the run, and its id
 * is listed in `profile.pendingCheckIds` so the score, the report and the
 * Inspector read it as unscored, the way they read a protocol check outside
 * its profile. A run with no unscored check is graded on every check.
 */
export function appsVerdict(
  checks: readonly (OutcomeCheckLike & { id: string })[],
  unscoredIds: readonly string[] = UNSCORED_MCP_APPS_CHECK_IDS
): AppsVerdict {
  const scored = checks.filter((check) => !unscoredIds.includes(check.id));
  const pending = checks.filter((check) => unscoredIds.includes(check.id));
  const verdict =
    scored.length === 0 && pending.length > 0
      ? {
          outcome: "incomplete" as const,
          incompleteReason: `all ${pending.length} selected check(s) ran but are new and unscored, so this run establishes no conformance verdict`,
        }
      : decideConformanceOutcome(scored);
  return {
    passed: verdict.outcome === "passed",
    outcome: verdict.outcome,
    ...(verdict.incompleteReason
      ? { incompleteReason: verdict.incompleteReason }
      : {}),
    summary:
      pending.length > 0
        ? `${buildOutcomeSummary(scored)}, ${pending.length} pending (unscored new checks)`
        : buildOutcomeSummary(scored),
    ...(pending.length > 0
      ? {
          profile: { pendingCheckIds: pending.map((check) => check.id).sort() },
        }
      : {}),
  };
}
