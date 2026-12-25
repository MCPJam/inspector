import type { EventsConformanceResult } from "@mcpjam/sdk";
import { StatusIcon } from "./conformance-ui";

function isWarning(check: EventsConformanceResult["checks"][number]): boolean {
  return check.status === "warned" || check.skipReason === "could-not-run";
}

/** The last Events run: its counts, then each check and what it saw. */
export function EventsRunResult({
  result,
}: {
  result: EventsConformanceResult;
}) {
  const { checks, protocolVersion, summary } = result;
  const warnings = checks.filter(isWarning).length;
  return (
    <div className="space-y-2" data-testid="conformance-events-results">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {result.overrides?.includes("insecure-local-receiver") && (
          <span>Local HTTP receiver</span>
        )}
        {protocolVersion && (
          <span>
            Protocol:{" "}
            <strong className="text-foreground">{protocolVersion}</strong>
          </span>
        )}
        <span>
          {summary.passed} passed, {summary.failed} failed, {warnings}{" "}
          {warnings === 1 ? "warning" : "warnings"},{" "}
          {checks.length - summary.passed - summary.failed - warnings} skipped
        </span>
      </div>
      <div className="divide-y divide-border/60 rounded-md border border-border">
        {checks.map((check) => (
          <div
            key={check.id}
            className="flex items-start gap-2 px-3 py-2 text-xs"
          >
            <StatusIcon
              status={check.status}
              skipReason={isWarning(check) ? "could-not-run" : check.skipReason}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="font-medium text-foreground">
                  {check.title}
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {check.id}
                </span>
              </div>
              <p className="text-muted-foreground">{check.message}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
