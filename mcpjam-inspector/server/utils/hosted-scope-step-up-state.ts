import { createHash } from "node:crypto";
import { AUTH_CHALLENGE_REASON } from "@/shared/auth-challenge";
import {
  isCredentialBinding,
  type HostedCredentialBinding,
} from "./hosted-credential-binding.js";

export type HostedScopeStepUpState = {
  v: 1;
  /** Absent: a 403 step-up. */
  reason?: typeof AUTH_CHALLENGE_REASON;
  serverId: string;
  serverName?: string;
  connectionId?: string;
  /** Recorded for sign-in continuations. */
  credentialBinding?: HostedCredentialBinding;
  resourceUrl?: string;
  toolCallId: string;
  toolName: string;
  toolInput: unknown;
  inputHash: string;
  suspendedAt?: number; // Epoch ms the call paused: the resumed span's wait.
};

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(",")}}`;
}

export function hashInput(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("base64url");
}

export function encodeState(state: HostedScopeStepUpState): string {
  return JSON.stringify({ v: 1, state });
}

export function decodeState(value: unknown): HostedScopeStepUpState {
  let parsed: unknown;
  try {
    parsed = typeof value === "string" ? JSON.parse(value) : value;
  } catch {
    throw new Error("scope_step_up_continuation_invalid");
  }
  if (
    parsed &&
    typeof parsed === "object" &&
    "v" in parsed &&
    parsed.v === 1 &&
    "state" in parsed
  ) {
    parsed = parsed.state;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    (parsed as { v?: unknown }).v !== 1 ||
    typeof (parsed as { serverId?: unknown }).serverId !== "string" ||
    typeof (parsed as { toolCallId?: unknown }).toolCallId !== "string" ||
    typeof (parsed as { toolName?: unknown }).toolName !== "string" ||
    typeof (parsed as { inputHash?: unknown }).inputHash !== "string" ||
    !Object.prototype.hasOwnProperty.call(parsed, "toolInput")
  ) {
    throw new Error("scope_step_up_continuation_invalid");
  }
  const state = parsed as HostedScopeStepUpState;
  if (
    (state.reason !== undefined && state.reason !== AUTH_CHALLENGE_REASON) ||
    (state.credentialBinding !== undefined &&
      !isCredentialBinding(state.credentialBinding)) ||
    (state.serverName !== undefined && typeof state.serverName !== "string") ||
    (state.suspendedAt !== undefined && !Number.isSafeInteger(state.suspendedAt))
  ) {
    throw new Error("scope_step_up_continuation_invalid");
  }
  if (hashInput(state.toolInput) !== state.inputHash) {
    throw new Error("scope_step_up_continuation_input_mismatch");
  }
  return state;
}
