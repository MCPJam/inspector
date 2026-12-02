import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_AGENT_STEP_MAX_ACTIONS,
  DEFAULT_AGENT_STEP_TIMEOUT_MS,
  type AgentStep,
} from "@mcpjam/sdk/contract";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { providerCallEvidenceOf, type InfraFailureEvidence } from "../../../utils/infra-failure-evidence";
import type { WidgetToolCall } from "../../../utils/mcp-app-browser-harness";
import type {
  BrowserSessionContext,
  WidgetStepOutcome,
} from "../../browser-session-context";
import { substituteSecrets } from "../../../utils/secrets/secret-placeholders";
import { addUsageTotals, type UsageTotals } from "../types";
import { createAgentStepDecider, withAgentStepDecider } from "./decisions";
import type { AgentStepModel } from "./model";
import {
  agentActionSystemPrompt,
  agentObservation,
  agentRole,
  describeControl,
  parseAgentAction,
  type AgentAction,
} from "./prompt";
import { resolveAgentSecrets, type AgentStepSecrets } from "./secrets";

/**
 * Carries out an `agent` step: on each action it lists the app's named
 * controls and text fields, asks the model for exactly one action, and
 * clicks or types through the harness, until the model finishes or gives up
 * or the step's action or time budget runs out. Every action is traced under
 * the step. While it runs, the runner's questions with no saved reply, and
 * its approvals with no rule when `canApprove` is on, are the agent's to
 * decide (`decisions.ts`).
 */

export type AgentStepBrowser = Pick<
  BrowserSessionContext,
  | "listAppControls"
  | "readAppText"
  | "clickPersonaAppControl"
  | "typeInAppControl"
  | "protectSecrets"
  | "scrubSecrets"
  | "runAppToolCallsIn"
>;

export interface AgentStepRun {
  step: AgentStep;
  turnOrdinal: number;
  browser: AgentStepBrowser;
  /** Absent when the iteration has no model to call. */
  model: AgentStepModel | undefined;
  /** Absent when the run can't read project secrets. */
  secrets?: AgentStepSecrets;
  /** Milliseconds on the trace's clock, for span times. */
  now: () => number;
  onSpan: (span: EvalTraceSpan) => void;
  /** After each app action, the app's follow-up turns. `true` stops the step. */
  afterAction?: () => Promise<boolean>;
  isAborted?: () => boolean;
}

export interface AgentStepResult {
  /** Why the step failed. Absent when the agent finished. */
  failure?: string;
  /** The model call itself failed, so the step reached no answer. */
  modelError?: string;
  /** That failure's typed evidence, for the runner's infra check. */
  errorInfra?: InfraFailureEvidence;
  /** Cancelled, or stopped by a failed follow-up turn. */
  stopped?: true;
  /** Tool calls the app made while the agent acted. */
  appToolCalls: WidgetToolCall[];
  usage: UsageTotals;
}

type LoopEnd = Omit<AgentStepResult, "appToolCalls" | "usage">;

/**
 * How long past the step's deadline an action may take to return. At the
 * deadline it stops waiting for the app's tool calls, and its click and settle
 * waits are 4 s and 2 s, so one still out after this has hung.
 */
const ACTION_GRACE_MS = 10_000;

/** Settles with `work`, or rejects when `deadline` fires first. */
function beforeDeadline<T>(work: Promise<T>, deadline: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(deadline.reason);
    if (deadline.aborted) return onAbort();
    deadline.addEventListener("abort", onAbort, { once: true });
    void work
      .then(resolve, reject)
      .finally(() => deadline.removeEventListener("abort", onAbort));
  });
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export async function runAgentStep(run: AgentStepRun): Promise<AgentStepResult> {
  const { step, browser, model } = run;
  const result: AgentStepResult = { appToolCalls: [], usage: {} };
  if (!model) {
    return {
      ...result,
      failure: "This iteration has no model, so it can't carry out the agent step. Choose a model for the case.",
    };
  }
  const secrets = await resolveAgentSecrets(step.instruction, run.secrets);
  if ("failure" in secrets) return { ...result, failure: secrets.failure };
  // What the app does with a typed value (its tool calls, screenshots) is
  // recorded too, so the session keeps the values out of those as well.
  if (secrets.values.size) {
    browser.protectSecrets([...secrets.values].map(([name, value]) => ({ name, value })));
  }

  const maxActions = step.maxActions ?? DEFAULT_AGENT_STEP_MAX_ACTIONS;
  const timeoutMs = step.timeoutMs ?? DEFAULT_AGENT_STEP_TIMEOUT_MS;
  const deadline = AbortSignal.timeout(timeoutMs);
  const actionDeadline = AbortSignal.timeout(timeoutMs + ACTION_GRACE_MS);
  const outOfTime: LoopEnd = {
    failure: `The agent step ran out of time after ${timeoutMs / 1000} s without finishing its instruction.`,
  };
  // Everything the model reads or the trace keeps is scrubbed of the
  // secrets' values: this step's, and the session's, which knows the values
  // an earlier step or the case typed and the app can still show, such as in
  // a control's name.
  const scrub = (text: string) => browser.scrubSecrets(secrets.scrub(text));
  const ask = async (system: string, prompt: string, signal: AbortSignal) => {
    const reply = await model({
      system: scrub(system),
      prompt: scrub(prompt),
      signal,
    });
    addUsageTotals(result.usage, reply.usage);
    return reply;
  };
  const trace = (name: string, ok: boolean, startMs: number, usage?: UsageTotals) =>
    run.onSpan({
      id: randomUUID(),
      name: scrub(name),
      category: "step",
      authoredStepId: step.id,
      promptIndex: run.turnOrdinal,
      ...(step.toolName ? { toolName: step.toolName } : {}),
      startMs,
      endMs: run.now(),
      status: ok ? "ok" : "error",
      ...(usage?.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
      ...(usage?.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
    });

  const act = async (action: Extract<AgentAction, { target: number }>, control: Parameters<AgentStepBrowser["clickPersonaAppControl"]>[0]) => {
    if (action.action === "click") return browser.clickPersonaAppControl(control, deadline);
    const text = substituteSecrets(action.text, secrets.values);
    if (text === null) {
      return { ok: false, reason: "it names a secret your instruction does not" } satisfies WidgetStepOutcome;
    }
    return browser.typeInAppControl(control, text, action.text, deadline);
  };

  const loop = async (): Promise<LoopEnd> => {
    const system = agentActionSystemPrompt(step.instruction);
    const history: string[] = [];
    for (let used = 0; ; used++) {
      if (run.isAborted?.()) return { stopped: true };
      if (deadline.aborted) return outOfTime;
      if (used >= maxActions) {
        return { failure: `The agent step used all ${maxActions} actions without finishing its instruction.` };
      }
      const controls = await browser.listAppControls(step.toolName);
      if (!controls) {
        return {
          failure: step.toolName
            ? `The app from ${step.toolName} isn't showing, so the agent step can't act in it.`
            : "No app is showing, so the agent step can't act in one.",
        };
      }
      const startMs = run.now();
      let reply: Awaited<ReturnType<typeof ask>>;
      try {
        const text = (await browser.readAppText(step.toolName)) ?? "";
        const observation = agentObservation({ text, controls, history, actionsLeft: maxActions - used });
        reply = await beforeDeadline(ask(system, observation, deadline), deadline);
      } catch (error) {
        if (deadline.aborted) return outOfTime;
        if (run.isAborted?.()) return { stopped: true };
        const errorInfra = (error as { infra?: InfraFailureEvidence } | undefined)?.infra ?? providerCallEvidenceOf(error);
        return { modelError: scrub(errorText(error)), ...(errorInfra && { errorInfra }) };
      }
      const action = parseAgentAction(reply.text);
      if (!action) {
        history.push("replied with something other than one JSON action");
        trace("Agent step reply was not an action", false, startMs, reply.usage);
        continue;
      }
      if (action.action === "finish") {
        trace(`Agent step finished${action.summary ? `: ${action.summary}` : ""}`, true, startMs, reply.usage);
        return {};
      }
      if (action.action === "give_up") {
        trace(`Agent step gave up: ${action.reason}`, false, startMs, reply.usage);
        return { failure: `The agent gave up: ${scrub(action.reason)}` };
      }
      const control = controls[action.target - 1];
      const verb = action.action === "click" ? "clicked" : `typed ${JSON.stringify(action.text)} into`;
      if (!control) {
        history.push(`chose item ${action.target}, which the app doesn't show`);
        trace(`Agent step chose item ${action.target}, which the app doesn't show`, false, startMs, reply.usage);
        continue;
      }
      let outcome: WidgetStepOutcome;
      try {
        // Past the deadline the action still returns the app tool calls it made.
        outcome = await beforeDeadline(
          act(action, control).catch((error: unknown) => ({ ok: false, reason: errorText(error) })),
          actionDeadline,
        );
      } catch {
        // Only the deadline rejects here: an action's own error is its outcome.
        return outOfTime;
      }
      result.appToolCalls.push(...(outcome.widgetToolCalls ?? []));
      const done = outcome.ok ? "done" : `failed (${outcome.reason ?? "the app didn't say why"})`;
      history.push(`${verb} ${describeControl(control)}: ${done}`);
      trace(`Agent step ${verb} ${describeControl(control)}`, outcome.ok, startMs, reply.usage);
      if (outcome.traceNote) trace(outcome.traceNote, true, run.now());
      if (deadline.aborted) return outOfTime;
      if (await run.afterAction?.()) return { stopped: true };
    }
  };

  // Questions and approvals reach the agent from the app's own tool calls
  // too, which the harness starts outside this async context.
  let running = true;
  const decider = createAgentStepDecider({
    canApprove: step.canApprove === true,
    choose: async (prompt, signal) =>
      (await ask(agentRole(step.instruction), prompt, signal)).text,
    signal: () => (running ? deadline : undefined),
  });
  try {
    const end = await withAgentStepDecider(decider, () => {
      browser.runAppToolCallsIn(AsyncLocalStorage.snapshot());
      return loop();
    });
    return { ...result, ...end };
  } finally {
    running = false;
    browser.runAppToolCallsIn(null);
  }
}
