import { describe, it, expect, vi } from "vitest";
import type { TestStep } from "@/shared/steps";
import {
  createStepExecutionState,
  executeSteps,
  type StepEngineOutcome,
  type StepExecutorHandlers,
} from "../step-executor";
import {
  bucketStepToolCallsByPrompt,
  buildStepCheckResults,
  buildStepResultRecords,
  buildStepScriptedCheckFailures,
} from "../step-verdict-adapters";
import { evalV2IterationHasEvaluatorError } from "@mcpjam/sdk/contract";
import { evaluatePredicates } from "@mcpjam/sdk/predicates";
import { buildHostedScoreContract } from "../score-rows.js";

describe("buildStepResultRecords", () => {
  const steps: TestStep[] = [
    { id: "p0", kind: "prompt", prompt: "show redbull" },
    { id: "a0", kind: "assert", assertion: { type: "toolCalledWith" } } as any,
    {
      id: "i0",
      kind: "interact",
      toolName: "store",
      action: { type: "click" },
    } as any,
    { id: "a1", kind: "assert", assertion: { type: "toolCalledWith" } } as any,
  ];

  it("emits one stepId-keyed row per authored step, covering every kind", () => {
    const state = {
      assertionResults: [
        { stepId: "a0", stepIndex: 1, passed: true, reason: "called search" },
      ],
      interactionFailures: [
        { stepId: "i0", stepIndex: 2, toolName: "store", reason: "locator timeout" },
      ],
      skippedSteps: [
        { stepId: "a1", stepIndex: 3, kind: "assert", reason: "halted at step 2" },
      ],
    };
    expect(buildStepResultRecords(state, steps)).toEqual([
      { stepId: "p0", stepIndex: 0, kind: "prompt", status: "ok" },
      { stepId: "a0", stepIndex: 1, kind: "assert", status: "ok", reason: "called search" },
      { stepId: "i0", stepIndex: 2, kind: "interact", status: "fail", reason: "locator timeout" },
      { stepId: "a1", stepIndex: 3, kind: "assert", status: "skipped", reason: "halted at step 2" },
    ]);
  });

  it("marks an assert with no recorded result as pending (not a false pass)", () => {
    const state = {
      assertionResults: [],
      interactionFailures: [],
      skippedSteps: [],
    };
    const out = buildStepResultRecords(state, steps);
    expect(out.find((r) => r.stepId === "a0")?.status).toBe("pending");
    // prompt + interact (no failure) default to ok.
    expect(out.find((r) => r.stepId === "p0")?.status).toBe("ok");
    expect(out.find((r) => r.stepId === "i0")?.status).toBe("ok");
  });

  it("explains a replayed denial in the step result", () => {
    const results = buildStepResultRecords({
      assertionResults: [], interactionFailures: [], skippedSteps: [],
    }, [{
      id: "discard", kind: "toolCall", serverName: "forms", toolName: "discard",
      arguments: {}, approval: "deny",
    }]);
    expect(results).toEqual([{
      stepId: "discard", stepIndex: 0, kind: "toolCall", status: "ok",
      reason: "The saved approval denied the call.",
    }]);
  });
});

describe("buildStepResultRecords after executeSteps", () => {
  const browser = {
    setActivePromptIndex: vi.fn(),
    setActiveAuthoredStepId: vi.fn(),
    setKeepWidgetsMountedForSteps: vi.fn(),
    replayInteractStep: vi.fn(async () => ({ ok: true })),
    evaluateWidgetAssertion: vi.fn(async () => ({ ok: true })),
    widgetRenderObservations: [],
    drainFollowUps: vi.fn(() => []),
  };
  const answered = async (): Promise<StepEngineOutcome> => ({
    messages: [{ role: "assistant", content: "done" }],
    toolCalls: [],
  });

  async function run(steps: TestStep[], handlers: StepExecutorHandlers) {
    const state = createStepExecutionState();
    await executeSteps({ steps, state, browser, handlers });
    return buildStepResultRecords(state, steps);
  }

  it("marks the only prompt failed with the model error when the model call fails", async () => {
    const records = await run([{ id: "p0", kind: "prompt", prompt: "hi" }], {
      onPrompt: async () => ({
        iterationError: "credit balance too low",
        errorSource: "model",
        errorCode: "provider_error",
      }),
      onToolCall: answered,
    });
    expect(records).toEqual([
      {
        stepId: "p0",
        stepIndex: 0,
        kind: "prompt",
        status: "fail",
        reason: "credit balance too low",
      },
    ]);
  });

  it("marks a failing tool call mid-case failed and skips the steps after it", async () => {
    const steps: TestStep[] = [
      { id: "p0", kind: "prompt", prompt: "open the cart" },
      {
        id: "t1",
        kind: "toolCall",
        serverName: "store",
        toolName: "view-cart",
        arguments: {},
      },
      { id: "p2", kind: "prompt", prompt: "check out" },
    ];
    const records = await run(steps, {
      onPrompt: answered,
      onToolCall: async () => ({
        iterationError: "server not connected",
        setupFailure: true,
      }),
    });
    expect(records.map((r) => [r.stepId, r.status, r.reason])).toEqual([
      ["p0", "ok", undefined],
      ["t1", "fail", "server not connected"],
      ["p2", "skipped", "step 1 errored: server not connected"],
    ]);
  });

  it("marks a saved denial failed when the server does not declare its tool", async () => {
    const steps: TestStep[] = [
      {
        id: "t0",
        kind: "toolCall",
        serverName: "store",
        toolName: "delete-cart",
        arguments: {},
        approval: "deny",
      },
      { id: "p1", kind: "prompt", prompt: "check out" },
    ];
    const reason =
      'Cannot replay a denial for "delete-cart" because the selected server does not declare it.';
    const records = await run(steps, {
      onPrompt: answered,
      onToolCall: answered,
    });
    expect(records.map((r) => [r.stepId, r.status, r.reason])).toEqual([
      ["t0", "fail", reason],
      ["p1", "skipped", reason],
    ]);
  });

  it("marks the step failed when its widget follow-up turn's model call fails", async () => {
    const steps: TestStep[] = [
      { id: "p0", kind: "prompt", prompt: "open the cart" },
      { id: "p1", kind: "prompt", prompt: "check out" },
    ];
    browser.drainFollowUps.mockReturnValueOnce(["add the redbull"] as never);
    const records = await run(steps, {
      onPrompt: answered,
      onToolCall: answered,
      onFollowUp: async () => ({
        iterationError: "provider overloaded",
        errorSource: "model",
      }),
    });
    expect(records.map((r) => [r.stepId, r.status, r.reason])).toEqual([
      ["p0", "fail", "provider overloaded"],
      [
        "p1",
        "skipped",
        "widget follow-up turn errored (step 0): provider overloaded",
      ],
    ]);
  });

  it("leaves every engine step ok when nothing fails", async () => {
    const steps: TestStep[] = [
      { id: "p0", kind: "prompt", prompt: "open the cart" },
      {
        id: "t1",
        kind: "toolCall",
        serverName: "store",
        toolName: "view-cart",
        arguments: {},
      },
    ];
    const records = await run(steps, {
      onPrompt: answered,
      onToolCall: answered,
    });
    expect(records).toEqual([
      { stepId: "p0", stepIndex: 0, kind: "prompt", status: "ok" },
      { stepId: "t1", stepIndex: 1, kind: "toolCall", status: "ok" },
    ]);
  });
});

describe("bucketStepToolCallsByPrompt", () => {
  it("densifies the per-turn bucket to one slot per turn", () => {
    const state = {
      toolCallsByTurn: [
        [{ toolName: "search", arguments: { q: "x" } }],
        // turn 1 had no calls (sparse hole)
        ,
        [{ toolName: "view-cart", arguments: {} }],
      ] as any,
    };
    expect(bucketStepToolCallsByPrompt(state, 3)).toEqual([
      [{ toolName: "search", arguments: { q: "x" } }],
      [],
      [{ toolName: "view-cart", arguments: {} }],
    ]);
  });

  it("pads trailing turns with no calls to empty slots", () => {
    const state = { toolCallsByTurn: [[{ toolName: "a", arguments: {} }]] };
    expect(bucketStepToolCallsByPrompt(state, 3)).toEqual([
      [{ toolName: "a", arguments: {} }],
      [],
      [],
    ]);
  });
});

describe("buildStepCheckResults", () => {
  const steps: TestStep[] = [
    { id: "p0", kind: "prompt", prompt: "one" },
    {
      id: "a0",
      kind: "assert",
      assertion: { type: "responseContains", needle: "ok" },
    },
    { id: "p1", kind: "prompt", prompt: "two" },
    {
      id: "a1",
      kind: "assert",
      assertion: { type: "responseContains", needle: "done" },
    },
  ];

  it("scope-tags transcript-predicate asserts by their turn ordinal", () => {
    const state = {
      assertionResults: [
        {
          stepId: "a0",
          stepIndex: 1,
          passed: true,
          reason: "...",
          predicateResult: {
            predicate: { type: "responseContains", needle: "ok" },
            passed: true,
            reason: "contains ok",
          },
        },
        {
          stepId: "a1",
          stepIndex: 3,
          passed: true,
          reason: "...",
          predicateResult: {
            predicate: { type: "responseContains", needle: "done" },
            passed: true,
            reason: "contains done",
          },
        },
      ],
    } as any;
    const results = buildStepCheckResults(state, steps);
    expect(results).toHaveLength(2);
    expect(results[0]!.scope).toEqual({ kind: "turn", promptIndex: 0 });
    expect(results[1]!.scope).toEqual({ kind: "turn", promptIndex: 1 });
  });

  it("declares a check the failure skipped, so the case's grading config does not change", () => {
    const evaluation = {
      passed: true,
      toolsCalled: [],
      turnCount: 2,
      failedTurnCount: 0,
      expectedToolCalls: [],
      missing: [],
      unexpected: [],
      argumentMismatches: [],
    };
    const first = {
      stepId: "a0",
      stepIndex: 1,
      passed: true,
      reason: "...",
      predicateResult: {
        predicate: { type: "responseContains", needle: "ok" },
        passed: true,
        reason: "contains ok",
      },
    };
    const finished = buildStepCheckResults(
      {
        assertionResults: [
          first,
          {
            stepId: "a1",
            stepIndex: 3,
            passed: true,
            reason: "...",
            predicateResult: {
              predicate: { type: "responseContains", needle: "done" },
              passed: true,
              reason: "contains done",
            },
          },
        ],
        skippedSteps: [],
      } as any,
      steps,
    );
    // The second turn's model call failed: fail-fast skipped the rest.
    const failed = buildStepCheckResults(
      {
        assertionResults: [first],
        skippedSteps: [
          { stepId: "p1", stepIndex: 2, kind: "prompt", reason: "step 2 errored" },
          { stepId: "a1", stepIndex: 3, kind: "assert", reason: "step 2 errored" },
        ],
      } as any,
      steps,
    );

    expect(failed[1]).toMatchObject({
      predicate: { type: "responseContains", needle: "done" },
      passed: false,
      status: "error",
      scope: { kind: "turn", promptIndex: 1 },
    });
    expect(
      buildHostedScoreContract({ predicateResults: failed, evaluation })
        .evaluationConfig.hash,
    ).toBe(
      buildHostedScoreContract({ predicateResults: finished, evaluation })
        .evaluationConfig.hash,
    );
    // Nothing was measured, so the verdict counts an evaluator error.
    expect(
      evalV2IterationHasEvaluatorError({
        ...buildHostedScoreContract({ predicateResults: failed, evaluation }),
      }),
    ).toBe(true);
  });

  it("marks a check skipped after a failed check as not applicable, so the trial stays failed", () => {
    const evaluation = {
      passed: false,
      toolsCalled: [],
      turnCount: 1,
      failedTurnCount: 1,
      expectedToolCalls: [],
      missing: [],
      unexpected: [],
      argumentMismatches: [],
    };
    const result = (needle: string, passed: boolean, stepIndex: number) => ({
      stepId: stepIndex === 1 ? "a0" : "a1",
      stepIndex,
      passed,
      reason: "...",
      predicateResult: {
        predicate: { type: "responseContains", needle },
        passed,
        reason: passed ? "contains" : "missing",
      },
    });
    const finished = buildStepCheckResults(
      { assertionResults: [result("ok", true, 1), result("done", true, 3)], skippedSteps: [] } as any,
      steps,
    );
    // The first check failed: fail-fast skipped the second turn and its check.
    const failed = buildStepCheckResults(
      {
        assertionResults: [result("ok", false, 1)],
        interactionFailures: [],
        skippedSteps: [
          { stepId: "p1", stepIndex: 2, kind: "prompt", reason: "assert failed (step 1)" },
          { stepId: "a1", stepIndex: 3, kind: "assert", reason: "assert failed (step 1)" },
        ],
      } as any,
      steps,
    );

    expect(failed[1]).toMatchObject({
      predicate: { type: "responseContains", needle: "done" },
      status: "not_applicable",
      scope: { kind: "turn", promptIndex: 1 },
    });
    const contract = buildHostedScoreContract({ predicateResults: failed, evaluation });
    expect(contract.evaluationConfig.hash).toBe(
      buildHostedScoreContract({ predicateResults: finished, evaluation }).evaluationConfig.hash,
    );
    expect(evalV2IterationHasEvaluatorError({ ...contract })).toBe(false);
  });

  it("keeps skipped checks unresolved after a receipt error", () => {
    const predicate = { type: "toolCalled" as const, toolName: "search" };
    const reason = "Missing receipts";
    const rows = buildStepCheckResults(
      {
        assertionResults: [{
          stepId: "a0", stepIndex: 0, passed: false, reason,
          predicateResult: { predicate, passed: false, reason, status: "error" },
        }],
        skippedSteps: [{ stepId: "a1", stepIndex: 1, kind: "assert", reason }],
      },
      [
        { id: "a0", kind: "assert", assertion: predicate },
        { id: "a1", kind: "assert", assertion: predicate },
      ],
    );
    expect(rows.map((row) => row.status)).toEqual(["error", "error"]);
  });

  it("hides a skipped toolCalledWith check's sensitive values as an evaluated one does, so both declare one scorer", () => {
    const check = {
      type: "toolCalledWith" as const,
      toolName: "search",
      args: { args: { query: "redbull", apiToken: "tok-live-1234", tokenCount: 20 } },
    };
    const toolSteps: TestStep[] = [
      { id: "p0", kind: "prompt", prompt: "one" },
      { id: "a0", kind: "assert", assertion: { type: "responseContains", needle: "ok" } },
      { id: "p1", kind: "prompt", prompt: "two" },
      { id: "a1", kind: "assert", assertion: check },
    ];
    const evaluation = {
      passed: true,
      toolsCalled: [],
      turnCount: 2,
      failedTurnCount: 0,
      expectedToolCalls: [],
      missing: [],
      unexpected: [],
      argumentMismatches: [],
    };
    const first = {
      stepId: "a0",
      stepIndex: 1,
      passed: true,
      reason: "...",
      predicateResult: {
        predicate: { type: "responseContains", needle: "ok" },
        passed: true,
        reason: "contains ok",
      },
    };
    // The evaluator's own row for the check, from a trial that reached it.
    const [evaluated] = evaluatePredicates(
      {
        toolCalls: [
          { toolName: "search", arguments: { query: "redbull", apiToken: "tok-live-1234", tokenCount: 20 } },
        ],
      },
      [check],
    );
    const finished = buildStepCheckResults(
      {
        assertionResults: [
          first,
          { stepId: "a1", stepIndex: 3, passed: true, reason: "...", predicateResult: evaluated },
        ],
        skippedSteps: [],
      } as any,
      toolSteps,
    );
    // Another trial's second turn errored: fail-fast skipped the check.
    const failed = buildStepCheckResults(
      {
        assertionResults: [first],
        skippedSteps: [
          { stepId: "p1", stepIndex: 2, kind: "prompt", reason: "step 2 errored" },
          { stepId: "a1", stepIndex: 3, kind: "assert", reason: "step 2 errored" },
        ],
      } as any,
      toolSteps,
    );

    expect(failed[1]!.predicate).toEqual(finished[1]!.predicate);
    expect(JSON.stringify(failed)).not.toContain("tok-live-1234");
    expect(JSON.stringify(failed)).not.toMatch(/"apiToken":"tok-|"tokenCount":20/);
    expect(
      buildHostedScoreContract({ predicateResults: failed, evaluation })
        .evaluationConfig.hash,
    ).toBe(
      buildHostedScoreContract({ predicateResults: finished, evaluation })
        .evaluationConfig.hash,
    );
  });

  it("excludes widget DOM-assert results (no predicateResult)", () => {
    const state = {
      assertionResults: [
        // A widget DOM assert — gate-only, no predicateResult.
        { stepId: "w0", stepIndex: 1, passed: false, reason: "not visible" },
      ],
    } as any;
    expect(buildStepCheckResults(state, steps)).toEqual([]);
  });
});

describe("buildStepScriptedCheckFailures (§2)", () => {
  it("folds failed interacts + failed widget DOM asserts; excludes transcript asserts + passes", () => {
    const state = {
      interactionFailures: [
        { stepId: "i0", stepIndex: 1, toolName: "search-products", reason: "no widget" },
      ],
      assertionResults: [
        // Failed widget DOM assert (no predicateResult) → included.
        { stepId: "w0", stepIndex: 2, passed: false, reason: "text not visible" },
        // Failed transcript-predicate assert → EXCLUDED (already gates via predicates).
        {
          stepId: "a0",
          stepIndex: 3,
          passed: false,
          reason: "tool not called",
          predicateResult: { predicate: { type: "toolNeverCalled", toolName: "x" }, passed: false, reason: "..." },
        },
        // Passed widget DOM assert → excluded.
        { stepId: "w1", stepIndex: 4, passed: true, reason: "ok" },
      ],
    } as any;
    expect(buildStepScriptedCheckFailures(state)).toEqual([
      { toolName: "search-products", reason: "no widget" },
      { toolName: "widget-assertion", reason: "text not visible" },
    ]);
  });

  it("is empty when nothing failed", () => {
    expect(
      buildStepScriptedCheckFailures({
        interactionFailures: [],
        assertionResults: [{ stepId: "a", stepIndex: 0, passed: true, reason: "ok" }],
      } as any),
    ).toEqual([]);
  });
});
