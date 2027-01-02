import {
  MODEL_OUTPUT_CAP,
  isTruncatedForModel,
  type McpResourceToolName,
  type TruncatedModelOutput,
} from "@/shared/mcp-resource-tools";
import {
  probeSerializedSize,
  truncateRpcPayload,
} from "@/shared/rpc-log-truncation";
import {
  TOOL_OUTPUT_TEXT_DEPTH,
  unwrapToolOutputEnvelope,
} from "@/shared/tool-output-envelope";
import { useTrafficLogStore } from "@/stores/traffic-log-store";

function unwrapOutput(value: unknown): unknown {
  const unwrapped = unwrapToolOutputEnvelope(value, TOOL_OUTPUT_TEXT_DEPTH);
  return unwrapped.status === "ok" ? unwrapped.value : value;
}

export function isMcpResourceToolError(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const record = payload as Record<string, unknown>;
  if (record.error !== undefined) return true;
  const candidate =
    record.output !== undefined
      ? unwrapOutput(record.output)
      : unwrapOutput(payload);
  if (!candidate || typeof candidate !== "object") return false;
  const output = candidate as Record<string, unknown>;
  return (
    output.isError === true ||
    output.ok === false ||
    output.error !== undefined ||
    output.type === "error-text" ||
    output.type === "error-json"
  );
}

function extractTruncatedModelOutput(
  payload: unknown,
): TruncatedModelOutput | undefined {
  const unwrappedPayload = unwrapOutput(payload);
  if (isTruncatedForModel(unwrappedPayload)) return unwrappedPayload;
  if (
    unwrappedPayload &&
    typeof unwrappedPayload === "object" &&
    !Array.isArray(unwrappedPayload)
  ) {
    const output = unwrapOutput(
      (unwrappedPayload as Record<string, unknown>).output,
    );
    if (isTruncatedForModel(output)) return output;
  }
  return undefined;
}

export function isMcpResourceToolTruncated(payload: unknown): boolean {
  return extractTruncatedModelOutput(payload) !== undefined;
}

export function describeTruncatedResourceOutput(
  payload: unknown,
): string | undefined {
  const truncated = extractTruncatedModelOutput(payload);
  if (!truncated) return undefined;
  const half = (MODEL_OUTPUT_CAP / 2).toLocaleString("en-US");
  const total = truncated.totalChars.toLocaleString("en-US");
  return `Output truncated for the model (${total} chars total; showing first and last ${half} chars).`;
}

/** Tool-call records for built-in MCP resource tools, not synthetic MCP JSON-RPC frames. */
export function logMcpResourceToolTraffic(options: {
  toolCallId: string;
  toolName: McpResourceToolName;
  direction: "SEND" | "RECEIVE";
  payload: unknown;
  serverName?: string;
}): void {
  // Diagnostics must never interrupt a tool or prevent its result reaching chat.
  try {
    useTrafficLogStore.getState().addMcpServerLog({
      id: `mcp-resource-tool:${options.toolCallId}:${options.direction}`,
      serverId: "mcp-resource-tool",
      serverName: options.serverName ?? "MCP Resources",
      kind: "mcp-resource-tool",
      direction: options.direction,
      method: options.toolName,
      timestamp: new Date().toISOString(),
      payload: probeSerializedSize(options.payload, 1024 * 1024).exceeded
        ? truncateRpcPayload(options.payload, 1024 * 1024)
        : options.payload,
    });
  } catch (error) {
    // Logging is best effort; fall back to console warning so diagnostics never break chat.
    console.warn("[mcp-resource-tool-traffic] failed to record log entry", error);
  }
}
