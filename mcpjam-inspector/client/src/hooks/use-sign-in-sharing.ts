import { useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import {
  useCanManageProjectClients,
  useProjectServers,
} from "@/hooks/useProjects";
import { notifyOAuthConnectionsChanged } from "@/lib/apis/web/oauth-connections";

export type SharingOperation = "share" | "unshare" | "allowLocal" | "denyLocal";
export type UpdateSharing = (
  connectionId: string,
  operation: SharingOperation,
) => Promise<void>;

const setAccountSharing = makeFunctionReference<
  "mutation",
  { serverId: string; connectionId: string; operation: SharingOperation },
  null
>("servers:setAccountSharing");

export function useSignInSharing({
  projectId,
  serverId,
  enabled,
}: {
  projectId?: string | null;
  serverId?: string | null;
  enabled: boolean;
}) {
  const { canManage } = useCanManageProjectClients({
    isAuthenticated: enabled,
    projectId,
  });
  const { servers } = useProjectServers({
    projectId: projectId ?? null,
    isAuthenticated: enabled,
  });
  const changedAt = servers?.find(
    (s) => s._id === serverId,
  )?.oauthSharingChangedAt;
  const save = useMutation(setAccountSharing);
  const setSharing: UpdateSharing = async (connectionId, operation) => {
    if (!serverId || !projectId || !enabled || !canManage) {
      throw new Error("Sharing is unavailable. Reload the account list.");
    }
    await save({ serverId, connectionId, operation });
    notifyOAuthConnectionsChanged();
  };
  return { isAdmin: canManage, setSharing, changedAt };
}
