import type { ContextCompactionMessage } from "./types.js";
import {
  contextCompactionToolCall,
  isContextCompactionObject,
} from "./types.js";

function partsOf(message: ContextCompactionMessage): unknown[] {
  if (Array.isArray(message.content)) return message.content;
  if (Array.isArray(message.parts)) return message.parts;
  return [];
}

function hasToolCall(message: ContextCompactionMessage): boolean {
  if (message.role !== "assistant") return false;
  return partsOf(message).some((part) => contextCompactionToolCall(part));
}

export function assertSafeCompactionCut(
  messages: readonly ContextCompactionMessage[],
  covers: number
): void {
  const pendingToolCalls = new Set<string>();
  for (const message of messages.slice(0, covers)) {
    for (const part of partsOf(message)) {
      if (message.role === "assistant") {
        const toolCall = contextCompactionToolCall(part);
        if (toolCall && !toolCall.completed) {
          pendingToolCalls.add(toolCall.toolCallId);
        }
      }
      if (message.role === "tool" || message.role === "assistant") {
        const object = isContextCompactionObject(part) ? part : undefined;
        if (
          object?.type === "tool-result" &&
          typeof object.toolCallId === "string"
        ) {
          pendingToolCalls.delete(object.toolCallId);
        }
      }
    }
  }
  if (pendingToolCalls.size > 0) {
    throw new RangeError(
      "Compaction cut cannot separate a tool call from its result."
    );
  }
}

export function findLatestUserMessageIndex(
  messages: readonly ContextCompactionMessage[]
): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "user") return index;
  }
  return -1;
}

export function findCompactionCut(
  messages: readonly ContextCompactionMessage[],
  firstStep: boolean
): number {
  if (messages.length === 0) return 0;
  if (firstStep) {
    const latestUserIndex = findLatestUserMessageIndex(messages);
    if (latestUserIndex < 0) return 0;
    for (let index = latestUserIndex - 1; index >= 0; index -= 1) {
      if (
        messages[index].role === "assistant" &&
        !hasToolCall(messages[index])
      ) {
        return index;
      }
    }
    return latestUserIndex;
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (hasToolCall(messages[index])) return index;
  }
  const latestUserIndex = findLatestUserMessageIndex(messages);
  return latestUserIndex < 0 ? 0 : latestUserIndex;
}
