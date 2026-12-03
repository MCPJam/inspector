/**
 * A web client eval case's `interact` and widget `assert` steps, run on the
 * vendor's own App (D12) against the chat the last prompt step ran in.
 *
 * Each prompt step's turn keeps its browser and windows open after the reply
 * (`holdForSteps`), and hands them here. The steps after it run on that page
 * through `vendor-page-steps.ts`; the next prompt step, or the end of the
 * case, closes it. The eval browser's own render never runs them, so a step
 * runs once. Its records go to the iteration's browser steps, where the
 * uploads, the Steps view and the judge already read them.
 */
import type { BrowserSessionContext } from "../browser-session-context.js";
import type { AgentStepBrowser } from "./agent-step/driver.js";
import type { EvalTraceWidgetToolCall } from "@/shared/eval-trace";
import type { HeldWebTurn } from "../web-clients/run-web-client-turn.js";
import type { TurnCall } from "../web-clients/turn-calls.js";
import { createVendorPageSteps } from "../web-clients/vendor-page-steps.js";

type StepBrowser = Pick<
  BrowserSessionContext,
  | "replayInteractStep"
  | "evaluateWidgetAssertion"
  | "setKeepWidgetsMountedForSteps"
  | "setActivePromptIndex"
  | "setActiveAuthoredStepId"
  | "widgetRenderObservations"
  | "drainFollowUps"
  | "browserInteractionSteps"
  | keyof AgentStepBrowser
>;

export type WebTurnSteps = ReturnType<typeof createWebTurnSteps>;

const CLOSED = {
  ok: false,
  reason: "The vendor's page isn't open: steps run on the chat of the prompt step before them.",
} as const;

export function createWebTurnSteps(options: { settleMs?: number } = {}) {
  let held: HeldWebTurn | undefined;
  let runner: ReturnType<typeof createVendorPageSteps> | undefined;
  let authoredStepId: string | null = null;

  const release = async () => {
    const open = held;
    held = undefined;
    runner = undefined;
    await open?.release();
  };

  return {
    /** Takes a prompt step's open turn; one held before it is closed. */
    hold(next: HeldWebTurn & { promptIndex: number }, browser: Pick<StepBrowser, "browserInteractionSteps">) {
      void held?.release();
      held = next;
      runner = createVendorPageSteps({
        driver: next.driver,
        module: next.module,
        turnId: next.turnId,
        promptIndex: next.promptIndex,
        callsBetween: (from, to) => callsBetween(next.calls(), from, to),
        record: (step) => browser.browserInteractionSteps.push({ ...step, ...(authoredStepId ? { authoredStepId } : {}) }),
        ...(options.settleMs !== undefined ? { settleMs: options.settleMs } : {}),
      });
    },

    /** Closes the open turn: before the next prompt step, and at the end of the case. */
    release,

    /** The executor's browser, with interact and widget assert steps sent to the vendor's page. */
    route(browser: StepBrowser): Omit<StepBrowser, "browserInteractionSteps"> {
      return {
        replayInteractStep: (toolName, action) =>
          runner ? runner.replayInteractStep(toolName, action) : Promise.resolve(CLOSED),
        evaluateWidgetAssertion: (toolName, assertion) =>
          runner ? runner.evaluateWidgetAssertion(toolName, assertion) : Promise.resolve(CLOSED),
        setKeepWidgetsMountedForSteps: (keep) => browser.setKeepWidgetsMountedForSteps(keep),
        setActivePromptIndex: (promptIndex) => browser.setActivePromptIndex(promptIndex),
        setActiveAuthoredStepId: (stepId) => {
          authoredStepId = stepId;
          browser.setActiveAuthoredStepId(stepId);
        },
        get widgetRenderObservations() {
          return browser.widgetRenderObservations;
        },
        drainFollowUps: () => browser.drainFollowUps(),
        // Agent steps aren't run on the vendor's page: they find no App in the eval browser and say so.
        listAppControls: (toolName) => browser.listAppControls(toolName),
        readAppText: (...args) => browser.readAppText(...args),
        clickPersonaAppControl: (control, signal) => browser.clickPersonaAppControl(control, signal),
        typeInAppControl: (...args) => browser.typeInAppControl(...args),
        protectSecrets: (...args) => browser.protectSecrets(...args),
        scrubSecrets: (...args) => browser.scrubSecrets(...args),
        runAppToolCallsIn: (...args) => browser.runAppToolCallsIn(...args),
      };
    },
  };
}

/** The turn's calls a step made, as the eval's widget tool calls. */
function callsBetween(calls: readonly TurnCall[], from: number, to: number): EvalTraceWidgetToolCall[] {
  return calls
    .filter((call) => call.at >= from && call.at <= to)
    .map((call) => {
      const outcome = call.outcome;
      const error = outcome?.isError ? outcome.error ?? outcome.result : undefined;
      return {
        name: call.toolName,
        args: call.arguments,
        ok: Boolean(outcome && !outcome.isError),
        ...(outcome ? { elapsedMs: outcome.at - call.at } : { elapsedMs: 0 }),
        ...(outcome && !outcome.isError ? { result: outcome.result } : {}),
        ...(error !== undefined ? { error: typeof error === "string" ? error : JSON.stringify(error) } : {}),
        ...(outcome ? {} : { error: "No answer from the server yet." }),
      };
    });
}
