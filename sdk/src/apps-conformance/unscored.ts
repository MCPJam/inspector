import { NEW_MCP_APPS_CHECK_IDS } from "../conformance-new-check-ids.js";
import {
  buildOutcomeSummary,
  decideConformanceOutcome,
  type OutcomeCheckLike,
} from "../conformance-outcome.js";
import type { MCPAppsConformanceResult } from "./types.js";

type AppsVerdict = Pick<
  MCPAppsConformanceResult,
  "passed" | "outcome" | "incompleteReason" | "summary" | "profile"
>;

/**
 * The run's verdict, summary and unscored ids.
 *
 * The Apps suite has no profile manifest, so nothing else keeps a new check
 * (`NEW_MCP_APPS_CHECK_IDS`) out of the score. A new check still runs and
 * still shows its grade in `checks`, but it cannot pass or fail the run, and
 * its id is listed in `profile.pendingCheckIds` so the score, the report and
 * the Inspector read it as unscored, the way they read a protocol check
 * outside its profile. A run with no new check gets the result it always had.
 */
export function appsVerdict(
  checks: readonly (OutcomeCheckLike & { id: string })[],
  newIds: readonly string[] = NEW_MCP_APPS_CHECK_IDS
): AppsVerdict {
  const scored = checks.filter((check) => !newIds.includes(check.id));
  const pending = checks.filter((check) => newIds.includes(check.id));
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
