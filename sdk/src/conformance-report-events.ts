import type {
  ConformanceReport,
  ConformanceReportAdvisory,
  ConformanceReportCase,
} from "./conformance-reporting.js";
import {
  isMissingInputCheck,
  missingInputMessage,
} from "./conformance-input.js";
import { onlyNeedsInput } from "./conformance-outcome.js";
import { scoreFromEventsResult } from "./conformance-score.js";
import type { EventsConformanceResult } from "./events-conformance/types.js";

export function isEventsConformanceResult(
  value: unknown
): value is EventsConformanceResult {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<EventsConformanceResult>;
  return (
    typeof candidate.profile === "string" &&
    Array.isArray(candidate.checks) &&
    Array.isArray(candidate.overrides) &&
    typeof candidate.outcome === "string" &&
    !("steps" in candidate)
  );
}

export function createEventsConformanceReport(
  result: EventsConformanceResult
): ConformanceReport {
  const cases: ConformanceReportCase[] = [];
  const advisories: ConformanceReportAdvisory[] = [];

  for (const check of result.checks) {
    if (check.status === "warned") {
      advisories.push({
        id: check.id,
        title: check.title,
        group: "events",
        kind: "should-warning",
        status: "warned",
        message: check.message,
        ...(check.details ? { details: check.details } : {}),
      });
      continue;
    }

    const status =
      check.status === "passed"
        ? "passed"
        : check.status === "failed"
          ? "failed"
          : "skipped";

    cases.push({
      id: check.id,
      title: check.title,
      category: "events",
      status,
      ...(check.skipReason ? { skipReason: check.skipReason } : {}),
      durationMs: check.durationMs,
      description: check.message,
      ...(status === "failed" ? { error: check.message } : {}),
      ...(check.details ? { details: check.details } : {}),
    });
  }

  const fixes = new Set(
    result.checks.filter(isMissingInputCheck).map(missingInputMessage)
  );
  const score = scoreFromEventsResult(result);
  const summaryParts = [
    `${result.summary.passed} passed`,
    `${result.summary.failed} failed`,
    `${result.summary.warned} warned`,
    `${result.summary.skipped} skipped`,
    ...(result.overrides.includes("insecure-local-receiver")
      ? ["local HTTP receiver"]
      : []),
  ];

  return {
    schemaVersion: 1,
    kind: "events-conformance",
    name: "MCP Events Conformance",
    passed: result.outcome === "passed",
    outcome: result.outcome,
    ...(result.outcome === "incomplete"
      ? {
          incompleteReason: result.timedOut
            ? "Events run timed out."
            : result.streamFailed
              ? "Events result stream interrupted."
              : result.cancelled
                ? "Events run cancelled."
                : onlyNeedsInput(result.checks)
                  ? fixes.size === 1
                    ? [...fixes][0]!
                    : "Choose missing events and set up the webhook receiver."
                  : "One or more Events checks could not run.",
        }
      : {}),
    score,
    durationMs: result.durationMs,
    groups: [
      {
        id: "events",
        title: `Events (${result.profile})`,
        target: result.profile,
        passed: result.outcome === "passed",
        durationMs: result.durationMs,
        summary: `Events (${result.profile}): ${summaryParts.join(", ")}`,
        cases,
      },
    ],
    ...(advisories.length > 0 ? { advisories } : {}),
  };
}
