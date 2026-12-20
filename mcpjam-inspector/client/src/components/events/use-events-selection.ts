import { useLayoutEffect, useRef, useState } from "react";
import type { EventsFeedEntryView } from "@/shared/events-api";
import type { EventsBrowseTab } from "./EventsSidebar";

function read(key: string | null) {
  if (!key) return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function projectKey(
  actor: string | null,
  project: string | null,
  hosted: boolean,
) {
  return actor && project
    ? `mcp-events-selection:${JSON.stringify([actor, project, hosted])}`
    : null;
}

export function lastEventsServer(
  actor: string | null,
  project: string | null,
  hosted: boolean,
) {
  return read(projectKey(actor, project, hosted));
}

type Selection = {
  tab: EventsBrowseTab;
  items: Partial<Record<EventsBrowseTab, string>>;
  showDetails: boolean;
};

// Sequence numbers can be reused after a local server restarts.
export function occurrenceKey(entry: EventsFeedEntryView) {
  return JSON.stringify([
    entry.seq,
    entry.receivedAt,
    entry.logicalSubscriptionId,
  ]);
}

function restore(key: string | null): Selection {
  const fallback: Selection = { tab: "events", items: {}, showDetails: false };
  const value = read(key);
  if (!value) return fallback;
  try {
    const saved: unknown = JSON.parse(value);
    if (!Array.isArray(saved)) return fallback;
    const [tab, id, showDetails = true] = saved;
    if (tab !== "events" && tab !== "subscriptions" && tab !== "occurrences")
      return fallback;
    return typeof id === "string"
      ? { tab, items: { [tab]: id }, showDetails: showDetails === true }
      : { tab, items: {}, showDetails: false };
  } catch {
    return fallback;
  }
}

export function useEventsSelection(
  actor: string | null,
  project: string | null,
  server: string | null,
  hosted: boolean,
  serverName?: string,
) {
  const scope = projectKey(actor, project, hosted);
  const key = scope && server ? `${scope}:${server}` : null;
  const [state, setState] = useState(() => ({ server, ...restore(key) }));
  if (state.server !== server) {
    setState({ server, ...restore(key) });
  }

  // An async subscription can finish after navigation or unmount.
  const current = useRef<typeof state | null>(null);
  useLayoutEffect(() => {
    current.current = state;
    return () => {
      current.current = null;
    };
  }, [state]);

  function select(tab: EventsBrowseTab, id?: string | null) {
    if (current.current !== state) return;
    const items =
      id === undefined
        ? state.items
        : { ...state.items, [tab]: id ?? undefined };
    const showDetails = !!id;
    setState({ server, tab, items, showDetails });
    if (!key || !scope || !serverName) return;
    try {
      // Keep other tabs' choices in memory. Persist only the active one.
      localStorage.setItem(key, JSON.stringify([tab, items[tab], showDetails]));
      localStorage.setItem(scope, serverName);
    } catch {
      // Storage may be disabled or full. The current selection still works.
      return;
    }
  }

  return { ...state, select };
}
