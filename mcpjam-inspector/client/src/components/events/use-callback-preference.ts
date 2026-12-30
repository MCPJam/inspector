import { useState } from "react";
import { checkCallbackUrl } from "@mcpjam/sdk/browser";
import type { EventsReceiverChoice } from "@/shared/events-api";

type Draft = { kind: EventsReceiverChoice["kind"]; url: string };
const defaultDraft: Draft = { kind: "local", url: "" };

function preferenceKey(
  projectId: string | null | undefined,
  serverId: string | undefined,
): string | undefined {
  return serverId
    ? `mcpjam-events-callback:${JSON.stringify([projectId ?? null, serverId])}`
    : undefined;
}

function readPreference(key: string | undefined): Draft {
  if (!key) return defaultDraft;
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === "custom" || stored === "hosted") {
      return { kind: stored, url: "" };
    }
    if (!stored) return defaultDraft;
    const checked = checkCallbackUrl(stored);
    return checked.ok
      ? { kind: "custom", url: checked.url.href }
      : defaultDraft;
  } catch {
    // Storage can be disabled on this device. The form still works in memory.
    return defaultDraft;
  }
}

export function useCallbackPreference(
  projectId: string | null | undefined,
  serverId: string | undefined,
) {
  const key = preferenceKey(projectId, serverId);
  const [draft, setDraft] = useState(() => readPreference(key));
  // The preference as saved for this server, which edits to the draft don't move.
  const [saved, setSaved] = useState(draft);
  // Reset before committing a new project or server so a run can never pick
  // the previous server's URL or consent, even for a single render.
  const [scope, setScope] = useState(key);
  const [acknowledged, setAcknowledged] = useState(false);
  if (scope !== key) {
    const stored = readPreference(key);
    setScope(key);
    setDraft(stored);
    setSaved(stored);
    setAcknowledged(false);
  }

  const remember = (value: EventsReceiverChoice) => {
    if (!key) return;
    // The next subscription on this server starts from what was just saved,
    // even if storage is unavailable.
    const url = value.kind === "custom" ? value.baseUrl : "";
    setSaved({ kind: value.kind, url });
    try {
      if (value.kind === "local") window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, url || value.kind);
    } catch {
      // Keep the in-memory selection when storage is unavailable.
      return;
    }
  };

  return { draft, setDraft, saved, remember, acknowledged, setAcknowledged };
}

/**
 * The `https` receiver saved for a local server, if one is. A plain-`http`
 * receiver needs the user's consent for each subscription, so it doesn't count.
 */
export function savedHttpsReceiver(
  projectId: string | null | undefined,
  serverId: string,
): EventsReceiverChoice | undefined {
  return httpsReceiverOf(
    readPreference(preferenceKey(projectId, serverId)),
    projectId,
  );
}

/** The draft's receiver when it is a usable `https` one. */
export function httpsReceiverOf(
  draft: Draft,
  projectId: string | null | undefined,
): EventsReceiverChoice | undefined {
  // An MCPJam URL is made in a project.
  if (draft.kind === "hosted") return projectId ? { kind: "hosted" } : undefined;
  if (draft.kind !== "custom") return undefined;
  const checked = checkCallbackUrl(draft.url);
  return checked.ok && !checked.insecure
    ? { kind: "custom", baseUrl: checked.url.href }
    : undefined;
}

export interface CallbackForm {
  receiverKind: EventsReceiverChoice["kind"];
  setReceiverKind: (kind: EventsReceiverChoice["kind"]) => void;
  /** False with no project to make an MCPJam URL in. */
  hostedAvailable: boolean;
  customCallbackUrl: string;
  setCustomCallbackUrl: (value: string) => void;
  callbackUrl?: string;
  callbackUrlError: string | null;
  /** HTTP callbacks need explicit consent for each subscription. */
  needsAcknowledgement: boolean;
  acknowledged: boolean;
  setAcknowledged: (value: boolean) => void;
}

/** Shared callback validation and per-use HTTP consent for local webhooks. */
export function useCallbackForm(
  projectId: string | null | undefined,
  serverId: string | undefined,
  rememberChoice = true,
) {
  const { draft, setDraft, saved, remember, acknowledged, setAcknowledged } =
    useCallbackPreference(projectId, serverId);
  const custom = draft.kind === "custom";
  const checked = custom ? checkCallbackUrl(draft.url) : undefined;
  let receiver: EventsReceiverChoice | undefined;
  if (draft.kind === "local") receiver = { kind: "local" };
  else if (draft.kind === "hosted") receiver = httpsReceiverOf(draft, projectId);
  else if (checked?.ok) receiver = { kind: "custom", baseUrl: checked.url.href };

  const fields: CallbackForm = {
    receiverKind: draft.kind,
    setReceiverKind: (kind) => {
      setDraft({ ...draft, kind });
      if (rememberChoice) {
        const previous = checkCallbackUrl(draft.url);
        remember(
          kind === "custom"
            ? { kind, baseUrl: previous.ok ? previous.url.href : "" }
            : { kind },
        );
      }
      setAcknowledged(false);
    },
    hostedAvailable: Boolean(projectId),
    customCallbackUrl: draft.url,
    setCustomCallbackUrl: (url) => {
      setDraft({ ...draft, url });
      setAcknowledged(false);
    },
    callbackUrl: checked?.ok ? checked.url.href : undefined,
    callbackUrlError:
      draft.url.trim() && checked && !checked.ok ? checked.reason : null,
    needsAcknowledgement:
      draft.kind === "local" || (checked?.ok === true && checked.insecure),
    acknowledged,
    setAcknowledged,
  };

  return { fields, receiver, saved, remember };
}
