import { useCallback, useEffect, useState } from "react";
import { useProjectServers } from "@/hooks/useProjects";
import {
  listOAuthConnections,
  OAUTH_CONNECTIONS_CHANGED,
} from "@/lib/apis/web/oauth-connections";
import type { OAuthConnection } from "@/shared/oauth-connections";

export function useHostedOAuthConnections(
  projectId?: string | null,
  serverId?: string | null,
  enabled = true,
) {
  // A grant can change in another session while any account list is open.
  const { servers } = useProjectServers({
    projectId: projectId ?? null,
    isAuthenticated: enabled && !!serverId,
  });
  const sharingChangedAt = servers?.find(
    (server) => server._id === serverId,
  )?.oauthSharingChangedAt;
  const [list, setList] = useState<{
    key: string;
    connections: OAuthConnection[];
    shared: boolean;
    localDeliveryAllowed: boolean;
  }>();
  const [error, setError] = useState<string>();
  // Counts lists that have landed, whether they succeeded or failed, so a
  // caller can tell its own refetch finished even when the value is unchanged.
  const [landed, setLanded] = useState(0);
  const [revision, setRevision] = useState(0);
  const refetch = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    if (!enabled || !projectId || !serverId) return;
    window.addEventListener(OAUTH_CONNECTIONS_CHANGED, refetch);
    window.addEventListener("focus", refetch);
    return () => {
      window.removeEventListener(OAUTH_CONNECTIONS_CHANGED, refetch);
      window.removeEventListener("focus", refetch);
    };
  }, [enabled, projectId, serverId, refetch]);
  useEffect(() => {
    let cancelled = false;
    setError(undefined);
    if (enabled && projectId && serverId)
      void listOAuthConnections(projectId, serverId)
        .then((rows) => {
          if (cancelled) return;
          setList({ key: `${projectId}/${serverId}`, ...rows });
          setLanded((n) => n + 1);
        })
        .catch((e) => {
          if (cancelled) return;
          // The rows may be gone (sharing stopped, an account deleted), so
          // nothing should keep acting on them.
          setList(undefined);
          setLanded((n) => n + 1);
          setError(e instanceof Error ? e.message : "Could not load accounts");
        });
    return () => {
      cancelled = true;
    };
  }, [projectId, serverId, enabled, revision, sharingChangedAt]);
  // A refetch keeps the current rows on screen until the new ones land, so
  // nothing that depends on them blinks; a failed one clears them, and
  // another server's rows never show.
  const current =
    enabled && list?.key === `${projectId}/${serverId}` ? list : undefined;
  return {
    connections: current?.connections ?? [],
    // Until the list answers, a server counts as shared, which hides adding
    // an account that the server's mode may not allow.
    shared: current?.shared ?? true,
    localDeliveryAllowed: current?.localDeliveryAllowed ?? false,
    loaded: current !== undefined,
    landed,
    error,
    refetch,
  };
}
