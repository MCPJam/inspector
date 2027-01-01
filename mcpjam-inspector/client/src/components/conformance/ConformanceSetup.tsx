/**
 * What Run opens: the steps before a conformance run. Step 1 picks the server
 * and the protocol revision; step 2 picks the suites and checks to run, and
 * its Run starts the run with them.
 */

import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { AutofillSession, type AutofillView } from "./ConformanceAutofillSession";
import { useOtherSuites } from "./use-saved-events-start";
import { approvedRun, type AutofilledRun } from "@/hooks/use-autofilled-run";
import type { ConformanceAutofillPreview } from "@/shared/conformance-autofill-preview";
import { Button } from "@mcpjam/design-system/button";
import type { McpProtocolVersion } from "@mcpjam/sdk/browser";
import type { ServerWithName } from "@/hooks/use-app-state";
import {
  type ConformanceSelection,
  type ProtocolVersionPin,
} from "@/hooks/use-conformance-run";
import type { ConformanceProbes } from "@/hooks/use-conformance-probes";
import type { ConformanceDefaults } from "@/hooks/use-conformance-server-data";
import { isHostedMode } from "@/lib/apis/mode-client";
import type { EventsStart } from "@/lib/apis/mcp-conformance-api";
import { EventsConformanceSection, type EventsFormHandle } from "./EventsConformanceSection";
import { useEventsConformanceEnabled } from "./conformance-catalogs";
import type { ConformancePersistConfig } from "./PersistConformanceRun";
import { ConformanceChecksEditor } from "./ConformanceChecksEditor";
import { ProgressStepper } from "@/components/shared/progress-stepper";
import { toast } from "@/lib/toast";
import { startConnectToast } from "@/lib/connect-toast";
import { useConformanceProtocolConnection } from "@/hooks/use-conformance-protocol-connection";
import { useConformanceConnectToast } from "@/hooks/use-conformance-connect-toast";
import { ConformanceProtocolConnection } from "./ConformanceProtocolConnection";
import type {
  ConformanceConnectOutcome,
  ConformanceConnectServer,
} from "./ConformancePanel";
import {
  ConformanceConnectError,
  ConformanceServerPicker,
  NO_SERVERS_MESSAGE,
  ProtocolVersionSelect,
  RUN_LABEL,
} from "./ConformancePageChrome";
import {
  useShownCheckCatalogs,
  pickedCount,
} from "./ConformanceCheckPicker";

const STEPS = [
  { id: "target", label: "Choose server and protocol" },
  { id: "suites", label: "Select what to test" },
] as const;

export function ConformanceSetup({
  servers,
  projectServerNames,
  projectServersLoading = false,
  initialServerName,
  initialVersionPin,
  initialSelection,
  initialDefaults,
  defaultsFor,
  defaultsLoaded = true,
  onConnectServer,
  onEditServer,
  probesFor,
  persistFor,
  timeoutFor,
  onLoadDefaults,
  onCancel,
  onRun,
}: {
  servers: ServerWithName[];
  /**
   * Every server saved in the project, loaded in this session or not. The
   * picker lists them all, as User Testing's does, so one can be connected
   * from there.
   */
  projectServerNames?: readonly string[];
  /** The project's server list has not arrived yet. */
  projectServersLoading?: boolean;
  /** Preselected: the server the page already picked. */
  initialServerName: string | null;
  initialVersionPin: ProtocolVersionPin;
  /** The last run's picks on `initialServerName`; absent means everything. */
  initialSelection?: ConformanceSelection;
  /** Start at the checks when Overview already resolved the target and defaults. */
  initialDefaults?: ConformanceDefaults;
  /** A server's saved default checks, from its Conformance Settings. */
  defaultsFor?: (serverName: string) => ConformanceSelection | undefined;
  /** False while the saved defaults are still loading: step 2 waits. */
  defaultsLoaded?: boolean;
  /** Connects a server from the picker; the steps go on once it is. */
  onConnectServer?: ConformanceConnectServer;
  /** Opens a server's connection settings, offered when a connect fails. */
  onEditServer?: (serverName: string) => void;
  /** The tools a server's checks may call, as last set for it. */
  probesFor?: (serverName: string) => ConformanceProbes;
  onLoadDefaults?: (serverName: string) => Promise<ConformanceDefaults>;
  timeoutFor?: (name:string) => number | undefined;
  persistFor?: (name: string) => ConformancePersistConfig | undefined;
  onCancel: () => void;
  onRun: (
    serverName: string,
    versionPin: ProtocolVersionPin,
    selection: ConformanceSelection,
    probes: ConformanceProbes,
    resolvedProtocolVersion?: McpProtocolVersion,
    events?: EventsStart,
    autofill?: AutofilledRun,
  ) => void;
}) {
  // The tools the checks that must call one may use, set in step 2's list,
  // and whether each one's arguments box (and the Tasks answers) parses.
  const eventsEnabled = useEventsConformanceEnabled();
  const eventsForm = useRef<EventsFormHandle>(null);
  // Undefined while the Events form discovers its default checks.
  const [eventsPicked, setEventsPicked] = useState<boolean>();
  // Hosted starts its Events checks before the run page opens.
  const [startingEvents, setStartingEvents] = useState(false);
  const [probes, setProbes] = useState<ConformanceProbes>(
    initialDefaults?.inputs ?? {},
  );
  const [inputsValid, setInputsValid] = useState(true);
  // A draft until Run, so Cancel leaves the page's selection as it was.
  const [serverName, setServerName] = useState(initialServerName);
  const currentServerName = useRef(serverName);
  useLayoutEffect(() => {
    currentServerName.current = serverName;
  }, [serverName]);
  const [versionPin, setVersionPin] = useState(initialVersionPin);
  const [step, setStep] = useState(initialDefaults ? 1 : 0);
  // Step 2 starts from the picked server's checks: the last run's on the same
  // server, otherwise its saved defaults, otherwise everything.
  const startingSelection = (name: string | null): ConformanceSelection =>
    (name === initialServerName ? initialSelection : undefined) ??
    (name ? defaultsFor?.(name) : undefined) ??
    {};
  // Without preloaded defaults, Continue loads them for the selected server.
  const [selection, setSelection] = useState<ConformanceSelection>(
    initialDefaults?.selection ?? {},
  );
  const [selectionFor, setSelectionFor] = useState(
    initialDefaults ? initialServerName : null,
  );
  const serverLabelId = useId();
  const versionLabelId = useId();
  const picked = servers.find((server) => server.name === serverName);
  const protocolConnection = useConformanceProtocolConnection(
    picked,
    versionPin,
  );
  const resolvedVersion =
    protocolConnection.result?.status === "ready"
      ? protocolConnection.result.protocolVersion
      : undefined;
  const effectiveVersion = resolvedVersion ?? versionPin;
  const hasEvents = eventsEnabled && picked && eventsPicked;
  const catalogs = useShownCheckCatalogs(effectiveVersion);
  const otherSuites = (["protocol","apps","tasks","oauth"] as const).filter(kind =>
    kind === "oauth" ? selection.oauth !== false : pickedCount(selection, kind, catalogs[kind]) > 0,
  );
  const hasOtherChecks = otherSuites.length > 0;
  const holdConnectToast = useConformanceConnectToast(
    serverName,
    protocolConnection,
  );
  // Picked from the project's list before this session loaded it: it has no
  // runtime entry until it connects.
  const pickedName =
    serverName && (picked || projectServerNames?.includes(serverName))
      ? serverName
      : null;
  // Connects started here and not settled. The runtime status does not say
  // `connecting` until the provider does, and a server not loaded yet has no
  // status at all.
  const [connecting, setConnecting] = useState<readonly string[]>([]);
  // The run needs the server live, so the steps wait until it is: the picker
  // connects it in place.
  const canContinue = protocolConnection.ready;
  // Picking a server readies it: one that is not connected starts
  // connecting in the background, with no separate Connect to remember.
  const needsConnect = (name: string) => {
    const status = servers.find(
      (server) => server.name === name,
    )?.connectionStatus;
    return !(
      connecting.includes(name) ||
      status === "connected" ||
      status === "connecting" ||
      status === "oauth-flow"
    );
  };
  const selectServer = (name: string) => {
    currentServerName.current = name;
    setServerName(name);
    if (!needsConnect(name)) return;
    if (onConnectServer) void connect(name);
    else toast.error(`Connect ${name} to continue.`);
  };
  // The page's own pick, when it is not connected: on open, or when it
  // arrives after the steps opened (the server list was still loading). Once
  // per server, through the latest `connect`, so the effect keys on the pick.
  const connectPagePick = useEffectEvent(() => {
    // Not when the user already chose another server.
    if (!initialServerName || (picked && picked.name !== initialServerName)) {
      return;
    }
    if (needsConnect(initialServerName)) void connect(initialServerName);
  });
  const pagePickTried = useRef<string | null>(null);
  useEffect(() => {
    if (!onConnectServer || !initialServerName) return;
    if (pagePickTried.current === initialServerName) return;
    pagePickTried.current = initialServerName;
    connectPagePick();
  }, [onConnectServer, initialServerName]);
  // Opened while the server list was still loading: take the page's pick
  // once it arrives, unless the user already chose one.
  const [pageServerName, setPageServerName] = useState(initialServerName);
  if (initialServerName !== pageServerName) {
    setPageServerName(initialServerName);
    if (!picked && initialServerName) setServerName(initialServerName);
  }
  // Each server's last connect that did not end connected. Per server: two
  // connects can settle out of order, and one must not erase the other's.
  const [connectFailures, setConnectFailures] = useState<
    Readonly<Record<string, { needsSignIn: boolean }>>
  >({});
  const clearFailure = (name: string) =>
    setConnectFailures((prev) => {
      if (!Object.hasOwn(prev, name)) return prev;
      const next = { ...prev };
      delete next[name];
      return next;
    });
  const connect = async (name: string, signIn = false) => {
    if (!onConnectServer) return;
    currentServerName.current = name;
    setServerName(name);
    clearFailure(name);
    setConnecting((names) => (names.includes(name) ? names : [...names, name]));
    // Picking connects on its own, so the toast is what says it is happening.
    const progress = startConnectToast(name);
    let outcome: ConformanceConnectOutcome;
    try {
      outcome = await onConnectServer(name, { signIn });
    } catch {
      outcome = "failed";
    }
    setConnecting((names) => names.filter((other) => other !== name));
    if (outcome === "ready") {
      // Continue still waits on the protocol check, and so does the toast.
      holdConnectToast(name, progress);
      return;
    }
    progress.failed(
      outcome === "reauth"
        ? `${name} needs you to sign in again. Sign in below to continue.`
        : `Couldn't connect to ${name}. Retry below, or edit its connection.`,
    );
    setConnectFailures((prev) => ({
      ...prev,
      [name]: { needsSignIn: outcome === "reauth" },
    }));
  };
  // Connected some other way (Edit connection, the server menu): the failure
  // is over, so a later drop does not bring the old alert back.
  // Own keys only: `in` also finds what every object inherits, so a server
  // named `constructor` would read as failed and clear on every render.
  if (
    picked?.connectionStatus === "connected" &&
    pickedName &&
    Object.hasOwn(connectFailures, pickedName)
  ) {
    clearFailure(pickedName);
  }
  const failure =
    pickedName &&
    picked?.connectionStatus !== "connected" &&
    Object.hasOwn(connectFailures, pickedName)
      ? connectFailures[pickedName]!
      : null;
  const noServers =
    !projectServersLoading &&
    servers.length === 0 &&
    (projectServerNames?.length ?? 0) === 0;

  const [loadingDefaults, setLoadingDefaults] = useState(false);
  const [defaultsError, setDefaultsError] = useState(false);
  const continueToChecks = async () => {
    const targetServerName = serverName;
    setLoadingDefaults(true);
    setDefaultsError(false);
    try {
      const loaded =
        targetServerName && onLoadDefaults
          ? await onLoadDefaults(targetServerName)
          : undefined;
      if (currentServerName.current !== targetServerName) return;
      if (targetServerName !== selectionFor) {
        setEventsPicked(undefined);
        setSelection(loaded?.selection ?? startingSelection(targetServerName));
        setSelectionFor(targetServerName);
        setProbes(
          loaded?.inputs ??
            (targetServerName ? (probesFor?.(targetServerName) ?? {}) : {}),
        );
        setInputsValid(true);
      }
      setStep(1);
    } catch {
      if (currentServerName.current === targetServerName)
        setDefaultsError(true);
    } finally {
      setLoadingDefaults(false);
    }
  };

  const otherSuitesFor = useOtherSuites(servers);
  const run = async (plan?: ConformanceAutofillPreview) => {
    if (!serverName) return;
    const form = eventsForm.current;
    if (hasEvents && isHostedMode()) setStartingEvents(true);
    const active = plan?.probes ?? probes;
    const collected = form && (await form.collect(
      plan ? otherSuitesFor(serverName, plan.selection, effectiveVersion) : otherSuites,
      timeoutFor?.(serverName),
      plan ? { autofillPlanId: plan.planId, connectionId: plan.connectionId } : undefined,
    ));
    setStartingEvents(false);
    // The Events form says what to fix.
    if (form && !collected) return;
    onRun(
      serverName,
      versionPin,
      plan?.selection ?? selection,
      collected?.input ? { ...active, eventsInput: collected.input } : active,
      resolvedVersion,
      collected?.events,
      ...(plan ? [approvedRun(plan)] : []),
    );
  };

  const ready = canContinue && !(eventsEnabled && picked && eventsPicked === undefined) &&
    !!(hasEvents || hasOtherChecks);
  const canRun = ready && (!hasOtherChecks || inputsValid);

  const protocolNotice = (
    <ConformanceProtocolConnection
      checking={protocolConnection.checking}
      result={protocolConnection.result}
      serverName={serverName ?? "Server"}
      version={versionPin}
      onRetry={protocolConnection.retry}
      onSignIn={() => {
        if (pickedName)
          void connect(pickedName, true).then(protocolConnection.retry);
      }}
    />
  );

  const render = (autofill: AutofillView) => (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl px-8 py-6">
        <ProgressStepper
          steps={STEPS}
          activeIndex={step}
          onStepSelect={(index) => { if (!autofill.busy && !startingEvents) setStep(index); }}
          ariaLabel="Conformance setup"
        />

        {step === 0 ? (
          <>
            <h2 className="mt-3 text-2xl font-semibold tracking-[-0.02em]">
              Check for conformance
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed font-medium">
              Make sure your server is conformant to ensure reliability,
              interoperability, and security.
            </p>

            <div className="mt-6">
              <div className="mb-5">
                <div
                  id={serverLabelId}
                  className="mb-2 text-sm leading-none font-medium"
                >
                  Choose the server you want to test for protocol conformance
                </div>
                <ConformanceServerPicker
                  servers={servers}
                  moreServerNames={projectServerNames}
                  loading={projectServersLoading}
                  selectedName={serverName}
                  onSelect={selectServer}
                  labelledBy={serverLabelId}
                />
                {noServers ? (
                  <p className="mt-2 text-sm text-muted-foreground">
                    {NO_SERVERS_MESSAGE}
                  </p>
                ) : null}
                {failure && pickedName ? (
                  <div className="mt-3">
                    <ConformanceConnectError
                      server={picked ?? { name: pickedName }}
                      needsSignIn={failure.needsSignIn}
                      onRetry={() =>
                        void connect(pickedName, failure.needsSignIn)
                      }
                      // Edit needs the server's loaded settings.
                      onEdit={
                        onEditServer && picked
                          ? () => onEditServer(picked.name)
                          : undefined
                      }
                    />
                  </div>
                ) : null}
              </div>
              <div className="mb-5">
                <div
                  id={versionLabelId}
                  className="mb-2 text-sm leading-none font-medium"
                >
                  Select protocol version
                </div>
                <ProtocolVersionSelect
                  id={`${versionLabelId}-select`}
                  value={versionPin}
                  onChange={setVersionPin}
                  labelledBy={versionLabelId}
                />
                {protocolNotice}
              </div>
            </div>

            {defaultsError ? (
              <p role="alert" className="mt-3 text-sm text-destructive">
                Could not load your saved inputs. Try again.
              </p>
            ) : null}
            <div className="mt-7 flex items-center justify-end gap-2">
              <Button variant="ghost" onClick={onCancel}>
                Cancel
              </Button>
              <Button
                disabled={!canContinue || !defaultsLoaded || loadingDefaults}
                onClick={() => void continueToChecks()}
              >
                {defaultsError
                  ? "Retry"
                  : loadingDefaults
                    ? "Loading defaults..."
                    : "Continue"}
              </Button>
            </div>
          </>
        ) : (
          <>
            {protocolNotice}
            {/* The run timeout lives in the server's Settings, not here. */}
            <h2 className="mt-3 text-2xl font-semibold tracking-[-0.02em]">
              Set what you'd like to test
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed font-medium">
              {initialDefaults &&
              serverName === initialServerName &&
              versionPin === initialVersionPin
                ? "This protocol version has new optional inputs. Configure them or run without them."
                : "Pick the suites and checks this run covers."}
            </p>

            {autofill.controls && <div className="mt-3 space-y-2">{autofill.controls}</div>}

            {/* The protocol list follows the revision picked in step 1. */}
            <div className="mt-3" inert={startingEvents || autofill.busy}>
              <ConformanceChecksEditor
                server={picked}
                versionPin={effectiveVersion}
                selection={selection}
                onChange={setSelection}
                probes={autofill.probes}
                onProbesChange={autofill.privateChange ?? setProbes}
                onValidChange={setInputsValid}
              >
                {eventsEnabled && picked && (
                  <EventsConformanceSection
                    key={picked.name}
                    formRef={eventsForm}
                    protocolVersion={effectiveVersion === "auto" ? undefined : effectiveVersion}
                    onSelectionChange={setEventsPicked}
                    server={picked}
                    persist={persistFor?.(picked.name)}
                    savedInput={autofill.probes.eventsInput}
                  />
                )}
              </ConformanceChecksEditor>
            </div>

            <div className="mt-7 flex items-center justify-end gap-2">
              {startingEvents ? (
                <Button variant="outline" disabled>
                  Starting Events…
                </Button>
              ) : (
                <>
                  <Button variant="ghost" disabled={autofill.busy} onClick={() => setStep(0)}>
                    Back
                  </Button>
                  <Button
                    disabled={!canRun || autofill.busy}
                    onClick={autofill.review ?? (() => void run())}
                  >
                    {RUN_LABEL}
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );

  return (
    <AutofillSession
      server={step === 1 ? picked : undefined}
      version={effectiveVersion}
      selection={selection}
      probes={probes}
      suites={[
        ...otherSuitesFor(serverName ?? "", selection, effectiveVersion),
        ...(hasEvents ? ["events"] : []),
      ]}
      events={() => eventsForm.current}
      disabled={!ready || startingEvents}
      canRun={canRun}
      hasRunnableChecks={(selected) => !!hasEvents ||
        otherSuitesFor(serverName ?? "", selected, effectiveVersion).length > 0}
      onRun={run}
    >
      {render}
    </AutofillSession>
  );
}
