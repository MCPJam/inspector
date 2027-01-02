import { Script } from "node:vm";

const HOOK = "__mcpjamTimedCall";
const call = new Script(`globalThis.${HOOK}()`);

export class TooSlow extends Error {
  override name = "TooSlow";
}

/**
 * Runs `work` and stops it after `ms`, even inside a loop or a regular
 * expression that never ends. A timer cannot do that, because it waits for the
 * code to finish. Covers work done before the first `await`.
 * `times` allows a multiple of `ms` and still reports `ms`.
 */
export function withinTime<T>(ms: number, work: () => T, times = 1): T {
  let result: { value: T } | undefined;
  const previous = Object.getOwnPropertyDescriptor(globalThis, HOOK);
  Object.defineProperty(globalThis, HOOK, {
    configurable: true,
    value: () => {
      result = { value: work() };
    },
  });
  try {
    call.runInThisContext({ timeout: ms * times });
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT"
    ) {
      throw new TooSlow(`finishes within ${ms} ms`);
    }
    throw error;
  } finally {
    if (previous) Object.defineProperty(globalThis, HOOK, previous);
    else Reflect.deleteProperty(globalThis, HOOK);
  }
  return result!.value;
}
