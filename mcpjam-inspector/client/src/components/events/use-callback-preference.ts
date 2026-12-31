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
    if (stored === "custom" || stored === "hosted")
      return { kind: stored, url: "" };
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
  // the previous server's URL, even for a single render.
  const [scope, setScope] = useState(key);
  if (scope !== key) {
    const stored = readPreference(key);
    setScope(key);
    setDraft(stored);
    setSaved(stored);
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

  return { draft, setDraft, saved, remember };
}

/**
 * The `https` receiver saved for a local server, if one is. A conformant server
 * refuses a plain-`http` receiver, so that one doesn't count.
 */
export function savedHttpsReceiver(
  projectId: string | null | undefined,
  serverId: string,
): EventsReceiverChoice | undefined {
  const { receiver, plainHttp } = savedReceiver(projectId, serverId);
  return plainHttp ? undefined : receiver;
}

/** The draft's receiver when it is a usable `https` one. */
export function httpsReceiverOf(
  draft: Draft,
  projectId: string | null | undefined,
): EventsReceiverChoice | undefined {
  const { receiver, plainHttp } = receiverOf(draft, projectId);
  return plainHttp ? undefined : receiver;
}

/** The receiver a draft names, and whether it is plain `http`. */
function receiverOf(draft: Draft, projectId: string | null | undefined): {
  /** Absent while the choice can't be used yet. */
  receiver?: EventsReceiverChoice;
  plainHttp: boolean;
} {
  if (draft.kind === "local")
    return { receiver: { kind: "local" }, plainHttp: true };
  // An MCPJam URL is made in a project.
  if (draft.kind === "hosted")
    return projectId
      ? { receiver: { kind: "hosted" }, plainHttp: false }
      : { plainHttp: false };
  const checked = checkCallbackUrl(draft.url);
  return checked.ok
    ? {
        receiver: { kind: "custom", baseUrl: checked.url.href },
        plainHttp: checked.insecure,
      }
    : { plainHttp: false };
}

/** The receiver saved for a local server: this machine until one is chosen. */
export function savedReceiver(
  projectId: string | null | undefined,
  serverId: string,
) {
  const saved = readPreference(preferenceKey(projectId, serverId));
  return receiverOf(saved, projectId);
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
  /** The receiver is plain `http`, which a conformant server refuses. */
  plainHttp: boolean;
}

/** Shared callback choice and validation for local webhooks. */
export function useCallbackForm(
  projectId: string | null | undefined,
  serverId: string | undefined,
  rememberChoice = true,
) {
  const { draft, setDraft, saved, remember } = useCallbackPreference(
    projectId,
    serverId,
  );
  const checked =
    draft.kind === "custom" ? checkCallbackUrl(draft.url) : undefined;
  const { receiver, plainHttp } = receiverOf(draft, projectId);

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
    },
    hostedAvailable: Boolean(projectId),
    customCallbackUrl: draft.url,
    setCustomCallbackUrl: (url) => setDraft({ ...draft, url }),
    callbackUrl: checked?.ok ? checked.url.href : undefined,
    callbackUrlError:
      draft.url.trim() && checked && !checked.ok ? checked.reason : null,
    plainHttp,
  };

  return { fields, receiver, saved, remember };
}
