export const CONTEXT_COMPACTION_VERSION = 1 as const;

export interface ContextCompactionRecord {
  v: typeof CONTEXT_COMPACTION_VERSION;
  summary: string;
  covers: number;
  digest: string;
  sig?: string;
}

export interface ContextCompactionUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ContextCompactionSigningKey {
  id: string;
  secret: string;
}

export interface ContextCompactionMessage {
  role?: unknown;
  content?: unknown;
  parts?: unknown;
  providerOptions?: unknown;
  providerMetadata?: unknown;
}

export type ContextCompactionTrigger = "refusal" | "usage";

export function isContextCompactionObject(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function contextCompactionToolCall(
  value: unknown
): { toolCallId: string; toolName: string; completed: boolean } | undefined {
  if (
    !isContextCompactionObject(value) ||
    typeof value.toolCallId !== "string"
  ) {
    return undefined;
  }
  const type = typeof value.type === "string" ? value.type : "";
  const hasUiState = typeof value.state === "string";
  const uiTool = type.startsWith("tool-") && hasUiState;
  const dynamicUiTool = type === "dynamic-tool" && hasUiState;
  const toolName =
    typeof value.toolName === "string"
      ? value.toolName
      : uiTool
        ? type.slice("tool-".length)
        : undefined;
  if (
    !toolName ||
    (type !== "tool-call" && type !== "dynamic-tool" && !uiTool)
  ) {
    return undefined;
  }
  return {
    toolCallId: value.toolCallId,
    toolName,
    completed:
      (uiTool || dynamicUiTool) &&
      ["output-available", "output-error", "output-denied"].includes(
        String(value.state)
      ),
  };
}

export function isContextCompactionRecord(
  value: unknown
): value is ContextCompactionRecord {
  if (!isContextCompactionObject(value)) return false;
  return (
    value.v === CONTEXT_COMPACTION_VERSION &&
    typeof value.summary === "string" &&
    value.summary.trim().length > 0 &&
    Number.isSafeInteger(value.covers) &&
    (value.covers as number) > 0 &&
    typeof value.digest === "string" &&
    /^[a-f0-9]{64}$/.test(value.digest) &&
    (value.sig === undefined ||
      (typeof value.sig === "string" && value.sig.length > 0))
  );
}

export function isContextCompactionUsage(
  value: unknown
): value is ContextCompactionUsage {
  if (!isContextCompactionObject(value)) return false;
  return (
    typeof value.inputTokens === "number" &&
    Number.isFinite(value.inputTokens) &&
    value.inputTokens >= 0 &&
    typeof value.outputTokens === "number" &&
    Number.isFinite(value.outputTokens) &&
    value.outputTokens >= 0
  );
}
