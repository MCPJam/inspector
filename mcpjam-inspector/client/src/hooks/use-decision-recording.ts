import { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { ClientActionReceipt } from "@mcpjam/sdk/contract";
import { createDecisionReceiptOutbox, type DecisionReceiptOutbox } from "@/lib/decision-receipt-outbox";
import { useFeatureFlagEnabled } from "@/lib/feature-flags";
import { registerRecordingWrites } from "@/lib/recording-writes";

/** Recording what the person does in a Playground chat, so it can become a test case (KES-1125). */
export const EVAL_RECORDED_CASES_FLAG = "eval-recorded-cases";

const recordBrowserArtifacts = makeFunctionReference<
  "mutation",
  { chatSessionId: string; promptIndex: number; clientActions: ClientActionReceipt[] },
  unknown
>("chatSessions:recordBrowserArtifacts");

/**
 * One outbox for the page, registered so "Save as test case" and Record can
 * wait on the decisions any chat on it queued. The app has one Convex client,
 * so the first one writes for every chat.
 */
let pageOutbox: DecisionReceiptOutbox | undefined;

/**
 * The receipt outbox for a signed-in Playground while the flag is on, or
 * `undefined`. A chat that isn't saved to the account has nowhere to keep
 * its decisions, so it records none.
 */
export function useDecisionRecording(signedIn: boolean): DecisionReceiptOutbox | undefined {
  const enabled = useFeatureFlagEnabled(EVAL_RECORDED_CASES_FLAG) === true && signedIn;
  const convex = useConvex();
  if (!pageOutbox) {
    pageOutbox = createDecisionReceiptOutbox({
      write: (args) => convex.mutation(recordBrowserArtifacts, args),
      onDropped: (reason, batch) => console.warn("[recording] decisions not saved", reason, batch),
    });
    registerRecordingWrites(pageOutbox);
  }
  return enabled ? pageOutbox : undefined;
}
