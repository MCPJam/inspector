import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The model's tool call running now. A server can answer any call with a
 * question, and the SDK hands that question to the connection's one collector
 * without saying which call it is for.
 */
const runningToolCall = new AsyncLocalStorage<string>();

export function withRunningToolCall<T>(toolCallId: string, run: () => T): T {
  return runningToolCall.run(toolCallId, run);
}

export function runningToolCallId(): string | undefined {
  return runningToolCall.getStore();
}
