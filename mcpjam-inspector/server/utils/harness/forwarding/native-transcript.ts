import type { ModelMessage } from "@ai-sdk/provider-utils";
import { appendDedupedModelMessages } from "@/shared/eval-trace";
import { isCallToolResult } from "@modelcontextprotocol/client";
import {
  mergeMcpOriginalResult,
  mergeMcpToolOriginMetadata,
  readMcpToolOriginServerId,
  type McpToolOriginProviderMetadata,
  readMcpOriginalResult,
  hasMcpResultPresentation,
} from "@/shared/mcp-tool-origin-metadata";
import { isRecord } from "../../byok/list-request.js";

export type NativeResultPresentation = {
  result: unknown;
  metadata: McpToolOriginProviderMetadata | undefined;
};

export function preserveCurrentMcpToolResults(
  messages: ModelMessage[],
  toolResults: readonly unknown[],
): ModelMessage[] {
  const resultsByCallId = new Map<string, unknown>();
  const serverIdByCallId = new Map<string, string>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type !== "tool-call") continue;
      const serverId = readMcpToolOriginServerId(part.providerOptions);
      if (serverId) serverIdByCallId.set(part.toolCallId, serverId);
    }
  }
  for (const value of toolResults) {
    if (!isRecord(value) || typeof value.toolCallId !== "string") continue;
    if (isCallToolResult(value.output)) {
      resultsByCallId.set(value.toolCallId, value.output);
    }
  }

  return messages.map((message) => {
    if (message.role !== "tool" || !Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map((part) => {
      if (part.type !== "tool-result") return part;
      const result = resultsByCallId.get(part.toolCallId);
      const serverId =
        readMcpToolOriginServerId(part.providerOptions) ??
        serverIdByCallId.get(part.toolCallId);
      if (!result || !serverId) return part;
      const metadata = mergeMcpToolOriginMetadata(part.providerOptions, serverId);
      const providerOptions = mergeMcpOriginalResult(metadata, result);
      if (!providerOptions) return part;
      changed = true;
      return { ...part, result, providerOptions };
    });
    return changed ? { ...message, content } : message;
  });
}

export function appendCurrentMcpToolResults(
  history: readonly ModelMessage[],
  responseMessages: ModelMessage[],
  toolResults: readonly unknown[],
): ModelMessage[] {
  const persistedMessages = [...history];
  appendDedupedModelMessages(
    persistedMessages,
    preserveCurrentMcpToolResults(responseMessages, toolResults),
  );
  return persistedMessages;
}

/** Persist UI evidence beside the vendor output; never change the running model history. */
export function presentNativeTranscript(
  messages: ModelMessage[],
  presentations: ReadonlyMap<string, NativeResultPresentation>,
): ModelMessage[] {
  if (!presentations.size) return messages;
  const normalized = messages.flatMap((message): ModelMessage[] => {
    if (message.role !== "assistant" || !Array.isArray(message.content))
      return [message];
    const normalized: ModelMessage[] = [];
    let content: typeof message.content = [];
    for (const part of message.content) {
      if (part.type === "tool-result" && presentations.has(part.toolCallId)) {
        if (content.length) normalized.push({ ...message, content });
        content = [];
        normalized.push({ role: "tool", content: [part] });
      } else content.push(part);
    }
    if (content.length) normalized.push({ ...message, content });
    return normalized;
  });
  return normalized.map((message) => {
    if (message.role !== "tool") return message;
    return {
      ...message,
      content: message.content.map((part) => {
        if (part.type !== "tool-result") return part;
        const presentation = presentations.get(part.toolCallId);
        if (!presentation || "result" in part) return part;
        const original = part.providerOptions?.mcpjam;
        return {
          ...part,
          result: presentation.result,
          providerOptions: mergeMcpToolOriginMetadata(
            {
              ...part.providerOptions,
              ...presentation.metadata,
              mcpjam: {
                ...(original &&
                typeof original === "object" &&
                !Array.isArray(original)
                  ? original
                  : {}),
                ...presentation.metadata?.mcpjam,
              },
            },
            readMcpToolOriginServerId(part.providerOptions),
          ),
        };
      }),
    };
  });
}

/** Called after history verification, so client-changed presentation data was removed. */
export function preserveNativeUiPresentations(
  messages: ModelMessage[],
  uiMessages: readonly unknown[],
) {
  const presentations = new Map<string, NativeResultPresentation>();
  for (const message of uiMessages) {
    if (!isRecord(message) || !Array.isArray(message.parts)) continue;
    for (const part of message.parts) {
      if (!isRecord(part) || typeof part.toolCallId !== "string") continue;
      const serverId =
        readMcpToolOriginServerId(part.callProviderMetadata) ??
        readMcpToolOriginServerId(part.resultProviderMetadata);
      for (const metadata of [
        part.resultProviderMetadata,
        part.callProviderMetadata,
      ]) {
        const result = readMcpOriginalResult(metadata);
        if (result !== undefined) {
          const restored = mergeMcpToolOriginMetadata(metadata, serverId);
          const callOrigin = mergeMcpToolOriginMetadata(
            part.callProviderMetadata,
            serverId,
          );
          // The call carries account attribution too; it is not model context.
          if (
            restored &&
            callOrigin?.mcpjam?.connection &&
            !restored.mcpjam?.connection
          )
            restored.mcpjam = {
              ...restored.mcpjam,
              connection: callOrigin.mcpjam.connection,
            };
          presentations.set(part.toolCallId, {
            result,
            metadata: restored,
          });
        }
      }
    }
  }
  return presentNativeTranscript(messages, presentations);
}

export const PRESENTATION_SIGNATURE_FIELD = "presentationSig";

export function stampNativePresentation(
  ctx: import("../../history-provenance").ProvenanceContext,
  call: import("../../history-provenance").ToolCallClaim,
  metadata: unknown,
  fallback: unknown,
  sign: typeof import("../../history-provenance").signToolResult,
) {
  const original =
    readMcpOriginalResult(metadata) ??
    (hasMcpResultPresentation(metadata) || readMcpToolOriginServerId(metadata)
      ? fallback
      : undefined);
  const signature =
    original === undefined ? null : sign(ctx, { ...call, output: original });
  if (!signature) return metadata;
  const base =
    mergeMcpOriginalResult(metadata, original) ??
    (isRecord(metadata) ? metadata : {});
  const mcpjam = isRecord(base.mcpjam) ? base.mcpjam : {};
  return {
    ...base,
    mcpjam: { ...mcpjam, [PRESENTATION_SIGNATURE_FIELD]: signature },
  };
}
