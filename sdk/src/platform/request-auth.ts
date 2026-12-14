import { awaitWithSignal } from "../abort-signal.js";
import { composeAbortSignals } from "../compose-abort-signals.js";
import { PlatformApiError } from "./errors.js";

/** Each request stops waiting at its own deadline. A rotating token exchange can finish for other requests. */
export async function getAuthBeforeDeadline(
  getAuth: () => string | Promise<string>,
  path: string,
  timeout: { ms: number; at: number },
  parent?: AbortSignal
): Promise<string> {
  parent?.throwIfAborted();
  const controller = new AbortController();
  const { signal, dispose } = composeAbortSignals(
    parent ? [parent, controller.signal] : [controller.signal]
  );
  const expired = () =>
    new PlatformApiError(
      `Request to ${path} timed out after ${timeout.ms}ms`,
      "TIMEOUT",
      { status: 0, endpoint: path }
    );
  const timer = setTimeout(
    () => controller.abort(expired()),
    Math.max(0, timeout.at - Date.now())
  );
  try {
    const token = await awaitWithSignal(Promise.resolve(getAuth()), signal);
    if (Date.now() >= timeout.at) throw expired();
    return token;
  } finally {
    clearTimeout(timer);
    dispose();
  }
}
