import timers from "node:timers/promises";
import { isPlatformApiError, PlatformApiError } from "@mcpjam/sdk/platform";
import type { PlatformOperationContext } from "./platform-command.js";

const SLOT_WAIT_MS = 30 * 60_000;
const MAX_DELAY_MS = 120_000;

export function isRunSlotRefusal(error: unknown): boolean {
  return (
    isPlatformApiError(error) &&
    error.status === 429 &&
    error.details?.reason === "CONCURRENT_RUN_LIMIT"
  );
}

export function waitForRunSlot({
  signal,
  resetDeadline,
}: Pick<PlatformOperationContext, "signal" | "resetDeadline">) {
  return async <T>(create: () => Promise<T>): Promise<T> => {
    let deadline: number | undefined;
    let delay = 15_000;
    const timeout = new PlatformApiError(
      "Timed out after 30 minutes waiting for a run slot. Check active runs before retrying.",
      "TIMEOUT",
      { status: 0 },
    );
    for (;;) {
      signal.throwIfAborted();
      if (deadline !== undefined && Date.now() >= deadline) throw timeout;
      try {
        return await create();
      } catch (error) {
        signal.throwIfAborted();
        if (!isRunSlotRefusal(error)) throw error;
        if (deadline === undefined) {
          // Only a refused launch trades the upload deadline for the slot budget.
          deadline = Date.now() + SLOT_WAIT_MS;
          resetDeadline(SLOT_WAIT_MS, timeout);
          process.stderr.write(
            "Concurrent run limit reached; waiting for a run slot.\n",
          );
        }
        const jittered = Math.round(delay * (0.9 + Math.random() * 0.2));
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw timeout;
        try {
          await timers.setTimeout(
            Math.min(jittered, MAX_DELAY_MS, remaining),
            undefined,
            { signal },
          );
        } catch (error) {
          signal.throwIfAborted();
          throw error;
        }
        delay = Math.min(delay * 2, MAX_DELAY_MS);
      }
    }
  };
}
