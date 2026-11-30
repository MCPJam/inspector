import { create } from "zustand";

/** Holds a sign-in until the visitor chooses Continue here or closes the prompt. */
export const useInAppBrowserSignInStore = create<{
  appName: string | null;
  resolve: ((continueHere: boolean) => void) | null;
  ask: (appName: string) => Promise<boolean>;
  answer: (continueHere: boolean) => void;
}>((set, get) => ({
  appName: null,
  resolve: null,
  ask: (appName) => {
    get().answer(false);
    return new Promise((resolve) => set({ appName, resolve }));
  },
  answer: (continueHere) => {
    const { resolve } = get();
    set({ appName: null, resolve: null });
    resolve?.(continueHere);
  },
}));
