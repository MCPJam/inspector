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
 *
 * Everything a step records or returns goes through the eval browser's
 * secrets guard (`browser-session-secrets.ts`), as its own steps do: a typed
 * project secret is recorded as its `{{secret:NAME}}` placeholder, protected
 * values are scrubbed from records, the App's tool calls and failure reasons,
 * and no picture is kept once one is typed.
 */
import type { BrowserSessionContext, WidgetStepOutcome } from "../browser-session-context.js";
import type { AgentStepBrowser } from "./agent-step/driver.js";
import type { EvalTraceWidgetToolCall } from "@/shared/eval-trace";
import { isAssertStep, isInteractStep, isWidgetAssertion, type TestStep } from "@/shared/steps";
import { isWebClientRuntimeId } from "@/shared/web-clients";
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

/** Where a step's records go, and the guard they pass on the way. */
type StepRecords = Pick<BrowserSessionContext, "browserInteractionSteps" | "secrets">;

type VendorSteps = ReturnType<typeof createVendorPageSteps>;

export type WebTurnSteps = ReturnType<typeof createWebTurnSteps>;

const CLOSED = {
  ok: false,
  reason: "The vendor's page isn't open: steps run on the chat of the prompt step before them.",
} as const;

const STOPPED = { ok: false, reason: "The run was stopped before this step finished." } as const;

/**
 * The page holder for a Claude web or ChatGPT web case with a step on the
 * vendor's App; none for any other case, so a case whose only App steps are
 * agent steps (run by the eval browser) doesn't hold the browser and connector.
 */
export function webTurnStepsFor(
  harness: string | null | undefined,
  steps: readonly TestStep[],
  signal?: AbortSignal,
): WebTurnSteps | undefined {
  const onVendorPage = steps.some((step) => isInteractStep(step) || (isAssertStep(step) && isWidgetAssertion(step.assertion)));
  return isWebClientRuntimeId(harness) && onVendorPage ? createWebTurnSteps(signal ? { signal } : {}) : undefined;
}

export function createWebTurnSteps(options: { settleMs?: number; appWaitMs?: number; signal?: AbortSignal } = {}) {
  let held: HeldWebTurn | undefined;
  let runner: VendorSteps | undefined;
  let calls: ReturnType<typeof stepCalls> | undefined;
  let authoredStepId: string | null = null;

  const release = async () => {
    const open = held;
    held = undefined;
    runner = undefined;
    calls = undefined;
    await open?.release();
  };

  return {
    /** Takes a prompt step's open turn; one held before it is closed. */
    hold(next: HeldWebTurn & { promptIndex: number }, browser: StepRecords) {
      void held?.release();
      held = next;
      const turnCalls = stepCalls(() => next.calls());
      calls = turnCalls;
      runner = createVendorPageSteps({
        driver: next.driver,
        module: next.module,
        turnId: next.turnId,
        promptIndex: next.promptIndex,
        ...(next.appsBefore !== undefined ? { appsBefore: next.appsBefore } : {}),
        callsBetween: turnCalls.between,
        record: (step) =>
          browser.browserInteractionSteps.push(browser.secrets.keep({ ...step, ...(authoredStepId ? { authoredStepId } : {}) })),
        ...(options.settleMs !== undefined ? { settleMs: options.settleMs } : {}),
        ...(options.appWaitMs !== undefined ? { appWaitMs: options.appWaitMs } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
    },

    /** Closes the open turn: before the next prompt step, and at the end of the case. */
    release,

    /** The executor's browser, with interact and widget assert steps sent to the vendor's page. */
    route(browser: StepBrowser & Pick<BrowserSessionContext, "secrets">): Omit<StepBrowser, "browserInteractionSteps"> {
      const { secrets } = browser;
      const run = async (step: (steps: VendorSteps) => Promise<WidgetStepOutcome>): Promise<WidgetStepOutcome> => {
        if (!runner) return CLOSED;
        if (options.signal?.aborted) return STOPPED;
        const outcome = await untilStopped(step(runner), options.signal);
        const traceNote = calls?.runningNote();
        // The App can show or pass on a typed value: in its calls, or a failed step's reason.
        return secrets.scrub(traceNote ? { ...outcome, traceNote } : outcome);
      };
      return {
        replayInteractStep: (toolName, action, shownText) => {
          // Before the action, as the eval browser does: no picture is kept from here on.
          if (runner && action.kind === "type" && shownText !== undefined && shownText !== action.text) secrets.noteTyped();
          return run((steps) => steps.replayInteractStep(toolName, action, shownText));
        },
        evaluateWidgetAssertion: (toolName, assertion) => run((steps) => steps.evaluateWidgetAssertion(toolName, assertion)),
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

/**
 * The step's outcome, or `STOPPED` as soon as the run is stopped, so a Stop
 * doesn't wait out the App's draw or an action's timeout. The step itself
 * ends when the case releases the page, which closes its browser.
 */
function untilStopped(step: Promise<WidgetStepOutcome>, signal: AbortSignal | undefined): Promise<WidgetStepOutcome> {
  if (!signal) return step;
  return new Promise((resolve, reject) => {
    const stop = () => resolve(STOPPED);
    signal.addEventListener("abort", stop, { once: true });
    step.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * The turn's calls as each step's widget tool calls: those the step made that
 * have answered, and any an earlier step left running that have answered
 * since. One the step made that is still running when it ends is a note on
 * its trace, as the eval browser reports it, never a failed call; the first
 * later step it has answered by collects it.
 */
function stepCalls(read: () => readonly TurnCall[]) {
  const waiting = new Set<string>();
  let running: TurnCall[] = [];
  let endedAt = 0;
  return {
    between(from: number, to: number): EvalTraceWidgetToolCall[] {
      const madeNow = (call: TurnCall) => call.at >= from && call.at <= to;
      const relevant = read().filter((call) => waiting.has(call.ledgerEntryId) || madeNow(call));
      const answered = relevant.filter((call) => call.outcome);
      for (const call of answered) waiting.delete(call.ledgerEntryId);
      running = relevant.filter((call) => !call.outcome && madeNow(call));
      for (const call of running) waiting.add(call.ledgerEntryId);
      endedAt = to;
      return answered.map(toWidgetCall);
    },
    /** For the last step's trace, read once: the calls it made that were still running when it ended. */
    runningNote(): string | undefined {
      if (!running.length) return undefined;
      const names = running.map((call) => JSON.stringify(call.toolName)).join(", ");
      const ms = Math.max(...running.map((call) => endedAt - call.at));
      const plural = running.length > 1 ? "s" : "";
      running = [];
      return `The step made app tool call${plural} ${names}, still running after ${ms} ms`;
    },
  };
}

/** An answered call as the eval's widget tool call. */
function toWidgetCall(call: TurnCall): EvalTraceWidgetToolCall {
  const outcome = call.outcome;
  const error = outcome?.isError ? outcome.error ?? outcome.result : undefined;
  return {
    name: call.toolName,
    args: call.arguments,
    ok: Boolean(outcome && !outcome.isError),
    elapsedMs: outcome ? outcome.at - call.at : 0,
    ...(outcome && !outcome.isError ? { result: outcome.result } : {}),
    ...(error !== undefined ? { error: typeof error === "string" ? error : JSON.stringify(error) } : {}),
  };
}
