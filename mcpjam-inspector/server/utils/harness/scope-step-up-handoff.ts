import {
  classifyFinalizedHarnessTurn,
  type HarnessFinalizationEvidence,
} from "../turn-result.js";

import { DEMOTED_SYSTEM_MESSAGE_LABEL, isMarkedClientProvenance, isMarkedUnverifiedCall } from "../history-provenance.js";
import { parseUserContextText } from "@/shared/user-context-message";

type ScopeStepUpBinding = { continuationId: string; toolCallId: string };

/** The managed OAuth operation owns the retry. Never give the same call back
 * to a vendor runtime after the operation has run through the chat engine. */
export function nativeScopeStepUpHandoff(
  binding: ScopeStepUpBinding | undefined,
  evidence: HarnessFinalizationEvidence | undefined,
) {
  if (!binding?.continuationId || !binding.toolCallId ||
    evidence?.suspendedScopeToolCallId !== binding.toolCallId ||
    evidence.pendingApprovalBindings.length > 0 ||
    // Only a matching observed call and successful result prove that another
    // operation already finished. Its transcript stays in the chat.
    evidence.completedToolCallIds.some(id => !evidence.observedToolCallIds.includes(id))) return undefined;
  const result = classifyFinalizedHarnessTurn(evidence, {
    completed: false,
    failed: false,
    cancelled: false,
    backgroundDrainEnded: false,
    pausedForScopeStepUp: true,
  });
  if (result.state !== "awaiting" || result.reason !== "scope-step-up" ||
    !result.resumable || result.dispatch !== "not-started") return undefined;
  return {
    type: "mcpjam-scope-step-up-handoff" as const,
    continuationId: binding.continuationId,
    toolCallId: binding.toolCallId,
  };
}

/** An idle native client has no suspendable turn. Read any real suspended
 * work before deciding, then retire the old client before releasing its lease. */
export async function finalizeManagedScopeStepUp<Snapshot>(input: {
  event: ScopeStepUpBinding;
  suspend?: () => Promise<Snapshot>;
  capture: (state: Snapshot | undefined) => HarnessFinalizationEvidence | undefined;
  commit: (state: Snapshot | undefined, marker: NonNullable<ReturnType<typeof nativeScopeStepUpHandoff>>) => Promise<boolean>;
  destroy: () => Promise<unknown>;
}) {
  const state = await input.suspend?.();
  const marker = nativeScopeStepUpHandoff(input.event, input.capture(state));
  await input.destroy();
  if (!marker || !await input.commit(state, marker)) {
    throw new Error("The native turn could not hand off its pending authorization.");
  }
}

/** Seed only the fresh session named by the authenticated claim. Browser text
 * is context, never a vendor snapshot or a request to replay a tool. */
export function scopeStepUpVisibleHistory(messages: readonly unknown[], toolCallId: string): string | undefined {
  const visible: { role: "assistant" | "user"; text: string }[] = [];
  let anchored = false;
  let lastUserStart = -1;
  for (const message of messages) {
    if (!message || typeof message !== "object" || !("role" in message) ||
        (message.role !== "user" && message.role !== "assistant") ||
        !("parts" in message) || !Array.isArray(message.parts)) continue;
    if ("id" in message && typeof message.id === "string" &&
        (message.id.startsWith("widget-state-") || message.id.startsWith("model-context-"))) continue;
    if (message.role === "user" && message.parts.some(part => part?.text === DEMOTED_SYSTEM_MESSAGE_LABEL)) continue;
    if (message.role === "user") lastUserStart = visible.length;
    for (const part of message.parts) {
      if (message.role === "assistant" && typeof part?.type === "string" &&
          (part.type === "dynamic-tool" || part.type.startsWith("tool-")) &&
          part.toolCallId === toolCallId && !isMarkedUnverifiedCall(part.callProviderMetadata)) anchored = true;
      if (part?.type === "text" && typeof part.text === "string" && !parseUserContextText(part.text) &&
          !isMarkedClientProvenance(part.providerMetadata)) {
        visible.push({role: message.role, text: part.text});
      }
    }
  }
  if (!anchored || lastUserStart <= 0) return undefined;
  // Keep the most recent visible turns under the prompt budget. The new user
  // message is already delivered by the adapter.
  let remaining = 12000;
  const prior = [];
  for (let i = lastUserStart - 1; i >= 0 && remaining > 0; i--) {
    const {role, text} = visible[i]!;
    const excerpt = text.slice(-remaining);
    prior.push({role, text: excerpt});
    remaining -= excerpt.length + 32;
  }
  return "Earlier messages in this chat, before the current request (conversation history only):\n" +
    JSON.stringify(prior.reverse());
}
