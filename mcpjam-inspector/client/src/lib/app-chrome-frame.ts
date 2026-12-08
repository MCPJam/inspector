import { useCallback } from "react";

/**
 * Publishes where the working panel starts and how its top corners round, so
 * surfaces outside it (the Ask MCPJam panel) can line up with it.
 */
export const CHROME_PANEL_TOP = "--app-chrome-panel-top";
export const CHROME_PANEL_RADIUS = "--app-chrome-panel-radius";

/** Ref callback for the working panel; React runs its cleanup on detach. */
export function useChromePanelFrameRef(rounded: boolean) {
  return useCallback(
    (panel: HTMLElement | null) => {
      const parent = panel?.parentElement;
      if (!panel || !parent) return;
      const root = document.documentElement.style;
      const publish = () => {
        const top =
          panel.getBoundingClientRect().top -
          parent.getBoundingClientRect().top;
        root.setProperty(CHROME_PANEL_TOP, `${Math.max(0, Math.round(top))}px`);
      };
      root.setProperty(CHROME_PANEL_RADIUS, rounded ? "1rem" : "0px");
      publish();
      const observer = new ResizeObserver(publish);
      observer.observe(panel);
      observer.observe(parent);
      return () => {
        observer.disconnect();
        root.removeProperty(CHROME_PANEL_TOP);
        root.removeProperty(CHROME_PANEL_RADIUS);
      };
    },
    [rounded],
  );
}
