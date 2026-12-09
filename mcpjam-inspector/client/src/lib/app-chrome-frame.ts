import { useCallback } from "react";

/**
 * Publishes how the working panel's top corners round, so the Ask MCPJam card
 * docked beside it can share that shape.
 */
export const CHROME_PANEL_RADIUS = "--app-chrome-panel-radius";

/** Ref callback for the working panel; React runs its cleanup on detach. */
export function useChromePanelFrameRef(rounded: boolean) {
  return useCallback(
    (panel: HTMLElement | null) => {
      if (!panel) return;
      const root = document.documentElement.style;
      root.setProperty(CHROME_PANEL_RADIUS, rounded ? "1rem" : "0px");
      return () => {
        root.removeProperty(CHROME_PANEL_RADIUS);
      };
    },
    [rounded],
  );
}
