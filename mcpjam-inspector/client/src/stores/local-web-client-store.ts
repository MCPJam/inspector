import { create } from "zustand";
import {
  readLocalWebClientStatus,
  signInLocalWebClient,
  type LocalWebClientStatus,
} from "@/lib/web-accounts/local-sign-in";
import type { WebClientVendor } from "@/shared/web-clients";

/*
 * The sign-in for Claude web and ChatGPT web on this computer, as the
 * browser pane and the composer both show it. One sign-in window per vendor:
 * the chip's Sign in and a held prompt share it.
 */

interface LocalWebClientState {
  statuses: Partial<Record<WebClientVendor, LocalWebClientStatus>>;
  /** Why the last status read failed, until the next one answers. */
  errors: Partial<Record<WebClientVendor, string>>;
  signingIn: Partial<Record<WebClientVendor, boolean>>;
  refresh: (vendor: WebClientVendor) => Promise<LocalWebClientStatus>;
  signIn: (vendor: WebClientVendor) => Promise<LocalWebClientStatus>;
}

const openWindows = new Map<WebClientVendor, Promise<LocalWebClientStatus>>();

export const useLocalWebClientStore = create<LocalWebClientState>()((set) => {
  const put = (vendor: WebClientVendor, status: LocalWebClientStatus) =>
    set((state) => ({
      statuses: { ...state.statuses, [vendor]: status },
      errors: { ...state.errors, [vendor]: undefined },
    }));
  const fail = (vendor: WebClientVendor, error: unknown) =>
    set((state) => ({
      errors: {
        ...state.errors,
        [vendor]: error instanceof Error ? error.message : String(error),
      },
    }));
  return {
    statuses: {},
    errors: {},
    signingIn: {},
    refresh: async (vendor) => {
      try {
        const status = await readLocalWebClientStatus(vendor);
        put(vendor, status);
        return status;
      } catch (error) {
        fail(vendor, error);
        throw error;
      }
    },
    signIn: (vendor) => {
      const open = openWindows.get(vendor);
      if (open) return open;
      set((state) => ({ signingIn: { ...state.signingIn, [vendor]: true } }));
      const closed = signInLocalWebClient(vendor)
        .then(
          (status) => {
            put(vendor, status);
            return status;
          },
          (error: unknown) => {
            fail(vendor, error);
            throw error;
          },
        )
        .finally(() => {
          openWindows.delete(vendor);
          set((state) => ({
            signingIn: { ...state.signingIn, [vendor]: false },
          }));
        });
      openWindows.set(vendor, closed);
      return closed;
    },
  };
});
