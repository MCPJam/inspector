import type { z } from "zod";

import type { HandleTable } from "./handles.js";
import type { CallbackRef, HandleRef } from "./protocol/common.js";
import type { ProtocolMethod, protocolMethods } from "./protocol/index.js";
import { currentRequestId, type RpcConnection } from "./rpc.js";

/** What every method handler can use. */
export type DriverContext = {
  readonly handles: HandleTable;
  /** Resolves a handle, checking it is one of `kinds`. */
  get<T>(ref: HandleRef, ...kinds: string[]): T;
  /** Wraps a client callback as an async function the engine can call. */
  callback(ref: CallbackRef): (...args: unknown[]) => Promise<unknown>;
  /** Runs `fn` with temporary handles that are released afterwards. */
  withHandles<T>(
    values: Array<[kind: string, value: unknown]>,
    fn: (refs: HandleRef[]) => Promise<T>
  ): Promise<T>;
};

export type MethodParams<M extends ProtocolMethod> = z.infer<
  (typeof protocolMethods)[M]["params"]
>;

export type MethodHandlers<M extends ProtocolMethod> = {
  [K in M]: (
    params: MethodParams<K>,
    ctx: DriverContext,
    abortSignal: AbortSignal
  ) => Promise<unknown>;
};

export function createDriverContext(
  connection: RpcConnection,
  handles: HandleTable
): DriverContext {
  return {
    handles,
    get: (ref, ...kinds) => handles.get(ref.$handle, ...kinds),
    callback:
      (ref) =>
      (...args) =>
        // The engine owns timeouts for work it hands to a callback (an eval
        // case has `timeoutMs`), so the driver waits as long as it takes.
        connection.request(
          "callback.invoke",
          {
            callbackId: ref.$callback,
            args,
            ...(currentRequestId() !== undefined
              ? { causedBy: currentRequestId() }
              : {}),
          },
          { timeoutMs: 0 }
        ),
    async withHandles(values, fn) {
      const ids = values.map(([kind, value]) => handles.put(kind, value));
      try {
        return await fn(ids.map(($handle) => ({ $handle })));
      } finally {
        for (const id of ids) handles.release(id);
      }
    },
  };
}
