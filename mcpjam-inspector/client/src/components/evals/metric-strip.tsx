import { cn } from "@/lib/utils";
import { evalSurfaceCardClass } from "./eval-surface-chrome";
import { EvalDualSparkline, EvalSparkline } from "./eval-sparkline";
import {
  formatCompactNumber,
  formatDurationMs,
  type MetricStripData,
  type MetricStripPoint,
} from "./metric-strip-data";
import { formatCost, formatCostOrDash } from "./helpers";
import { InfoHint } from "./global-gates-info";

/** Text behind the ⓘ beside a metric's label; absent renders no ⓘ. */
export type MetricStripHints = {
  latency?: string;
  tokens?: string;
  toolCalls?: string;
};

/** A section label, with its ⓘ only when the caller explains it. */
function MetricLabel({ label, hint, aligned }: { label: string; hint?: string; aligned?: boolean }) {
  return (
    <div className={cn("flex items-center gap-1", aligned && "h-5 whitespace-nowrap")}>
      <span className="text-[9px] leading-none font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
      {hint && (
        <InfoHint label={`About ${label}`} className="border border-border bg-muted/50">
          {hint}
        </InfoHint>
      )}
    </div>
  );
}

function LatencyPercentiles({
  p50,
  p95,
  valueClassName,
}: {
  p50: number | null;
  p95: number | null;
  valueClassName: string;
}) {
  return (
    <div className="flex flex-wrap gap-x-2 gap-y-1">
      {[{ label: "P50", value: p50 }, { label: "P95", value: p95 }].map(({ label, value }) => (
        <div key={label} className="flex flex-col">
          <span className={cn("font-semibold tabular-nums tracking-tight text-foreground", valueClassName)}>
            {value != null ? formatDurationMs(value) : "—"}
          </span>
          <span className="mt-1 text-[10px] text-muted-foreground">{label}</span>
        </div>
      ))}
    </div>
  );
}

export function LatencyTrendMetric({
  p50,
  p95,
  p50Series,
  p95Series,
  pointLabels,
  showTrend,
  compact,
  layout = "horizontal",
  matrixCell = false,
  subLabel = "per run",
  label = "Latency",
  testId = "metric-strip-latency",
  sparklineTestId = "metric-sparkline-latency",
  divider,
  bars = false,
  hint,
  tooltipPlacement,
  valuesFirst = false,
  className,
}: {
  p50: number | null;
  p95: number | null;
  p50Series: number[];
  p95Series: number[];
  pointLabels: string[];
  showTrend: boolean;
  compact?: boolean;
  layout?: "horizontal" | "vertical";
  matrixCell?: boolean;
  /** Caption under the P50/P95 pair. Defaults to "per run" (evals context). */
  subLabel?: string;
  /** Heading label. Defaults to "Latency" (evals context). */
  label?: string;
  testId?: string;
  sparklineTestId?: string;
  /** Draw the left divider. Defaults to the horizontal-layout behavior. */
  divider?: boolean;
  bars?: boolean;
  hint?: string;
  tooltipPlacement?: "above" | "below";
  valuesFirst?: boolean;
  className?: string;
}) {
  const valueClass = cn(
    "font-semibold leading-none tabular-nums tracking-tight text-foreground", valuesFirst && "leading-5!",
    matrixCell ? "text-[12px]" : compact ? "text-[15px]" : "text-[17px]",
  );

  const latencyRow = (label: string, value: number | null) => (
    <div className="flex min-w-0 items-baseline gap-1">
      <span className="shrink-0 text-[9px] font-medium tabular-nums text-muted-foreground">
        {label}
      </span>
      <span className={cn(valueClass, "min-w-0 truncate")}>
        {value != null ? formatDurationMs(value) : "—"}
      </span>
    </div>
  );

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col justify-between",
        (divider ?? layout === "horizontal") && "border-l border-border/60",
        matrixCell ? "px-2 py-2" : compact ? "px-3 py-2.5" : "px-4 py-3.5",
        className,
      )}
      data-testid={testId}
    >
      <div className="min-w-0">
        <MetricLabel label={label} hint={hint} aligned={valuesFirst} />
        <div
          className={cn(
            matrixCell
              ? "mt-1 flex flex-col gap-0.5"
              : cn(valuesFirst ? "mt-1" : "mt-2", "flex flex-wrap items-baseline gap-y-1", compact ? "gap-x-3" : "gap-x-4"),
          )}
        >
          {valuesFirst ? (
            <LatencyPercentiles p50={p50} p95={p95} valueClassName={valueClass} />
          ) : matrixCell ? (
            <>
              {latencyRow("P50", p50)}
              {latencyRow("P95", p95)}
            </>
          ) : (
            <>
              <div className="flex items-baseline gap-1.5">
                <span className="inline-flex items-center gap-1 text-[10px] font-medium tabular-nums text-muted-foreground">
                  {bars && (
                    <span
                      aria-hidden
                      className="size-1.5 shrink-0 rounded-[1px] bg-primary/40"
                    />
                  )}
                  P50
                </span>
                <span className={valueClass}>
                  {p50 != null ? formatDurationMs(p50) : "—"}
                </span>
              </div>
              <div className="flex items-baseline gap-1.5">
                <span className="inline-flex items-center gap-1 text-[10px] font-medium tabular-nums text-muted-foreground">
                  {bars && (
                    <span
                      aria-hidden
                      className="size-1.5 shrink-0 rounded-[1px] bg-primary"
                    />
                  )}
                  P95
                </span>
                <span className={valueClass}>
                  {p95 != null ? formatDurationMs(p95) : "—"}
                </span>
              </div>
            </>
          )}
        </div>
        {!matrixCell && !valuesFirst ? (
          <div className="mt-1 text-[10.5px] text-muted-foreground">
            {subLabel}
          </div>
        ) : null}
      </div>
      {showTrend ? (
        <div
          className={cn(
            "relative overflow-visible",
            matrixCell ? "mt-1.5" : "mt-2.5",
          )}
        >
          <EvalDualSparkline
            bars={bars}
            tooltipPlacement={tooltipPlacement}
            primary={p50Series}
            secondary={p95Series}
            pointLabels={pointLabels}
            formatPrimary={formatDurationMs}
            formatSecondary={formatDurationMs}
            testId={sparklineTestId}
          />
        </div>
      ) : null}
    </div>
  );
}

export function TrendMetric({
  label,
  value,
  sub,
  chart,
  compact,
  layout = "horizontal",
  matrixCell = false,
  divider,
  hint,
  aligned,
  className,
}: {
  label: string;
  value: string;
  sub?: React.ReactNode;
  chart?: React.ReactNode;
  compact?: boolean;
  layout?: "horizontal" | "vertical";
  matrixCell?: boolean;
  /** Draw the left divider. Defaults to the horizontal-layout behavior. */
  divider?: boolean;
  hint?: string;
  aligned?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col justify-between",
        (divider ?? layout === "horizontal") && "border-l border-border/60",
        matrixCell ? "px-2 py-2" : compact ? "px-3 py-2.5" : "px-4 py-3.5",
        className,
      )}
    >
      <div className="min-w-0">
        <MetricLabel label={label} hint={hint} aligned={aligned} />
        <div
          className={cn(
            "mt-1 font-semibold leading-none tabular-nums tracking-tight text-foreground", aligned && "leading-5!",
            matrixCell
              ? "truncate text-[12px]"
              : compact
                ? "text-[15px]"
                : "text-[17px]",
          )}
        >
          {value}
        </div>
        {sub && !matrixCell ? (
          <div className="mt-1 text-[10.5px] tabular-nums text-muted-foreground">
            {sub}
          </div>
        ) : null}
      </div>
      {chart ? (
        <div
          className={cn(
            "relative overflow-visible",
            matrixCell ? "mt-1.5" : "mt-2.5",
          )}
        >
          {chart}
        </div>
      ) : null}
    </div>
  );
}

export function MetricStrip({
  data,
  density = "default",
  layout = "horizontal",
  surface = "card",
  testId = "metric-strip",
  context,
  bars = false,
  showCost = true,
  hidePassRate = false,
  hints,
}: {
  data: MetricStripData | null;
  density?: "default" | "compact";
  layout?: "horizontal" | "vertical";
  /** `embedded` drops outer card chrome (matrix cells). */
  surface?: "card" | "embedded";
  testId?: string;
  /** Suite history captions name the measured population explicitly. */
  context?: "history";
  bars?: boolean;
  showCost?: boolean;
  /** Drop the pass-rate section; the remaining sections share the width evenly. */
  hidePassRate?: boolean;
  hints?: MetricStripHints;
}) {
  if (!data) return null;

  const compact = density === "compact";
  const vertical = layout === "vertical";
  const matrixCell = surface === "embedded" && vertical;
  const {
    latest,
    series,
    delta,
    showTrend,
    runLabels: runLabelsOverride,
  } = data;
  const seriesOf = (pick: (p: MetricStripPoint) => number) => series.map(pick);
  const tokenSeries = seriesOf((p) => p.tokens);
  const tokenHeadline = latest.tokens;
  const tokenSub = context === "history" ? "avg tokens / iteration" : "per run";
  /**
   * The cost trend is drawn ONLY when every run in the window was fully
   * priced.
   *
   * A sparkline's whole content is its SHAPE, and there is no number that
   * honestly stands for "we did not price this run". Plotting an unpriced or
   * partly-priced run at 0 draws a dip that never happened, and reads as the
   * run getting cheaper exactly when we measured less of it — the same lie
   * `formatCostOrDash` exists to prevent in the headline.
   *
   * So an incomplete window gets no line. The headline still shows the latest
   * run's cost (or an em dash), and the sub-label says how much of it was
   * priced.
   */
  const costFullyPriced = series.every(
    (p) => p.costUsd !== null && p.costedIterations >= p.total,
  );
  const costSeries = costFullyPriced ? seriesOf((p) => p.costUsd ?? 0) : [];
  const costHeadline = formatCostOrDash(latest.costUsd);
  // "per run" is a claim that MCPJam measured the whole thing. It is only
  // true when every trial was priced AND none of the figures came from a
  // customer's runner; otherwise the sub-label says which of those is not so.
  const costSub =
    latest.costUsd === null
      ? "not priced"
      : latest.costedIterations < latest.total
        ? `${latest.costedIterations} of ${latest.total} iterations`
        : latest.hasRunnerReportedCost
          ? "includes runner-reported"
          : "per run";
  const toolCallSeries = seriesOf((p) => p.toolCalls);
  const toolCallHeadline = latest.toolCalls;
  const toolCallSub = context === "history" ? "tool calls / run" : "per run";
  const runLabels =
    runLabelsOverride ?? series.map((_, index) => `Run ${index + 1}`);

  const failing = latest.failed > 0;
  const verdict =
    context === "history"
      ? failing
        ? `${latest.failed} failed ${
            latest.failed === 1 ? "iteration" : "iterations"
          }`
        : latest.total > 0 && latest.passed === latest.total
          ? "All iterations passed"
          : "No failed iterations"
      : failing
        ? `${latest.failed} failing`
        : "All passing";
  // Missing timings are not zero-second runs. The history trend connects
  // recorded timings only, with the original run labels on each point.
  const latencyPoints = series.flatMap((point, index) =>
    context !== "history" ||
    (point.latencyP50 != null && point.latencyP95 != null)
      ? [{ point, label: runLabels[index] }]
      : [],
  );

  const deltaBadge =
    delta != null && delta !== 0 ? (
      <span
        className={cn(
          "text-[10px] font-medium tabular-nums",
          delta > 0 ? "text-success" : "text-destructive",
        )}
      >
        {delta > 0 ? "↑" : "↓"}
        {Math.abs(delta)}
        {context === "history" ? " pp" : ""}
      </span>
    ) : null;

  const verdictBadge = (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 font-semibold",
        matrixCell
          ? cn("text-[10px]", failing ? "text-destructive" : "text-success")
          : cn(
              "rounded-full px-2 py-0.5 text-[11px] text-foreground",
              context === "history"
                ? failing
                  ? "bg-destructive/10 text-destructive"
                  : "bg-muted text-foreground"
                : failing
                  ? "bg-destructive/50"
                  : "bg-success/50",
            ),
      )}
    >
      <span
        className={cn(
          "h-1.5 w-1.5 rounded-full",
          failing
            ? "bg-destructive"
            : context === "history" && latest.passed !== latest.total
              ? "bg-muted-foreground"
              : "bg-success",
        )}
      />
      {verdict}
    </span>
  );

  const passRateHeadline = (
    <span
      className={cn(
        "shrink-0 font-semibold leading-none tabular-nums tracking-tight text-foreground",
        matrixCell
          ? "text-[14px]"
          : compact
            ? vertical
              ? "text-[15px]"
              : "text-[22px]"
            : "text-[28px]",
      )}
    >
      {latest.passRate}%
    </span>
  );

  const passRateSub = (
    <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">
      {latest.passed}/{latest.total} passed
    </span>
  );

  const passSection = (
    <div
      className={cn(
        "flex min-w-0 flex-col justify-between",
        context === "history" &&
          "col-span-2 @min-[960px]/history-metrics:col-span-1",
        matrixCell
          ? "gap-1.5 px-3 py-2"
          : compact
            ? "gap-3 px-3.5 py-2.5"
            : "gap-3 px-5 py-3.5",
        vertical && !matrixCell && "gap-2",
      )}
      data-testid="metric-strip-pass-rate"
    >
      {vertical ? (
        matrixCell ? (
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {verdictBadge}
              {deltaBadge}
            </div>
            <div className="flex shrink-0 items-baseline gap-1.5">
              {passRateHeadline}
              {passRateSub}
            </div>
          </div>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {verdictBadge}
            {deltaBadge}
            {passRateHeadline}
            {passRateSub}
          </div>
        )
      ) : (
        <>
          {context !== "history" && (
            <div className="flex flex-wrap items-center gap-2">
              {verdictBadge}
              {deltaBadge}
            </div>
          )}
          <div className="flex items-baseline gap-2">
            {passRateHeadline}
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {latest.passed}/{latest.total} passed
            </span>
          </div>
        </>
      )}
      {showTrend ? (
        <div className="relative overflow-visible">
          <EvalSparkline
            bars={bars}
            points={seriesOf((p) => p.passRate)}
            pointLabels={runLabels}
            formatValue={(value) => `${value}%`}
            testId="metric-sparkline-pass-rate"
          />
        </div>
      ) : null}
    </div>
  );

  const costSection = showCost && (
    <TrendMetric
      label="Cost"
      value={costHeadline}
      sub={costSub}
      compact={compact}
      layout={layout}
      matrixCell={matrixCell}
      chart={
        // Empty when the window is not fully priced; `EvalSparkline` renders
        // nothing below two points, which is the intended suppression.
        showTrend && costSeries.length > 0 ? (
          <EvalSparkline
            bars={bars}
            points={costSeries}
            pointLabels={runLabels}
            formatValue={formatCost}
            testId="metric-sparkline-cost"
          />
        ) : null
      }
    />
  );

  const metricSections = (
    <>
      <LatencyTrendMetric
        bars={bars}
        p50={latest.latencyP50}
        p95={latest.latencyP95}
        p50Series={latencyPoints.map(({ point }) => point.latencyP50 ?? 0)}
        p95Series={latencyPoints.map(({ point }) => point.latencyP95 ?? 0)}
        pointLabels={latencyPoints.map(({ label }) => label)}
        showTrend={showTrend && latencyPoints.length >= 2}
        subLabel={context === "history" ? "latency / iteration" : "per run"}
        compact={compact}
        layout={layout}
        matrixCell={matrixCell}
        hint={hints?.latency}
        {...(hidePassRate ? { divider: false } : {})}
      />
      {!bars && costSection}
      <TrendMetric
        label="Tokens"
        value={formatCompactNumber(tokenHeadline)}
        sub={tokenSub}
        hint={hints?.tokens}
        compact={compact}
        layout={layout}
        matrixCell={matrixCell}
        chart={
          showTrend ? (
            <EvalSparkline
              bars={bars}
              points={tokenSeries}
              pointLabels={runLabels}
              formatValue={formatCompactNumber}
              testId="metric-sparkline-tokens"
            />
          ) : null
        }
      />
      <TrendMetric
        label="Tool calls"
        value={formatCompactNumber(toolCallHeadline)}
        sub={toolCallSub}
        hint={hints?.toolCalls}
        compact={compact}
        layout={layout}
        matrixCell={matrixCell}
        chart={
          showTrend ? (
            <EvalSparkline
              bars={bars}
              points={toolCallSeries}
              pointLabels={runLabels}
              formatValue={formatCompactNumber}
              testId="metric-sparkline-tool-calls"
            />
          ) : null
        }
      />
      {bars && costSection}
    </>
  );

  return (
    <div
      data-testid={testId}
      className={cn(
        surface === "card" && evalSurfaceCardClass,
        showTrend
          ? "overflow-visible"
          : surface === "card"
            ? "overflow-hidden"
            : "overflow-visible",
        vertical
          ? "flex flex-col divide-y divide-border/60"
          : hidePassRate
            ? showCost
              ? "grid grid-cols-2 @min-[960px]/history-metrics:grid-cols-4"
              : "grid grid-cols-2 @min-[960px]/history-metrics:grid-cols-3"
            : !showCost
              ? context === "history"
                ? "grid grid-cols-2 @min-[960px]/history-metrics:grid-cols-[1.4fr_1fr_1fr_1fr]"
                : "grid grid-cols-2 sm:grid-cols-[1.4fr_1fr_1fr_1fr]"
              : context === "history"
                ? "grid grid-cols-2 @min-[960px]/history-metrics:grid-cols-[1.5fr_1.3fr_0.8fr_1fr_0.9fr]"
                : compact
                  ? "grid grid-cols-2 sm:grid-cols-[1.2fr_1fr_1fr_1fr_1fr]"
                  : "grid grid-cols-[1.4fr_1fr_1fr_1fr_1fr]",
      )}
    >
      {hidePassRate ? null : passSection}
      {vertical ? (
        <div
          className={cn(
            "grid min-w-0 divide-x divide-border/60 [&>*]:min-w-0",
            showCost ? "grid-cols-4" : "grid-cols-3",
          )}
        >
          {metricSections}
        </div>
      ) : (
        metricSections
      )}
    </div>
  );
}
