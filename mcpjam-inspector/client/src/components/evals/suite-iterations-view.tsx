import type { CaseRunLaunchOptions } from "./types";
import { useRunGroupSummaries } from "./use-run-group-summaries";
import { useSelectedRun } from "./use-selected-run";
import { JudgeInstructionsEditor } from "./judge-instructions-editor";
import { SharedSettingsGate } from "@/components/billing/SharedSettingsGate";
import {
  formatDeletedServerActionReason,
  suiteDeletedServerNames,
} from "./deleted-server-helpers";
import { ImportDatasetDialog } from "../evaluate/import-dataset-dialog";
import { SuiteClientsSettings } from "./suite-clients-settings";
import { SuiteAccountsRow } from "./suite-accounts-row";
import {
  useMemo,
  useState,
  useEffect,
  useCallback,
  useReducer,
  useRef,
} from "react";
import { useMutation, useConvexAuth, useQuery, useConvex } from "convex/react";
import { Loader2 } from "lucide-react";
import {
  EVAL_GRADING_VALIDITY_HINTS,
  EVAL_GRADING_VALIDITY_LABELS,
  EVAL_ITERATION_RULE_HINTS,
  EVAL_ITERATION_RULE_LABELS,
  EVAL_PASS_CRITERION_SCOPE_HINTS,
  EVAL_PASS_CRITERION_SCOPE_LABELS,
  EXECUTION_BUDGET_DEFAULTS,
  DEFAULT_SUITE_WIDE_THRESHOLD_PERCENT,
} from "@mcpjam/sdk/contract";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { useHostList } from "@/hooks/useClients";
import { useOutOfCreditsReason } from "@/hooks/useCreditBalance";
import {
  allModelsOutOfCredits,
  OUT_OF_CREDITS_MODEL_REASON,
} from "@/components/chat-v2/shared/available-models";
import {
  preflightTargets,
  useEnvironmentResolutions,
} from "../evaluate/suite-run-preflight";
import { hostsForPreflight } from "../evaluate/suite-run-preflight-org-keys";
import { shouldQueryProjectId } from "@/hooks/useProjects";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import { useScheduledEvalsEnabled } from "@/hooks/useScheduledEvalsEnabled";
import { useSandboxImagesEnabled } from "@/hooks/useSandboxImagesEnabled";
import { useSandboxImages } from "@/hooks/useSandboxImages";
import { useEphemeralCloudAvailable } from "@/hooks/useProjectComputer";
import { suiteOnMcpjamUrl } from "@/lib/eval-launch-reason";
import { HOSTED_MODE } from "@/lib/config";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import { useActorCanQuery } from "@/hooks/use-actor-can-query";
import { useSoftQuery } from "@/hooks/use-soft-query";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import {
  useProjectServers,
  useProjectServerAttachments,
} from "@/hooks/useViews";
import { disambiguateLabels, environmentLabel } from "@/lib/environment-label";
import {
  SuiteStageFactsList,
  type StageFactsTarget,
} from "./suite-stage-facts-panel";
import {
  CloudUnreachableNotice,
  EVAL_SANDBOX_CLOUD_UNREACHABLE_MESSAGE,
} from "@/components/computer/CloudUnreachableNotice";
import { useEvalComposeCapable } from "@/components/environment-composer/use-eval-compose-capable";
import { useEnvironmentCapabilities } from "@/hooks/use-environment-capabilities";
import { SuiteEnvironmentComposerBar } from "./suite-environment-composer-bar";
import { toast } from "sonner";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { useCodeGradingGates } from "./code-grading/code-grading-flags";
import { SetupCleanupRow } from "./code-grading/setup-cleanup-row";
import { GradingRow } from "./code-grading/grading-row";
import { suiteCodeEvaluators } from "./evaluator-library/suite-code-evaluators";
import {
  buildHostNamesById,
  compareRunsBySequence,
  evalSandboxPhaseRefusal,
  evalSuitePinsSandboxImage,
  generationEnvironmentChoices,
  generationEnvironmentId,
  getLatestRunMetricSource,
  getRunMetricSource,
  isSubsetRerunRun,
  runEnvironmentRef,
} from "./helpers";
import { SuiteHeader } from "./suite-header";
import { SuiteHeroStats } from "./suite-hero-stats";
import { RunOverview } from "./run-overview";
import { RunDetailView } from "./run-detail-view";
import { SavedRunJudgeRecovery } from "./goal-completion-card";
import { CrossHostDashboard } from "./cross-host/cross-host-dashboard";
import { shouldShowRunAccuracyHero } from "./run-insight-rail";
import { RunTestCaseDetailView } from "./run-test-case-detail-view";
import type { RunCaseGroup } from "./run-case-groups";
import { RunDiffView } from "./run-diff-view";
import { ManualSkillReport } from "./manual-skill-report";
import { TestTemplateEditor } from "./test-template-editor";
import { useEvalRunIterationChains } from "@/hooks/use-eval-run-iteration-chains";
import { PassCriteriaSelector } from "./pass-criteria-selector";
import { SuitePassOrFailSection } from "./suite-pass-or-fail-section";
import {
  isRubricValid,
  RUBRIC_CHECK_ROW_IDENTITY_HINT,
} from "./judge-rubric-editor";
import { areRubricChecksValid } from "./rubric-checks-model";
import { useGroundedness } from "./use-groundedness";
import {
  PerCaseIterationsControl,
  PerCasePassThresholdControl,
  VerdictValidityControls,
} from "./suite-policy-controls";
import { SuiteQualityGateSection } from "./suite-quality-gate-section";
import { areAllChecksValid } from "./checks-section";
import { splitPredicatesForMigration } from "@/shared/predicate-migration";
import type { Predicate } from "@mcpjam/sdk/predicates";
import type { EvalMatchOptions } from "@/shared/eval-matching";
import { TestCasesOverview } from "./test-cases-overview";
import { TestCaseDetailView } from "./test-case-detail-view";
import { SuiteDashboard } from "./suite-dashboard";
import { SuiteDetailOverview } from "../evaluate/suite-detail-overview";
import { launchRuns } from "../evaluate/run-results-matrix-model";
import { runPageRunIds, useRunsIterations } from "./use-runs-iterations";
import { isDraftTestCaseId } from "./draft-test-case";
import type { RunMetricsByRun } from "./run-metrics";
import { RunComparisonPage } from "../evaluate/run-comparison-page";
import { resolveSuitePassThreshold } from "../evaluate/run-compare-lanes-model";
import { EvaluateRunPage } from "../evaluate/evaluate-run-page";
import { EvaluateRunContent } from "../evaluate/evaluate-run-content";
import {
  RunResultPage,
  type RunResultCrumbs,
} from "../evaluate/run-result-pages/run-result-page";
import { useRunResultPagesEnabled } from "@/hooks/use-run-result-pages-enabled";
import { useTestCaseStepsEditorEnabled } from "@/hooks/use-test-case-steps-editor-enabled";
import {
  CaseStepsPage,
  opensInStepsEditor,
} from "../evaluate/case-steps/case-steps-page";
import { RunDecisionSummarySection } from "./run-decision-summary-section";
import { EvalExportModal } from "./eval-export-modal";
import { ExportTracesModal } from "./export-traces-modal";
import { ShareDialog } from "@/components/sharing/ShareDialog";
import { ResourceSharePanel } from "@/components/sharing/ResourceSharePanel";
import { buildEvalSharePath, buildEvaluatePath, useAppNavigate } from "@/lib/app-navigation";
import { useVerifiedPreviewResultOrigin } from "../evaluate/authoring/use-preview-result-origin";
import { PreviewResultSearch } from "../evaluate/run-result-pages/result-page-links";
import { useResultNavigation } from "./use-result-navigation";
import { ProjectLinkShareButton } from "@/components/sharing/project-link-share";
import {
  useSuiteData,
  useSuiteDataFromMetrics,
  useRunDetailData,
} from "./use-suite-data";
import {
  hasRubricChecksCapability,
  useSuiteCapabilities,
} from "@/hooks/use-suite-capabilities";
import { isCiOwnedSuite } from "@/lib/evals/is-ci-owned-suite";
import {
  CI_OWNED_REASON_COPY,
  featureDisabledReason,
  PERMISSION_REASON_COPY,
} from "./capability-reasons";
import type {
  EvalCase,
  EvalIteration,
  EvalSuite,
  EvalSuiteRun,
  EvalSuiteRunListItem,
  SuiteAggregate,
} from "./types";
import type {
  EvalRoute,
  SuiteOverviewView,
  SuiteSettingsTab,
} from "@/lib/eval-route-types";
import { getBillingErrorMessage } from "@/lib/billing-entitlements";
import {
  canCommit,
  committedSuiteSettingsValues,
  describeDraft,
  dirtyKeys,
  environmentImageSaveBlock,
  initSuiteSettingsDraft,
  readSuiteSettingsValues,
  suiteImageSetting,
  suiteSettingsReducer,
  EXECUTION_BUDGET_DRAFT_BOUNDS,
  outOfRangeBudgetKeys,
  type SuiteSettingsKey,
} from "./suite-settings-draft";
import { BudgetSettingRow } from "./budget-setting-row";
import {
  SuiteSettingsRow,
  SuiteSettingsUnsavedBadge,
} from "./suite-settings-row";
import {
  VISIBLE_SUITE_SETTINGS_GROUPS,
  NESTED_SETTING_KEYS,
  LEGACY_CLIENTS_ROW_LABEL,
} from "./suite-settings-groups";
import {
  subsectionForSettingKey,
  subsectionScrollTarget,
} from "./suite-settings-subsections";
import { useSuiteSettingsCommit } from "./use-suite-settings-draft";
import { SuiteSettingsCommitBar } from "./suite-settings-commit-bar";
import { SuiteSettingsDeleteButton } from "./suite-settings-delete-button";
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes-guard";
import {
  useSuiteSettingsTabs,
} from "./suite-settings-tabs";
import { useSharedAppState } from "@/state/app-state-context";
import { Button } from "@mcpjam/design-system/button";
import type { EvalChatHandoff } from "@/lib/eval-chat-handoff";
import type { EnsureServersReadyResult } from "@/hooks/use-app-state";
import type { RemoteServer } from "@/hooks/useProjects";
import type { EvalSuiteSettingKey } from "@/shared/eval-suite-settings-manifest";
import {
  normalizeDraftEvalCaseForExport,
  normalizeEvalCaseForExport,
  pickSuiteExportCases,
  type EvalExportCaseInput,
  type EvalExportDraftInput,
} from "@/lib/evals/eval-export";
import { sameRunTarget } from "@/lib/eval-target-key";
import { useAppRouteContext } from "@/lib/app-route-context";
import { readImportDialogResume } from "@/lib/import-dialog-resume";
import { isEvalRunTerminalStatus } from "@mcpjam/sdk/contract";

export interface SuiteNavigation {
  toSuiteOverview: (suiteId: string, view?: SuiteOverviewView) => void;
  toRunDetail: (
    suiteId: string,
    runId: string,
    iteration?: string,
    options?: {
      insightsFocus?: boolean;
      replace?: boolean;
      compareToRunId?: string;
      comparison?: boolean;
      testCaseId?: string;
      view?: "review";
    },
  ) => void;
  toTestDetail: (suiteId: string, testId: string, iteration?: string) => void;
  toTestEdit: (
    suiteId: string,
    testId: string,
    options?: {
      openCompare?: boolean;
      checks?: boolean;
      replace?: boolean;
      iteration?: string;
      fromEvalServer?: string;
      state?: unknown;
    },
  ) => void;
  toSuiteEdit: (
    suiteId: string,
    fromCaseChecks?: string,
    tab?: SuiteSettingsTab,
    options?: { replace?: boolean },
  ) => void;
}

const ROW_DRAFT_KEYS: Partial<Record<EvalSuiteSettingKey, SuiteSettingsKey[]>> =
  {
    name: ["name"],
    checks: ["defaultPredicates"],
    // Partitioned by ROW, so a dirty badge names the row that is actually
    // dirty. One `policy` entry used to carry all five keys, which meant
    // editing the quality gate lit the criterion row's badge and editing the
    // threshold lit the gate's — invisible while the three were one row, and
    // wrong the moment they were not.
    //
    // `verdictPolicyDefaults` is the one key that genuinely belongs to more
    // than one row: it is a single stored object holding the threshold, the
    // count and the validity block. Splitting it here would need a deep diff of
    // a stored shape, and a badge that under-reports is worse than one that
    // over-reports — so both rows watch it and say so.
    policy: ["defaultPassCriteria", "verdictPolicyDefaults"],
    iterations: ["minIterations", "verdictPolicyDefaults"],
    qualityGate: ["gatePolicy"],
    validity: ["verdictPolicyDefaults"],
    passOrFail: [
      "defaultMatchOptions",
      "defaultPredicates",
      "judgeConfig",
      "judgeRubric",
      "codeEvaluators",
    ],
    computerEnvironment: ["computerEnvironmentId"],
    // One clock per row, so each badge names exactly the clock it belongs to.
    turnTimeoutMs: ["turnTimeoutMs"],
    toolCallTimeoutMs: ["toolCallTimeoutMs"],
    iterationTimeoutMs: ["iterationTimeoutMs"],
    runTimeoutMs: ["runTimeoutMs"],
    turnRetries: ["turnRetries"],
    maxConcurrentCases: ["maxConcurrentCases"],
    scripts: ["scripts"],
    grading: ["grading"],
  };

function LedgerRowChips({
  dirty,
  conflict,
}: {
  dirty: boolean;
  conflict: boolean;
}) {
  if (!dirty && !conflict) return null;
  return (
    <>
      {dirty ? <SuiteSettingsUnsavedBadge /> : null}
      {conflict ? (
        <span className="rounded-md border border-warning/40 px-1.5 py-px text-[11px] text-warning-foreground">
          Changed elsewhere
        </span>
      ) : null}
    </>
  );
}

/**
 * The suite's runs NEWEST FIRST. `compareRunsBySequence` sorts ascending by
 * run number, so a bare sort puts run #1 first — which is how a suite with
 * fifty runs once backtested a draft rubric against its very first run.
 */
export function sortRunsNewestFirst(
  runs: EvalSuiteRunListItem[],
): EvalSuiteRunListItem[] {
  return [...runs].sort((a, b) => compareRunsBySequence(b, a));
}

/**
 * S6 — the run a rubric edit can be backtested against.
 *
 * The newest TERMINAL run that was actually judged: a run whose
 * `goalCompletion` is absent or `null` has no stored verdict to compare a
 * draft against, and a run still going has nothing to re-grade at all.
 * `null` means the panel is not offered rather than offered and refused.
 */
export function pickBacktestableRun(
  runs: EvalSuiteRunListItem[],
): EvalSuiteRunListItem | null {
  return (
    sortRunsNewestFirst(runs).find(
      (run) =>
        isEvalRunTerminalStatus(run.status) &&
        (run.judgeScore != null ||
          ("goalCompletion" in run && run.goalCompletion != null)),
    ) ?? null
  );
}

/**
 * Why the settings below cannot be changed here, and the way forward.
 *
 * At the TOP of the sheet, not on the control that refuses: someone opens
 * Settings to change something specific, and a reason discoverable only by
 * clicking the thing that does not work is a reason most people never read.
 */
function SuiteCiOwnedNotice({ onDuplicate }: { onDuplicate?: () => void }) {
  return (
    <div
      data-testid="suite-settings-ci-owned"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/40 px-4 py-3"
    >
      <p className="text-xs text-muted-foreground">{CI_OWNED_REASON_COPY}</p>
      {onDuplicate ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 shrink-0"
          onClick={onDuplicate}
          data-testid="suite-settings-duplicate-to-edit"
        >
          Duplicate to edit
        </Button>
      ) : null}
    </div>
  );
}

/** A run or case page whose own rows are still loading. */
function RowsLoading({ label }: { label: string }) {
  return (
    <div
      className="flex min-h-0 flex-1 items-center justify-center"
      data-testid="suite-rows-loading"
    >
      <div className="text-center">
        <Loader2 className="mx-auto h-6 w-6 animate-spin text-primary" />
        <p className="mt-3 text-sm text-muted-foreground">{label}</p>
      </div>
    </div>
  );
}

const NO_ITERATIONS: EvalIteration[] = [];
const NO_METRICS: RunMetricsByRun = new Map();
/** Newest trials of one case, as the case editor reads them. */
const CASE_HISTORY_LIMIT = 200;

export function SuiteIterationsView({
  suite,
  runReviewRequested = false,
  onRunReviewClose,
  cases,
  iterations: legacyIterations = NO_ITERATIONS,
  allIterations: legacyAllIterations = NO_ITERATIONS,
  metricsByRun,
  metricsLoading = false,
  runs: listedRuns,
  runsLoading,
  runHistoryStatus,
  onLoadMoreRuns,
  aggregate,
  onRerun,
  onReplayRun,
  onCancelRun,
  onDelete,
  onDeleteRun: _onDeleteRun,
  onDirectDeleteRun,
  connectedServerNames,
  rerunningSuiteId,
  replayingRunId,
  cancellingRunId,
  deletingSuiteId,
  deletingRunId: _deletingRunId,
  availableModels,
  requireOrgKeys = false,
  orgDefaultReady = false,
  onManageOrgProviders,
  onAddProvider,
  route,
  userMap,
  projectId = null,
  organizationId,
  navigation,
  onSetupCi,
  onCreateTestCase: onCreateTestCaseProp,
  onRecordTestCase: onRecordTestCaseProp,
  onGenerateTestCases: onGenerateTestCasesProp,
  onDescribeTestCase,
  canGenerateTestCases = false,
  isGeneratingTestCases = false,
  caseListInSidebar = false,
  runDetailSortByOverride,
  onRunDetailSortByChange,
  omitRunIterationList = false,
  canDeleteSuite: canDeleteSuiteProp,
  canDeleteRuns = true,
  canDeleteRun,
  readOnlyConfig = false,
  configLocked: configLockedProp = false,
  onDuplicateSuite,
  hideRunActions = false,
  casesSidebarHidden,
  onShowCasesSidebar,
  omitSuiteHeader = false,
  suiteDetailOverview = false,
  evaluateDecisionSummary = false,
  evaluateCaseEditor = false,
  evaluateSettingsDelete = false,
  onGeneratingChange,
  onResultCrumbsChange,
  alwaysShowEditIterationRows = false,
  onEditTestCase,
  onDeleteTestCasesBatch: onDeleteTestCasesBatchProp,
  onRunTestCase,
  runningTestCaseId = null,
  onContinueInChat,
  projectServers,
  generateTestCasesDisabledReason,
  evalRunsDisabledReason: evalRunsDisabledReasonProp,
  isDirectGuest = false,
  ensureServersReady,
}: {
  suite: EvalSuite;
  runReviewRequested?: boolean;
  onRunReviewClose?: () => void;
  cases: EvalCase[];
  /**
   * The legacy Evals surfaces pass the whole suite's iterations. Evaluate
   * passes `metricsByRun` instead and omits these: history reads per-run
   * metrics, and a run or case view loads its own rows here.
   */
  iterations?: EvalIteration[];
  allIterations?: EvalIteration[];
  /** One metrics object per run — see `run-metrics.ts`. Evaluate only. */
  metricsByRun?: RunMetricsByRun;
  metricsLoading?: boolean;
  runs: EvalSuiteRunListItem[];
  runsLoading: boolean;
  runHistoryStatus?:
    | "LoadingFirstPage"
    | "CanLoadMore"
    | "LoadingMore"
    | "Exhausted";
  onLoadMoreRuns?: () => void;
  aggregate: SuiteAggregate | null;
  onRerun: (
    suite: EvalSuite,
    opts?: CaseRunLaunchOptions & {
      matchOptionsOverride?: EvalMatchOptions;
      caseIds?: string[];
    },
  ) => void | Promise<unknown>;
  onReplayRun?: (suite: EvalSuite, run: EvalSuiteRunListItem) => void;
  /**
   * One id, or every in-progress id of a launch — the run page and the suite
   * page cancel a whole client-model fan-out in one click.
   */
  onCancelRun: (runId: string | readonly string[]) => void;
  onDelete: (
    suite: EvalSuite,
    options?: { hasUnsavedEdits?: boolean },
  ) => void;
  onDeleteRun: (runId: string) => void;
  onDirectDeleteRun: (runId: string) => Promise<void>;
  connectedServerNames: Set<string>;
  rerunningSuiteId: string | null;
  replayingRunId?: string | null;
  cancellingRunId: string | null;
  deletingSuiteId: string | null;
  deletingRunId: string | null;
  availableModels: any[];
  /** The organization requires its own provider keys for AI features. */
  requireOrgKeys?: boolean;
  orgDefaultReady?: boolean;
  /**
   * Opens the organization's AI providers, for a viewer who may manage them
   * while the organization requires its own keys (see `useAvailableModels`).
   */
  onManageOrgProviders?: () => void;
  /**
   * The same from a model search with no match, under any key policy, or
   * `null` when the organization offers this viewer none.
   */
  onAddProvider: (() => void) | null;
  route: EvalRoute;
  userMap?: Map<string, { name: string; imageUrl?: string }>;
  projectId?: string | null;
  /** Active org, for the backend-gated GitHub Checks section. Absent ⇒ hidden. */
  organizationId?: string | null;
  navigation: SuiteNavigation;
  onSetupCi?: () => void;
  onCreateTestCase?: () => void;
  onDescribeTestCase?: () => void;
  onRecordTestCase?: () => void;
  onGenerateTestCases?: (refinement?: string) => Promise<void> | void;
  canGenerateTestCases?: boolean;
  generateTestCasesDisabledReason?: string;
  evalRunsDisabledReason?: string | null;
  isGeneratingTestCases?: boolean;
  /** When true, the case list lives in a parent sidebar; omit the duplicate cases table on suite overview. */
  caseListInSidebar?: boolean;
  /** When set with onRunDetailSortByChange, controls iteration sort (e.g. CI Runs parent sidebar). */
  runDetailSortByOverride?: "model" | "test" | "result";
  onRunDetailSortByChange?: (sort: "model" | "test" | "result") => void;
  /** When true, hide the iteration list in run detail (shown in a parent sidebar instead). */
  omitRunIterationList?: boolean;
  /**
   * Whether this caller's ROLE may delete the suite. `suite.delete` is not a
   * CI-locked action, so this is the whole answer for most surfaces; see the
   * note above `canDeleteSuite` inside for why.
   */
  canDeleteSuite: boolean;
  /** Whether the run selection + batch delete surface is shown at all. */
  canDeleteRuns?: boolean;
  /**
   * Per ROW, because deleting a run takes the project manage tier OR
   * authorship of that run. Omitted means every listed run may be deleted.
   */
  canDeleteRun?: (run: EvalSuiteRunListItem) => boolean;
  /** When true, hide suite editing and other destructive controls (e.g. desktop CI). */
  readOnlyConfig?: boolean;
  /**
   * Lock this suite's configuration for a reason of the CALLER's own.
   *
   * NOT the way CI ownership gets in — that is read from the `suite` row here,
   * so no caller has to remember it (`CiEvalsTab` did not, and the CI Runs tab
   * went unlocked until the capability query resolved). This is OR-ed on top,
   * for a caller that knows something this component cannot see.
   *
   * The suite's configuration lives in a repository (a committed suite file, or
   * SDK ingest), so the app refuses to edit it — see `isCiOwnedSuite`.
   *
   * DELIBERATELY NOT `readOnlyConfig`. That prop also hides Run, because it
   * means "this surface does not offer suite controls" (desktop CI). This one
   * means "this suite refuses edits", and running it is exactly what stays —
   * merging the two would take Run away from every CI-owned suite, which is the
   * thing the lock exists to keep working.
   *
   * The backend refuses these writes itself; this only decides whether a
   * control is offered, so a client that races an ownership change still meets
   * a clean refusal at the mutation.
   */
  configLocked?: boolean;
  /**
   * Take an editable copy of this suite. Rendered only when
   * {@link configLocked} — a suite the app refuses to edit needs a way
   * forward, and `duplicateTestSuite` produces one that is app-owned
   * (`source: 'ui'`, no declared id).
   */
  onDuplicateSuite?: () => void;
  /** When true, suppress suite-level run/replay entry points in shared chrome. */
  hideRunActions?: boolean;
  casesSidebarHidden?: boolean;
  onShowCasesSidebar?: () => void;
  /** When true, hide {@link SuiteHeader} on run detail (e.g. CI where breadcrumbs + sidebar carry context). */
  omitSuiteHeader?: boolean;
  /**
   * Evaluate (New) only: render {@link SuiteDetailOverview} — identity, run
   * history, cases — instead of the unified dashboard on suite overview, and
   * {@link EvaluateRunPage} instead of the SuiteResultsSplit rail on run
   * detail.
   *
   * Only `EvaluateTab` enables this layout. Other callers retain the shared
   * dashboard layout until their component trees are retired.
   */
  suiteDetailOverview?: boolean;
  /**
   * Evaluate (New) only: read and render D9's canonical run decision summary
   * on run detail and on the suite's run history.
   *
   * OFF by default, and the default is what keeps `/evals` byte-identical:
   * with this false nothing here subscribes, so a non-Evaluate mount issues
   * exactly zero decision-summary requests. Only `EvaluateTab` passes it.
   */
  evaluateDecisionSummary?: boolean;
  /**
   * Evaluate (New) only: author cases with the simple case editor
   * (`components/evaluate/simple-case/`) — the three-question form, the
   * per-trial chain and route rollup on quick runs, and the
   * Generate / Record / Write empty state.
   *
   * OFF by default, which is what keeps `/evals` byte-identical: with this
   * false the case editor renders the flat step list exactly as it does
   * today. Only `EvaluateTab` passes it.
   */
  evaluateCaseEditor?: boolean;
  /**
   * Evaluate (New) only: a trash button in the Suite settings header that
   * opens the shared delete dialog. OFF by default so `/evals` keeps its
   * header as it is. Only `EvaluateTab` passes it.
   */
  evaluateSettingsDelete?: boolean;
  /** Passed through to {@link SuiteDetailOverview}; see its prop doc. */
  onGeneratingChange?: (
    state: { exit: () => void; label?: string } | null,
  ) => void;
  /** Breadcrumbs for an open run result page; see {@link RunResultPage}. */
  onResultCrumbsChange?: (crumbs: RunResultCrumbs | null) => void;
  /** Playground run detail: show edit affordance on every row that has a test case id. */
  alwaysShowEditIterationRows?: boolean;
  /** Override default test edit navigation (e.g. playground hash navigation). */
  onEditTestCase?: (testCaseId: string) => void;
  /** Playground: batch delete test cases from the cases table (no runs UI). */
  onDeleteTestCasesBatch?: (testCaseIds: string[]) => Promise<void>;
  /** Per-case run from the cases overview table (Explore / CI). */
  onRunTestCase?: (
    testCase: EvalCase,
    opts?: { iterationOverride?: number },
  ) => void;
  runningTestCaseId?: string | null;
  onContinueInChat?: (handoff: Omit<EvalChatHandoff, "id">) => void;
  projectServers?: RemoteServer[];
  /** When true, this is rendering the direct-guest eval playground flow. */
  isDirectGuest?: boolean;
  /** Playground: connect suite MCP servers before compare run (same as per-case run). */
  ensureServersReady?: (
    serverNames: string[],
  ) => Promise<EnsureServersReadyResult>;
}) {
  const selectedRunId = route.type === "run-detail" ? route.runId : null;
  const selectedRunState = useSelectedRun(suite._id, selectedRunId);
  const selectedRunDetails = selectedRunState.run;
  const {
    runs: groupRuns,
    loadGroup,
    groupStatus,
  } = useRunGroupSummaries(suite._id, listedRuns);
  const runs = useMemo(() => {
    if (route.type !== "run-detail") return listedRuns;
    // An authorized round has its own detail, not ordinary suite peers.
    if (selectedRunDetails?.experimentOrigin !== undefined) return [];
    const peers = groupRuns.filter(
      (run) =>
        run.experimentOrigin === undefined && run._id !== selectedRunDetails?._id,
    );
    return selectedRunDetails ? [selectedRunDetails, ...peers] : peers;
  }, [route.type, listedRuns, groupRuns, selectedRunDetails]);
  const appState = useSharedAppState();
  // Derive view state from route
  //
  // `isEditMode` is whether the settings SHEET renders, and it deliberately
  // does NOT include the CI lock — see the long note further down. It is
  // computed here, ahead of the lock, because the capabilities query below is
  // scoped to it and the lock reads that query's answer.
  const isEditMode = route.type === "suite-edit" && !readOnlyConfig;

  // WHAT THE SUITE IS, asked twice, and both answers count.
  //
  // Re-asked on the suite's revision number: a save that changes what someone
  // may do next (upgrading the verdict policy) should change the rows, not
  // leave them describing the suite as it was when the page loaded.
  // ALWAYS the suite, never `isEditMode ? … : null`.
  //
  // Scoping this to edit mode is what the settings sheet needed when it was the
  // only reader. It is not what the LOCK needs. `configLocked` below is meant to
  // be two sources OR-ed, and on every surface but the settings sheet the second
  // one answered `unavailable` — so the case-authoring callbacks fell back to
  // the suite row alone, on exactly the surface where Add case and Generate
  // render. A capability that cannot be read where it is needed is not a second
  // source; it is a comment claiming there is one.
  //
  // The cost is one `getSuiteCapabilities` read per suite view. It is a
  // one-shot query keyed on the suite and its revision, not a subscription.
  const { state: capabilitiesState, capabilities } = useSuiteCapabilities(
    suite._id,
    suite.revisionNumber ?? "none",
  );
  // The ONE rule every row below shares: when capabilities could not be read,
  // behave exactly as the page did before they existed. Capabilities make a
  // page more honest; they must never make it less usable than the page that
  // had none.
  const capabilitiesReady = capabilitiesState === "ready" && capabilities;
  const codeGradingGates = useCodeGradingGates(
    capabilitiesReady ? capabilities : null,
  );

  // IS THIS SUITE CI'S? — asked of two sources, and answered once.
  //
  // OR-ed, because they fail in opposite directions. The SUITE ROW is complete
  // — `declaredSuiteId` and `source` both live on it — and answers before any
  // query resolves, which is why it cannot simply be replaced.
  // `getSuiteCapabilities.ownership` is the backend's own answer, from the same
  // predicate that will refuse the write, and it is the one that stays right if
  // the cached row is stale. Neither alone; a lock that disagrees with the
  // server is the bug this whole change exists to remove.
  //
  // THE ROW IS READ HERE, not taken from the caller. It used to arrive only as
  // `configLocked`, and `CiEvalsTab` never passed it — so on the CI Runs tab,
  // the surface most likely to be SHOWING a CI-owned suite, the row half was
  // simply absent and the lock was whatever the capability query had gotten
  // around to answering. Until it resolved, the suite was fully editable.
  //
  // Deriving it from the `suite` this component already holds is the same
  // instrument as the withheld callbacks below, applied one level up: a caller
  // cannot forget to pass what it never had to pass. `configLockedProp` stays
  // as a way to lock a suite for reasons of the CALLER's own, which is a
  // different question from whether CI owns it.
  //
  // It SHADOWS the prop rather than sitting beside it, so there is exactly one
  // answer in this component. Beside it, the two disagreed in a way nobody
  // would have predicted from reading either line: the settings column locked
  // on the combined answer while the case callbacks, the pass-downs and the
  // CI-owned notice all still read the row — a suite the backend calls CI's
  // would grey out its settings, offer Add case anyway, and explain nothing.
  //
  // No cycle: `isEditMode` above is derived from the route and `readOnlyConfig`
  // only, so it never reads this.
  const configLocked =
    configLockedProp ||
    isCiOwnedSuite(suite) ||
    (capabilitiesReady && capabilities.ownership?.ciOwned === true);

  // Every EDITING gate reads this, not `readOnlyConfig`: a CI-owned suite is
  // read-only in exactly the same way, but keeps its Run controls.
  const editingDisabled = readOnlyConfig || configLocked;
  // Back from a server's sign-in started in Import test cases: reopen it.
  const [importReturn, setImportReturn] = useState(() =>
    readImportDialogResume(suite._id),
  );
  const [importOpen, setImportOpen] = useState(() => importReturn !== null);
  // This view stays mounted when the route moves to another suite, so a record
  // read for one suite must not reopen the dialog on the next.
  if (importReturn && importReturn.suiteId !== suite._id) {
    setImportReturn(null);
    setImportOpen(false);
  }
  const routeContext = useAppRouteContext() as
    | ReturnType<typeof useAppRouteContext>
    | undefined;
  const previewOrigin = useVerifiedPreviewResultOrigin({ projectId, suite, experimentsAvailable: true });
  const navigatePreview = useAppNavigate();
  const openResult = useResultNavigation(suite._id, previewOrigin, navigation);

  // ── CASE AUTHORING, WITHHELD RATHER THAN GATED ────────────────────────────
  //
  // `case.create`, `case.edit` and `case.delete` are all in the platform's
  // locked set, so on a CI-owned suite every one of these ends in a `409`
  // after the click. The affordance is the bug, not the refusal.
  //
  // Withheld at the top rather than gated at each render site, for the same
  // reason the settings column is one `fieldset[disabled]` rather than thirty
  // `disabled` props: these callbacks reach the header, the dashboard, the
  // folded dashboard, the sidebar case list and the run page — five call sites
  // today, and the sixth is the one somebody forgets. Every consumer already
  // hides its control when the prop is absent, because a surface that cannot
  // author cases is not a new state for any of them.
  //
  // `onDuplicateSuite` is deliberately NOT in here: duplicating is the way out
  // of the lock, and it writes a new suite rather than this one.
  //
  // DELETE IS NOT ONE OF THEM, and the asymmetry is the point. Case authoring
  // is withheld above because it would edit what the CI-owned suite IS, and
  // the next sync would undo it. Deleting edits nothing: it says what this
  // workspace keeps, and the next sync or SDK report creates the suite again.
  //
  // It was gated on `configLocked` here, and the backend refused it to match.
  // Together they left the one case with no way out: `onDuplicateSuite` gives
  // an editable copy but leaves the original, so a suite orphaned by a renamed
  // `suiteName` could not be removed from any surface at all (issue #5381).
  // `suite.delete` is no longer in the backend's CI-locked set, so the prop's
  // ROLE answer (`canDeleteArtifact` over the suite's author) is the whole
  // answer again.
  const canDeleteSuite = canDeleteSuiteProp;
  const onCreateTestCase = configLocked ? undefined : onCreateTestCaseProp;
  const onRecordTestCase = configLocked ? undefined : onRecordTestCaseProp;
  const onGenerateTestCases = configLocked
    ? undefined
    : onGenerateTestCasesProp;
  const onDeleteTestCasesBatch = configLocked
    ? undefined
    : onDeleteTestCasesBatchProp;
  // WHY `isEditMode` ABOVE DOES NOT INCLUDE THE LOCK.
  //
  // A CI-owned suite's settings are its documentation: they are exactly what a
  // person needs to read to understand what CI is running, and the sheet is the
  // only surface that shows them. Folding the lock in here made the whole sheet
  // unreachable while the Settings control still navigated to `suite-edit` — the
  // URL changed and nothing appeared. `readOnlyConfig` is different: it means
  // this surface offers no suite settings at all (desktop CI), so it still
  // closes the sheet.
  //
  // What the lock does instead is make the sheet a VIEWER: `editingDisabled`
  // hides the commit bar and `settingsLockedReason` disables every control
  // inside, so nothing there can be typed into and then silently dropped.
  const selectedTestId =
    route.type === "test-detail" || route.type === "test-edit"
      ? route.testId
      : null;
  const viewMode =
    route.type === "run-detail"
      ? "run-detail"
      : route.type === "test-detail"
        ? evaluateCaseEditor
          ? "test-edit"
          : "test-detail"
        : route.type === "test-edit" && (!editingDisabled || evaluateCaseEditor)
          ? "test-edit"
          : route.type === "test-edit"
            ? "test-detail"
            : "overview";
  // Evaluate's saved case: steps editor with the flag on; waits while it loads.
  // Direct guests keep today's editor, which has their inline runner.
  const stepsEditorFlag = useTestCaseStepsEditorEnabled();
  const stepsEditorRoute =
    evaluateCaseEditor &&
    !isDirectGuest &&
    viewMode === "test-edit" &&
    opensInStepsEditor(route) &&
    stepsEditorFlag !== false;
  const showStepsEditor = stepsEditorRoute && stepsEditorFlag === true;
  const runsViewMode: SuiteOverviewView =
    route.type === "suite-overview" && route.view === "test-cases"
      ? "test-cases"
      : route.type === "suite-overview" && route.view === "cross-host"
        ? "cross-host"
        : "runs";

  // Local state that's not in the URL
  const [runDetailSortBy, setRunDetailSortBy] = useState<
    "model" | "test" | "result"
  >("model");
  /**
   * Transient per-run iteration count (1-10) applied to Run-all-cases and
   * per-case quick runs triggered from this suite view. Defaults to
   * `undefined` (Auto) so the per-case persisted `EvalCase.runs` is honored
   * until the user picks an explicit value. Never written back to
   * persistence. Server enforces an absolute cap above 10.
   */
  const [iterationOverride, setIterationOverride] = useState<
    number | undefined
  >(undefined);

  const onRerunWithOverride = useCallback(
    (
      s: EvalSuite,
      opts?: CaseRunLaunchOptions & {
        matchOptionsOverride?: EvalMatchOptions;
        caseIds?: string[];
      },
    ) => onRerun(s, opts),
    [onRerun],
  );

  /**
   * "Run test" on one case: a SUITE run narrowed to it.
   *
   * Not a quick run, and the difference is the whole point. Every judge
   * surface is keyed by `suiteRunId` — the request mutation, the `autoRun`
   * trigger, the verdict store and the client reader — and a quick run has
   * none, so a quick run can never answer "did it accomplish the goal?".
   */
  const onRunCase = useCallback(
    async (
      caseId: string,
      opts?: CaseRunLaunchOptions,
    ) => {
      const { suiteOverride, ...options } = opts ?? {};
      await onRerunWithOverride(suiteOverride ?? suite, {
        ...options,
        caseIds: [caseId],
      });
    },
    [onRerunWithOverride, suite],
  );

  const onRunTestCaseWithOverride = useMemo<
    ((testCase: EvalCase) => void) | undefined
  >(
    () =>
      onRunTestCase
        ? (testCase: EvalCase) => onRunTestCase(testCase, { iterationOverride })
        : undefined,
    [onRunTestCase, iterationOverride],
  );
  const effectiveRunDetailSortBy = runDetailSortByOverride ?? runDetailSortBy;
  const effectiveRunDetailSortChange =
    onRunDetailSortByChange ?? setRunDetailSortBy;
  // ── The settings draft (S1) ─────────────────────────────────────────────
  //
  // One piece of state for every drafted setting, replacing the per-control
  // local state each writer used to keep. The controls still fire on every
  // keystroke — `ChecksSection` inserts a blank template on `Add check` — but
  // now those keystrokes land in a draft that is saved deliberately rather
  // than in a debounce racing its own previous write.
  const [draft, dispatchDraft] = useReducer(
    suiteSettingsReducer,
    suite,
    // Lazy: this ran on every render and threw the result away, and it is not
    // free — it rebuilds the whole settings envelope for a suite document that
    // changes identity on every run-progress tick.
    (initial) =>
      initSuiteSettingsDraft({
        suiteId: initial._id,
        values: readSuiteSettingsValues(initial),
      }),
  );
  const { commit, isCommitting } = useSuiteSettingsCommit();
  const draftDefaultPredicates = draft.current.defaultPredicates;
  const setDraftDefaultPredicates = useCallback(
    // Both forms, matching the `useState` setter this replaced — `AddCheckMenu`
    // passes an updater, and the reducer resolves it against the authoritative
    // draft rather than whatever this render closed over.
    (next: Predicate[] | ((previous: Predicate[]) => Predicate[])) =>
      dispatchDraft({ type: "edit", key: "defaultPredicates", value: next }),
    [],
  );
  const suiteScenarioMigrationCount = useMemo(
    () =>
      splitPredicatesForMigration(draftDefaultPredicates).scenarioAsserts
        .length,
    [draftDefaultPredicates],
  );
  const defaultMinimumPassRate =
    draft.current.defaultPassCriteria?.minimumPassRate ??
    DEFAULT_SUITE_WIDE_THRESHOLD_PERCENT;
  const draftChanges = useMemo(() => describeDraft(draft), [draft]);
  // Memoized with the changes: `canCommit` re-runs `dirtyKeys` (a stringify per
  // key) and a zod parse over every default check, and this component re-renders
  // on every run-progress tick of every suite in the project.
  const draftCanCommit = useMemo(
    // A half-written rubric is refused HERE rather than by the backend, for the
    // same reason a half-written check is: the save is one batched mutation, so
    // a rubric the platform rejects takes the settings beside it down with it.
    () =>
      canCommit(draft, areAllChecksValid) &&
      isRubricValid(draft.current.judgeRubric) &&
      areRubricChecksValid(draft.current.judgeConfig?.rubricChecks),
    [draft],
  );
  const hasUnsavedSettings = draftChanges.length > 0;
  // A save that lands while this suite is being deleted writes to a suite that
  // is about to be gone, so saving waits for the delete to settle.
  const deletingThisSuite = deletingSuiteId === suite._id;
  const dirtySettingKeys = useMemo(() => new Set(dirtyKeys(draft)), [draft]);
  const rowIsDirty = useCallback(
    (key: EvalSuiteSettingKey) =>
      (ROW_DRAFT_KEYS[key] ?? []).some((draftKey) =>
        dirtySettingKeys.has(draftKey),
      ),
    [dirtySettingKeys],
  );
  const rowIsConflict = useCallback(
    (key: EvalSuiteSettingKey) =>
      (ROW_DRAFT_KEYS[key] ?? []).some((draftKey) =>
        draft.conflicts.includes(draftKey),
      ),
    [draft.conflicts],
  );
  const nameRowError =
    draft.current.name.trim().length === 0
      ? {
          message: "Name is required",
          focusSelector: 'input[aria-label="Suite name"]',
        }
      : undefined;
  const passOrFailRowError = !isRubricValid(draft.current.judgeRubric)
    ? { message: "A criterion is missing a label" }
    : !areAllChecksValid(draftDefaultPredicates)
      ? { message: "An assertion is incomplete" }
      : !areRubricChecksValid(draft.current.judgeConfig?.rubricChecks)
        ? { message: "A rubric-check question is incomplete" }
        : undefined;
  // Which criterion SCOPE the sheet is editing, and therefore which field and
  // which units each grading row shows. Read from the DRAFT rather than the
  // suite so the rows follow a scope change the moment it is drafted; this
  // sheet no longer offers one, but a scope arriving from the API
  // still has to be reflected rather than leaving the page
  // describing a suite nobody has.
  const isVerdictPolicyV2 = draft.current.verdictPolicyVersion === 2;
  const scheduledEvalsEnabled = useScheduledEvalsEnabled();
  const { capable: composeCapable } = useEvalComposeCapable(projectId);
  // Whether the backend carries an environment suite's settings onto its
  // environments (`environmentSettings`) instead of a legacy suite field.
  const environmentCapabilities = useEnvironmentCapabilities(projectId);
  const settingsScrollRef = useRef<HTMLDivElement>(null);
  // Discarding is what the person just agreed to when they confirmed the
  // prompt. Without it the draft outlives the sheet: the guard re-prompts on
  // every later navigation, ⌘S saves from the run list, and
  // the edits they were told they were leaving behind are still there.
  const settingsTabs = useSuiteSettingsTabs({
    enabled: isEditMode,
    route,
    suiteId: suite._id,
    toSuiteEdit: navigation.toSuiteEdit,
    hasUnsavedChanges: hasUnsavedSettings,
    isCommitting,
    onDiscard: () => dispatchDraft({ type: "discard" }),
  });
  useUnsavedChangesGuard(
    // Evaluate's settings delete: the navigation to the list after it must
    // not ask about edits to a suite that is gone. Other mounts keep the guard.
    hasUnsavedSettings && !(evaluateSettingsDelete && deletingThisSuite),
    () => dispatchDraft({ type: "discard" }),
    undefined,
    isCommitting,
    settingsTabs.isSamePage,
  );

  // The suite moved under us. An untouched row simply refreshes; a row the
  // person has edited AND someone else changed is marked rather than merged,
  // because that is the one case an automatic answer would get wrong for one
  // of the two people involved. A different suite id resets the draft outright
  // — see the reducer.
  const liveSettingsKey = useMemo(
    () => `${suite._id}:${JSON.stringify(readSuiteSettingsValues(suite))}`,
    [suite],
  );
  useEffect(() => {
    dispatchDraft({
      type: "rebase",
      suiteId: suite._id,
      live: readSuiteSettingsValues(suite),
    });
    // Keyed on the serialized live values so this fires when the SUITE moves,
    // not on every render that produces a new object identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveSettingsKey]);

  const handleCommitSettings = useCallback(async () => {
    if (!draftCanCommit || isCommitting || editingDisabled || deletingThisSuite)
      return;
    const runsEnvironments = Boolean(suite.environmentIds?.length);
    const imageBlock = environmentImageSaveBlock({
      runsEnvironments,
      dirtyKeys: dirtySettingKeys,
      capabilities: environmentCapabilities,
    });
    if (imageBlock) {
      toast.error(imageBlock);
      return;
    }
    const outcome = await commit({
      draft,
      suiteId: suite._id,
      // Keep the required gate-policy audit note without a blocking prompt.
      note: dirtySettingKeys.has("gatePolicy")
        ? `Updated suite settings: ${draftChanges
            .map((change) => change.label)
            .join(", ")}.`
        : undefined,
      expectedRevisionNumber: suite.revisionNumber,
      liveEnvironment: suite.environment,
      environmentSuite:
        runsEnvironments &&
        environmentCapabilities?.environmentSuiteSettings === true,
    });
    if (outcome.status === "saved") {
      // What the save actually WROTE: the normalized form of the keys it
      // carried, and the untouched keys exactly as they were. `toUpdateArgs`
      // trims a dirty name, so rebasing onto the raw draft would leave the
      // person looking at their own whitespace — and normalizing a name this
      // save never sent would make the draft disagree with the database.
      //
      // `retained` keeps the keys a legacy deployment could not carry dirty,
      // so the toast's promise that they are still there to save holds.
      // `suiteId` is the save's OWN suite, so a mutation that resolves after
      // the person navigated cannot land on the suite they moved to.
      dispatchDraft({
        type: "commitSucceeded",
        suiteId: suite._id,
        live: committedSuiteSettingsValues(draft),
        retained: outcome.droppedKeys,
      });
    } else if (outcome.status === "conflict") {
      // The draft SURVIVES. Throwing away someone's edits because a
      // colleague saved first is the outcome the precondition exists to
      // prevent, not one to implement on its refusal.
      toast.error(
        "This suite changed since you opened it. Your edits are still here. Review them against the new values and save again.",
      );
      // No rebase here on purpose. `suite` is still the document we already
      // had — the one the server just told us is stale — so rebasing onto it
      // would compare the draft against the same values and mark nothing.
      // The subscription delivers the newer document a moment later, and the
      // rebase effect above does the real comparison then.
    }
  }, [
    commit,
    draft,
    suite,
    draftCanCommit,
    isCommitting,
    dirtySettingKeys,
    draftChanges,
    environmentCapabilities,
    deletingThisSuite,
  ]);

  // Save the same validated draft from the button or keyboard shortcut.
  useEffect(() => {
    if (!hasUnsavedSettings) return;
    const handler = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key !== "s") return;
      event.preventDefault();
      void handleCommitSettings();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [hasUnsavedSettings, handleCommitSettings]);

  // Description editor is hidden in the current pass — handlers and draft
  // state were removed; re-add together when the About section returns.
  const [exportState, setExportState] = useState<{
    scope: "suite" | "test-case";
    cases: EvalExportCaseInput[];
  } | null>(null);
  const [tracesExportOpen, setTracesExportOpen] = useState(false);
  const [shareRunId, setShareRunId] = useState<string | null>(null);
  const shareReportTrigger = useRef<HTMLButtonElement | null>(null);
  const unifiedShareEvals =
    useFeatureFlagEnabled("unified-share-evals") === true;
  const onShareReport =
    unifiedShareEvals &&
    (selectedRunDetails?.status === "completed" ||
      selectedRunDetails?.status === "failed" ||
      selectedRunDetails?.status === "timed_out")
      ? (trigger: HTMLButtonElement | null = null) => {
          shareReportTrigger.current = trigger;
          setShareRunId(selectedRunDetails._id);
        }
      : undefined;

  const convex = useConvex();
  const replaySummaryRun = useCallback(
    (run: EvalSuiteRunListItem) => onReplayRun?.(suite, run),
    [onReplayRun, suite],
  );
  useEffect(() => {
    if (selectedRunDetails?.runGroupId)
      void loadGroup(selectedRunDetails.runGroupId).catch(() =>
        toast.error("Could not load the complete run group"),
      );
  }, [loadGroup, selectedRunDetails?._id, selectedRunDetails?.runGroupId]);

  const previousCompletedRunForSelectedRun = useMemo(() => {
    if (!selectedRunDetails || selectedRunDetails.status !== "completed") {
      return null;
    }
    const earlierCompletedRuns = runs
      .filter(
        (run) =>
          run._id !== selectedRunDetails._id &&
          run.status === "completed" &&
          // A subset rerun is never a baseline: it measured only what failed.
          !isSubsetRerunRun(run) &&
          (!suiteDetailOverview ||
            (run.namedHostId === selectedRunDetails.namedHostId &&
              sameRunTarget(run, selectedRunDetails) &&
              (!selectedRunDetails.runGroupId ||
                run.runGroupId !== selectedRunDetails.runGroupId))) &&
          compareRunsBySequence(run, selectedRunDetails) < 0,
      )
      .sort((a, b) => compareRunsBySequence(b, a));
    return earlierCompletedRuns[0] ?? null;
  }, [runs, selectedRunDetails, suiteDetailOverview]);

  // Evaluate (`metricsByRun` given) never holds the whole suite's rows. The
  // open run's launch, the launch before it (hero deltas), an explicit compare
  // base, and the open case are each read on their own, one run or one case at
  // a time. The legacy surfaces keep reading the suite-wide list they pass in.
  const perRunMode = metricsByRun !== undefined;
  const detailRunIds = useMemo(
    () =>
      perRunMode && selectedRunDetails
        ? runPageRunIds(
            selectedRunDetails,
            runs,
            previousCompletedRunForSelectedRun?._id ?? null,
          )
        : [],
    [perRunMode, selectedRunDetails, runs, previousCompletedRunForSelectedRun],
  );
  const detailRows = useRunsIterations(detailRunIds, perRunMode);
  // A result page can name a sibling column, so it waits for the launch's
  // full membership; an unknown sibling is a failed read, not a missing result.
  const launchGroupId = selectedRunDetails?.runGroupId;
  const launchGroupStatus = launchGroupId
    ? groupStatus(launchGroupId)
    : "ready";
  const resultPageFailedRunIds = useMemo(
    () =>
      launchGroupStatus === "failed" && selectedRunDetails
        ? new Set(detailRows.failedRunIds).add(selectedRunDetails._id)
        : detailRows.failedRunIds,
    [launchGroupStatus, selectedRunDetails, detailRows.failedRunIds],
  );
  // A draft case has no row yet, so it has no history to read — and its
  // `draft:` id would fail the query's `v.id("testCase")` check.
  const historyTestCaseId =
    !stepsEditorRoute &&
    perRunMode &&
    selectedTestId &&
    !isDraftTestCaseId(selectedTestId)
      ? selectedTestId
      : null;
  const caseRows = useQuery(
    "testSuites:listTestIterations" as any,
    historyTestCaseId
      ? ({ testCaseId: historyTestCaseId, limit: CASE_HISTORY_LIMIT } as any)
      : "skip",
  ) as EvalIteration[] | undefined;
  // Everything below reads these two names. In per-run mode they hold only
  // the rows this view has loaded, which is all a run page needs.
  const iterations = perRunMode ? NO_ITERATIONS : legacyIterations;
  const allIterations = perRunMode
    ? detailRows.iterations
    : legacyAllIterations;
  const caseIterations = perRunMode
    ? (caseRows ?? NO_ITERATIONS)
    : legacyAllIterations;
  // A page whose rows are still on their way shows a loader, never an empty
  // result: "no trials" and "not loaded yet" are different answers.
  const runRowsPending =
    perRunMode &&
    selectedRunDetails != null &&
    !detailRows.byRun.has(selectedRunDetails._id) &&
    !detailRows.failedRunIds.has(selectedRunDetails._id);
  const caseRowsPending = historyTestCaseId !== null && caseRows === undefined;

  // chatSessionIds for the currently-selected run (unified-trace iterations
  // only; legacy `blob`-only iterations have no chatSessions row to export).
  const runChatSessionIds = useMemo(() => {
    const selected = runs.find((run) => run._id === selectedRunId);
    const ids = new Set(
      selected && suiteDetailOverview
        ? launchRuns(selected, runs).map((run) => run._id)
        : [selectedRunId],
    );
    return allIterations
      .filter((it) => ids.has(it.suiteRunId ?? null) && it.chatSessionId)
      .map((it) => it.chatSessionId as string);
  }, [allIterations, selectedRunId, runs, suiteDetailOverview]);

  const updateSuite = useMutation("testSuites:updateTestSuite" as any);
  const { isAuthenticated } = useConvexAuth();
  // Reproducible-evals image picker.
  //
  // The row keeps its ORIGINAL flag gate as an additional condition, so a
  // deployment whose capabilities read fails behaves exactly as it did before.
  // What changes is what happens when capabilities ARE readable and say no: the
  // row renders disabled with the reason instead of disappearing.
  //
  // ONE condition decides both whether the row renders and whether its images
  // are fetched. They used to be written separately — visibility here, the
  // fetch gated on the client flag alone — so a deployment whose capabilities
  // say images ARE available, seen by a client whose flag is off, rendered
  // an ENABLED select whose only option was "None (default image)". A control
  // that offers nothing is the failure this file is being repaired for.
  const sandboxImagesEnabled = useSandboxImagesEnabled();
  const computerEnvironmentRowVisible = capabilitiesReady
    ? Boolean(projectId)
    : sandboxImagesEnabled && Boolean(projectId);
  const computerEnvironments = useSandboxImages(
    computerEnvironmentRowVisible ? projectId : null,
  );
  const ephemeralCloudAvailable = useEphemeralCloudAvailable();
  // Cloud-sandbox preflight, derived ONCE here — the parent owns every run
  // control (header Run all, run-detail rerun/replay, per-case play buttons
  // in both dashboards), so deriving any lower down leaves some of them
  // ungated. Folded into the same disabled-reason channel billing uses.
  // Ad-hoc rows INCLUDED, and not gated on the suite having attachments —
  // both because of what a model matrix is. Every cell it mints is an ad-hoc
  // row, and a compose-and-run launches without attaching at all, so the
  // narrower read returned a list with none of the environments the runs below
  // actually reference: the matrix could not tell two models on one client
  // apart, and the collision split never had two rows to compare.
  //
  // Widening is safe for `evalSuitePinsSandboxImage`, which looks up only the
  // ids the suite itself lists — a superset cannot make it read true.
  const projectEnvironments = useProjectEnvironments(projectId ?? null, {
    includeAdhoc: true,
  });
  const suitePinsSandboxImage = evalSuitePinsSandboxImage(
    suite,
    projectEnvironments ?? undefined,
  );
  // A LOOKUP feeding `hostNamesById` below — nothing here offers a client to
  // pick, so it opts into private scenario-backing clients. Naming and
  // offering are different questions: a run that already resolved against a
  // backing client should print that client's name rather than "unknown", and
  // withholding the name hides history instead of preventing anything.
  const { hosts: namableHosts } = useHostList({
    isAuthenticated,
    projectId: projectId ?? null,
    includePrivateBacking: true,
  });
  const sandboxPhaseRefusal = evalSandboxPhaseRefusal("suite", suite, {
    ephemeralCloudAvailable,
  });
  // What blocks every run, a replay included.
  const sharedRunBlockReason =
    evalRunsDisabledReasonProp ??
    (suitePinsSandboxImage && ephemeralCloudAvailable === false
      ? EVAL_SANDBOX_CLOUD_UNREACHABLE_MESSAGE
      : null);
  // The suite's own scripts and graders only block a new run. A replay runs the
  // run's frozen config, which its own button checks.
  const evalRunsDisabledReason =
    sharedRunBlockReason ?? sandboxPhaseRefusal?.message ?? null;
  // Out of credits, a run whose every model is a locked MCPJam one could only
  // be refused, so its buttons say so before the click. Each control asks
  // about the cases it launches: the suite for Run all, one case for its Run.
  // The editor asks about its own draft models.
  const outOfCreditsReason = useOutOfCreditsReason(organizationId);
  // An environment that inherits its client's model resolves the client's
  // saved selection, which the host list lacks. As on the run sheet, only
  // that selection tells an organization model from MCPJam's of the same id.
  const isUserReady = useDbUserReady();
  const environmentResolutions = useEnvironmentResolutions(
    projectId ?? "",
    suite.environmentIds ?? [],
    isAuthenticated && isUserReady && shouldQueryProjectId(projectId),
  );
  const preflightHosts = hostsForPreflight(
    namableHosts,
    environmentResolutions.hostModelSelections,
  );
  const creditsReasonFor = useCallback(
    (runCases: readonly EvalCase[]) =>
      allModelsOutOfCredits(
        preflightTargets({
          suite,
          cases: runCases,
          environments: projectEnvironments ?? [],
          hosts: preflightHosts,
          environmentServerRefs: [],
        }).models,
        availableModels,
      )
        ? (outOfCreditsReason ?? OUT_OF_CREDITS_MODEL_REASON)
        : null,
    [suite, projectEnvironments, preflightHosts, availableModels, outOfCreditsReason],
  );
  const caseRunOutOfCreditsReason = useCallback(
    (testCase: EvalCase) => creditsReasonFor([testCase]),
    [creditsReasonFor],
  );
  const suiteRunsDisabledReason = useMemo(
    () => evalRunsDisabledReason ?? creditsReasonFor(cases),
    [evalRunsDisabledReason, creditsReasonFor, cases],
  );
  const replayDisabledReason = useMemo(
    () => sharedRunBlockReason ?? creditsReasonFor(cases),
    [sharedRunBlockReason, creditsReasonFor, cases],
  );

  // Use custom hooks for data calculations
  const legacySuiteData = useSuiteData(
    suite,
    cases,
    iterations,
    allIterations,
    runs,
    aggregate,
  );
  const metricsSuiteData = useSuiteDataFromMetrics(
    runs,
    metricsByRun ?? NO_METRICS,
  );
  const { runTrendData, modelStats } = perRunMode
    ? metricsSuiteData
    : legacySuiteData;

  const { caseGroupsForSelectedRun } = useRunDetailData(
    selectedRunId,
    allIterations,
    effectiveRunDetailSortBy,
  );

  const latestCompletedRun = useMemo(
    () =>
      sortRunsNewestFirst(runs).find(
        (run) => run.status === "completed" && !isSubsetRerunRun(run),
      ) ?? null,
    [runs],
  );
  const latestGroundednessRun = useSelectedRun(
    suite._id,
    isEditMode ? (latestCompletedRun?._id ?? null) : null,
  );
  const groundedness = useGroundedness(latestGroundednessRun.run);

  /**
   * Every trial's chain for the run currently open, keyed by iteration.
   *
   * ONE read for the whole run, shared by the rows beneath it — which is what
   * the run-scoped case table needs and what a cross-run table could not have
   * without a read per run. Gated on the same Evaluate opt-in and project id
   * as the decision card, so with either missing it issues no request.
   */
  const runTrialChains = useEvalRunIterationChains({
    projectId,
    run: selectedRunDetails,
    enabled: Boolean(evaluateDecisionSummary && projectId),
  });

  const selectedCompareBaseRunId =
    route.type === "run-detail" && selectedRunDetails?.experimentOrigin === undefined
      ? (route.compareToRunId ?? null)
      : null;
  // A pair URL can name a base outside the loaded history pages.
  const compareBase = useSelectedRun(suite._id, selectedCompareBaseRunId);

  // Resolve namedHostId → display name for any run-detail / list views
  // that want to surface which host a run was triggered against. The project
  // host list backs hosts the suite has no attachment for — an environment-
  // backed suite has none at all, yet its runs still stamp the environment's
  // resolved host.
  const hostNamesById = useMemo(
    () => buildHostNamesById(suite.hostAttachments, namableHosts),
    [suite.hostAttachments, namableHosts],
  );

  // The suite's OWN host config — what an attachment-less suite runs under.
  const canQuerySuiteHostConfig = useActorCanQuery();
  const { data: suiteOwnHostConfig } = useSoftQuery<HostConfigDtoV2 | null>(
    "hostConfigsV2:getSuiteConfig",
    canQuerySuiteHostConfig && suite._id ? { suiteId: suite._id } : "skip",
  );

  const { servers: factsProjectServers } = useProjectServers({
    isAuthenticated,
    projectId: projectId ?? null,
  });
  const { serverAttachments } = useProjectServerAttachments({
    isAuthenticated,
    projectId: projectId ?? null,
  });

  /**
   * The same two modes the environments row renders: attached environments when
   * this deployment composes cells, else the legacy host attachments. A target
   * that names a server GROUP knows its ids here; one that uses the client's
   * own servers cannot know them until the host config loads, so the panel
   * finishes that half.
   */
  const stageFactTargets = useMemo<StageFactsTarget[]>(() => {
    const attachmentById = new Map(
      (serverAttachments ?? []).map((row) => [row._id, row]),
    );
    // NOT gated on `composeCapable`: that capability decides whether this
    // deployment can EDIT client x model cells, not what a run fans out over.
    // A suite with attached environments runs one per environment either way —
    // `summarizeEnvironments` reads them the same way — so gating here reported
    // "no run target" for a suite that has several.
    if ((suite.environmentIds?.length ?? 0) > 0) {
      const rows = (suite.environmentIds ?? []).map((environmentId) => {
        const environment = projectEnvironments?.find(
          (row) => row.environmentId === environmentId,
        );
        return { environmentId, environment };
      });
      const labeled = disambiguateLabels(
        rows.map(({ environmentId, environment }) => ({
          environmentId,
          label: environment
            ? environmentLabel(environment, {
                hostName: (id) => hostNamesById.get(id) ?? undefined,
              })
            : environmentId,
        })),
      );
      return rows.map(({ environmentId, environment }, index) => {
        const attachment = environment?.serverAttachmentId
          ? attachmentById.get(environment.serverAttachmentId)
          : undefined;
        return {
          key: environmentId,
          label: labeled[index].label,
          hostId: environment?.hostId ?? "",
          environmentId,
          attachment: attachment
            ? { id: attachment._id, name: attachment.name }
            : null,
          servers: attachment
            ? { kind: "attachment" as const, ids: attachment.serverIds }
            : { kind: "host" as const, extraIds: [] },
        };
      });
    }
    // Legacy: a suite-level server attachment replaces every host's own picks
    // (see `EvalSuite.serverAttachmentId`), so it wins for all of them.
    const suiteAttachment = suite.serverAttachmentId
      ? attachmentById.get(suite.serverAttachmentId)
      : undefined;
    if ((suite.hostAttachments ?? []).length === 0) {
      // No environment and no attached client is still a RUN TARGET: the suite
      // executes under its own saved host config, falling back to the default
      // MCPJam client when it never wrote one (`loadSuiteHostConfig`). Saying
      // "no run target yet" here sent a reader to attach something the run does
      // not need. No `hostId`, because this config belongs to the suite rather
      // than to a client row there would be a page for.
      return suiteOwnHostConfig
        ? [
            {
              key: "suite-host",
              label: "This suite's own client",
              hostId: "",
              hostConfig: suiteOwnHostConfig,
              attachment: null,
              servers: { kind: "host" as const, extraIds: [] },
            },
          ]
        : [];
    }
    return (suite.hostAttachments ?? []).map((attachmentRow) => ({
      key: attachmentRow.namedHostId,
      label:
        hostNamesById.get(attachmentRow.namedHostId) ??
        attachmentRow.hostName ??
        attachmentRow.namedHostId,
      hostId: attachmentRow.namedHostId,
      attachment: suiteAttachment
        ? { id: suiteAttachment._id, name: suiteAttachment.name }
        : null,
      servers: suiteAttachment
        ? { kind: "attachment" as const, ids: suiteAttachment.serverIds }
        : {
            kind: "host" as const,
            extraIds: attachmentRow.enabledOptionalServerIds ?? [],
          },
    }));
  }, [
    suiteOwnHostConfig,
    suite.environmentIds,
    suite.hostAttachments,
    suite.serverAttachmentId,
    projectEnvironments,
    serverAttachments,
    hostNamesById,
  ]);

  const omitRunDetailIdentity = useMemo(() => {
    if (viewMode !== "run-detail" || !selectedRunDetails) {
      return false;
    }
    return shouldShowRunAccuracyHero({
      run: selectedRunDetails,
      iterations: caseGroupsForSelectedRun,
      runTrendData,
    });
  }, [viewMode, selectedRunDetails, caseGroupsForSelectedRun, runTrendData]);

  // Derive selectedIterationId from route
  const selectedIterationId =
    route.type === "run-detail" ? (route.iteration ?? null) : null;

  const selectedRunTestCaseId =
    route.type === "run-detail" ? (route.testCaseId ?? null) : null;
  // Old `?case=` and `?iteration=` links open their page once this is on.
  const resultPagesEnabled = useRunResultPagesEnabled();

  const handleSelectTestCase = (group: RunCaseGroup) => {
    if (route.type !== "run-detail" || !group.testCaseId) {
      return;
    }
    if (evaluateCaseEditor) {
      navigation.toTestEdit(route.suiteId, group.testCaseId);
      return;
    }
    openResult(route.suiteId, route.runId, undefined, {
      testCaseId: group.testCaseId,
    });
  };

  const handleBackToRunOverview = () => {
    if (route.type !== "run-detail") return;
    openResult(route.suiteId, route.runId, undefined, {
      insightsFocus: true,
    });
  };

  const iterationsForSelectedRunTestCase = useMemo(() => {
    if (!selectedRunId || !selectedRunTestCaseId) return [];
    return caseGroupsForSelectedRun.filter(
      (iteration) => iteration.testCaseId === selectedRunTestCaseId,
    );
  }, [selectedRunId, selectedRunTestCaseId, caseGroupsForSelectedRun]);

  const selectedRunTestCase = useMemo(() => {
    if (!selectedRunTestCaseId) return null;
    return (
      cases.find((testCase) => testCase._id === selectedRunTestCaseId) ?? null
    );
  }, [cases, selectedRunTestCaseId]);

  const handleSelectIteration = (iterationId: string) => {
    if (route.type !== "run-detail") {
      return;
    }
    const iter = caseGroupsForSelectedRun.find((i) => i._id === iterationId);
    if (editingDisabled && !evaluateCaseEditor) {
      openResult(route.suiteId, route.runId, iterationId, {
        testCaseId: selectedRunTestCaseId ?? iter?.testCaseId ?? undefined,
      });
      return;
    }
    if (iter?.testCaseId) {
      navigation.toTestEdit(route.suiteId, iter.testCaseId, {
        openCompare: true,
        iteration: iterationId,
      });
    } else {
      openResult(route.suiteId, route.runId, iterationId);
    }
  };

  // The debounced default-checks committer, the localStorage pass-criteria
  // mirror and the per-suite draft-reset effect all lived here. All three
  // were machinery for saving on every keystroke: a debounce that serialized
  // its own writes so an out-of-order response could not persist stale text,
  // and a local mirror so a value the server had not accepted yet survived a
  // reload. The draft makes them unnecessary — nothing is written until the
  // person says so, and `rebase` handles a suite that moves underneath.

  const handleUpdateHostAttachments = async (
    attachments: Array<{
      namedHostId: string;
      enabledOptionalServerIds: string[];
    }>,
  ) => {
    try {
      await updateSuite({
        suiteId: suite._id,
        hostAttachments: attachments,
      });
      toast.success(
        attachments.length === 0 ? "Clients cleared" : "Clients updated",
      );
    } catch (error) {
      toast.error(getBillingErrorMessage(error, "Failed to update clients"));
      console.error("Failed to update host attachments:", error);
      throw error;
    }
  };

  const handleServerAttachmentUpdate = async (serverAttachmentId: string) => {
    // Picker calls this synchronously inside onClick — don't rethrow,
    // or the unawaited promise becomes an unhandled rejection.
    try {
      await updateSuite({
        suiteId: suite._id,
        serverAttachmentId,
      });
      toast.success("Server group updated");
    } catch (error) {
      toast.error(
        getBillingErrorMessage(error, "Failed to update server group"),
      );
    }
  };

  const handleRunClick = (runId: string) => {
    openResult(suite._id, runId, undefined, {
      insightsFocus: true,
    });
  };

  // The suite's newest run, for the history panel's "Compare with run", and
  // the one before it as the compare base. Absent on a suite that has never
  // run, in which case the footer action is not offered rather than being
  // offered and doing nothing; a suite with a single run opens it uncompared.
  const handleCompareRuns = useCallback(
    (baseRunId: string, compareRunId: string) => {
      openResult(suite._id, compareRunId, undefined, {
        compareToRunId: baseRunId,
      });
    },
    [openResult, suite._id],
  );

  const handleBackToOverview = () => {
    navigation.toSuiteOverview(suite._id);
  };
  // A failed script's card leads back to its settings.
  const editScripts = editingDisabled
    ? undefined
    : () => navigation.toSuiteEdit(suite._id);
  const editJudge =
    !editingDisabled &&
    capabilitiesReady &&
    capabilities.permissions?.["suite.configure"] === true
      ? () => navigation.toSuiteEdit(suite._id, undefined, "evaluators")
      : undefined;

  // ── The three rows that used to vanish ─────────────────────────────────
  //
  // Each keeps its ORIGINAL gate as an additional condition, so a deployment
  // whose capabilities read fails behaves exactly as it did before this. What
  // changes is what happens when capabilities ARE readable and say no: the row
  // renders disabled with the reason instead of disappearing.
  //
  // CI OWNERSHIP IS CHECKED FIRST, ahead of every feature flag and every
  // permission. A role change cannot unlock these rows, so "you don't have
  // permission" would send the reader to ask for access they already hold.
  const ciOwnedReason = configLocked
    ? CI_OWNED_REASON_COPY
    : capabilitiesReady && capabilities.ownership?.ciOwned
      ? CI_OWNED_REASON_COPY
      : undefined;
  // `computerEnvironmentRowVisible` is declared beside the images it gates —
  // see the comment there for why the two share one condition.
  const computerEnvironmentDisabledReason =
    ciOwnedReason ??
    (!capabilitiesReady
      ? undefined
      : (featureDisabledReason(
          capabilities.features?.["sandbox-images"] ??
            capabilities.features?.computers,
        ) ??
        (capabilities.permissions?.["suite.configure"] === false
          ? PERMISSION_REASON_COPY
          : undefined))) ??
    (suiteImageSetting(suite).mixed
      ? "These environments pin different images. Change each one's image on the Environments page."
      : undefined);
  const subsectionOptions = useMemo(
    () => ({
      isVerdictPolicyV2,
      showComputerEnvironment: computerEnvironmentRowVisible,
      showSchedule: scheduledEvalsEnabled,
    }),
    [isVerdictPolicyV2, computerEnvironmentRowVisible, scheduledEvalsEnabled],
  );
  // Scope changes are API-only until an explicit operation ships in a follow-up.
  const openSetting = useCallback(
    (key: EvalSuiteSettingKey) => {
      if (key === "name") {
        settingsScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
      const group = VISIBLE_SUITE_SETTINGS_GROUPS.find((candidate) => {
        if ((candidate.rows as readonly string[]).includes(key)) return true;
        return candidate.rows.some((row) =>
          NESTED_SETTING_KEYS[row]?.includes(key),
        );
      });
      if (group) {
        const subsection = subsectionForSettingKey(
          key,
          group.id,
          subsectionOptions,
        );
        if (subsection) {
          requestAnimationFrame(() => {
            const root = settingsScrollRef.current;
            root
              ?.querySelector(subsectionScrollTarget(subsection))
              ?.scrollIntoView({ behavior: "smooth", block: "start" });
          });
        }
      }
    },
    [subsectionOptions],
  );

  const handleOpenSuiteExport = useCallback(async () => {
    try {
      const latest = sortRunsNewestFirst(runs)[0];
      const full =
        cases.length === 0 && latest
          ? ((await convex.query(
              "testSuites:getTestSuiteRun" as any,
              { runId: latest._id } as any,
            )) as EvalSuiteRun | null)
          : null;
      setExportState({
        scope: "suite",
        cases: pickSuiteExportCases(cases, full ? [full] : []),
      });
    } catch {
      toast.error("Could not load suite export");
    }
  }, [cases, runs, convex]);

  const handleOpenTestCaseExport = useCallback((testCase: EvalCase) => {
    setExportState({
      scope: "test-case",
      cases: [normalizeEvalCaseForExport(testCase)],
    });
  }, []);

  const handleOpenDraftExport = useCallback((draft: EvalExportDraftInput) => {
    setExportState({
      scope: "test-case",
      cases: [normalizeDraftEvalCaseForExport(draft)],
    });
  }, []);

  const isReplayingLatestRun = useMemo(
    () =>
      replayingRunId != null &&
      runs.some(
        (run) => run._id === replayingRunId && run.hasServerReplayConfig,
      ) &&
      runs
        .filter((run) => run.hasServerReplayConfig)
        .sort((a, b) => {
          const aTime = a.completedAt ?? a.createdAt ?? 0;
          const bTime = b.completedAt ?? b.createdAt ?? 0;
          return bTime - aTime;
        })[0]?._id === replayingRunId,
    [replayingRunId, runs],
  );

  const shouldReduceMotion = useReducedMotion();

  const contentKey = useMemo(() => {
    if (viewMode === "test-edit" && selectedTestId)
      return `test-edit-${selectedTestId}`;
    if (viewMode === "test-detail" && selectedTestId)
      return `test-detail-${selectedTestId}`;
    // Evaluate's Runs | Test cases tabs switch in place: a remount would drop
    // a Generate dialog opened from an empty suite.
    if (viewMode === "overview")
      return suiteDetailOverview ? "overview" : `overview-${runsViewMode}`;
    if (viewMode === "run-detail" && selectedRunId)
      return selectedCompareBaseRunId
        ? `run-diff-${selectedCompareBaseRunId}-${selectedRunId}`
        : `run-detail-${selectedRunId}-${selectedRunTestCaseId ?? "overview"}`;
    return "empty";
  }, [
    viewMode,
    selectedTestId,
    selectedRunId,
    selectedRunTestCaseId,
    selectedCompareBaseRunId,
    runsViewMode,
    suiteDetailOverview,
  ]);

  // Evaluate (New) suite overview uses the checkout-flow identity + run
  // history + cases layout. Run detail uses EvaluateRunPage (this run +
  // Compare), not the SuiteResultsSplit rail.
  //
  // `viewMode` falls through to "overview" for the suite-edit route, so edit
  // mode has to be excluded explicitly: SuiteHeader is the ONLY place the
  // edit-mode chrome lives (the name editor and Done). The environment
  // composer lives on the settings sheet, not the overview header.
  const showEvaluateSuiteDetail =
    suiteDetailOverview &&
    hideRunActions &&
    !caseListInSidebar &&
    !isEditMode &&
    viewMode === "overview";

  const pinnedJourneyResult = selectedRunDetails?.configSnapshot?.tests?.some(
    (test) => test.evalScenarioRevisionId,
  );
  const showEvaluateRunPage =
    (previewOrigin || pinnedJourneyResult || (suiteDetailOverview && hideRunActions && !caseListInSidebar)) &&
    !isEditMode &&
    viewMode === "run-detail" &&
    Boolean(selectedRunDetails) &&
    !selectedCompareBaseRunId &&
    !selectedRunTestCaseId;

  const showSuiteHeader =
    !showEvaluateSuiteDetail &&
    !showEvaluateRunPage &&
    (!omitSuiteHeader || viewMode !== "run-detail" || isEditMode);

  // The unified results split (run-group rail + scoped right pane) is the
  // default suite surface; the single-run detail folds into its right pane
  // wherever the dashboard renders (same guard as the overview SuiteDashboard
  // branch so the two surfaces switch together).
  const foldRunDetail =
    hideRunActions && !caseListInSidebar && !suiteDetailOverview;

  // Keep suite chrome (name, Run all, Generate) visible in run detail — run
  // identity belongs in the body. CI opts out via omitSuiteHeader.
  const headerViewMode =
    !omitSuiteHeader && viewMode === "run-detail" ? "overview" : viewMode;

  // The folded run view uses the SAME cross-host matrix as All-runs / a group,
  // scoped to this one run's host (one column), so the table is visually
  // identical across the three rail selections — only the column set + the
  // surrounding run chrome (KPIs, AI insights, judge) change. Legacy suites with
  // no host attachments fall through (`undefined`) to RunDetailView's built-in
  // per-iteration table — except an environment-backed run, which names its
  // resolved host on the run itself and so still yields a one-column matrix.
  const runMatrixPane =
    foldRunDetail &&
    selectedRunDetails &&
    ((suite.hostAttachments?.length ?? 0) >= 1 ||
      runEnvironmentRef(selectedRunDetails) !== null) ? (
      <CrossHostDashboard
        suite={
          selectedRunDetails.namedHostId
            ? {
                ...suite,
                hostAttachments: (suite.hostAttachments ?? []).filter(
                  (a) => a.namedHostId === selectedRunDetails.namedHostId,
                ),
              }
            : suite
        }
        cases={cases}
        runs={[selectedRunDetails]}
        allIterations={caseGroupsForSelectedRun}
        expanded
        onTestCaseClick={(testCaseId) =>
          navigation.toTestEdit(suite._id, testCaseId)
        }
        onCellOpen={(cell, _hostId, caseId) => {
          // A cell is one (case, host) result → open that iteration in the
          // standardized split editor (no `openCompare` → no legacy header).
          const iteration = cell.iterations[0];
          navigation.toTestEdit(
            suite._id,
            caseId,
            iteration ? { iteration: iteration._id } : undefined,
          );
        }}
        hostNamesById={hostNamesById}
        environments={projectEnvironments}
      />
    ) : undefined;

  // One factory so the overview branch and the folded-in run-detail branch
  // share the exact same SuiteDashboard prop wiring.
  const renderUnifiedDashboard = (
    extra: {
      selectedRunId?: string | null;
      runDetailPane?: React.ReactNode;
      onExitRun?: () => void;
    } = {},
  ) => (
    <SuiteDashboard
      suite={suite}
      cases={cases}
      allIterations={allIterations}
      runs={runs}
      runsLoading={runsLoading}
      runTrendData={runTrendData}
      modelStats={modelStats}
      onTestCaseClick={(testCaseId) =>
        navigation.toTestEdit(suite._id, testCaseId)
      }
      onOpenLastRun={(testCaseId, iterationId) =>
        navigation.toTestEdit(suite._id, testCaseId, {
          openCompare: true,
          iteration: iterationId,
        })
      }
      onOpenCaseIteration={(testCaseId, iterationId) =>
        // Standardized split editor (no legacy compare header) focused on this
        // iteration — `iteration` without `openCompare` keeps editorMode "config".
        navigation.toTestEdit(suite._id, testCaseId, {
          iteration: iterationId,
        })
      }
      onRunClick={handleRunClick}
      onDirectDeleteRun={onDirectDeleteRun}
      onRunTestCase={onRunTestCaseWithOverride}
      quickRunIterationOverride={iterationOverride}
      runningTestCaseId={runningTestCaseId}
      blockTestCaseRuns={Boolean(
        rerunningSuiteId || replayingRunId || evalRunsDisabledReason,
      )}
      runTestCaseDisabledReason={evalRunsDisabledReason}
      runTestCaseOutOfCreditsReason={caseRunOutOfCreditsReason}
      connectedServerNames={connectedServerNames}
      onDeleteTestCasesBatch={onDeleteTestCasesBatch}
      testCasesClickHint="Click a case row to open the test case. Click the last-run summary to jump straight to compare results for that run."
      userMap={userMap}
      onGenerateTestCases={onGenerateTestCases}
      canGenerateTestCases={canGenerateTestCases}
      generateTestCasesDisabledReason={generateTestCasesDisabledReason}
      isGeneratingTestCases={isGeneratingTestCases}
      onCreateTestCase={onCreateTestCase}
      onRecordTestCase={onRecordTestCase}
      simpleCaseEditor={evaluateCaseEditor}
      hostNamesById={hostNamesById}
      environments={projectEnvironments}
      {...extra}
    />
  );

  // The folded layout drops the SuiteHeader action row, so the run body is the
  // only place a stop control can live there. Every other surface already has
  // one — RunDetailPlaygroundActions in the header, or EvaluateRunPage.
  const runDetailView = selectedRunDetails ? (
    <RunDetailView
      onEditJudge={editJudge}
      selectedRunDetails={selectedRunDetails}
      caseGroupsForSelectedRun={caseGroupsForSelectedRun}
      onCancelRun={foldRunDetail ? onCancelRun : undefined}
      cancellingRunId={cancellingRunId}
      onExportTraces={projectId ? () => setTracesExportOpen(true) : undefined}
      projectShare={
        !showEvaluateRunPage && (
          <ProjectLinkShareButton
            target={{
              projectId: selectedRunDetails.projectId ?? projectId,
              resourceType: "eval run",
              resourceName: `${suite.name} · Run #${selectedRunDetails.runNumber}`,
              path: buildEvaluatePath({
                type: "run-detail",
                suiteId: suite._id,
                runId: selectedRunDetails._id,
                testCaseId: selectedRunTestCaseId ?? undefined,
                iteration: selectedRunTestCaseId
                  ? (selectedIterationId ?? undefined)
                  : undefined,
              }),
            }}
          />
        )
      }
      onShare={
        !showEvaluateRunPage && onShareReport ? () => onShareReport() : undefined
      }
      currentSuiteJudgeConfig={suite.judgeConfig ?? null}
      source={getRunMetricSource(selectedRunDetails, suite.source)}
      runDetailSortBy={effectiveRunDetailSortBy}
      onSortChange={effectiveRunDetailSortChange}
      serverNames={suite.environment?.servers || []}
      selectedIterationId={selectedIterationId}
      onSelectIteration={handleSelectIteration}
      selectedTestCaseId={selectedRunTestCaseId}
      onSelectTestCase={handleSelectTestCase}
      hostNamesById={hostNamesById}
      compareBaseRun={previousCompletedRunForSelectedRun}
      onCompareWithRun={(baseRunId) =>
        handleCompareRuns(baseRunId, selectedRunDetails._id)
      }
      onSelectRun={(runId) => openResult(suite._id, runId)}
      kpiPlacement={
        showSuiteHeader && viewMode === "run-detail" && !foldRunDetail
          ? "header"
          : "body"
      }
      hideReplayLineage
      hideRecentRuns={foldRunDetail || showEvaluateRunPage}
      hideKpiStrip={foldRunDetail}
      hideAccuracyHero={foldRunDetail}
      caseTableSlot={runMatrixPane}
      omitIterationList={omitRunIterationList}
      onOpenRunInsights={
        !omitRunIterationList && route.type === "run-detail"
          ? () =>
              openResult(route.suiteId, route.runId, undefined, {
                insightsFocus: true,
              })
          : undefined
      }
      runInsightsSelected={
        !omitRunIterationList &&
        route.type === "run-detail" &&
        Boolean(route.insightsFocus && !route.iteration && !route.testCaseId)
      }
      onEditTestCase={onEditTestCase}
      alwaysShowEditIterationRows={alwaysShowEditIterationRows}
      runTrendData={runTrendData}
      // The stage findings ride the SAME opt-in as the decision card beside
      // them, and the same project gate: the read is per-project and the
      // browser never resolves or guesses one. With this false the underlying
      // read issues no request at all.
      stageFindingsEnabled={Boolean(evaluateDecisionSummary && projectId)}
      onViewStageTrace={({ iterationId, testCaseId }) =>
        // Identical routing to the decision card's own trace link, and for the
        // reason its comment gives: `tracePath` is an API path rather than an
        // app route, and the CASE editor is the one path that actually
        // consumes an iteration id.
        navigation.toTestEdit(suite._id, testCaseId, {
          iteration: iterationId,
        })
      }
      decisionSummarySlot={
        // Only Evaluate opts in, and only with a project id in hand: the read
        // is per-project and the browser never resolves or guesses one.
        evaluateDecisionSummary && projectId ? (
          <RunDecisionSummarySection
            projectId={projectId}
            run={selectedRunDetails}
            enabled
            onViewTrace={({ iterationId, testCaseId }) =>
              // `tracePath` is an API path, not an app route, so this goes
              // through the app's own routing. It goes to the CASE editor
              // rather than run detail because that is the one path that
              // actually consumes an iteration id: the route's `iteration`
              // becomes `openCompareIterationId` and the editor opens on it.
              // Run detail takes a `selectedIterationId` that
              // `RunIterationsSidebar` marks deprecated and never forwards, so
              // sending the reader there would land them on the page they are
              // already looking at with nothing opened.
              navigation.toTestEdit(suite._id, testCaseId, {
                iteration: iterationId,
              })
            }
          />
        ) : undefined
      }
    />
  ) : null;

  // Keep the run-group rail mounted when opening a run — only the right pane
  // swaps. Wrapping overview ↔ run-detail in AnimatePresence faded the whole
  // split (rail included), which felt like a page transition on every click.
  const showFoldedUnifiedDashboard =
    foldRunDetail &&
    (viewMode === "overview" ||
      (viewMode === "run-detail" &&
        selectedRunDetails &&
        !selectedCompareBaseRunId &&
        !selectedRunTestCaseId));

  const content = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {projectId && !editingDisabled && (
        <ImportDatasetDialog
          key={suite._id}
          open={importOpen}
          onOpenChange={(next) => {
            setImportOpen(next);
            if (!next) setImportReturn(null);
          }}
          projectId={projectId}
          suiteId={suite._id}
          environmentChoices={generationEnvironmentChoices(suite)}
          environmentId={generationEnvironmentId(suite)}
          servers={projectServers ?? factsProjectServers}
          serverStatus={(name) =>
            routeContext?.appState?.servers?.[name]?.connectionStatus
          }
          onReconnectServer={routeContext?.reconnectServerWithResult}
          returnedFrom={importReturn}
          deletedServerReason={(() => {
            if (generationEnvironmentChoices(suite)?.length) return undefined;
            if (generationEnvironmentId(suite)) return undefined;
            const deleted = suiteDeletedServerNames(suite);
            return deleted.length > 0
              ? formatDeletedServerActionReason(deleted)
              : undefined;
          })()}
          onOpenSettings={
            editingDisabled
              ? undefined
              : () => navigation.toSuiteEdit(suite._id)
          }
        />
      )}
      {/* Header */}
      {showSuiteHeader ? (
        <div className="shrink-0">
          <SuiteHeader
            settingsTabStrip={settingsTabs.strip}
            settingsActions={
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                {editingDisabled ? null : draftChanges.length > 0 ? (
                  <SuiteSettingsCommitBar
                    layout="inline"
                    changeCount={draftChanges.length}
                    conflictCount={draft.conflicts.length}
                    canCommit={draftCanCommit && !deletingThisSuite}
                    isCommitting={isCommitting}
                    onDiscard={() => dispatchDraft({ type: "discard" })}
                    onSave={() => void handleCommitSettings()}
                    revisionNumber={suite.revisionNumber}
                    blockingErrors={[
                      ...(nameRowError
                        ? [
                            {
                              message: nameRowError.message,
                              onFix: () => openSetting("name"),
                            },
                          ]
                        : []),
                      ...(passOrFailRowError
                        ? [
                            {
                              message: passOrFailRowError.message,
                              onFix: () =>
                                settingsTabs.goToSetting("passOrFail", openSetting, {
                                  fromFix: true,
                                }),
                            },
                          ]
                        : []),
                    ]}
                  />
                ) : (
                  <Button size="sm" disabled>
                    Save settings
                  </Button>
                )}
                {/* Not gated on `configLocked`: deleting a CI-owned suite edits
                    nothing, and the dialog says the next sync brings it back. */}
                {evaluateSettingsDelete &&
                canDeleteSuite &&
                !readOnlyConfig &&
                !(
                  capabilitiesReady &&
                  capabilities.permissions?.["suite.delete"] === false
                ) ? (
                  <SuiteSettingsDeleteButton
                    // Any delete in flight: `handleDelete` ignores a second one.
                    disabled={deletingSuiteId !== null || isCommitting}
                    onDelete={() =>
                      onDelete(suite, { hasUnsavedEdits: hasUnsavedSettings })
                    }
                  />
                ) : null}
              </div>
            }
            suite={suite}
            suiteShare={
              <ProjectLinkShareButton
                target={{
                  projectId,
                  resourceType: "eval suite",
                  resourceName: suite.name,
                  path: buildEvaluatePath({
                    type: "suite-overview",
                    suiteId: suite._id,
                  }),
                }}
              />
            }
            viewMode={headerViewMode}
            selectedRunDetails={selectedRunDetails}
            isEditMode={isEditMode}
            onRerun={onRerunWithOverride}
            iterationOverride={iterationOverride}
            onIterationOverrideChange={setIterationOverride}
            onReplayRun={onReplayRun}
            onCancelRun={onCancelRun}
            onViewModeChange={handleBackToOverview}
            connectedServerNames={connectedServerNames}
            rerunningSuiteId={rerunningSuiteId}
            replayingRunId={replayingRunId}
            cancellingRunId={cancellingRunId}
            runsViewMode={runsViewMode}
            runs={runs}
            allIterations={allIterations}
            aggregate={aggregate}
            testCases={cases}
            onSetupCi={onSetupCi}
            onOpenExportSuite={handleOpenSuiteExport}
            readOnlyConfig={readOnlyConfig}
            configLocked={configLocked}
            hideRunActions={hideRunActions}
            unifiedSuiteDashboard={hideRunActions && !caseListInSidebar}
            casesSidebarHidden={casesSidebarHidden}
            onShowCasesSidebar={onShowCasesSidebar}
            onCreateTestCase={onCreateTestCase}
            onGenerateTestCases={onGenerateTestCases}
            canGenerateTestCases={canGenerateTestCases}
            generateTestCasesDisabledReason={generateTestCasesDisabledReason}
            evalRunsDisabledReason={suiteRunsDisabledReason}
            evalReplayDisabledReason={replayDisabledReason}
            isGeneratingTestCases={isGeneratingTestCases}
            onRunTestCase={onRunTestCaseWithOverride}
            blockTestCaseRuns={Boolean(rerunningSuiteId || replayingRunId)}
            runningTestCaseId={runningTestCaseId}
            omitRunDetailIdentity={omitRunDetailIdentity}
            settingsDraftName={
              isEditMode
                ? {
                    value: draft.current.name,
                    onChange: (value) =>
                      dispatchDraft({ type: "edit", key: "name", value }),
                    error: nameRowError?.message,
                  }
                : undefined
            }
          />
        </div>
      ) : null}

      {/* Content */}
      {!isEditMode && (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <AnimatePresence mode="wait">
            {stepsEditorRoute && !showStepsEditor ? (
              <RowsLoading key={contentKey} label="Loading test case..." />
            ) : showStepsEditor && selectedTestId ? (
              <motion.div
                key={contentKey}
                initial={shouldReduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                transition={
                  shouldReduceMotion ? { duration: 0 } : { duration: 0.15 }
                }
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              >
                <CaseStepsPage
                  suiteId={suite._id}
                  testCaseId={selectedTestId}
                  projectId={projectId}
                  readOnly={editingDisabled}
                  projectServers={projectServers}
                  ensureServersReady={ensureServersReady}
                  launchReview={{
                    projectId,
                    suite,
                    environments: projectEnvironments ?? undefined,
                    hostNamesById,
                    configLocked,
                    onEditSettings: editingDisabled
                      ? undefined
                      : () => navigation.toSuiteEdit(suite._id),
                    disabledReason:
                      evalRunsDisabledReason ??
                      (rerunningSuiteId ? "A run is already starting." : null),
                  }}
                  onRunCase={onRunCase}
                  runOutOfCreditsReason={caseRunOutOfCreditsReason}
                  onDeleteTestCasesBatch={onDeleteTestCasesBatch}
                  navigation={navigation}
                />
              </motion.div>
            ) : (viewMode === "test-edit" || viewMode === "test-detail") &&
              selectedTestId &&
              caseRowsPending ? (
              <RowsLoading key={contentKey} label="Loading case history..." />
            ) : viewMode === "test-edit" && selectedTestId ? (
              <motion.div
                key={contentKey}
                initial={shouldReduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                transition={
                  shouldReduceMotion ? { duration: 0 } : { duration: 0.15 }
                }
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              >
                <TestTemplateEditor
                  outOfCreditsReason={outOfCreditsReason}
                  runTestCaseOutOfCreditsReason={caseRunOutOfCreditsReason}
                  suiteId={suite._id}
                  selectedTestCaseId={selectedTestId}
                  readOnly={editingDisabled}
                  onDeleteCase={
                    onDeleteTestCasesBatch
                      ? async (testCaseId) => {
                          await onDeleteTestCasesBatch([testCaseId]);
                          navigation.toSuiteOverview(suite._id);
                        }
                      : undefined
                  }
                  connectedServerNames={connectedServerNames}
                  projectId={projectId}
                  availableModels={availableModels}
                  requireOrgKeys={requireOrgKeys}
                  onManageOrgProviders={onManageOrgProviders}
                  onAddProvider={onAddProvider}
                  suiteIterations={caseIterations}
                  suiteRuns={runs}
                  // The same opt-in and project gate the decision card beside
                  // it rides. With this false the trace pane issues no chain
                  // request at all.
                  trialChainEnabled={Boolean(
                    evaluateDecisionSummary && projectId,
                  )}
                  simpleCaseEditor={evaluateCaseEditor}
                  onRunCase={onRunCase}
                  launchReview={{
                    projectId,
                    suite,
                    environments: projectEnvironments ?? undefined,
                    hostNamesById,
                    configLocked,
                    onEditSettings: editingDisabled
                      ? undefined
                      : () => navigation.toSuiteEdit(suite._id),
                    disabledReason:
                      evalRunsDisabledReason ??
                      (rerunningSuiteId ? "A run is already starting." : null),
                  }}
                  isDirectGuest={isDirectGuest}
                  ensureServersReady={ensureServersReady}
                  projectServers={projectServers}
                  onExportDraft={handleOpenDraftExport}
                  openCompareFromRoute={
                    (route.type === "test-edit" &&
                      Boolean(route.openCompare)) ||
                    (route.type === "test-detail" && Boolean(route.iteration))
                  }
                  openCompareIterationId={
                    route.type === "test-edit" || route.type === "test-detail"
                      ? (route.iteration ?? null)
                      : null
                  }
                  onContinueInChat={onContinueInChat}
                  onSelectTab={(tab) =>
                    navigation.toTestEdit(suite._id, selectedTestId, {
                      openCompare: tab === "runs",
                      replace: true,
                    })
                  }
                  onDraftSaved={(newTestCaseId) =>
                    navigation.toTestEdit(suite._id, newTestCaseId, {
                      replace: true,
                    })
                  }
                  checksPage={
                    !editingDisabled &&
                    route.type === "test-edit" &&
                    Boolean(route.checks)
                  }
                  onOpenCaseChecks={() =>
                    navigation.toTestEdit(suite._id, selectedTestId, {
                      checks: true,
                    })
                  }
                  onCloseCaseChecks={() =>
                    navigation.toTestEdit(suite._id, selectedTestId)
                  }
                  onEditJudge={editJudge}
                  onOpenSuiteSettings={() =>
                    navigation.toSuiteEdit(
                      suite._id,
                      route.type === "test-edit" && route.checks
                        ? selectedTestId
                        : undefined,
                      "evaluators",
                    )
                  }
                />
              </motion.div>
            ) : viewMode === "test-detail" && selectedTestId ? (
              (() => {
                const selectedCase = cases.find(
                  (c) => c._id === selectedTestId,
                );
                if (!selectedCase) return null;

                const selectedCaseIterations = caseIterations.filter(
                  (iter) => iter.testCaseId === selectedTestId,
                );

                return (
                  <motion.div
                    key={contentKey}
                    initial={shouldReduceMotion ? false : { opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                    transition={
                      shouldReduceMotion ? { duration: 0 } : { duration: 0.15 }
                    }
                    className="min-h-0 flex-1 overflow-y-auto"
                  >
                    <TestCaseDetailView
                      testCase={selectedCase}
                      runs={runs}
                      iterations={selectedCaseIterations}
                      onOpenExportCase={() =>
                        handleOpenTestCaseExport(selectedCase)
                      }
                      serverNames={suite.environment?.servers || []}
                      suiteName={suite.name}
                      onNavigateToSuite={() =>
                        navigation.toSuiteOverview(suite._id)
                      }
                      onBack={() =>
                        navigation.toSuiteOverview(suite._id, "test-cases")
                      }
                      onViewRun={(runId) =>
                        openResult(suite._id, runId, undefined, {
                          insightsFocus: true,
                        })
                      }
                    />
                  </motion.div>
                );
              })()
            ) : route.type === "run-detail" &&
              (route.resultPage ||
                (resultPagesEnabled === true &&
                  (route.testCaseId || route.iteration))) &&
              (suiteDetailOverview || previewOrigin) &&
              !selectedRunState.isUnavailable ? (
              <RunResultPage
                key={`${contentKey}-result`}
                suiteId={suite._id}
                runId={route.runId}
                resultPage={
                  route.resultPage ?? {
                    caseKey: route.testCaseId ?? "",
                    iterationId: route.iteration,
                  }
                }
                fromOldLink={!route.resultPage}
                run={selectedRunDetails ?? null}
                runs={runs}
                allIterations={allIterations}
                hostNamesById={hostNamesById}
                // This launch's rows only, so a sibling column resolves and
                // a comparison run's read does not hold the page.
                loading={
                  !selectedRunDetails
                    ? !selectedRunState.isUnavailable
                    : launchGroupStatus === "loading" ||
                      launchRuns(selectedRunDetails, runs).some(
                        ({ _id: id }) =>
                          !detailRows.byRun.has(id) &&
                          !detailRows.failedRunIds.has(id),
                      )
                }
                failedRunIds={resultPageFailedRunIds}
                projectId={projectId}
                decisionSummaryEnabled={Boolean(evaluateDecisionSummary)}
                onEditCase={
                  editingDisabled
                    ? undefined
                    : (testCaseId) =>
                        onEditTestCase
                          ? onEditTestCase(testCaseId)
                          : navigation.toTestEdit(suite._id, testCaseId)
                }
                onEditScripts={editScripts}
                onEditJudge={editJudge}
                onCrumbsChange={onResultCrumbsChange}
              />
            ) : selectedRunId && selectedRunState.isLoading ? (
              <RowsLoading key={contentKey} label="Loading run..." />
            ) : selectedRunId && selectedRunState.isUnavailable ? (
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
                Run unavailable.
              </div>
            ) : showEvaluateRunPage &&
              selectedRunDetails &&
              selectedRunDetails.experimentOrigin === undefined &&
              route.type === "run-detail" &&
              route.comparison ? (
              <RunComparisonPage
                key={selectedRunDetails._id}
                currentRun={selectedRunDetails}
                runs={runs}
                metricsByRun={metricsByRun ?? NO_METRICS}
                suiteName={suite.name}
                hostNamesById={hostNamesById}
                passThreshold={resolveSuitePassThreshold(suite)}
                onBack={() =>
                  openResult(suite._id, selectedRunDetails._id)
                }
                onOpenRun={(runId) => openResult(suite._id, runId)}
              />
            ) : showEvaluateRunPage && selectedRunDetails && runRowsPending ? (
              <RowsLoading key={contentKey} label="Loading run..." />
            ) : showEvaluateRunPage && selectedRunDetails ? (
              <motion.div
                key={contentKey}
                initial={shouldReduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                transition={
                  shouldReduceMotion ? { duration: 0 } : { duration: 0.15 }
                }
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              >
                {previewOrigin && <Button className="self-start" size="sm" variant="ghost" onClick={() => navigatePreview(previewOrigin.path)}>{previewOrigin.label}</Button>}
                <EvaluateRunPage
                  preview={!!previewOrigin}
                  suiteName={suite.name}
                  ciTarget={
                    projectId
                      ? { projectId, suiteId: suite._id }
                      : undefined
                  }
                  onShareReport={onShareReport}
                  onOpenComparison={() =>
                    openResult(
                      suite._id,
                      selectedRunDetails._id,
                      undefined,
                      { comparison: true },
                    )
                  }
                  relatedRuns={runs}
                  launchReview={{
                    projectId,
                    suite,
                    cases,
                    environments: projectEnvironments ?? undefined,
                    hostNamesById,
                    onStart: onRerunWithOverride,
                    configLocked,
                    onEditSettings: editingDisabled
                      ? undefined
                      : () => navigation.toSuiteEdit(suite._id),
                    disabledReason:
                      suiteRunsDisabledReason ??
                      (rerunningSuiteId ? "A run is already starting." : null),
                  }}
                  run={selectedRunDetails}
                  view={route.type === "run-detail" ? route.view : undefined}
                  onViewChange={(view) =>
                    openResult(suite._id, selectedRunDetails._id, undefined, { view })
                  }
                  onCancelRun={onCancelRun}
                  cancellingRunId={cancellingRunId}
                  hostNamesById={hostNamesById}
                  iterations={allIterations}
                  otherRuns={runs.filter(
                    (candidate) =>
                      candidate._id !== selectedRunDetails._id &&
                      (!selectedRunDetails.runGroupId ||
                        candidate.runGroupId !==
                          selectedRunDetails.runGroupId) &&
                      candidate.result !== "inconclusive",
                  )}
                  defaultCompareRunId={
                    previousCompletedRunForSelectedRun?._id ?? null
                  }
                  onCompareWithRun={(baseRunId) =>
                    handleCompareRuns(baseRunId, selectedRunDetails._id)
                  }
                  onExport={
                    projectId ? () => setTracesExportOpen(true) : undefined
                  }
                >
                  {projectId ? (
                    <EvaluateRunContent
                      projectId={projectId}
                      suiteName={suite.name}
                      run={selectedRunDetails}
                      iterations={caseGroupsForSelectedRun}
                      allIterations={allIterations}
                      siblingRuns={runs}
                      hostNamesById={hostNamesById}
                      previousRunId={
                        previousCompletedRunForSelectedRun?._id ?? null
                      }
                      decisionSummaryEnabled={Boolean(evaluateDecisionSummary)}
                      onOpenIteration={({ testCaseId, iterationId }) =>
                        // Same routing rule the decision card follows: an
                        // iteration id is only consumed by the case editor, so
                        // sending a reader to run detail would land them on the
                        // page they are already looking at with nothing opened.
                        navigation.toTestEdit(suite._id, testCaseId, {
                          iteration: iterationId,
                        })
                      }
                      // Opening a saved case is navigation, not a configuration
                      // edit. CI-owned cases still open their read-only definition.
                      onEditCase={(testCaseId) =>
                        onEditTestCase
                          ? onEditTestCase(testCaseId)
                          : navigation.toTestEdit(suite._id, testCaseId)
                      }
                      {...(!editingDisabled
                        ? {
                            onEditEvaluator: (testCaseId: string) =>
                              navigation.toTestEdit(suite._id, testCaseId, {
                                checks: true,
                              }),
                          }
                        : {})}
                      onEditScripts={editScripts}
                      onEditJudge={editJudge}
                      renderJudgeRecovery={(run, iterations, label) => (
                        <SavedRunJudgeRecovery
                          key={run._id}
                          run={run}
                          iterations={iterations}
                          label={label}
                          availableModels={availableModels}
                          currentSuiteJudgeConfig={suite.judgeConfig}
                          onEditJudge={editJudge}
                          requireOrgKeys={requireOrgKeys}
                          orgDefaultReady={orgDefaultReady}
                          onManageOrgProviders={onManageOrgProviders}
                          onAddProvider={onAddProvider}
                        />
                      )}
                      fallbackBody={runDetailView}
                    />
                  ) : (
                    runDetailView
                  )}
                </EvaluateRunPage>
              </motion.div>
            ) : showEvaluateSuiteDetail ? (
              <motion.div
                key={contentKey}
                initial={shouldReduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                transition={
                  shouldReduceMotion ? { duration: 0 } : { duration: 0.15 }
                }
                className="flex min-h-0 flex-1 flex-col overflow-y-auto"
              >
                <SuiteDetailOverview
                  onSetupSdk={handleOpenSuiteExport}
                  runReviewRequested={runReviewRequested}
                  onRunReviewClose={onRunReviewClose}
                  environments={projectEnvironments ?? undefined}
                  suite={suite}
                  cases={cases}
                  runs={runs}
                  runsLoading={runsLoading || metricsLoading}
                  runHistoryStatus={runHistoryStatus}
                  onLoadMoreRuns={onLoadMoreRuns}
                  metricsByRun={metricsByRun ?? NO_METRICS}
                  view={runsViewMode === "test-cases" ? "test-cases" : "runs"}
                  onViewChange={(next) =>
                    navigation.toSuiteOverview(suite._id, next)
                  }
                  hostNamesById={hostNamesById}
                  onRerun={onRerunWithOverride}
                  importJobId={
                    route.type === "suite-overview"
                      ? (route.importJob ?? null)
                      : null
                  }
                  onClearImportJob={() => navigation.toSuiteOverview(suite._id)}
                  onEditSuite={() => navigation.toSuiteEdit(suite._id)}
                  onEditCases={onCreateTestCase}
                  onDescribeCases={onDescribeTestCase}
                  onImportCases={
                    projectId && !editingDisabled
                      ? () => setImportOpen(true)
                      : undefined
                  }
                  onDeleteTestCasesBatch={onDeleteTestCasesBatch}
                  onGenerateTestCases={onGenerateTestCases}
                  canGenerateTestCases={canGenerateTestCases}
                  generateTestCasesDisabledReason={
                    generateTestCasesDisabledReason
                  }
                  isGeneratingTestCases={isGeneratingTestCases}
                  onRunClick={handleRunClick}
                  // Not gated on `hideRunActions`: Evaluate always sets it
                  // (it hides the legacy rail's controls), and this table is
                  // Evaluate's own.
                  onDeleteRun={canDeleteRuns ? onDirectDeleteRun : undefined}
                  canDeleteRun={canDeleteRun}
                  onTestCaseClick={(testCaseId) =>
                    navigation.toTestEdit(suite._id, testCaseId)
                  }
                  onCancelRun={onCancelRun}
                  cancellingRunId={cancellingRunId}
                  rerunningSuiteId={rerunningSuiteId}
                  replayingRunId={replayingRunId}
                  runningTestCaseId={runningTestCaseId}
                  evalRunsDisabledReason={suiteRunsDisabledReason}
                  readOnlyConfig={readOnlyConfig}
                  configLocked={configLocked}
                  onDuplicateSuite={onDuplicateSuite}
                  projectId={projectId}
                  decisionSummaryEnabled={evaluateDecisionSummary}
                  onGeneratingChange={onGeneratingChange}
                />
              </motion.div>
            ) : showFoldedUnifiedDashboard ? (
              <div
                key="unified-results-split"
                className="flex min-h-0 flex-1 flex-col overflow-hidden p-0.5"
              >
                {renderUnifiedDashboard(
                  viewMode === "run-detail" && selectedRunDetails
                    ? {
                        selectedRunId: selectedRunDetails._id,
                        runDetailPane: runDetailView,
                        onExitRun: handleBackToOverview,
                      }
                    : {},
                )}
              </div>
            ) : viewMode === "overview" ? (
              hideRunActions && !caseListInSidebar ? (
                <motion.div
                  key={contentKey}
                  initial={shouldReduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                  transition={
                    shouldReduceMotion ? { duration: 0 } : { duration: 0.15 }
                  }
                  className="flex min-h-0 flex-1 flex-col overflow-hidden p-0.5"
                >
                  {renderUnifiedDashboard()}
                </motion.div>
              ) : runsViewMode === "runs" ? (
                <motion.div
                  key={contentKey}
                  initial={shouldReduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                  transition={
                    shouldReduceMotion ? { duration: 0 } : { duration: 0.15 }
                  }
                  className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-0.5"
                >
                  <RunOverview
                    suite={suite}
                    runs={runs}
                    runsLoading={runsLoading}
                    runHistoryStatus={runHistoryStatus}
                    onLoadMoreRuns={onLoadMoreRuns}
                    allIterations={allIterations}
                    runTrendData={runTrendData}
                    modelStats={modelStats}
                    onRunClick={handleRunClick}
                    onCompareRuns={handleCompareRuns}
                    onDirectDeleteRun={onDirectDeleteRun}
                    runsViewMode={runsViewMode}
                    onViewModeChange={(value) =>
                      navigation.toSuiteOverview(suite._id, value)
                    }
                    userMap={userMap}
                    canDeleteRuns={canDeleteRuns && !hideRunActions}
                    canDeleteRun={canDeleteRun}
                    canDeleteSuite={canDeleteSuite && !hideRunActions}
                    onDeleteSuite={() => onDelete(suite)}
                    deletingSuiteId={deletingSuiteId}
                    hideViewModeSelect={hideRunActions}
                  />
                </motion.div>
              ) : (
                <motion.div
                  key={contentKey}
                  initial={shouldReduceMotion ? false : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                  transition={
                    shouldReduceMotion ? { duration: 0 } : { duration: 0.15 }
                  }
                  className="min-h-0 flex-1 space-y-4 overflow-y-auto p-0.5"
                >
                  {caseListInSidebar ? (
                    hideRunActions ? (
                      <div className="rounded-xl border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
                        <p>
                          Select a case from the list on the left to edit it and
                          run it individually.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <SuiteHeroStats
                          runs={runs}
                          allIterations={allIterations}
                          runTrendData={runTrendData}
                          modelStats={modelStats}
                          testCaseCount={cases.length}
                          isSDK={
                            getLatestRunMetricSource(runs, suite.source) ===
                            "sdk"
                          }
                          onRunClick={handleRunClick}
                          onReplayLatestRun={
                            onReplayRun ? replaySummaryRun : undefined
                          }
                          isReplayingLatestRun={isReplayingLatestRun}
                        />
                        <div className="rounded-xl border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
                          <p>
                            Select a case from the list on the left to view its
                            history and performance.
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="mt-4"
                            onClick={() =>
                              navigation.toSuiteOverview(suite._id, "runs")
                            }
                          >
                            View runs table
                          </Button>
                        </div>
                      </div>
                    )
                  ) : (
                    <TestCasesOverview
                      isDirectGuest={isDirectGuest}
                      suite={suite}
                      cases={cases}
                      runs={runs}
                      allIterations={allIterations}
                      runsViewMode={
                        // For multi-host suites the matrix is the "runs" mode;
                        // remap cross-host so TestCasesOverview's by-host gate
                        // (runsViewMode === "runs") still fires for deep links.
                        runsViewMode === "cross-host" ? "runs" : runsViewMode
                      }
                      onViewModeChange={(value) =>
                        navigation.toSuiteOverview(suite._id, value)
                      }
                      onTestCaseClick={(testCaseId) =>
                        hideRunActions
                          ? navigation.toTestEdit(suite._id, testCaseId)
                          : navigation.toTestDetail(suite._id, testCaseId)
                      }
                      clickHint={
                        hideRunActions
                          ? "Click a case row to open the test case. Click the last-run summary to jump straight to compare results for that run."
                          : undefined
                      }
                      runTrendData={runTrendData}
                      modelStats={modelStats}
                      runsLoading={runsLoading}
                      onRunClick={handleRunClick}
                      hideViewModeSelect={hideRunActions}
                      onOpenLastRun={(testCaseId, iterationId) =>
                        navigation.toTestEdit(suite._id, testCaseId, {
                          openCompare: true,
                          iteration: iterationId,
                        })
                      }
                      onDeleteTestCasesBatch={onDeleteTestCasesBatch}
                      onRunTestCase={onRunTestCaseWithOverride}
                      quickRunIterationOverride={iterationOverride}
                      runningTestCaseId={runningTestCaseId}
                      blockTestCaseRuns={Boolean(
                        rerunningSuiteId ||
                        replayingRunId ||
                        evalRunsDisabledReason,
                      )}
                      runTestCaseDisabledReason={evalRunsDisabledReason}
                      runTestCaseOutOfCreditsReason={caseRunOutOfCreditsReason}
                      connectedServerNames={connectedServerNames}
                      onGenerateTestCases={onGenerateTestCases}
                      canGenerateTestCases={canGenerateTestCases}
                      generateTestCasesDisabledReason={
                        generateTestCasesDisabledReason
                      }
                      isGeneratingTestCases={isGeneratingTestCases}
                      onCreateTestCase={onCreateTestCase}
                      onRecordTestCase={onRecordTestCase}
                      simpleCaseEditor={evaluateCaseEditor}
                      hostNamesById={hostNamesById}
                      environments={projectEnvironments}
                    />
                  )}
                </motion.div>
              )
            ) : viewMode === "run-detail" &&
              (selectedRunState.isLoading || compareBase.isLoading) ? (
              <RowsLoading key={contentKey} label="Loading run..." />
            ) : viewMode === "run-detail" &&
              (selectedRunState.isUnavailable ||
                compareBase.isUnavailable ||
                compareBase.run?.experimentOrigin !== undefined) ? (
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
                Run unavailable.
              </div>
            ) : viewMode === "run-detail" &&
              selectedRunDetails &&
              runRowsPending &&
              !selectedCompareBaseRunId ? (
              <RowsLoading key={contentKey} label="Loading run..." />
            ) : viewMode === "run-detail" && selectedRunDetails ? (
              <motion.div
                key={contentKey}
                initial={shouldReduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={shouldReduceMotion ? undefined : { opacity: 0 }}
                transition={
                  shouldReduceMotion ? { duration: 0 } : { duration: 0.15 }
                }
                className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              >
                {selectedCompareBaseRunId && selectedRunDetails.manualSkills && (
                  <ManualSkillReport baseRunId={selectedCompareBaseRunId} runId={selectedRunDetails._id} />
                )}
                {selectedCompareBaseRunId ? (
                  <RunDiffView
                    baseRunId={selectedCompareBaseRunId}
                    compareRunId={selectedRunDetails._id}
                    onBackToRun={() =>
                      openResult(
                        suite._id,
                        selectedRunDetails._id,
                        undefined,
                        { insightsFocus: true },
                      )
                    }
                    onOpenIteration={(runId, iterationId) =>
                      openResult(suite._id, runId, iterationId)
                    }
                  />
                ) : selectedRunTestCaseId && selectedRunDetails ? (
                  <RunTestCaseDetailView
                    run={selectedRunDetails}
                    testCase={selectedRunTestCase}
                    iterations={iterationsForSelectedRunTestCase}
                    onBack={handleBackToRunOverview}
                    serverNames={suite.environment?.servers || []}
                    chainFor={(iterationId) =>
                      runTrialChains.chains.get(iterationId)
                    }
                  />
                ) : (
                  runDetailView
                )}
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      )}

      {isEditMode && (
        <div ref={settingsScrollRef} className="flex-1 min-h-0 overflow-auto">
          <div
            className="group/settings mx-auto w-full max-w-5xl space-y-8 px-6 py-8"
            data-settings-layout="inline"
          >
            {settingsTabs.dialog}
            {configLocked ? (
              <SuiteCiOwnedNotice onDuplicate={onDuplicateSuite} />
            ) : null}
            <fieldset
              hidden={settingsTabs.hiddenUnless("settings")}
              disabled={editingDisabled}
              className="m-0 min-w-0 space-y-8 border-0 p-0"
              data-testid={
                editingDisabled ? "suite-settings-locked" : undefined
              }
            >
              {/*
                THREE SECTIONS, in the order a reader asks the questions: what
                must pass, how many times, and does it regress against a
                baseline. They were one section titled "Quality gate" holding
                all three — so the criterion, the count and the gate shared one
                Edit affordance and one dirty badge, and somebody looking for
                the threshold their runs are decided against had to open a
                heading about regressions to find it.

                Within each section the SCOPE picks the control, and the scope's
                own words come from the shared grading vocabulary. No section
                offers a switch between the two: the criteria differ in scope as
                well as units, so converting one into the other re-decides every
                multi-case suite and is not an edit a threshold field can make.
              */}
              <SuiteSettingsRow
                settingKey="policy"
                className="pr-6"
                chained={false}
                data-subsection-id="policy"
                accessory={
                  <LedgerRowChips
                    dirty={rowIsDirty("policy")}
                    conflict={rowIsConflict("policy")}
                  />
                }
                hint={
                  isVerdictPolicyV2
                    ? EVAL_PASS_CRITERION_SCOPE_HINTS.perCase
                    : EVAL_PASS_CRITERION_SCOPE_HINTS.suiteWide
                }
              >
                {isVerdictPolicyV2 ? (
                  <PerCasePassThresholdControl
                    aligned
                    defaults={draft.current.verdictPolicyDefaults}
                    onChange={(next) =>
                      dispatchDraft({
                        type: "edit",
                        key: "verdictPolicyDefaults",
                        value: next,
                      })
                    }
                  />
                ) : (
                  /* Stamped by hand, nested inside the criterion section: the
                     suite-wide threshold stays reachable from the API on its
                     own. The parity ratchet reads the attribute, not the
                     component. */
                  <div
                    className="flex items-center justify-between gap-4"
                    data-setting-key="minimumAccuracy"
                  >
                    <span className="text-xs text-muted-foreground">
                      {EVAL_PASS_CRITERION_SCOPE_LABELS.suiteWide}
                    </span>
                    <PassCriteriaSelector
                      aligned
                      hideLabel
                      minimumPassRate={defaultMinimumPassRate}
                      onMinimumPassRateChange={(rate) =>
                        dispatchDraft({
                          type: "edit",
                          key: "defaultPassCriteria",
                          value: { minimumPassRate: rate },
                        })
                      }
                    />
                  </div>
                )}
                {isVerdictPolicyV2 ? (
                  <div data-setting-key="validity" className="space-y-2">
                    <p className="text-xs font-medium text-foreground">
                      {EVAL_GRADING_VALIDITY_LABELS.enforced}
                    </p>
                    <p className="text-[11px] text-muted-foreground/60">
                      {EVAL_GRADING_VALIDITY_HINTS.enforced}
                    </p>
                    <VerdictValidityControls
                      defaults={draft.current.verdictPolicyDefaults}
                      onChange={(next) =>
                        dispatchDraft({
                          type: "edit",
                          key: "verdictPolicyDefaults",
                          value: next,
                        })
                      }
                    />
                  </div>
                ) : (
                  /* NOT an inactive control, and not a blank space: a
                     suite-wide suite has no validity phase at all, so
                     `inconclusive` is not among the verdicts its runs can
                     reach. Showing it a greyed-out 80% completion floor would
                     describe a rule that has never been applied to it. */
                  <p className="text-[11px] text-muted-foreground/60">
                    {EVAL_GRADING_VALIDITY_HINTS.notEnforced}
                  </p>
                )}
              </SuiteSettingsRow>

              <SuiteSettingsRow
                settingKey="iterations"
                className="pr-6"
                chained={false}
                data-subsection-id="iterations"
                accessory={
                  <LedgerRowChips
                    dirty={rowIsDirty("iterations")}
                    conflict={rowIsConflict("iterations")}
                  />
                }
                hint={
                  isVerdictPolicyV2
                    ? EVAL_ITERATION_RULE_HINTS.defaultCount
                    : EVAL_ITERATION_RULE_HINTS.caseCountWithFloor
                }
              >
                {isVerdictPolicyV2 ? (
                  <PerCaseIterationsControl
                    aligned
                    defaults={draft.current.verdictPolicyDefaults}
                    onChange={(next) =>
                      dispatchDraft({
                        type: "edit",
                        key: "verdictPolicyDefaults",
                        value: next,
                      })
                    }
                  />
                ) : (
                  <div
                    className="flex items-center justify-between gap-4"
                    data-setting-key="minimumIterations"
                  >
                    <span className="text-xs text-muted-foreground">
                      {EVAL_ITERATION_RULE_LABELS.caseCountWithFloor}
                    </span>
                    <select
                      className="h-8 w-40 shrink-0 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                      value={draft.current.minIterations ?? ""}
                      aria-label="Minimum iterations per case for every run"
                      onChange={(e) => {
                        const raw = e.target.value;
                        dispatchDraft({
                          type: "edit",
                          key: "minIterations",
                          value: raw === "" ? undefined : Number(raw),
                        });
                      }}
                    >
                      {/* "Off" is the suite's real state — no floor — and not a
                          stand-in for 1. */}
                      <option value="">Off</option>
                      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </SuiteSettingsRow>

              <SuiteSettingsRow
                settingKey="qualityGate"
                className="pr-6"
                chained={false}
                data-subsection-id="qualityGate"
                accessory={
                  <LedgerRowChips
                    dirty={rowIsDirty("qualityGate")}
                    conflict={rowIsConflict("qualityGate")}
                  />
                }
                hint="Fail a run when it regresses against a baseline run, whatever the pass criteria said."
              >
                <SuiteQualityGateSection
                  simplified
                  policy={draft.current.gatePolicy}
                  onChange={(next) =>
                    dispatchDraft({
                      type: "edit",
                      key: "gatePolicy",
                      value: next,
                    })
                  }
                  capabilities={capabilitiesReady ? capabilities : null}
                  capabilitiesState={capabilitiesState}
                />
              </SuiteSettingsRow>

              <SuiteSettingsRow
                settingKey="environments"
                chained={false}
                data-subsection-id="environments"
                label={composeCapable ? undefined : LEGACY_CLIENTS_ROW_LABEL}
                hint="One run per client and model combination. Changes here save right away."
              >
                {projectId ? (
                  <SuiteClientsSettings
                    suite={suite}
                    projectId={projectId}
                    readOnly={
                      readOnlyConfig ||
                      (capabilitiesReady &&
                        capabilities.permissions?.["suite.configure"] === false)
                    }
                  />
                ) : null}
                {/*
                        The legacy axes, and the ONLY editor for them.
                        `SuiteClientsSettings` needs `modelMatrix`; where the
                        deployment does not offer it the matrix renders disabled,
                        and a project suite was left with no way to change its
                        clients OR its server group at all. The composer decides
                        for itself which mode it is in, so it is safe to render
                        beside the matrix rather than instead of it: with compose
                        capable it shows the environment strip, without it the
                        legacy client and server pickers.
                      */}
                {projectId && !composeCapable ? (
                  <div className="mt-3">
                    <SuiteEnvironmentComposerBar
                      containerVariant="inline"
                      suite={suite}
                      onUpdate={handleUpdateHostAttachments}
                      onUpdateServerAttachment={handleServerAttachmentUpdate}
                      omitComputers
                    />
                  </div>
                ) : null}
                {projectId ? null : (
                  <SuiteEnvironmentComposerBar
                    suite={suite}
                    onUpdate={handleUpdateHostAttachments}
                    onUpdateServerAttachment={handleServerAttachmentUpdate}
                    omitComputers
                  />
                )}
              </SuiteSettingsRow>

              {computerEnvironmentRowVisible ? (
                <SuiteSettingsRow
                  settingKey="computerEnvironment"
                  chained={false}
                  data-subsection-id="computerEnvironment"
                  disabledReason={computerEnvironmentDisabledReason}
                  hint="Each iteration boots a fresh MCPJam cloud sandbox from this image, never on this machine. Build the image first, or the run fails fast."
                >
                  <select
                    className="h-8 max-w-[16rem] rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    value={draft.current.computerEnvironmentId ?? ""}
                    aria-label="Reproducible computer environment for eval runs"
                    onChange={(e) =>
                      dispatchDraft({
                        type: "edit",
                        key: "computerEnvironmentId",
                        value: e.target.value || undefined,
                      })
                    }
                  >
                    <option value="">None (default image)</option>
                    {(computerEnvironments ?? []).map((env) => {
                      const ready = env.currentBuild?.status === "ready";
                      return (
                        <option
                          key={env.environmentId}
                          value={env.environmentId}
                        >
                          {env.name}
                          {ready ? "" : " (not built)"}
                        </option>
                      );
                    })}
                  </select>
                  {suitePinsSandboxImage &&
                  ephemeralCloudAvailable === false ? (
                    <div className="mt-2">
                      <CloudUnreachableNotice
                        data-testid="suite-eval-cloud-unreachable"
                        message={EVAL_SANDBOX_CLOUD_UNREACHABLE_MESSAGE}
                        detail={HOSTED_MODE
                          ? "Run all stays off until cloud sandboxes are reachable."
                          : "Open the suite on MCPJam to run it. Run all is off here because local runs would fail their setup."}
                        {...(HOSTED_MODE ? {} : {
                          action: { label: "Open on MCPJam", href: suiteOnMcpjamUrl(suite._id) },
                        })}
                      />
                    </div>
                  ) : null}
                </SuiteSettingsRow>
              ) : null}
            </fieldset>
            <div hidden={settingsTabs.hiddenUnless("settings")}>
              <SuiteAccountsRow
                suite={suite}
                projectId={projectId}
                sharedDefaults={{
                  value: draft.current.accounts,
                  onChange: (accounts) => dispatchDraft({ type: "edit", key: "accounts", value: accounts }),
                  disabled: editingDisabled,
                }}
              />
            </div>
            <fieldset
              hidden={settingsTabs.hiddenUnless("settings")}
              disabled={editingDisabled}
              className="m-0 min-w-0 space-y-8 border-0 p-0"
            >
              <SetupCleanupRow
                key={suite._id}
                suite={suite}
                draft={draft}
                dispatch={dispatchDraft}
                gate={codeGradingGates.scripts}
                runRefusal={sandboxPhaseRefusal?.message}
                accessory={
                  <LedgerRowChips
                    dirty={false}
                    conflict={rowIsConflict("scripts")}
                  />
                }
              />
              <BudgetSettingRow
                settingKey="turnTimeoutMs"
                label="Per-turn timeout"
                hint="How long one assistant turn may take, including the tool steps it drives."
                unit="minutes"
                unitMs={60_000}
                bounds={EXECUTION_BUDGET_DRAFT_BOUNDS.turnTimeoutMs}
                defaultMs={EXECUTION_BUDGET_DEFAULTS.evals.turnTimeoutMs}
                value={draft.current.turnTimeoutMs}
                onChange={(next) =>
                  dispatchDraft({
                    type: "edit",
                    key: "turnTimeoutMs",
                    value: next,
                  })
                }
                accessory={
                  <LedgerRowChips
                    dirty={rowIsDirty("turnTimeoutMs")}
                    conflict={rowIsConflict("turnTimeoutMs")}
                  />
                }
              />
              <BudgetSettingRow
                settingKey="toolCallTimeoutMs"
                label="Per-tool-call timeout"
                hint="Applies to each tool call when set. A per-server client override takes priority, and the turn timeout can end the call sooner."
                unit="seconds"
                unitMs={1_000}
                bounds={EXECUTION_BUDGET_DRAFT_BOUNDS.toolCallTimeoutMs}
                defaultMs={EXECUTION_BUDGET_DEFAULTS.evals.toolCallTimeoutMs}
                value={draft.current.toolCallTimeoutMs}
                onChange={(next) =>
                  dispatchDraft({
                    type: "edit",
                    key: "toolCallTimeoutMs",
                    value: next,
                  })
                }
                accessory={
                  <LedgerRowChips
                    dirty={rowIsDirty("toolCallTimeoutMs")}
                    conflict={rowIsConflict("toolCallTimeoutMs")}
                  />
                }
              />
              <BudgetSettingRow
                settingKey="iterationTimeoutMs"
                label="Per-iteration timeout"
                hint="How long one trial may take. A trial that runs out of clock fails alone; its siblings keep going."
                unit="minutes"
                unitMs={60_000}
                bounds={EXECUTION_BUDGET_DRAFT_BOUNDS.iterationTimeoutMs}
                defaultMs={EXECUTION_BUDGET_DEFAULTS.evals.unitTimeoutMs}
                value={draft.current.iterationTimeoutMs}
                onChange={(next) =>
                  dispatchDraft({
                    type: "edit",
                    key: "iterationTimeoutMs",
                    value: next,
                  })
                }
                accessory={
                  <LedgerRowChips
                    dirty={rowIsDirty("iterationTimeoutMs")}
                    conflict={rowIsConflict("iterationTimeoutMs")}
                  />
                }
              />
              <BudgetSettingRow
                settingKey="runTimeoutMs"
                label="Whole-run timeout"
                hint="A backstop for the whole run, not the working bound: the per-iteration clock is what usually fires."
                unit="minutes"
                unitMs={60_000}
                bounds={EXECUTION_BUDGET_DRAFT_BOUNDS.runTimeoutMs}
                defaultMs={EXECUTION_BUDGET_DEFAULTS.evals.runTimeoutMs}
                value={draft.current.runTimeoutMs}
                onChange={(next) =>
                  dispatchDraft({
                    type: "edit",
                    key: "runTimeoutMs",
                    value: next,
                  })
                }
                accessory={
                  <LedgerRowChips
                    dirty={rowIsDirty("runTimeoutMs")}
                    conflict={rowIsConflict("runTimeoutMs")}
                  />
                }
              />
              <BudgetSettingRow
                settingKey="turnRetries"
                label="Model call retries"
                hint="How many times one model call is retried. Never applied to a live stream."
                unit="retries"
                unitMs={1}
                bounds={EXECUTION_BUDGET_DRAFT_BOUNDS.turnRetries}
                defaultMs={EXECUTION_BUDGET_DEFAULTS.evals.turnRetries}
                value={draft.current.turnRetries}
                onChange={(next) =>
                  dispatchDraft({
                    type: "edit",
                    key: "turnRetries",
                    value: next,
                  })
                }
                accessory={
                  <LedgerRowChips
                    dirty={rowIsDirty("turnRetries")}
                    conflict={rowIsConflict("turnRetries")}
                  />
                }
              />
              <BudgetSettingRow
                settingKey="maxConcurrentCases"
                label="Max concurrent cases"
                hint="How many cases run at once, shared by every client and model in one Run all. A suite that runs one case at a time may need a longer Whole-run timeout."
                unitMs={1}
                step="1"
                bounds={EXECUTION_BUDGET_DRAFT_BOUNDS.maxConcurrentCases}
                placeholder="No limit"
                blankNote={null}
                value={draft.current.maxConcurrentCases}
                error={
                  outOfRangeBudgetKeys(draft.current).includes(
                    "maxConcurrentCases",
                  )
                    ? `Enter a whole number from ${EXECUTION_BUDGET_DRAFT_BOUNDS.maxConcurrentCases.min} to ${EXECUTION_BUDGET_DRAFT_BOUNDS.maxConcurrentCases.max}, or leave it blank for no limit.`
                    : undefined
                }
                onChange={(next) =>
                  dispatchDraft({
                    type: "edit",
                    key: "maxConcurrentCases",
                    value: next,
                  })
                }
                accessory={
                  <LedgerRowChips
                    dirty={rowIsDirty("maxConcurrentCases")}
                    conflict={rowIsConflict("maxConcurrentCases")}
                  />
                }
              />
            </fieldset>
            <fieldset
              hidden={settingsTabs.hiddenUnless("evaluators")}
              disabled={editingDisabled}
              className="m-0 min-w-0 border-0 p-0"
            >
              <div data-setting-key="passOrFail" className="space-y-4">
                <SuitePassOrFailSection
                  capabilities={capabilitiesReady ? capabilities : null}
                  stageFacts={{
                    connection: (
                      <SuiteStageFactsList
                        stage="connection"
                        targets={stageFactTargets}
                        projectServers={factsProjectServers}
                        isAuthenticated={isAuthenticated}
                        composeCapable={composeCapable}
                        onGoToWhereItRuns={() =>
                          settingsTabs.goToSetting("environments", openSetting)
                        }
                      />
                    ),
                    discovery: (
                      <SuiteStageFactsList
                        stage="discovery"
                        targets={stageFactTargets}
                        projectServers={factsProjectServers}
                        isAuthenticated={isAuthenticated}
                        composeCapable={composeCapable}
                        onGoToWhereItRuns={() =>
                          settingsTabs.goToSetting("environments", openSetting)
                        }
                      />
                    ),
                  }}
                  matchOptions={draft.current.defaultMatchOptions}
                  onMatchOptionsChange={(next: EvalMatchOptions | undefined) =>
                    dispatchDraft({
                      type: "edit",
                      key: "defaultMatchOptions",
                      value: next,
                    })
                  }
                  predicates={draftDefaultPredicates}
                  onPredicatesChange={setDraftDefaultPredicates}
                  judgeConfig={draft.current.judgeConfig}
                  onJudgeConfigChange={(next) =>
                    dispatchDraft({
                      type: "edit",
                      key: "judgeConfig",
                      value: next,
                    })
                  }
                  availableModels={availableModels}
                  requireOrgKeys={requireOrgKeys}
                  orgDefaultReady={orgDefaultReady}
                  onManageOrgProviders={onManageOrgProviders}
                  onAddProvider={onAddProvider}
                  rubricEditor={
                    <JudgeInstructionsEditor
                      value={draft.current.judgeRubric}
                      onChange={(next) =>
                        dispatchDraft({
                          type: "edit",
                          key: "judgeRubric",
                          value: next,
                        })
                      }
                      rowIdentityHint={
                        hasRubricChecksCapability(capabilities)
                          ? RUBRIC_CHECK_ROW_IDENTITY_HINT
                          : undefined
                      }
                    />
                  }
                  judgeRubric={draft.current.judgeRubric}
                  codeEvaluators={suiteCodeEvaluators({
                    suite,
                    draft,
                    dispatch: dispatchDraft,
                    gate: codeGradingGates.grading,
                  })}
                  groundednessEvidence={{
                    result: groundedness.result ?? null,
                    pending: groundedness.pending,
                  }}
                  scenarioMigrationNotice={
                    suiteScenarioMigrationCount > 0 ? (
                      <p className="text-[11px] text-amber-700 dark:text-amber-400">
                        {suiteScenarioMigrationCount} scenario assertion
                        {suiteScenarioMigrationCount === 1 ? "" : "s"} in
                        defaults. Migrate per case in Steps.
                      </p>
                    ) : null
                  }
                />
              </div>
              <GradingRow
                draft={draft}
                dispatch={dispatchDraft}
                gate={codeGradingGates.grading}
                accessory={
                  <LedgerRowChips
                    dirty={rowIsDirty("grading")}
                    conflict={rowIsConflict("grading")}
                  />
                }
              />
            </fieldset>
          </div>
        </div>
      )}
      <EvalExportModal
        open={exportState !== null}
        onOpenChange={(open) => {
          if (!open) {
            setExportState(null);
          }
        }}
        scope={exportState?.scope ?? "suite"}
        projectId={projectId}
        suite={suite}
        cases={exportState?.cases ?? []}
        serverEntries={appState.servers}
      />
      {tracesExportOpen ? (
        <ExportTracesModal
          open={tracesExportOpen}
          onOpenChange={setTracesExportOpen}
          projectId={projectId}
          runChatSessionIds={runChatSessionIds}
        />
      ) : null}
      {onShareReport && selectedRunDetails ? (
        <ShareDialog
          open={shareRunId === selectedRunDetails._id}
          onOpenChange={(open) => {
            if (!open) setShareRunId(null);
          }}
          onCloseAutoFocus={(event) => {
            const trigger = shareReportTrigger.current;
            shareReportTrigger.current = null;
            if (!trigger?.isConnected) return;
            event.preventDefault();
            trigger.focus();
          }}
          title="Share eval run"
          description="A frozen redacted snapshot. Guests who redeem the link are auditable browser sessions, not verified individuals."
        >
          <ResourceSharePanel
            resourceType="evalRun"
            resourceId={selectedRunDetails._id}
            footerSlot={
              <p className="text-xs text-muted-foreground">
                Transcripts, tool arguments, credentials, and full server URLs
                are never included.
              </p>
            }
            linkLabel="Share link"
            buildShareUrl={(token) =>
              `${window.location.origin}${buildEvalSharePath(token)}`
            }
            testIdPrefix="eval-share"
          />
        </ShareDialog>
      ) : null}
    </div>
  );
  return isEditMode ? (
    <SharedSettingsGate
      projectId={projectId}
      creatorId={suite.createdBy}
      resource="eval suite"
    >
      {content}
    </SharedSettingsGate>
  ) : (
    <PreviewResultSearch.Provider value={previewOrigin?.search ?? ""}>
      {content}
    </PreviewResultSearch.Provider>
  );
}
