/**
 * A connect the backend refused because of a saved credential — not because
 * the server is down or the user lacks access.
 *
 * Two cases, both answered with a 403 whose details say which:
 *
 * - `secretOriginMismatch`: the server's address moved to an origin its saved
 *   headers or client secret were not entered for. The fix is to re-enter
 *   them for the new address, so the server's configuration opens.
 * - `exportDenied`: the organization's credential export policy keeps saved
 *   credentials inside MCPJam-hosted connections, and this connect would have
 *   delivered them to this machine. Only an organization admin can change it,
 *   with Allow credential export under Organization settings > Security.
 *   With `policy: "hostedOnlyAccount"` the refusal is the account's own rule
 *   (an API-uploaded or project account), and the backend's sentence is kept.
 *   Its `cause` says which part refused: `not_acknowledged` is the one a
 *   project admin fixes, by allowing local runs for the shared server.
 *
 * The decision is always the backend's. This module only recognises the
 * refusal on a connect result and turns it into something a person can act on.
 */

import {
  describeError,
  isNormalizedError,
  type NormalizedError,
} from "@mcpjam/sdk/browser";
import { CREDENTIAL_EXPORT_SETTING_HINT } from "@/shared/credential-export-setting";

export type CredentialRefusal =
  | {
      kind: "origin_mismatch";
      boundOrigin: string | null;
      targetOrigin: string | null;
    }
  | { kind: "export_denied" }
  | { kind: "hosted_only"; cause?: string };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Read a refusal off a connect result or an error's details. Local connect
 * envelopes carry the details top-level; hosted results carry them under
 * `credentialRefusal` (see `mcp-api.ts`).
 */
export function readCredentialRefusal(
  source: unknown,
): CredentialRefusal | null {
  const record = asRecord(source);
  if (!record) return null;
  const nested = asRecord(record.credentialRefusal);
  if (nested && typeof nested.kind === "string") {
    return readCredentialRefusal(
      nested.kind === "export_denied" || nested.kind === "hosted_only"
        ? {
            exportDenied: true,
            ...(nested.kind === "hosted_only"
              ? { policy: "hostedOnlyAccount", cause: nested.cause }
              : {}),
          }
        : {
            secretOriginMismatch: true,
            boundOrigin: nested.boundOrigin,
            targetOrigin: nested.targetOrigin,
          },
    );
  }
  if (record.secretOriginMismatch === true) {
    return {
      kind: "origin_mismatch",
      boundOrigin:
        typeof record.boundOrigin === "string" ? record.boundOrigin : null,
      targetOrigin:
        typeof record.targetOrigin === "string" ? record.targetOrigin : null,
    };
  }
  if (record.exportDenied === true) {
    if (record.policy !== "hostedOnlyAccount") return { kind: "export_denied" };
    return {
      kind: "hosted_only",
      ...(typeof record.cause === "string" ? { cause: record.cause } : {}),
    };
  }
  return null;
}

export function credentialRefusalMessage(
  refusal: CredentialRefusal,
  serverName?: string,
): string {
  const server = serverName ? `"${serverName}"` : "This server";
  if (refusal.kind === "export_denied") {
    return (
      `${server} uses saved credentials that your organization keeps inside ` +
      "MCPJam-hosted connections. Connect it from MCPJam in the browser. " +
      CREDENTIAL_EXPORT_SETTING_HINT
    );
  }
  if (refusal.kind === "hosted_only") {
    if (refusal.cause === "not_acknowledged") {
      return (
        `${server} uses the project's shared sign-in, and local runs aren't ` +
        "allowed for it yet. Ask a project admin to turn on Allow local " +
        "runs in its sharing settings."
      );
    }
    if (refusal.cause === "client_upgrade_required") {
      return `${server} signs in with a shared or uploaded account. Update MCPJam to use it locally.`;
    }
    if (refusal.cause === "private_server") {
      return `${server} is on a private network, so the project's shared sign-in can't be used for it in a local app. Ask a project admin to turn off sharing, then sign in with your own account.`;
    }
    return `${server} signs in with a shared or uploaded account this app can't use. Run it from MCPJam instead.`;
  }
  const moved =
    refusal.boundOrigin && refusal.targetOrigin
      ? ` Its saved credentials were entered for ${refusal.boundOrigin}, and it now points at ${refusal.targetOrigin}.`
      : refusal.targetOrigin
        ? ` It now points at ${refusal.targetOrigin}.`
        : " Its address changed after its credentials were saved.";
  return `${server} was not connected.${moved} Re-enter the credentials for the new address to connect.`;
}

type Listener = (serverName: string, refusal: CredentialRefusal) => void;
const listeners = new Set<Listener>();

/**
 * Ask whichever view owns the server list to open this server's
 * configuration. A no-op when nothing is listening (no servers view mounted);
 * the error message still says what to do.
 */
export function requestCredentialReentry(
  serverName: string,
  refusal: CredentialRefusal,
): void {
  for (const listener of listeners) listener(serverName, refusal);
}

export function onCredentialReentryRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The error card's copy for a refusal. The server classifies the refusal by
 * its status alone, so the block it attaches is the generic 403 ("You
 * authenticated successfully but lack permission") — the opposite of what
 * happened, since the credential was never sent. The card says what the
 * toast says instead. Slug, origin and raw message are kept from the server's
 * block, so telemetry and "Show details" are unchanged.
 */
function credentialRefusalNormalized(
  refusal: CredentialRefusal,
  message: string,
  serverBlock: unknown,
): NormalizedError {
  const base = isNormalizedError(serverBlock)
    ? serverBlock
    : describeError(new Error(message));
  return {
    ...base,
    title:
      refusal.kind === "export_denied"
        ? "Blocked by organization policy"
        : refusal.kind === "hosted_only"
          ? refusal.cause === "not_acknowledged"
            ? "Local runs not allowed yet"
            : refusal.cause === "client_upgrade_required"
              ? "Update MCPJam to use this account"
              : refusal.cause === "private_server"
                ? "Shared sign-in can't reach this server"
                : "Account can't run locally"
          : "Saved credentials not sent",
    oneLine: message,
    likelyCauses: [],
    nextSteps: [],
    docsAnchor: "/troubleshooting/error-codes",
  };
}

/**
 * Apply a refusal to a connect/reconnect result: the actionable message
 * replaces the raw one in both the toast and the error card, and — for a
 * moved server, which the person can fix — its configuration is asked to
 * open. Any other result passes through.
 */
export function withCredentialRefusal<T>(result: T, serverName?: string): T {
  const record = asRecord(result);
  if (!record || record.success === true) return result;
  const refusal = readCredentialRefusal(record);
  if (!refusal) return result;
  if (serverName && refusal.kind === "origin_mismatch") {
    requestCredentialReentry(serverName, refusal);
  }
  // A hosted-only refusal already carries the backend's sentence, which names
  // the fix; the other two are rewritten into the fix.
  const message =
    refusal.kind === "hosted_only" &&
    typeof record.error === "string" &&
    record.error.trim()
      ? record.error
      : credentialRefusalMessage(refusal, serverName);
  return {
    ...record,
    error: message,
    normalized: credentialRefusalNormalized(
      refusal,
      message,
      record.normalized,
    ),
    credentialRefusal: refusal,
  } as T;
}

/** Only messages tagged by credential handling may replace a run setup error. */
export function credentialFailureMessage(source: unknown): string | undefined {
  const record = asRecord(source);
  if (!record || typeof record.error !== "string") return undefined;
  return readCredentialRefusal(record) || record.uploadedAccount === true ||
    record.credentialRefusal === "insecure_transport" ||
    record.credentialRefusal === "shared_sign_in_proxy"
    ? record.error : undefined;
}
