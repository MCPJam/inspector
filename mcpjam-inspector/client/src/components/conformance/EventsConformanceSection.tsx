/**
 * The Events part of the setup steps: which checks run, and what each one
 * needs. It runs nothing itself. Run collects its answers, and the run page
 * runs Events with the other suites.
 */
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Tool } from "@modelcontextprotocol/client";
import {
  EVENTS_RULE_CHECK_CATALOG,
  type McpProtocolVersion,
} from "@mcpjam/sdk/browser";
import { CallbackField } from "../events/CallbackField";
import { useCallbackForm } from "../events/use-callback-preference";
import type { ServerWithName } from "@/hooks/use-app-state";
import type { BrowserSuite, EventsStart } from "@/lib/apis/mcp-conformance-api";
import { isHostedMode } from "@/lib/apis/mode-client";
import {
  canDiscoverPushDefaults,
  defaultEventsPicks,
  discoverEvents,
  eventsProfile,
} from "./events-defaults";
import { listTools } from "@/lib/apis/mcp-tools-api";
import {
  needsEventsReceiver,
  type EventsConformanceInput,
} from "@/shared/conformance-events-input";
import type { EventDescriptorView } from "@/shared/events-api";
import { runsOnThisMachine } from "@/shared/local-only-mcp";
import type { ConformancePersistConfig } from "./PersistConformanceRun";
import {
  savedCheckDraft,
  resolveCompatibleDeliveryModes,
  type DeliveryModeKey,
  type ModeDraft,
} from "./events-conformance-draft";
import { SavedEventPosts, preparePosts, type PostStore } from "./SavedEventPosts";
import { editedEvent } from "./autofill-inputs";
import { EventsModeCheckCard } from "./EventsModeCheckCard";
import { SuiteChecks } from "./ConformanceCheckPicker";
import { NeedsInputTag } from "./ConformanceCheckRows";
import { useEventsPushAndShouldsEnabled } from "./conformance-catalogs";
import {
  eventsCheckSelection,
  eventsInputNeeds,
  eventsMissingInput,
} from "./events-check-selection";
import {
  eventsCheckInputs,
  eventsReceiverOptions,
  savedEventsDraft,
  savedEventsPicks,
  useHostedEventsLaunch,
} from "./events-request";

/** What Run takes from this form. */
export interface EventsFormResult {
  /** The picks and fields to save with the server. */
  input?: EventsConformanceInput;
  /** Absent when no Events check is picked. */
  events?: EventsStart;
}

export interface EventsFormHandle {
  /** Capture safe drafts without saving POST credentials or launching Events. */
  snapshot: (omitDefaults: boolean) => { input: EventsConformanceInput; checkIds: string[] };
  applyAutofill: (input?: EventsConformanceInput) => void;
  discardAutofill: () => void;
  /**
   * Reads the form for a run that also covers `otherSuites`. Hosted starts its
   * Events checks here, in the background. Undefined when something must be
   * fixed first, which the form then says.
   */
  collect: (
    otherSuites: BrowserSuite[],
    runTimeoutSeconds?: number,
    autofill?: { autofillPlanId: string; connectionId?: string },
  ) => Promise<EventsFormResult | undefined>;
}

type SectionProps = {
  server: ServerWithName;
  formRef?: React.Ref<EventsFormHandle>;
  protocolVersion?: McpProtocolVersion;
  onSelectionChange?: (selected: boolean | undefined) => void;
  persist?: ConformancePersistConfig;
  savedInput?: EventsConformanceInput;
};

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
  formRef,
  protocolVersion,
  onSelectionChange,
  persist,
  savedInput,
}: SectionProps & { posts?: PostStore }) {
  const serverName = server.name;
  const hosted = isHostedMode();

  const [explicitPicks, setPicked] = useState(() =>
    savedInput?.checkInputs ? savedEventsPicks(savedInput) : undefined,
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
  const profile = eventsProfile(savedInput?.profile, serverBeta);
  const [drafts, setDrafts] = useState<Record<string, ModeDraft>>({});
  const savedFor = (id: string) => posts?.saved?.find(row => row.checkId === id);
  const draftFor = (id: string): ModeDraft =>
    drafts[id] ?? savedEventsDraft(id, savedInput?.checkInputs?.[id], hosted);
  const [localCallbackBase, setLocalCallbackBase] = useState<string>();

  const [error, setError] = useState<string | null>(null);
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
      void discoverEvents(
        serverName,
        protocolVersion,
        () => catalogLoadedForRef.current === catalogKey,
        (beta, callbackBase) => {
          setServerBeta(beta);
          setLocalCallbackBase(callbackBase);
        },
      ).then((catalog) => {
        if (!catalog || catalogLoadedForRef.current !== catalogKey) return;
        setCatalogEvents(catalog.events);
        setCatalogStatus("ready");
        setServerModes(catalog.modes);
      }).catch((err: unknown) => {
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

  // Discover support even with the picker closed. Both defaults need Push.
  const pushAndShoulds = useEventsPushAndShouldsEnabled();
  const allowDefaults = canDiscoverPushDefaults(hosted, pushAndShoulds);
  const discover = explicitPicks ? explicitPicks.size > 0 : allowDefaults;
  useEffect(() => {
    if (discover || catalogLoadedForRef.current) handleOpen(true);
  }, [discover, handleOpen]);

  const picked = useMemo(
    () =>
      explicitPicks ??
      defaultEventsPicks(profile, allowDefaults ? serverModes : null),
    [explicitPicks, profile, allowDefaults, serverModes],
  );

  const compatibleModes = useMemo(
    () =>
      resolveCompatibleDeliveryModes({
        hosted,
        profile,
        serverModes,
      }),
    [hosted, profile, serverModes],
  );

  const { catalog, disabled, checkIds } = useMemo(
    () => eventsCheckSelection(hosted, compatibleModes, picked, pushAndShoulds),
    [hosted, compatibleModes, picked, pushAndShoulds],
  );
  const usesReceiver =
    compatibleModes.includes("webhook") && needsEventsReceiver(checkIds);
  const localReceiver = !hosted && usesReceiver;
  const callback = useCallbackForm(
    persist?.projectId,
    hosted ? undefined : serverName,
    false,
  );
  const { plainHttp } = callback.fields;
  const receiver = localReceiver ? callback.receiver : undefined;
  const blocked = localReceiver && !receiver;
  // A server elsewhere cannot send to this machine's own address, 127.0.0.1.
  const noWebhookUrl =
    !hosted &&
    (!callback.receiver ||
      (callback.receiver.kind === "local" &&
        Boolean(server.config) &&
        !runsOnThisMachine(server.config)));
  const hasChecks = checkIds.length > 0;
  const pendingDefaults =
    !explicitPicks && allowDefaults && catalogStatus === "loading";
  useLayoutEffect(() => {
    onSelectionChange?.(pendingDefaults ? undefined : hasChecks);
  }, [pendingDefaults, hasChecks, onSelectionChange]);

  const savedChecks: NonNullable<EventsConformanceInput["checkInputs"]> = {};
  for (const { id, modes, usesTrigger } of EVENTS_RULE_CHECK_CATALOG) {
    const [mode] = modes;
    const enabled = checkIds.includes(id);
    if (!mode || !(drafts[id] || savedInput?.checkInputs?.[id] || enabled))
      continue;
    const draft = draftFor(id);
    savedChecks[id] = savedCheckDraft(mode, { ...draft, enabled });
    // A POST URL is saved apart, for hosted runs only.
    if (!usesTrigger || (!hosted && draft.triggerKind === "url")) {
      delete savedChecks[id].trigger;
    }
  }
  const events = catalogStatus === "ready" ? catalogEvents : undefined;
  const { checkInputs, error: inputError } = eventsCheckInputs({
    checkIds,
    draftFor,
    posts,
    noReceiver: blocked,
    events,
  });
  const needsFor = (check: (typeof EVENTS_RULE_CHECK_CATALOG)[number]) =>
    eventsInputNeeds(check, draftFor(check.id), { events, posts });
  // As in the other suites, a picked check with no input shows unticked. It
  // still goes in the run, which says what it needs and takes no points for it.
  const missingInput = new Map<string, string>();
  for (const check of EVENTS_RULE_CHECK_CATALOG) {
    const hint = eventsMissingInput(check, draftFor(check.id), {
      events: catalogEvents,
      modes: compatibleModes,
      noWebhookUrl,
      needs: needsFor(check),
    });
    if (hint && !disabled.has(check.id)) missingInput.set(check.id, hint);
  }
  const needsInputCount = checkIds.filter((id) => missingInput.has(id)).length;
  const launch = useHostedEventsLaunch();
  const collect: EventsFormHandle["collect"] = async (
    otherSuites,
    runTimeoutSeconds,
    autofill,
  ) => {
    if (pendingDefaults) return undefined;
    setError(null);
    const input =
      hasChecks || explicitPicks !== undefined
        ? { profile, checkInputs: savedChecks }
        : undefined;
    if (!hasChecks) return { input };
    if (inputError) {
      setError(inputError);
      return undefined;
    }
    if (receiver && !plainHttp) {
      callback.remember(receiver);
    }
    const request = {
      profile,
      checkIds,
      checkInputs,
      ...eventsReceiverOptions(receiver, plainHttp, persist?.projectId),
    };
    if (!hosted) return { input, events: request };
    try {
      const inputs = posts
        ? await preparePosts(posts, checkInputs, drafts, (id) => {
            setDrafts(prev => ({
              ...prev,
              [id]: { ...prev[id], triggerUrl: "", triggerUrlBodyJson: "", replacingPost: undefined },
            }));
          })
        : checkInputs;
      const events = await launch(
        serverName,
        { ...request, checkInputs: inputs },
        {
          ...(protocolVersion ? { protocolVersion } : {}),
          otherSuites,
          ...autofill,
          ...(runTimeoutSeconds ? { runTimeoutSeconds } : {}),
        },
      );
      return { input, events };
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return undefined;
    }
  };

  // A user may have typed an unsaved POST URL. Keep it in the browser even
  // when Autofill supplies the missing event or arguments for the same row.
  const beforeAutofill = useRef<Record<string, ModeDraft> | null>(null);
  useImperativeHandle(formRef, () => ({
    applyAutofill(input) {
      beforeAutofill.current ??= drafts;
      const merged = { ...drafts };
      for (const [id, value] of Object.entries(input?.checkInputs ?? {})) {
        if (!value?.enabled) continue;
        const current = draftFor(id);
        const generated = savedEventsDraft(id, value, hosted);
        merged[id] = {
          ...generated,
          ...(current.triggerKind === "url" && value.trigger?.kind === "url" ? current : {}),
          eventName: generated.eventName,
          argumentsJson: generated.argumentsJson,
          replayLimit: generated.replayLimit,
        };
      }
      setDrafts(merged);
    },
    discardAutofill() {
      if (beforeAutofill.current) setDrafts(beforeAutofill.current);
      beforeAutofill.current = null;
    },
    collect,
    snapshot: (omitDefaults) => ({
      input: {
        profile,
        checkInputs: omitDefaults
          ? Object.fromEntries(checkIds.map((id) => [id, drafts[id] ? editedEvent(savedInput?.checkInputs?.[id], savedChecks[id]) : { enabled: true }]))
          : savedChecks,
      },
      checkIds: [...checkIds],
    }),
  }));

  return (
    <div data-testid="conformance-events-section">
      <SuiteChecks
        title="Events"
        description="Event discovery, subscriptions, and delivery."
        catalog={catalog}
        countLabel={(count, total) => `${count}/${total} checks selected`}
        defaultOpen={false}
        onOpenChange={(open) => {
          if (!open && !catalogEvents.length && catalogStatus !== "loading") {
            catalogLoadedForRef.current = null;
          }
          handleOpen(open);
        }}
        onSuiteChange={(enabled) => {
          // Discovery may still change which checks the server's modes allow.
          // Selection filters unavailable IDs before execution.
          setPicked(new Set(enabled ? catalog.map(({ id }) => id) : []));
        }}
        isPicked={(id) => checkIds.some((check) => check === id)}
        isDisabled={(id) => disabled.has(id)}
        needsInput={(id) => missingInput.has(id)}
        needsInputCount={needsInputCount}
        // Which checks need an event's arguments is known once events are listed.
        countPending={checkIds.length > 0 && catalogStatus === "loading"}
        notApplicableReason={({ id }) => disabled.get(id)}
        onCheckChange={(id, value) => {
          const check = catalog.find((entry) => entry.id === id);
          if (!check || disabled.has(id)) return;
          setPicked((current) => {
            const next = new Set(current ?? picked);
            if (value) next.add(check.id);
            else next.delete(check.id);
            return next;
          });
        }}
        renderTag={({ id }) => {
          if (disabled.has(id)) return null;
          const hint = missingInput.get(id);
          if (hint)
            return <NeedsInputTag status="missing" picked={false} hint={hint} />;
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
              needs={checkIds.includes(entry.id) ? needsFor(entry) : undefined}
              catalogStatus={catalogStatus}
              catalogEvents={catalogEvents}
              serverTools={serverTools}
              onChange={(patch) => {
                setDrafts((prev) => ({
                  ...prev,
                  [id]: { ...draft, ...patch },
                }));
                setPicked((prev) => new Set(prev ?? picked).add(entry.id));
              }}
            />
          );
        }}
        suiteExtra={
          usesReceiver && (
            <div className="space-y-2 py-3 pl-7 text-xs">
              {hosted ? (
                <p className="text-muted-foreground">
                  Automatic isolated HTTPS inbox
                </p>
              ) : (
                <>
                  <CallbackField
                    form={callback.fields}
                    localCallbackBase={localCallbackBase}
                    showWatchFlags={false}
                  />
                  {noWebhookUrl && (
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
      />
      {/* Outside the list, which can be closed when Run is clicked. */}
      {error && (
        <div
          role="alert"
          className="mx-4 mb-4 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-foreground"
        >
          {error}
        </div>
      )}
    </div>
  );
}
