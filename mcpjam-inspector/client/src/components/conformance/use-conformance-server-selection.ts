import { useEffect } from "react";
import type { ServerWithName } from "@/hooks/use-app-state";

const LAST_SERVER_KEY = "mcpjam.conformance.lastServer.v1";

function readLastServer(): string | null {
  try {
    return window.localStorage.getItem(LAST_SERVER_KEY);
  } catch {
    return null;
  }
}

function rememberServer(name: string): void {
  try {
    window.localStorage.setItem(LAST_SERVER_KEY, name);
  } catch {
    // The selection still works when the browser blocks local storage.
    return;
  }
}

export function useConformanceServerSelection(
  server?: ServerWithName | null,
  servers?: ServerWithName[],
  onSelectServer?: (name: string) => void,
) {
  // The app-wide selection can be empty, or a server this page does not
  // offer, and the picker then reads "Select a server" while the page still
  // names another one — two servers left people unsure which one ran. When
  // the selection is not one this page offers, pick for them: the server
  // last selected here, otherwise the first connected, otherwise the first.
  const selectionIsOffered = Boolean(
    server?.name && servers?.some((offered) => offered.name === server.name),
  );
  // A selection that is reconnecting is still the user's choice: switching
  // away would remount the run view and drop a run in flight on it.
  const selectionIsReconnecting = server?.connectionStatus === "connecting";
  useEffect(() => {
    if (!servers || servers.length === 0 || !onSelectServer) return;
    if (selectionIsOffered && server?.name) return rememberServer(server.name);
    if (selectionIsReconnecting) return;
    const remembered = readLastServer();
    const next =
      servers.find((offered) => offered.name === remembered) ??
      servers.find((offered) => offered.connectionStatus === "connected") ??
      servers[0]!;
    onSelectServer(next.name);
  }, [
    servers,
    onSelectServer,
    selectionIsOffered,
    selectionIsReconnecting,
    server?.name,
  ]);
  return { selectionIsOffered, selectionIsReconnecting };
}
