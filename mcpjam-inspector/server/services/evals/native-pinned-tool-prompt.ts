import type { ModelMessage } from "@ai-sdk/provider-utils";

export type PendingNativeToolResult = {
  server: string;
  tool: string;
  callId: string;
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
          isError: result.isError,
        }) ?? "",
    });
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
              content.push({
                type: "file",
                mediaType: item.mediaType,
                data: item.data,
              });
            } else if (item.type === "image-data") {
              content.push({
                type: "image",
                image: item.data,
                mediaType: item.mediaType,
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
