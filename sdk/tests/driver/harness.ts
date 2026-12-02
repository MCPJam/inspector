import { PassThrough } from "node:stream";

import { RpcConnection } from "../../src/driver/rpc.js";
import { serveDriver } from "../../src/driver/server.js";
import { DRIVER_PROTOCOL_VERSION } from "../../src/driver/protocol/index.js";

export type ClientCallback = (...args: unknown[]) => unknown;

/**
 * An in-process driver and a client connection speaking the real protocol
 * over a pair of streams, so tests exercise framing, schemas and callbacks
 * without spawning Node.
 */
export function connectDriver(options: { defaultTimeoutMs?: number } = {}) {
  const toDriver = new PassThrough();
  const toClient = new PassThrough();
  const driverConnection = new RpcConnection(toDriver, toClient);
  const driver = serveDriver(driverConnection);
  const client = new RpcConnection(toClient, toDriver, {
    defaultTimeoutMs: options.defaultTimeoutMs ?? 20_000,
  });

  const callbacks = new Map<string, ClientCallback>();
  const invocations: Array<{ callbackId: string; causedBy?: unknown }> = [];
  client.handle("callback.invoke", async (params) => {
    const { callbackId, args, causedBy } = params as {
      callbackId: string;
      args: unknown[];
      causedBy?: unknown;
    };
    invocations.push({ callbackId, causedBy });
    const fn = callbacks.get(callbackId);
    if (!fn) throw new Error(`No callback ${callbackId}`);
    return (await fn(...args)) ?? null;
  });

  let nextCallback = 1;
  return {
    driver,
    client,
    invocations,
    call: (method: string, params: unknown, timeoutMs?: number) =>
      client.request(method, params, timeoutMs ? { timeoutMs } : {}),
    hello: () =>
      client.request("driver.hello", {
        protocolVersion: DRIVER_PROTOCOL_VERSION,
        client: { name: "test", version: "0.0.0" },
      }),
    callback(fn: ClientCallback) {
      const id = `c${nextCallback++}`;
      callbacks.set(id, fn);
      return { $callback: id };
    },
    close() {
      toDriver.end();
      toClient.end();
    },
  };
}
