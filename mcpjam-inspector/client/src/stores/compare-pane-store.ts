import type { EventsSupportHost } from "@mcpjam/sdk/browser";
import { create } from "zustand";
import type { EnvironmentOverrides } from "@/shared/execution-target";

/** What the Tools sidebar needs to show one Compare pane. */
export interface ComparePaneOption {
  paneId: string;
  label: string;
  logoSrc?: string;
  modelName?: string;
  /** The pane's configured servers, absent when its environment is unresolved. */
  serverSummary?: string;
  /** The client the pane runs; its built-in and browser tools are listed. */
  hostId: string | null;
  /** The environment an environment pane runs; null for a client pane. */
  environmentId: string | null;
  /**
   * How an environment pane narrows its environment. Absent: it follows the
   * environment. `serverIds: []` is an explicit "no servers".
   */
  environmentOverrides?: EnvironmentOverrides;
  /** The pane's own servers, or null when it follows the shared selection. */
  serverNames: string[] | null;
  /** Events use the resolved pane, even when the Tools rail follows the composer. */
  events?: {
    conversationId?: string;
    client: EventsSupportHost | null;
    servers: readonly string[];
    environmentServers?: { name: string; serverId: string; source: string | null }[];
    unavailable?: boolean;
    revision?: number;
  };
  /** Adds a server to the pane before it connects; returns how to undo that. */
  onServerChosen?: (serverName: string) => (() => void) | undefined;
}

interface ComparePaneState {
  /** Client or model panes while Compare is active. */
  panes: ComparePaneOption[];
  selectedPaneId: string | null;
  // A history preview temporarily hides the live chats from the sidebar.
  replaying: boolean;
  eventPanes: ComparePaneOption[];
  publishPanes: (panes: ComparePaneOption[], replaying?: boolean) => void;
  selectPane: (paneId: string) => void;
}

/**
 * The Playground's Compare grid and its Tools sidebar are siblings, so the
 * grid publishes its panes here and the sidebar shows the selected one. A
 * selection that left the lineup falls back to pane 0.
 */
export const useComparePaneStore = create<ComparePaneState>((set) => ({
  panes: [],
  selectedPaneId: null,
  replaying: false,
  eventPanes: [],
  publishPanes: (panes, replaying = false) =>
    set((state) => ({
      panes,
      replaying,
      eventPanes: replaying ? state.eventPanes : panes,
      selectedPaneId: panes.some((pane) => pane.paneId === state.selectedPaneId)
        ? state.selectedPaneId
        : (panes[0]?.paneId ?? null),
    })),
  selectPane: (selectedPaneId) => set({ selectedPaneId }),
}));

/** The pane the sidebar shows, or null when Compare is not running clients. */
export function useSelectedComparePane(): ComparePaneOption | null {
  return useComparePaneStore(
    (state) =>
      state.panes.find((pane) => pane.paneId === state.selectedPaneId) ??
      state.panes[0] ??
      null,
  );
}
