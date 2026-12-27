import type { CallToolResult } from "@modelcontextprotocol/client";

/** Shape a host tool's return value as MCP content. */
export function toMcpToolResult(result: unknown): CallToolResult {
  if (typeof result === "string") {
    return { content: [{ type: "text", text: result }] };
  }
  // Already MCP-shaped (the common case — a host tool projected from a real
  // MCP server returns its server's own content) — pass it through untouched
  // so nothing is re-encoded or lost.
  if (
    result &&
    typeof result === "object" &&
    Array.isArray((result as { content?: unknown }).content)
  ) {
    return result as CallToolResult;
  }
  if (
    result && typeof result === "object" &&
    "type" in result && result.type === "content" &&
    "value" in result && Array.isArray(result.value)
  ) {
    const content: CallToolResult["content"] = [];
    const parts: unknown[] = result.value;
    for (const part of parts) {
      if (!part || typeof part !== "object" || !("type" in part)) {
        return serializeResult(result);
      }
      if (part.type === "text" && "text" in part && typeof part.text === "string") {
        content.push({ type: "text", text: part.text });
      } else if (
        part.type === "image-data" && "data" in part && "mediaType" in part &&
        typeof part.data === "string" &&
        typeof part.mediaType === "string"
      ) {
        content.push({ type: "image", data: part.data, mimeType: part.mediaType });
      } else {
        return serializeResult(result);
      }
    }
    return { content };
  }
  return serializeResult(result);
}

function serializeResult(result: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(result ?? null) }],
    structuredContent: result,
  };
}
