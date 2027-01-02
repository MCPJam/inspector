/**
 * A web client turn's evidence as eval browser steps: each picture of the
 * vendor's page after the reply is a scripted `screenshot` step, uploaded and
 * persisted with the iteration like any other, where the goal judge reads it.
 * A capture the turn could not take is a failed step in the same place, and
 * the turn's recorded evidence names it, so the judge refuses to grade the
 * iteration on the reply alone.
 */
import type { BrowserInteractionStepPayload, RunnerBrowserInteractionStep } from "@/shared/eval-trace";
import type { WebTurnEvidence } from "../web-clients/evidence/capture.js";

export type WebTurnEvidenceEvent = WebTurnEvidence & { turnId: string; promptIndex: number };

const STEP_PREFIX = "web-evidence:";

export function webTurnEvidenceSteps(event: WebTurnEvidenceEvent): RunnerBrowserInteractionStep[] {
  const toolCallId = `${STEP_PREFIX}${event.turnId}`;
  const base = { toolCallId, promptIndex: event.promptIndex, action: "screenshot" as const, source: "scripted" as const, turnId: event.turnId, elapsedMs: 0 };
  const taken = event.captures.map((capture, index) => ({
    ...base,
    stepIndex: index,
    ts: capture.at,
    ok: true,
    locatorLabel: capture.label,
    screenshotBase64: Buffer.from(capture.screenshot.data).toString("base64"),
  }));
  // Labeled with why it is missing: an unsafe page, a Stop, or a browser that can't capture.
  const missing = event.unavailable.map((reason, index) => ({
    ...base,
    stepIndex: taken.length + index,
    ts: Date.now(),
    ok: false,
    locatorLabel: reason,
  }));
  return [...taken, ...missing];
}

/**
 * The web client captures a turn's steps should hold but don't: one not taken,
 * or one whose picture never uploaded. Sent as the turn's recorded evidence
 * (`recordedContext.unavailable`), which the goal judge refuses on.
 */
export function webTurnEvidenceUnavailable(steps: readonly BrowserInteractionStepPayload[]): string[] {
  return steps
    .filter((step) => step.toolCallId.startsWith(STEP_PREFIX) && !step.screenshotBlobId)
    .map((step) => `webClientCapture:${step.toolCallId.slice(STEP_PREFIX.length)}:${step.stepIndex}`);
}
