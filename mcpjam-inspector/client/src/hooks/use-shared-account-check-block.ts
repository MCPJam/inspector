import { useHostedOAuthConnections } from "@/hooks/use-hosted-oauth-connections";
import { useProjectServers } from "@/hooks/useProjects";
import { HOSTED_MODE } from "@/lib/config";
import { hostedOnlyMessage } from "@/lib/hosted-only";

/**
 * Why this app can't check a server, or undefined when it can. A local app
 * never holds a shared account's token, so conformance and readiness checks of
 * a server whose account in use is shared run in the hosted app only. The
 * server refuses them with the same sentence.
 */
export function useSharedAccountCheckBlock(
  projectId?: string | null,
  serverId?: string | null,
): string | undefined {
  const { servers } = useProjectServers({
    projectId: projectId ?? null,
    isAuthenticated: !HOSTED_MODE && !!serverId,
  });
  const server = servers?.find((entry) => entry._id === serverId);
  const { connections } = useHostedOAuthConnections(
    projectId,
    serverId,
    !HOSTED_MODE &&
      (server?.oauthSharing === "shared" ||
        server?.oauthSharingChangedAt !== undefined),
  );
  const access = connections.find((row) => row.isDefault)?.access;
  return access === "shared" || access === "project"
    ? hostedOnlyMessage({
        feature: "Checking a server that uses a shared sign-in",
      })
    : undefined;
}
