import { redactSensitiveValue } from "@mcpjam/sdk";
import type { ModelMessage } from "ai";
import { SANDBOX_BASH_TOOL_NAME } from "../../utils/built-in-tools/sandbox-bash.js";

const MAX_RESULTS = 8;
const MAX_TOOL_NAME_CHARS = 160;
const MAX_OUTPUT_CHARS = 600;

export function formatPersonaToolObservations(
  messages: ModelMessage[],
): string {
  const observations: string[] = [];
  const seen = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== "tool") continue;
    for (
      let partIndex = message.content.length - 1;
      partIndex >= 0;
      partIndex--
    ) {
      const part = message.content[partIndex];
      if (part?.type !== "tool-result" || seen.has(part.toolCallId)) continue;
      if (observations.length === MAX_RESULTS) {
        return [
          "Earlier tool results omitted.",
          ...observations.reverse(),
        ].join("\n");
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
          (("isError" in value && value.isError === true) ||
            (part.toolName === SANDBOX_BASH_TOOL_NAME &&
              "exitCode" in value &&
              typeof value.exitCode === "number" &&
              value.exitCode !== 0 &&
              "stdout" in value &&
              typeof value.stdout === "string" &&
              "stderr" in value &&
              typeof value.stderr === "string")));
      const preview = JSON.stringify(redactSensitiveValue(value)) ?? "";
      const tool = JSON.stringify(
        String(redactSensitiveValue(part.toolName)).slice(
          0,
          MAX_TOOL_NAME_CHARS,
        ),
      );
      observations.push(
        `Tool ${tool} — ${failed ? "failure" : "success"}: ${preview.slice(0, MAX_OUTPUT_CHARS)}${preview.length > MAX_OUTPUT_CHARS ? "…" : ""}`,
      );
    }
  }
  return observations.reverse().join("\n");
}
