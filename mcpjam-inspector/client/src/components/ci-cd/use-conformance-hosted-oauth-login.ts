import { useMemo, useSyncExternalStore } from "react";
import {
  getHostedOAuthLoginStatus,
  OAUTH_CONNECTIONS_CHANGED,
} from "@/lib/apis/web/oauth-connections";
import { HOSTED_MODE } from "@/lib/config";
import type { ServerWithName } from "@/hooks/use-app-state";

function createLoginStatusStore(projectId?: string | null, serverId?: string | null) {
  let snapshot: boolean | undefined;
  return {
    getSnapshot: () => snapshot,
    subscribe: (onChange: () => void) => {
      if (!projectId || !serverId) return () => undefined;
      let current: Promise<boolean> | undefined;
      const settle = (request: Promise<boolean>, status?: boolean) => {
        if (current !== request) return;
        snapshot = status;
        onChange();
      };
      const refresh = () => {
        snapshot = undefined;
        onChange();
        const request = getHostedOAuthLoginStatus(projectId, serverId);
        current = request;
        void request.then(
          (status) => settle(request, status),
          () => settle(request),
        );
      };
      window.addEventListener(OAUTH_CONNECTIONS_CHANGED, refresh);
      refresh();
      return () => {
        current = undefined;
        snapshot = undefined;
        window.removeEventListener(OAUTH_CONNECTIONS_CHANGED, refresh);
      };
    },
  };
}

export function useConformanceHostedOAuthLogin(
  server: ServerWithName | undefined,
  projectId?: string | null,
  serverId?: string | null,
) {
  const enabled = HOSTED_MODE && server?.authMethod === "auto" && !server.useXaa;
  const store = useMemo(
    () => createLoginStatusStore(enabled ? projectId : undefined, serverId),
    [enabled, projectId, serverId],
  );
  const hasLogin = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return HOSTED_MODE ? hasLogin : false;
}
