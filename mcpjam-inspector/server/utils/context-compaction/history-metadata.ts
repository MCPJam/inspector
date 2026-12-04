import { randomUUID } from "node:crypto";
import type { ModelMessage } from "ai";
import {
  findLatestUsage,
  isContextCompactionRecord,
  isContextCompactionUsage,
  type ContextCompactionRecord,
  type ContextCompactionUsage,
} from "@mcpjam/sdk/internal/context-compaction";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function preserveCompactionProviderOptions(
  stripped: Record<string, unknown> | undefined,
  marks: unknown,
  original: unknown,
): Record<string, unknown> | undefined {
  const mcpjam = isRecord(original) && isRecord(original.mcpjam)
    ? original.mcpjam
    : undefined;
  const compaction = mcpjam && isContextCompactionRecord(mcpjam.compaction)
    ? { compaction: mcpjam.compaction }
    : undefined;
  const usage = mcpjam && isContextCompactionUsage(mcpjam.usage)
    ? { usage: mcpjam.usage }
    : undefined;
  const markedMcpjam = isRecord(marks) && isRecord(marks.mcpjam)
    ? marks.mcpjam
    : {};
  const options = {
    ...(stripped ?? {}),
    ...(isRecord(marks) ? marks : {}),
    ...(compaction || usage
      ? { mcpjam: { ...markedMcpjam, ...compaction, ...usage } }
      : {}),
  };
  return Object.keys(options).length > 0 ? options : undefined;
}

interface UiMessageCompactionMetadata {
  compaction?: ContextCompactionRecord;
  usage?: ContextCompactionUsage;
}

export function tagUiMessagesWithCompactionMetadata<T>(uiMessages: T): {
  messages: T;
  markers: Map<string, UiMessageCompactionMetadata>;
} {
  const markers = new Map<string, UiMessageCompactionMetadata>();
  if (!Array.isArray(uiMessages)) return { messages: uiMessages, markers };

  const taggedMessages = uiMessages.map((uiMessage) => {
    if (
      !isRecord(uiMessage) ||
      uiMessage.role !== "assistant" ||
      !Array.isArray(uiMessage.parts)
    ) {
      return uiMessage;
    }
    const metadata = isRecord(uiMessage.metadata)
      ? uiMessage.metadata.mcpjam
      : undefined;
    if (!isRecord(metadata)) return uiMessage;
    const compaction = isContextCompactionRecord(metadata.compaction)
      ? metadata.compaction
      : undefined;
    const usage = isContextCompactionUsage(metadata.usage)
      ? metadata.usage
      : undefined;
    if (!compaction && !usage) return uiMessage;

    const marker = `__mcpjam_context_compaction_${randomUUID()}__`;
    markers.set(marker, {
      ...(compaction ? { compaction } : {}),
      ...(usage ? { usage } : {}),
    });
    let markerIndex = 0;
    while (
      isRecord(uiMessage.parts[markerIndex]) &&
      uiMessage.parts[markerIndex].type === "step-start"
    ) {
      markerIndex += 1;
    }
    return {
      ...uiMessage,
      parts: [
        ...uiMessage.parts.slice(0, markerIndex),
        { type: "text", text: marker },
        ...uiMessage.parts.slice(markerIndex),
      ],
    };
  });

  return { messages: taggedMessages as T, markers };
}

export function latestUsageAfterRecord(
  messages: ModelMessage[],
  record: ContextCompactionRecord,
): ContextCompactionUsage | undefined {
  const usage = findLatestUsage(messages);
  if (!usage) return undefined;
  const usageIndex = metadataMessageIndex(messages, "usage", usage);
  const recordIndex = metadataMessageIndex(messages, "compaction", record);
  return usageIndex >= (recordIndex >= 0 ? recordIndex : record.covers)
    ? usage
    : undefined;
}

function metadataValue(
  value: unknown,
  field: "compaction" | "usage",
): unknown {
  if (!isRecord(value)) return undefined;
  for (const key of ["providerOptions", "providerMetadata"] as const) {
    const container = isRecord(value[key]) ? value[key] : undefined;
    const mcpjam = container && isRecord(container.mcpjam)
      ? container.mcpjam
      : undefined;
    if (mcpjam?.[field] !== undefined) return mcpjam[field];
  }
  return undefined;
}

function metadataMessageIndex(
  messages: ModelMessage[],
  field: "compaction" | "usage",
  target: unknown,
): number {
  for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
    const value: unknown = messages[messageIndex];
    if (!isRecord(value)) continue;
    const parts = Array.isArray(value.content)
      ? value.content
      : Array.isArray(value.parts)
        ? value.parts
        : [];
    if ([value, ...parts].some((part) => metadataValue(part, field) === target)) {
      return messageIndex;
    }
  }
  return -1;
}

export function attachContextCompactionMetadata<
  T extends { providerOptions?: unknown },
>(
  parts: readonly T[],
  record?: ContextCompactionRecord,
  usage?: ContextCompactionUsage,
): T[] {
  if (parts.length === 0 || (!record && !usage)) return [...parts];
  const result = parts.map((part) => ({ ...part }));
  const merge = (index: number, values: Record<string, unknown>) => {
    const part = result[index]!;
    const providerOptions = isRecord(part.providerOptions)
      ? part.providerOptions
      : {};
    const mcpjam = isRecord(providerOptions.mcpjam)
      ? providerOptions.mcpjam
      : {};
    result[index] = {
      ...part,
      providerOptions: {
        ...providerOptions,
        mcpjam: { ...mcpjam, ...values },
      },
    };
  };
  if (record) merge(0, { compaction: record });
  if (usage) merge(result.length - 1, { usage });
  return result;
}

export function attachUiMessageCompactionMetadata(
  modelMessages: ModelMessage[],
  markers: ReadonlyMap<string, UiMessageCompactionMetadata>,
): ModelMessage[] {
  if (markers.size === 0) return modelMessages;
  return modelMessages.map((message) => {
    if (message.role !== "assistant") return message;
    const content: unknown[] = Array.isArray(message.content)
      ? message.content.map((part) => (isRecord(part) ? { ...part } : part))
      : typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : [];
    let metadata: UiMessageCompactionMetadata | undefined;
    let markerRemoved = false;
    const strippedContent = content.flatMap((part) => {
      if (!isRecord(part) || typeof part.text !== "string") return [part];
      let text = part.text;
      for (const [marker, markerMetadata] of markers) {
        if (!text.includes(marker)) continue;
        markerRemoved = true;
        metadata = { ...metadata, ...markerMetadata };
        text = text.replaceAll(marker, "");
      }
      if (text === part.text) return [part];
      return text.length > 0 ? [{ ...part, text }] : [];
    });
    if (!markerRemoved) return message;
    if (!metadata) {
      return {
        ...message,
        content: strippedContent as Extract<
          ModelMessage,
          { role: "assistant" }
        >["content"],
      };
    }
    if (strippedContent.length === 0) {
      const messageOptions = isRecord(message.providerOptions)
        ? message.providerOptions
        : {};
      const mcpjam = isRecord(messageOptions.mcpjam)
        ? messageOptions.mcpjam
        : {};
      return {
        ...message,
        providerOptions: {
          ...messageOptions,
          mcpjam: {
            ...mcpjam,
            ...(metadata.compaction
              ? { compaction: { ...metadata.compaction } }
              : {}),
            ...(metadata.usage ? { usage: { ...metadata.usage } } : {}),
          },
        },
        content: strippedContent as Extract<
          ModelMessage,
          { role: "assistant" }
        >["content"],
      };
    }
    const attach = (index: number, values: Record<string, unknown>) => {
      const part: unknown = strippedContent[index];
      if (!isRecord(part) || part.type === "tool-approval-request") return;
      const providerOptions = isRecord(part.providerOptions)
        ? part.providerOptions
        : {};
      const providerMcpjam = isRecord(providerOptions.mcpjam)
        ? providerOptions.mcpjam
        : {};
      Object.assign(part, {
        providerOptions: {
          ...providerOptions,
          mcpjam: { ...providerMcpjam, ...values },
        },
      });
    };
    if (metadata.compaction) attach(0, { compaction: { ...metadata.compaction } });
    if (metadata.usage) attach(strippedContent.length - 1, { usage: metadata.usage });
    return {
      ...message,
      content: strippedContent as Extract<
        ModelMessage,
        { role: "assistant" }
      >["content"],
    };
  });
}
