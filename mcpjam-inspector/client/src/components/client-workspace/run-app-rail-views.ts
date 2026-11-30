import type { ClientAppsView } from "@/components/client-workspace/ClientAppsSection";
import type { RailEntrypoint } from "@/components/host-workspace/use-extension-rail";
import type { RunAppCatalog, RunWorkspaceIntent } from "@/shared/unattended-workspace";

export function runAppRailViews(
  catalog: RunAppCatalog | undefined,
  dispatch: (intent: RunWorkspaceIntent) => Promise<void>,
  canOpen = false,
): { apps?: ClientAppsView; panels?: RailEntrypoint[]; onOpenPanel?: (entry: RailEntrypoint) => void } {
  if (!catalog) return {};
  const apps: ClientAppsView = {
    enabled: true,
    activeId: null,
    isOpen: () => false,
    apps: [],
    failedServers: catalog.servers.filter((server) => server.failed),
    retryDiscovery: (serverId) => void dispatch({ kind: "retry-discovery", serverId }),
    open: canOpen ? ({ server, declaration }) => {
      if (declaration && !declaration.unopenable) void dispatch({
        kind: "open-app", entrypoint: "global", serverId: server.serverId, toolName: declaration.toolName,
      });
    } : undefined,
  };
  const sidebar: ClientAppsView["apps"][number][] = [];
  const panels: RailEntrypoint[] = [];
  for (const { entries, serverId, name, icons } of catalog.servers) {
    const server = { serverId, name, icons };
    for (const declaration of entries) {
      if (declaration.kind === "thread") panels.push({ server, declaration });
      if (declaration.kind === "global") {
        sidebar.push({
          id: JSON.stringify([serverId, declaration.toolName]),
          server,
          title: declaration.title,
          declaration,
        });
      }
    }
  }
  return { apps: { ...apps, apps: sidebar }, panels, onOpenPanel: canOpen ? ({ server, declaration }) => {
    if (!declaration.unopenable) void dispatch({
      kind: "open-app", entrypoint: "thread", serverId: server.serverId, toolName: declaration.toolName,
    });
  } : undefined };
}
