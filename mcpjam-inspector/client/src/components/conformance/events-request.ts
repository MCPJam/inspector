/**
 * What the Events suite sends for one run. The setup form builds it from its
 * fields, and Run again from the picks saved with the server.
 */
import { useCallback, useRef } from "react";
import {
  EVENTS_RULE_CHECK_CATALOG,
  type EventsRuleCheckId,
  type McpProtocolVersion,
} from "@mcpjam/sdk/browser";
import {
  runEventsConformanceApi,
  type BrowserSuite,
  type EventsRunRequest,
  type EventsStart,
} from "@/lib/apis/mcp-conformance-api";
import { isHostedMode } from "@/lib/apis/mode-client";
import { DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS } from "@/shared/conformance-timeout";
import {
  needsEventsReceiver,
  savedPostUrl,
  type EventsConformanceInput,
  type EventsConformanceModeInput,
} from "@/shared/conformance-events-input";
import type {
  EventDescriptorView,
  EventsReceiverChoice,
} from "@/shared/events-api";
import { savedReceiver } from "../events/use-callback-preference";
import {
  buildEventsModeTargets,
  defaultModeDraft,
  eventsInModes,
  initialModesFromInput,
  resolveCompatibleDeliveryModes,
  type ModeDraft,
} from "./events-conformance-draft";
import {
  eventsCheckSelection,
  eventsInputNeeds,
  type EventsCheckInputs,
} from "./events-check-selection";
import { defaultEventsPicks, eventsProfile, type discoverEvents } from "./events-defaults";
import type { SavedEventPost } from "./SavedEventPosts";

/** The checks a saved input has ticked. */
export function savedEventsPicks(
  input: EventsConformanceInput | undefined,
): Set<EventsRuleCheckId> {
  return new Set(
    EVENTS_RULE_CHECK_CATALOG.map(({ id }) => id).filter(
      (id) => input?.checkInputs?.[id]?.enabled,
    ),
  );
}

/**
 * A saved check, as the form edits it. A POST trigger comes back only when its
 * URL can: that is saved apart, for hosted runs only.
 */
export function savedEventsDraft(
  id: string,
  saved: EventsConformanceModeInput | undefined,
  hasPost: boolean,
): ModeDraft {
  const draft = defaultModeDraft(
    true,
    !hasPost && saved?.trigger?.kind === "url"
      ? { ...saved, trigger: undefined }
      : saved,
    undefined,
  );
  const makesEvents = EVENTS_RULE_CHECK_CATALOG.some(
    (check) => check.id === id && check.takesReplayLimit,
  );
  if (!makesEvents) return draft;
  // Going past a limit takes many new events, so the check makes them itself,
  // one right after the other. The card has no box for a wait or a delay.
  const now = { ...draft, triggerDelayMs: "" };
  return draft.triggerKind === "wait"
    ? { ...now, triggerKind: "tool" }
    : now;
}

/** Each check's own event, arguments and trigger, or what is wrong with one. */
export function eventsCheckInputs({
  checkIds,
  draftFor,
  posts,
  noReceiver,
  events,
}: {
  checkIds: readonly EventsRuleCheckId[];
  draftFor: (id: string) => ModeDraft;
  /** The saved POST triggers: undefined while they load. */
  posts?: { saved: readonly SavedEventPost[] | undefined };
  /** No webhook can arrive, so a check that needs one fires no trigger. */
  noReceiver: boolean;
  /** The server's events, once listed. */
  events?: readonly EventDescriptorView[];
}): { checkInputs: EventsCheckInputs; error?: string } {
  const checkInputs: EventsCheckInputs = {};
  let error: string | undefined;
  for (const check of EVENTS_RULE_CHECK_CATALOG) {
    const { id, title, usesTrigger, takesReplayLimit } = check;
    // One mode carries the input: a check subscribes the same way in all of them.
    const [mode] = check.modes;
    if (!mode || !checkIds.includes(id)) continue;
    const draft = draftFor(id);
    const offered = eventsInModes(events ?? [], check.modes);
    // With no event to choose, the result says why the check does not apply.
    if (takesReplayLimit && events && !offered.length) continue;
    // A limit is sent even with no event picked, so the result says what is
    // missing.
    const named = Boolean(draft.eventName.trim());
    if (!named && !(takesReplayLimit && draft.replayLimit.trim())) continue;
    if (
      named &&
      events?.length &&
      !offered.some((event) => event.name === draft.eventName)
    ) {
      error ??= `${title} needs a compatible event.`;
      continue;
    }
    const stored = posts?.saved?.find((post) => post.checkId === id);
    const masked =
      stored && !draft.replacingPost && draft.triggerKind === "url"
        ? {
            ...draft,
            triggerUrl: savedPostUrl(id, stored.version),
            triggerUrlBodyJson: "",
          }
        : draft;
    // With an input missing, the check is skipped and the run goes ahead.
    const fires =
      named &&
      usesTrigger &&
      !eventsInputNeeds(check, draft, { events, posts });
    const built = buildEventsModeTargets({
      activeModes: [mode],
      triggerModes: fires && !(check.needsReceiver && noReceiver) ? [mode] : [],
      modes: {
        ...initialModesFromInput(isHostedMode(), undefined),
        [mode]: masked,
      },
    });
    if (!built.ok) {
      error ??= `${title}. ${built.error}`;
      continue;
    }
    checkInputs[id] = built.targets[mode];
  }
  return { checkInputs, ...(error ? { error } : {}) };
}

/** Where a local run takes its webhooks. */
export function eventsReceiverOptions(
  receiver: EventsReceiverChoice | undefined,
  plainHttp: boolean,
  projectId: string | null | undefined,
): EventsRunRequest {
  return {
    ...(receiver?.kind === "custom" ? { publicOrigin: receiver.baseUrl } : {}),
    ...(receiver?.kind === "hosted" && projectId
      ? { hostedReceiver: { projectId } }
      : {}),
    ...(receiver && plainHttp ? { insecureLocalReceiver: true } : {}),
  };
}

/** The Events run a server's saved picks ask for, if they pick any check. */
export function savedEventsRequest({
  projectId,
  serverName,
  input,
  posts,
  pushAndShoulds,
  discovered,
}: {
  projectId: string | null | undefined;
  serverName: string;
  input: EventsConformanceInput | undefined;
  posts?: readonly SavedEventPost[];
  pushAndShoulds: boolean;
  discovered?: Awaited<ReturnType<typeof discoverEvents>>;
}): EventsRunRequest | undefined {
  const hosted = isHostedMode();
  const profile = eventsProfile(input?.profile, discovered?.beta);
  const modes = resolveCompatibleDeliveryModes({
    hosted,
    profile,
    serverModes: discovered?.modes ?? null,
  });
  const { checkIds } = eventsCheckSelection(
    hosted,
    modes,
    input?.checkInputs
      ? savedEventsPicks(input)
      : defaultEventsPicks(profile, discovered?.modes),
    pushAndShoulds,
  );
  if (!checkIds.length) return undefined;
  const local = !hosted && needsEventsReceiver(checkIds);
  const { receiver, plainHttp } = savedReceiver(projectId, serverName);
  const { checkInputs } = eventsCheckInputs({
    checkIds,
    draftFor: (id) =>
      savedEventsDraft(
        id,
        input?.checkInputs?.[id],
        Boolean(posts?.some((post) => post.checkId === id)),
      ),
    posts: posts && { saved: posts },
    noReceiver: local && !receiver,
  });
  return {
    profile,
    checkIds,
    checkInputs,
    ...(local ? eventsReceiverOptions(receiver, plainHttp, projectId) : {}),
  };
}

/** Starts the Events part of a hosted run, which goes on in the background. */
export function useHostedEventsLaunch() {
  // A lost start response can be retried without repeating a tool or POST.
  const pending = useRef<{
    key: string;
    id: string;
    endsAt: number;
  } | null>(null);
  return useCallback(
    async (
      serverName: string,
      request: EventsRunRequest,
      options: {
        protocolVersion?: McpProtocolVersion;
        otherSuites: BrowserSuite[];
        runTimeoutSeconds?: number;
        connectionId?: string;
        autofillPlanId?: string;
      },
    ): Promise<Extract<EventsStart, { runId: string }>> => {
      const input = {
        ...request,
        ...options,
        runTimeoutSeconds:
          options.runTimeoutSeconds ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS,
      };
      const key = JSON.stringify([serverName, input]);
      if (pending.current?.key !== key) {
        pending.current = {
          key,
          id: crypto.randomUUID(),
          endsAt: Date.now() + input.runTimeoutSeconds * 1000,
        };
      }
      const launch = pending.current;
      const receipt = await runEventsConformanceApi(serverName, {
        ...input,
        launchId: launch.id,
      });
      if (!("runId" in receipt))
        throw new Error("Could not start the Events checks. Try again.");
      if (pending.current === launch) pending.current = null;
      return {
        ...receipt,
        runTimeoutSeconds: input.runTimeoutSeconds,
        endsAt: launch.endsAt,
      };
    },
    [],
  );
}
