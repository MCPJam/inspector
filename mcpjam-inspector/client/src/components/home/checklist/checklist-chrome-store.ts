import { useCallback } from "react";
import { create } from "zustand";

/**
 * Whether Home is showing the setup checklist. Home hides the app header for
 * signed-in users because its composer is the way into MCPJam Agent; the
 * checklist replaces that composer, so the shell keeps the header (and its
 * Ask button) while the checklist is on screen.
 */
interface ChecklistChromeState {
  checklistShown: boolean;
  setChecklistShown: (shown: boolean) => void;
}

export const useChecklistChromeStore = create<ChecklistChromeState>((set) => ({
  checklistShown: false,
  setChecklistShown: (shown) => set({ checklistShown: shown }),
}));

/** Ref for the checklist's root: the header shows while it is mounted. */
export function useChecklistChromeRef() {
  const setChecklistShown = useChecklistChromeStore(
    (s) => s.setChecklistShown,
  );
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node) return;
      setChecklistShown(true);
      return () => setChecklistShown(false);
    },
    [setChecklistShown],
  );
}
