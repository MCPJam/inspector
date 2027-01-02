import { EvalsRunInCi } from "@/components/ci-cd/evals-run-in-ci";
import { OUT_OF_CREDITS_LABEL } from "@/lib/credit-usage";
import { useRunGroupSummaries } from "../evals/use-run-group-summaries";
import type { EvalSuiteRunListItem } from "@/components/evals/types";
import {
  dependentFilterOptions,
  selectedFilter,
} from "../evals/filter-options";
import { groupProjectRuns } from "../evals/project-run-suite-groups";
import type { ProjectRunRow } from "../evals/project-runs-table";
import {
  EvaluateHistoryHeader,
  EvaluateHistoryRow,
} from "./evaluate-history-row";
import { useDeleteRunLaunch } from "./delete-run-launch";
import {
  EvalListFilter,
  ALL_EVAL_FILTER_VALUES,
} from "../evals/eval-list-filter";
import {
  RunHistoryTable,
  runHistorySurfaceClass,
  runHistoryToolbarClass,
  runHistoryFooterClass,
} from "../evals/run-history-table";
import {
  useEvalGeneration,
  evalSuiteKey,
  followAuthoringJob,
} from "@/lib/mcpjam-agent/eval-workspace";
import { SuiteRunReview, type SuiteRunReviewProps } from "./suite-run-review";
import { SuiteRunsAsLine } from "./suite-runs-as";
import { useEvalAccountSelectionEnabled } from "@/hooks/useEvalAccountSelectionEnabled";
import { runsUsedSeveralAccounts } from "@/lib/evals/eval-run-accounts";
import { GenerateCasesDialog } from "./generate-cases-dialog";
import type { GenerateCasesConfig } from "@/lib/evals/eval-generation-config";
import { EvalGenerationWorkspace } from "./eval-generation-workspace";
import { EvalGeneratedDrafts } from "./eval-generated-drafts";
import {
  markImportReviewSeen,
  reopenImportReview,
} from "@/lib/mcpjam-agent/eval-workspace";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatDeletedServerSummary,
  suiteDeletedServerNames,
  suiteRunDeletedServerReason,
} from "../evals/deleted-server-helpers";
import {
  Code2,
  FileUp,
  Loader2,
  MessageSquareText,
  Play,
  Sparkles,
  Plus,
  ChevronDown,
  Trash2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@mcpjam/design-system/dropdown-menu";
import { Button } from "@mcpjam/design-system/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { toast } from "sonner";
import { TableBody } from "@mcpjam/design-system/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import { cn } from "@/lib/utils";
import { useProjectEnvironmentsEnabled } from "@/hooks/useProjectEnvironmentsEnabled";
import {
  evalSurfaceCardClass,
  evalSurfaceHeaderClass,
  evalSurfaceRowHoverClass,
} from "../evals/eval-surface-chrome";
import {
  cancellableRunIds,
  generationEnvironmentChoices,
  generationEnvironmentId,
  suiteHasRunnableServers,
} from "../evals/helpers";
import { EVAL_DESTRUCTIVE_BUTTON_CLASS } from "../evals/constants";
import {
  SUITE_RUN_HISTORY_PAGE_SIZE,
  buildSuiteRunHistoryRowsFromMetrics,
  buildSuiteTestCaseRows,
  suiteRunBlockedReason,
  runTimestamp,
} from "./suite-detail-model";
import type { EvalCase, EvalSuite } from "../evals/types";
import type { RunMetricsByRun } from "../evals/run-metrics";
import type { ProjectRunHistoryDetail } from "../evals/use-project-run-history";
import { SuiteRunHistorySnapshot } from "./suite-run-history-snapshot";
import { SUITE_COLUMN_HINTS } from "./nav-suite/suite-page-hints";
import { SuitePageHeader } from "./nav-suite/suite-page-header";
import {
  ProjectLinkShareButton,
  useCanShareProject,
} from "@/components/sharing/project-link-share";
import { buildEvaluatePath } from "@/lib/app-navigation";
import { SuiteNoRunsEmpty } from "./nav-suite/suite-runs-health";
import { SuitePageTabs, type SuitePageTab } from "./nav-suite/suite-page-tabs";
import { useSuitePageViewed } from "./nav-suite/use-suite-page-viewed";
import { newestLaunchPills } from "./nav-suite/newest-launch-pills";
import { SuitePills } from "./landing/suite-pills";
import { resolveSuitePassThreshold } from "./run-compare-lanes-model";
import { useSuiteResultsPageEnabled } from "@/hooks/use-suite-results-page-enabled";
import { CI_OWNED_REASON_COPY } from "@/lib/evals/is-ci-owned-suite";
import { targetKeyLabel } from "@/lib/eval-target-key";

export const SUITE_EMPTY_CASES_TITLE = "No cases yet";
export const SUITE_EMPTY_CASES_DESCRIPTION =
  "Describe a behavior, generate from your servers' live discovery, or import an existing test file.";
export const SUITE_EMPTY_CASES_DESCRIPTION_NO_GENERATE =
  "Describe a behavior or import an existing test file.";

const EMPTY_CASE_ACTIONS = [
  {
    id: "describe",
    title: "Describe",
    description: "Tell us a behavior. Chat drafts the case",
    Icon: MessageSquareText,
  },
  {
    id: "generate",
    title: "Generate",
    description: "From live discovery of your servers",
    Icon: Sparkles,
  },
  {
    id: "import",
    title: "Import",
    description: "Document → draft cases",
    Icon: FileUp,
  },
] as const;

export function SuiteDetailOverview({
  suite,
  runReviewRequested = false,
  onRunReviewClose,
  cases,
  runs: listedRuns,
  runsLoading,
  runHistoryStatus,
  onLoadMoreRuns,
  metricsByRun,
  hostNamesById,
  environments,
  onRerun,
  onEditSuite,
  onSetupSdk,
  onDuplicateSuite,
  onEditCases,
  onDescribeCases,
  onGenerateTestCases,
  canGenerateTestCases = false,
  generateTestCasesDisabledReason,
  isGeneratingTestCases = false,
  onImportCases,
  onDeleteTestCasesBatch,
  onRunClick,
  onTestCaseClick,
  onDeleteRun,
  canDeleteRun,
  onCancelRun,
  cancellingRunId = null,
  rerunningSuiteId,
  replayingRunId = null,
  runningTestCaseId = null,
  evalRunsDisabledReason = null,
  readOnlyConfig = false,
  configLocked = false,
  projectId = null,
  importJobId = null,
  onClearImportJob,
  view = "runs",
  onViewChange,
  onGeneratingChange,
}: {
  suite: EvalSuite;
  runReviewRequested?: boolean;
  onRunReviewClose?: () => void;
  cases: EvalCase[];
  runs: EvalSuiteRunListItem[];
  runsLoading: boolean;
  runHistoryStatus?:
    | "LoadingFirstPage"
    | "CanLoadMore"
    | "LoadingMore"
    | "Exhausted";
  onLoadMoreRuns?: () => void;
  /** One metrics object per run — see `evals/run-metrics.ts`. */
  metricsByRun: RunMetricsByRun;
  hostNamesById: Map<string, string | null>;
  environments?: SuiteRunReviewProps["environments"];
  onRerun: SuiteRunReviewProps["onStart"];
  onEditSuite: () => void;
  onSetupSdk?: () => void;
  /**
   * Take an editable copy. Offered only when {@link configLocked} — it is the
   * one way forward for a suite the app refuses to edit, and offering it beside
   * an ordinary Edit button would just be a second, worse Edit.
   */
  onDuplicateSuite?: () => void;
  onEditCases?: () => void;
  onDescribeCases?: () => void;
  onGenerateTestCases?: (refinement?: string) => Promise<void> | void;
  canGenerateTestCases?: boolean;
  generateTestCasesDisabledReason?: string;
  isGeneratingTestCases?: boolean;
  onImportCases?: () => void;
  /**
   * Shared with the cross-host dashboard's row delete — same batch mutation,
   * same confirm copy. Absent (or suite read-only) hides the row trash button.
   */
  onDeleteTestCasesBatch?: (testCaseIds: string[]) => Promise<void>;
  onRunClick: (runId: string) => void;
  onTestCaseClick: (testCaseId: string) => void;
  /**
   * Adds a delete button to each run history row the caller may delete. A
   * row is one launch, so it deletes every run in it. Absent hides the column.
   */
  onDeleteRun?: (runId: string) => Promise<void>;
  /** Per-run permission; every run in a row must pass for its button. */
  canDeleteRun?: (run: EvalSuiteRunListItem) => boolean;
  /**
   * Stops runs that are still going. Takes every cancellable id at once — the
   * header cancels the whole suite, a history row cancels its whole launch.
   */
  onCancelRun?: (runIds: readonly string[]) => void;
  cancellingRunId?: string | null;
  rerunningSuiteId: string | null;
  replayingRunId?: string | null;
  runningTestCaseId?: string | null;
  evalRunsDisabledReason?: string | null;
  readOnlyConfig?: boolean;
  /**
   * The suite is managed by CI: its configuration lives in a repository, so the
   * app refuses to edit it. Run and replay stay — see
   * `SuiteIterationsView.configLocked` on why this is not `readOnlyConfig`.
   */
  configLocked?: boolean;
  /** Threaded from `EvaluateTab`; never resolved in the browser. */
  projectId?: string | null;
  /**
   * An authoring job whose drafts this page should open on (`?importJob=`).
   *
   * An API import hands its unfinished cases back as a link, which a person
   * may open in a browser that never ran the import — so the drafts are read
   * from the job itself rather than from this tab's memory.
   */
  importJobId?: string | null;
  /**
   * Drop `?importJob=` from the URL.
   *
   * Leaving the review has to clear the param as well as mark the drafts seen:
   * the surface opens on `importJobId` alone, so marking them seen left the
   * reader on the review with the breadcrumb doing nothing, and the only way
   * out was to edit the address bar.
   */
  onClearImportJob?: () => void;
  /** The new Suite page's tab; `?view=test-cases` opens Test cases. */
  view?: SuitePageTab;
  onViewChange?: (view: SuitePageTab) => void;
  /** Retained for callers; verdicts are read in the report, not history rows. */
  decisionSummaryEnabled?: boolean;
  /**
   * Reports the case-generation view opening and closing, with the way back
   * out of it. Generation is local state rather than a route, so the header —
   * which builds the breadcrumb from the route alone — cannot otherwise know
   * the page changed under it, and its "Generate test cases" crumb would have
   * nothing to return to.
   */
  onGeneratingChange?: (
    state: { exit: () => void; label?: string } | null,
  ) => void;
}) {
  const { runs, loadGroup, forgetRuns } = useRunGroupSummaries(
    suite._id,
    listedRuns,
  );
  const projectEnvironmentsEnabled = useProjectEnvironmentsEnabled();
  // Recent runs gain "Account" once the listed runs used more than one.
  const showAccounts =
    useEvalAccountSelectionEnabled() && runsUsedSeveralAccounts(runs);
  // The new Suite page's Runs card: health above the strip, ⓘ on the metrics.
  const resultsPageEnabled = useSuiteResultsPageEnabled() === true;
  useSuitePageViewed({
    enabled: resultsPageEnabled,
    projectId,
    suiteId: suite._id,
  });
  const passThreshold = resolveSuitePassThreshold(suite);
  const runsHealth = resultsPageEnabled
    ? {
        threshold:
          passThreshold == null ? null : Math.round(passThreshold * 100),
        onOpenRun: onRunClick,
      }
    : undefined;
  const [clientFilter, setClientFilter] = useState(ALL_EVAL_FILTER_VALUES);
  const [modelFilter, setModelFilter] = useState(ALL_EVAL_FILTER_VALUES);
  const [showAllRuns, setShowAllRuns] = useState(false);
  const showDeleteColumn = onDeleteRun != null;
  const canShare = useCanShareProject(projectId);
  const showActions = showDeleteColumn || canShare;
  const share = (
    <ProjectLinkShareButton
      target={{
        projectId,
        resourceType: "eval suite",
        resourceName: suite.name,
        path: buildEvaluatePath({ type: "suite-overview", suiteId: suite._id }),
      }}
    />
  );
  const deleteLaunch = useDeleteRunLaunch(
    onDeleteRun
      ? async (id) => {
          await onDeleteRun(id);
          forgetRuns([id]);
        }
      : undefined,
  );
  const runsById = useMemo(
    () => new Map(runs.map((run) => [run._id, run])),
    [runs],
  );
  const [reviewRun, setReviewRun] = useState(false);
  const [caseToDelete, setCaseToDelete] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [isDeletingCase, setIsDeletingCase] = useState(false);

  const confirmDeleteCase = async () => {
    if (!caseToDelete || !onDeleteTestCasesBatch) return;
    setIsDeletingCase(true);
    try {
      await onDeleteTestCasesBatch([caseToDelete.id]);
      toast.success("Test case deleted");
      setCaseToDelete(null);
    } catch (error) {
      console.error("Failed to delete test case:", error);
      toast.error("Failed to delete test case");
    } finally {
      setIsDeletingCase(false);
    }
  };

  const historyRows = useMemo(
    () =>
      buildSuiteRunHistoryRowsFromMetrics(
        runs,
        metricsByRun,
        suite,
        hostNamesById,
        projectEnvironmentsEnabled,
      ),
    [runs, metricsByRun, suite, hostNamesById, projectEnvironmentsEnabled],
  );
  const filterOptions = useMemo(() => {
    const options = dependentFilterOptions(historyRows, {
      clients: {
        selected: selectedFilter(clientFilter),
        values: (row) => (row.client ? [row.client] : []),
      },
      models: {
        selected: selectedFilter(modelFilter),
        values: (row) => row.models,
      },
    });
    return { clients: options.clients, models: options.models };
  }, [historyRows, clientFilter, modelFilter]);
  // Model filter values are TARGETS (`targetKey`); a default target reads as
  // its model id exactly as before, two efforts of one model read
  // "model · Low" / "model · High".
  const formatModelFilterOption = useMemo(() => {
    const keys = [...new Set(historyRows.flatMap((row) => row.models))];
    return (key: string) => targetKeyLabel(key, keys, (modelId) => modelId);
  }, [historyRows]);
  // Derived once per data/filter change. `details` and the filtered launches
  // are passed down as props, so fresh identities on every local state change
  // (opening the review dialog, toggling "show all") defeated the children's
  // own memoization and regrouped every run for nothing.
  const {
    details,
    effectiveClient,
    effectiveModel,
    rowMap,
    filteredRows,
    visibleRows,
    hiddenRunCount,
    filteredRunIds,
  } = useMemo(() => {
    const details = new Map<
      string,
      ProjectRunHistoryDetail<EvalSuiteRunListItem>
    >(
      runs.map((run) => [
        run._id,
        {
          run,
          iterations: [],
          metrics: metricsByRun.get(run._id) ?? null,
        },
      ]),
    );
    const projectRows: ProjectRunRow[] = runs.map((run) => ({
      _id: run._id,
      suiteId: run.suiteId,
      suiteName: suite.name,
      suiteSource: suite.source ?? null,
      runNumber: run.runNumber,
      status: run.status,
      result: run.result,
      summary: run.summary ?? null,
      source: run.source ?? null,
      launcher: run.launcher ?? null,
      attribution: run.attribution ?? null,
      ciMetadata: run.ciMetadata ?? null,
      createdBy: run.createdBy,
      createdByName: null,
      createdByImageUrl: null,
      createdAt: runTimestamp(run),
      completedAt: run.completedAt ?? null,
      durationMs: null,
    }));
    const launches = groupProjectRuns(projectRows, details).flatMap(
      (group) => group.launches,
    );
    const effectiveClient = filterOptions.clients.includes(clientFilter)
      ? clientFilter
      : ALL_EVAL_FILTER_VALUES;
    const effectiveModel = filterOptions.models.includes(modelFilter)
      ? modelFilter
      : ALL_EVAL_FILTER_VALUES;
    const rowMap = new Map(historyRows.map((row) => [row.runId, row]));
    // Filters select whole runs; pairings remain together in their report.
    const filteredRows = launches.filter((launch) =>
      launch.runs.some((run) => {
        const row = rowMap.get(run._id);
        return (
          row &&
          (effectiveClient === ALL_EVAL_FILTER_VALUES ||
            row.client === effectiveClient) &&
          (effectiveModel === ALL_EVAL_FILTER_VALUES ||
            row.models.includes(effectiveModel))
        );
      }),
    );
    const visibleRows = showAllRuns
      ? filteredRows
      : filteredRows.slice(0, SUITE_RUN_HISTORY_PAGE_SIZE);
    const hiddenRunCount = filteredRows.length - visibleRows.length;
    const filteredRunIds = new Set(
      filteredRows.flatMap((launch) => launch.runs.map((run) => run._id)),
    );
    return {
      details,
      effectiveClient,
      effectiveModel,
      rowMap,
      filteredRows,
      visibleRows,
      hiddenRunCount,
      filteredRunIds,
    };
  }, [
    runs,
    metricsByRun,
    suite,
    historyRows,
    filterOptions,
    clientFilter,
    modelFilter,
    showAllRuns,
  ]);
  // Memoized so the snapshot's launches do not regroup on every render.
  const snapshotRuns = useMemo(
    () => runs.filter((run) => filteredRunIds.has(run._id)),
    [runs, filteredRunIds],
  );
  // The filters keep whole launches; health counts only the runs they match,
  // like the dashboard's per-client chart.
  const countsRun = useCallback(
    (runId: string) => {
      const row = rowMap.get(runId);
      return Boolean(
        row &&
          (effectiveClient === ALL_EVAL_FILTER_VALUES ||
            row.client === effectiveClient) &&
          (effectiveModel === ALL_EVAL_FILTER_VALUES ||
            row.models.includes(effectiveModel)),
      );
    },
    [rowMap, effectiveClient, effectiveModel],
  );

  const testCaseRows = useMemo(() => buildSuiteTestCaseRows(cases), [cases]);

  const isEnvironmentSuite = (suite.environmentIds?.length ?? 0) > 0;
  // An environment suite's servers are its environments' (a group, or pinned
  // plugins); its legacy server fields are not what its runs connect.
  const hasServersConfigured = suiteHasRunnableServers(suite);
  const isRerunning = rerunningSuiteId === suite._id;
  const generation = useEvalGeneration((state) =>
    projectId && !readOnlyConfig
      ? state.suites[evalSuiteKey({ projectId, suiteId: suite._id })]
      : undefined,
  );
  const creditBlockedReason = evalRunsDisabledReason?.startsWith(
    OUT_OF_CREDITS_LABEL,
  )
    ? evalRunsDisabledReason
    : null;
  // The sheet offers credit recovery even when a launch cannot start.
  const runReviewBlockedReason = suiteRunBlockedReason({
    caseCount: cases.length,
    draftCount: generation?.drafts.length ?? 0,
    hasServersConfigured,
    // An SDK suite launches in an environment picked in the run dialog, which
    // is where a missing server set is caught.
    isEnvironmentSuite:
      isEnvironmentSuite || (suite.source === "sdk" && Boolean(projectId)),
    isRerunning,
    isReplaying: replayingRunId != null,
    runningTestCase: runningTestCaseId != null,
    evalRunsDisabledReason: creditBlockedReason ? null : evalRunsDisabledReason,
    deletedServerReason: suiteRunDeletedServerReason(suite),
  });
  const runBlockedReason = runReviewBlockedReason ?? creditBlockedReason;
  const hasCases = cases.length > 0;
  const canDeleteCases = Boolean(
    onDeleteTestCasesBatch && !readOnlyConfig && !configLocked,
  );
  /**
   * Hide the card until there is something to put in it. A never-run suite
   * already has Test Cases (or the empty-cases hero) — an empty history table
   * above that is scaffolding.
   *
   * `runsLoading` still counts on its own: runs resolve AFTER the detail
   * spinner clears (`isSuiteRunsLoading` is its own query), and the frame has
   * to be held for a suite that has runs rather than popped in under the
   * reader.
   */
  const showRunHistory = runs.length > 0 || runsLoading || runHistoryStatus === "CanLoadMore" || runHistoryStatus === "LoadingMore";
  const hasRuns = runs.length > 0;
  // Waiting drafts are not cases: until one is added the suite is still empty,
  // and the way out of empty is the same three choices either way.

  /**
   * Imported drafts get their OWN surface, the way generation does. They are
   * not in the suite and cannot run, so listing them beside real cases invited
   * exactly one reading: that the import had already landed.
   *
   * What marks a draft as imported is document provenance: the authoring job
   * cites the file it read. Generation invents cases from the suite's tools and
   * has nothing to cite, so it never reaches this surface.
   */
  const importedDrafts =
    generation?.drafts.filter((draft) => draft.authoring?.source) ?? [];
  useEffect(() => {
    // Linked-to jobs are followed, not assumed: the poll stages whatever the
    // job still holds, and committed drafts are already excluded from it, so
    // the surface opens on exactly the cases that still need a person.
    if (!projectId || !importJobId) return;
    // `takeOver`, because opening a review link IS the request to review that
    // job. Without it the link stood down to whatever id the suite still
    // held, and a failed job keeps its id: a colleague's link then showed the
    // reader their own dead import instead of the job they were sent.
    void followAuthoringJob({ projectId, suiteId: suite._id }, importJobId, {
      takeOver: true,
      // `?importJob=` is only ever handed out by an import.
      source: "import",
    });
  }, [projectId, importJobId, suite._id]);
  /**
   * An import lands on its drafts; a later visit lands on the suite.
   *
   * The difference is whether the reader has been shown THESE drafts, which is
   * a fact about the import and not about this component — the page unmounts
   * on navigation and on reload, so component state made a dismissal look like
   * a fresh import and a fresh import look like one already dismissed. The
   * store answers it instead. A review link is always the request to review.
   */
  // A running import belongs here from the moment it starts, before it has
  // produced a draft: otherwise the wait happens behind "No cases yet", which
  // is a page about a suite that has nothing in it rather than one about the
  // document being read.
  const importRunning =
    generation?.status === "running" &&
    (generation?.authoringSource === "import" ||
      generation?.authoringSource === "markdown");
  const reviewingImport = Boolean(
    projectId &&
    (importedDrafts.length || importRunning) &&
    (Boolean(importJobId) ||
      importRunning ||
      generation?.reviewRequestId !== generation?.reviewSeenId),
  );
  // Declared here, not beside `hasCases`, because it depends on the import
  // surface below.
  const showEmptyCasesHero = !hasCases && !reviewingImport;
  /**
   * Reveal imported drafts one at a time.
   *
   * The worker authors five cases per model call, so a six-case document lands
   * as five at once and then one — which reads as a stall and then a dump. The
   * drafts are already written by then; this only paces how they appear, so
   * the reader sees the list being built rather than replaced.
   */
  const [visibleDraftIds, setVisibleDraftIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const nextDraftId = importedDrafts.find(
    (draft) => !visibleDraftIds.has(draft.id),
  )?.id;
  useEffect(() => {
    if (!nextDraftId) return;
    const timer = window.setTimeout(
      () => setVisibleDraftIds((shown) => new Set([...shown, nextDraftId])),
      220,
    );
    return () => window.clearTimeout(timer);
  }, [nextDraftId]);
  // Read through a ref, never listed as a dependency. The parent passes an
  // inline arrow, so its identity changes every render; as a dependency it
  // re-created `exitImportReview`, which re-ran the effect below, which sets
  // the parent's state, which re-rendered the parent: an update loop that
  // React stops with "Maximum update depth exceeded", shown as "Could not
  // load Testing" the moment an import started.
  const onClearImportJobRef = useRef(onClearImportJob);
  useEffect(() => {
    onClearImportJobRef.current = onClearImportJob;
  }, [onClearImportJob]);
  const exitImportReview = useCallback(() => {
    if (projectId) markImportReviewSeen({ projectId, suiteId: suite._id });
    // Both, or the reader does not leave: `reviewingImport` is true whenever
    // the param is set, whatever the store says about drafts being seen.
    onClearImportJobRef.current?.();
  }, [projectId, suite._id]);
  useEffect(() => {
    if (!reviewingImport) return;
    onGeneratingChange?.({
      exit: exitImportReview,
      label: "Import test cases",
    });
    return () => onGeneratingChange?.(null);
  }, [reviewingImport, exitImportReview, onGeneratingChange]);

  const [generationOpen, setGenerationOpen] = useState(false);
  const [generationConfig, setGenerationConfig] =
    useState<GenerateCasesConfig>();
  const handleGenerateCases = () => {
    if (projectId) setGenerationOpen(true);
  };
  // Generation needs a project to run against; without one the button can
  // only fail silently.
  const canGenerate = canGenerateTestCases && Boolean(projectId);

  const generating = Boolean(generationConfig && projectId);
  const exitGeneration = useCallback(() => setGenerationConfig(undefined), []);
  /**
   * Back to the suite WITH the scope dialog open. Reopening it in place would
   * not show: the generation view returns before the dialog is rendered.
   */
  const changeGenerationSettings = useCallback(() => {
    setGenerationConfig(undefined);
    setGenerationOpen(true);
  }, []);
  useEffect(() => {
    if (!generating) return;
    onGeneratingChange?.({ exit: exitGeneration });
    return () => onGeneratingChange?.(null);
  }, [generating, exitGeneration, onGeneratingChange]);

  const cancellableIds = cancellableRunIds(runs);
  // Spinner only. The DISABLED state is the wider `cancellingRunId !== null`:
  // the shared handler refuses a second cancel while one is in flight, so a
  // sibling row left enabled is a button that quietly does nothing.
  const isCancelling = cancellableIds.some((id) => id === cancellingRunId);
  const cancelButton =
    onCancelRun && cancellableIds.length > 0 ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-8"
        data-testid="suite-detail-cancel"
        aria-label="Cancel run"
        disabled={cancellingRunId !== null}
        onClick={() => onCancelRun(cancellableIds)}
      >
        {isCancelling ? (
          <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden />
        ) : null}
        Cancel run
      </Button>
    ) : null;

  const resumeImportButton =
    importedDrafts.length && !reviewingImport ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-8"
        data-testid="suite-resume-import-review"
        // Clearing the marker is what reopens the review: the reader is
        // asking to be shown these drafts again.
        onClick={() =>
          projectId && reopenImportReview({ projectId, suiteId: suite._id })
        }
      >
        {importedDrafts.length === 1
          ? "Review 1 draft case"
          : `Review ${importedDrafts.length} draft cases`}
      </Button>
    ) : null;
  // Today's settings page until Suite settings (EFTW-18) takes over.
  const openSettings = readOnlyConfig || configLocked ? undefined : onEditSuite;
  const deletedServerNames = useMemo(
    () => suiteDeletedServerNames(suite),
    [suite],
  );
  const deletedServerSummary =
    deletedServerNames.length > 0
      ? formatDeletedServerSummary(deletedServerNames)
      : null;
  // Today's page has no tabs: both sections show, as before.
  const tab = resultsPageEnabled ? view : null;
  const emptyTab =
    (tab === "runs" && !showRunHistory) || (tab === "test-cases" && !hasCases);
  // Adding the first cases ends on Test cases: Generate and Import finish on
  // this page, and Back from Describe's editor returns to this address.
  const fromEmpty = (start?: () => void) =>
    start && tab === "runs"
      ? () => {
          onViewChange?.("test-cases");
          start();
        }
      : start;

  const runButton = (
    <Button
      type="button"
      size="sm"
      className="h-8 gap-1.5"
      disabled={Boolean(runReviewBlockedReason)}
      aria-label="Run"
      aria-busy={isRerunning}
      onClick={() => setReviewRun(true)}
    >
      {isRerunning ? (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
      ) : (
        <Play className="h-3.5 w-3.5 shrink-0" aria-hidden />
      )}
      Run
    </Button>
  );

  if (generationConfig && projectId)
    return (
      <EvalGenerationWorkspace
        key={`${projectId}:${suite._id}`}
        config={generationConfig}
        environmentId={generationEnvironmentId(
          suite,
          generationConfig.environmentId,
        )}
        projectId={projectId}
        suiteId={suite._id}
        suiteName={suite.name}
        onChangeSettings={changeGenerationSettings}
        onChangeServers={
          openSettings
            ? () => {
                exitGeneration();
                openSettings();
              }
            : undefined
        }
        onDone={exitGeneration}
      />
    );

  if (reviewingImport && projectId)
    return (
      <div
        className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6 lg:px-8 lg:py-8"
        data-testid="suite-import-review"
      >
        <div className="mx-auto w-full max-w-5xl">
          <EvalGeneratedDrafts
            visibleDraftIds={visibleDraftIds}
            key={`${projectId}:${suite._id}:import`}
            projectId={projectId}
            suiteId={suite._id}
            suiteName={suite.name}
            onChangeServers={
              openSettings
                ? () => {
                    exitImportReview();
                    openSettings();
                  }
                : undefined
            }
          />
        </div>
      </div>
    );

  return (
    <div
      className={cn(
        // Keep intrinsic height inside the scroll pane; a long case list
        // otherwise squeezes the overflow-hidden history card to its borders.
        "flex min-h-full shrink-0 flex-col gap-4 pb-6",
        ((showEmptyCasesHero && !showRunHistory) || emptyTab) && "flex-1",
      )}
      data-testid="suite-detail-overview"
    >
      {generationOpen && (
        <GenerateCasesDialog
          key={suite._id}
          suiteId={suite._id}
          environmentChoices={generationEnvironmentChoices(suite)}
          onClose={() => setGenerationOpen(false)}
          onGenerate={(config) => {
            setGenerationOpen(false);
            setGenerationConfig(config);
          }}
        />
      )}
      {(reviewRun || runReviewRequested) && (
        <SuiteRunReview
          projectId={projectId}
          key={suite._id}
          suite={suite}
          cases={cases}
          environments={environments}
          hostNamesById={hostNamesById}
          onClose={() => {
            setReviewRun(false);
            onRunReviewClose?.();
          }}
          onStart={onRerun}
          onEditSettings={openSettings}
          configLocked={configLocked}
          disabledReason={runBlockedReason}
        />
      )}
      {resultsPageEnabled ? (
        <SuitePageHeader
          name={suite.name}
          pills={<SuitePills {...newestLaunchPills(runs, hostNamesById)} />}
          review={resumeImportButton}
          onExportSdk={onSetupSdk}
          onOpenSettings={openSettings}
          runInCi={
            projectId && !runBlockedReason ? (
              <EvalsRunInCi projectId={projectId} suiteId={suite._id} />
            ) : undefined
          }
          ciLocked={configLocked}
          onDuplicate={onDuplicateSuite}
          cancel={cancelButton}
          share={share}
          runBlockedReason={runReviewBlockedReason}
          runBusy={isRerunning}
          onRun={() => setReviewRun(true)}
          runsAs={
            <SuiteRunsAsLine
              suite={suite}
              projectId={projectId}
              className="mt-1.5"
            />
          }
        />
      ) : (
        <div
          className="flex min-w-0 flex-wrap items-start justify-between gap-3"
          data-testid="suite-detail-identity"
        >
          <div className="min-w-0">
            <h2 className="truncate text-xl font-semibold tracking-tight text-foreground">
              {suite.name}
            </h2>
            <SuiteRunsAsLine
              suite={suite}
              projectId={projectId}
              className="mt-1.5"
            />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {resumeImportButton}
            {onSetupSdk && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8"
                onClick={onSetupSdk}
              >
                <Code2 className="size-3.5" aria-hidden /> Set up SDK
              </Button>
            )}
            {configLocked ? (
              // The reason and the way out, together. A disabled Edit button with
              // a tooltip would make the remedy discoverable only by hovering the
              // thing that does not work.
              <span
                className="text-xs text-muted-foreground"
                data-testid="suite-detail-ci-owned"
              >
                {CI_OWNED_REASON_COPY}
              </span>
            ) : !readOnlyConfig ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8"
                onClick={onEditSuite}
              >
                Suite settings
              </Button>
            ) : null}
            {configLocked && onDuplicateSuite ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8"
                onClick={onDuplicateSuite}
                data-testid="suite-detail-duplicate-to-edit"
              >
                Duplicate to edit
              </Button>
            ) : null}
            {cancelButton}
            {share}
            {projectId && !runBlockedReason ? (
              <EvalsRunInCi projectId={projectId} suiteId={suite._id} />
            ) : null}
            {runReviewBlockedReason ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex">{runButton}</span>
                </TooltipTrigger>
                <TooltipContent
                  variant="muted"
                  side="bottom"
                  className="max-w-[16rem]"
                >
                  {runReviewBlockedReason}
                </TooltipContent>
              </Tooltip>
            ) : (
              runButton
            )}
          </div>
        </div>
      )}

      {deletedServerSummary ? (
        <div
          role="alert"
          data-testid="suite-deleted-server-banner"
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <p>
            {deletedServerSummary}{" "}
            {openSettings ? (
              <>
                Pick another server or group in{" "}
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-sm text-destructive underline"
                  onClick={openSettings}
                >
                  suite settings
                </Button>
                .
              </>
            ) : (
              "Pick another server or group in suite settings."
            )}
          </p>
        </div>
      ) : null}

      {tab ? (
        <SuitePageTabs value={tab} onChange={(next) => onViewChange?.(next)} />
      ) : null}

      {showRunHistory && tab !== "test-cases" ? (
        <section
          className={runHistorySurfaceClass}
          data-testid="suite-detail-run-history"
        >
          <div className={runHistoryToolbarClass}>
            <h3 className="text-xs font-semibold text-foreground">Runs</h3>
            {historyRows.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {filterOptions.clients.length > 0 && (
                  <EvalListFilter
                    label="Client"
                    value={effectiveClient}
                    options={filterOptions.clients}
                    onChange={setClientFilter}
                  />
                )}
                {filterOptions.models.length > 0 && (
                  <EvalListFilter
                    label="Model"
                    value={effectiveModel}
                    options={filterOptions.models}
                    formatOption={formatModelFilterOption}
                    onChange={setModelFilter}
                  />
                )}
              </div>
            ) : null}
          </div>

          <SuiteRunHistorySnapshot
            runs={snapshotRuns}
            metricsByRun={metricsByRun}
            nav={runsHealth && { ...runsHealth, countsRun }}
          />

          {filteredRows.length === 0 ? (
            <div
              className="bg-card px-5 py-10 text-center text-sm text-muted-foreground"
              data-testid="suite-run-history-empty"
            >
              {runsLoading
                ? "Loading runs…"
                : hasRuns
                  ? "No runs match these filters."
                  : "No runs yet."}
            </div>
          ) : (
            <div className="@container/run-history overflow-x-auto bg-card">
              <RunHistoryTable aria-label="Suite run history">
                <EvaluateHistoryHeader
                  showActions={showActions}
                  showAccounts={showAccounts}
                  hints={runsHealth && SUITE_COLUMN_HINTS}
                />
                <TableBody>
                  {visibleRows.map((launch) => {
                    const representative = [...launch.runs].sort(
                      (a, b) =>
                        a.runNumber - b.runNumber || a._id.localeCompare(b._id),
                    )[0];
                    return (
                      <EvaluateHistoryRow
                        key={launch.key}
                        projectId={projectId}
                        testId={`suite-run-row-${representative._id}`}
                        rows={launch.runs}
                        details={details}
                        historyRows={rowMap}
                        hostNamesById={hostNamesById}
                        showActions={showActions}
                        showAccounts={showAccounts}
                        onDelete={
                          showDeleteColumn &&
                          launch.runs.every((row) => {
                            const run = runsById.get(row._id);
                            return run != null && (canDeleteRun?.(run) ?? true);
                          })
                            ? async () => {
                                try {
                                  const groupId = details.get(
                                    representative._id,
                                  )?.run.runGroupId;
                                  const members = groupId
                                    ? await loadGroup(groupId)
                                    : launch.runs;
                                  if (
                                    members.some(
                                      (row) =>
                                        !(
                                          canDeleteRun?.(
                                            row as EvalSuiteRunListItem,
                                          ) ?? true
                                        ),
                                    )
                                  )
                                    return;
                                  deleteLaunch.request({
                                    runIds: members.map((row) => row._id),
                                    runNumber: representative.runNumber,
                                  });
                                } catch {
                                  toast.error(
                                    "Could not load the complete run group",
                                  );
                                }
                              }
                            : undefined
                        }
                        onOpen={() => onRunClick(representative._id)}
                      />
                    );
                  })}
                </TableBody>
              </RunHistoryTable>
            </div>
          )}

          {(runHistoryStatus === "CanLoadMore" ||
            runHistoryStatus === "LoadingMore") && (
            <div className={runHistoryFooterClass}>
              <Button
                variant="outline"
                disabled={runHistoryStatus === "LoadingMore"}
                onClick={onLoadMoreRuns}
              >
                {runHistoryStatus === "LoadingMore" ? "Loading…" : "Load more"}
              </Button>
            </div>
          )}
          {hiddenRunCount > 0 ? (
            <div className={runHistoryFooterClass}>
              <button
                type="button"
                className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => setShowAllRuns(true)}
              >
                view all {filteredRows.length.toLocaleString()} runs →
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      {tab && !hasCases && (tab === "test-cases" || !showRunHistory) ? (
        <SuiteEmptyCasesHero
          readOnly={readOnlyConfig || configLocked}
          onDescribe={fromEmpty(onDescribeCases ?? onEditCases)}
          onGenerate={fromEmpty(() => void handleGenerateCases())}
          canGenerate={canGenerate}
          generateDisabledReason={generateTestCasesDisabledReason}
          isGenerating={
            isGeneratingTestCases || generation?.status === "running"
          }
          onImport={fromEmpty(onImportCases)}
          fillRemaining
        />
      ) : tab === "runs" ? (
        showRunHistory ? null : (
          <SuiteNoRunsEmpty
            caseCount={cases.length}
            runBlockedReason={runReviewBlockedReason}
            runBusy={isRerunning}
            onRun={() => setReviewRun(true)}
            onViewCases={() => onViewChange?.("test-cases")}
          />
        )
      ) : !tab && showEmptyCasesHero ? (
        <SuiteEmptyCasesHero
          readOnly={readOnlyConfig || configLocked}
          onDescribe={onDescribeCases ?? onEditCases}
          onGenerate={() => void handleGenerateCases()}
          canGenerate={canGenerate}
          generateDisabledReason={generateTestCasesDisabledReason}
          isGenerating={
            isGeneratingTestCases || generation?.status === "running"
          }
          onImport={onImportCases}
          fillRemaining={!showRunHistory}
        />
      ) : hasCases ? (
        <section
          className={evalSurfaceCardClass}
          data-testid="suite-detail-test-cases"
        >
          <div
            className={cn(
              evalSurfaceHeaderClass,
              "flex items-center justify-between gap-3 bg-muted/55 px-4 py-3",
            )}
          >
            <h3 className="text-sm font-semibold text-foreground">
              Test Cases
            </h3>
            {!readOnlyConfig && !configLocked ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" size="sm" className="h-8 gap-1.5">
                    <Plus className="size-3.5" aria-hidden /> Add case
                    <ChevronDown className="size-3.5" aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-44">
                  {(onDescribeCases ?? onEditCases) && (
                    <DropdownMenuItem onSelect={onDescribeCases ?? onEditCases}>
                      Describe
                    </DropdownMenuItem>
                  )}
                  {onGenerateTestCases && (
                    <DropdownMenuItem
                      disabled={!canGenerate || isGeneratingTestCases}
                      onSelect={() => void handleGenerateCases()}
                    >
                      {isGeneratingTestCases ? "Generating…" : "Generate"}
                    </DropdownMenuItem>
                  )}
                  {onGenerateTestCases &&
                    (!canGenerate || isGeneratingTestCases) &&
                    generateTestCasesDisabledReason && (
                      <p className="max-w-64 px-2 py-1.5 text-xs text-muted-foreground">
                        {generateTestCasesDisabledReason}
                      </p>
                    )}
                  {onImportCases && (
                    <DropdownMenuItem onSelect={onImportCases}>
                      Import
                    </DropdownMenuItem>
                  )}
                  {onEditCases && (
                    <DropdownMenuItem onSelect={onEditCases}>
                      Add manually
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
          <ul className="divide-y divide-border/40">
            {testCaseRows.map((row) => (
              <li
                key={row.caseId}
                className={cn(
                  "group flex items-center gap-1 pr-2",
                  evalSurfaceRowHoverClass,
                )}
              >
                <button
                  type="button"
                  data-testid={`suite-test-case-row-${row.caseId}`}
                  className="flex min-w-0 flex-1 flex-col items-start gap-0.5 px-4 py-3 text-left"
                  onClick={() => onTestCaseClick(row.caseId)}
                >
                  <span className="text-sm font-medium text-foreground">
                    {row.title}
                  </span>
                  {row.summary ? (
                    <span className="text-xs text-muted-foreground">
                      {row.summary}
                    </span>
                  ) : null}
                </button>
                {canDeleteCases ? (
                  <button
                    type="button"
                    data-testid={`suite-test-case-delete-${row.caseId}`}
                    onClick={() =>
                      setCaseToDelete({ id: row.caseId, title: row.title })
                    }
                    title="Delete test case"
                    aria-label={`Delete test case: ${row.title}`}
                    className="shrink-0 rounded p-1.5 text-muted-foreground/60 transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/40"
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {showDeleteColumn ? deleteLaunch.dialog : null}

      <Dialog
        open={caseToDelete != null}
        onOpenChange={(open) => {
          if (!open && !isDeletingCase) setCaseToDelete(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Trash2 className="size-5 text-destructive" aria-hidden />
              Delete test case
            </DialogTitle>
            <DialogDescription>
              Delete “{caseToDelete?.title || "Untitled test case"}”? This
              cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setCaseToDelete(null)}
              disabled={isDeletingCase}
            >
              Cancel
            </Button>
            <Button
              className={EVAL_DESTRUCTIVE_BUTTON_CLASS}
              data-testid="suite-test-case-delete-confirm"
              onClick={confirmDeleteCase}
              disabled={isDeletingCase}
            >
              {isDeletingCase ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function SuiteEmptyCasesHero({
  readOnly,
  onDescribe,
  onGenerate,
  canGenerate,
  generateDisabledReason,
  isGenerating,
  onImport,
  fillRemaining,
  hideGenerate = false,
}: {
  readOnly: boolean;
  onDescribe?: () => void;
  onGenerate?: () => void;
  canGenerate: boolean;
  generateDisabledReason?: string;
  isGenerating: boolean;
  onImport?: () => void;
  fillRemaining: boolean;
  /** First-run already generated. Only Describe and Import remain. */
  hideGenerate?: boolean;
}) {
  const handleAction = (id: (typeof EMPTY_CASE_ACTIONS)[number]["id"]) => {
    if (id === "describe") {
      onDescribe?.();
      return;
    }
    if (id === "generate") {
      onGenerate?.();
      return;
    }
    onImport?.();
  };

  return (
    <div
      className={cn(
        "flex min-h-[20rem] flex-col items-center justify-center rounded-xl border border-dashed border-border/70 px-6 py-12",
        fillRemaining && "min-h-0 flex-1",
      )}
      data-testid="suite-detail-empty-cases"
    >
      <h3 className="text-sm font-semibold text-foreground">
        {SUITE_EMPTY_CASES_TITLE}
      </h3>
      <p className="mt-1 max-w-md text-center text-sm text-muted-foreground">
        {hideGenerate
          ? SUITE_EMPTY_CASES_DESCRIPTION_NO_GENERATE
          : SUITE_EMPTY_CASES_DESCRIPTION}
      </p>
      {!readOnly ? (
        <div className="mt-6 flex w-full max-w-2xl flex-col gap-3 sm:flex-row">
          {EMPTY_CASE_ACTIONS.filter(
            (action) => !hideGenerate || action.id !== "generate",
          ).map((action) => {
            const disabled =
              action.id === "describe"
                ? !onDescribe
                : action.id === "generate"
                  ? !onGenerate || !canGenerate || isGenerating
                  : !onImport;
            const generateTooltip =
              action.id === "generate"
                ? isGenerating
                  ? "Generating test cases…"
                  : !canGenerate
                    ? (generateDisabledReason ??
                      "Configure suite servers before generating cases.")
                    : null
                : null;
            const button = (
              <button
                type="button"
                data-testid={`suite-empty-action-${action.id}`}
                disabled={disabled}
                aria-busy={action.id === "generate" && isGenerating}
                onClick={() => handleAction(action.id)}
                className={cn(
                  "flex min-h-11 min-w-0 flex-1 flex-col items-start gap-1 rounded-lg border border-border bg-background px-4 py-3 text-left shadow-xs transition-colors",
                  "hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] focus-visible:outline-none",
                  "disabled:pointer-events-none disabled:opacity-50",
                )}
              >
                <span className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
                  {action.id === "generate" && isGenerating ? (
                    <Loader2
                      className="size-4 shrink-0 animate-spin"
                      aria-hidden
                    />
                  ) : (
                    <action.Icon className="size-4 shrink-0" aria-hidden />
                  )}
                  {action.title}
                </span>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {action.description}
                </span>
              </button>
            );

            if (!generateTooltip) {
              return (
                <div key={action.id} className="flex min-w-0 flex-1">
                  {button}
                </div>
              );
            }

            return (
              <Tooltip key={action.id}>
                <TooltipTrigger asChild>
                  <span className="flex min-w-0 flex-1">{button}</span>
                </TooltipTrigger>
                <TooltipContent
                  variant="muted"
                  side="bottom"
                  sideOffset={6}
                  className="max-w-[16rem]"
                >
                  {generateTooltip}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
