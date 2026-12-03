import type { ContextCompactionMessage } from "./types.js";
import { isContextCompactionObject } from "./types.js";

function partsOf(message: ContextCompactionMessage): unknown[] {
  if (Array.isArray(message.content)) return message.content;
  if (Array.isArray(message.parts)) return message.parts;
  return [];
}

function hasToolCall(message: ContextCompactionMessage): boolean {
  if (message.role !== "assistant") return false;
  return partsOf(message).some((part) => {
    if (!isContextCompactionObject(part)) return false;
    return (
      typeof part.toolCallId === "string" && typeof part.toolName === "string"
    );
  });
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
      if (messages[index].role === "assistant" && !hasToolCall(messages[index])) {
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
