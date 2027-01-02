import { isContextLengthExceeded } from "../error-describer/context-length.js";
import {
  isContextCompactionUsage,
  type ContextCompactionTrigger,
  type ContextCompactionUsage,
} from "./types.js";

export const CONTEXT_COMPACTION_ENABLED_ENV =
  "MCPJAM_CONTEXT_COMPACTION_ENABLED";
export const CONTEXT_COMPACTION_THRESHOLD_ENV =
  "MCPJAM_CONTEXT_COMPACTION_THRESHOLD";
export const DEFAULT_CONTEXT_COMPACTION_THRESHOLD = 0.85;
export const MAX_CONTEXT_COMPACTIONS_PER_TURN = 3;

export interface ContextCompactionSettings {
  enabled: boolean;
  threshold: number;
}

export interface ContextCompactionEnvironment {
  MCPJAM_CONTEXT_COMPACTION_ENABLED?: string;
  MCPJAM_CONTEXT_COMPACTION_THRESHOLD?: string;
}

export function readContextCompactionSettings(
  environment: ContextCompactionEnvironment = {}
): ContextCompactionSettings {
  const enabledValue =
    environment.MCPJAM_CONTEXT_COMPACTION_ENABLED?.trim().toLowerCase();
  let enabled = false;
  if (
    enabledValue === "1" ||
    enabledValue === "true" ||
    enabledValue === "on"
  ) {
    enabled = true;
  } else if (
    enabledValue !== undefined &&
    enabledValue !== "" &&
    enabledValue !== "0" &&
    enabledValue !== "false" &&
    enabledValue !== "off"
  ) {
    throw new Error(
      CONTEXT_COMPACTION_ENABLED_ENV + " must be 0, 1, false, true, off, or on."
    );
  }

  const thresholdValue =
    environment.MCPJAM_CONTEXT_COMPACTION_THRESHOLD?.trim();
  const threshold =
    thresholdValue === undefined || thresholdValue === ""
      ? DEFAULT_CONTEXT_COMPACTION_THRESHOLD
      : Number(thresholdValue);
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
    throw new Error(
      CONTEXT_COMPACTION_THRESHOLD_ENV +
        " must be greater than 0 and at most 1."
    );
  }
  return { enabled, threshold };
}

export function shouldCompactForUsage(
  usage: ContextCompactionUsage | undefined,
  contextWindowTokens: number | undefined,
  threshold = DEFAULT_CONTEXT_COMPACTION_THRESHOLD
): boolean {
  return (
    usage !== undefined &&
    isContextCompactionUsage(usage) &&
    contextWindowTokens !== undefined &&
    Number.isFinite(contextWindowTokens) &&
    contextWindowTokens > 0 &&
    Number.isFinite(threshold) &&
    threshold > 0 &&
    threshold <= 1 &&
    usage.inputTokens + usage.outputTokens >= contextWindowTokens * threshold
  );
}

export function canCompactThisTurn(
  settings: ContextCompactionSettings,
  compactionsThisTurn: number
): boolean {
  return (
    settings.enabled &&
    Number.isSafeInteger(compactionsThisTurn) &&
    compactionsThisTurn >= 0 &&
    compactionsThisTurn < MAX_CONTEXT_COMPACTIONS_PER_TURN
  );
}

export interface ContextLengthRefusal {
  error: unknown;
  message: string;
  status?: number;
}

export function contextCompactionTrigger(input: {
  settings: ContextCompactionSettings;
  compactionsThisTurn: number;
  usage?: ContextCompactionUsage;
  contextWindowTokens?: number;
  refusal?: ContextLengthRefusal;
}): ContextCompactionTrigger | undefined {
  if (!canCompactThisTurn(input.settings, input.compactionsThisTurn)) {
    return undefined;
  }
  if (
    input.refusal &&
    isContextLengthExceeded(
      input.refusal.error,
      input.refusal.message,
      input.refusal.status
    )
  ) {
    return "refusal";
  }
  if (
    shouldCompactForUsage(
      input.usage,
      input.contextWindowTokens,
      input.settings.threshold
    )
  ) {
    return "usage";
  }
  return undefined;
}
