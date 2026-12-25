import type { EventsConformanceResult } from "@mcpjam/sdk";
import {
  isMissingInputCheck,
  pooledConformanceScore,
  scoreFromEventsResult,
  type ConformanceScore,
} from "@mcpjam/sdk/browser";

export function scoreWithEvents(
  other: ConformanceScore | undefined,
  result: EventsConformanceResult,
): ConformanceScore {
  const events = scoreFromEventsResult(result);
  if (!other) return events;
  // Optional setup alone establishes no verdict, but it cannot invalidate
  // a verdict earned by the other suites. Keep the missing-input counts.
  if (
    other.applicable > 0 &&
    events.outcome === "incomplete" &&
    !result.cancelled &&
    result.checks.length > 0 &&
    result.checks.every(isMissingInputCheck)
  ) {
    return pooledConformanceScore([other, { ...events, outcome: "passed" }]);
  }
  return pooledConformanceScore([other, events]);
}
