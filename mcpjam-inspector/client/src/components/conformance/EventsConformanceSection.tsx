import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Tool } from "@modelcontextprotocol/client";
import {
  EVENTS_RULE_CHECK_CATALOG,
  isMissingInputCheck,
  missingInputMessage,
  type EventsRuleCheckId,
  type McpProtocolVersion,
} from "@mcpjam/sdk/browser";
import type { EventsConformanceResult } from "@mcpjam/sdk";
import { Button } from "@mcpjam/design-system/button";
import { CallbackField } from "../events/CallbackField";
import {
  httpsReceiverOf,
  useCallbackForm,
} from "../events/use-callback-preference";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Play,
  Square,
  XCircle,
} from "lucide-react";
import type { ServerWithName } from "@/hooks/use-app-state";
import { DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS } from "@/shared/conformance-timeout";
import { BackgroundDetailProvider, BackgroundEvents } from "./BackgroundEvents";
import type { BrowserSuite, EventsLaunch } from "@/lib/apis/mcp-conformance-api";
import { isHostedMode } from "@/lib/apis/mode-client";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import { listTools } from "@/lib/apis/mcp-tools-api";
import { runEventsConformanceApi } from "@/lib/apis/mcp-conformance-api";
import {
  needsEventsReceiver,
  type EventsConformanceInput,
} from "@/shared/conformance-events-input";
import type {
  EventDescriptorView,
  EventsSupportView,
} from "@/shared/events-api";
import type { ConformancePersistConfig } from "./PersistConformanceRun";
import {
  PersistEventsConformanceRun,
  type EventsRunPersister,
} from "./PersistEventsConformanceRun";
import {
  buildEventsModeTargets,
  defaultModeDraft,
  savedCheckDraft,
  eventsInModes,
  extractServerDeliveryModes,
  initialModesFromInput,
  MODE_LABELS,
  replayLimitNeeds,
  resolveCompatibleDeliveryModes,
  type DeliveryModeKey,
  type InputNeeds,
  type ModeDraft,
} from "./events-conformance-draft";
import { SavedEventPosts, preparePosts, type PostStore } from "./SavedEventPosts";
import { savedPostUrl, savedPostOrigin } from "@/shared/conformance-events-input";
import { EventsModeCheckCard } from "./EventsModeCheckCard";
import { SuiteChecks } from "./ConformanceCheckPicker";
import { NeedsInputTag } from "./ConformanceCheckRows";
import { useEventsPushAndShouldsEnabled } from "./conformance-catalogs";
import {
  eventsCheckSelection,
  eventsTriggerActions,
  type EventsCheckInputs,
} from "./events-check-selection";

export interface EventsRunHandle {
  run: (otherSuites?: BrowserSuite[], timeout?: number) => Promise<EventsLaunch | undefined>;
  stop: () => void;
}

type SectionProps = {
  server: ServerWithName;
  runRef?: React.Ref<EventsRunHandle>;
  protocolVersion?: McpProtocolVersion;
  initialResult?: EventsConformanceResult;
  onSelectionChange?: (selected: boolean) => void;
  persist?: ConformancePersistConfig;
  savedInput?: EventsConformanceInput;
  onRunningChange?: (running: boolean) => void;
  onSaveInput?: (input: EventsConformanceInput) => void;
};

/** A check that could not run shows as a warning, unless it only needs setup. */
function isUnrunWarning(
  check: EventsConformanceResult["checks"][number],
): boolean {
  return check.skipReason === "could-not-run" && !isMissingInputCheck(check);
}

export function EventsConformanceSection(props: SectionProps) {
  const { persist } = props;
  if (!isHostedMode() || !persist?.serverId) return <EventsSection {...props} />;
  const target = { projectId: persist.projectId, serverId: persist.serverId };
  return (
    <SavedEventPosts key={JSON.stringify(target)} target={target}>
      {posts => <EventsSection {...props} posts={posts} />}
    </SavedEventPosts>
  );
}

function EventsSection({
  posts,
  server,
  runRef,
  protocolVersion,
  initialResult,
  onSelectionChange,
  persist,
  savedInput,
  onSaveInput,
  onRunningChange,
}: SectionProps & { posts?: PostStore }) {
  const serverName = server.name;
  const hosted = isHostedMode();

  const [picked, setPicked] = useState<Set<EventsRuleCheckId>>(
    () =>
      new Set(
        EVENTS_RULE_CHECK_CATALOG.map(({ id }) => id).filter((id) =>
          initialResult?.checks.some((check) => check.id === id),
        ),
      ),
  );
  const [serverModes, setServerModes] = useState<DeliveryModeKey[] | null>(
    null,
  );
  const [catalogStatus, setCatalogStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [catalogEvents, setCatalogEvents] = useState<EventDescriptorView[]>([]);
  const [serverTools, setServerTools] = useState<Tool[]>([]);
  const [serverBeta, setServerBeta] = useState<boolean>();
  const profile = serverBeta
    ? "beta"
    : savedInput?.profile === "chatgpt"
      ? "chatgpt"
      : serverBeta === false
        ? "draft"
        : (savedInput?.profile ?? "draft");
  const [drafts, setDrafts] = useState<Record<string, ModeDraft>>({});
  const savedFor = (id: string) => posts?.saved?.find(row => row.checkId === id);
  const draftFor = (id: string): ModeDraft => {
    if (drafts[id]) return drafts[id];
    const saved = savedInput?.checkInputs?.[id];
    // Local defaults never contain a POST URL. Only hosted runs can
    // restore it through a separately encrypted reference.
    const input = !hosted && saved?.trigger?.kind === "url"
      ? { ...saved, trigger: undefined }
      : saved;
    const draft = defaultModeDraft(true, input, undefined, undefined);
    const makesEvents = EVENTS_RULE_CHECK_CATALOG.some(
      (check) => check.id === id && check.takesReplayLimit,
    );
    if (!makesEvents) return draft;
    // Going past a limit takes many new events, so the check makes them itself,
    // one right after the other. The card has no box for a wait or a delay.
    const now = { ...draft, triggerDelayMs: "" };
    return draft.triggerKind === "wait"
      ? { ...now, triggerKind: "tool", waitForEventMs: "5000" }
      : now;
  };
  const [localCallbackBase, setLocalCallbackBase] = useState<string>();
  const receiverSetupId = useId();

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<EventsConformanceResult | null>(
    initialResult ?? null,
  );
  const couldNotRun = result?.checks.filter(isUnrunWarning).length ?? 0;
  const abortRef = useRef<AbortController | null>(null);
  const persisterRef = useRef<EventsRunPersister | null>(null);
  const catalogLoadedForRef = useRef<string | null>(null);
  const catalogKey = JSON.stringify([serverName, protocolVersion]);
  const handleOpen = useCallback((next: boolean) => {
    if (next && catalogLoadedForRef.current !== catalogKey) {
      catalogLoadedForRef.current = catalogKey;
      setCatalogStatus("loading");
      setServerModes(null);
      setServerBeta(undefined);
      setLocalCallbackBase(undefined);
      setCatalogEvents([]);
      void (async () => {
        const allEvents: EventDescriptorView[] = [];
        let support: EventsSupportView | undefined;
        let cursor: string | undefined;
        const seenCursors = new Set<string>();
        for (let page = 0; page < 20; page += 1) {
          const catalog = await loadEventsCatalog(serverName, cursor, protocolVersion);
          if (catalogLoadedForRef.current !== catalogKey) return;
          if (!support) {
            support = catalog.support;
            setLocalCallbackBase(catalog.localCallbackBase);
            if (support?.declared || support?.beta)
              setServerBeta(Boolean(support.beta));
          }
          if (Array.isArray(catalog.events)) {
            allEvents.push(...catalog.events);
          }
          if (!catalog.nextCursor || seenCursors.has(catalog.nextCursor)) {
            break;
          }
          seenCursors.add(catalog.nextCursor);
          cursor = catalog.nextCursor;
        }
        setCatalogEvents(allEvents);
        setCatalogStatus("ready");
        const advertised = extractServerDeliveryModes({
          events: allEvents,
          support,
        });
        setServerModes(advertised.length > 0 ? advertised : null);
      })().catch((err: unknown) => {
        // Fall back to runtime/profile modes if catalog discovery fails.
        void err;
        if (catalogLoadedForRef.current === catalogKey) {
          setCatalogStatus("error");
          setCatalogEvents([]);
          setServerModes(null);
        }
      });

      void listTools({ serverId: serverName })
        .then((res) => {
          if (catalogLoadedForRef.current === catalogKey) {
            setServerTools(Array.isArray(res.tools) ? res.tools : []);
          }
        })
        .catch((err: unknown) => {
          // Tool picker falls back to a free-text input if tools/list fails.
          void err;
          if (catalogLoadedForRef.current === catalogKey) {
            setServerTools([]);
          }
        });
    }
  }, [catalogKey, protocolVersion, serverName]);

  useEffect(() => {
    if (initialResult || catalogLoadedForRef.current) handleOpen(true);
  }, [initialResult, handleOpen]);

  const compatibleModes = useMemo(
    () =>
      resolveCompatibleDeliveryModes({
        hosted,
        profile,
        serverModes,
      }),
    [hosted, profile, serverModes],
  );

  const pushAndShoulds = useEventsPushAndShouldsEnabled();
  const { catalog, disabled, checkIds } = useMemo(
    () => eventsCheckSelection(hosted, compatibleModes, picked, pushAndShoulds),
    [hosted, compatibleModes, picked, pushAndShoulds],
  );
  const usesReceiver =
    compatibleModes.includes("webhook") && needsEventsReceiver(checkIds);
  const localReceiver = !hosted && usesReceiver;
  const callback = useCallbackForm(
    persist?.projectId,
    localReceiver ? serverName : undefined,
    false,
  );
  const savedHttps = httpsReceiverOf(callback.saved);
  const { needsAcknowledgement, acknowledged, setAcknowledged } =
    callback.fields;
  const receiver =
    localReceiver && (!needsAcknowledgement || acknowledged)
      ? callback.receiver
      : undefined;
  const blocked = localReceiver && !receiver;
  const hasChecks = checkIds.length > 0;
  useEffect(() => {
    onSelectionChange?.(hasChecks);
  }, [hasChecks, onSelectionChange]);

  const checkInputs: EventsCheckInputs = {};
  const savedChecks: NonNullable<EventsConformanceInput["checkInputs"]> = {};
  const needs = new Map<string, InputNeeds>();
  let inputError: string | undefined;
  for (const check of EVENTS_RULE_CHECK_CATALOG) {
    const { id, title, usesTrigger, takesReplayLimit } = check;
    // One mode carries the input: a check subscribes the same way in all of them.
    const [mode] = check.modes;
    if (!mode) continue;
    const draft = draftFor(id);
    const enabled = checkIds.includes(id);
    if (drafts[id] || savedInput?.checkInputs?.[id] || enabled) {
      savedChecks[id] = savedCheckDraft(mode, { ...draft, enabled });
      if (!usesTrigger || (!hosted && draft.triggerKind === "url")) {
        delete savedChecks[id].trigger;
      }
    }
    const events = eventsInModes(catalogEvents, check.modes);
    if (takesReplayLimit) {
      // With no event to choose, the result says why the check does not apply.
      if (catalogStatus === "ready" && !events.length) continue;
      // A saved trigger that is still loading is not missing.
      const savedPost = Boolean(posts && (!posts.saved || savedFor(id)));
      const hasPost = savedPost && !draft.replacingPost;
      const missing = replayLimitNeeds(draft, hasPost);
      if (Object.keys(missing).length) needs.set(id, missing);
    }
    // A limit is sent even with no event picked, so the result says what is
    // missing.
    const named = Boolean(draft.eventName.trim());
    if (!enabled || !(named || (takesReplayLimit && draft.replayLimit.trim())))
      continue;
    if (
      named &&
      catalogEvents.length &&
      !events.some((event) => event.name === draft.eventName)
    ) {
      inputError ??= `${title} needs a compatible event.`;
      continue;
    }
    const stored = savedFor(id);
    const masked = stored && !draft.replacingPost && draft.triggerKind === "url"
      ? { ...draft, triggerUrl: savedPostUrl(id, stored.version), triggerUrlBodyJson: "" }
      : draft;
    // With an input missing, the check is skipped and the run goes ahead.
    const fires = usesTrigger && !needs.has(id);
    const built = buildEventsModeTargets({
      activeModes: [mode],
      triggerModes: fires && !(check.needsReceiver && blocked) ? [mode] : [],
      modes: { ...initialModesFromInput(hosted, undefined), [mode]: masked },
    });
    if (!built.ok) {
      inputError ??= `${title}. ${built.error}`;
      continue;
    }
    checkInputs[id] = built.targets[mode];
  }
  const isPicked = (id: string) => checkIds.some((check) => check === id);
  const actions = eventsTriggerActions(checkIds, checkInputs);
  const triggering = actions.filter((action) => action.sendsRequest).length;
  const handleStop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const [backgroundId, setBackgroundId] = useState<string>();
  const pendingLaunch = useRef<{ key: string; id: string } | null>(null);
  async function handleRun(otherSuites: BrowserSuite[] = [], timeout?: number) {
    setError(null);
    if (!checkIds.length || abortRef.current) return;

    if (inputError) {
      setError(inputError);
      return;
    }

    if (receiver?.kind === "custom" && !needsAcknowledgement && !savedHttps) {
      callback.remember(receiver);
    }
    const controller = new AbortController();
    abortRef.current = controller;
    onSaveInput?.({ profile, checkInputs: savedChecks });
    setRunning(true);
    onRunningChange?.(true);
    setResult(null);
    let persistedRunId: string | null = null;
    try {
      const inputs = posts
        ? await preparePosts(posts, checkInputs, drafts, (id) => {
            setDrafts(prev => ({
              ...prev,
              [id]: { ...prev[id], triggerUrl: "", triggerUrlBodyJson: "", replacingPost: undefined },
            }));
          })
        : checkInputs;
      controller.signal.throwIfAborted();
      if (hosted) {
        // A lost start response can be retried without repeating a tool or POST.
        const key = JSON.stringify([serverName, protocolVersion, profile, checkIds, inputs, otherSuites, timeout]);
        if (pendingLaunch.current?.key !== key) {
          pendingLaunch.current = { key, id: crypto.randomUUID() };
        }
      } else {
        persistedRunId = (await persisterRef.current?.start()) ?? null;
      }
      const response = await runEventsConformanceApi(serverName, {
        ...(protocolVersion ? { protocolVersion } : {}),
        profile,
        checkIds,
        checkInputs: inputs,
        ...(hosted ? {
          launchId: pendingLaunch.current?.id,
          otherSuites,
          runTimeoutSeconds: timeout ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS,
        } : {}),
        ...(receiver?.kind === "custom"
          ? { publicOrigin: receiver.baseUrl }
          : {}),
        ...(receiver && needsAcknowledgement
          ? { insecureLocalReceiver: true }
          : {}),
        signal: controller.signal,
      });
      if ("runId" in response) {
        pendingLaunch.current = null;
        if (!runRef) setBackgroundId(response.runId);
        return response;
      }
      setResult(response.result);
      if (persistedRunId) {
        await persisterRef.current?.finish(
          persistedRunId,
          "completed",
          response.result,
          null,
        );
      }
      return controller.signal.aborted ? undefined : response.result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      if (persistedRunId) {
        if (controller.signal.aborted) {
          await persisterRef.current?.cancel(persistedRunId);
        } else {
          await persisterRef.current?.finish(
            persistedRunId,
            "failed",
            null,
            message,
          );
        }
      }
    } finally {
      // Keep the trigger preview stable until the run finishes.
      setAcknowledged(false);
      setRunning(false);
      onRunningChange?.(false);
      abortRef.current = null;
    }
  }

  useImperativeHandle(runRef, () => ({ run: handleRun, stop: handleStop }));

  return (
    <div data-testid="conformance-events-section">
      {backgroundId && <BackgroundDetailProvider runId={backgroundId}>
        {detail => <BackgroundEvents runId={backgroundId} detail={detail} />}
      </BackgroundDetailProvider>}
      {persist && !hosted ? (
        <PersistEventsConformanceRun
          persist={persist}
          server={server}
          persisterRef={persisterRef}
        />
      ) : null}
      <SuiteChecks
        title="Events"
        description={
          running
            ? "Running Events checks…"
            : result
              ? `Last Events run ${result.outcome}`
              : "Event discovery, subscriptions, and delivery."
        }
        catalog={catalog}
        countLabel={(count, total) => `${count}/${total} checks selected`}
        defaultOpen={Boolean(initialResult)}
        onOpenChange={(open) => {
          if (!open && !catalogEvents.length && catalogStatus !== "loading") {
            catalogLoadedForRef.current = null;
          }
          handleOpen(open);
        }}
        onSuiteChange={(enabled) => {
          // Discovery may still change which checks the server's modes allow.
          // Selection filters unavailable IDs before preview and execution.
          setPicked(new Set(enabled ? catalog.map(({ id }) => id) : []));
        }}
        isPicked={isPicked}
        needsInputCount={checkIds.filter((id) => needs.has(id)).length}
        isDisabled={(id) => disabled.has(id)}
        notApplicableReason={({ id }) => disabled.get(id)}
        onCheckChange={(id, value) => {
          const check = catalog.find((entry) => entry.id === id);
          if (!check || disabled.has(id)) return;
          setPicked((current) => {
            const next = new Set(current);
            if (value) next.add(check.id);
            else next.delete(check.id);
            return next;
          });
        }}
        renderTag={({ id }) => {
          if (disabled.has(id)) return null;
          if (needs.has(id)) {
            return (
              <NeedsInputTag
                status="missing"
                picked={isPicked(id)}
                title="Fill in the event, the replay limit and the trigger before this check can run."
              />
            );
          }
          return (
            <span className="text-xs text-muted-foreground">
              {draftFor(id).eventName.trim()}
            </span>
          );
        }}
        renderExtra={({ id }, opened) => {
          const entry = EVENTS_RULE_CHECK_CATALOG.find(
            (check) => check.id === id,
          );
          if (!entry || disabled.has(id)) return null;
          // Keep the row expandable without mounting a hidden copy of every form.
          if (!opened) return <></>;
          const draft = draftFor(id);
          return (
            <EventsModeCheckCard
              modes={entry.modes}
              draft={draft}
              post={posts && {
                loading: !posts.saved,
                saved: savedFor(id),
                remove: async version => {
                  try {
                    await posts.remove(id, version);
                    setDrafts(prev => ({ ...prev, [id]: {
                      ...draft, triggerUrl: "", triggerUrlBodyJson: "", replacingPost: undefined,
                    }}));
                  } catch {
                    setError("Couldn't delete the trigger. Reload and try again.");
                  }
                },
              }}
              showTrigger={entry.usesTrigger}
              namesOffLimits={entry.namesOffLimits}
              takesReplayLimit={entry.takesReplayLimit}
              needs={isPicked(id) ? needs.get(id) : undefined}
              catalogStatus={catalogStatus}
              catalogEvents={catalogEvents}
              serverTools={serverTools}
              onChange={(patch) => {
                setDrafts((prev) => ({
                  ...prev,
                  [id]: { ...draft, ...patch },
                }));
                setPicked((prev) => new Set(prev).add(entry.id));
              }}
            />
          );
        }}
        suiteExtra={
          usesReceiver && (
            <div
              className="space-y-2 py-3 pl-7 text-xs"
              id={receiverSetupId}
              tabIndex={-1}
            >
              {hosted ? (
                <p className="text-muted-foreground">
                  Automatic isolated HTTPS inbox
                </p>
              ) : savedHttps ? (
                <p className="text-muted-foreground">
                  Using Playground’s saved HTTPS receiver.
                </p>
              ) : (
                <>
                  <CallbackField
                    form={callback.fields}
                    localCallbackBase={localCallbackBase}
                    showWatchFlags={false}
                  />
                  {blocked && !running && (
                    <p className="text-muted-foreground">
                      Checks that need a receiver will show “Needs setup” and
                      won’t affect your score. Other checks can still run.
                    </p>
                  )}
                </>
              )}
            </div>
          )
        }
        footer={
          <div className="space-y-4 py-3 pl-7">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                {!runRef && !initialResult &&
                  (running ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={hosted}
                      onClick={handleStop}
                    >
                      <Square className="mr-1.5 h-3.5 w-3.5" />
                      {hosted ? "Starting Events…" : "Stop Events run"}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => void handleRun()}
                      disabled={!hasChecks}
                    >
                      <Play className="mr-1.5 h-3.5 w-3.5" />
                      Run Events conformance
                    </Button>
                  ))}
                <span
                  className="text-xs text-muted-foreground"
                  data-testid="conformance-events-trigger-preview"
                >
                  {hosted && "Runs in the background · "}
                  {checkIds.length} check
                  {checkIds.length === 1 ? "" : "s"} selected
                  {triggering === 0
                    ? ", 0 trigger requests"
                    : `, ${triggering} will fire ${triggering === 1 ? "its" : "their"} trigger, maybe more than once`}
                </span>
              </div>

              {actions.length > 0 && (
                <div
                  className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground"
                  data-testid="conformance-events-action-list"
                >
                  {actions.map((action) => (
                    <span
                      key={action.groupId}
                      className="rounded border border-border/70 bg-muted/30 px-2 py-0.5"
                    >
                      {action.title}:{" "}
                      <span className="font-mono text-foreground">
                        {action.eventName}
                      </span>
                      , {action.label.replace(savedPostOrigin, "saved trigger")}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {error && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-foreground">
                {error}
              </div>
            )}

            {result && (
              <div
                className="space-y-2"
                data-testid="conformance-events-results"
              >
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>
                    Profile:{" "}
                    <strong className="text-foreground">
                      {result.profile}
                    </strong>
                  </span>
                  {result.overrides?.includes("insecure-local-receiver") && (
                    <span>Local HTTP receiver</span>
                  )}
                  {result.protocolVersion && (
                    <span>
                      Protocol:{" "}
                      <strong className="text-foreground">
                        {result.protocolVersion}
                      </strong>
                    </span>
                  )}
                  <span>
                    {result.summary.passed} passed, {result.summary.failed}{" "}
                    failed, {result.summary.warned + couldNotRun} warned,{" "}
                    {result.summary.skipped - couldNotRun} skipped
                  </span>
                </div>

                {result.deliveries &&
                  Object.keys(result.deliveries).length > 0 && (
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                      {Object.values(result.deliveries).map((d) =>
                        d ? (
                          <div
                            key={`${d.mode}-${d.eventName}`}
                            className="rounded-md border border-border bg-card px-2.5 py-2 text-xs"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-card-foreground">
                                {MODE_LABELS[d.mode]}
                              </span>
                              <span className="text-[11px] font-medium text-success">
                                Delivered
                              </span>
                            </div>
                            <div className="mt-0.5 truncate text-muted-foreground">
                              {d.eventName}
                              {d.eventId ? ` (${d.eventId})` : ""}
                            </div>
                          </div>
                        ) : null,
                      )}
                    </div>
                  )}

                <div className="divide-y divide-border/60 rounded-md border border-border">
                  {result.checks.map((check) => (
                    <div
                      key={check.id}
                      className="flex items-start gap-2 px-3 py-2 text-xs"
                    >
                      {check.status === "passed" ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                      ) : check.status === "failed" ? (
                        <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-destructive" />
                      ) : check.status === "warned" || isUnrunWarning(check) ? (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
                      ) : (
                        <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-foreground">
                          {check.title}
                        </p>
                        {isMissingInputCheck(check) ? (
                          <p className="text-muted-foreground">
                            <span className="font-medium text-foreground">
                              {check.details?.missingInput === "eventsEvent"
                                ? "Needs input"
                                : "Needs setup"}
                            </span>{" "}
                            {check.details?.missingInput ===
                              "eventsWebhookReceiver" &&
                            localReceiver &&
                            !savedHttps ? (
                              <a
                                className="underline underline-offset-2"
                                href={`#${receiverSetupId}`}
                                onClick={(event) => {
                                  event.preventDefault();
                                  callback.fields.setReceiverKind("custom");
                                  document
                                    .getElementById(receiverSetupId)
                                    ?.focus();
                                }}
                              >
                                {missingInputMessage(check)}
                              </a>
                            ) : (
                              missingInputMessage(check)
                            )}
                          </p>
                        ) : (
                          <p className="text-muted-foreground">
                            {check.skipReason ? `${check.skipReason}: ` : ""}
                            {check.message}
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        }
      />
    </div>
  );
}
