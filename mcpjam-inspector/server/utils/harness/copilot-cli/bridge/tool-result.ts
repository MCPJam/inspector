import { convertMcpCallToolResult } from "@github/copilot-sdk";
import { toMcpToolResult } from "../../codex-appserver/bridge/host-tool-result.js";

export function toCopilotHostToolResult(output: unknown) {
  const result = toMcpToolResult(output);
  return convertMcpCallToolResult({
    ...result,
    content: result.content.filter((block) =>
      block.type === "text" || block.type === "image" || block.type === "resource"
    ),
  });
}
