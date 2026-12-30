import { TaskRecovery } from "./task-conformance-recovery";
import { useTaskConformance } from "./use-task-conformance";
import { useShownSelectionRef } from "./use-shown-selection-ref";
/** Run state, scores, and OAuth authorization for the five conformance suites. */
import { useConformanceOAuthSession } from "./use-conformance-oauth-session";
import { useConformanceDeadline } from "./use-conformance-deadline";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
// The browser entry excludes Node-only dependencies.
import {
  type McpProtocolVersion,
  type MCPOAuthReadinessId,
  pooledConformanceScore,
  scoreFromAppsResult,
  scoreFromEventsResult,
  scorableOAuthIds,
  scoreFromOAuthResult,
  scoreFromProtocolResult,
  scoreFromTasksResult,
  type ConformanceScore,
} from "@mcpjam/sdk/browser";
import type { ServerWithName } from "@/hooks/use-app-state";
import {
  trackConformanceRunTriggered,
  type ConformanceRunAnalyticsLocation,
} from "./conformance-run-analytics";
import {
  completeOAuthConformance,
  runAppsConformance,
  runEventsConformanceApi,
  runProtocolConformance,
  startOAuthConformance,
  submitOAuthConformanceCode,
  type EventsRunRequest,
} from "@/lib/apis/mcp-conformance-api";
import { deriveOAuthProfileFromServer } from "@/components/oauth/utils";
import { appsRunOptions } from "@/shared/conformance-apps-probe";
import {
  protocolRunOptions,
  tasksRunOptions,
  type ConformanceProbes,
} from "@/hooks/use-conformance-probes";
import {
  conformanceTargetKey,
  useConformanceRunVersion,
  versionErrorState,
} from "./use-conformance-run-version";
import {
  createAppsState,
  createOAuthState,
  createProtocolState,
  createTasksState,
  expiredDeferredOAuth,
  isHttpServer,
  isSelected,
  NOT_SELECTED,
  oauthStateFromResult,
  runnableSelection,
  suiteErrorMessage,
  verdictOf,
  type AppsSuiteState,
  type ConformanceSelection,
  type EventsSuiteState,
  type OAuthSuiteState,
  type ProtocolSuiteState,
  type ProtocolVersionPin,
  type TasksSuiteState,
} from "@/hooks/conformance-suite-state";
import {
  assertSavedSecretTargets,
  loadSavedClientSecret,
  oauthTargetUrl,
} from "@/lib/oauth/saved-client-secret";
import { isWebUrl, useOAuthPopupHandoff } from "@/lib/oauth/popup-handoff";
export {
  createAppsState,
  createOAuthState,
  createProtocolState,
  createTasksState,
  expiredDeferredOAuth,
  isHttpServer,
  oauthStateFromResult,
  runnableSelection,
};
export type {
  AppsSuiteState,
  ConformanceSelection,
  EventsSuiteState,
  OAuthSuiteState,
  ProtocolSuiteState,
  ProtocolVersionPin,
  SuiteState,
  SuiteStatus,
  TasksSuiteState,
} from "@/hooks/conformance-suite-state";

export interface UseConformanceRunOptions {
  taskTarget?: {projectId:string;serverId:string};
  runTimeoutSeconds?: number;
  server: ServerWithName;
  /** Where runs start from, for analytics. Defaults to the Conformance tab. */
  analyticsLocation?: ConformanceRunAnalyticsLocation;
  /** Park OAuth until the caller explicitly authorizes it. */
  deferOAuthAuthorization?: boolean;
  /** The revision the first run tests against, e.g. one picked before Run. */
  initialVersionPin?: ProtocolVersionPin;
  initialResolvedProtocolVersion?: McpProtocolVersion;
  /** What to run, as picked before Run. Absent ⇒ every check of every suite. */
  selection?: ConformanceSelection;
  /** Tools explicitly approved for checks that execute calls. */
  probes?: ConformanceProbes;
  /** The Events checks to run. Absent ⇒ Events is not selected. */
  events?: EventsRunRequest;
}

export interface UseConformanceRunResult {
  taskRecovery?: TaskRecovery;
  runTimeoutSeconds?: number;
  protocol: ProtocolSuiteState;
  apps: AppsSuiteState;
  tasks: TasksSuiteState;
  events: EventsSuiteState;
  oauth: OAuthSuiteState;
  versionPin: ProtocolVersionPin;
  resolvedProtocolVersion?: McpProtocolVersion;
  setVersionPin: (pin: ProtocolVersionPin) => void;
  /** Bumped on every fresh run — a render key for per-suite disclosure state. */
  runVersion: number;
  runAll: () => Promise<void>;
  /** Open the parked OAuth authorization popup. No-op unless parked. */
  authorizeOAuth: () => void;
  /**
   * Open the authorization page again for a suite waiting on the browser.
   * Called from a click, so a popup blocker lets it through.
   */
  openAuthorizationWindow: () => void;
  /** Stop waiting for OAuth authorization; the suite is left not scored. */
  skipOAuth: () => void;
  protocolScore?: ConformanceScore;
  appsScore?: ConformanceScore;
  tasksScore?: ConformanceScore;
  eventsScore?: ConformanceScore;
  oauthScore?: ConformanceScore;
  pooledScore?: ConformanceScore;
  /**
   * The OAuth steps this run leaves out of its score, as picked when it
   * started: they ran, and read as unscored.
   */
  oauthUnscored: readonly string[];
  isRunning: boolean;
}

export function useConformanceRun({
  taskTarget,
  server,
  analyticsLocation = "conformance_tab",
  deferOAuthAuthorization = false,
  initialVersionPin = "auto",
  initialResolvedProtocolVersion,
  selection,
  probes,
  events: eventsRequest,
  runTimeoutSeconds,
}: UseConformanceRunOptions): UseConformanceRunResult {
  const httpServer = isHttpServer(server);
  const serverConfigKey = conformanceTargetKey(server);
  const taskRecovery=useMemo(()=>new TaskRecovery(serverConfigKey,
    taskTarget && {projectId:taskTarget.projectId,serverId:taskTarget.serverId}),
    [serverConfigKey,taskTarget?.projectId,taskTarget?.serverId]);
  const [protocol, setProtocol] = useState<ProtocolSuiteState>(() =>
    createProtocolState(server),
  );
  const [apps, setApps] = useState<AppsSuiteState>(() =>
    createAppsState(server),
  );
  const [tasks, setTasks] = useState<TasksSuiteState>(() =>
    createTasksState(server),
  );
  const [events, setEvents] = useState<EventsSuiteState>({ status: "idle" });
  const [oauth, setOAuth] = useState<OAuthSuiteState>(() =>
    createOAuthState(server),
  );
  const [versionPin, setVersionPin] =
    useState<ProtocolVersionPin>(initialVersionPin);
  const resolveVersion = useConformanceRunVersion(
    server,
    initialVersionPin,
    initialResolvedProtocolVersion,
  );
  const [resolvedProtocolVersion, setResolvedProtocolVersion] =
    useState<McpProtocolVersion>();
  // Read when a run starts; the caller passes it once, before Run.
  const selectionRef = useShownSelectionRef(selection);
  // Read when the protocol suite starts, like the selection.
  const probesRef = useRef(probes);
  probesRef.current = probes;
  const eventsRequestRef = useRef(eventsRequest);
  eventsRequestRef.current = eventsRequest;
  const [oauthUnscored, setOAuthUnscored] = useState<readonly string[]>([]);
  const [runVersion, setRunVersion] = useState(0);

  const activeServerNameRef = useRef(server.name);
  const latestRunTokenRef = useRef(0);
  const oauthListenerCleanupRef = useRef<(() => void) | null>(null);
  /** The parked authorization step, when `deferOAuthAuthorization` holds one. */
  const pendingOAuthRef = useRef<{
    sessionId: string;
    authorizationUrl: string;
    runToken: number;
    serverName: string;
  } | null>(null);

  const clearOAuthListeners = useCallback(() => {
    oauthListenerCleanupRef.current?.();
    oauthListenerCleanupRef.current = null;
  }, []);

  const { remember: rememberSession, forget: forgetSession, cancel: cancelSession } = useConformanceOAuthSession();
  const authorizationPopup = useOAuthPopupHandoff();
  const deadline = useConformanceDeadline((message) => {
    authorizationPopup.expire();
    cancelSession();
    latestRunTokenRef.current += 1;
    pendingOAuthRef.current = null;
    clearOAuthListeners();
    const expire = <T extends { status: string }>(state: T): T =>
      state.status === "running" || state.status === "needs-authorization"
        ? { ...state, status: "error", error: message, verdict: "incomplete", waitingForAuth: false }
        : state;
    setProtocol(expire); setApps(expire); setEvents(expire); setTasks(state=>{
      const result=taskRecovery.preview;
      return state.status==="running" && result ? {status:"done",result,verdict:verdictOf(result)} : expire(state);
    });
    void taskRecovery.finish(); setOAuth((state) => expiredDeferredOAuth(state) ?? expire(state));
  });
  const { clear: clearDeadline, budget: runBudget, isExpired } = deadline;

  const beginRun = useCallback(() => {
    clearDeadline();
    cancelSession();
    latestRunTokenRef.current += 1;
    pendingOAuthRef.current = null;
    clearOAuthListeners();
    return latestRunTokenRef.current;
  }, [clearOAuthListeners, clearDeadline, cancelSession]);

  const isRunActive = useCallback(
    (runToken: number, serverName: string) =>
      latestRunTokenRef.current === runToken &&
      activeServerNameRef.current === serverName && !isExpired(),
    [isExpired],
  );

  const skippedOAuthRunTokenRef = useRef<number | null>(null);

  // Skipping OAuth leaves other suites active but blocks late OAuth results.
  const isOAuthRunActive = useCallback(
    (runToken: number, serverName: string) =>
      isRunActive(runToken, serverName) &&
      skippedOAuthRunTokenRef.current !== runToken,
    [isRunActive, runBudget],
  );

  const serverRef = useRef(server);
  serverRef.current = server;

  const resetStates = useCallback(
    (serverName?: string) => {
      const effectiveServerName = serverName ?? activeServerNameRef.current;
      const currentServer = serverRef.current;
      clearDeadline();
      cancelSession();
      latestRunTokenRef.current += 1;
      pendingOAuthRef.current = null;
      clearOAuthListeners();
      setResolvedProtocolVersion(undefined);
      setRunVersion((value) => value + 1);
      setProtocol(createProtocolState(currentServer));
      setApps(createAppsState(currentServer));
      setTasks(createTasksState(currentServer));
      setEvents({ status: "idle" });
      setOAuth(createOAuthState(currentServer));
      activeServerNameRef.current = effectiveServerName;
      return latestRunTokenRef.current;
    },
    [clearOAuthListeners, clearDeadline, cancelSession],
  );

  const resume = useCallback((version?: McpProtocolVersion) => {
    const token = beginRun();
    setRunVersion(value => value + 1);
    setProtocol(NOT_SELECTED);
    setApps(NOT_SELECTED);
    setEvents(NOT_SELECTED);
    setOAuth(NOT_SELECTED);
    setResolvedProtocolVersion(version);
    return token;
  }, [beginRun]);
  const runTasks = useTaskConformance({
    serverName: server.name, taskRecovery, resetStates, isRunActive, runBudget,
    setTasks, resume, startDeadline: deadline.start,
  });

  useEffect(
    () => () => {
      latestRunTokenRef.current += 1;
      clearOAuthListeners();
    },
    [clearOAuthListeners],
  );

  const runProtocol = useCallback(
    async (
      runToken: number,
      serverName: string,
      options: Parameters<typeof runProtocolConformance>[1],
    ) => {
      if (!httpServer || !isRunActive(runToken, serverName)) return;
      setProtocol({ status: "running" });
      try {
        const { result } = await runProtocolConformance(serverName, { ...options, ...runBudget() });
        if (!isRunActive(runToken, serverName)) return;
        setProtocol({ status: "done", result, verdict: verdictOf(result) });
      } catch (err) {
        if (!isRunActive(runToken, serverName)) return;
        setProtocol({ status: "error", error: suiteErrorMessage(err) });
      }
    },
    [httpServer, isRunActive, runBudget],
  );

  const runApps = useCallback(
    async (
      runToken: number,
      serverName: string,
      options: Parameters<typeof runAppsConformance>[1],
    ) => {
      if (!isRunActive(runToken, serverName)) return;
      setApps({ status: "running" });
      try {
        const { result } = await runAppsConformance(serverName, { ...options, ...runBudget() });
        if (!isRunActive(runToken, serverName)) return;
        setApps({ status: "done", result, verdict: verdictOf(result) });
      } catch (err) {
        if (!isRunActive(runToken, serverName)) return;
        setApps({ status: "error", error: suiteErrorMessage(err) });
      }
    },
    [isRunActive, runBudget],
  );

  const runEvents = useCallback(
    async (
      runToken: number,
      serverName: string,
      options: Parameters<typeof runEventsConformanceApi>[1],
    ) => {
      if (!isRunActive(runToken, serverName)) return;
      setEvents({ status: "running" });
      try {
        const response = await runEventsConformanceApi(serverName, { ...options, ...runBudget() });
        if (!isRunActive(runToken, serverName)) return;
        // Hosted answers with a run of its own, which its page follows.
        if (!("result" in response))
          throw new Error("The Events checks returned no results.");
        const { result } = response;
        setEvents({ status: "done", result, verdict: verdictOf(result) });
      } catch (err) {
        if (!isRunActive(runToken, serverName)) return;
        setEvents({ status: "error", error: suiteErrorMessage(err) });
      }
    },
    [isRunActive, runBudget],
  );

  const pollOAuthComplete = useCallback(
    async (sessionId: string, runToken: number, serverName: string) => {
      const MAX_POLLS = 10;
      for (let i = 0; i < MAX_POLLS; i++) {
        if (!isOAuthRunActive(runToken, serverName)) return;
        try {
          const poll = await completeOAuthConformance(sessionId, ...(runBudget().signal ? [{ signal: runBudget().signal }] : []));
          if (!isOAuthRunActive(runToken, serverName)) return;
          if (poll.phase === "complete" && poll.result) {
            forgetSession();
            setOAuth(oauthStateFromResult(poll.result));
            return;
          }
        } catch (err) {
          if (!isOAuthRunActive(runToken, serverName)) return;
          setOAuth({
            status: "error",
            error: err instanceof Error ? err.message : String(err),
          });
          return;
        }
      }

      if (!isOAuthRunActive(runToken, serverName)) return;
      setOAuth({
        status: "error",
        error:
          "The OAuth checks took too long to finish. Run the checks again.",
      });
    },
    [isOAuthRunActive, runBudget, forgetSession],
  );

  const handleOAuthCallback = useCallback(
    async (
      sessionId: string,
      callback: Omit<Parameters<typeof submitOAuthConformanceCode>[0], "sessionId">,
      runToken: number,
      serverName: string,
    ) => {
      if (!isOAuthRunActive(runToken, serverName)) return;
      try {
        await submitOAuthConformanceCode({ sessionId, ...callback }, ...(runBudget().signal ? [{ signal: runBudget().signal }] : []));
        if (!isOAuthRunActive(runToken, serverName)) return;
        setOAuth((prev) => ({
          ...prev,
          waitingForAuth: false,
          status: "running",
        }));
        await pollOAuthComplete(sessionId, runToken, serverName);
      } catch (err) {
        if (!isOAuthRunActive(runToken, serverName)) return;
        setOAuth({
          status: "error",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [isOAuthRunActive, pollOAuthComplete, runBudget],
  );

  /** Listen for the popup callback on both supported browser channels. */
  const beginOAuthAuthorization = useCallback(
    (
      sessionId: string,
      authorizationUrl: string,
      runToken: number,
      serverName: string,
    ) => {
      if (!isWebUrl(authorizationUrl)) {
        setOAuth({
          status: "error",
          error:
            "This server's authorization URL is not an http or https address, so it was not opened. Fix the authorization URL in its OAuth metadata, then run again.",
        });
        return;
      }
      // Only the first answer whose `state` matches this request counts. A
      // popup that reads as closed is not a failure: COOP makes that happen
      // straight away, so the run deadline decides when to give up.
      const handoff = authorizationPopup.start({
        authorizationUrl,
        flow: "conformance",
        onResult: (message) => {
          cleanup();
          if (message.error) {
            if (!isOAuthRunActive(runToken, serverName)) return;
            cancelSession();
            setOAuth({
              status: "error",
              // The client can't check `iss` here (the runner holds the
              // issuer), so the provider's own error text stays unshown.
              error:
                "Sign-in didn't finish. Run the checks again.",
            });
            return;
          }
          if (!message.code) return;
          const { code, state, iss, codeParameterCount, stateParameterCount } = message;
          void handleOAuthCallback(
            sessionId,
            { code, state: state ?? undefined, iss, codeParameterCount, stateParameterCount },
            runToken,
            serverName,
          );
        },
      });
      const popup = handoff.popup;
      setOAuth({
        status: "running",
        sessionId,
        waitingForAuth: true,
        authorizationUrl,
        popupBlocked: !popup,
      });

      const cleanup = () => {
        handoff.cancel();
        if (oauthListenerCleanupRef.current === cleanup) {
          oauthListenerCleanupRef.current = null;
        }
      };
      oauthListenerCleanupRef.current = cleanup;
    },
    [authorizationPopup.start, cancelSession, handleOAuthCallback, isOAuthRunActive],
  );

  const runOAuth = useCallback(
    async (
      runToken: number,
      currentServer: ServerWithName,
      protocolVersion: McpProtocolVersion,
      readinessIds?: MCPOAuthReadinessId[],
      // Taken at run start, like the other suites: later Settings edits miss it.
      scopeProbe?: ConformanceProbes["insufficientScopeProbe"],
    ) => {
      if (!isHttpServer(currentServer) || !isRunActive(runToken, currentServer.name)) return;

      const serverName = currentServer.name;
      setOAuth({ status: "running" });

      try {
        const profile = deriveOAuthProfileFromServer(currentServer);
        // Both modes return authorization codes to the inspector callback.
        const callbackOrigin = window.location.origin;

        const saved =
          profile.clientSecret || !profile.clientId
            ? undefined
            : await loadSavedClientSecret(currentServer);
        if (!isRunActive(runToken, serverName)) return;
        if (saved) assertSavedSecretTargets(serverName, saved);
        const serverUrl = oauthTargetUrl(currentServer, profile.serverUrl);
        const baseProfile = serverUrl
          ? {
              serverUrl,
              registrationStrategy: profile.registrationStrategy,
              clientId: profile.clientId || undefined,
              clientSecret: profile.clientSecret || saved?.clientSecret,
              scopes: profile.scopes || undefined,
              customHeaders: profile.customHeaders.length
                ? profile.customHeaders
                : undefined,
            }
          : undefined;

        const startResult = await startOAuthConformance({
          ...runBudget(),
          serverNameOrId: serverName,
          oauthProfile: { ...baseProfile, protocolVersion },
          callbackOrigin,
          readinessIds,
          ...(scopeProbe ? { insufficientScopeProbe: scopeProbe } : {}),
        });

        if (!isRunActive(runToken, serverName)) return;

        if (startResult.phase === "complete" && startResult.result) {
          setOAuth(oauthStateFromResult(startResult.result));
          return;
        }

        if (
          startResult.phase === "authorization_needed" &&
          startResult.sessionId &&
          startResult.authorizationUrl
        ) {
          const { sessionId, authorizationUrl } = startResult;
          if (runBudget().runTimeoutSeconds !== undefined) rememberSession(sessionId);
          if (deferOAuthAuthorization) {
            pendingOAuthRef.current = {
              sessionId,
              authorizationUrl,
              runToken,
              serverName,
            };
            setOAuth({
              status: "needs-authorization",
              sessionId,
              authorizationUrl,
            });
            return;
          }
          beginOAuthAuthorization(
            sessionId,
            authorizationUrl,
            runToken,
            serverName,
          );
        }
      } catch (err) {
        if (!isRunActive(runToken, currentServer.name)) return;
        setOAuth({
          status: "error",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [beginOAuthAuthorization, deferOAuthAuthorization, isRunActive, runBudget, rememberSession],
  );

  const authorizeOAuth = useCallback(() => {
    const pending = pendingOAuthRef.current;
    if (!pending) return;
    if (!isRunActive(pending.runToken, pending.serverName)) return;
    pendingOAuthRef.current = null;
    beginOAuthAuthorization(
      pending.sessionId,
      pending.authorizationUrl,
      pending.runToken,
      pending.serverName,
    );
  }, [beginOAuthAuthorization, isRunActive]);

  const openAuthorizationWindow = useCallback(() => {
    if (!oauth.waitingForAuth || !oauth.authorizationUrl) return;
    const popup = authorizationPopup.reopen();
    setOAuth((prev) =>
      prev.waitingForAuth ? { ...prev, popupBlocked: !popup } : prev,
    );
  }, [authorizationPopup.reopen, oauth.authorizationUrl, oauth.waitingForAuth]);

  // The listeners for the code stay unwired after a skip, so a consent that
  // completes late in another tab cannot resurrect the suite.
  const skipOAuth = useCallback(() => {
    cancelSession();
    skippedOAuthRunTokenRef.current = latestRunTokenRef.current;
    pendingOAuthRef.current = null;
    clearOAuthListeners();
    setOAuth({
      status: "unavailable",
      unavailableReason: "OAuth was skipped, so it is not scored for this run.",
      skipped: true,
    });
  }, [clearOAuthListeners, cancelSession]);

  const runAll = useCallback(async () => {
    const runToken = beginRun();
    taskRecovery.start();
    deadline.start(runTimeoutSeconds);
    const currentServer = server;
    const httpServerNow = isHttpServer(currentServer);

    const selection = selectionRef.current;
    const probes = probesRef.current ?? {};
    const eventsRequest = eventsRequestRef.current;
    const selected = runnableSelection(selection, versionPin);
    // Count only a run that starts a suite: protocol and OAuth need HTTP.
    if (
      isSelected(selected?.apps) ||
      isSelected(selected?.tasks) ||
      eventsRequest ||
      (httpServerNow &&
        (isSelected(selected?.protocol) || selected?.oauth !== false))
    ) {
      trackConformanceRunTriggered(analyticsLocation);
    }
    setOAuthUnscored(scorableOAuthIds(selected?.oauthUnscored));
    setRunVersion((value) => value + 1);
    setResolvedProtocolVersion(undefined);
    setProtocol(
      httpServerNow
        ? isSelected(selected?.protocol)
          ? { status: "running" }
          : NOT_SELECTED
        : createProtocolState(currentServer),
    );
    setApps(isSelected(selected?.apps) ? { status: "running" } : NOT_SELECTED);
    setTasks(
      isSelected(selected?.tasks) ? { status: "running" } : NOT_SELECTED,
    );
    setEvents(eventsRequest ? { status: "running" } : NOT_SELECTED);
    setOAuth(
      httpServerNow
        ? selected?.oauth !== false
          ? { status: "running" }
          : NOT_SELECTED
        : createOAuthState(currentServer),
    );
    let resolved: McpProtocolVersion | undefined;
    let loginRequired = false;
    try {
      resolved = await resolveVersion(currentServer, versionPin, runBudget());
    } catch (e) {
      if (!isRunActive(runToken, currentServer.name)) return;
      const state = versionErrorState(e, suiteErrorMessage(e));
      if (httpServerNow && selected?.oauth !== false) setOAuth(state);
      loginRequired = state.verdict === "incomplete";
      if (!loginRequired) {
        if (httpServerNow && isSelected(selected?.protocol)) setProtocol(state);
        if (isSelected(selected?.apps)) setApps(state);
        if (isSelected(selected?.tasks)) setTasks(state);
        if (eventsRequest) setEvents(state);
        return;
      }
    }
    if (!isRunActive(runToken, currentServer.name)) return;
    setResolvedProtocolVersion(resolved);
    const pin = resolved ?? versionPin;
    const picked = runnableSelection(selection, pin);
    setOAuthUnscored(scorableOAuthIds(picked?.oauthUnscored));
    const promises: Promise<void>[] = [];
    if (httpServerNow) {
      if (isSelected(picked?.protocol)) {
        promises.push(
          runProtocol(
            runToken,
            currentServer.name,
            protocolRunOptions(probes, picked, pin),
          ),
        );
      } else {
        setProtocol(NOT_SELECTED);
      }
    }
    if (isSelected(picked?.apps)) {
      promises.push(
        runApps(runToken, currentServer.name, {
          ...appsRunOptions(probes.uiToolResultProbe, picked?.apps, pin),
        }),
      );
    } else {
      setApps(NOT_SELECTED);
    }
    if (isSelected(picked?.tasks)) {
      promises.push(
        runTasks(runToken, currentServer.name, {
          ...tasksRunOptions(probes, picked),
          protocolVersion: pin === "auto" ? undefined : pin,
        }),
      );
    } else {
      setTasks(NOT_SELECTED);
    }
    if (eventsRequest) {
      promises.push(
        runEvents(runToken, currentServer.name, {
          ...eventsRequest,
          ...(pin === "auto" ? {} : { protocolVersion: pin }),
        }),
      );
    }
    if (httpServerNow) {
      if (picked?.oauth !== false && resolved) {
        promises.push(
          runOAuth(
            runToken,
            currentServer,
            resolved,
            picked?.oauthAdvice,
            probes.insufficientScopeProbe,
          ),
        );
      } else if (!loginRequired) {
        setOAuth(NOT_SELECTED);
      }
    }

    await Promise.allSettled(promises);
  }, [
    analyticsLocation,
    beginRun,
    taskRecovery,
    deadline.start,
    runTimeoutSeconds,
    isRunActive,
    resolveVersion, runBudget,
    runApps,
    runEvents,
    runOAuth,
    runProtocol,
    runTasks,
    server,
    versionPin,
  ]);

  // Pool counts across suites rather than averaging their percentages.
  const protocolScore = useMemo(
    () =>
      protocol.result ? scoreFromProtocolResult(protocol.result) : undefined,
    [protocol.result],
  );
  const appsScore = useMemo(
    () => (apps.result ? scoreFromAppsResult(apps.result) : undefined),
    [apps.result],
  );
  const tasksScore = useMemo(
    () => (tasks.result ? scoreFromTasksResult(tasks.result) : undefined),
    [tasks.result],
  );
  const eventsScore = useMemo(
    () => (events.result ? scoreFromEventsResult(events.result) : undefined),
    [events.result],
  );
  const oauthScore = useMemo(
    () =>
      oauth.result
        ? scoreFromOAuthResult(oauth.result, {
            unscoredCheckIds: oauthUnscored,
          })
        : undefined,
    [oauth.result, oauthUnscored],
  );
  // The suite's badge follows its score once steps are left out of it: a
  // failure in an unscored step must not read FAILED beside a passing score.
  // A not-applicable flow is "unavailable" and keeps its own treatment.
  const oauthShown = useMemo<OAuthSuiteState>(
    () =>
      oauth.status === "done" && oauthUnscored.length > 0 && oauthScore
        ? { ...oauth, verdict: oauthScore.outcome }
        : oauth,
    [oauth, oauthUnscored, oauthScore],
  );
  const pooledScore = useMemo(() => {
    const parts = [protocolScore, appsScore, tasksScore, eventsScore, oauthScore].filter(
      (part): part is ConformanceScore => part !== undefined,
    );
    const incomplete = [protocol, apps, tasks, events, oauth].some((suite) => suite.verdict === "incomplete" && !suite.result);
    if (!parts.length && !incomplete) return undefined;
    const pooled = pooledConformanceScore(parts);
    return incomplete && pooled.outcome !== "failed" ? { ...pooled, outcome: "incomplete" as const } : pooled;
  }, [protocolScore, appsScore, tasksScore, eventsScore, oauthScore, protocol, apps, tasks, events, oauth]);

  const isRunning =
    protocol.status === "running" ||
    apps.status === "running" ||
    tasks.status === "running" ||
    events.status === "running" ||
    oauth.status === "running";

  useEffect(() => {
    if (!isRunning && oauth.status !== "needs-authorization") clearDeadline();
  }, [isRunning, oauth.status, clearDeadline, runVersion]);

  return {
    taskRecovery,
    runTimeoutSeconds: deadline.runTimeoutSeconds,
    protocol,
    apps,
    tasks,
    events,
    oauth: oauthShown,
    versionPin,
    resolvedProtocolVersion,
    setVersionPin,
    runVersion,
    runAll,
    authorizeOAuth,
    openAuthorizationWindow,
    skipOAuth,
    protocolScore,
    appsScore,
    tasksScore,
    eventsScore,
    oauthScore,
    pooledScore,
    oauthUnscored,
    isRunning,
  };
}
