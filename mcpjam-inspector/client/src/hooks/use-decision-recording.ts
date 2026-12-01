import { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";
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
 * One outbox for the page, so "Save as test case" can wait on the decisions
 * any chat on it queued. The app has one Convex client, so the first one
 * writes for every chat.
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
  pageOutbox ??= createDecisionReceiptOutbox({
    write: (args) => convex.mutation(recordBrowserArtifacts, args),
    onDropped: (reason, batch) => console.warn("[recording] decisions not saved", reason, batch),
  });
  return enabled ? pageOutbox : undefined;
}

/** The page's outbox for app steps, for the same reason. */
let pageAppStepOutbox: TurnOutbox<PersonAppStep> | undefined;

/**
 * Whether every decision and app step recorded in the chat is written onto
 * its turn. Writes what is still queued first. The chat queues a turn's
 * records until that turn is saved, so `false` means the last turn is still
 * running or not saved yet; the caller asks again once it is.
 */
export async function decisionReceiptsWritten(chatSessionId: string): Promise<boolean> {
  const waiting = [pageOutbox, pageAppStepOutbox].filter(
    (outbox): outbox is TurnOutbox<unknown> => Boolean(outbox?.pending(chatSessionId)),
  );
  await Promise.all(waiting.map((outbox) => outbox.flush()));
  return waiting.every((outbox) => outbox.pending(chatSessionId) === 0);
}

/**
 * The outbox for the person's clicks and typing in the chat's apps, under the
 * same conditions. Written apart from the decisions, so a refused step never
 * costs a decision.
 */
export function useAppStepRecording(signedIn: boolean): TurnOutbox<PersonAppStep> | undefined {
  const enabled = useFeatureFlagEnabled(EVAL_RECORDED_CASES_FLAG) === true && signedIn;
  const convex = useConvex();
  if (!pageAppStepOutbox) {
    pageAppStepOutbox = createTurnOutbox<PersonAppStep>({
      maxPerWrite: MAX_APP_STEPS_PER_WRITE,
      write: (chatSessionId, promptIndex, browserInteractionSteps) =>
        convex.mutation(recordBrowserArtifacts, { chatSessionId, promptIndex, browserInteractionSteps }),
      onDropped: (reason, batch) => console.warn("[recording] app steps not saved", reason, batch),
    });
  }
  return enabled ? pageAppStepOutbox : undefined;
}
