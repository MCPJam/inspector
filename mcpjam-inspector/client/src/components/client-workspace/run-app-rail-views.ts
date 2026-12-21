import type { ClientAppsView } from "@/components/client-workspace/ClientAppsSection";
import type { RailEntrypoint } from "@/components/host-workspace/use-extension-rail";
import type { RunAppCatalog, RunWorkspaceIntent } from "@/shared/unattended-workspace";

/**
 * The sidebar's and side panel's views of a run's catalog. `parts`, on the
 * client page, adds each App's quick action and settings, and a row for a
 * server that offers settings without a global entry, as the Playground's
 * sidebar lists one.
 */
export function runAppRailViews(
  catalog: RunAppCatalog | undefined,
  dispatch: (intent: RunWorkspaceIntent) => Promise<void>,
  canOpen = false,
  parts = false,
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
    ...(parts && canOpen && {
      runQuickAction: ({ server, quickAction }) => {
        if (quickAction) void dispatch({ kind: "quick-action", serverId: server.serverId, toolName: quickAction.toolName });
      },
      hasSettings: (serverId) => !!catalog.servers.find((server) => server.serverId === serverId)?.settings,
      openSettings: (serverId) => void dispatch({ kind: "settings", serverId }),
    }),
  };
  const sidebar: ClientAppsView["apps"][number][] = [];
  const panels: RailEntrypoint[] = [];
  for (const { entries, serverId, name, icons, settings } of catalog.servers) {
    const server = { serverId, name, icons };
    for (const declaration of entries) {
      if (declaration.kind === "thread") panels.push({ server, declaration });
      if (declaration.kind === "global") {
        sidebar.push({
          id: JSON.stringify([serverId, declaration.toolName]),
          server,
          title: declaration.title,
          declaration,
          quickAction: entries.find((entry) => entry.kind === "quick-action" && entry.toolName === declaration.toolName),
        });
      }
    }
    if (parts && settings && !entries.some((entry) => entry.kind === "global")) {
      sidebar.push({ id: JSON.stringify([serverId, null]), server, title: name });
    }
  }
  return { apps: { ...apps, apps: sidebar }, panels, onOpenPanel: canOpen ? ({ server, declaration }) => {
    if (!declaration.unopenable) void dispatch({
      kind: "open-app", entrypoint: "thread", serverId: server.serverId, toolName: declaration.toolName,
    });
  } : undefined };
}
