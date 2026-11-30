import { AsyncLocalStorage } from "node:async_hooks";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

import { DriverError, DriverErrorCode, toRpcError } from "./errors.js";

/**
 * Bidirectional JSON-RPC 2.0 over a pair of streams, one JSON message per line.
 * Both sides can send requests: the client calls engine methods, and the
 * driver calls client callbacks while one of those methods runs.
 */

export type RpcId = number | string;

export type RpcHandler = (
  params: unknown,
  context: { requestId: RpcId }
) => Promise<unknown>;

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  timer?: NodeJS.Timeout;
};

export type RpcRequestOptions = {
  /** Milliseconds before the request fails with `Timeout`; 0 waits forever. */
  timeoutMs?: number;
};

export type RpcConnectionOptions = {
  /** Default for `request`; 0 means no timeout. */
  defaultTimeoutMs?: number;
};

/** The incoming request a piece of async work is running for, if any. */
const currentRequest = new AsyncLocalStorage<{ requestId: RpcId }>();

export function currentRequestId(): RpcId | undefined {
  return currentRequest.getStore()?.requestId;
}

function isRpcId(value: unknown): value is RpcId {
  return typeof value === "number" || typeof value === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Settles a request with its reply, refusing one with neither a result nor an error. */
function settleReply(
  entry: Pending,
  id: RpcId,
  reply: Record<string, unknown>
): void {
  const { error } = reply;
  if (isRecord(error)) {
    entry.reject(
      new DriverError(
        (typeof error.code === "number"
          ? error.code
          : DriverErrorCode.CallbackFailed) as DriverErrorCode,
        typeof error.message === "string"
          ? error.message
          : "The peer answered with an error.",
        isRecord(error.data) ? error.data : undefined
      )
    );
  } else if (error === undefined && "result" in reply) {
    entry.resolve(reply.result);
  } else {
    entry.reject(
      new DriverError(
        DriverErrorCode.InvalidRequest,
        `The reply to request ${String(id)} had neither a result nor an error.`
      )
    );
  }
}

export class RpcConnection {
  private nextId = 1;
  private readonly pending = new Map<RpcId, Pending>();
  private readonly handlers = new Map<string, RpcHandler>();
  private closed = false;
  private readonly closeListeners: Array<() => void> = [];
  private readonly defaultTimeoutMs: number;

  constructor(
    input: Readable,
    private readonly output: Writable,
    options: RpcConnectionOptions = {}
  ) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 0;
    const lines = createInterface({ input, crlfDelay: Infinity });
    lines.on("line", (line) => this.receive(line));
    lines.on("close", () => this.close());
  }

  handle(method: string, handler: RpcHandler): void {
    this.handlers.set(method, handler);
  }

  onClose(listener: () => void): void {
    if (this.closed) listener();
    else this.closeListeners.push(listener);
  }

  request(
    method: string,
    params: unknown,
    options: RpcRequestOptions = {}
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(
        new DriverError(DriverErrorCode.ConnectionClosed, "Connection closed.")
      );
    }
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    return new Promise((resolve, reject) => {
      const entry: Pending = { resolve, reject };
      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(
            new DriverError(
              DriverErrorCode.Timeout,
              `"${method}" got no answer within ${timeoutMs} ms.`
            )
          );
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (!this.closed) this.send({ jsonrpc: "2.0", method, params });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [id, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(
        new DriverError(
          DriverErrorCode.ConnectionClosed,
          `The connection closed before request ${String(id)} was answered.`
        )
      );
    }
    this.pending.clear();
    for (const listener of this.closeListeners.splice(0)) listener();
  }

  private send(message: Record<string, unknown>): void {
    this.output.write(`${JSON.stringify(message)}\n`);
  }

  private receive(line: string): void {
    if (line.trim() === "") return;
    let decoded: unknown;
    try {
      decoded = JSON.parse(line);
    } catch {
      this.sendError(null, DriverErrorCode.ParseError, "Invalid JSON.");
      return;
    }
    const rawId = isRecord(decoded) ? decoded.id : undefined;
    if (
      !isRecord(decoded) ||
      decoded.jsonrpc !== "2.0" ||
      (rawId !== undefined && !isRpcId(rawId))
    ) {
      this.sendError(
        isRpcId(rawId) ? rawId : null,
        DriverErrorCode.InvalidRequest,
        "Not a JSON-RPC 2.0 message."
      );
      return;
    }
    const id = isRpcId(rawId) ? rawId : undefined;
    if (typeof decoded.method === "string") {
      void this.dispatch(decoded.method, decoded.params, id);
      return;
    }
    if (id === undefined) return;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    settleReply(entry, id, decoded);
  }

  private sendError(
    id: RpcId | null,
    code: DriverErrorCode,
    message: string
  ): void {
    this.send({ jsonrpc: "2.0", id, error: { code, message } });
  }

  private async dispatch(
    method: string,
    params: unknown,
    id: RpcId | undefined
  ): Promise<void> {
    const handler = this.handlers.get(method);
    if (!handler) {
      if (id !== undefined) {
        this.send({
          jsonrpc: "2.0",
          id,
          error: {
            code: DriverErrorCode.MethodNotFound,
            message: `Unknown method "${method}".`,
          },
        });
      }
      return;
    }
    const requestId = id ?? `notification:${method}`;
    try {
      const result = await currentRequest.run({ requestId }, () =>
        handler(params, { requestId })
      );
      if (id !== undefined) {
        this.send({ jsonrpc: "2.0", id, result: result ?? null });
      }
    } catch (error) {
      if (id !== undefined) {
        this.send({ jsonrpc: "2.0", id, error: toRpcError(error) });
      }
    }
  }
}
