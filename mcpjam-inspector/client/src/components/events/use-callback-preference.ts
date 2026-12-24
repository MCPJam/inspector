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

  return { draft, setDraft, saved, remember, acknowledged, setAcknowledged };
}

/**
 * The `https` receiver saved for a local server, if one is. A plain-`http`
 * receiver needs the user's consent for each subscription, so it doesn't count.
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

export interface CallbackForm {
  receiverKind: ReceiverChoice["kind"];
  setReceiverKind: (kind: ReceiverChoice["kind"]) => void;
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
  const receiver: ReceiverChoice | undefined = custom
    ? checked?.ok
      ? { kind: "custom", baseUrl: checked.url.href }
      : undefined
    : { kind: "local" };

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
      setAcknowledged(false);
    },
    customCallbackUrl: draft.url,
    setCustomCallbackUrl: (url) => {
      setDraft({ ...draft, url });
      setAcknowledged(false);
    },
    callbackUrl: checked?.ok ? checked.url.href : undefined,
    callbackUrlError:
      draft.url.trim() && checked && !checked.ok ? checked.reason : null,
    needsAcknowledgement: !custom || (checked?.ok === true && checked.insecure),
    acknowledged,
    setAcknowledged,
  };

  return { fields, receiver, saved, remember };
}
