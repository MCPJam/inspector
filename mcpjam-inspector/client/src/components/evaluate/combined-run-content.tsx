import type { EvalSuiteRunListItem } from "@/components/evals/types";
import {
  dependentFilterOptions,
  selectedFilter,
} from "../evals/filter-options";
import { useCallback, useEffect, useMemo, useState } from "react";
import { SHOW_RUN_REPORT_FINDINGS } from "@/components/shared/actionable-insights/run-report-findings-visibility";
import { SurfaceLimitNotice } from "@/components/billing/SurfaceLimitNotice";
import { extractEvaluateMidRunLimitRefusal } from "@/lib/limit-refusal-adapter";
import type {
  EvalRunDecisionDiagnostic,
  EvalRunDecisionChain,
} from "@mcpjam/sdk/contract";
import { useEvalRunDecisionDetail } from "@/hooks/use-eval-run-decision-summary";
import { useEvalRunIterationChains } from "@/hooks/use-eval-run-iteration-chains";
import { evalRunDecisionRevision } from "@/lib/evals/eval-decision-summary-store";
import { isEvalRunTerminalStatus } from "@mcpjam/sdk/contract";
import { Button } from "@mcpjam/design-system/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@mcpjam/design-system/select";
import { useServerQuality } from "../evals/use-server-quality";
import {
  EvalListFilter,
  ALL_EVAL_FILTER_VALUES,
} from "../evals/eval-list-filter";
import { useProjectRunHistory } from "../evals/use-project-run-history";
import type { EvalSuiteRun, EvalIteration } from "../evals/types";
import { buildRunResultsMatrix } from "./run-results-matrix-model";
import { cellStatus } from "./run-queue-model";
import { targetKeyLabel } from "@/lib/eval-target-key";
import { RunResultsMatrix } from "./run-results-matrix";
import {
  buildRunVerdictHero,
  heroStatsFor,
  type RunVerdictHeroView,
} from "./run-verdict-hero-model";
import {
  buildHeroPairings,
  buildHeroStatDeltas,
  previousHeroIterations,
  previousLaunchRuns,
} from "./run-verdict-hero-deltas";
import { HeroExplanation, RunVerdictHero } from "./run-verdict-hero";
import { UnifiedFindingsSection } from "./unified-findings-section";
import { useRunErrorBreakdownToast } from "./run-error-breakdown";
import { buildRunErrorBreakdown } from "./run-error-breakdown-model";
import type { SingleRunContent } from "./evaluate-run-content";
import { useCaseResultLinks } from "./run-result-pages/result-page-links";
import { RunScriptNotices } from "../evals/code-grading/script-failure-cards";
import {
  readRunView,
  rememberRunView,
  useRunScrollMemory,
} from "./run-result-pages/run-view-memory";

type MemberReport = {
  pending: boolean;
  view: RunVerdictHeroView;
  diagnostics: readonly EvalRunDecisionDiagnostic[];
  chains: ReadonlyMap<string, EvalRunDecisionChain>;
};

/**
 * One report, even when execution was distributed across several clients.
 *
 * Findings remain scoped to one selected run. Switching the selector replaces
 * the mounted controller and subscription; it never merges evidence populations
 * or requests analysis for the other members of the combined report.
 */
export function CombinedRunContent({
  run: routeRun,
  runs,
  projectId,
  suiteName,
  hostNamesById = new Map(),
  siblingRuns = [],
  allIterations,
  previousRunId,
  decisionSummaryEnabled,
  onEditCase,
  onEditEvaluator,
  onEditScripts,
  onEditJudge,
  renderJudgeRecovery,
  onOpenIteration,
}: Parameters<typeof SingleRunContent>[0] & { runs: EvalSuiteRunListItem[] }) {
  const [findingsRunId, setFindingsRunId] = useState(routeRun._id);
  const caseResultLinks = useCaseResultLinks(routeRun);
  const history = useProjectRunHistory(
    projectId ?? "",
    runs,
    Boolean(projectId),
  );
  const memoryRunId = caseResultLinks.viewMemoryRunId;
  const [client, setClient] = useState(
    () => readRunView(memoryRunId).client ?? ALL_EVAL_FILTER_VALUES,
  );
  const [model, setModel] = useState(
    () => readRunView(memoryRunId).model ?? ALL_EVAL_FILTER_VALUES,
  );
  useEffect(() => {
    rememberRunView(memoryRunId, { client, model });
  }, [memoryRunId, client, model]);
  const [matrixFilters, setMatrixFilters] = useState({
    search: "",
    status: ALL_EVAL_FILTER_VALUES,
  });
  const [reports, setReports] = useState<Map<string, MemberReport>>(new Map());
  const record = useCallback((id: string, report: MemberReport) => {
    setReports((previous) => new Map(previous).set(id, report));
  }, []);
  const hydratedRuns = runs.flatMap((run) => {
    const full =
      run._id === routeRun._id ? routeRun : history.details.get(run._id)?.run;
    return full ? [full] : [];
  });
  // The grid reads the rows the page subscribes to whenever it has them. The
  // history read is fetched once and refreshed only when a run row changes,
  // so while cases start and finish, or a cancel settles them, its cells
  // would keep saying Running or Queued after the header moved on.
  const liveRows = new Map<string, EvalIteration[]>();
  for (const iteration of allIterations ?? []) {
    const runId = iteration.suiteRunId;
    if (!runId) continue;
    const rows = liveRows.get(runId);
    if (rows) rows.push(iteration);
    else liveRows.set(runId, [iteration]);
  }
  const iterations = runs.flatMap(
    (run) =>
      liveRows.get(run._id) ?? history.details.get(run._id)?.iterations ?? [],
  );
  // Ready once the loading panel gives way to the grid, so a slow member
  // run does not close the restore window before its rows exist.
  const scroll = useRunScrollMemory(
    memoryRunId,
    iterations.length > 0 &&
      !(history.loading && runs.some((run) => !history.details.has(run._id))),
  );
  const matrix = buildRunResultsMatrix({
    run: routeRun,
    runs: hydratedRuns,
    iterations,
    hostNamesById,
  });
  const targets = matrix.targets.filter(
    (target) =>
      (client === ALL_EVAL_FILTER_VALUES || target.client === client) &&
      (model === ALL_EVAL_FILTER_VALUES || target.targetKey === model),
  );
  const selectedRunIds = new Set(targets.map((target) => target.run._id));
  const selectedRuns = hydratedRuns.filter((run) =>
    selectedRunIds.has(run._id),
  );
  const findingsRun =
    selectedRuns.find((run) => run._id === findingsRunId) ??
    selectedRuns.find((run) => run._id === routeRun._id) ??
    selectedRuns[0];
  // Use every target of this run for the label, even when the results table
  // filters out a model: the snapshot still describes the whole selected run.
  const findingRunLabel = (runId: string) => {
    const members = matrix.targets.filter((target) => target.run._id === runId);
    return `${members[0]?.client ?? "Client"} · ${members
      .map((target) => target.model)
      .join(", ")}`;
  };
  const selectedIterations = targets.flatMap((target) => target.iterations);
  const selectedReports = selectedRuns.flatMap(
    (run) => reports.get(run._id) ?? [],
  );
  const isFiltered =
    client !== ALL_EVAL_FILTER_VALUES || model !== ALL_EVAL_FILTER_VALUES;
  const suiteRuns = siblingRuns.length > 0 ? siblingRuns : hydratedRuns;
  const previousIterations = previousHeroIterations({
    selectedRuns,
    suiteRuns,
    allIterations,
    previousRunId,
    selectedPairings: isFiltered ? targets : undefined,
  });
  const previousLaunch = previousLaunchRuns(
    selectedRuns,
    suiteRuns,
    previousRunId,
  );
  const pairings = buildHeroPairings({
    targets,
    previousLaunch,
    previousIterations,
  });
  const view = {
    ...combinedReportView(
      selectedRuns,
      selectedIterations,
      selectedReports.map((report) => report.view),
      isFiltered,
      previousIterations,
      isFiltered ? selectedRuns.length : runs.length,
    ),
    pairings,
  };
  const fullVerdict = combinedReportView(
    hydratedRuns,
    iterations,
    hydratedRuns.flatMap((run) => reports.get(run._id)?.view ?? []),
    false,
    previousIterations,
    runs.length,
  ).verdict;
  const diagnostics = selectedReports.flatMap((report) => report.diagnostics);
  const chains = new Map(
    selectedReports.flatMap((report) => [...report.chains]),
  );
  // The toast always covers the entire launch, independently of table filters.
  const launchRuns = [
    ...new Map(
      matrix.targets.map((target) => [target.run._id, target.run]),
    ).values(),
  ];
  const launchReports = launchRuns.flatMap((run) => reports.get(run._id) ?? []);
  const errorBreakdown =
    !history.loading &&
    history.errorCount === 0 &&
    launchRuns.length > 0 &&
    runs.every((run) => history.details.has(run._id)) &&
    launchRuns.every(
      (run) =>
        history.details.has(run._id) && isEvalRunTerminalStatus(run.status),
    ) &&
    launchReports.length === launchRuns.length &&
    launchReports.every((report) => !report.pending)
      ? buildRunErrorBreakdown({
          iterations: matrix.targets.flatMap((target) => target.iterations),
          diagnostics: launchReports.flatMap((report) => report.diagnostics),
          chains: new Map(
            launchReports.flatMap((report) => [...report.chains]),
          ),
        })
      : null;
  useRunErrorBreakdownToast(
    String(routeRun.runGroupId ?? routeRun._id),
    errorBreakdown,
    projectId ?? undefined,
  );
  const clearPairingFilters = () => {
    setClient(ALL_EVAL_FILTER_VALUES);
    setModel(ALL_EVAL_FILTER_VALUES);
    setMatrixFilters({ search: "", status: ALL_EVAL_FILTER_VALUES });
  };
  const optionTargets = matrix.targets.filter(
    (target) =>
      (!matrixFilters.search &&
        matrixFilters.status === ALL_EVAL_FILTER_VALUES) ||
      matrix.rows.some(
        (row) =>
          (target.cells.get(row.key)?.length ?? 0) > 0 &&
          row.title.toLowerCase().includes(matrixFilters.search) &&
          (matrixFilters.status === ALL_EVAL_FILTER_VALUES ||
            cellStatus(target.cells.get(row.key) ?? []) ===
              matrixFilters.status),
      ),
  );
  const options = dependentFilterOptions(optionTargets, {
    client: {
      selected: selectedFilter(client),
      values: (target) => [target.client],
    },
    model: {
      selected: selectedFilter(model),
      values: (target) => [target.targetKey],
    },
  });
  // Model options are TARGETS; a default target reads as its model id exactly
  // as before, two efforts of one model read "model · Low" / "model · High".
  const allTargetKeys = matrix.targets.map((target) => target.targetKey);
  const formatModelOption = (key: string) =>
    targetKeyLabel(key, allTargetKeys, (modelId) => modelId);
  const pairingFilterProps = {
    client,
    model,
    clientOptions: options.client,
    modelOptions: options.model,
    formatModelOption,
    isFiltered,
    onClientChange: setClient,
    onModelChange: setModel,
    onClear: clearPairingFilters,
  };
  const midRunLimitRefusal = useMemo(
    () => extractEvaluateMidRunLimitRefusal(iterations),
    [iterations],
  );
  return (
    <div
      {...scroll}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      data-testid="combined-run-content"
    >
      {midRunLimitRefusal ? (
        <div className="px-5 pt-4" data-testid="evaluate-mid-run-limit-notice">
          <SurfaceLimitNotice
            refusal={midRunLimitRefusal}
            activity="evaluate"
          />
        </div>
      ) : null}
      {hydratedRuns.map((run) => {
        const detail = history.details.get(run._id);
        return detail ? (
          <MemberDecision
            key={`${run._id}:${evalRunDecisionRevision(run)}`}
            run={run}
            iterations={detail.iterations}
            projectId={projectId}
            enabled={decisionSummaryEnabled}
            onReport={record}
          />
        ) : null;
      })}
      {history.loading && runs.some((run) => !history.details.has(run._id)) ? (
        <div className="px-5 py-3">
          <PairingFilters {...pairingFilterProps} showClear />
          <p role="status" className="pt-2 text-sm text-muted-foreground">
            Loading results for every client and model…
          </p>
        </div>
      ) : history.errorCount ? (
        <div role="alert" className="p-5 text-sm">
          Results unavailable for {history.errorCount} client/model pairings.{" "}
          <Button variant="ghost" size="sm" onClick={history.retry}>
            Retry results
          </Button>
        </div>
      ) : !targets.length ? (
        <div className="px-5 py-3">
          <PairingFilters {...pairingFilterProps} showClear />
          <p className="pt-2 text-sm text-muted-foreground">
            No results match these filters.
          </p>
        </div>
      ) : (
        <>
          <RunVerdictHero
            view={view}
            headerVerdict={fullVerdict}
            explanation={null}
          />
          {renderJudgeRecovery &&
            selectedRuns.map((run) =>
              renderJudgeRecovery(
                run,
                liveRows.get(run._id) ??
                  history.details.get(run._id)?.iterations ??
                  [],
                selectedRuns.length > 1 ? findingRunLabel(run._id) : undefined,
              ),
            )}
          {/* Each member ran its own scripts; filtered-out members stay hidden. */}
          {selectedRuns.map((run) => (
            <RunScriptNotices
              key={run._id}
              run={run}
              {...(selectedRuns.length > 1
                ? { label: findingRunLabel(run._id) }
                : {})}
              onEditScripts={onEditScripts}
            />
          ))}
          {SHOW_RUN_REPORT_FINDINGS && findingsRun ? (
            <div data-testid="combined-run-findings">
              <SelectedRunFindings
                scopeControl={
                  <Select
                    value={findingsRun._id}
                    onValueChange={setFindingsRunId}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="Findings for"
                      className="w-auto max-w-full"
                    >
                      <span className="truncate">
                        {findingRunLabel(findingsRun._id)}
                      </span>
                    </SelectTrigger>
                    <SelectContent>
                      {selectedRuns.map((run) => (
                        <SelectItem key={run._id} value={run._id}>
                          {findingRunLabel(run._id)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                }
                key={findingsRun._id}
                run={findingsRun}
                view={reports.get(findingsRun._id)?.view}
                chains={reports.get(findingsRun._id)?.chains}
                diagnostics={reports.get(findingsRun._id)?.diagnostics}
                iterations={
                  history.details.get(findingsRun._id)?.iterations ?? []
                }
                onOpenIteration={onOpenIteration}
              />
            </div>
          ) : null}
          <div className="min-w-0">
            <RunResultsMatrix
              onEditCase={onEditCase}
              onEditEvaluator={onEditEvaluator}
              onEditJudge={onEditJudge}
              {...caseResultLinks}
              run={selectedRuns[0]}
              suiteName={suiteName}
              runs={selectedRuns}
              iterations={selectedIterations}
              hostNamesById={hostNamesById}
              diagnostics={diagnostics}
              chains={chains}
              modelIds={model === ALL_EVAL_FILTER_VALUES ? undefined : [model]}
              toolbarExtra={<PairingFilters {...pairingFilterProps} />}
              extraFiltersActive={isFiltered}
              onClearExtraFilters={clearPairingFilters}
              onFilterChange={setMatrixFilters}
            />
          </div>
        </>
      )}
    </div>
  );
}

function SelectedRunFindings({
  scopeControl,
  run,
  view,
  iterations,
  chains,
  diagnostics,
  onOpenIteration,
}: {
  scopeControl?: React.ReactNode;
  run: EvalSuiteRun;
  view?: RunVerdictHeroView;
  iterations: readonly EvalIteration[];
  chains?: ReadonlyMap<string, EvalRunDecisionChain>;
  diagnostics?: readonly EvalRunDecisionDiagnostic[];
  onOpenIteration: Parameters<typeof SingleRunContent>[0]["onOpenIteration"];
}) {
  const generation = useServerQuality(run);
  const openEvidence = (iterationId: string) => {
    const iteration = iterations.find(
      (row) => row._id === iterationId && row.suiteRunId === run._id,
    );
    if (iteration?.testCaseId) {
      onOpenIteration?.({ testCaseId: iteration.testCaseId, iterationId });
    }
  };
  return (
    <UnifiedFindingsSection
      scopeControl={scopeControl}
      suiteRunId={run._id}
      iterations={iterations}
      chains={chains}
      diagnostics={diagnostics}
      // Before the Findings panel, these columns came directly from the
      // run's diagnostics. Keep them available without requesting AI, scoped
      // to the selected run. With no diagnosis, retain the panel's empty state.
      fallback={
        view?.sentence.kind === "brokeAt" ? (
          <HeroExplanation view={view} />
        ) : undefined
      }
      generation={{
        pending: generation.pending,
        failedGeneration: generation.failedGeneration,
        error: generation.error,
        unavailable: generation.unavailable,
        canRequest: generation.canRequest,
        requestInsight: generation.requestFindings,
      }}
      {...(onOpenIteration ? { onOpenIteration: openEvidence } : {})}
    />
  );
}

function PairingFilters({
  client,
  model,
  clientOptions,
  modelOptions,
  formatModelOption,
  isFiltered,
  onClientChange,
  onModelChange,
  onClear,
  showClear = false,
}: {
  client: string;
  model: string;
  clientOptions: string[];
  modelOptions: string[];
  formatModelOption?: (option: string) => string;
  isFiltered: boolean;
  onClientChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onClear: () => void;
  showClear?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <EvalListFilter
        label="Client"
        className="w-28"
        value={client}
        options={clientOptions}
        onChange={onClientChange}
      />
      <EvalListFilter
        label="Model"
        className="w-40"
        value={model}
        options={modelOptions}
        formatOption={formatModelOption}
        onChange={onModelChange}
      />
      {showClear && isFiltered ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 text-[11px]"
          onClick={onClear}
        >
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}

function MemberDecision({
  run,
  iterations,
  projectId,
  enabled,
  onReport,
}: {
  run: EvalSuiteRun;
  iterations: EvalIteration[];
  projectId: string | null | undefined;
  enabled: boolean;
  onReport: (id: string, report: MemberReport) => void;
}) {
  const active =
    Boolean(projectId) && enabled && isEvalRunTerminalStatus(run.status);
  const detail = useEvalRunDecisionDetail({
    projectId,
    runId: run._id,
    enabled: active,
    revision: evalRunDecisionRevision(run),
  });
  const chains = useEvalRunIterationChains({ projectId, run, enabled: active });
  const report = useMemo(
    () => ({
      pending:
        active &&
        (["disabled", "loading"].includes(detail.status) ||
          ["disabled", "loading"].includes(chains.status)),
      view: buildRunVerdictHero({ run, iterations, decision: detail }),
      diagnostics: detail.diagnostics,
      chains: chains.chains,
    }),
    [
      run,
      iterations,
      active,
      detail.status,
      detail.summary,
      detail.diagnostics,
      chains.chains,
      chains.status,
    ],
  );
  // Decision hooks can return fresh empty arrays while loading. Publish only
  // a changed reading, not a new array identity from the parent's own render.
  const fingerprint = JSON.stringify([
    report.view,
    report.pending,
    report.diagnostics,
    [...report.chains],
  ]);
  useEffect(() => {
    onReport(run._id, report);
  }, [run._id, fingerprint, onReport]);
  return null;
}

/** Preserve each recorded decision; a mixed outcome is never one member's verdict. */
export function combinedReportView(
  runs: EvalSuiteRun[],
  iterations: EvalIteration[],
  views: RunVerdictHeroView[],
  filtered: boolean,
  previousIterations?: EvalIteration[] | null,
  expectedMembers = runs.length,
): RunVerdictHeroView {
  const fallback = buildRunVerdictHero({
    run: runs[0] ?? ({ status: "pending" } as EvalSuiteRun),
    iterations,
    decision: { status: "disabled", summary: null, diagnostics: [] },
  });
  const pending =
    views.length < expectedMembers || views.some((view) => view.pending);
  const words = new Set(views.map((view) => view.verdict.word));
  const iterationIds = new Set(iterations.map((iteration) => iteration._id));
  const focusView =
    views.find(
      (view) =>
        view.focus &&
        (!filtered || iterationIds.has(view.focus.diagnostic.iterationId)),
    ) ?? (filtered ? undefined : views[0]);
  const stats = { ...fallback.stats, cases: { kind: "unavailable" as const } };
  const previousStats =
    previousIterations && previousIterations.length > 0
      ? {
          ...heroStatsFor({
            run: runs[0] ?? ({ status: "pending" } as EvalSuiteRun),
            iterations: previousIterations,
            decision: { status: "disabled", summary: null, diagnostics: [] },
          }),
          cases: { kind: "unavailable" as const },
        }
      : null;
  return {
    ...fallback,
    pending,
    verdict: pending
      ? { word: "Loading results", tone: "neutral", undecidedLine: null }
      : filtered
        ? {
            word: "Filtered results",
            tone: "neutral",
            undecidedLine: "Across the selected client/model pairings",
          }
        : words.size === 1
          ? {
              ...views[0].verdict,
              undecidedLine: filtered
                ? "Across the selected client/model pairings"
                : `Across all ${runs.length} client/model configurations`,
            }
          : {
              word: "Mixed results",
              tone: "neutral",
              undecidedLine: [...words].join(" · "),
            },
    focus: focusView?.focus ?? null,
    sentence:
      focusView?.sentence ??
      (filtered
        ? {
            kind: "unavailable",
            text: "Results for the selected clients and models.",
          }
        : fallback.sentence),
    // Iteration measurements span precisely the visible population. Do not add
    // canonical case counts from different clients as though they were unique cases.
    stats,
    pairings: fallback.pairings,
    deltas: previousStats ? buildHeroStatDeltas(stats, previousStats) : null,
  };
}
