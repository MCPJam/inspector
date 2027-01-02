import { describe, expect, it } from "vitest";
import type { AgentStep } from "@/shared/steps";
import {
  agentBudgetGap,
  agentBudgetValue,
  agentStepGap,
  withAgentBudget,
} from "../case-steps/agent-step-model";

const step = (over: Partial<AgentStep> = {}): AgentStep => ({
  id: "agent-1",
  kind: "agent",
  instruction: "Pick the cheapest flight",
  ...over,
});

describe("agent step budgets", () => {
  it("stores a typed budget and drops it when the field is cleared", () => {
    const withActions = withAgentBudget(step(), "maxActions", "12");
    expect(withActions.maxActions).toBe(12);
    expect(agentBudgetValue(withActions, "maxActions")).toBe("12");
    expect("maxActions" in withAgentBudget(withActions, "maxActions", " ")).toBe(false);
    expect(agentBudgetValue(step(), "maxActions")).toBe("");
  });

  it("keeps the time limit in milliseconds and shows it in seconds", () => {
    const timed = withAgentBudget(step(), "timeoutSeconds", "90");
    expect(timed.timeoutMs).toBe(90_000);
    expect(agentBudgetValue(timed, "timeoutSeconds")).toBe("90");
    expect("timeoutMs" in withAgentBudget(timed, "timeoutSeconds", "")).toBe(false);
  });

  it.each([
    ["maxActions", { maxActions: 21 }, "Enter a whole number from 1 to 20."],
    ["maxActions", { maxActions: 0 }, "Enter a whole number from 1 to 20."],
    ["maxActions", { maxActions: 2.5 }, "Enter a whole number from 1 to 20."],
    ["timeoutSeconds", { timeoutMs: 181_000 }, "Enter a whole number from 1 to 180."],
    ["timeoutSeconds", { timeoutMs: 1_500 }, "Enter a whole number from 1 to 180."],
  ] as const)("refuses %s %o", (budget, over, message) => {
    expect(agentBudgetGap(step(over), budget)).toBe(message);
  });

  it("accepts the limits and the defaults", () => {
    expect(agentBudgetGap(step({ maxActions: 20 }), "maxActions")).toBeNull();
    expect(agentBudgetGap(step({ timeoutMs: 180_000 }), "timeoutSeconds")).toBeNull();
    expect(agentBudgetGap(step(), "maxActions")).toBeNull();
  });
});

describe("agentStepGap", () => {
  it("needs an instruction", () => {
    expect(agentStepGap(step({ instruction: "  " }))).toBe(
      "Write what the agent should do in the agent step.",
    );
  });

  it("names the budget that can't be saved", () => {
    expect(agentStepGap(step({ maxActions: 30 }))).toBe(
      "Set the agent step's max actions to a whole number from 1 to 20.",
    );
    expect(agentStepGap(step({ timeoutMs: 200_000 }))).toBe(
      "Set the agent step's time limit to a whole number of seconds from 1 to 180.",
    );
  });

  it("refuses an instruction over the limit", () => {
    expect(agentStepGap(step({ instruction: "x".repeat(2001) }))).toMatch(
      /2000 characters or fewer/,
    );
  });

  it("passes a complete step", () => {
    expect(
      agentStepGap(step({ maxActions: 5, timeoutMs: 30_000, canApprove: true })),
    ).toBeNull();
  });
});
