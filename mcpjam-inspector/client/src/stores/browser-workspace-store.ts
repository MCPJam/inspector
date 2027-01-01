import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useBrowserComparisonStore } from "./browser-comparison-store";

export const DEFAULT_BROWSER_PANEL_SIZE = 60;
export const MIN_BROWSER_PANEL_SIZE = 25;
export const MAX_BROWSER_PANEL_SIZE = 85;

/** Conversation IDs are globally unique; no action substitutes the selected chat. */
export interface BrowserWorkspaceState {
  conversations: Record<string, { open: boolean; expanded: boolean }>;
  size: number;
  collapsedRailForBrowser: boolean;
  /**
   * A live browser tool just started. The workspace panel opens from
   * `conversations[id].open`; the right-rail fallback tab watches this
   * sequence so it can switch to Browser without yanking someone who
   * already left that tab.
   */
  revealSeq: number;
  revealConversationId: string | null;
  /**
   * The clients each chat's panel already opened by itself for. Kept with the
   * panels, so a person's close holds across reloads and chat switches.
   */
  autoOpened: Record<string, string[]>;
  openBrowser: (conversationId: string) => void;
  /** Opens the panel the first time a chat shows this client, never again. */
  openBrowserOnce: (conversationId: string, client: string) => void;
  closeBrowser: (conversationId: string) => void;
  setExpanded: (conversationId: string, expanded: boolean) => void;
  setSize: (size: number) => void;
  noteRailCollapsed: () => void;
}

export const useBrowserWorkspaceStore = create<BrowserWorkspaceState>()(
  persist(
    (set) => ({
      conversations: {},
      size: DEFAULT_BROWSER_PANEL_SIZE,
      collapsedRailForBrowser: false,
      revealSeq: 0,
      revealConversationId: null,
      autoOpened: {},
      openBrowser: (conversationId) => {
        const id = useBrowserComparisonStore
          .getState()
          .noteBrowsing(conversationId);
        set((state) => {
          if (!id) return state;
          const alreadyOpen = state.conversations[id]?.open;
          return {
            conversations: alreadyOpen
              ? state.conversations
              : {
                  ...state.conversations,
                  [id]: { open: true, expanded: false },
                },
            revealSeq: state.revealSeq + 1,
            revealConversationId: id,
          };
        });
      },
      openBrowserOnce: (conversationId, client) =>
        set((state) => {
          const openedClients = state.autoOpened[conversationId] ?? [];
          if (!conversationId || openedClients.includes(client)) return state;
          // A vendor preview is not a live browser-tool reveal. The fallback
          // rail shouldn't open when the next client's config is still loading.
          return {
            conversations: state.conversations[conversationId]?.open
              ? state.conversations
              : {
                  ...state.conversations,
                  [conversationId]: { open: true, expanded: false },
                },
            autoOpened: {
              ...state.autoOpened,
              [conversationId]: [...openedClients, client],
            },
          };
        }),
      closeBrowser: (id) =>
        set((state) => {
          if (
            !state.conversations[id]?.open &&
            !state.conversations[id]?.expanded
          )
            return state;
          return {
            conversations: {
              ...state.conversations,
              [id]: { open: false, expanded: false },
            },
          };
        }),
      setExpanded: (id, expanded) =>
        set((state) => {
          if (!id || !!state.conversations[id]?.expanded === expanded)
            return state;
          return {
            conversations: {
              ...state.conversations,
              [id]: { open: state.conversations[id]?.open ?? false, expanded },
            },
          };
        }),
      setSize: (size) =>
        set((state) => {
          const clamped = Math.min(
            MAX_BROWSER_PANEL_SIZE,
            Math.max(MIN_BROWSER_PANEL_SIZE, Math.round(size)),
          );
          return state.size === clamped ? state : { size: clamped };
        }),
      noteRailCollapsed: () =>
        set((state) =>
          state.collapsedRailForBrowser
            ? state
            : { collapsedRailForBrowser: true },
        ),
    }),
    {
      name: "mcpjam.playground.browserWorkspace",
      // Restoring visibility only attaches an existing browser. Mounting an
      // empty panel never provisions one. Expansion remains transient.
      partialize: (state) => ({
        size: state.size,
        collapsedRailForBrowser: state.collapsedRailForBrowser,
        conversations: Object.fromEntries(
          Object.entries(state.conversations)
            .slice(-200)
            .map(([id, view]) => [id, { open: view.open, expanded: false }]),
        ),
        autoOpened: Object.fromEntries(
          Object.entries(state.autoOpened).slice(-200),
        ),
      }),
    },
  ),
);
