import { useTaskServerRecovery } from "@/hooks/use-task-server-recovery";
/**
 * The Conformance page: picks the server, opens the setup steps and a
 * server's Settings, lists servers with runs, and hands each run to
 * `ConformanceContent`.
 */

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import {
  mergeConformanceInputs,
  useConformanceInputs,
} from "@/hooks/use-conformance-inputs";
import { Button } from "@mcpjam/design-system/button";
import type { BrowserSuite, EventsStart } from "@/lib/apis/mcp-conformance-api";
import { isHostedMode } from "@/lib/apis/mode-client";
import type { McpProtocolVersion } from "@mcpjam/sdk/browser";
import type { ServerWithName } from "@/hooks/use-app-state";
import type {
  ConformanceSelection,
  ProtocolVersionPin,
} from "@/hooks/use-conformance-run";
import {
  isHttpServer,
  isSelected,
  runnableSelection,
} from "@/hooks/conformance-suite-state";
import {
  hasNewProtocolInputs,
  withoutTaskAnswersCheck,
} from "@/shared/conformance-settings";
import {
  CONFORMANCE_RUN_PARAM,
  CONFORMANCE_SETUP_PARAM,
  useAppNavigate,
  useCurrentLocationParts,
} from "@/lib/app-navigation";
import { toast } from "@/lib/toast";
import type { ConformancePersistConfig } from "@/components/conformance/PersistConformanceRun";
import {
  ConformanceHeader,
  ConformancePreRun,
  ConformanceTabPanel,
  NO_SERVERS_MESSAGE,
  RUN_LABEL,
  type ConformanceView,
} from "./ConformancePageChrome";
import type { ConformanceRunListItem } from "./ConformanceHistory";
import {
  ConformanceContent,
  type ConformanceConnectServer,
} from "./ConformancePanel";
import { ConformanceServerList } from "./ConformanceServerList";
import type { ConformanceDefaults } from "@/hooks/use-conformance-server-data";
import type { ConformanceProbes } from "@/hooks/use-conformance-probes";
import { ConformanceDefaultsError } from "./ConformanceDefaultsError";
import { ConformanceSettings } from "./ConformanceSettings";
import { ConformanceSetup } from "./ConformanceSetup";
import { useDropSetupParam } from "./use-drop-setup-param";
import {
  useEventsConformanceEnabled,
  useEventsPushAndShouldsEnabled,
  useTasksUpdateCheckEnabled,
} from "./conformance-catalogs";
import { savedEventsRequest, useHostedEventsLaunch } from "./events-request";
import { track } from "@/lib/analytics";
import { ConformanceRunRequestContext } from "./conformance-run-request";
import {
  dropStoredTasksOverrides,
  probesAfterRun,
  useConformanceProbeStore,
} from "@/hooks/use-conformance-probes";

import { useConformanceServerSelection } from "./use-conformance-server-selection";

type RunOptions = {
  arriving?: boolean;
  resolvedVersion?: McpProtocolVersion;
  previousVersion?: McpProtocolVersion;
};

export function ConformanceTab({
  server,
  persist,
  serverIdFor,
  servers,
  onSelectServer,
  onConnectServer,
  onEditServer,
  history,
  serverDefaults,
  serverInputs,
  onLoadServerDefaults,
  isSavedServer,
  serverTimeouts,
  onSaveServerTimeout,
  serverDefaultsLoaded = true,
  onSaveServerDefaults,
  lastRuns,
  findPendingTask,
  onViewRun,
  projectServerNames,
  projectServersLoading,
  serverIcons,
}: {
  server?: ServerWithName | null;
  persist?: ConformancePersistConfig;
  serverIdFor?: (name: string) => string | undefined;
  /**
   * The project's servers, offered in the page's picker whether or not they
   * are connected: Run connects the selection first. Omit to hide the picker.
   */
  servers?: ServerWithName[];
  onSelectServer?: (name: string) => void;
  /** Connects a server in the background when Run is clicked on it. */
  onConnectServer?: ConformanceConnectServer;
  /** Opens a server's connection settings, after a failed connect. */
  onEditServer?: (name: string) => void;
  /** The History tab's content. Omit to hide the tab. */
  history?: ReactNode;
  /** Each server's saved default checks, by server name. */
  serverDefaults?: Record<string, ConformanceSelection>;
  serverInputs?: Record<string, ConformanceProbes>;
  isSavedServer?: (name: string) => boolean;
  onLoadServerDefaults?: (serverName: string) => Promise<ConformanceDefaults>;
  serverTimeouts?: Record<string, number>;
  onSaveServerTimeout?: (serverName: string, seconds: number | null) => Promise<void>;
  /** False while `serverDefaults` is still loading: nothing runs on a guess. */
  serverDefaultsLoaded?: boolean;
  /** Saves a server's default checks. Omit to hide Settings. */
  onSaveServerDefaults?: (
    serverName: string,
    selection: ConformanceSelection,
    inputs?: ConformanceProbes,
  ) => Promise<void>;
  /** Each server's latest saved run, by server name, for the home list. */
  lastRuns?: Record<string, ConformanceRunListItem>;
  findPendingTask?: () => Promise<string | undefined>;
  /** Opens a saved run's page. */
  onViewRun?: (runId: string) => void;
  /** Every server saved in the project, for the setup's picker. */
  projectServerNames?: readonly string[];
  /** The project's server list has not arrived yet. */
  projectServersLoading?: boolean;
  /** Each server's logo URL, by server name, where one is known. */
  serverIcons?: Record<string, string>;
}) {
  // The tab lives in the URL (`?view=history`, which a run's page links back
  // with), so a refresh, Back/Forward and the sidebar's plain `/conformance`
  // all land on the tab the address names. Both hooks work with or without a
  // router.
  const location = useCurrentLocationParts();
  const navigate = useAppNavigate();
  const view: ConformanceView =
    new URLSearchParams(location.search).get("view") === "history"
      ? "history"
      : "overview";
  const changeView = (next: ConformanceView) => {
    if (next === view) return;
    const params = new URLSearchParams(location.search);
    if (next === "history") params.set("view", "history");
    else params.delete("view");
    const query = params.toString();
    navigate(
      `${location.pathname}${query ? `?${query}` : ""}${location.hash}`,
      {
        replace: true,
      },
    );
  };
  const showHistory = history !== undefined;
  // Home's checklist opens setup via `?setup=1`.
  const [setupTarget, setSetupTarget] = useState<{
    serverName?: string;
    version?: McpProtocolVersion;
    defaults?: ConformanceDefaults;
  } | null>(() =>
    new URLSearchParams(location.search).has(CONFORMANCE_SETUP_PARAM) ? {} : null,
  );
  const tasksUpdateCheckEnabled = useTasksUpdateCheckEnabled();
  const eventsEnabled = useEventsConformanceEnabled();
  const pushAndShoulds = useEventsPushAndShouldsEnabled();
  const launchEvents = useHostedEventsLaunch();
  useDropSetupParam(location, navigate);
  const [start, setStart] = useState<{
    id: number;
    serverName: string;
    versionPin: ProtocolVersionPin;
    resolvedProtocolVersion?: McpProtocolVersion;
    selection: ConformanceSelection;
    inputs?: ConformanceProbes;
    events?: EventsStart;
  } | null>(null);
  // Which start already ran: switching servers and back must not run again.
  const startedIdRef = useRef(0);
  // Bumped to send a finished run's view back to the page's home: its key
  // changes, so it mounts fresh, on the server list.
  const [homeVersion, setHomeVersion] = useState(0);
  // The tab a run was started from, so the run's Back returns there.
  const [runFrom, setRunFrom] = useState<ConformanceView>("overview");
  // The server whose Conformance Settings are open, over the run view.
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  // The tools each server's checks may call: set in step 2, and
  // used by every later run of that server, Run again included.
  const { probesFor: sessionProbesFor, setProbes } = useConformanceProbeStore();
  const probesFor = useConformanceInputs(serverInputs, sessionProbesFor);
  // Defaults changed here while their save is in flight: Run again right
  // after a change in Settings must already run the new checks. Each entry
  // goes once its save settles, so the saved rows (a teammate's changes
  // included) are what the page reads after that.
  const [changedDefaults, setChangedDefaults] = useState<
    Record<string, ConformanceSelection>
  >({});
  const savedTimeoutFor = (name: string) =>
    serverTimeouts && Object.hasOwn(serverTimeouts, name)
      ? serverTimeouts[name]
      : undefined;
  const timeoutKeyFor = (name: string) =>
    JSON.stringify([persist?.projectId ?? null, name]);
  const [changedTimeouts, setChangedTimeouts] = useState<Record<string, {
    projectId: string | null;
    serverName: string;
    seconds: number | null;
  }>>({});
  useEffect(() => {
    track("conformance_tab_viewed", { location: "conformance_tab" });
  }, []);
  useEffect(() => {
    setChangedTimeouts((previous) => {
      const pending = Object.fromEntries(
        Object.entries(previous).filter(([, entry]) => {
          if (entry.projectId !== (persist?.projectId ?? null)) return false;
          const saved = serverTimeouts && Object.hasOwn(serverTimeouts, entry.serverName)
            ? serverTimeouts[entry.serverName]
            : null;
          return entry.seconds !== saved;
        }),
      );
      return Object.keys(pending).length === Object.keys(previous).length
        ? previous
        : pending;
    });
  }, [serverTimeouts, persist?.projectId]);
  // The timeout is set in a server's Settings, which only a saved project
  // server has. Every other run (an unsaved server, or no project) takes the
  // default, the most a run may take anyway.
  const timeoutFor = (name: string) => {
    const changed = changedTimeouts[timeoutKeyFor(name)];
    if (changed) return changed.seconds ?? undefined;
    return savedTimeoutFor(name);
  };
  // Settings offers the timeout only where it can be saved. The change counts
  // before its save lands, as `saveDefaults` does: Back works while the
  // timeout saves, so Run again right after must already run with it. A save
  // that fails takes its entry back, unless a later change owns it by then.
  const saveTimeout = onSaveServerTimeout
    ? async (name: string, seconds: number | null) => {
        const key = timeoutKeyFor(name);
        const entry = {
          projectId: persist?.projectId ?? null,
          serverName: name,
          seconds,
        };
        setChangedTimeouts((previous) => ({ ...previous, [key]: entry }));
        try {
          await onSaveServerTimeout(name, seconds);
        } catch (error) {
          setChangedTimeouts((previous) => {
            if (previous[key] !== entry) return previous;
            const { [key]: _failed, ...rest } = previous;
            return rest;
          });
          throw error;
        }
      }
    : undefined;
  const defaultsFor = (serverName: string) =>
    Object.hasOwn(changedDefaults, serverName)
      ? changedDefaults[serverName]
      : serverDefaults && Object.hasOwn(serverDefaults, serverName)
        ? serverDefaults[serverName]
        : undefined;
  const saveDefaults = onSaveServerDefaults
    ? (
        serverName: string,
        selection: ConformanceSelection,
        inputs?: ConformanceProbes,
      ) => {
        if (inputs) setProbes(serverName, inputs);
        setChangedDefaults((prev) => ({ ...prev, [serverName]: selection }));
        const settle = () =>
          setChangedDefaults((prev) => {
            // A later change owns the entry now.
            if (prev[serverName] !== selection) return prev;
            const { [serverName]: _settled, ...rest } = prev;
            return rest;
          });
        return (
          isSavedServer && !isSavedServer(serverName)
            ? Promise.resolve()
            : // The log level advice's own tool goes too, "Not set" included:
              // a saved value wins over this browser's (see
              // `mergeConformanceInputs`).
              onSaveServerDefaults(serverName, selection, inputs).then(() => {
                // Convex holds the Tasks picks now, so the ones an older
                // build left in this browser can go. A failed save keeps them.
                if (inputs?.tasksOverrides !== undefined)
                  dropStoredTasksOverrides(serverName);
              })
        ).then(settle, (error: unknown) => {
          settle();
          throw error;
        });
      }
    : undefined;
  // `?view=history` can outlive the History tab, e.g. a run link opened where
  // no history is passed. With the tabs hidden there would be no way back.
  const activeView: ConformanceView = showHistory ? view : "overview";

  const { selectionIsOffered, selectionIsReconnecting } =
    useConformanceServerSelection(server, servers, onSelectServer);
  useTaskServerRecovery(start || setupTarget ? undefined : findPendingTask, onSelectServer, server?.name);

  /** The suites besides Events that have a check to run on this version. */
  const otherSuitesFor = (
    serverName: string,
    selection: ConformanceSelection,
    version: ProtocolVersionPin,
  ): BrowserSuite[] => {
    const target = servers?.find((offered) => offered.name === serverName);
    const hasHttpSuites = !target || isHttpServer(target);
    const checks = runnableSelection(
      tasksUpdateCheckEnabled ? selection : withoutTaskAnswersCheck(selection),
      version,
    );
    return [
      ...(hasHttpSuites && isSelected(checks?.protocol)
        ? (["protocol"] as const)
        : []),
      ...(isSelected(checks?.apps) ? (["apps"] as const) : []),
      ...(isSelected(checks?.tasks) ? (["tasks"] as const) : []),
      ...(hasHttpSuites && checks?.oauth !== false
        ? (["oauth"] as const)
        : []),
    ];
  };
  /** False when the run opened on its own page instead of this one. */
  const beginRun = (
    serverName: string,
    versionPin: ProtocolVersionPin,
    selection: ConformanceSelection,
    inputs?: ConformanceProbes,
    resolvedProtocolVersion?: McpProtocolVersion,
    events?: EventsStart,
  ): boolean => {
    // Hosted runs Events in the background. With no other suite to run here,
    // or when a retry found the run already started, its saved page shows it.
    if (
      events &&
      "runId" in events &&
      (events.reused ||
        otherSuitesFor(
          serverName,
          selection,
          resolvedProtocolVersion ?? versionPin,
        ).length === 0)
    ) {
      if (onViewRun) onViewRun(events.runId);
      else changeView("history");
      return false;
    }
    onSelectServer?.(serverName);
    setStart((prev) => ({
      id: (prev?.id ?? 0) + 1,
      serverName,
      versionPin,
      resolvedProtocolVersion,
      events,
      selection,
      inputs,
    }));
    return true;
  };
  const startRun = (
    serverName: string,
    versionPin: ProtocolVersionPin,
    selection: ConformanceSelection,
    inputs?: ConformanceProbes,
    resolvedProtocolVersion?: McpProtocolVersion,
    events?: EventsStart,
  ) => {
    if (
      versionPin !== "auto" &&
      !events &&
      otherSuitesFor(
        serverName,
        selection,
        resolvedProtocolVersion ?? versionPin,
      ).length === 0
    ) {
      toast.error(
        "No selected checks can run on this protocol version. Open Run conformance checks to choose checks.",
      );
      return;
    }
    if (
      beginRun(
        serverName,
        versionPin,
        selection,
        inputs,
        resolvedProtocolVersion,
        events,
      )
    )
      changeView("overview");
  };
  const [loadingDefaults, setLoadingDefaults] = useState(false);
  /** The server whose run is waiting on its defaults, for its card. */
  const [startingServer, setStartingServer] = useState<string | null>(null);
  /** The server a run is connecting before it starts, for its card. */
  const [connectingServer, setConnectingServer] = useState<string | null>(null);
  const [failedRequest, setFailedRequest] = useState<{
    name: string;
    pin?: ProtocolVersionPin;
    options?: RunOptions;
    /** Why the Events checks did not start, when that is what failed. */
    message?: string;
  } | null>(null);
  const readDefaults = (name: string): Promise<ConformanceDefaults> =>
    onLoadServerDefaults &&
    !(isSavedServer && !isSavedServer(name) && !projectServersLoading)
      ? onLoadServerDefaults(name).then((defaults) => ({
          ...defaults,
          inputs: mergeConformanceInputs(defaults.inputs, sessionProbesFor(name)),
        }))
      : Promise.resolve({
          selection:
            defaultsFor(name) ??
            (start?.serverName === name ? start.selection : {}),
          inputs: probesFor(name),
        });
  /** The Events part of a run that starts from the saved picks. */
  const savedEventsStart = async (
    name: string,
    pin: ProtocolVersionPin,
    defaults: ConformanceDefaults,
  ): Promise<EventsStart | undefined> => {
    if (!eventsEnabled) return undefined;
    // The last run here may hold what is not saved, such as a POST trigger.
    if (
      start?.serverName === name &&
      start.events &&
      "checkIds" in start.events
    )
      return start.events;
    const request = savedEventsRequest({
      projectId: persist?.projectId,
      serverName: name,
      input: defaults.inputs.eventsInput,
      posts: defaults.eventPosts,
      pushAndShoulds,
    });
    if (!request || !isHostedMode()) return request;
    return launchEvents(name, request, {
      ...(pin === "auto" ? {} : { protocolVersion: pin }),
      otherSuites: otherSuitesFor(name, defaults.selection, pin),
      runTimeoutSeconds: timeoutFor(name),
    });
  };
  const mounted = useRef(true);
  const requestId = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const requestDefaults = async (
    name: string,
    pin?: ProtocolVersionPin,
    options?: RunOptions,
  ) => {
    const id = ++requestId.current;
    setLoadingDefaults(true);
    setStartingServer(pin ? name : null);
    setFailedRequest(null);
    let message: string | undefined;
    try {
      const defaults = await readDefaults(name);
      if (!mounted.current || id !== requestId.current) return;
      const { previousVersion, resolvedVersion } = options ?? {};
      if (
        previousVersion &&
        resolvedVersion &&
        servers &&
        onSelectServer &&
        hasNewProtocolInputs(
          previousVersion,
          resolvedVersion,
          defaults.selection,
          defaults.inputs,
        )
      )
        setSetupTarget({ serverName: name, version: resolvedVersion, defaults });
      else if (pin) {
        const events = await savedEventsStart(
          name,
          resolvedVersion ?? pin,
          defaults,
        ).catch((error: unknown) => {
          message = error instanceof Error ? error.message : String(error);
          throw error;
        });
        if (!mounted.current || id !== requestId.current) return;
        (options?.arriving ? beginRun : startRun)(
          name,
          pin,
          defaults.selection,
          defaults.inputs,
          resolvedVersion,
          events,
        );
      } else setSettingsFor(name);
    } catch {
      if (mounted.current && id === requestId.current)
        setFailedRequest({ name, pin, options, message });
    } finally {
      if (mounted.current && id === requestId.current) {
        setLoadingDefaults(false);
        setStartingServer(null);
      }
    }
  };
  // A saved run's Run again lands here with `?run=<server>`: start that
  // server with its default checks, the way the server list's Run does. The
  // key is dropped first, so a refresh or Back does not run it again.
  const runRequest = new URLSearchParams(location.search).get(
    CONFORMANCE_RUN_PARAM,
  );
  const handledRunRequest = useRef<string | null>(null);
  const startRequestedRun = useEffectEvent(() => {
    if (!runRequest) return;
    // One navigation, to the Overview the run shows on, without the key.
    // `changeView` would rebuild the URL from this render's search and
    // write the key back, starting the run a second time.
    const params = new URLSearchParams(location.search);
    params.delete(CONFORMANCE_RUN_PARAM);
    params.delete("view");
    const query = params.toString();
    navigate(
      `${location.pathname}${query ? `?${query}` : ""}${location.hash}`,
      { replace: true },
    );
    if (servers?.some((offered) => offered.name === runRequest)) {
      void requestDefaults(runRequest, "auto", { arriving: true });
    } else {
      toast.info(`${runRequest} is not one of this project's servers.`);
    }
  });
  useEffect(() => {
    // Wait for what the run reads: the servers and their default checks.
    if (!runRequest || !servers || projectServersLoading) return;
    if (!serverDefaultsLoaded) return;
    if (handledRunRequest.current === location.search) return;
    handledRunRequest.current = location.search;
    startRequestedRun();
  }, [
    runRequest,
    servers,
    projectServersLoading,
    serverDefaultsLoaded,
    location.search,
  ]);
  // Once servers have runs, the home lists them, each with a Run that goes
  // straight to a run with that server's default checks.
  const recentServers = (servers ?? []).flatMap((offered) => {
    const run = lastRuns?.[offered.name];
    return run ? [{ server: offered, run }] : [];
  });
  // A run connecting its server holds every Run off, even before the server
  // itself reports "connecting": a second Run would replace the pending one.
  const cardsDisabled =
    !serverDefaultsLoaded ||
    loadingDefaults ||
    selectionIsReconnecting ||
    connectingServer !== null;
  const runServer = (
    serverName: string,
    version: ProtocolVersionPin,
    resolvedVersion?: McpProtocolVersion,
    previousVersion?: McpProtocolVersion,
  ) => {
    setRunFrom("overview");
    void requestDefaults(serverName, version, { resolvedVersion, previousVersion });
  };
  const home =
    recentServers.length > 0 && onViewRun ? (
      <ConformanceServerList
        runs={recentServers}
        serverIcons={serverIcons}
        onViewRun={onViewRun}
        disabled={cardsDisabled}
        disabledServerName={failedRequest?.name}
        startingServerName={
          (loadingDefaults ? startingServer : connectingServer) ?? undefined
        }
        onRun={runServer}
        onSetup={(serverName, version) => setSetupTarget({ serverName, version })}
      />
    ) : undefined;
  const openSetup =
    servers && onSelectServer ? () => setSetupTarget({}) : undefined;
  const setupServerName =
    setupTarget?.serverName ?? (selectionIsOffered ? server?.name ?? null : null);

  const setup =
    setupTarget && servers && onSelectServer ? (
      <ConformanceSetup
        servers={servers}
        projectServerNames={projectServerNames}
        projectServersLoading={projectServersLoading}
        initialServerName={setupServerName}
        initialVersionPin={setupTarget.version ?? start?.versionPin ?? "auto"}
        initialDefaults={setupTarget.defaults}
        initialSelection={
          start &&
          start.serverName === setupServerName &&
          !defaultsFor(start.serverName)
            ? start.selection
            : undefined
        }
        defaultsFor={defaultsFor}
        defaultsLoaded={serverDefaultsLoaded}
        onLoadDefaults={onLoadServerDefaults ? readDefaults : undefined}
        onConnectServer={onConnectServer}
        onEditServer={onEditServer}
        probesFor={probesFor}
        timeoutFor={timeoutFor}
        persistFor={(name) =>
          persist && {
            projectId: persist.projectId,
            serverId: serverIdFor?.(name) ?? (name === server?.name ? persist.serverId : null),
          }
        }
        onCancel={() => setSetupTarget(null)}
        onRun={(
          serverName,
          versionPin,
          selection,
          probes,
          resolvedProtocolVersion,
          events,
        ) => {
          const effectiveVersion = resolvedProtocolVersion ?? versionPin;
          setSetupTarget(null);
          const savedInputs = probesAfterRun(
            (setupTarget.serverName === serverName ? setupTarget.defaults?.inputs : undefined) ??
              probesFor(serverName),
            probes,
            runnableSelection(selection, effectiveVersion),
            effectiveVersion,
          );
          setProbes(serverName, savedInputs);
          startRun(serverName, versionPin, selection, probes, resolvedProtocolVersion, events);
          saveDefaults?.(serverName, selection, savedInputs).catch(() => {
            toast.error(
              "Could not save these checks as the server's defaults. Change them in Settings to try again.",
            );
          });
        }}
      />
    ) : null;

  // In hosted mode `selectedMCPConfig` can arrive as a stub with falsy name
  // and/or missing config while the project is still hydrating — treat any
  // non-connected shape as "no server selected" so the panel never runs
  // against `undefined` (which would surface as "Hosted server not found
  // for 'undefined'" when Apps conformance calls the hosted resolver).
  if (!server || !server.name || server.name === "none" || !server.config) {
    if (setup) return setup;
    // Same pre-run page as with a server; running just asks for one first.
    const noServerRunRequest = {
      run: openSetup
        ? () => {
            setRunFrom(activeView);
            openSetup();
          }
        : () => toast.info(NO_SERVERS_MESSAGE),
      disabled: false,
    };
    const noServerRunButton = (
      <Button size="sm" onClick={noServerRunRequest.run}>
        {RUN_LABEL}
      </Button>
    );
    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden">
        <ConformanceHeader
          view={activeView}
          onViewChange={changeView}
          showHistory={showHistory}
        >
          {noServerRunButton}
        </ConformanceHeader>
        <ConformanceTabPanel view={activeView}>
          {activeView === "history" ? (
            // The same column and run request as with a server, so History
            // centers its states and offers the same Run.
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-8 py-6">
              <ConformanceRunRequestContext.Provider value={noServerRunRequest}>
                {history}
              </ConformanceRunRequestContext.Provider>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-8 pt-6 pb-8">
              {home ?? <ConformancePreRun runButton={noServerRunButton} />}
            </div>
          )}
        </ConformanceTabPanel>
      </div>
    );
  }

  // With a picker, only an offered server can start a run (connecting it
  // first when it is not connected): a selection the page no longer offers,
  // such as a removed server, must not. The run view stays mounted, so a run
  // in flight when the server drops or reconnects keeps its results and
  // still finishes persisting.
  const canRun = servers === undefined || selectionIsOffered;
  const startsHere = start?.serverName === server.name;
  const settingsServer = settingsFor ?? undefined;
  const content = (
    <ConformanceContent
      key={`${server.name}#${start?.id ?? 0}#${homeVersion}`}
      server={server}
      eventsStart={startsHere ? start?.events : undefined}
      persist={persist}
      view={activeView}
      onViewChange={changeView}
      onShowHome={() => {
        setHomeVersion((version) => version + 1);
        changeView(runFrom);
      }}
      backLabel={
        runFrom === "history" ? "Conformance History" : "Conformance"
      }
      onRunFrom={setRunFrom}
      serverIconUrl={serverIcons?.[server.name]}
      showHistory={showHistory}
      history={history}
      home={home}
      canRun={canRun && !loadingDefaults}
      runDisabled={loadingDefaults || failedRequest?.name === server.name}
      onConnectServer={onConnectServer}
      onEditServer={onEditServer}
      onRequestRun={openSetup}
      onOpenSettings={
        onSaveServerDefaults &&
        selectionIsOffered &&
        (!isSavedServer || isSavedServer(server.name))
          ? () =>
              onLoadServerDefaults
                ? void requestDefaults(server.name)
                : setSettingsFor(server.name)
          : undefined
      }
      // Settings starts from the saved defaults: opened before they load, it
      // would start from "everything" and a change would save over them.
      settingsLoading={!serverDefaultsLoaded || loadingDefaults}
      onRunAgain={
        onLoadServerDefaults
          ? (pin) => void requestDefaults(server.name, pin)
          : undefined
      }
      autoStart={Boolean(
        start && startsHere && startedIdRef.current !== start.id,
      )}
      onAutoStart={() => {
        if (start) startedIdRef.current = start.id;
      }}
      onConnectingChange={(connecting) =>
        setConnectingServer(connecting ? server.name : null)
      }
      initialVersionPin={startsHere ? start?.versionPin : undefined}
      initialResolvedProtocolVersion={
        startsHere ? start?.resolvedProtocolVersion : undefined
      }
      // Read when a run starts, so Run again runs the server's current
      // defaults, Settings changes included.
      selection={
        startsHere && startedIdRef.current !== start?.id
          ? start?.selection
          : (defaultsFor(server.name) ??
            (startsHere ? start?.selection : undefined))
      }
      probes={
        startsHere && startedIdRef.current !== start?.id
          ? (start?.inputs ?? probesFor(server.name))
          : probesFor(server.name)
      }
      runTimeoutSeconds={timeoutFor(server.name)}
    />
  );
  // Also closed while the defaults reload, e.g. after a project switch: it
  // comes back, started fresh, once they have.
  const settingsOpen = Boolean(
    settingsServer && onSaveServerDefaults && serverDefaultsLoaded,
  );
  // The run view stays mounted, at the same place in the tree, under the
  // setup steps and Settings: remounting it would drop the results and cancel
  // a run still going.
  return (
    <>
      {failedRequest ? (
        <ConformanceDefaultsError
          message={failedRequest.message}
          onRetry={() =>
            void requestDefaults(
              failedRequest.name,
              failedRequest.pin,
              failedRequest.options,
            )
          }
        />
      ) : null}
      <div
        hidden={Boolean(setup) || settingsOpen}
        className={setup || settingsOpen ? "hidden" : "contents"}
      >
        {content}
      </div>
      {setup ??
        (settingsOpen && settingsServer && saveDefaults ? (
          <ConformanceSettings
            serverName={settingsServer}
            server={servers?.find((offered) => offered.name === settingsServer)}
            inputs={probesFor(settingsServer)}
            onConnectServer={onConnectServer}
            onEditServer={onEditServer}
            defaults={
              defaultsFor(settingsServer) ??
              // Nothing saved yet: the run's own picks.
              (start?.serverName === settingsServer
                ? start.selection
                : undefined)
            }
            onSave={(selection, inputs) =>
              saveDefaults(settingsServer, selection, inputs)
            }
            timeoutSeconds={timeoutFor(settingsServer)}
            onSaveTimeout={
              saveTimeout
                ? (seconds) => saveTimeout(settingsServer, seconds)
                : undefined
            }
            onBack={() => setSettingsFor(null)}
          />
        ) : null)}
    </>
  );
}
