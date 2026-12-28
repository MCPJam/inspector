import { describe, expect, it } from "vitest";
import type { ToolApproval } from "@mcpjam/sdk/contract";
import { FINAL_MESSAGE_PREDICATE_KINDS } from "@mcpjam/sdk/predicates";
import type { Predicate } from "@/shared/eval-matching";
import {
  countModelSteps,
  stepsToPromptTurns,
  turnsNeedModel,
  type TestStep,
} from "@/shared/steps";
import {
  assertFrozenRunnable,
  freezeEvalCase,
  FROZEN_RUN_AGENT_STEP_REFUSAL,
  FROZEN_RUN_NOTHING_TO_REPLAY_REFUSAL,
  FrozenRunRefusalError,
  frozenSkippedStepResults,
} from "../frozen-run";

const APPROVING_HOST = { requireToolApproval: true };

function booking(id = "p1"): TestStep {
  return {
    id,
    kind: "prompt",
    prompt: "Book the cheapest flight to Lima",
    recordedToolCalls: [
      { serverName: "Flights", toolName: "list_flights", arguments: { to: "LIM" } },
      { serverName: "Flights", toolName: "book_flight", arguments: { flight: "LA2045", seat: "12A" } },
    ],
  };
}

function freeze(
  steps: TestStep[],
  options: { toolApprovals?: ToolApproval[]; successPredicates?: Predicate[] } = {},
  hostConfig: Record<string, unknown> | null = APPROVING_HOST,
) {
  return freezeEvalCase({ title: "Case", ...options }, steps, hostConfig);
}

describe("freezeEvalCase", () => {
  it("replaces a prompt with its recorded calls, in order, under the prompt's id", () => {
    const frozen = freeze([booking()], {
      toolApprovals: [{ tool: "list_flights", action: "approve" }, { tool: "book_flight", action: "approve" }],
    });
    expect(frozen.steps).toEqual([
      { id: "p1", kind: "toolCall", serverName: "Flights", toolName: "list_flights", arguments: { to: "LIM" }, approval: "approve" },
      { id: "p1", kind: "toolCall", serverName: "Flights", toolName: "book_flight", arguments: { flight: "LA2045", seat: "12A" }, approval: "approve" },
    ]);
    expect(frozen.frozenRun).toEqual({ skippedSteps: [], skippedChecks: [], hasPromptSteps: true });
  });

  it("leaves nothing that needs the model", () => {
    const frozen = freeze([
      booking(),
      { id: "a1", kind: "assert", assertion: { type: "toolCalledWith", toolName: "book_flight", args: { args: { flight: "LA2045" } } } },
      { id: "p2", kind: "prompt", prompt: "Thanks", recordedToolCalls: [] },
      { id: "i1", kind: "interact", toolName: "book_flight", action: { kind: "click", target: { text: "Confirm" } } },
    ]);
    expect(countModelSteps(frozen.steps)).toBe(0);
    expect(turnsNeedModel({ promptTurns: stepsToPromptTurns(frozen.steps) })).toBe(false);
    expect(frozen.steps.map((step) => step.id)).toEqual(["p1", "p1", "a1", "i1"]);
  });

  it("decides each call from the case's rules: first fit, then the cap, then deny", () => {
    const frozen = freeze(
      [
        booking(),
        {
          id: "p2",
          kind: "prompt",
          prompt: "Book it again",
          recordedToolCalls: [
            { serverName: "Flights", toolName: "book_flight", arguments: { flight: "LA2045", seat: "12B" } },
            { serverName: "Hotels", toolName: "book_flight", arguments: { flight: "LA2045" } },
          ],
        },
      ],
      {
        toolApprovals: [
          { server: "Flights", tool: "book_flight", arguments: { flight: "LA2045" }, action: "approve", times: 1 },
          { tool: "list_flights", action: "deny" },
        ],
      },
    );
    expect(frozen.steps.map((step) => step.kind === "toolCall" && step.approval)).toEqual([
      "deny", // a deny rule
      "approve", // fits the approve rule
      "deny", // the approve rule is past its `times`
      "deny", // no rule fits a call on another server
    ]);
  });

  it("denies every call when the client asks and the case has no rules", () => {
    const frozen = freeze([booking()]);
    expect(frozen.steps.map((step) => step.kind === "toolCall" && step.approval)).toEqual(["deny", "deny"]);
  });

  it("asks only for a tool a rule names when the run's client doesn't ask, as a live run does", () => {
    const frozen = freeze([booking()], { toolApprovals: [{ tool: "book_flight", action: "deny" }] }, {});
    expect(frozen.steps.map((step) => step.kind === "toolCall" && step.approval)).toEqual([undefined, "deny"]);
    const elsewhere = freeze([booking()], { toolApprovals: [{ tool: "book_flight", server: "Other", action: "deny" }] }, {});
    expect(elsewhere.steps.every((step) => step.kind === "toolCall" && step.approval === undefined)).toBe(true);
  });

  it("takes the case's host override over the run's host", () => {
    const frozen = freezeEvalCase(
      { hostConfigOverride: { requireToolApproval: false } },
      [booking()],
      APPROVING_HOST,
    );
    expect(frozen.steps.some((step) => step.kind === "toolCall" && step.approval)).toBe(false);
  });

  it("skips every check on the model's reply, and the agent-path checks, with reasons", () => {
    const textChecks = FINAL_MESSAGE_PREDICATE_KINDS.map((type, index): TestStep => ({
      id: `t${index}`,
      kind: "assert",
      assertion: { type } as Predicate,
    }));
    const frozen = freeze([
      booking(),
      ...textChecks,
      { id: "f1", kind: "assert", assertion: { type: "firstToolWas", toolName: "list_flights" } },
      { id: "n1", kind: "assert", assertion: { type: "noToolErrors" } },
      { id: "w1", kind: "assert", assertion: { kind: "textVisible", toolName: "book_flight", text: "Booked" } },
    ]);
    expect(frozen.steps.map((step) => step.id)).toEqual(["p1", "p1", "n1", "w1"]);
    expect(frozen.frozenRun.skippedSteps).toEqual([
      ...textChecks.map((step, index) => ({
        stepId: step.id,
        stepIndex: index + 1,
        kind: "assert",
        reason: "A frozen run has no model reply to check.",
      })),
      {
        stepId: "f1",
        stepIndex: textChecks.length + 1,
        kind: "assert",
        reason: "A frozen run replays the recorded calls, so it can't check which tools the model chose.",
      },
    ]);
    expect(frozenSkippedStepResults(frozen)[0]).toMatchObject({ stepId: "t0", status: "skipped" });
  });

  it("drops the same checks from the case-level gate and reports them", () => {
    const frozen = freeze([booking()], {
      successPredicates: [
        { type: "responseContains", needle: "Lima" },
        { type: "toolCalledAtLeastOnce", toolName: "book_flight" },
        { type: "noToolErrors" },
      ],
    });
    expect(frozen.successPredicates).toEqual([{ type: "noToolErrors" }]);
    expect(frozen.frozenRun.skippedChecks.map((check) => check.type)).toEqual([
      "responseContains",
      "toolCalledAtLeastOnce",
    ]);
  });

  it("notes a prompt with no recorded calls instead of failing", () => {
    const frozen = freeze([{ id: "p0", kind: "prompt", prompt: "Hi" }, booking()]);
    expect(frozen.frozenRun.refusal).toBeUndefined();
    expect(frozen.frozenRun.skippedSteps).toEqual([
      {
        stepId: "p0",
        stepIndex: 0,
        kind: "prompt",
        reason: "This prompt has no recorded tool calls, so a frozen run had nothing to replay for it.",
      },
    ]);
  });

  it("refuses a case with an agent step before it starts", () => {
    const frozen = freeze([booking(), { id: "g1", kind: "agent", instruction: "Pick the cheapest flight" }]);
    expect(frozen.frozenRun.refusal).toBe(FROZEN_RUN_AGENT_STEP_REFUSAL);
    expect(() => assertFrozenRunnable(frozen)).toThrow(FrozenRunRefusalError);
    expect(() => assertFrozenRunnable(frozen)).toThrow(
      "A frozen run can't carry out agent steps. Run it live.",
    );
  });

  it("refuses a case with nothing recorded to replay", () => {
    const frozen = freeze([{ id: "p0", kind: "prompt", prompt: "Hi" }]);
    expect(frozen.frozenRun.refusal).toBe(FROZEN_RUN_NOTHING_TO_REPLAY_REFUSAL);
  });

  it("refuses a case whose approval rules aren't valid, as a live run fails it", () => {
    const frozen = freezeEvalCase(
      { title: "Case", toolApprovals: [{ serverId: "s1", tool: "book_flight", arguments: {}, action: "approve" }] },
      [booking()],
      APPROVING_HOST,
    );
    expect(frozen.frozenRun.refusal).toMatch(/tool approval rules aren't valid/);
  });

  it("notes whether the case had prompt steps, which a live run has no default render check for", () => {
    const call: TestStep = { id: "c1", kind: "toolCall", serverName: "Flights", toolName: "list_flights", arguments: {} };
    expect(freeze([booking()]).frozenRun.hasPromptSteps).toBe(true);
    expect(freeze([call, booking("p2")]).frozenRun.hasPromptSteps).toBe(true);
    expect(freeze([call]).frozenRun.hasPromptSteps).toBe(false);
  });

  it("keeps a case's own toolCall steps, so a model-free case still runs", () => {
    const call: TestStep = { id: "c1", kind: "toolCall", serverName: "Flights", toolName: "list_flights", arguments: {} };
    const frozen = freeze([call]);
    expect(frozen.steps).toEqual([call]);
    expect(() => assertFrozenRunnable(frozen)).not.toThrow();
  });
});
