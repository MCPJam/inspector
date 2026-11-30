/**
 * An approved tool call that pauses partway, and the resume that finishes it.
 *
 * A call can pause on the server's side of the connection: it asks the user a
 * question (hosted MRTR: the call returns `input_required`) or needs a
 * sign-in (scope step-up). The engine stores a durable continuation and ends
 * the turn; the browser answers in a NEW request that names the paused call
 * (`mrtrResume` / `scopeStepUpResume`), and the engine drives the continuation
 * to finish it.
 *
 * When that call needed approval, the approval is still in the history the
 * resume request carries, unanswered by any result. This module is what keeps
 * the approval from refusing the resume as a second use of itself.
 */
import type { ModelMessage } from "ai";
import { isMrtrSuspendSignalShape } from "@/shared/mrtr-continuation";
import { isScopeStepUpSuspendSignal } from "./scope-step-up-continuation.js";
import type { ToolApprovalVerification } from "./tool-approval-token.js";

/** Ids of the tool calls that already have a result in a history. */
function collectToolResultIds(messages: ModelMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const msg of messages) {
    if (msg?.role !== "tool") continue;
    for (const part of msg.content) {
      if (part.type === "tool-result") ids.add(part.toolCallId);
    }
  }
  return ids;
}

/**
 * Whether an approved answer in the history is for the call this request
 * resumes, so the resume finishes the call instead of the approval running it
 * (or refusing it as already used).
 *
 * WHY A RESUME MAY PROCEED UNDER AN APPROVAL ALREADY USED. The approval is
 * single-use so that one decision runs its call once. A resume does not start
 * the call again: it carries the user's answer, or their sign-in, back to the
 * call that approval started. What executes is the durable continuation the
 * server stored when that call paused, with the arguments the server stored
 * then, and each round of a continuation can be claimed once. A resume request
 * with no approval in its history drives the same continuation the same way,
 * so honouring the approval here makes nothing run that would not run anyway.
 * Refusing it only answered the user's question with "not run again".
 *
 * WHAT STILL HAS TO HOLD. The approval must verify for exactly this call: the
 * same tool call id (the one the resume names), tool, arguments, caller and
 * chat. One that does not verify stays a denial, so an edited argument cannot
 * ride on a resume. Its lifetime may have ended: the decision was made, and
 * the call started, inside it; how long the call may then wait for the answer
 * is the continuation's own lifetime. Everything else keeps the single-use
 * rule: another call's approval, a request that is not a resume, and a call
 * that already has a result, which is never run again.
 */
export function approvalStartedResumedCall(args: {
  toolCallId: string;
  resumedToolCallId: string | undefined;
  verdict: ToolApprovalVerification;
}): boolean {
  return (
    args.resumedToolCallId !== undefined &&
    args.toolCallId === args.resumedToolCallId &&
    (args.verdict.ok || args.verdict.reason === "expired")
  );
}

/**
 * Run tool calls with `run`, treating a call that pauses (hosted MRTR or scope
 * step-up) as a pause of the turn, not a failure.
 *
 * The executor splices the results of the calls that COMPLETED before it
 * rethrows the pause, and their side effects happened, so they are returned
 * here like any other result: a result the client never receives is missing
 * from the history it sends back. `unanswered` is every id in `toolCallIds`
 * still without a result after a pause, the paused call among them.
 */
export async function runToolCallsUntilPause(args: {
  messageHistory: ModelMessage[];
  toolCallIds: ReadonlySet<string>;
  run: () => Promise<ModelMessage[]>;
}): Promise<{
  results: ModelMessage[];
  paused: boolean;
  unanswered: ReadonlySet<string>;
}> {
  const answeredBefore = collectToolResultIds(args.messageHistory);
  try {
    return { results: await args.run(), paused: false, unanswered: new Set() };
  } catch (error) {
    if (!isMrtrSuspendSignalShape(error) && !isScopeStepUpSuspendSignal(error)) {
      throw error;
    }
    const answered = collectToolResultIds(args.messageHistory);
    return {
      results: args.messageHistory.filter(
        (msg) =>
          msg?.role === "tool" &&
          msg.content.some(
            (part) =>
              part.type === "tool-result" &&
              args.toolCallIds.has(part.toolCallId) &&
              !answeredBefore.has(part.toolCallId),
          ),
      ),
      paused: true,
      unanswered: new Set(
        [...args.toolCallIds].filter((id) => !answered.has(id)),
      ),
    };
  }
}
