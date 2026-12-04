import { create } from "zustand";

/**
 * Holds a sign-in until the visitor chooses Continue here or closes the prompt.
 * `appName` outlives `open` so the dialog keeps its copy while it animates out.
 */
export const useInAppBrowserSignInStore = create<{
  open: boolean;
  appName: string | null;
  resolve: ((continueHere: boolean) => void) | null;
  ask: (appName: string) => Promise<boolean>;
  answer: (continueHere: boolean) => void;
}>((set, get) => ({
  open: false,
  appName: null,
  resolve: null,
  ask: (appName) => {
    get().answer(false);
    return new Promise((resolve) => set({ open: true, appName, resolve }));
  },
  answer: (continueHere) => {
    const { resolve } = get();
    set({ open: false, resolve: null });
    resolve?.(continueHere);
  },
}));
