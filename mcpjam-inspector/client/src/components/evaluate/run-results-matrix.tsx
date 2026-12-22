import { CaseAccounts } from "./run-account-facts";
import type {
  EvalRunDecisionChain,
  EvalRunDecisionDiagnostic,
} from "@mcpjam/sdk/contract";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { isEvalRunTerminalStatus } from "@mcpjam/sdk/contract";
import { Search } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@mcpjam/design-system/toggle-group";
import {
  EvalInspectBody,
  EvalInspectHeader,
  EvalInspectSheet,
} from "./eval-inspect-sheet";
import { cn } from "@mcpjam/design-system/cn";
import { resolveHostLogoByName } from "@/lib/host-logo";
import {
  average,
  compactMetric,
  formatCostOrDash,
  iterationLatencyP50,
  iterationLatencyP95,
  runClientLogo,
} from "../evals/helpers";
import { usePreferencesStoreWithDefaults } from "@/stores/preferences/preferences-provider";
import { formatRunCaseLatencyMs } from "../evals/run-case-groups";
import {
  IterationResultBadge,
  IterationResultMetadata,
} from "../evals/iteration-result-header";
import type {
  EvalIteration,
  EvalSuiteRun,
  EvalSuiteRunListItem,
} from "../evals/types";
import {
  ALL_EVAL_FILTER_VALUES,
  EvalListFilter,
} from "../evals/eval-list-filter";
import { runHistoryFilterClass } from "../evals/run-history-table";
import {
  buildRunResultsMatrix,
  resultCounts,
  type RunResultsMatrixData,
} from "./run-results-matrix-model";
import { cellStatus, type CellStatus } from "./run-queue-model";
import { CellResults } from "./run-results-cell";
import { RunModelBadge } from "./run-model-badge";
import { RunReviewQueue, type RunCaseLinkProps } from "./run-review-queue";
import { CaseIterations } from "./run-result-pages/case-iterations";
import { IterationReport } from "./run-result-pages/iteration-report";
import { iterationOutcome, outcomeLabel } from "./run-result-pages/outcome";
import {
  trackCaseResultViewed,
  trackIterationViewed,
} from "./run-result-pages/run-view-events";
import {
  followLink,
  type MatrixTarget,
} from "./run-result-pages/result-page-links";
import {
  readRunView,
  rememberRunView,
} from "./run-result-pages/run-view-memory";

const STATUS_LABEL: Record<CellStatus, string> = {
  failed: "Failures",
  stopped: "Stopped",
  passed: "Passed",
  running: "Running",
  queued: "Queued",
  cancelled: "Cancelled",
  // Shown on the cell, not offered as a filter: a recording that ended is a
  // finished result, the way the grid treated it before the cell moved out.
  left_recording: "Left the recording",
};
const STATUS_ORDER = [
  "failed",
  "passed",
  "running",
  "queued",
  "cancelled",
] as const satisfies readonly CellStatus[];

type MatrixView = "results" | "metrics";

function CellMetricValues({ items }: { items: EvalIteration[] }) {
  const tokenAverage = average(
    items.flatMap((item) =>
      typeof item.tokensUsed === "number" ? [item.tokensUsed] : [],
    ),
  );
  const callAverage = average(
    items.flatMap((item) =>
      item.actualToolCalls ? [item.actualToolCalls.length] : [],
    ),
  );
  const metricLabel =
    "text-[11px] font-semibold uppercase leading-[14px] tracking-[0.04em] text-muted-foreground";
  const metric = "flex min-w-0 flex-1 flex-col gap-0.5";
  const divider = "border-r border-border pr-2";
  return (
    <span className="flex min-h-16 w-full items-center tabular-nums">
      <span className={cn(metric, divider)}>
        <span className={metricLabel}>P50</span>
        <span className="text-base font-semibold leading-5">
          {formatRunCaseLatencyMs(iterationLatencyP50(items))}
        </span>
      </span>
      <span className={cn(metric, divider, "px-2")}>
        <span className={metricLabel}>P95</span>
        <span className="text-base font-semibold leading-5">
          {formatRunCaseLatencyMs(iterationLatencyP95(items))}
        </span>
      </span>
      {/* Both are the MEAN per iteration, not the case total — the heading has
          no room to say so, so the accessible name carries it. Reading these
          as totals would overstate a repeated case by its iteration count. */}
      <span
        className={cn(metric, divider, "px-2")}
        title="Average tokens per iteration"
      >
        <span className={metricLabel}>Tokens</span>
        <span
          className="text-base font-semibold leading-5"
          aria-label={
            tokenAverage === null
              ? "Tokens not recorded"
              : `${Math.round(tokenAverage).toLocaleString()} tokens per iteration on average`
          }
        >
          {tokenAverage === null ? "—" : compactMetric(tokenAverage)}
        </span>
      </span>
      <span
        className={cn(metric, "pl-2")}
        title="Average tool calls per iteration"
      >
        <span className={metricLabel}>Calls</span>
        <span
          className="text-base font-semibold leading-5"
          aria-label={
            callAverage === null
              ? "Tool calls not recorded"
              : `${callAverage.toFixed(1)} tool calls per iteration on average`
          }
        >
          {callAverage === null ? "—" : compactMetric(callAverage)}
        </span>
      </span>
    </span>
  );
}

export function RunResultsMatrix({
  run,
  runs = [],
  iterations,
  hostNamesById = new Map(),
  diagnostics = [],
  chains,
  suiteName,
  modelIds,
  toolbarExtra,
  extraFiltersActive = false,
  onClearExtraFilters,
  onFilterChange,
  onEditCase,
  onEditEvaluator,
  onEditJudge,
  caseResultHref,
  onOpenCaseResult,
  viewMemoryRunId,
}: {
  /** Target keys to show (`comparisonKey`; the bare model id when default). */
  modelIds?: readonly string[];
  run: EvalSuiteRun;
  runs?: readonly EvalSuiteRunListItem[];
  iterations: readonly EvalIteration[];
  hostNamesById?: ReadonlyMap<string, string | null>;
  diagnostics?: readonly EvalRunDecisionDiagnostic[];
  chains?: ReadonlyMap<string, EvalRunDecisionChain>;
  suiteName?: string;
  toolbarExtra?: ReactNode;
  extraFiltersActive?: boolean;
  onClearExtraFilters?: () => void;
  onFilterChange?: (filters: { search: string; status: string }) => void;
  onEditCase?: (testCaseId: string) => void;
  onEditEvaluator?: (testCaseId: string) => void;
  onEditJudge?: () => void;
  /** When set, each cell is a link to its test case page instead of a drawer. */
  caseResultHref?: (caseKey: string, target: MatrixTarget | null, iterationId?: string) => string;
  onOpenCaseResult?: (caseKey: string, target: MatrixTarget | null, iterationId?: string) => void;
  /** Seeds and keeps the filters and view under this run for the back button. */
  viewMemoryRunId?: string;
}) {
  const theme = usePreferencesStoreWithDefaults((state) => state.themeMode);
  const data = useMemo(() => {
    const matrix = buildRunResultsMatrix<EvalSuiteRunListItem>({
      run,
      runs,
      iterations,
      hostNamesById,
    });
    return {
      ...matrix,
      columnCount: matrix.targets.length,
      targets: modelIds
        ? matrix.targets.filter((target) => modelIds.includes(target.targetKey))
        : matrix.targets,
    };
  }, [run, runs, iterations, hostNamesById, modelIds]);
  const [remembered] = useState(() => readRunView(viewMemoryRunId));
  const [search, setSearch] = useState(remembered.search ?? "");
  const [status, setStatus] = useState(
    remembered.status ?? ALL_EVAL_FILTER_VALUES,
  );
  const [view, setView] = useState<MatrixView>(remembered.view ?? "results");
  // Running and Queued only while a run of this launch is still going.
  const showInFlight = [run, ...runs].some(
    (item) => !isEvalRunTerminalStatus(item.status),
  );
  const counts = resultCounts(
    data.targets.flatMap((target) => target.iterations),
  );
  const query = search.trim().toLowerCase();
  const statusOptions = STATUS_ORDER.filter((value) =>
    value === "running" || value === "queued"
      ? showInFlight
      : value === "cancelled"
        ? counts.cancelled > 0
        : true,
  ).filter((value) =>
    data.rows.some(
      (row) =>
        row.title.toLowerCase().includes(query) &&
        data.targets.some(
          (target) => cellStatus(target.cells.get(row.key) ?? []) === value,
        ),
    ),
  );
  const activeStatus = statusOptions.some((option) => option === status)
    ? status
    : ALL_EVAL_FILTER_VALUES;
  useEffect(() => {
    if (status !== activeStatus) setStatus(activeStatus);
  }, [status, activeStatus]);
  const [selection, setSelection] = useState<{
    caseKey: string;
    targetKey: string;
  } | null>(null);
  const [selectedIterationId, setSelectedIterationId] = useState<string | null>(
    null,
  );
  useEffect(() => {
    onFilterChange?.({ search: query, status: activeStatus });
  }, [query, activeStatus, onFilterChange]);
  useEffect(() => {
    rememberRunView(viewMemoryRunId, { search, status: activeStatus, view });
  }, [viewMemoryRunId, search, activeStatus, view]);
  const matchesCellStatus = (items: readonly EvalIteration[]) =>
    activeStatus === ALL_EVAL_FILTER_VALUES || cellStatus(items) === activeStatus;
  const rows = data.rows.filter(
    (row) =>
      row.title.toLowerCase().includes(query) &&
      (activeStatus === ALL_EVAL_FILTER_VALUES ||
        data.targets.some(
          (target) => matchesCellStatus(target.cells.get(row.key) ?? []),
        )),
  );
  const hasActiveFilters =
    Boolean(query) ||
    activeStatus !== ALL_EVAL_FILTER_VALUES ||
    extraFiltersActive;
  const clearFilters = () => {
    setSearch("");
    setStatus(ALL_EVAL_FILTER_VALUES);
    onClearExtraFilters?.();
  };
  const selectedRow = data.rows.find((row) => row.key === selection?.caseKey);
  const selectedTarget = data.targets.find(
    (target) => target.key === selection?.targetKey,
  );
  const selectedItems =
    selectedRow && selectedTarget
      ? (selectedTarget.cells.get(selectedRow.key) ?? [])
      : [];
  const selectedIteration =
    selectedItems.find((item) => item._id === selectedIterationId) ?? null;
  const cellClass = cn(
    "flex h-full w-full flex-col text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    view === "results"
      ? "min-h-16 justify-center px-2 py-4"
      : "min-h-16 justify-center p-3",
  );
  const cellBody = (items: EvalIteration[]) =>
    view === "results" ? (
      <CellResults items={items} />
    ) : (
      <CellMetricValues items={items} />
    );
  // A link names its column whenever the grid could show more than one.
  const linkTarget = (target: MatrixTarget) =>
    data.columnCount > 1 || modelIds || extraFiltersActive ? target : null;
  const caseLinkProps: RunCaseLinkProps | undefined = caseResultHref
    ? (caseKey, target, ...iteration) => ({
        href: caseResultHref(caseKey, linkTarget(target), ...iteration),
        onClick: (event) =>
          onOpenCaseResult &&
          followLink(event, () => onOpenCaseResult(caseKey, linkTarget(target), ...iteration)),
      })
    : undefined;
  // Views name the run whose page is open, even on a sibling run's column, so
  // each joins the one run visit that page recorded.
  const viewedRun = { suiteId: run.suiteId, runId: run._id };
  const inspectCase = (caseKey: string, target: MatrixTarget, iterationId?: string) => {
    setSelectedIterationId(iterationId ?? null);
    setSelection({ caseKey, targetKey: target.key });
    if (iterationId) trackIterationViewed(viewedRun, target.run._id, "drawer", "grid");
    else trackCaseResultViewed(viewedRun, target.run._id, "drawer");
  };

  return (
    <section
      className="flex min-w-0 flex-col gap-3 px-5 py-5"
      aria-label="Test case results"
      data-testid="run-results-matrix"
    >
      <RunReviewQueue
        rows={rows}
        targets={data.targets}
        matchesCellStatus={matchesCellStatus}
        caseLinkProps={caseLinkProps}
        onInspectCase={inspectCase}
        theme={theme}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex items-center gap-4">
          <h3 className="text-lg font-semibold tracking-tight">
            <span className="tabular-nums">{data.rows.length}</span>{" "}
            {data.rows.length === 1 ? "Test case" : "Test cases"}
          </h3>
          <ToggleGroup
            type="single"
            value={view}
            onValueChange={(value) => value && setView(value as MatrixView)}
            aria-label="Test case data view"
            className="gap-0.5 bg-muted p-0.5"
          >
            <ToggleGroupItem
              value="results"
              className="h-7 min-w-0 flex-none rounded-sm px-2.5 text-xs font-medium text-muted-foreground data-[state=on]:bg-card data-[state=on]:font-semibold data-[state=on]:text-card-foreground data-[state=on]:shadow-sm first:rounded-sm last:rounded-sm"
            >
              Results
            </ToggleGroupItem>
            <ToggleGroupItem
              value="metrics"
              className="h-7 min-w-0 flex-none rounded-sm px-2.5 text-xs font-medium text-muted-foreground data-[state=on]:bg-card data-[state=on]:font-semibold data-[state=on]:text-card-foreground data-[state=on]:shadow-sm first:rounded-sm last:rounded-sm"
            >
              Metrics
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div
          className="flex flex-wrap items-center gap-2"
          data-testid="run-results-toolbar"
        >
          <div className="relative w-56 max-w-full">
            <Search
              aria-hidden
              className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              className={cn(
                runHistoryFilterClass,
                "w-full max-w-none pl-8 md:text-[11px] dark:bg-card",
              )}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Find a test case…"
              aria-label="Find a test case"
            />
          </div>
          <EvalListFilter
            label="Status"
            className="w-32"
            value={activeStatus}
            options={[...statusOptions]}
            formatOption={(value) => {
              const known = STATUS_ORDER.find((option) => option === value);
              return known ? STATUS_LABEL[known] : value;
            }}
            onChange={setStatus}
          />
          {toolbarExtra}
          {hasActiveFilters && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-[11px]"
              onClick={clearFilters}
            >
              Clear filters
            </Button>
          )}
        </div>
      </div>
      <div className="@container/results min-w-0 overflow-x-auto rounded-lg border border-border">
        <table
          className="w-full table-fixed border-collapse text-left text-xs"
          style={{ minWidth: 240 + data.targets.length * 220 }}
        >
          <caption className="sr-only">
            Test cases by client and model. Counts describe iterations, not case
            verdicts.
          </caption>
          <colgroup>
            <col className="w-[200px] sm:w-[240px]" />
            {data.targets.map((target) => (
              <col key={target.key} />
            ))}
          </colgroup>
          <thead>
            <tr className="border-b border-border bg-muted/30">
              <th
                scope="col"
                className="left-0 z-10 bg-card p-4 align-bottom font-medium @min-[30rem]/results:sticky"
              >
                <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
                  Test case
                </span>
              </th>
              {data.targets.map((target) => (
                <th
                  scope="col"
                  key={target.key}
                  className="border-l border-border p-4 align-top font-normal"
                >
                  <div className="flex items-center gap-2 font-semibold text-foreground">
                    <img
                      src={
                        runClientLogo(target.run, theme) ??
                        resolveHostLogoByName(target.client, theme)
                      }
                      alt=""
                      className="size-5 object-contain"
                    />
                    {target.client}
                  </div>
                  <RunModelBadge className="mt-1" model={target.model} />
                  <div className="mt-3 flex items-baseline gap-1">
                    <span className="text-lg font-semibold tabular-nums">
                      {target.counts.passed}/{target.iterations.length}
                    </span>
                    <span className="text-[10px] text-muted-foreground">
                      iters passed
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
                    <span>p95 {formatRunCaseLatencyMs(target.p95Ms)}</span>
                    <span
                      title={`${
                        target.cost.costedIterations
                      } iterations priced${
                        target.cost.hasRunnerReported
                          ? "; includes runner-reported cost"
                          : ""
                      }`}
                    >
                      {formatCostOrDash(target.cost.totalUsd)}
                      {target.cost.costedIterations > 0 &&
                      target.cost.costedIterations < target.iterations.length
                        ? " · partial"
                        : ""}
                    </span>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.key}
                className="group border-b border-border/60 last:border-0"
              >
                <th
                  scope="row"
                  className={cn(
                    "left-0 z-10 bg-card p-0 align-top font-medium @min-[30rem]/results:sticky",
                    onEditCase && row.testCaseId && "hover:bg-muted/50",
                  )}
                >
                  {onEditCase && row.testCaseId ? (
                    <button
                      type="button"
                      className="block min-h-16 w-full break-words p-4 text-left text-[13px] leading-5 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      aria-label={`Open test case: ${row.title}`}
                      onClick={() => onEditCase(row.testCaseId!)}
                    >
                      {row.title}
                    </button>
                  ) : (
                    <span className="block break-words p-4 text-[13px] leading-5">
                      {row.title}
                    </span>
                  )}
                </th>
                {data.targets.map((target) => {
                  const items = target.cells.get(row.key) ?? [];
                  return (
                    <td
                      key={target.key}
                      className="border-l border-border/60 p-0 align-top"
                    >
                      {items.length && caseLinkProps ? (
                        <a
                          {...caseLinkProps(row.key, target)}
                          aria-label={`Open ${row.title} on ${target.client} · ${target.model}`}
                          className={cellClass}
                        >
                          {cellBody(items)}
                        </a>
                      ) : items.length ? (
                        <button
                          type="button"
                          onClick={() => inspectCase(row.key, target)}
                          aria-label={`Inspect ${row.title} on ${target.client} · ${target.model}`}
                          className={cellClass}
                        >
                          {cellBody(items)}
                        </button>
                      ) : (
                        <div className="p-4 text-muted-foreground">
                          —
                          <span className="mt-1 block text-[10px]">
                            {["running", "pending"].includes(target.run.status)
                              ? "Awaiting iterations"
                              : "No recorded iterations"}
                          </span>
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="px-5 py-10 text-center text-sm text-muted-foreground">
            {data.rows.length
              ? "No cases match these filters."
              : "Waiting for the first test case results."}
          </div>
        )}
      </div>
      <EvalInspectSheet
        open={Boolean(selectedRow && selectedTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setSelection(null);
            setSelectedIterationId(null);
          }
        }}
      >
        {selectedRow &&
          selectedTarget &&
          (selectedIteration ? (
            <IterationDrawer
              iteration={selectedIteration}
              iterationNumber={
                selectedIteration.iterationNumber ??
                selectedItems.findIndex(
                  (item) => item._id === selectedIteration._id,
                ) + 1
              }
              target={selectedTarget}
              caseTitle={selectedRow.title}
              suiteName={suiteName}
              diagnostic={diagnostics.find(
                (item) => item.iterationId === selectedIteration._id,
              )}
              chain={chains?.get(selectedIteration._id)}
              onBack={() => setSelectedIterationId(null)}
              onEditJudge={onEditJudge}
              onEditEvaluator={
                onEditEvaluator && selectedRow.testCaseId
                  ? () => {
                      setSelection(null);
                      setSelectedIterationId(null);
                      onEditEvaluator(selectedRow.testCaseId!);
                    }
                  : undefined
              }
            />
          ) : (
            <>
              <EvalInspectHeader
                title={selectedRow.title}
                description="Test case averages and recorded iterations."
                descriptionSrOnly
              />
              <EvalInspectBody>
                <div
                  className="mb-2 flex flex-wrap items-center justify-between gap-3"
                  aria-label="Viewing client and model"
                >
                  <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
                    Test case averages
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {data.targets.map((target) => (
                      <Button
                        key={target.key}
                        size="sm"
                        className="h-7 rounded-full px-2.5 text-xs"
                        variant={
                          target.key === selectedTarget.key
                            ? "secondary"
                            : "outline"
                        }
                        aria-pressed={target.key === selectedTarget.key}
                        onClick={() => {
                          setSelectedIterationId(null);
                          setSelection({
                            caseKey: selectedRow.key,
                            targetKey: target.key,
                          });
                        }}
                      >
                        {target.client} · {target.model}
                      </Button>
                    ))}
                  </div>
                </div>
                <CaseIterations
                  target={selectedTarget}
                  caseKey={selectedRow.key}
                  onSelectIteration={(iterationId) => {
                    setSelectedIterationId(iterationId);
                    trackIterationViewed(
                      viewedRun,
                      selectedTarget.run._id,
                      "drawer",
                      "grid",
                    );
                  }}
                />
                {onEditCase && selectedRow.testCaseId && (
                  <div className="mt-4 flex justify-end">
                    <Button
                      onClick={() => {
                        setSelection(null);
                        onEditCase(selectedRow.testCaseId!);
                      }}
                    >
                      Edit test case
                    </Button>
                  </div>
                )}
              </EvalInspectBody>
            </>
          ))}
      </EvalInspectSheet>
    </section>
  );
}

function IterationDrawer({
  iteration,
  iterationNumber,
  target,
  caseTitle,
  suiteName,
  diagnostic,
  chain,
  onBack,
  onEditEvaluator,
  onEditJudge,
}: {
  iteration: EvalIteration;
  iterationNumber: number;
  target: RunResultsMatrixData["targets"][number];
  caseTitle: string;
  suiteName?: string;
  diagnostic?: EvalRunDecisionDiagnostic;
  chain?: EvalRunDecisionChain;
  onBack: () => void;
  onEditEvaluator?: () => void;
  onEditJudge?: () => void;
}) {
  const result = iterationOutcome(iteration);
  return (
    <>
      <EvalInspectHeader
        crumb={
          <>
            {caseTitle} <span aria-hidden="true">›</span>{" "}
            {suiteName ?? target.run.name ?? "Run"} #{target.run.runNumber}
          </>
        }
        onBack={onBack}
        backAriaLabel="Back to test case iterations"
        title={`Iteration #${iterationNumber}`}
        badge={
          <IterationResultBadge result={result} label={outcomeLabel(result)} />
        }
        metadata={
          <IterationResultMetadata
            clientName={target.client}
            clientLogo={runClientLogo(target.run)}
            model={target.model}
            timestamp={
              iteration.createdAt ?? iteration.startedAt ?? iteration.updatedAt
            }
            iterationId={iteration._id}
            details={<CaseAccounts run={target.run} testCaseId={iteration.testCaseId} />}
            density="compact"
          />
        }
      />
      {/* `fill` keeps IterationDetails / TraceViewer in a definite flex
          height so the Trace tab paints instead of collapsing to the resize
          handle. */}
      <EvalInspectBody fill>
        <IterationReport
          iteration={iteration}
          target={target}
          diagnostic={diagnostic}
          chain={chain}
          onEditEvaluator={onEditEvaluator}
          onEditJudge={onEditJudge}
        />
      </EvalInspectBody>
    </>
  );
}
