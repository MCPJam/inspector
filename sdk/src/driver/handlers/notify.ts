import type { DriverContext } from "../context.js";
import type { CallbackRef } from "../protocol/common.js";
import { toWire } from "../wire.js";

/**
 * An engine hook the engine never waits on (a logger, a progress report),
 * backed by a client callback. A failed callback is reported on stderr, which
 * the client shows.
 */
/**
 * A callback the engine waits for (`onEvent`, whose end-of-run wait must
 * cover the client's work). A failure rejects, for the engine to record.
 */
export function awaited(
  ctx: DriverContext,
  ref: CallbackRef
): (...args: unknown[]) => Promise<void> {
  const call = ctx.callback(ref);
  return async (...args) => {
    await call(...args.map(toWire));
  };
}

export function notifier(
  ctx: DriverContext,
  ref: CallbackRef,
  name: string
): (...args: unknown[]) => void {
  const call = ctx.callback(ref);
  return (...args) => {
    call(...args.map(toWire)).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`mcpjam driver: the ${name} callback failed: ${reason}`);
    });
  };
}
