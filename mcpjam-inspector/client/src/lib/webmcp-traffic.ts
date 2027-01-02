import {
  EmptyResponseBodyError,
  JSONParseError,
  TypeValidationError,
  getToolName,
  isToolUIPart,
  type ChatTransport,
  type UIMessage,
  type UIMessageChunk,
} from "ai";
import type { ChatRequestLocation } from "@/shared/strict-posthog";
import type { startChatRequest } from "./request-outcomes";
import { composeAbortSignals } from "./compose-abort-signals";
import { useTrafficLogStore } from "@/stores/traffic-log-store";
import {
  probeSerializedSize,
  truncateRpcPayload,
} from "@/shared/rpc-log-truncation";
import {
  isMcpResourceToolName,
  type McpResourceToolName,
} from "@/shared/mcp-resource-tools";
import { logMcpResourceToolTraffic } from "./mcp-resource-tool-traffic";

export function isWebMcpError(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const record = payload as Record<string, unknown>;
  if (record.error !== undefined) return true;
  if (!record.output || typeof record.output !== "object") return false;
  const output = record.output as Record<string, unknown>;
  return (
    output.isError === true || output.ok === false || output.error !== undefined
  );
}

/** Tool-call records, not synthetic MCP JSON-RPC frames. */
export function logWebMcpTraffic(options: {
  toolCallId: string;
  toolName: string;
  direction: "SEND" | "RECEIVE";
  payload: unknown;
  serverId?: string;
  serverName?: string;
}): void {
  // Diagnostics must never interrupt a tool or prevent its result reaching chat.
  try {
    useTrafficLogStore.getState().addMcpServerLog({
      id: `webmcp:${options.toolCallId}:${options.direction}`,
      serverId: options.serverId ?? "webmcp",
      serverName: options.serverName ?? "WebMCP",
      kind: "webmcp",
      direction: options.direction,
      method: options.toolName,
      timestamp: new Date().toISOString(),
      payload: probeSerializedSize(options.payload, 1024 * 1024).exceeded
        ? truncateRpcPayload(options.payload, 1024 * 1024)
        : options.payload,
    });
  } catch {
    // Logging is best effort, just like the MCP transport's diagnostic sink.
  }
}

function isDaemonPageTool(name: string): boolean {
  return name.startsWith("webmcp_") || name === "browser_webmcp_invoke";
}

// The SDK forwards the send's signal to fetch after policy, body and header
// checks. A fresh signal per send keeps overlapping turns independent even
// when the caller shares a cancellation source.
const pendingDispatch = new WeakMap<AbortSignal, () => void>();

export function markChatDispatch(signal?: AbortSignal | null) {
  if (!signal) return;
  const start = pendingDispatch.get(signal);
  pendingDispatch.delete(signal);
  if (!signal.aborted) start?.();
}

/** Observe the live transport, so opening history or clearing logs cannot replay calls.
 * Client-fulfilled page aliases are recorded at their dispatch site instead.
 */
export function withWebMcpTraffic(
  transport: ChatTransport<UIMessage>,
  startRequest?: typeof startChatRequest,
  getLocation?: () => ChatRequestLocation | undefined,
): ChatTransport<UIMessage> {
  const calls = new Map<
    string,
    {
      name: string;
      kind: "webmcp" | "mcp-resource-tool";
      serverName?: string;
      inputLogged?: boolean;
      outputLogged?: boolean;
    }
  >();
  function extractServerName(input: unknown): string | undefined {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return undefined;
    }
    const server = (input as Record<string, unknown>).server;
    return typeof server === "string" && server.trim().length > 0
      ? server.trim()
      : undefined;
  }
  function remember(id: string, name: string, input?: unknown) {
    const kind = isDaemonPageTool(name)
      ? "webmcp"
      : isMcpResourceToolName(name)
        ? "mcp-resource-tool"
        : null;
    if (!kind) return;
    const existing = calls.get(id);
    const serverName =
      kind === "mcp-resource-tool" ? extractServerName(input) : undefined;
    if (existing) {
      if (serverName && !existing.serverName) existing.serverName = serverName;
      return;
    }
    calls.set(id, { name, kind, serverName });
    if (calls.size > 1000) calls.delete(calls.keys().next().value!);
  }
  function logCallTraffic(
    call: {
      name: string;
      kind: "webmcp" | "mcp-resource-tool";
      serverName?: string;
    },
    toolCallId: string,
    direction: "SEND" | "RECEIVE",
    payload: unknown,
  ) {
    if (call.kind === "mcp-resource-tool") {
      logMcpResourceToolTraffic({
        toolCallId,
        toolName: call.name as McpResourceToolName,
        direction,
        payload,
        serverName: call.serverName,
      });
      return;
    }
    logWebMcpTraffic({
      toolCallId,
      toolName: call.name,
      direction,
      payload,
    });
  }
  function observe(
    stream: ReadableStream<UIMessageChunk>,
    finish?: ReturnType<typeof startChatRequest>,
    signal?: AbortSignal,
    dispose?: () => void,
  ) {
    let aborted = false;
    let failed = false;
    let finished = false;
    let finishReason: string | undefined;
    const observer = new TransformStream<UIMessageChunk, UIMessageChunk>(
      {
        transform(chunk, controller) {
          if (chunk.type === "abort") aborted = true;
          if (chunk.type === "error") failed = true;
          if (chunk.type === "finish") {
            finished = true;
            finishReason = chunk.finishReason;
          }
          if (chunk.type === "tool-input-start") {
            remember(chunk.toolCallId, chunk.toolName);
          } else if (
            chunk.type === "tool-input-available" ||
            chunk.type === "tool-input-error"
          ) {
            remember(chunk.toolCallId, chunk.toolName, chunk.input);
          }
          if ("toolCallId" in chunk) {
            const call = calls.get(chunk.toolCallId);
            if (call) {
              if (
                (chunk.type === "tool-input-available" ||
                  chunk.type === "tool-input-error") &&
                !call.inputLogged
              ) {
                call.inputLogged = true;
                logCallTraffic(call, chunk.toolCallId, "SEND", {
                  toolCallId: chunk.toolCallId,
                  input: chunk.input,
                });
              }
              if (
                !call.outputLogged &&
                ((chunk.type === "tool-output-available" &&
                  !chunk.preliminary) ||
                  chunk.type === "tool-output-error" ||
                  chunk.type === "tool-input-error" ||
                  chunk.type === "tool-output-denied")
              ) {
                call.outputLogged = true;
                logCallTraffic(
                  call,
                  chunk.toolCallId,
                  "RECEIVE",
                  chunk.type === "tool-output-available"
                    ? { toolCallId: chunk.toolCallId, output: chunk.output }
                    : {
                        toolCallId: chunk.toolCallId,
                        error:
                          chunk.type === "tool-output-denied"
                            ? "Tool call denied"
                            : chunk.errorText,
                      },
                );
              }
            }
          }
          controller.enqueue(chunk);
        },
      },
    );
    // Observe the existing pipe. It propagates cancellation and errors to
    // both streams, even when the consumer stops before a finish chunk.
    const settle = (disconnected: boolean) => {
      dispose?.();
      finish?.({
        isAbort: aborted || signal?.aborted === true,
        isDisconnect: (disconnected || !finished) && !failed,
        isError: failed,
        streamed: true,
        finishReason,
      });
    };
    void stream.pipeTo(observer.writable).then(
      () => settle(false),
      (error: unknown) => {
        if (JSONParseError.isInstance(error) || TypeValidationError.isInstance(error))
          failed = true;
        settle(true);
      },
    );
    return observer.readable;
  }
  return {
    async sendMessages(options) {
      // Approval resumes may return only an output for a call from an earlier turn.
      for (const message of options.messages) {
        for (const part of message.parts) {
          if (isToolUIPart(part)) {
            remember(
              part.toolCallId,
              getToolName(part),
              "input" in part ? part.input : undefined,
            );
          }
        }
      }
      let finish: ReturnType<typeof startChatRequest> | undefined;
      const linked = startRequest
        ? composeAbortSignals(options.abortSignal ? [options.abortSignal, new AbortController().signal] : [])
        : undefined;
      const signal = linked?.signal;
      if (signal && startRequest) {
        // A later render can change surfaces while this send prepares its body.
        const location = getLocation?.();
        pendingDispatch.set(signal, () => {
          finish = startRequest(location);
        });
      }
      try {
        return observe(
          await transport.sendMessages(
            signal ? { ...options, abortSignal: signal } : options,
          ),
          finish,
          options.abortSignal,
          linked?.dispose,
        );
      } catch (error) {
        linked?.dispose();
        // Avoid invoking application-defined accessors on a rejected request.
        const status = error instanceof Error
          ? Object.getOwnPropertyDescriptor(error, "statusCode")?.value
          : undefined;
        finish?.(
          {
            isAbort: options.abortSignal?.aborted === true ||
              (error instanceof DOMException && error.name === "AbortError") ||
              (error instanceof Error &&
                Object.getOwnPropertyDescriptor(error, "name")?.value === "AbortError"),
            isError: true,
            isDisconnect: false,
            streamed: EmptyResponseBodyError.isInstance(error),
          },
          typeof status === "number" ? status : undefined,
        );
        throw error;
      } finally {
        if (signal) pendingDispatch.delete(signal);
      }
    },
    async reconnectToStream(options) {
      const stream = await transport.reconnectToStream(options);
      return stream ? observe(stream) : null;
    },
  };
}
