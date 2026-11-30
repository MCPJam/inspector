import { create } from "zustand";

export const useInAppBrowserSignInStore = create<{
  appName: string | null;
  continueHere: (() => void | Promise<void>) | null;
  show: (appName: string, continueHere: () => void | Promise<void>) => void;
  dismiss: () => void;
}>((set) => ({
  appName: null,
  continueHere: null,
  show: (appName, continueHere) => set({ appName, continueHere }),
  dismiss: () => set({ appName: null, continueHere: null }),
}));
