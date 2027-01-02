import {
  buildOutcomeSummary,
  decideConformanceOutcome,
  type OutcomeCheckLike,
} from "../conformance-outcome.js";
import {
  buildConformanceProfileStamp,
  conformanceProfile,
  partitionByProfile,
  type ConformanceProfile,
} from "../conformance-profile.js";
import type { MCPAppsConformanceResult } from "./types.js";

type AppsVerdict = Pick<
  MCPAppsConformanceResult,
  "passed" | "outcome" | "incompleteReason" | "summary" | "profile"
>;

/**
 * The run's verdict, summary and profile stamp, under the `mcp-apps` profile.
 *
 * A check outside the profile's manifest still runs and shows its grade in
 * `checks`, but it cannot pass or fail the run, and its id is listed in
 * `profile.pendingCheckIds`, exactly as in the protocol and Tasks suites.
 * `profile` is a parameter only so tests can grade against another manifest.
 */
export function appsVerdict(
  checks: readonly (OutcomeCheckLike & { id: string })[],
  protocolVersion?: string,
  profile: ConformanceProfile = conformanceProfile("mcp-apps")
): AppsVerdict {
  const { scored, pending } = partitionByProfile(checks, profile);
  const verdict =
    scored.length === 0 && pending.length > 0
      ? {
          outcome: "incomplete" as const,
          incompleteReason: `all ${pending.length} selected check(s) ran but are unscored by profile ${profile.id}@${profile.version}, so this run establishes no conformance verdict`,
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
        ? `${buildOutcomeSummary(scored)}, ${pending.length} pending (unscored by profile ${profile.id}@${profile.version})`
        : buildOutcomeSummary(scored),
    profile: buildConformanceProfileStamp({
      profile,
      checks,
      ...(protocolVersion !== undefined ? { protocolVersion } : {}),
    }),
  };
}
