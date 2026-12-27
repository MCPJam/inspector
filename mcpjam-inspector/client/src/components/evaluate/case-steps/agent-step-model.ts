/**
 * The Agent step's fields as the steps editor edits them (KES-1125). A budget
 * left out takes the runner's default, so the editor stores one only when the
 * author types it, and an empty field reads as that default.
 */
import {
  DEFAULT_AGENT_STEP_MAX_ACTIONS,
  DEFAULT_AGENT_STEP_TIMEOUT_MS,
  MAX_AGENT_STEP_ACTIONS,
  MAX_AGENT_STEP_INSTRUCTION_CHARS,
  MAX_AGENT_STEP_TIMEOUT_MS,
} from "@mcpjam/sdk/contract";
import type { AgentStep } from "@/shared/steps";

export type AgentBudget = "maxActions" | "timeoutSeconds";

export const AGENT_BUDGETS: Record<
  AgentBudget,
  { label: string; max: number; fallback: number }
> = {
  maxActions: {
    label: "Max actions",
    max: MAX_AGENT_STEP_ACTIONS,
    fallback: DEFAULT_AGENT_STEP_MAX_ACTIONS,
  },
  timeoutSeconds: {
    label: "Time limit (seconds)",
    max: MAX_AGENT_STEP_TIMEOUT_MS / 1000,
    fallback: DEFAULT_AGENT_STEP_TIMEOUT_MS / 1000,
  },
};

const stored = (step: AgentStep, budget: AgentBudget) =>
  budget === "maxActions"
    ? step.maxActions
    : step.timeoutMs === undefined
      ? undefined
      : step.timeoutMs / 1000;

/** The field's text: the stored budget, or empty for the default. */
export function agentBudgetValue(step: AgentStep, budget: AgentBudget): string {
  const value = stored(step, budget);
  return value === undefined ? "" : String(value);
}

/** The step with a budget typed in, or without it once the field is cleared. */
export function withAgentBudget(
  step: AgentStep,
  budget: AgentBudget,
  text: string,
): AgentStep {
  const key = budget === "maxActions" ? "maxActions" : "timeoutMs";
  const next = { ...step };
  if (text.trim() === "") delete next[key];
  else next[key] = Number(text) * (budget === "maxActions" ? 1 : 1000);
  return next;
}

/** Why a typed budget can't be saved, beside its field, or null. */
export function agentBudgetGap(
  step: AgentStep,
  budget: AgentBudget,
): string | null {
  const value = stored(step, budget);
  const { max } = AGENT_BUDGETS[budget];
  return value === undefined ||
    (Number.isInteger(value) && value >= 1 && value <= max)
    ? null
    : `Enter a whole number from 1 to ${max}.`;
}

/** What the step still needs before the case can run or save, or null. */
export function agentStepGap(step: AgentStep): string | null {
  if (!step.instruction.trim())
    return "Write what the agent should do in the agent step.";
  if (step.instruction.length > MAX_AGENT_STEP_INSTRUCTION_CHARS)
    return `Shorten the agent step's instruction to ${MAX_AGENT_STEP_INSTRUCTION_CHARS} characters or fewer.`;
  if (agentBudgetGap(step, "maxActions"))
    return `Set the agent step's max actions to a whole number from 1 to ${MAX_AGENT_STEP_ACTIONS}.`;
  if (agentBudgetGap(step, "timeoutSeconds"))
    return `Set the agent step's time limit to a whole number of seconds from 1 to ${AGENT_BUDGETS.timeoutSeconds.max}.`;
  return null;
}
