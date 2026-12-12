import type { ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@/lib/utils";
import { evalSurfaceCardClass } from "@/components/evals/eval-surface-chrome";
import { formatCompactNumber } from "@/components/evals/metric-strip-data";
import { formatDurationMs } from "@/components/evals/metric-strip-data";
import type { SessionMetricsAggregate } from "@/components/shared/session-metric-strip";
import { sessionToolErrorTone } from "./session-metric-tones";

const STORAGE_KEY = "mcpjam.sessions-metric-strip-expanded";

function formatPercent(rate: number): string {
  const pct = rate * 100;
  return `${pct >= 10 || pct === 0 ? Math.round(pct) : pct.toFixed(1)}%`;
}

function CollapsedMetricChip({
  label,
  value,
  valueClassName,
  inline,
}: {
  label: string;
  value: string;
  valueClassName?: string;
  inline?: boolean;
}) {
  return (
    <span
      className={cn(
        inline
          ? "flex min-w-0 flex-col"
          : "inline-flex items-baseline gap-1 rounded-md bg-muted/50 px-1.5 py-0.5 dark:bg-muted/30",
      )}
    >
      <span className={cn("text-[10px] font-medium text-muted-foreground", !inline && "uppercase tracking-wide")}>
        {label}
      </span>
      <span className={cn("text-xs font-semibold tabular-nums tracking-tight text-foreground", inline && "break-words", valueClassName)}>
        {value}
      </span>
    </span>
  );
}

function CollapsedMetricsSummary({
  metrics,
  inline,
}: {
  metrics: SessionMetricsAggregate;
  inline?: boolean;
}) {
  const {
    toolErrorRate,
    latencyP50Ms,
    avgToolCallsPerSession,
    avgTokensPerSession,
  } = metrics;

  return (
    <div
      className={inline
        ? "contents"
        : "hidden min-w-0 flex-1 flex-wrap items-center justify-start gap-1.5 sm:flex"}
    >
      <CollapsedMetricChip
        label={inline ? "Tool errors" : "Errors"}
        inline={inline}
        value={
          toolErrorRate != null ? formatPercent(toolErrorRate) : "—"
        }
        valueClassName={inline ? sessionToolErrorTone(toolErrorRate) : undefined}
      />
      <CollapsedMetricChip
        label={inline ? "P50 latency" : "P50"}
        inline={inline}
        valueClassName={inline && latencyP50Ms != null ? "text-primary-strong" : undefined}
        value={
          latencyP50Ms != null ? formatDurationMs(latencyP50Ms) : "—"
        }
      />
      <CollapsedMetricChip
        label={inline ? "Avg. calls" : "Calls"}
        inline={inline}
        value={
          avgToolCallsPerSession != null
            ? formatCompactNumber(avgToolCallsPerSession)
            : "—"
        }
      />
      <CollapsedMetricChip
        label={inline ? "Avg. tokens" : "Tokens"}
        inline={inline}
        value={
          avgTokensPerSession != null
            ? formatCompactNumber(avgTokensPerSession)
            : "—"
        }
      />
    </div>
  );
}

export function collapsibleSessionMetricsStorageKey(): string {
  return STORAGE_KEY;
}

export function CollapsibleSessionMetricsShell({
  expanded,
  onExpandedChange,
  metrics,
  testIdPrefix,
  children,
  inline = false,
  inlineExtra,
}: {
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  metrics?: SessionMetricsAggregate;
  testIdPrefix: string;
  children: ReactNode;
  inline?: boolean;
  inlineExtra?: ReactNode;
}) {
  const toggleLabel = expanded ? "Hide session metrics" : "Show session metrics";
  const panelId = `${testIdPrefix}-sessions-metric-panel`;

  if (inline) {
    return (
      <div
        className="@container group/metrics max-h-[40dvh] shrink-0 overflow-y-auto border-b border-border/60"
        data-testid={`${testIdPrefix}-sessions-metric-shell`}
        data-expanded={expanded}
      >
        <div className="flex min-h-11 items-start gap-1 px-3 py-1 sm:px-4">
          <div
            className={cn(
              "grid min-w-0 flex-1",
              !metrics ? "grid-cols-1" : inlineExtra
                ? "grid-cols-2 @min-[31rem]:grid-cols-5"
                : "grid-cols-2 @min-[24rem]:grid-cols-4",
              expanded ? "auto-rows-auto" : "items-center gap-x-2 gap-y-1 self-center",
            )}
            id={panelId}
          >
            {metrics && expanded && (
              <span className="col-span-full px-2 pt-1 pb-0.5 text-xs text-muted-foreground">
                {metrics.sessionCount} {metrics.sessionCount === 1 ? "session" : "sessions"} in scope
              </span>
            )}
            {metrics && (expanded ? children : <CollapsedMetricsSummary metrics={metrics} inline />)}
            {inlineExtra}
          </div>
          {metrics && <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn("size-8 shrink-0 text-muted-foreground", !expanded && "self-center")}
            aria-label={expanded ? "Hide metric details" : "Show metric details"}
            aria-expanded={expanded}
            aria-controls={panelId}
            data-testid={`${testIdPrefix}-sessions-metric-toggle`}
            onClick={() => onExpandedChange(!expanded)}
          >
            {expanded ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
          </Button>}
        </div>
      </div>
    );
  }

  if (!metrics) return null;

  return (
    <div
      className={cn(evalSurfaceCardClass, "overflow-hidden")}
      data-testid={`${testIdPrefix}-sessions-metric-shell`}
      data-expanded={expanded ? "true" : "false"}
    >
      <button
        type="button"
        className={cn(
          "flex w-full items-center gap-2 px-3 py-2 text-left outline-none",
          "transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          expanded && "border-b border-border/40 dark:border-border/30",
        )}
        aria-expanded={expanded}
        aria-controls={panelId}
        data-testid={`${testIdPrefix}-sessions-metric-toggle`}
        onClick={() => onExpandedChange(!expanded)}
      >
        <span className="flex shrink-0 items-center text-muted-foreground">
          <span className="sr-only">{toggleLabel}</span>
          {expanded ? (
            <ChevronUp className="size-3.5" aria-hidden />
          ) : (
            <ChevronDown className="size-3.5" aria-hidden />
          )}
        </span>
        <span className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
          Session metrics
        </span>
        {!expanded ? (
          <CollapsedMetricsSummary metrics={metrics} />
        ) : (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {metrics.sessionCount} session
            {metrics.sessionCount === 1 ? "" : "s"} in scope
          </span>
        )}
      </button>

      <div
        id={panelId}
        // Collapsed content is only visually clipped, so it stays reachable by
        // screen readers unless it is taken out of the accessibility tree.
        aria-hidden={!expanded}
        className={cn(
          "grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none",
          expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div className="overflow-hidden">{children}</div>
      </div>
    </div>
  );
}
