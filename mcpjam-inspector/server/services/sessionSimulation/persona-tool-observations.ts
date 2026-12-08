import { redactSensitiveValue } from "@mcpjam/sdk";
import type { ModelMessage } from "ai";

const MAX_RESULTS = 8;
const MAX_TOOL_NAME_CHARS = 160;
const MAX_OUTPUT_CHARS = 600;

export function formatPersonaToolObservations(messages: ModelMessage[]): string {
  const observations: string[] = [];
  const seen = new Set<string>();
  for (const message of messages) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.type !== "tool-result" || seen.has(part.toolCallId)) continue;
      if (observations.length === MAX_RESULTS) {
        return [...observations, "Additional tool results omitted."].join("\n");
      }
      seen.add(part.toolCallId);
      const { output } = part;
      const value = "value" in output ? output.value : undefined;
      const failed =
        output.type === "error-text" ||
        output.type === "error-json" ||
        output.type === "execution-denied" ||
        (typeof value === "object" &&
          value !== null &&
          "isError" in value &&
          value.isError === true);
      const preview = JSON.stringify(redactSensitiveValue(value)) ?? "";
      const tool = JSON.stringify(
        String(redactSensitiveValue(part.toolName)).slice(0, MAX_TOOL_NAME_CHARS),
      );
      observations.push(
        `Tool ${tool} — ${failed ? "failure" : "success"}: ${preview.slice(0, MAX_OUTPUT_CHARS)}${preview.length > MAX_OUTPUT_CHARS ? "…" : ""}`,
      );
    }
  }
  return observations.join("\n");
}
