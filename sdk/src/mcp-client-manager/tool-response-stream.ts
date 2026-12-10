import type {
  JSONRPCMessage,
  MessageExtraInfo,
  Transport,
  TransportSendOptions,
} from "@modelcontextprotocol/client";
import { isStatelessProtocolVersion } from "./mcp-protocol-version.js";

/**
 * A Streamable HTTP response stream that ended before the call's result. Its
 * own name, not the client's `CONNECTION_CLOSED`, which the manager's lookups
 * read as an abort; trace spans classify it as a closed connection.
 */
export class ToolResponseStreamEndedError extends Error {
  constructor() {
    super("Tool response stream ended before a result");
    this.name = "ToolResponseStreamEndedError";
  }
}

/** The transport owns resumability; a terminal missing response rejects only
 * that request's send promise, which the protocol already observes. */
export function guardToolResponseStreams(inner: Transport): Transport {
  class GuardedTransport implements Transport {
    onclose?: () => void;
    onerror?: (error: Error) => void;
    onmessage?: (message: JSONRPCMessage, extra?: MessageExtraInfo) => void;
    private stateless = false;
    private clientIds = new Map<string, string | number>();
    private pending = new Map<
      string | number,
      {
        wireId: string | number;
        resolve: () => void;
        reject: (error: Error) => void;
        cleanup: () => void;
      }
    >();

    constructor() {
      inner.onmessage = (message, extra) => {
        if (
          !("method" in message) &&
          "id" in message &&
          (typeof message.id === "string" || typeof message.id === "number")
        ) {
          const wireId = message.id;
          const id =
            typeof wireId === "string"
              ? (this.clientIds.get(wireId) ?? wireId)
              : wireId;
          const pending = this.pending.get(id);
          if (pending && pending.wireId !== wireId) return;
          this.settle(id);
          this.onmessage?.({ ...message, id }, extra);
          return;
        }
        this.onmessage?.(message, extra);
      };
      inner.onclose = () => {
        for (const id of this.pending.keys()) this.settle(id);
        this.onclose?.();
      };
      inner.onerror = (error) => this.onerror?.(error);
    }

    private settle(id: string | number, error?: Error) {
      const pending = this.pending.get(id);
      this.pending.delete(id);
      if (typeof pending?.wireId === "string")
        this.clientIds.delete(pending.wireId);
      pending?.cleanup();
      if (error) pending?.reject(error);
      else pending?.resolve();
    }

    start() {
      return inner.start();
    }
    close() {
      return inner.close();
    }
    get sessionId() {
      return inner.sessionId;
    }
    get hasPerRequestStream() {
      return inner.hasPerRequestStream;
    }
    setProtocolVersion(version: string) {
      this.stateless = isStatelessProtocolVersion(version);
      inner.setProtocolVersion?.(version);
    }
    setSupportedProtocolVersions(versions: string[]) {
      inner.setSupportedProtocolVersions?.(versions);
    }

    async send(message: JSONRPCMessage, options?: TransportSendOptions) {
      if ("method" in message && message.method === "notifications/cancelled") {
        const id = message.params?.requestId;
        if (typeof id === "string" || typeof id === "number") {
          const wireId = this.pending.get(id)?.wireId;
          this.settle(id);
          if (wireId !== undefined && wireId !== id)
            return inner.send(
              { ...message, params: { ...message.params, requestId: wireId } },
              options
            );
        }
      }
      if (
        !("method" in message) ||
        message.method !== "tools/call" ||
        !("id" in message)
      )
        return inner.send(message, options);
      const id = message.id;
      // The upstream client's numeric counter restarts on worker replacement.
      // Stateless MRTR retries need an independent ID even across clients.
      const wireId =
        this.stateless &&
        (message.params?.requestState !== undefined ||
          message.params?.inputResponses !== undefined)
          ? `mrtr:${crypto.randomUUID()}`
          : id;
      if (wireId !== id && typeof wireId === "string")
        this.clientIds.set(wireId, id);
      const onAbort = () => this.settle(id);
      const completed = new Promise<void>((resolve, reject) => {
        this.pending.set(id, {
          wireId,
          resolve,
          reject,
          cleanup: () =>
            options?.requestSignal?.removeEventListener("abort", onAbort),
        });
      });
      options?.requestSignal?.addEventListener("abort", onAbort, {
        once: true,
      });
      try {
        await Promise.all([
          completed,
          inner.send(
            { ...message, id: wireId },
            {
              ...options,
              onRequestStreamEnd: () => {
                const unfinished = this.pending.has(id);
                try {
                  options?.onRequestStreamEnd?.();
                } finally {
                  this.settle(
                    id,
                    unfinished ? new ToolResponseStreamEndedError() : undefined
                  );
                }
              },
            }
          ),
        ]);
      } catch (error) {
        this.settle(id);
        throw error;
      }
    }
  }
  return new GuardedTransport();
}
