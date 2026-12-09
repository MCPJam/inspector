import { useState } from "react";
import type { ServerWithName } from "@/hooks/use-app-state";
import { useAppRouteContext } from "@/lib/app-route-context";
import { ServerDetailModal } from "../connection/ServerDetailModal";

export interface ServerConfigurationTarget {
  server: ServerWithName;
  serverId?: string;
  trigger: HTMLElement | null;
}

export function RunReviewServerConfiguration({
  server,
  serverId,
  trigger,
  onClose,
}: ServerConfigurationTarget & {
  onClose: () => void;
}) {
  const {
    activeProject,
    convexProjectId,
    displayServerConfigs,
    handleDisconnect,
    handleReconnect,
    handleUpdate,
    isAuthenticated,
  } = useAppRouteContext();
  const [name, setName] = useState(server.name);

  return (
    <ServerDetailModal
      isOpen
      server={displayServerConfigs[name] ?? server}
      defaultTab="configuration"
      trigger={trigger}
      onClose={onClose}
      onSubmit={async (form, originalName) => {
        const result = await handleUpdate(originalName, form);
        setName(result.serverName);
        return result;
      }}
      onDisconnect={handleDisconnect}
      onReconnect={handleReconnect}
      existingServerNames={Object.keys(displayServerConfigs)}
      projectClientConfig={activeProject?.clientConfig}
      projectId={convexProjectId}
      hostedServerId={serverId}
      organizationId={activeProject?.organizationId}
      isSignedIn={isAuthenticated}
      projectXaaDefaultIdentity={activeProject?.xaaTestDefaults?.defaultIdentity}
    />
  );
}
