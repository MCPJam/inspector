/**
 * The Convex client and bearer a run on this machine hands the eval runner.
 *
 * Such a run has no MCPJam backend run: its rows go to `local-run.ts`, and
 * its model to the caller. Every Convex call refuses, so a runner path that
 * would still reach the backend fails loudly instead of sending a write.
 */

import { ConvexHttpClient } from "convex/browser";
import type { RenewingBearer } from "../../../utils/run-bearer.js";

export const NO_BACKEND_MESSAGE =
  "A run on this machine has no MCPJam backend run; nothing may be sent to one.";

class NoBackendConvexClient extends ConvexHttpClient {
  constructor() {
    super("https://local-run.invalid");
  }
  override query(): Promise<never> {
    return Promise.reject(new Error(NO_BACKEND_MESSAGE));
  }
  override mutation(): Promise<never> {
    return Promise.reject(new Error(NO_BACKEND_MESSAGE));
  }
  override action(): Promise<never> {
    return Promise.reject(new Error(NO_BACKEND_MESSAGE));
  }
}

export function noBackendConvexClient(): ConvexHttpClient {
  return new NoBackendConvexClient();
}

/**
 * No member session: an empty token. The runner reads it eagerly in places
 * that never send it (a rollout check decodes its subject and, finding none,
 * answers off), and an empty token makes its upload targets absent
 * (`evalSnapshotUploadTarget`). A Convex call is refused by the client above.
 */
export const NO_BACKEND_BEARER: RenewingBearer = {
  current: () => "",
  last: () => "",
  onRenew() {},
};
