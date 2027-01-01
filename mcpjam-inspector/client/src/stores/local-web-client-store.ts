import { create } from "zustand";
import { delay } from "@/lib/delay";
import {
  installLocalBrowser,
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

export const LOCAL_STATUS_REFRESH_MS = 2_000;

/** A check or an install finishes by itself; until then it is read again. */
function settling(status: LocalWebClientStatus | undefined): boolean {
  return (
    !status ||
    status.signIn === "checking" ||
    status.browser.state === "installing" ||
    (status.signIn === "signed_in" && status.relay === "connecting")
  );
}

const watchers = new Map<WebClientVendor, number>();
const polling = new Set<WebClientVendor>();

/**
 * Reads the status now, and again while it settles, for as long as anything
 * watches it. A settled status isn't read again: each read past the
 * Inspector's minute-long cache starts a browser to check the sign-in.
 */
export function watchLocalWebClient(vendor: WebClientVendor): () => void {
  watchers.set(vendor, (watchers.get(vendor) ?? 0) + 1);
  if (!polling.has(vendor)) void pollWhileWatched(vendor);
  // A poll between reads would leave a new watcher waiting for its first one.
  else
    useLocalWebClientStore
      .getState()
      .refresh(vendor)
      .catch((error: unknown) => {
        // The store keeps the error for the pane; the poll reads again.
        console.debug("[web-clients] the local status read failed", error);
      });
  return () => {
    const left = (watchers.get(vendor) ?? 1) - 1;
    if (left > 0) watchers.set(vendor, left);
    else watchers.delete(vendor);
  };
}

/**
 * Starts the Chromium install, then reads the status again while it runs, so
 * the pane shows its progress.
 */
export async function installLocalWebClientBrowser(
  vendor: WebClientVendor,
): Promise<void> {
  await installLocalBrowser();
  if (!polling.has(vendor)) void pollWhileWatched(vendor);
}

async function pollWhileWatched(vendor: WebClientVendor): Promise<void> {
  polling.add(vendor);
  try {
    await poll(vendor);
  } finally {
    polling.delete(vendor);
  }
}

async function poll(vendor: WebClientVendor): Promise<void> {
  const store = useLocalWebClientStore.getState();
  for (;;) {
    try {
      await store.refresh(vendor);
    } catch (error) {
      // The store keeps the error for the pane; a read is retried on request.
      console.debug("[web-clients] the local status read failed", error);
      return;
    }
    if (!watchers.has(vendor)) return;
    if (!settling(useLocalWebClientStore.getState().statuses[vendor])) return;
    await delay(LOCAL_STATUS_REFRESH_MS);
    if (!watchers.has(vendor)) return;
  }
}
