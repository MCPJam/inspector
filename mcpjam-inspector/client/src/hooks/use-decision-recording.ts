import { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useState } from "react";
import type { ClientActionReceipt } from "@mcpjam/sdk/contract";
import { MAX_APP_STEPS_PER_WRITE, type PersonAppStep } from "@/lib/app-step-recording";
import {
  createDecisionReceiptOutbox,
  createTurnOutbox,
  type DecisionReceiptOutbox,
  type TurnOutbox,
} from "@/lib/decision-receipt-outbox";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";

/** Recording what the person does in a Playground chat, so it can become a test case (KES-1125). */
export const EVAL_RECORDED_CASES_FLAG = "eval-recorded-cases";

/** Whether this viewer authors recorded cases: Agent steps, the decision checks and frozen runs. */
export function useEvalRecordedCasesEnabled(): boolean {
  return useFeatureFlagEnabled(EVAL_RECORDED_CASES_FLAG) === true;
}

const recordBrowserArtifacts = makeFunctionReference<
  "mutation",
  {
    chatSessionId: string;
    promptIndex: number;
    clientActions?: ClientActionReceipt[];
    browserInteractionSteps?: PersonAppStep[];
  },
  unknown
>("chatSessions:recordBrowserArtifacts");

/**
 * The receipt outbox for a signed-in Playground while the flag is on, or
 * `undefined`. A chat that isn't saved to the account has nowhere to keep
 * its decisions, so it records none.
 */
export function useDecisionRecording(signedIn: boolean): DecisionReceiptOutbox | undefined {
  const enabled = useFeatureFlagEnabled(EVAL_RECORDED_CASES_FLAG) === true && signedIn;
  const convex = useConvex();
  const [outbox] = useState(() => createDecisionReceiptOutbox({
    write: (args) => convex.mutation(recordBrowserArtifacts, args),
    onDropped: (reason, batch) => console.warn("[recording] decisions not saved", reason, batch),
  }));
  return enabled ? outbox : undefined;
}

/**
 * The outbox for the person's clicks and typing in the chat's apps, under the
 * same conditions. Written apart from the decisions, so a refused step never
 * costs a decision.
 */
export function useAppStepRecording(signedIn: boolean): TurnOutbox<PersonAppStep> | undefined {
  const enabled = useFeatureFlagEnabled(EVAL_RECORDED_CASES_FLAG) === true && signedIn;
  const convex = useConvex();
  const [outbox] = useState(() => createTurnOutbox<PersonAppStep>({
    maxPerWrite: MAX_APP_STEPS_PER_WRITE,
    write: (chatSessionId, promptIndex, browserInteractionSteps) =>
      convex.mutation(recordBrowserArtifacts, { chatSessionId, promptIndex, browserInteractionSteps }),
    onDropped: (reason, batch) => console.warn("[recording] app steps not saved", reason, batch),
  }));
  return enabled ? outbox : undefined;
}
