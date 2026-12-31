import { useEffect, useEffectEvent, useRef, useState, useMemo, type ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { OAuthPopupBlockedDialog } from "@/components/conformance/OAuthPopupBlockedDialog";
import {
  ConformanceAdvice,
  reportAdviceGroups,
  suiteAdviceGroups,
} from "./ConformanceAdvice";
import { SuiteReportCases } from "./ConformanceSavedChecks";
import { ConformanceVersionNotice } from "./ConformanceVersionNotice";
import { liveConformanceVersionRefusal } from "./conformance-version-refusal";
import { SuiteList, sourceVersionOf } from "./conformance-source-version";
import { Loader2, AlertTriangle } from "lucide-react";
import { UncheckedAdvice } from "@/components/conformance/UncheckedAdvice";
import type { ServerWithName } from "@/hooks/use-app-state";
// Import from the browser-safe SDK entry — the top-level `@mcpjam/sdk` pulls
// Node-only transitive deps (MCP client SDK uses `node:stream`, etc.) which
// break the Vite browser bundle.
import {
  isAuthorizationRequiredCheck,
  isTimedOutCheck,
  toConformanceReport,
  type ConformanceScore,
  type McpProtocolVersion,
} from "@mcpjam/sdk/browser";
import {
  notApplicableSubtitle,
  OverallScoreCard,
  onlyUnscoredChecks,
  unscoredStops,
  SUITE_COPY,
  SuiteRow,
  VerdictBadge,
} from "./conformance-ui";
import {
  CatalogList,
  pendingIdSet,
  type CatalogEntry,
} from "./ConformanceCheckRows";
import {
  appsCatalog,
  eventsCatalog,
  oauthCatalog,
  protocolCatalog,
  shownTasksCatalog,
  useEventsConformanceEnabled,
  useEventsPushAndShouldsEnabled,
  useTasksUpdateCheckEnabled,
} from "./conformance-catalogs";
import {
  ConformanceConnectError,
  ConformanceHeader,
  ConformancePreRun,
  ConformanceTabPanel,
  NO_SERVERS_MESSAGE,
  type ConformanceView,
} from "./ConformancePageChrome";
import { toast } from "@/lib/toast";
import type { ConformanceProbes } from "@/hooks/use-conformance-probes";
import { BackgroundDetailProvider, BackgroundEvents, type BackgroundDetail } from "./BackgroundEvents";
import type { EventsStart } from "@/lib/apis/mcp-conformance-api";
import {
  useConformanceRun,
  type ConformanceSelection,
  type ProtocolVersionPin,
  type SuiteState,
} from "@/hooks/use-conformance-run";
import { ConformanceRunHeader } from "./ConformanceRunHeader";
import { conformanceCiTarget } from "@/components/ci-cd/conformance-run-in-ci";
import { useConformanceHostedOAuthLogin } from "@/components/ci-cd/use-conformance-hosted-oauth-login";
import { useConformanceRunCompleted } from "./use-conformance-run-completed";
import { ShownCheckRows, ShownOAuthStepRows } from "./ConformanceShownRows";
import {
  ConformanceRunButton,
  ConformanceRunRequestContext,
} from "./conformance-run-request";
import {
  PersistConformanceRun,
  type ConformancePersistConfig,
} from "@/components/conformance/PersistConformanceRun";

import type { ConformanceConnectServer } from "./connect-conformance-server";
export type {
  ConformanceConnectOutcome,
  ConformanceConnectServer,
} from "./connect-conformance-server";

function SuiteBadge({
  state,
  notApplicable = false,
  unscored = false,
}: {
  state: SuiteState;
  notApplicable?: boolean;
  /** Its checks finished, and none counts toward the score. */
  unscored?: boolean;
}) {
  if (state.status === "running") {
    return <VerdictBadge label="RUNNING" tone="neutral" spinning />;
  }
  if (state.status === "unavailable" || notApplicable) {
    return (
      <VerdictBadge
        label={state.notSelected ? "NOT SELECTED" : "NOT APPLICABLE"}
        tone="neutral"
      />
    );
  }
  if (state.status === "error") {
    return <VerdictBadge label="ERROR" tone="danger" />;
  }
  if (state.status === "done") {
    if (state.verdict === "failed") {
      return <VerdictBadge label="FAILED" tone="danger" />;
    }
    if (state.verdict === "incomplete") {
      if (unscored) return <VerdictBadge label="UNSCORED" tone="neutral" />;
      return <VerdictBadge label="INCOMPLETE" tone="warning" />;
    }
    return <VerdictBadge label="PASSED" tone="success" />;
  }
  return null;
}

function SuiteSection({
  title,
  description,
  state,
  catalog,
  catalogNote,
  hasResult,
  score,
  children,
}: {
  title: string;
  /** What the suite covers; replaced by the reason when it cannot run. */
  description: string;
  state: SuiteState;
  /** What this suite runs, shown until a real result replaces it. */
  catalog: CatalogEntry[];
  catalogNote?: string;
  hasResult: boolean;
  /** This suite's score, shown at the row's right edge. */
  score?: ConformanceScore;
  children?: React.ReactNode;
}) {
  // Without an explicit choice, show failures and pending OAuth prompts.
  // Clicks pin the choice until the next run remounts.
  const [override, setOverride] = useState<boolean | null>(null);
  const running = state.status === "running";
  const unavailable = state.status === "unavailable";
  const waitingForAuth = Boolean(
    (state as { waitingForAuth?: boolean }).waitingForAuth,
  );
  const skipped = Boolean((state as { skipped?: boolean }).skipped);
  // OAuth on a server that answered without a token.
  const noLogin =
    unavailable &&
    (state as { result?: { outcome?: string } }).result?.outcome ===
      "not-applicable";
  // Ran, but none of its checks applied to this server.
  const appliedToNothing =
    state.status === "done" &&
    state.verdict === "passed" &&
    score?.applicable === 0 &&
    score.notApplicable > 0;
  const autoOpen =
    waitingForAuth ||
    state.status === "error" ||
    (state.status === "done" && state.verdict !== "passed");
  const expanded = override ?? autoOpen;

  return (
    <SuiteRow
      title={title}
      subtitle={
        noLogin || appliedToNothing
          ? notApplicableSubtitle(title, noLogin)
          : unavailable && state.unavailableReason
            ? state.unavailableReason
            : description
      }
      badge={
        <SuiteBadge
          state={state}
          notApplicable={appliedToNothing}
          unscored={onlyUnscoredChecks(
            score,
            unscoredStops(
              (state as { result?: Parameters<typeof unscoredStops>[0] })
                .result,
            ).couldNotRun,
          )}
        />
      }
      score={
        score && score.score !== null
          ? {
              score: score.score,
              passed: score.passed,
              applicable: score.applicable,
            }
          : null
      }
      expanded={expanded}
      collapsible
      onToggle={() => setOverride(!expanded)}
      notice={
        state.status === "error" && state.error ? (
          <div className="px-4 pb-3 pl-11">
            <div className="rounded-sm border border-red-500/20 bg-red-500/5 px-2 py-1.5 text-sm text-red-600 dark:text-red-400 whitespace-pre-wrap break-words">
              {state.error}
            </div>
          </div>
        ) : null
      }
    >
      {unavailable ? (
        <CatalogList
          catalog={catalog}
          note={
            skipped || state.notSelected
              ? ". Not run."
              : ". None apply to this server."
          }
        />
      ) : hasResult ? (
        children
      ) : running ? (
        // Mid-run with nothing to show yet: the catalog would read as
        // "not run yet", which is exactly wrong while the run is live.
        <div className="flex items-center gap-2 py-3 pl-7 text-sm text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Running {catalog.length} checks...
        </div>
      ) : (
        <CatalogList
          catalog={catalog}
          note={`. Not run yet.${catalogNote ? ` ${catalogNote}` : ""}`}
        />
      )}
    </SuiteRow>
  );
}

export function ConformanceContent(props: Parameters<typeof ConformanceBody>[0]) {
  const start = props.eventsStart;
  if (!start || !("runId" in start)) return <ConformanceBody {...props} />;
  return <BackgroundDetailProvider runId={start.runId}>
    {detail => <ConformanceBody {...props} background={detail} />}
  </BackgroundDetailProvider>;
}

function ConformanceBody({
  background,
  server,
  persist,
  view,
  onViewChange,
  showHistory,
  history,
  home,
  canRun,
  runDisabled = false,
  onConnectServer,
  onEditServer,
  onRequestRun,
  onRunAgain,
  onOpenSettings,
  settingsLoading = false,
  onShowHome,
  backLabel = "Conformance",
  onRunFrom,
  serverIconUrl,
  autoStart = false,
  onAutoStart,
  onConnectingChange,
  initialVersionPin,
  initialResolvedProtocolVersion,
  selection,
  runTimeoutSeconds,
  probes,
  eventsStart,
}: {
  server: ServerWithName;
  persist?: ConformancePersistConfig;
  view: ConformanceView;
  onViewChange: (view: ConformanceView) => void;
  showHistory: boolean;
  history?: ReactNode;
  /** Shown before the first run instead of the first-run prompt. */
  home?: ReactNode;
  /** False when the selection is not one of the page's servers. */
  canRun: boolean;
  /** Defaults must load successfully before a new run can start. */
  runDisabled?: boolean;
  onConnectServer?: ConformanceConnectServer;
  onEditServer?: (name: string) => void;
  /** Set when Run opens the setup steps instead of running here. */
  onRequestRun?: () => void;
  onRunAgain?: (pin: ProtocolVersionPin) => void;
  /** Opens this server's Conformance Settings. */
  onOpenSettings?: () => void;
  /** The server's logo, when the project or the server provides one. */
  serverIconUrl?: string;
  /** Return to where the run started; the completed run remains in History. */
  onShowHome: () => void;
  /** Names where `onShowHome` goes, on the run's Back button. */
  backLabel?: string;
  /** The page's Run was used on this tab: the run's Back returns to it. */
  onRunFrom?: (view: ConformanceView) => void;
  /** The saved defaults Settings edits have not loaded yet. */
  settingsLoading?: boolean;
  /** Run once on mount: the setup steps just chose this server. */
  autoStart?: boolean;
  onAutoStart?: () => void;
  /** Whether this run is connecting its server before it starts. */
  onConnectingChange?: (connecting: boolean) => void;
  initialVersionPin?: ProtocolVersionPin;
  initialResolvedProtocolVersion?: McpProtocolVersion;
  /** What to run, as picked in the setup steps. */
  selection?: ConformanceSelection;
  runTimeoutSeconds?: number;
  /** The tools the checks that must call one may use. */
  probes?: ConformanceProbes;
  background?: BackgroundDetail;
  /** The Events checks to run here, or the hosted run already on them. */
  eventsStart?: EventsStart;
}) {
  const hosted = eventsStart && "runId" in eventsStart ? eventsStart : undefined;
  const backgroundRunId = hosted?.runId;
  const eventsRequest =
    eventsStart && "checkIds" in eventsStart ? eventsStart : undefined;
  // The public score page shares this run state and score calculation.
  const snapshot = useConformanceRun({
    server,
    taskTarget:persist?.serverId ? {projectId:persist.projectId,serverId:persist.serverId} : undefined,
    initialVersionPin,
    initialResolvedProtocolVersion,
    selection,
    runTimeoutSeconds: hosted?.runTimeoutSeconds ?? runTimeoutSeconds,
    runEndsAt: hosted?.endsAt,
    probes,
    events: eventsRequest,
  });
  const {
    protocol,
    apps,
    tasks,
    events,
    oauth,
    versionPin,
    runVersion,
    runAll,
    protocolScore,
    appsScore,
    tasksScore,
    eventsScore,
    oauthScore,
    pooledScore,
    oauthUnscored,
    isRunning,
    openAuthorizationWindow,
    skipOAuth,
  } = snapshot;

  const eventsReport = background?.reports.find(row => row.suiteKind === "events");
  const mixed = backgroundRunId !== undefined;
  const waiting = mixed && (!background || ["queued","running","awaiting_authorization"].includes(background.status));
  const combinedScore = background?.outcome ? {...background, outcome: background.outcome} : pooledScore;
  useConformanceRunCompleted(isRunning || waiting, pooledScore);

  const protocolChecks = useMemo(
    () => protocolCatalog(snapshot.resolvedProtocolVersion ?? versionPin),
    [snapshot.resolvedProtocolVersion, versionPin],
  );
  const protocolPendingIds = pendingIdSet(protocol.result);
  const versionRefusal = liveConformanceVersionRefusal(
    protocol,
    oauth,
    versionPin,
  );
  const appsPendingIds = pendingIdSet(apps.result);
  const tasksPendingIds = pendingIdSet(tasks.result);
  // Checks the server refused for credentials. They could not run, so each
  // suite reads INCOMPLETE; one notice above the suites names the next step
  // instead of leaving a 401 in every section.
  const waitingOnAuthorization = [protocol, apps, tasks, events].reduce(
    (count, suite) =>
      count +
      (suite.result?.checks.filter(isAuthorizationRequiredCheck).length ?? 0),
    0,
  );
  // The verdict compares these to the score's `couldNotRun`, which leaves out
  // unscored checks, so they count only scored checks. Otherwise the headline
  // could blame sign-in or time for checks that stopped for another reason.
  const scoredSuites: Array<
    [Array<{ id: string; details?: unknown }> | undefined, Set<string>]
  > = [
    [protocol.result?.checks, protocolPendingIds],
    [apps.result?.checks, appsPendingIds],
    [tasks.result?.checks, tasksPendingIds],
    [events.result?.checks, new Set()],
  ];
  const countScored = (matches: (check: { details?: unknown }) => boolean) =>
    scoredSuites.reduce(
      (count, [checks, pendingIds]) =>
        count +
        (checks?.filter((check) => matches(check) && !pendingIds.has(check.id))
          .length ?? 0),
      0,
    );
  const blockedBySignIn = countScored(isAuthorizationRequiredCheck);
  const timedOut = countScored(isTimedOutCheck);

  // The page opens on the "run your first check" state and only swaps to the
  // suites once a run has begun. Keyed by server, so a server switch resets it.
  const [started, setStarted] = useState(false);
  // When the shown run started, for the run header.
  const [startedAt, setStartedAt] = useState<number | null>(null);
  // The run `PersistConformanceRun` saved last, which Share shares.
  const [savedRunId, setSavedRunId] = useState<string | null>(null);
  // Run on a server that is not connected connects it first, in the
  // background. The run starts from the effect below, once the connected
  // server has rendered: the suites read the server from this render.
  const [connect, setConnect] = useState<
    | { status: "idle" | "connecting" | "ready" }
    | { status: "failed"; needsSignIn: boolean }
  >({ status: "idle" });
  const connectAndRun = async (signIn = false) => {
    if (!onConnectServer) return;
    setConnect({ status: "connecting" });
    let outcome: Awaited<ReturnType<ConformanceConnectServer>>;
    try {
      outcome = await onConnectServer(server.name, { signIn });
    } catch {
      outcome = "failed";
    }
    setConnect(
      outcome === "ready"
        ? { status: "ready" }
        : { status: "failed", needsSignIn: outcome === "reauth" },
    );
  };
  const isConnected = server.connectionStatus === "connected";
  // A server reconnected another way (Edit connection, the server menu) ends
  // the failure, so a later disconnect does not bring the old alert back.
  useEffect(() => {
    if (connect.status === "failed" && isConnected) {
      setConnect({ status: "idle" });
    }
  }, [connect.status, isConnected]);
  useEffect(() => {
    if (connect.status !== "ready" || !isConnected) return;
    setConnect({ status: "idle" });
    setStarted(true);
    setStartedAt(Date.now());
    runAll();
  }, [connect.status, isConnected, runAll]);
  const handleRun = () => {
    if (!canRun) {
      toast.info(NO_SERVERS_MESSAGE);
      return;
    }
    if (!isConnected && onConnectServer) {
      void connectAndRun();
      return;
    }
    setConnect({ status: "idle" });
    setStarted(true);
    setStartedAt(Date.now());
    // Run sits in the header on both tabs. From History, the new run would
    // otherwise go unseen until the user switched back by hand.
    onViewChange("overview");
    runAll();
  };
  // Once per mount: the key changes for each start from the setup steps or
  // the server list. Deferred so a mount React undoes at once (StrictMode
  // mounts twice in development) starts nothing: its unmount would cancel the
  // run and reset the suites, leaving a started page with every suite idle.
  // The latest start, so the effect below keys on `autoStart` alone.
  const autoStartRun = useEffectEvent(() => {
    onAutoStart?.();
    handleRun();
  });
  useEffect(() => {
    if (!autoStart) return;
    const timer = setTimeout(() => autoStartRun());
    return () => clearTimeout(timer);
  }, [autoStart]);
  const isConnecting =
    connect.status === "connecting" || connect.status === "ready";
  // The page's server list says which card is starting while this connects.
  // Cleared on unmount too, so a run dropped mid-connect leaves no card stuck.
  const reportConnecting = useRef(onConnectingChange);
  useEffect(() => {
    reportConnecting.current = onConnectingChange;
  });
  useEffect(() => {
    if (!isConnecting) return;
    reportConnecting.current?.(true);
    return () => reportConnecting.current?.(false);
  }, [isConnecting]);
  const hasStarted =
    started ||
    isRunning ||
    [protocol, apps, tasks, events, oauth].some(
      (suite) => suite.status === "done" || suite.status === "error",
    );

  // Suites finished so far, for the headline while the run is going. One
  // that cannot run on this server counts as finished; one left out of the
  // run is neither done nor to do.
  const runSuites = [protocol, apps, tasks, events, oauth].filter(
    (suite) => !suite.notSelected,
  );
  const runProgress = {
    done: runSuites.filter(
      (suite) =>
        suite.status !== "idle" &&
        suite.status !== "running" &&
        suite.status !== "needs-authorization",
    ).length,
    total: runSuites.length,
  };
  if (mixed) {
    runProgress.total++;
    if (eventsReport && !["pending","running"].includes(eventsReport.status)) runProgress.done++;
  }
  // The Overview of a started run shows the run's own header, not the tabs.
  const liveRun = hasStarted && view === "overview";
  const ciServerId =
    liveRun && !isRunning && !isConnecting ? persist?.serverId : undefined;
  const hasSavedHostedOAuthLogin = useConformanceHostedOAuthLogin(
    server,
    persist?.projectId,
    ciServerId,
  );

  const tasksUpdateCheck = useTasksUpdateCheckEnabled();
  const eventsConformanceEnabled = useEventsConformanceEnabled();
  const pushAndShoulds = useEventsPushAndShouldsEnabled();
  const eventsChecks = eventsCatalog(pushAndShoulds).filter(
    ({ id }) =>
      !eventsRequest?.checkIds ||
      eventsRequest.checkIds.some((picked) => picked === id),
  );
  // Read through the report, as a saved or hosted run draws the same checks.
  const eventsReportHere = useMemo(
    () => (events.result ? toConformanceReport(events.result) : undefined),
    [events.result],
  );

  const runRequest = {
    run: () => {
      // Not Run again: this one is on the page's tabs, so Back returns there.
      onRunFrom?.(view);
      (onRequestRun ?? handleRun)();
    },
    disabled: isRunning || isConnecting || runDisabled,
  };
  const runButton = (
    <ConformanceRunButton
      request={runRequest}
      running={isRunning}
      connecting={isConnecting}
    />
  );
  // `!isConnected` hides the alert in the render before the effect above
  // resets the failure.
  const connectError =
    connect.status === "failed" && !isConnected ? (
      <ConformanceConnectError
        server={server}
        needsSignIn={connect.needsSignIn}
        onRetry={() => void connectAndRun(connect.needsSignIn)}
        onEdit={onEditServer ? () => onEditServer(server.name) : undefined}
      />
    ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {persist ? (
        <PersistConformanceRun
          backgroundRunId={backgroundRunId}
          persist={persist}
          server={server}
          snapshot={snapshot}
          onSavedRun={setSavedRunId}
        />
      ) : null}
      {liveRun ? (
        <ConformanceRunHeader
          serverName={server.name}
          startedAt={startedAt}
          backLabel={backLabel}
          onBack={onShowHome}
          busy={isRunning || isConnecting || waiting}
          isConnecting={isConnecting}
          showHistory={showHistory}
          onOpenSettings={onOpenSettings}
          settingsLoading={settingsLoading}
          showShare={Boolean(persist)}
          savedRunId={savedRunId}
          // A server the project doesn't have is saved as an external target
          // with no name, and the card and post are public: no name here either.
          shareServerName={persist?.serverId ? server.name : undefined}
          onRunAgain={onRunAgain ? () => onRunAgain(versionPin) : handleRun}
          runDisabled={runDisabled}
          ciTarget={
            ciServerId
              ? conformanceCiTarget(
                  server,
                  Object.entries({ protocol, apps, tasks, oauth })
                    .filter(([, suite]) => !suite.notSelected)
                    .map(([kind]) => kind),
                  snapshot.resolvedProtocolVersion,
                  hasSavedHostedOAuthLogin,
                )
              : null
          }
        />
      ) : (
        <ConformanceHeader
          view={view}
          onViewChange={(next) =>
            next === "overview" && hasStarted && !isRunning && !isConnecting
              ? onShowHome()
              : onViewChange(next)
          }
          showHistory={showHistory}
        >
          {runButton}
        </ConformanceHeader>
      )}

      <ConformanceTabPanel view={view}>
        {view === "history" ? (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-8 py-6">
            <ConformanceRunRequestContext.Provider value={runRequest}>
              {history}
            </ConformanceRunRequestContext.Provider>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-8 pt-6 pb-8">
            {connectError}
            {!hasStarted ? (
              (home ?? <ConformancePreRun runButton={runButton} />)
            ) : (
              <div>
                {/* Mounted with the run and filled when sign-in is needed: a
                    live region that arrives with its text already in it is not
                    announced by every screen reader. */}
                <p
                  role="status"
                  className="sr-only"
                  data-testid="conformance-oauth-announcement"
                >
                  {oauth.waitingForAuth
                    ? "This run is waiting for you to sign in."
                    : ""}
                </p>
                {oauth.waitingForAuth && !oauth.popupBlocked ? (
                  // At the top of the run, and pinned there while it scrolls:
                  // the run cannot finish until someone signs in, and inside
                  // the OAuth suite at the end of the page this read as a run
                  // that never stops loading. A blocked window gets the
                  // OAuthPopupBlockedDialog instead, with the same choices.
                  <div
                    data-testid="conformance-oauth-prompt"
                    className="sticky top-0 z-10 mb-3 space-y-2 rounded-lg border border-border bg-popover px-4 py-3 text-sm shadow-sm"
                  >
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Waiting for browser authorization...
                    </div>
                    {/* Always offer a way forward: a sign-in window closed
                        early used to leave the spinner alone until the
                        session expired. */}
                    <div className="flex gap-2">
                      {oauth.authorizationUrl ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={openAuthorizationWindow}
                        >
                          Open sign-in page
                        </Button>
                      ) : null}
                      <Button size="sm" variant="ghost" onClick={skipOAuth}>
                        Skip OAuth
                      </Button>
                    </div>
                  </div>
                ) : null}
                <ConformanceVersionNotice
                  refusal={versionRefusal}
                  serverName={server.name}
                />
                <OverallScoreCard
                  score={combinedScore}
                  serverName={server.name}
                  version={
                    pooledScore?.protocolVersion ??
                    snapshot.resolvedProtocolVersion ??
                    (versionPin === "auto" ? "Auto" : versionPin)
                  }
                  isRunning={isRunning || waiting}
                  progress={runProgress}
                  serverIconUrl={serverIconUrl}
                  blockedBySignIn={blockedBySignIn}
                  timedOut={timedOut}
                  unscoredStopped={unscoredStops(protocol.result, tasks.result)}
                />

                {waitingOnAuthorization > 0 && (
                  <div className="mt-3 rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-sm leading-relaxed">
                    This server requires sign-in, and this run had no valid
                    session, so the checks that need it could not run. Reconnect
                    the server with OAuth from the server menu, or update its
                    access token, then run again.
                  </div>
                )}

                {timedOut > 0 && (
                  <div className="mt-3 rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-sm leading-relaxed">
                    The server did not answer some checks in time. A timeout
                    does not count as a failure, but those checks are untested,
                    so the score is incomplete. Run the checks again once the
                    server is responding.
                  </div>
                )}

                <ConformanceAdvice
                  key={`${runVersion}-advice`}
                  groups={[
                    ...suiteAdviceGroups({ protocol, apps, tasks, oauth }),
                    ...reportAdviceGroups(
                      eventsReportHere
                        ? [{ suiteKind: "events", ...eventsReportHere }]
                        : [],
                    ),
                  ]}
                />

                <SuiteList version={sourceVersionOf(snapshot, versionPin)}>
                  <SuiteSection
                    key={`${runVersion}-protocol`}
                    title={SUITE_COPY.protocol.title}
                    description={SUITE_COPY.protocol.description}
                    state={protocol}
                    score={protocolScore}
                    catalog={protocolChecks}
                    catalogNote={
                      versionPin === "auto"
                        ? "The negotiated version decides which era's checks run."
                        : undefined
                    }
                    hasResult={Boolean(protocol.result)}
                  >
                    {protocol.result ? (
                      <div>
                        <ShownCheckRows
                          checks={protocol.result.checks}
                          runVersion={runVersion}
                          pendingIds={protocolPendingIds}
                        />
                      </div>
                    ) : null}
                  </SuiteSection>

                  <SuiteSection
                    key={`${runVersion}-apps`}
                    title={SUITE_COPY.apps.title}
                    description={SUITE_COPY.apps.description}
                    state={apps}
                    score={appsScore}
                    catalog={appsCatalog()}
                    hasResult={Boolean(apps.result)}
                  >
                    {apps.result ? (
                      <div>
                        <ShownCheckRows
                          checks={apps.result.checks}
                          runVersion={runVersion}
                          pendingIds={appsPendingIds}
                        />
                      </div>
                    ) : null}
                  </SuiteSection>

                  <SuiteSection
                    key={`${runVersion}-tasks`}
                    title={SUITE_COPY.tasks.title}
                    description={SUITE_COPY.tasks.description}
                    state={tasks}
                    score={tasksScore}
                    catalog={shownTasksCatalog(tasksUpdateCheck)}
                    hasResult={Boolean(tasks.result)}
                  >
                    {tasks.result ? (
                      <div>
                        <UncheckedAdvice
                          unchecked={tasks.result.uncheckedAdvice}
                        />
                        <ShownCheckRows
                          checks={tasks.result.checks}
                          runVersion={runVersion}
                          pendingIds={tasksPendingIds}
                        />
                      </div>
                    ) : null}
                  </SuiteSection>

                  <SuiteSection
                    key={`${runVersion}-oauth`}
                    title={SUITE_COPY.oauth.title}
                    description={SUITE_COPY.oauth.description}
                    state={oauth}
                    score={oauthScore}
                    catalog={oauthCatalog()}
                    catalogNote="The authorization flow steps are recorded as the run proceeds."
                    hasResult={
                      Boolean(oauth.result) || Boolean(oauth.waitingForAuth)
                    }
                  >
                    {oauth.waitingForAuth ? (
                      // The sign-in prompt itself sits at the top of the run.
                      // A blocked popup is not loading: a spinner here would
                      // read as a run that never finishes.
                      <div className="flex items-center gap-2 py-3 pl-7 text-sm text-muted-foreground">
                        {oauth.popupBlocked ? (
                          <AlertTriangle
                            className="h-3.5 w-3.5 text-amber-500"
                            data-testid="conformance-oauth-suite-blocked"
                          />
                        ) : (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        )}
                        Waiting for sign-in. Use the prompt at the top of the
                        run.
                      </div>
                    ) : oauth.result ? (
                      <div>
                        <ShownOAuthStepRows
                          steps={oauth.result.steps}
                          runVersion={runVersion}
                          unscored={oauthUnscored}
                        />
                      </div>
                    ) : null}
                  </SuiteSection>

                  {backgroundRunId ? (
                    <BackgroundEvents runId={backgroundRunId} detail={background} />
                  ) : eventsConformanceEnabled ? (
                    <SuiteSection
                      key={`${runVersion}-events`}
                      title={SUITE_COPY.events.title}
                      description={SUITE_COPY.events.description}
                      state={events}
                      score={eventsScore}
                      catalog={eventsChecks}
                      hasResult={Boolean(eventsReportHere)}
                    >
                      {eventsReportHere ? (
                        <SuiteReportCases
                          suiteKind="events"
                          inlineCases={eventsReportHere.groups.flatMap(
                            (group) => group.cases,
                          )}
                          incompleteReason={
                            eventsReportHere.incompleteReason ?? null
                          }
                          load
                        />
                      ) : null}
                    </SuiteSection>
                  ) : null}
                </SuiteList>
              </div>
            )}
          </div>
        )}
      </ConformanceTabPanel>
      <OAuthPopupBlockedDialog
        open={Boolean(oauth.waitingForAuth && oauth.popupBlocked)}
        serverName={server.name}
        onOpen={openAuthorizationWindow}
        onSkip={skipOAuth}
      />
    </div>
  );
}
