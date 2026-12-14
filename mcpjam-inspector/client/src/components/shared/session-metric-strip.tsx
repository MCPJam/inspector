/**
 * Presentational metric strip shared by every sessions surface: tool error
 * rate, host latency P50/P95, tool calls / session, and tokens / session,
 * with daily-bucket sparklines.
 *
 * Pure view — it takes an already-computed aggregate and renders it. Each
 * surface owns its own query (Swarms is project/persona-scoped, User Testing
 * is scenario-scoped) but the aggregate SHAPE is identical because both come
 * from the same server-side `aggregateSessionMetrics`.
 *
 * Inline metrics show dashes when aggregates are unavailable. The standalone
 * strip requires sessions. Wrap the querying wrapper in an
 * ErrorBoundary at its mount site: `useQuery` against an undeployed backend
 * query throws, and the strip must degrade to nothing rather than
 * white-screen the tab.
 */
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { evalSurfaceCardClass } from "@/components/evals/eval-surface-chrome";
import {
  LatencyTrendMetric,
  TrendMetric,
} from "@/components/evals/metric-strip";
import { EvalSparkline } from "@/components/evals/eval-sparkline";
import {
  MIN_TREND_POINTS,
  formatCompactNumber,
} from "@/components/evals/metric-strip-data";
import type { SwarmSessionMetrics } from "@/lib/swarm-api";
import { SessionToolErrorBadge } from "./session-tool-error-badge";

/**
 * The aggregate shape, named for what it is rather than where it started.
 * Structurally identical to the swarm alias, which stays for its existing
 * consumers.
 */
export type SessionMetricsAggregate = SwarmSessionMetrics;

/** Short day label for sparkline points, e.g. "Jul 3". */
function formatDay(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

/** One decimal below 10%, whole percent above. `rate` is a 0..1 fraction. */
function formatPercent(rate: number): string {
  const pct = rate * 100;
  return `${pct >= 10 || pct === 0 ? Math.round(pct) : pct.toFixed(1)}%`;
}

export function SessionMetricsStripView({
  metrics,
  testIdPrefix,
  embedded = false,
  inline = false,
}: {
  metrics: SessionMetricsAggregate | undefined;
  /**
   * Namespaces the strip's test ids so two surfaces can render it in the
   * same suite without colliding.
   */
  testIdPrefix: string;
  /** When true, omit the outer card shell (parent provides chrome). */
  embedded?: boolean;
  /** Lay out metrics by the width of the surrounding conversation pane. */
  inline?: boolean;
}) {
  const pointLabels = useMemo(
    () => (metrics?.trend ?? []).map((p) => formatDay(p.dayStartMs)),
    [metrics]
  );
  const series = useMemo(() => {
    const trend = metrics?.trend ?? [];
    return {
      toolErrorPct: trend.map((p) => (p.toolErrorRate ?? 0) * 100),
      latencyP50: trend.map((p) => p.latencyP50Ms ?? 0),
      latencyP95: trend.map((p) => p.latencyP95Ms ?? 0),
      toolCalls: trend.map((p) => p.avgToolCallsPerSession ?? 0),
      tokens: trend.map((p) => p.avgTokensPerSession ?? 0),
    };
  }, [metrics]);

  const showTrend = (metrics?.trend?.length ?? 0) >= MIN_TREND_POINTS;
  const tooltipPlacement = inline ? "above" : undefined;

  if (!inline && !metrics?.sessionCount) return null;

  const {
    toolErrorRate,
    toolCallCount = 0,
    toolErrorCount = 0,
    topFailingTool,
    avgToolCallsPerSession,
    latencyP50Ms,
    latencyP95Ms,
    avgTokensPerSession,
    tokenSampleCount = 0,
    sessionCount = 0,
  } = metrics ?? {};

  // Tokens come from write-time counters (independent of readiness analysis),
  // so the backfill gap compares against ALL sessions in scope. Make a partial
  // sample legible instead of silently averaging a subset.
  const tokensSub =
    avgTokensPerSession != null && tokenSampleCount < sessionCount
      ? `${tokenSampleCount} of ${sessionCount} sessions`
      : avgTokensPerSession != null ? "per session" : undefined;

  return (
    <div
      className={inline
        ? "contents"
        : cn(!embedded && evalSurfaceCardClass, "grid grid-cols-2 overflow-hidden sm:grid-cols-4")}
      data-testid={`${testIdPrefix}-sessions-metric-strip`}
    >
      <TrendMetric
        divider={false}
        compact={inline}
        aligned={inline}
        label="Tool errors"
        hint={inline
          ? topFailingTool
            ? `Most failures came from ${topFailingTool.toolName} (${topFailingTool.errorCount}).`
            : "Share of recorded tool calls that returned an error."
          : undefined}
        value={toolErrorRate != null ? formatPercent(toolErrorRate) : "—"}
        sub={
          inline
            ? toolErrorRate != null && <SessionToolErrorBadge count={toolErrorCount} total={toolCallCount} />
            : topFailingTool
            ? `top: ${topFailingTool.toolName} (${topFailingTool.errorCount})`
            : `${toolErrorCount}/${toolCallCount} calls`
        }
        chart={
          showTrend ? (
            <EvalSparkline
              bars={inline}
              tooltipPlacement={tooltipPlacement}
              points={series.toolErrorPct}
              pointLabels={pointLabels}
              formatValue={(v) => `${v.toFixed(1)}%`}
              testId={`${testIdPrefix}-metric-sparkline-tool-errors`}
            />
          ) : undefined
        }
      />
      <LatencyTrendMetric
        bars={inline}
        compact={inline}
        divider={inline ? false : undefined}
        valuesFirst={inline}
        tooltipPlacement={tooltipPlacement}
        hint={inline ? "Median and 95th percentile latency across recorded sessions." : undefined}
        p50={latencyP50Ms ?? null}
        p95={latencyP95Ms ?? null}
        p50Series={series.latencyP50}
        p95Series={series.latencyP95}
        pointLabels={pointLabels}
        showTrend={showTrend}
        subLabel="per session"
      />
      <TrendMetric
        divider={inline ? false : undefined}
        compact={inline}
        aligned={inline}
        label="Tool calls"
        value={
          avgToolCallsPerSession != null
            ? formatCompactNumber(avgToolCallsPerSession)
            : "—"
        }
        sub={avgToolCallsPerSession != null ? "per session" : undefined}
        chart={
          showTrend ? (
            <EvalSparkline
              bars={inline}
              tooltipPlacement={tooltipPlacement}
              points={series.toolCalls}
              pointLabels={pointLabels}
              formatValue={formatCompactNumber}
              testId={`${testIdPrefix}-metric-sparkline-tool-calls`}
            />
          ) : undefined
        }
      />
      <TrendMetric
        divider={inline ? false : undefined}
        compact={inline}
        aligned={inline}
        label="Tokens"
        value={
          avgTokensPerSession != null
            ? formatCompactNumber(avgTokensPerSession)
            : "—"
        }
        sub={tokensSub}
        chart={
          showTrend && tokenSampleCount > 0 ? (
            <EvalSparkline
              bars={inline}
              tooltipPlacement={tooltipPlacement}
              points={series.tokens}
              pointLabels={pointLabels}
              formatValue={formatCompactNumber}
              testId={`${testIdPrefix}-metric-sparkline-tokens`}
            />
          ) : undefined
        }
      />
    </div>
  );
}
