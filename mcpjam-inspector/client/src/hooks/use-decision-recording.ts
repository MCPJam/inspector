import { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useState } from "react";
import type { ClientActionReceipt } from "@mcpjam/sdk/contract";
import { createDecisionReceiptOutbox, type DecisionReceiptOutbox } from "@/lib/decision-receipt-outbox";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";

/** Recording what the person does in a Playground chat, so it can become a test case (KES-1125). */
export const EVAL_RECORDED_CASES_FLAG = "eval-recorded-cases";

const recordBrowserArtifacts = makeFunctionReference<
  "mutation",
  { chatSessionId: string; promptIndex: number; clientActions: ClientActionReceipt[] },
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
