import type { ModelMessage } from "ai";
import {
  isContextCompactionRecord,
  isContextCompactionUsage,
} from "@mcpjam/sdk/internal/context-compaction";

function isRecord(value: unknown): value is Record<string, unknown> {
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

export function attachUiMessageCompactionMetadata(
  modelMessages: ModelMessage[],
  uiMessages: unknown,
): ModelMessage[] {
  if (!Array.isArray(uiMessages)) return modelMessages;
  return modelMessages.map((message, index) => {
    const uiMessage = uiMessages[index];
    if (message.role !== "assistant" || !isRecord(uiMessage)) return message;
    const metadata = isRecord(uiMessage.metadata)
      ? uiMessage.metadata.mcpjam
      : undefined;
    if (!isRecord(metadata)) return message;
    const compaction = isContextCompactionRecord(metadata.compaction)
      ? metadata.compaction
      : undefined;
    const usage = isContextCompactionUsage(metadata.usage)
      ? metadata.usage
      : undefined;
    if (!compaction && !usage) return message;
    const content = Array.isArray(message.content)
      ? message.content.map((part) => (isRecord(part) ? { ...part } : part))
      : typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : [];
    if (content.length === 0) return message;
    const attach = (index: number, values: Record<string, unknown>) => {
      const part: unknown = content[index];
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
    if (compaction) attach(0, { compaction });
    if (usage) attach(content.length - 1, { usage });
    return { ...message, content } as ModelMessage;
  });
}
