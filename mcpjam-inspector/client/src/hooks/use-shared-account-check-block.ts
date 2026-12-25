import { useHostedOAuthConnections } from "@/hooks/use-hosted-oauth-connections";
import { useProjectServers } from "@/hooks/useProjects";
import { HOSTED_MODE } from "@/lib/config";
import { hostedOnlyMessage } from "@/lib/hosted-only";

export const CHECKING_ACCESS = "Checking account access…";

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
  const { servers, isLoading } = useProjectServers({
    projectId: projectId ?? null,
    isAuthenticated: !HOSTED_MODE && !!serverId,
  });
  const server = servers?.find((entry) => entry._id === serverId);
  const check =
    !HOSTED_MODE &&
    !!projectId &&
    !!serverId &&
    (server?.oauthSharing === "shared" ||
      server?.oauthSharingChangedAt !== undefined);
  const { connections, loaded, error } = useHostedOAuthConnections(
    projectId,
    serverId,
    check,
  );
  if (!HOSTED_MODE && isLoading) return CHECKING_ACCESS;
  if (!check) return;
  if (error) return "Couldn’t load accounts. Reload the page to try again.";
  if (!loaded) return CHECKING_ACCESS;
  const access = connections.find((row) => row.isDefault)?.access;
  return access === "shared" || access === "project"
    ? hostedOnlyMessage({
        feature: "Checking a server that uses a shared sign-in",
      })
    : undefined;
}
