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
  type HostedEventsReceipt,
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
  initialModesFromInput,
  resolveCompatibleDeliveryModes,
  type ModeDraft,
} from "./events-conformance-draft";
import {
  eventsCheckSelection,
  type EventsCheckInputs,
} from "./events-check-selection";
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
  saved: EventsConformanceModeInput | undefined,
  hasPost: boolean,
): ModeDraft {
  return defaultModeDraft(
    true,
    !hasPost && saved?.trigger?.kind === "url"
      ? { ...saved, trigger: undefined }
      : saved,
    undefined,
    undefined,
  );
}

/** Each check's own event, arguments and trigger, or what is wrong with one. */
export function eventsCheckInputs({
  checkIds,
  draftFor,
  posts,
  noReceiver,
  events = [],
}: {
  checkIds: readonly EventsRuleCheckId[];
  draftFor: (id: string) => ModeDraft;
  posts?: readonly SavedEventPost[];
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
    // A replay limit reaches the check even while it picks its own event.
    const named = Boolean(draft.eventName.trim());
    if (!named && !(takesReplayLimit && draft.replayLimit.trim())) continue;
    if (
      named &&
      events.length &&
      !events.some(
        (event) =>
          event.name === draft.eventName &&
          check.modes.some((offered) => event.delivery.includes(offered)),
      )
    ) {
      error ??= `${title} needs a compatible event.`;
      continue;
    }
    const stored = posts?.find((post) => post.checkId === id);
    const masked =
      stored && !draft.replacingPost && draft.triggerKind === "url"
        ? {
            ...draft,
            triggerUrl: savedPostUrl(id, stored.version),
            triggerUrlBodyJson: "",
          }
        : draft;
    const built = buildEventsModeTargets({
      activeModes: [mode],
      triggerModes:
        named && usesTrigger && !(check.needsReceiver && noReceiver)
          ? [mode]
          : [],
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
}: {
  projectId: string | null | undefined;
  serverName: string;
  input: EventsConformanceInput | undefined;
  posts?: readonly SavedEventPost[];
  pushAndShoulds: boolean;
}): EventsRunRequest | undefined {
  const hosted = isHostedMode();
  const profile = input?.profile ?? "draft";
  const modes = resolveCompatibleDeliveryModes({
    hosted,
    profile,
    serverModes: null,
  });
  const { checkIds } = eventsCheckSelection(
    hosted,
    modes,
    savedEventsPicks(input),
    pushAndShoulds,
  );
  if (!checkIds.length) return undefined;
  const local = !hosted && needsEventsReceiver(checkIds);
  const { receiver, plainHttp } = savedReceiver(projectId, serverName);
  const { checkInputs } = eventsCheckInputs({
    checkIds,
    draftFor: (id) =>
      savedEventsDraft(
        input?.checkInputs?.[id],
        Boolean(posts?.some((post) => post.checkId === id)),
      ),
    posts,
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
  const pending = useRef<{ key: string; id: string } | null>(null);
  return useCallback(
    async (
      serverName: string,
      request: EventsRunRequest,
      options: {
        protocolVersion?: McpProtocolVersion;
        otherSuites: BrowserSuite[];
        runTimeoutSeconds?: number;
      },
    ): Promise<HostedEventsReceipt> => {
      const input = {
        ...request,
        ...options,
        runTimeoutSeconds:
          options.runTimeoutSeconds ?? DEFAULT_CONFORMANCE_RUN_TIMEOUT_SECONDS,
      };
      const key = JSON.stringify([serverName, input]);
      if (pending.current?.key !== key)
        pending.current = { key, id: crypto.randomUUID() };
      const receipt = await runEventsConformanceApi(serverName, {
        ...input,
        launchId: pending.current.id,
      });
      if (!("runId" in receipt))
        throw new Error("Could not start the Events checks. Try again.");
      pending.current = null;
      return receipt;
    },
    [],
  );
}
