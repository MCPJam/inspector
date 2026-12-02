import type { ModelReasoningEffort } from "../host-config/model-selection.js";
import type { PlatformSessionBrowserInput, PlatformToolMode } from "./types.js";

export interface ChatMessageInput {
  idempotencyKey: string;
  message: string;
  browser?: PlatformSessionBrowserInput;
  projectId?: string;
  sessionId?: string;
  modelId?: string;
  hostId?: string;
  environmentId?: string;
  serverIds?: string[];
  systemPrompt?: string;
  temperature?: number;
  /** First turn only; pinned to the session. Excludes `temperature`. */
  reasoningEffort?: ModelReasoningEffort;
  maxSteps?: number;
  toolMode?: PlatformToolMode;
  allowedServerIds?: string[];
  allowedTools?: string[];
  maxToolCalls?: number;
}

export interface ChatApprovalDecision {
  approvalId: string;
  argumentsDigest: string;
  decision: "allow" | "deny";
  responseKey: string;
}
export interface PlatformChatApprovalState {
  projectId: string;
  turnId: string;
  sessionId: string;
  status: "paused" | "active" | "completed" | "failed" | "unknown" | "expired";
  expiresAt: number;
  calls: Array<{
    approvalId: string;
    toolCallId: string;
    toolName: string;
    argumentsDigest: string;
    argumentsPreview: string;
    decision: "allow" | "deny" | null;
  }>;
}
