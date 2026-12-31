/**
 * Evaluate (New) run page — this run only, plus Compare.
 *
 * The shipped Evaluate tab still folds a selected run into SuiteResultsSplit
 * (All runs + the rail). This page is the opt-in replacement: no rail, no
 * other-run list. Compare is a picker ({@link EvaluateRunCompare}) that then
 * uses the existing `compareToRunId` route / RunDiffView.
 */
import { EvalsRunInCi } from "@/components/ci-cd/evals-run-in-ci";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { SuiteRunReview, type SuiteRunReviewProps } from "./suite-run-review";
import { JourneyRunFacts } from "./journey-run-facts";
import { PreviewRunFindings } from "./authoring/preview-run-findings";
import { UncertainWritesLine } from "./uncertain-writes-notice";
import { uncertainWriteToolNames } from "@/shared/eval-uncertain-writes";
import type { RunVerdictHeroView } from "./run-verdict-hero-model";
import { launchRuns } from "./run-results-matrix-model";
import {
  concurrencyLimitLine,
  runConcurrencyLimit,
} from "./run-queue-model";
import { runsUsedSeveralAccounts } from "@/lib/evals/eval-run-accounts";
import { RunServerGroups } from "./run-server-groups";
import { cancellableRunIds } from "../evals/helpers";
import {
  ArrowUpRight,
  Ban,
  CirclePlay,
  ListChecks,
  Repeat2,
  Copy,
  FileText,
  Loader2,
  Play,
  Square,
  Download,
  GitCommitHorizontal,
  MoreHorizontal,
  TrendingUp,
  Info,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@mcpjam/design-system/popover";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { ManualSkillReport } from "../evals/manual-skill-report";
import { ProjectLinkShareButton } from "@/components/sharing/project-link-share";
import { buildEvaluatePath, useCurrentLocationParts } from "@/lib/app-navigation";
import { previewResultOrigin } from "./authoring/preview-result-navigation";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@mcpjam/design-system/dropdown-menu";
import { formatRunId } from "../evals/helpers";
import {
  RunBranchCell,
  RunCommitCell,
  readRunGitMetadata,
} from "../evals/run-git-metadata";
import type {
  EvalIteration,
  EvalSuiteRun,
  EvalSuiteRunListItem,
} from "../evals/types";
import { EvaluateRunCompare } from "./evaluate-run-compare";
import { ReviewView } from "../review/review-view";
import { RunPageTabs } from "../review/run-page-tabs";
import { ClimbFromRunAction } from "../climbs/ClimbFromRunButton";
import { JourneyClimbFromRunAction } from "../climbs/JourneyClimbFromRunAction";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { trackRunViewed } from "./run-result-pages/run-view-events";
import { RunFact } from "./run-fact";
import { RunActivity } from "./run-header-activity";
import { RunAccountFacts, launchAccounts } from "./run-account-facts";
import { useEvalAccountSelectionEnabled } from "@/hooks/useEvalAccountSelectionEnabled";

/** Hidden until we are ready to expose report export on this page. */
const SHOW_EXPORT_REPORT = false;

export type EvaluateRunPageHeaderActions = {
  onImprove?: () => void;
  onOpenFailingTrace?: () => void;
};

const HeaderActionsContext = createContext<
  ((actions: EvaluateRunPageHeaderActions | null) => void) | null
>(null);

type HeaderVerdict = RunVerdictHeroView["verdict"];
const HeaderVerdictContext = createContext<
  ((verdict: HeaderVerdict | null) => void) | null
>(null);

export function useRunHeaderVerdict(verdict: HeaderVerdict) {
  const setVerdict = useContext(HeaderVerdictContext);
  const { word, tone, undecidedLine } = verdict;
  useLayoutEffect(() => {
    if (!setVerdict) return;
    setVerdict({ word, tone, undecidedLine });
    return () => setVerdict(null);
  }, [setVerdict, word, tone, undecidedLine]);
  return Boolean(setVerdict);
}

/** Lift Prompt-to-improve / Open-failing-trace into this page's header. */
export function useEvaluateRunPageHeaderActions(
  actions: EvaluateRunPageHeaderActions | null,
) {
  const setActions = useContext(HeaderActionsContext);
  const onImprove = actions?.onImprove;
  const onOpenFailingTrace = actions?.onOpenFailingTrace;
  useLayoutEffect(() => {
    if (!setActions) return;
    setActions(
      onImprove || onOpenFailingTrace
        ? {
            ...(onImprove ? { onImprove } : {}),
            ...(onOpenFailingTrace ? { onOpenFailingTrace } : {}),
          }
        : null,
    );
    return () => setActions(null);
  }, [setActions, onImprove, onOpenFailingTrace]);
  return Boolean(setActions);
}

export function EvaluateRunPage({
  run,
  hostNamesById,
  otherRuns,
  relatedRuns,
  defaultCompareRunId,
  onCompareWithRun,
  onOpenComparison,
  onCancelRun,
  cancellingRunId = null,
  onExport,
  onShareReport,
  iterations,
  launchReview,
  suiteName,
  view,
  onViewChange,
  ciTarget,
  preview,
  children,
}: {
  preview?: boolean;
  run: EvalSuiteRun;
  hostNamesById: Map<string, string | null>;
  otherRuns: readonly EvalSuiteRunListItem[];
  relatedRuns?: readonly EvalSuiteRunListItem[];
  defaultCompareRunId: string | null;
  onCompareWithRun: (baseRunId: string) => void;
  onOpenComparison?: () => void;
  /**
   * Stops the run. Takes every cancellable id of the launch, not just
   * `run._id`: this page is titled by the launch and shows all its pairings, so
   * cancelling one would leave its siblings running under a cancelled heading.
   */
  onCancelRun?: (runIds: readonly string[]) => void;
  cancellingRunId?: string | null;
  onExport?: () => void;
  onShareReport?: (trigger: HTMLButtonElement | null) => void;
  /** Used to recover the model when the list projection omitted effectiveModelId. */
  iterations?: readonly EvalIteration[];
  launchReview?: Omit<SuiteRunReviewProps, "onClose">;
  /** Names the run in the heading. Omitted where the suite is not in scope. */
  suiteName?: string;
  /** The selected tab, from the URL. Absent means Results. */
  view?: "review";
  /** Switches the tab by changing the URL. Without it the tab row is hidden. */
  onViewChange?: (view: "review" | undefined) => void;
  /** Offers Run in CI/CD for this suite. Absent outside a project. */
  ciTarget?: { projectId: string; suiteId: string };
  children: ReactNode;
}) {
  const reviewEnabled = useFeatureFlagEnabled("session-review-enabled");
  const reviewTab = reviewEnabled === true && onViewChange;
  const { search } = useCurrentLocationParts();
  const reviewParams = new URLSearchParams(search);
  const findingId = reviewParams.get("findingId");
  const decision =
    preview && findingId !== null
      ? {
          suiteId: reviewParams.get("benchmark") ?? "",
          findingId,
          decidedAt: reviewParams.get("decidedAt"),
        }
      : undefined;
  // A URL hint can hide outcomes before access resolves, never grant Preview.
  const blindPreview =
    view === "review" && (preview || !!previewResultOrigin(search, run.suiteId));
  // A climb starts from a completed run, so a finished run offers one here,
  // not only at the end of its review.
  const journeyRevisionId =
    run.configSnapshot?.tests?.find((test) => test.evalScenarioRevisionId)?.evalScenarioRevisionId ??
    iterations?.find((row) => row.suiteRunId === run._id && row.testCaseSnapshot?.evalScenarioRevisionId)
      ?.testCaseSnapshot?.evalScenarioRevisionId;
  const referenceServerId = run.configSnapshot?.journeyReference?.serverId;
  const isJourneyRun = Boolean(journeyRevisionId || referenceServerId);
  const renderClimb = (findingId?: string) => isJourneyRun ? (
    <JourneyClimbFromRunAction
      findingId={findingId}
      inPreview={preview}
      projectId={run.projectId}
      runId={run._id}
      completed={run.status === "completed"}
      referenceServerId={referenceServerId}
    />
  ) : (
    <ClimbFromRunAction
      findingId={findingId}
      preview={preview}
      projectId={(run.projectId ?? launchReview?.projectId) || undefined}
      runId={run._id}
      serverNames={run.configSnapshot?.environment?.servers}
    />
  );
  const climbAction = renderClimb();
  const climbFromRun =
    useFeatureFlagEnabled("climbs-enabled") === true &&
    run.status === "completed";
  const [comparing, setComparing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const runActionsTrigger = useRef<HTMLButtonElement>(null);
  const openingShareReport = useRef(false);
  useEffect(() => {
    setReviewing(false);
  }, [run._id]);
  useEffect(() => {
    trackRunViewed({ suiteId: run.suiteId, runId: run._id }, "grid");
  }, [run.suiteId, run._id]);
  const targets = launchRuns<EvalSuiteRunListItem>(
    run,
    relatedRuns ?? otherRuns,
  );
  const runLabel = targets[0].runNumber
    ? `Run #${targets[0].runNumber}`
    : `Run ${formatRunId(targets[0]._id)}`;
  const suiteTitle = suiteName?.trim();
  const scope = runScopeSummary(targets, iterations);
  const policyBlocked = targets.reduce(
    (sum, target) => sum + (target.summary?.policyBlockedIterations ?? 0),
    0,
  );
  const targetIds = new Set<string>(targets.map((target) => target._id));
  const uncertainWrites = uncertainWriteToolNames(
    iterations?.filter((row) => row.suiteRunId && targetIds.has(row.suiteRunId)),
  );
  // Read off the selected run's full snapshot: list rows for the other
  // clients do not carry it, and every run of a Run all froze the same limit.
  const concurrencyLimit = runConcurrencyLimit(run);
  const cancellableIds = cancellableRunIds(targets);
  const canCancel = Boolean(onCancelRun) && cancellableIds.length > 0;
  // Spinner only. The DISABLED state is the wider `cancellingRunId !== null`:
  // the shared handler refuses a second cancel while one is in flight, so a
  // sibling row left enabled is a button that quietly does nothing.
  const isCancelling = cancellableIds.some((id) => id === cancellingRunId);
  const [headerActions, setHeaderActions] =
    useState<EvaluateRunPageHeaderActions | null>(null);
  const [, setHeaderVerdict] = useState<HeaderVerdict | null>(null);
  const comparisonRuns = run.manualSkills
    ? otherRuns.filter(other => run.status === "completed" &&
        other.status === "completed" && other.suiteId === run.suiteId && !other.experimentOrigin)
    : otherRuns;
  const canCompare = comparisonRuns.length >= 1;
  const accounts = useEvalAccountSelectionEnabled() && launchAccounts(targets);
  const stacked = accounts && runsUsedSeveralAccounts(targets);
  const git = readRunGitMetadata(run.ciMetadata);

  if (blindPreview && !reviewTab) {
    if (reviewEnabled === undefined) return <div role="status">Loading review…</div>;
    return (
      <div className="p-5" role="status">
        Review is off. Close this tab to keep the results hidden.
        {onViewChange && (
          <Button variant="link" onClick={() => onViewChange(undefined)}>
            Show results
          </Button>
        )}
      </div>
    );
  }
  return (
    <HeaderActionsContext.Provider value={setHeaderActions}>
      <HeaderVerdictContext.Provider value={setHeaderVerdict}>
        <section
          className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
          data-testid="evaluate-run-page"
        >
          {!blindPreview && <header
            aria-label="Run details"
            className="flex max-h-[50%] shrink-0 flex-wrap content-start items-start gap-x-6 gap-y-3 overflow-y-auto px-5 py-4"
            data-testid="evaluate-run-header"
          >
            <div className="min-w-0 max-w-full flex-auto space-y-2.5">
              <h2
                className="truncate text-2xl font-bold leading-8 tracking-tight text-foreground"
                title={suiteTitle || undefined}
              >
                {suiteTitle || runLabel}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {accounts && (
                  <div className={stacked ? "w-full" : "min-w-0"}>
                    <RunAccountFacts launch={accounts} />
                  </div>
                )}
                <RunServerGroups
                  targets={targets}
                  hostNamesById={hostNamesById}
                  accounts={accounts ? accounts.accounts : undefined}
                />
                {suiteTitle && <RunFact icon={CirclePlay}>{runLabel}</RunFact>}
                {(git.commitSha || git.branch) && (
                  <Badge
                    variant="outline"
                    className="max-w-full gap-1.5 px-2.5 py-1 text-[13px] [&>svg]:size-3.5"
                    data-testid="evaluate-run-git"
                  >
                    <GitCommitHorizontal
                      className="shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    {git.commitSha ? <RunCommitCell git={git} /> : null}
                    {git.branch ? <RunBranchCell git={git} /> : null}
                  </Badge>
                )}
                {scope && (
                  <span className="contents" data-testid="evaluate-run-scope">
                    {scope.cases > 0 && (
                      <RunFact icon={ListChecks}>{plural(scope.cases, "test case")}</RunFact>
                    )}
                    <RunFact icon={Repeat2}>{plural(scope.iterations, "iteration")}</RunFact>
                  </span>
                )}
                {policyBlocked > 0 && (
                  <RunFact icon={Ban}>
                    {`${plural(policyBlocked, "iteration")} had calls blocked by policy`}
                  </RunFact>
                )}
                <RunActivity runs={targets} iterations={iterations} />
              </div>
              {journeyRevisionId && import.meta.env.VITE_MCPJAM_PRIVATE_EVAL_AUTHORING === "true" && (
                <JourneyRunFacts
                  projectId={run.projectId ?? launchReview?.projectId ?? undefined}
                  revisionId={journeyRevisionId}
                />
              )}
              <UncertainWritesLine tools={uncertainWrites} />
            </div>
            <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
              {concurrencyLimit !== null && (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button variant="outline" size="sm"><Info aria-hidden />Run details</Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="text-sm" data-testid="evaluate-run-concurrency">
                    {concurrencyLimitLine(concurrencyLimit, targets.length)}
                  </PopoverContent>
                </Popover>
              )}
              {SHOW_EXPORT_REPORT && onExport && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onExport}
                >
                  <Download className="size-3.5" aria-hidden />
                  Export report
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canCompare}
                title={
                  canCompare ? "Compare two runs" : "Need at least two runs"
                }
                onClick={() =>
                  onOpenComparison && !run.manualSkills ? onOpenComparison() : setComparing(true)
                }
                data-testid="evaluate-run-compare-open"
              >
                <TrendingUp className="size-3.5" aria-hidden />
                Compare runs
              </Button>
              <ProjectLinkShareButton
                target={{
                  projectId: run.projectId ?? launchReview?.projectId,
                  resourceType: "eval run",
                  resourceName: [
                    suiteTitle,
                    run.runNumber
                      ? `Run #${run.runNumber}`
                      : `Run ${formatRunId(run._id)}`,
                  ]
                    .filter(Boolean)
                    .join(" · "),
                  path: buildEvaluatePath({
                    type: "run-detail",
                    suiteId: run.suiteId,
                    runId: run._id,
                  }),
                }}
              />
              {ciTarget ? (
                <EvalsRunInCi
                  projectId={ciTarget.projectId}
                  suiteId={ciTarget.suiteId}
                  testId="evaluate-run-ci"
                />
              ) : null}
              {canCancel ? (
                // The primary slot, not a button beside it: while the run is
                // going, stopping it is the only action of that weight — and
                // "Run again" next to a run that is still going reads as an
                // invitation to launch a second one.
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="evaluate-run-page-cancel"
                  aria-label="Cancel run"
                  disabled={cancellingRunId !== null}
                  onClick={() => onCancelRun!(cancellableIds)}
                >
                  {isCancelling ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  ) : (
                    <Square className="size-3.5" aria-hidden />
                  )}
                  Cancel run
                </Button>
              ) : launchReview && !isJourneyRun ? (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  disabled={Boolean(launchReview.disabledReason)}
                  title={launchReview.disabledReason ?? undefined}
                  onClick={() => setReviewing(true)}
                >
                  <Play className="size-3.5" aria-hidden />
                  Run again
                </Button>
              ) : null}
              {climbFromRun && climbAction}
              {(onShareReport ||
                headerActions?.onImprove ||
                headerActions?.onOpenFailingTrace) && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      ref={runActionsTrigger}
                      variant="ghost"
                      size="icon"
                      className="size-8"
                      aria-label="Run actions"
                    >
                      <MoreHorizontal className="size-4" aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    onCloseAutoFocus={(event) => {
                      if (!openingShareReport.current) return;
                      openingShareReport.current = false;
                      event.preventDefault();
                      onShareReport?.(runActionsTrigger.current);
                    }}
                  >
                    {onShareReport && (
                      <DropdownMenuItem
                        onSelect={() => {
                          openingShareReport.current = true;
                        }}
                      >
                        <FileText aria-hidden /> Share report
                      </DropdownMenuItem>
                    )}
                    {headerActions?.onImprove && (
                      <DropdownMenuItem
                        onSelect={headerActions.onImprove}
                        data-testid="run-verdict-improve"
                      >
                        <Copy aria-hidden /> Prompt to improve
                      </DropdownMenuItem>
                    )}
                    {headerActions?.onOpenFailingTrace && (
                      <DropdownMenuItem
                        onSelect={headerActions.onOpenFailingTrace}
                        data-testid="run-verdict-open-trace"
                      >
                        <ArrowUpRight aria-hidden /> Open failing trace
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </header>}
          {!blindPreview && (run.manualSkills || isJourneyRun) && !comparing && (
            <ManualSkillReport runId={run._id} journey={isJourneyRun} />
          )}

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-card">
            {comparing && !blindPreview ? (
              <EvaluateRunCompare
                thisRun={run}
                otherRuns={comparisonRuns}
                defaultOtherRunId={defaultCompareRunId}
                hostNamesById={hostNamesById}
                onSelect={(baseRunId) => {
                  setComparing(false);
                  onCompareWithRun(baseRunId);
                }}
                onCancel={() => setComparing(false)}
              />
            ) : (
              <>
                {reviewTab ? (
                  <RunPageTabs
                    value={view === "review" ? "review" : "results"}
                    onChange={(tab) =>
                      onViewChange?.(tab === "review" ? "review" : undefined)
                    }
                  />
                ) : null}
                {reviewTab && view === "review" ? (
                  <ReviewView
                    decision={decision}
                    blind={blindPreview}
                    suiteId={preview && run.status === "completed" ? run.suiteId : undefined}
                    findingAction={preview && climbFromRun ? renderClimb : undefined}
                    runId={run._id}
                    projectId={run.projectId}
                    preview={preview}
                    serverNames={run.configSnapshot?.environment?.servers}
                    journeyClimbAction={isJourneyRun || preview ? climbAction : undefined}
                  />
                ) : (
                  <>
                    {preview && run.status === "completed" && !view && (
                      <PreviewRunFindings key={run._id} runId={run._id} />
                    )}
                    {children}
                  </>
                )}
              </>
            )}
          </div>
          {reviewing && launchReview && (
            <SuiteRunReview
              {...launchReview}
              uncertainWrites={uncertainWrites}
              onClose={() => setReviewing(false)}
            />
          )}
        </section>
      </HeaderVerdictContext.Provider>
    </HeaderActionsContext.Provider>
  );
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * What this page measured: test cases and iterations.
 *
 * `iterations` is the whole suite's rows, so the counts are taken only from
 * the runs actually on this page — a suite's lifetime totals would describe a
 * different population than the one above them. Null when no rows have
 * arrived, because a run that has recorded nothing has not recorded zero.
 */
function runScopeSummary(
  targets: readonly EvalSuiteRunListItem[],
  iterations: readonly EvalIteration[] | undefined,
) {
  const targetIds = new Set(targets.map((target) => target._id));
  const rows = (iterations ?? []).filter(
    (iteration) =>
      iteration.suiteRunId != null && targetIds.has(iteration.suiteRunId),
  );
  if (rows.length === 0) return null;
  const cases = new Set(
    rows.flatMap((iteration) =>
      iteration.testCaseId ? [iteration.testCaseId] : [],
    ),
  ).size;
  return { cases, iterations: rows.length };
}
