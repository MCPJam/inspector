/**
 * Runs the rule checks (`rule-checks.ts`) and reports them in the result shape
 * of the original runner, so the CLI, the Inspector and saved runs read both
 * sets the same way.
 */
import { decideConformanceOutcome } from "../conformance-outcome.js";
import { CONFORMANCE_EVENTS_ENV } from "./flag.js";
import { EVENTS_RULE_CHECK_IDS } from "./rule-checks.js";
import type { EventsConformanceConfig } from "./runner.js";
import type { EventsCheckResult, EventsConformanceResult } from "./types.js";

export async function runEventsRuleConformance(
  config: EventsConformanceConfig
): Promise<EventsConformanceResult> {
  const started = Date.now();
  const known: readonly string[] = EVENTS_RULE_CHECK_IDS;
  const unknown = (config.checkIds ?? []).filter((id) => !known.includes(id));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown rule check id${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}. ` +
        `Only the rule checks run while ${CONFORMANCE_EVENTS_ENV} is on. ` +
        (known.length > 0 ? `Known: ${known.join(", ")}.` : "None exist yet.")
    );
  }
  const checks: EventsCheckResult[] = [];
  const summary = { passed: 0, failed: 0, warned: 0, skipped: 0 };
  for (const check of checks) summary[check.status] += 1;
  const { outcome } = decideConformanceOutcome(
    checks.map((check) => ({
      ...check,
      status: check.status === "warned" ? "passed" : check.status,
    }))
  );
  return {
    profile: config.profile,
    outcome,
    passed: outcome === "passed",
    overrides: config.receiver?.insecure ? ["insecure-local-receiver"] : [],
    checks,
    summary,
    target: config.serverId,
    durationMs: Date.now() - started,
    ...(config.signal?.aborted ? { cancelled: true } : {}),
  };
}
