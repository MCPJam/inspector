import type { Dispatch, MutableRefObject } from "react";
import { describeAsSlug } from "@mcpjam/sdk/browser";
import type { AppAction, ServerWithName } from "@/state/app-types";
import {
  subscribeServerOAuthRequired,
  type ServerOAuthRequiredEvent,
} from "@/lib/server-oauth-required";

/** Reasons where the saved sign-in expired or was rejected and only a reconnect helps. */
const LOST_SIGN_IN_REASONS = new Set([
  "refresh_token_unavailable",
  "refresh_token_invalid",
]);

type RemoteServerRef = { _id: string; name: string };

function connectedAtMs(server: ServerWithName): number | null {
  if (!server.lastConnectionTime) return null;
  const ms = new Date(server.lastConnectionTime).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Builds the dispatch for a reported lost sign-in, or null when the report
 * must not change state: an unknown server, one that is not connected (a
 * connect in flight will fail the same way on its own), or a request that
 * started before the server's latest connect.
 */
export function lostSignInFailure(
  event: ServerOAuthRequiredEvent,
  servers: Record<string, ServerWithName>,
  remoteServers: readonly RemoteServerRef[] | undefined,
): Extract<AppAction, { type: "CONNECT_FAILURE" }> | null {
  const name = remoteServers?.find((remote) => remote._id === event.serverId)
    ?.name;
  if (!name) return null;
  const server = servers[name];
  if (!server || server.connectionStatus !== "connected") return null;
  const connectedAt = connectedAtMs(server);
  if (connectedAt !== null && event.startedAt < connectedAt) return null;
  return {
    type: "CONNECT_FAILURE",
    name,
    error: event.message,
    ...(event.reason && LOST_SIGN_IN_REASONS.has(event.reason)
      ? {
          normalized: describeAsSlug(
            "auth/oauth_refresh_failed",
            new Error(event.message),
          ),
        }
      : {}),
  };
}

/**
 * Marks a connected server failed when another request finds its sign-in
 * gone. Returns the unsubscribe; the caller owns the subscription's lifetime.
 */
export function subscribeLostSignInSync({
  dispatch,
  serversRef,
  remoteServersRef,
}: {
  dispatch: Dispatch<AppAction>;
  serversRef: MutableRefObject<Record<string, ServerWithName>>;
  remoteServersRef: MutableRefObject<readonly RemoteServerRef[] | undefined>;
}): () => void {
  return subscribeServerOAuthRequired((event) => {
    const action = lostSignInFailure(
      event,
      serversRef.current,
      remoteServersRef.current,
    );
    if (action) dispatch(action);
  });
}
