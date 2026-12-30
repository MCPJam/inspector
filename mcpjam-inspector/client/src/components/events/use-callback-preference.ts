import { useState } from "react";
import { checkCallbackUrl, type ReceiverChoice } from "@mcpjam/sdk/browser";

type Draft = { kind: ReceiverChoice["kind"]; url: string };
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
    if (stored === "custom") return { kind: "custom", url: "" };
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

  const remember = (value: ReceiverChoice) => {
    if (!key) return;
    // The next subscription on this server starts from what was just saved,
    // even if storage is unavailable.
    setSaved(
      value.kind === "local"
        ? defaultDraft
        : { kind: "custom", url: value.baseUrl },
    );
    try {
      if (value.kind === "local") window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value.baseUrl || "custom");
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
): string | undefined {
  return httpsReceiverOf(readPreference(preferenceKey(projectId, serverId)));
}

/** The draft's receiver URL when it is a valid `https` one. */
export function httpsReceiverOf(draft: Draft): string | undefined {
  if (draft.kind !== "custom") return undefined;
  const checked = checkCallbackUrl(draft.url);
  return checked.ok && !checked.insecure ? checked.url.href : undefined;
}

/** The receiver a draft names, and whether it is plain `http`. */
function receiverOf(draft: Draft): {
  /** Absent while a custom URL is empty or not valid. */
  receiver?: ReceiverChoice;
  plainHttp: boolean;
} {
  if (draft.kind !== "custom")
    return { receiver: { kind: "local" }, plainHttp: true };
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
  return receiverOf(readPreference(preferenceKey(projectId, serverId)));
}

export interface CallbackForm {
  receiverKind: ReceiverChoice["kind"];
  setReceiverKind: (kind: ReceiverChoice["kind"]) => void;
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
  const { receiver, plainHttp } = receiverOf(draft);

  const fields: CallbackForm = {
    receiverKind: draft.kind,
    setReceiverKind: (kind) => {
      setDraft({ ...draft, kind });
      if (rememberChoice) {
        const previous = checkCallbackUrl(draft.url);
        remember(
          kind === "local"
            ? { kind }
            : { kind, baseUrl: previous.ok ? previous.url.href : "" },
        );
      }
    },
    customCallbackUrl: draft.url,
    setCustomCallbackUrl: (url) => setDraft({ ...draft, url }),
    callbackUrl: checked?.ok ? checked.url.href : undefined,
    callbackUrlError:
      draft.url.trim() && checked && !checked.ok ? checked.reason : null,
    plainHttp,
  };

  return { fields, receiver, saved, remember };
}
