import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { loadEventsCatalog } from "@/lib/apis/mcp-events-api";
import type { EventsListResponse } from "@/shared/events-api";
import { errorMessage } from "./event-utils";

export type CatalogState = "idle" | "loading" | "ready" | "error";

export interface EventsCatalog {
  catalog: EventsListResponse | null;
  catalogState: CatalogState;
  catalogError: string | null;
  retry: () => void;
  loadingMore: boolean;
  loadMoreEvents: () => Promise<void>;
}

/** Load the current server's event types and refresh them on retry. */
export function useEventsCatalog({
  hasServer,
  serverName,
  connected,
}: {
  hasServer: boolean;
  serverName?: string;
  connected: boolean;
}): EventsCatalog {
  const [catalog, setCatalog] = useState<EventsListResponse | null>(null);
  const [catalogState, setCatalogState] = useState<CatalogState>("idle");
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const activeServer = hasServer && connected ? serverName : undefined;
  const [catalogServer, setCatalogServer] = useState(activeServer);

  // Reset before commit so the new server never renders the previous handshake.
  if (catalogServer !== activeServer) {
    setCatalogServer(activeServer);
    setCatalog(null);
    setCatalogState("idle");
    setCatalogError(null);
  }

  useEffect(() => {
    if (!activeServer) return;
    let cancelled = false;
    setCatalogState("loading");
    setCatalogError(null);
    loadEventsCatalog(activeServer)
      .then((result) => {
        if (cancelled) return;
        setCatalog(result);
        setCatalogState("ready");
      })
      .catch((error) => {
        if (cancelled) return;
        setCatalog(null);
        setCatalogState("error");
        setCatalogError(
          errorMessage(error, "Could not check events support. Try again."),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [activeServer, catalogAttempt]);

  const loadMoreEvents = useCallback(async () => {
    if (!serverName || !catalog?.nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await loadEventsCatalog(serverName, catalog.nextCursor);
      setCatalog((previous) =>
        previous
          ? {
              ...previous,
              events: [...previous.events, ...page.events],
              nextCursor: page.nextCursor,
            }
          : page,
      );
    } catch (error) {
      toast.error(
        errorMessage(error, "Could not load more event types. Try again."),
      );
    } finally {
      setLoadingMore(false);
    }
  }, [serverName, catalog?.nextCursor]);

  const retry = useCallback(
    () => setCatalogAttempt((attempt) => attempt + 1),
    [],
  );

  return {
    catalog,
    catalogState,
    catalogError,
    retry,
    loadingMore,
    loadMoreEvents,
  };
}
