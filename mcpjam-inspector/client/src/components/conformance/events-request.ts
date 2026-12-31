/** What the Events suite sends for one run, built from the setup form. */
import {
  EVENTS_RULE_CHECK_CATALOG,
  type EventsRuleCheckId,
} from "@mcpjam/sdk/browser";
import type { EventsRunRequest } from "@/lib/apis/mcp-conformance-api";
import { isHostedMode } from "@/lib/apis/mode-client";
import {
  savedPostUrl,
  type EventsConformanceModeInput,
} from "@/shared/conformance-events-input";
import type {
  EventDescriptorView,
  EventsReceiverChoice,
} from "@/shared/events-api";
import {
  buildEventsModeTargets,
  defaultModeDraft,
  initialModesFromInput,
  type ModeDraft,
} from "./events-conformance-draft";
import type { EventsCheckInputs } from "./events-check-selection";
import type { SavedEventPost } from "./SavedEventPosts";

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
): Pick<
  EventsRunRequest,
  "publicOrigin" | "insecureLocalReceiver" | "hostedReceiver"
> {
  return {
    ...(receiver?.kind === "custom" ? { publicOrigin: receiver.baseUrl } : {}),
    ...(receiver?.kind === "hosted" && projectId
      ? { hostedReceiver: { projectId } }
      : {}),
    ...(receiver && plainHttp ? { insecureLocalReceiver: true } : {}),
  };
}
