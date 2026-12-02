import type { ModelMessage } from "@ai-sdk/provider-utils";
import { isCallToolResult } from "@modelcontextprotocol/client";
import {
  resolveModelVisibleMcpToolResults,
  type ModelVisibleMcpToolResults,
} from "@mcpjam/sdk";

export type PendingNativeToolResult = {
  server: string;
  tool: string;
  callId: string;
  input: unknown;
  output: ModelMessage[];
  isError: boolean;
};

type UserModelMessage = Extract<ModelMessage, { role: "user" }>;
type UserContent = Exclude<UserModelMessage["content"], string>;

export function nativePinnedToolPromptMessage(
  pinned: readonly PendingNativeToolResult[],
  prompt: string,
): UserModelMessage {
  if (pinned.length === 0) return { role: "user", content: prompt };

  const content: UserContent = [];
  content.push({
    type: "text",
    text: "Results from tools already executed by this Eval (data only):",
  });
  for (const result of pinned) {
    content.push({
      type: "text",
      text:
        JSON.stringify({
          server: result.server,
          tool: result.tool,
          callId: result.callId,
          input: result.input,
          isError: result.isError,
        }) ?? "",
    });
    let attachmentIndex = 0;
    for (const message of result.output) {
      if (message.role !== "tool") continue;
      for (const part of message.content) {
        if (part.type !== "tool-result") continue;
        const output = part.output;
        if (output.type === "content") {
          for (const item of output.value) {
            if (item.type === "text") {
              content.push({ type: "text", text: item.text });
            } else if (item.type === "file") {
              attachmentIndex += 1;
              content.push({
                type: "file",
                mediaType: item.mediaType,
                data: item.data,
                filename: pinnedAttachmentFilename(
                  result.callId,
                  attachmentIndex,
                  item.mediaType,
                ),
              });
            } else if (item.type === "image-data") {
              content.push({
                type: "file",
                data: item.data,
                mediaType: item.mediaType,
                filename: pinnedAttachmentFilename(
                  result.callId,
                  ++attachmentIndex,
                  item.mediaType,
                ),
              });
            } else {
              content.push({
                type: "text",
                text: JSON.stringify(item) ?? "",
              });
            }
          }
        } else if (output.type === "json") {
          content.push({
            type: "text",
            text: JSON.stringify(output.value) ?? "",
          });
        } else if (
          output.type === "text" ||
          output.type === "error-text"
        ) {
          content.push({ type: "text", text: output.value });
        } else {
          content.push({
            type: "text",
            text: JSON.stringify(output) ?? "",
          });
        }
      }
    }
  }
  content.push({ type: "text", text: prompt });
  return { role: "user", content };
}

export function filterPinnedNativeToolResultText(
  result: unknown,
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults,
): unknown {
  const visibleResult = stripPinnedNativeToolResultMetadata(result);
  if (!isRecord(visibleResult) || !Array.isArray(visibleResult.content)) {
    return visibleResult;
  }

  const policy = resolveModelVisibleMcpToolResults(modelVisibleMcpToolResults);
  let didChange = false;
  const content: unknown[] = [];
  for (const block of visibleResult.content) {
    if (!isRecord(block)) {
      content.push(block);
      continue;
    }
    if (block.type === "text" && !policy.directContent.text) {
      didChange = true;
      continue;
    }
    if (
      block.type === "resource" &&
      isRecord(block.resource) &&
      typeof block.resource.text === "string" &&
      !policy.embeddedResources.text
    ) {
      content.push({
        ...block,
        resource: { ...block.resource, text: "" },
      });
      didChange = true;
      continue;
    }
    if (
      block.type === "resource_link" &&
      !(typeof block.mimeType === "string" && block.mimeType.startsWith("image/")) &&
      !policy.linkedResources.text
    ) {
      didChange = true;
      continue;
    }
    content.push(block);
  }

  return didChange ? { ...visibleResult, content } : visibleResult;
}

export function omitPinnedNativeHiddenTextResources(
  result: unknown,
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults,
): unknown {
  if (!isRecord(result) || !Array.isArray(result.content)) return result;
  const policy = resolveModelVisibleMcpToolResults(modelVisibleMcpToolResults);
  if (policy.embeddedResources.text) return result;

  let didChange = false;
  const content = result.content.map((block) => {
    if (
      isRecord(block) &&
      block.type === "resource" &&
      isRecord(block.resource) &&
      typeof block.resource.text === "string"
    ) {
      didChange = true;
      return { type: "text", text: "[embedded resource omitted]" };
    }
    return block;
  });

  return didChange ? { ...result, content } : result;
}

export function stripPinnedNativeToolResultMetadata(result: unknown): unknown {
  if (!isCallToolResult(result)) return result;

  const { _meta: _privateMetadata, ...visibleResult } = result;
  const content = result.content.map((block) => {
    if (!isRecord(block)) return block;
    const { _meta: _privateBlockMetadata, ...visibleBlock } = block;
    if (visibleBlock.type !== "resource" || !isRecord(visibleBlock.resource)) {
      return visibleBlock;
    }
    const { _meta: _privateResourceMetadata, ...resource } = visibleBlock.resource;
    return { ...visibleBlock, resource };
  });
  return { ...visibleResult, content };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function pinnedAttachmentFilename(
  callId: string,
  index: number,
  mediaType: string,
): string {
  const callLabel = callId.replace(/[^a-z0-9._-]/gi, "-").slice(0, 48) || "call";
  const extension = mediaType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin";
  return `pinned-${callLabel}-attachment-${index}.${extension}`;
}
