/**
 * Dedicated Swarm Run (wave) detail at `/swarms/:swarmId`.
 *
 * Chrome: run identity and actions above the view tabs.
 * A still-running wave with no `?tab=` opens Run — the same matrix +
 * stream as the create wizard. Findings is the default once the wave has
 * settled. The live strip under the header is only for work in flight
 * (progress + Stop). A launch that stopped before every goal started says so
 * in a notice under it, with Resume launch.
 *
 * The state and counts are the server's (`swarmRuns:getSwarmRun`).
 */
import { useCallback, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { DetailPageHeader } from "@/components/shared/detail-page-header";
import { ErrorCard } from "@/components/ui/error-card";
import { ProjectLinkShareButton } from "@/components/sharing/project-link-share";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { backendErrorMessage } from "./swarm-target-materialize";
import {
  buildSwarmPath,
  parseSwarmDetailTab,
  routePaths,
  useCurrentSearchParam,
  useAppNavigate,
  type SwarmDetailTab,
} from "@/lib/app-navigation";
import {
  parseSelectionParam,
  serializeSelectionParam,
  type SelectionRef,
} from "@/hooks/scenario-usage-filters";
import {
  StopSwarmRunButton,
  useStopSwarmRun,
} from "@/components/swarms/swarm-stop-run";
import {
  SWARM_QUERIES,
  type SwarmOverviewFinding,
  type SwarmWaveSignals,
} from "@/lib/swarm-api";
import { shouldQueryProjectId } from "@/hooks/useProjects";
import { useProjectEnvironmentsEnabled } from "@/hooks/useProjectEnvironmentsEnabled";
import { useRunInsights } from "@/hooks/use-run-insights";
import { SwarmsSessionsPanel } from "@/components/swarms/SwarmsSessionsPanel";
import { InsightsWorkbench } from "@/components/shared/usage-insights/InsightsWorkbench";
import {
  swarmWaveRunStateChipClass,
  swarmWaveRunStateLabel,
  waveEnvironmentNames,
  waveTargets,
} from "@/components/swarms/swarm-overview-panel";
import { SwarmFindingsTab } from "@/components/swarms/findings/swarm-findings-tab";
import {
  narratedWaveSummary,
  waveNarration,
} from "@/components/swarms/findings/findings-headline";
import { useInsightsEnvelope } from "@/components/shared/actionable-insights/use-insights-envelope";
import { SwarmRunConversations } from "./swarm-run-conversations";
import { SwarmRunningHero } from "./swarm-running-hero";
import {
  DETAIL_TAB_OPTIONS,
  launchedRunsFromWave,
  resolveSwarmRunDetailTab,
  swarmRunLiveProgress,
  swarmRunScope,
} from "@/components/swarms/swarm-run-detail-model";
import { describeSwarmIdentity, SwarmRunMetadata } from "./swarm-run-header";
import { SwarmLaunchNotice } from "./swarm-launch-notice";
import { SwarmMcpTrafficNotice } from "./swarm-mcp-traffic-notice";
import {
  type useResumeRequests,
  useResumeSwarmLaunch,
} from "./use-resume-swarm-launch";
import { SwarmRunWindowNotice } from "./swarm-run-window-notice";
import { useSwarmRunDetail } from "./use-swarm-run-detail";

/** What Run again relaunches: the swarm run, and its goals. */
export interface SwarmRerunRequest {
  /** Null for a swarm run from before swarm run ids. */
  swarmRunId: string | null;
  journeyRefIds: string[];
}

export interface SwarmRunDetailProps {
  resumeRequests?: ReturnType<typeof useResumeRequests>;
  organizationId?: string;
  swarmId: string;
  projectId: string | null;
  /** Avatar-look fields are optional pass-through: SwarmsTab already hands
   * full persona rows, and the Findings tab reads the pixel-golem look. */
  personas: ReadonlyArray<{
    _id: string;
    name: string;
    role?: string;
    avatarShape?: number;
    avatarPalette?: number;
  }>;
  hosts?: ReadonlyArray<{
    hostId: string;
    name: string;
    hostStyle?: string | null;
  }>;
  /**
   * Relaunch the wave's non-archived goals. The parent owns the launch and its
   * idempotency key, and resolves once the new swarm run has started.
   *
   * Resolves to the NEW swarm run's id, and how many goals it launches, so the
   * confirmation can offer a way into it. `cancelled` asks for no toast: the
   * viewer backed out, or a dialog already answered. `void` is accepted: a
   * parent that cannot name the new run gets a confirmation with no link.
   */
  onRunAgain: (
    rerun: SwarmRerunRequest,
  ) => Promise<
    { swarmRunGroupId?: string; goals?: number; cancelled?: boolean } | void
  >;
}

export function SwarmRunDetail({
  resumeRequests,
  organizationId,
  swarmId,
  projectId,
  personas,
  hosts = [],
  onRunAgain,
}: SwarmRunDetailProps) {
  const navigate = useAppNavigate();
  const tabParam = useCurrentSearchParam("tab");
  const sessionParam = useCurrentSearchParam("session");
  const selParam = useCurrentSearchParam("sel");
  const findingParam = useCurrentSearchParam("finding");
  const showEnvironment = useProjectEnvironmentsEnabled();
  // Pass both tab and session: a `?session=` deep-link without `tab` must open
  // Sessions. Building `?tab=` alone used to strip session and land on Insights.
  const parsedTab: SwarmDetailTab = parseSwarmDetailTab(
    (() => {
      const search = new URLSearchParams();
      if (tabParam) search.set("tab", tabParam);
      if (sessionParam) search.set("session", sessionParam);
      const query = search.toString();
      return query ? `?${query}` : "";
    })(),
  );
  const urlSelection = useMemo(() => parseSelectionParam(selParam), [selParam]);
  const [sessionsPersonaFilter, setSessionsPersonaFilter] = useState<
    string | null
  >(null);
  const [runAgainBusy, setRunAgainBusy] = useState(false);

  const queryable = shouldQueryProjectId(projectId);
  const { view, wave } = useSwarmRunDetail(projectId, swarmId);
  // Run ids and names from the server's view; the overview's rows only where
  // it holds them (it holds the project's most recent goal runs).
  const scope = useMemo(
    () => (view && wave ? swarmRunScope(view, wave) : null),
    [view, wave],
  );

  const launchedRuns = useMemo(
    () => (wave ? launchedRunsFromWave(wave.runs, personas) : []),
    [personas, wave],
  );
  const liveProgress = useMemo(
    () => (view ? swarmRunLiveProgress(view) : null),
    [view],
  );
  const tab = resolveSwarmRunDetailTab({
    parsed: parsedTab,
    tabParam,
    sessionParam,
    live: liveProgress !== null,
  });

  // The Findings tab consumes this alongside the wave data. Keep the
  // subscription at the detail-page level so switching tabs does not discard
  // the signal state.
  const waveGroupId =
    wave?.runs[0]?.swarmRunGroupId ??
    (scope?.rowsMissing && wave?.runs.length === 0
      ? view?.swarmRunId
      : undefined);
  const waveSignals = useQuery(
    SWARM_QUERIES.getWaveSignals as any,
    (queryable && waveGroupId
      ? { projectId, swarmRunGroupId: waveGroupId }
      : "skip") as any,
  ) as SwarmWaveSignals | null | undefined;

  // Lane A's wave narration, READ-ONLY (`autoRequest: false`). Findings is the
  // default landing tab, so an auto-request here would bill a generation for
  // merely opening a swarm. Generation stays where a person asks for it (the
  // Insights tab) or where the backend schedules it on wave settle
  // (`insightAutoTrigger.checkWaveTerminalAndRequestInsights`).
  const waveInsights = useRunInsights(
    queryable && waveGroupId
      ? {
          kind: "swarm",
          projectId: projectId as string,
          swarmRunGroupId: waveGroupId,
        }
      : null,
    { autoRequest: false },
  );
  const generatedWaveSummary = narratedWaveSummary(
    waveInsights.status,
    waveInsights.insights,
  );
  const narration = waveNarration(waveInsights.status, waveInsights.insights);
  const findingsEnvelope = useInsightsEnvelope({
    kind: "journey_run",
    projectId,
    runId: wave?.anchor?.runId,
  });

  const handleTabChange = useCallback(
    (next: SwarmDetailTab) => {
      navigate(
        buildSwarmPath(swarmId, {
          tab: next,
          sel: selParam ?? undefined,
        }),
        { replace: true },
      );
    },
    [navigate, selParam, swarmId],
  );

  const handleOpenSession = useCallback(
    (sessionId: string, criterionId?: string) => {
      navigate(
        buildSwarmPath(swarmId, {
          tab: "sessions",
          session: sessionId,
          sel: selParam ?? undefined,
          finding: criterionId,
        }),
      );
    },
    [navigate, selParam, swarmId],
  );

  const handleOpenFindings = useCallback(() => {
    navigate(
      buildSwarmPath(swarmId, {
        tab: "findings",
        sel: selParam ?? undefined,
      }),
      { replace: true },
    );
  }, [navigate, selParam, swarmId]);

  /**
   * Drop the focused session and show the run itself. Deliberately NOT
   * `replace`: arriving here from a finding pushed an entry, so a viewer who
   * came that way keeps a working browser Back too.
   */
  // Drops the focused session AND the finding that led to it: the way back is
  // to the whole run, not to the run still labelled with one session's check.
  const handleBackToRun = useCallback(() => {
    navigate(
      buildSwarmPath(swarmId, {
        tab: liveProgress
          ? "run"
          : parsedTab === "run"
          ? "findings"
          : parsedTab,
        sel: selParam ?? undefined,
      }),
    );
  }, [liveProgress, navigate, parsedTab, selParam, swarmId]);

  const handleSelectionChange = useCallback(
    (themes: ReadonlyArray<SelectionRef> | null) => {
      navigate(
        buildSwarmPath(swarmId, {
          tab,
          session: sessionParam ?? undefined,
          sel: themes ? serializeSelectionParam(themes) : undefined,
        }),
        { replace: true },
      );
    },
    [navigate, sessionParam, swarmId, tab],
  );

  const launchableJourneyIds = useMemo(() => scope?.goalIds ?? [], [scope]);

  const [runAgainError, setRunAgainError] = useState<string | null>(null);

  const handleRunAgain = useCallback(async () => {
    if (launchableJourneyIds.length === 0) return;
    setRunAgainBusy(true);
    setRunAgainError(null);
    try {
      const started = await onRunAgain({
        swarmRunId: waveGroupId ?? null,
        journeyRefIds: launchableJourneyIds,
      });
      if (started?.cancelled) return;
      const goals = started?.goals ?? launchableJourneyIds.length;
      // "Started 15 goals" reported an internal count and left the viewer on
      // the run they had just relaunched FROM, with no way to the new one. Say
      // what happened, then offer the run itself.
      const nextSwarmId = started?.swarmRunGroupId;
      toast.success(
        goals === 1
          ? "New swarm run started"
          : `New swarm run started: ${goals} goals`,
        nextSwarmId
          ? {
              action: {
                label: "View run",
                onClick: () => navigate(buildSwarmPath(nextSwarmId)),
              },
            }
          : undefined,
      );
    } catch (err) {
      setRunAgainError(
        backendErrorMessage(err) ?? "Couldn't start the swarm run. Try again.",
      );
    } finally {
      setRunAgainBusy(false);
    }
  }, [launchableJourneyIds, navigate, onRunAgain, waveGroupId]);

  const runningRunIds = useMemo(
    () =>
      (view?.runs ?? [])
        .filter((run) => !run.cancelRequested && run.status === "running")
        .map((run) => run.runId),
    [view],
  );
  // The launch is stopped with the swarm run it started: a launch, or goal
  // runs launched one by one under a swarm run id of their own.
  const launchedGroupId = view?.launch?.swarmRunId ?? waveGroupId;
  const { stop: handleStopRun, busy: stopBusy } = useStopSwarmRun(
    runningRunIds,
    projectId && launchedGroupId
      ? { projectId, swarmRunId: launchedGroupId }
      : null,
  );
  const resume = useResumeSwarmLaunch(
    projectId,
    view?.launch?.swarmRunId ?? null,
    resumeRequests,
  );

  // The swarm run, then the overview rows its goal runs read from.
  if (view === undefined || (view !== null && wave === null)) {
    return (
      <div
        className="flex h-full items-center justify-center text-sm text-muted-foreground"
        data-testid="swarm-run-detail-loading"
      >
        <Loader2 className="mr-2 size-4 animate-spin" />
        Loading swarm…
      </div>
    );
  }

  if (!view || !wave || !scope) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center"
        data-testid="swarm-run-detail-missing"
      >
        <p className="text-sm text-muted-foreground">Swarm run not found.</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => navigate(routePaths.swarms)}
        >
          Back to Swarms
        </Button>
      </div>
    );
  }

  const { heading, title, date } = describeSwarmIdentity(wave);
  const targets = waveTargets(wave.runs);
  const hostStyleByName = new Map(
    hosts.map((host) => [host.name.trim(), host.hostStyle]),
  );
  const live = liveProgress;
  const dataRunState = view.state;
  const showRunState =
    dataRunState !== "complete" && (!live || dataRunState === "stopping");
  /**
   * The finding this viewer followed in, resolved from the wave itself — the URL
   * carries only the criterion id, so a renamed or removed criterion degrades
   * to no banner rather than to a stale sentence.
   */
  const followedFinding: SwarmOverviewFinding | null = findingParam
    ? (wave.runs
        .flatMap((run) => run.findings)
        .find((finding) => finding.criterionId === findingParam) ?? null)
    : null;
  // 0% until the fan-out is known — a live run with no session total yet is
  // starting, not complete.
  const livePercent =
    live && live.total > 0
      ? Math.min(100, Math.round((live.done / live.total) * 100))
      : 0;
  // Every attempt reached a terminal state and only the run row has yet to
  // settle. Saying work is in flight here contradicts the count printed right
  // beside it, which is what BB-76 reported seeing.
  const settling = live !== null && live.total > 0 && live.done >= live.total;
  const hasLocalExecution = wave.runs.some(
    (run) => run.executionVenue === "local" || run.executionVenue === "mixed",
  );
  const hasHostedExecution = wave.runs.some(
    (run) => run.executionVenue !== "local",
  );
  const { runIds, runLabels, goalLabels } = scope;
  // Findings and Run read the overview's rows. With none of this swarm run's
  // in the overview they have nothing to show, so the notice stands alone.
  const rowTabsEmpty = scope.rowsMissing && wave.runs.length === 0;

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-testid="swarm-run-detail"
      data-swarm-id={view.swarmRunId}
    >
      <DetailPageHeader
        backLabel="Swarms"
        onBack={() => navigate(routePaths.swarms)}
        backTestId="swarm-run-detail-back"
        className="px-3 sm:px-8"
        tabsBelow
        title={
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
              <h1
                className="min-w-0 truncate text-xl font-bold tracking-tight text-foreground"
                title={heading}
                data-testid="swarm-run-detail-title"
              >
                {heading}
              </h1>
              {date && <span className="text-sm text-foreground/75">{date}</span>}
              {hasLocalExecution && (
                <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  {hasHostedExecution ? "Local + cloud" : "Ran locally"}
                </span>
              )}
              {showRunState && (
                <span
                  className={cn(
                    "shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
                    swarmWaveRunStateChipClass(dataRunState),
                  )}
                  data-testid="swarm-run-detail-state"
                  data-run-state={dataRunState}
                  role="status"
                >
                  <span data-testid="swarm-run-detail-state-label">
                    {swarmWaveRunStateLabel(dataRunState)}
                  </span>
                </span>
              )}
            </div>
            {(title || targets.length > 0 || view.launch?.mcpTraffic) && (
              <SwarmRunMetadata
                name={title}
                targets={targets}
                environments={showEnvironment ? waveEnvironmentNames(targets) : []}
                hostStyleByName={hostStyleByName}
                mcpTraffic={view.launch?.mcpTraffic}
              />
            )}
          </div>
        }
        actions={
          <>
            {!live && sessionParam ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0 rounded-lg"
                onClick={() => handleBackToRun()}
                data-testid="swarm-run-detail-back-to-run"
              >
                Back to the run
              </Button>
            ) : null}
            <ProjectLinkShareButton
              testId="swarm-run-detail-share"
              target={{
                projectId,
                resourceType: "swarm run",
                resourceName: heading,
                path: buildSwarmPath(view.swarmRunId, {
                  tab: sessionParam ? (live ? "run" : "findings") : tab,
                  sel: selParam ?? undefined,
                  finding: findingParam ?? undefined,
                }),
              }}
            />
            <Button
              type="button"
              size="sm"
              className="rounded-lg font-medium"
              disabled={runAgainBusy || launchableJourneyIds.length === 0}
              onClick={() => void handleRunAgain()}
              data-testid="swarm-run-detail-run-again"
            >
              {runAgainBusy ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              ) : null}
              Run again
            </Button>
          </>
        }
        tabs={{
          value: tab,
          options: DETAIL_TAB_OPTIONS,
          onChange: handleTabChange,
          ariaLabel: "Swarm run view",
          indicatorId: "swarm-run-detail",
        }}
      />

      {live ? (
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2 sm:px-8"
          data-testid="swarm-run-detail-live"
          data-run-state="running"
          role="status"
        >
          {tab === "run" && (
            <SwarmRunningHero className="shrink-0 [&_img]:h-7 [&_img]:w-6" />
          )}
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-sm text-foreground">
            <span>{dataRunState === "launching"
              ? "Starting swarm"
              : settling ? "Finishing up" : "Swarm running"}</span>
            {live.total > 0 ? (
              <span className="text-muted-foreground">
                {live.done} of {live.total} sessions finished
              </span>
            ) : null}
          </div>
          <div
            className="h-1.5 min-w-[6rem] flex-1 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={livePercent}
            aria-valuemin={0}
            aria-valuemax={100}
            data-testid="swarm-run-detail-live-progress"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-500"
              style={{ width: `${livePercent}%` }}
            />
          </div>
          {/* Confirmed, because a stop cannot be undone: the sessions still
              queued never run, so their results never exist. */}
          <StopSwarmRunButton
            // A launch still starting goals can be stopped with no run
            // running.
            runningCount={
              runningRunIds.length || (view.state === "launching" ? 1 : 0)
            }
            busy={stopBusy}
            onConfirm={() => void handleStopRun()}
            testIdPrefix="swarm-run-detail"
          />
          {sessionParam ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="shrink-0 rounded-lg"
              onClick={() => handleBackToRun()}
              data-testid="swarm-run-detail-back-to-run"
            >
              Back to the live run
            </Button>
          ) : null}
        </div>
      ) : null}

      {runAgainError ? (
        <div className="mx-3 mt-4 sm:mx-8">
          <ErrorCard
            title="Couldn't start run"
            error={runAgainError}
            density="card"
            onRetry={() => void handleRunAgain()}
          />
        </div>
      ) : null}

      {/* A launch that stopped before every goal started: why, and Resume. */}
      <SwarmLaunchNotice
        launch={view.launch}
        onResume={() => void resume.resume()}
        resuming={resume.resuming}
        resumeError={resume.error}
        className="mx-3 mt-4 sm:mx-8"
      />
      {view.launch?.mcpTrafficServers?.length ? (
        <div className="mx-3 mt-4 empty:hidden sm:mx-8">
          <SwarmMcpTrafficNotice
            servers={view.launch.mcpTrafficServers}
            active={view.state === "launching" || view.state === "running"}
          />
        </div>
      ) : null}

      {/* What the viewer followed in on. Without this, clicking a finding
          handed over a transcript with the claim removed — the evidence, minus
          what it was evidence of. */}
      {followedFinding && sessionParam ? (
        <div
          className="flex flex-wrap items-baseline gap-x-2 gap-y-1 border-b border-border/40 bg-muted/30 px-8 py-2 text-sm"
          data-testid="swarm-run-detail-followed-finding"
          data-criterion-id={followedFinding.criterionId}
        >
          <span className="text-muted-foreground">Following finding:</span>
          <span className="font-medium text-foreground">
            {followedFinding.label?.trim() ||
              followedFinding.kind ||
              followedFinding.criterionId}
          </span>
          <span className="text-muted-foreground">
            {followedFinding.failCount} of{" "}
            {followedFinding.sessionsGraded} graded{" "}
            {followedFinding.sessionsGraded === 1 ? "session" : "sessions"} did
            not meet this criterion.
          </span>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {(tab === "run" || tab === "findings") && scope.rowsMissing ? (
          <SwarmRunWindowNotice className="mx-3 mt-4 shrink-0 sm:mx-8" />
        ) : null}
        {tab === "run" && projectId ? (
          <SwarmRunConversations
            organizationId={organizationId}
            projectId={projectId}
            view={view}
            showEmpty={!rowTabsEmpty}
            personas={personas}
            runs={launchedRuns}
            hosts={hosts}
            onLeave={handleOpenFindings}
            onOpenSession={handleOpenSession}
          />
        ) : null}
        {tab === "run" && !projectId ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Sign in to watch this run.
          </div>
        ) : null}
        {tab === "findings" && !rowTabsEmpty ? (
          <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
            <SwarmFindingsTab
              wave={wave}
              waveSignals={waveSignals}
              personas={personas}
              onOpenSession={handleOpenSession}
              projectId={projectId ?? undefined}
              generatedSummary={generatedWaveSummary}
              narration={narration}
              journeyFindings={findingsEnvelope?.journeyFindings}
              journeyFindingsJob={findingsEnvelope?.journeyFindingsJob}
            />
          </div>
        ) : null}
        {tab === "insights" ? (
          // Findings can scroll this tab. Session flow fills the leftover
          // column and scrolls its own ribbons, so this page scrollbar
          // cannot walk through the middle of the diagram.
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-8 py-4">
            {/* Flex column at least as tall as the scroll viewport, so the
                workbench grows past it (page scrolls) while its empty state can
                still take a full-height floor and center. */}
            <div className="flex min-h-full flex-col">
              <InsightsWorkbench
                scope={
                  projectId
                    ? {
                        kind: "swarm",
                        projectId,
                        ...(runIds.length
                          ? { journeyRunIds: [...runIds] }
                          : {}),
                      }
                    : null
                }
                cohortKey={`${projectId ?? ""}\0${runIds.join("\0")}`}
                onOpenSession={handleOpenSession}
                onOpenSessionsTab={() => handleTabChange("sessions")}
                urlSelection={urlSelection}
                onSelectionChange={handleSelectionChange}
                bodyLayout="scroll"
                emptyState={
                  <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                    {projectId
                      ? "No sessions in this swarm run yet."
                      : "Sign in to view swarm insights."}
                  </div>
                }
                testIdPrefix="swarm-insights"
              />
            </div>
          </div>
        ) : null}
        {tab === "sessions" && projectId ? (
          <SwarmsSessionsPanel
            projectId={projectId}
            personas={personas}
            hosts={hosts}
            personaRefId={sessionsPersonaFilter}
            onPersonaRefIdChange={setSessionsPersonaFilter}
            initialThreadId={sessionParam}
            swarmRunId={view.swarmRunId}
            runLabels={runLabels}
            goalLabels={goalLabels}
            journeyRunIds={runIds}
          />
        ) : null}
        {tab === "sessions" && !projectId ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Sign in to browse sessions.
          </div>
        ) : null}
      </div>
    </div>
  );
}
