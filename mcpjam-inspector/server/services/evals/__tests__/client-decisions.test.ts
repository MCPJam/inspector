import { tool, type ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Predicate } from "@/shared/eval-matching";
import type { TestStep } from "@/shared/steps";

vi.mock("../../../utils/shared-client-rollout", () => ({
  sharedInterfaceEnabled: vi.fn(async () => true),
  sharedInterfaceAppsEnabled: vi.fn(async () => false),
}));

import { sharedInterfaceEnabled } from "../../../utils/shared-client-rollout";
import { buildEvalIterationVerdict } from "../iteration-verdict";
import {
  createInputAnswerResolver,
  withInputAnswerResolverScope,
  withToolCallScope,
} from "../input-answers";
import { buildIterationFinishParams } from "../finalize-iteration";
import { bindEvalModelToolApprovals } from "../model-tool-approvals";
import { createClientDecisionLog } from "../client-decisions";
import { recordingOutcome, statusAfterRecording } from "../recording-outcome";
import { executeStepsWithClientControls } from "../shared-client-eval";
import { createStepExecutionState } from "../step-executor";
import { buildStepResultRecords } from "../step-verdict-adapters";
import type { RunnerBrowserInteractionStep } from "@/shared/eval-trace";

/**
 * The decisions channel end to end through the runner's seam: a prompt whose
 * model calls `book_flight` twice. The case's rule approves one call; the
 * server asks two questions in it, and the case saved a reply for one.
 */
const resolver = createInputAnswerResolver({
  answers: [{ server: "flights", tool: "book_flight", message: "Which city", action: "accept", content: { city: "Lima" } }],
});
resolver.useServerNames({ "srv-1": "flights" });

function bookFlight(): ToolSet {
  return {
    book_flight: Object.assign(tool({
      inputSchema: z.object({ to: z.string() }),
      execute: () => withToolCallScope({ tool: "book_flight", serverId: "srv-1" }, async () => {
        for (const message of ["Which city?", "Seat preference?"]) {
          await resolver.elicitationCallback({ requestId: message, message, schema: {}, serverId: "srv-1" });
        }
        return "booked";
      }),
    }), { _serverId: "srv-1" }),
  };
}

const browser = {
  startWorkspace: vi.fn(async () => undefined),
  performClientAction: vi.fn(async () => undefined),
  setActivePromptIndex: vi.fn(),
  setActiveAuthoredStepId: vi.fn(),
  setKeepWidgetsMountedForSteps: vi.fn(),
  replayInteractStep: vi.fn(async () => ({ ok: true })),
  evaluateWidgetAssertion: vi.fn(async () => ({ ok: true })),
  widgetRenderObservations: [],
  drainFollowUps: vi.fn(() => []),
};

async function runIteration(options: { harness?: boolean; steps?: TestStep[]; toolApprovals?: unknown } = {}) {
  const steps: TestStep[] = options.steps ?? [{ id: "p1", kind: "prompt", prompt: "Book me a flight" }];
  const state = createStepExecutionState();
  const result = await withInputAnswerResolverScope(resolver, () => executeStepsWithClientControls({
    steps,
    state,
    browser,
    handlers: {
      onPrompt: async () => {
        const execute = bindEvalModelToolApprovals(bookFlight(), 0).book_flight.execute!;
        await execute({ to: "LIM" }, { toolCallId: "c1", messages: [], context: {} });
        await execute({ to: "LIM" }, { toolCallId: "c2", messages: [], context: {} });
        return { messages: [{ role: "assistant", content: "Booked." }], toolCalls: [] };
      },
      onToolCall: async () => ({}),
    },
  }, browser as never, {
    bearer: "Bearer test",
    eligible: options.harness !== true,
    hasSavedAnswers: true,
    host: undefined,
    servers: [{ id: "srv-1", name: "flights" }],
    toolApprovals: options.toolApprovals ?? [{ server: "flights", tool: "book_flight", action: "approve", times: 1 }],
    requireToolApproval: true,
  }));
  return { state, result };
}

function grade(clientDecisions: Parameters<typeof buildEvalIterationVerdict>[0]["clientDecisions"], predicates: Predicate[]) {
  return buildEvalIterationVerdict({
    promptTurns: [{ id: "p1", prompt: "Book me a flight", expectedToolCalls: [] }],
    toolsCalledByPrompt: [[]],
    isNegativeTest: false,
    matchOptions: {},
    turnCheckResults: [],
    effectivePredicates: predicates,
    trace: { messages: [{ role: "assistant", content: "Booked." }] },
    usage: undefined,
    renderObservations: undefined,
    iterationError: undefined,
    failOnToolError: false,
    pinnedToolErrors: [],
    scriptedCheckFailures: [],
    clientDecisions,
  }).predicateResults.map((r) => [r.predicate.type, r.passed, r.reason]);
}

describe("the decisions channel", () => {
  it("records each question and approval in order, marking what the case didn't cover", async () => {
    const { state } = await runIteration();
    expect(state.clientDecisionLog?.decisions).toEqual([
      { kind: "approval", server: "flights", tool: "book_flight", outcome: "approved" },
      { kind: "question", server: "flights", tool: "book_flight", message: "Which city?", outcome: "accepted", content: { city: "Lima" } },
      { kind: "question", server: "flights", tool: "book_flight", message: "Seat preference?", outcome: "declined", offRecording: true },
      // Past the rule's cap of one.
      { kind: "approval", server: "flights", tool: "book_flight", outcome: "denied", offRecording: true },
    ]);
  });

  it("keeps each question with the turn it came in, for the iteration's evidence", async () => {
    const { state } = await runIteration({
      steps: [
        { id: "call", kind: "toolCall", toolName: "lookup", arguments: {} },
        { id: "p1", kind: "prompt", prompt: "Book me a flight" },
      ],
    });
    expect(state.clientDecisionLog?.questions.map(({ promptIndex, exchange }) => [promptIndex, exchange.message, exchange.action])).toEqual([
      [1, "Which city?", "accept"],
      [1, "Seat preference?", "decline"],
    ]);
  });

  it("doesn't mark a question the running agent step answered as leaving the recording", () => {
    const log = createClientDecisionLog();
    const asked = { kind: "question" as const, server: "flights", message: "Seat?", mode: "form" as const };
    log.question({ ...asked, action: "accept", byAgent: true, content: { seat: "1A" } }, 5);
    log.question({ ...asked, action: "decline" }, 5);
    expect(log.decisions.map((decision) => decision.offRecording ?? false)).toEqual([false, true]);
  });

  it("passes and fails serverAsked and approvalDecided on the run's own record", async () => {
    const { state } = await runIteration();
    expect(grade(state.clientDecisionLog?.decisions, [
      { type: "serverAsked", server: "flights", messageContains: "Which city" },
      { type: "approvalDecided", toolName: "book_flight", decision: "approved" },
      { type: "serverAsked", messageContains: "passport" },
      { type: "approvalDecided", toolName: "book_flight", decision: "approved", minCount: 2 },
    ])).toEqual([
      ["serverAsked", true, 'asked 1 question containing "Which city" from flights'],
      ["approvalDecided", true, "1 call to book_flight approved"],
      ["serverAsked", false, 'asked 0 questions containing "passport"; expected at least 1'],
      ["approvalDecided", false, "1 call to book_flight approved; expected at least 2"],
    ]);
  });

  it("counts a question toward serverAsked only when it was answered as the check says", async () => {
    const { state } = await runIteration();
    const asked = { type: "serverAsked", server: "flights", messageContains: "Which city" } as const;
    expect(grade(state.clientDecisionLog?.decisions, [
      { ...asked, answer: { action: "accept", fields: { city: "Lima" } } },
      { ...asked, answer: { action: "accept", fields: { city: "Cusco" } } },
      { ...asked, answer: { action: "decline" } },
    ])).toEqual([
      ["serverAsked", true, 'asked 1 question containing "Which city" from flights; 1 answered accept with city = "Lima"'],
      ["serverAsked", false, 'asked 1 question containing "Which city" from flights; 0 answered accept with city = "Cusco"; expected at least 1'],
      ["serverAsked", false, 'asked 1 question containing "Which city" from flights; 0 answered decline; expected at least 1'],
    ]);
  });

  it("grades an assert step against the decisions made so far", async () => {
    const { state } = await runIteration({
      steps: [
        { id: "p1", kind: "prompt", prompt: "Book me a flight" },
        { id: "a1", kind: "assert", assertion: { type: "approvalDecided", toolName: "book_flight", decision: "denied" } },
      ],
    });
    expect(state.assertionResults).toMatchObject([{ stepId: "a1", passed: true }]);
  });

  it("lets an agent step that can approve decide a call in a case with no rules", async () => {
    browser.performClientAction.mockClear();
    const execute = vi.fn(async () => "held");
    const holdSeat: ToolSet = {
      hold_seat: Object.assign(tool({ inputSchema: z.object({ seat: z.string() }), execute }), { _serverId: "srv-1" }),
    };
    const replies = ['{"action":"click","target":1}', '{"action":"approve"}', '{"action":"finish","summary":""}'];
    const state = createStepExecutionState();
    await executeStepsWithClientControls({
      steps: [{ id: "g1", kind: "agent", instruction: "Hold seat 1A", canApprove: true }],
      state,
      browser: {
        ...browser,
        listAppControls: vi.fn(async () => [{ toolCallId: "tc-1", role: "button", name: "Hold 1A" }]),
        readAppText: vi.fn(async () => ""),
        // The app's click makes a call that needs approval.
        clickPersonaAppControl: vi.fn(async () => {
          await bindEvalModelToolApprovals(holdSeat, 0).hold_seat.execute!({ seat: "1A" }, { toolCallId: "c1", messages: [], context: {} });
          return { ok: true };
        }),
        typeInAppControl: vi.fn(async () => ({ ok: true })),
        protectSecrets: vi.fn(),
        scrubSecrets: (text: string) => text,
        runAppToolCallsIn: vi.fn(),
      },
      handlers: {
        onPrompt: async () => ({}),
        onToolCall: async () => ({}),
        onAgentModel: async () => ({ text: replies.shift() ?? '{"action":"give_up","reason":"no replies"}' }),
      },
    }, browser as never, {
      bearer: "Bearer test",
      eligible: true,
      hasSavedAnswers: false,
      host: undefined,
      servers: [{ id: "srv-1", name: "flights" }],
      requireToolApproval: true,
    });

    expect(execute).toHaveBeenCalledOnce();
    expect(browser.performClientAction).toHaveBeenCalledWith(
      expect.objectContaining({ control: expect.objectContaining({ kind: "approval", toolName: "hold_seat" }), expected: true }),
      undefined,
    );
    expect(state.clientDecisionLog?.decisions).toEqual([
      { kind: "approval", server: "flights", tool: "hold_seat", outcome: "approved" },
    ]);
  });

  it("still applies the case's rules where the workspace is outside the shared interface rollout", async () => {
    vi.mocked(sharedInterfaceEnabled).mockResolvedValueOnce(false);
    browser.startWorkspace.mockClear();
    browser.performClientAction.mockClear();
    const { state } = await runIteration({
      toolApprovals: [{ server: "flights", tool: "book_flight", action: "deny" }],
    });
    // The deny rule kept both calls from running, so the server never asked.
    expect(state.clientDecisionLog?.decisions).toEqual([
      { kind: "approval", server: "flights", tool: "book_flight", outcome: "denied" },
      { kind: "approval", server: "flights", tool: "book_flight", outcome: "denied" },
    ]);
    // There is no client workspace to show a card in.
    expect(browser.startWorkspace).not.toHaveBeenCalled();
    expect(browser.performClientAction).not.toHaveBeenCalled();
  });

  it("is absent on a harness host, which answers through its own proxy, so the checks fail closed", async () => {
    const { state } = await runIteration({ harness: true });
    expect(state.clientDecisionLog?.decisions).toBeUndefined();
    expect(grade(state.clientDecisionLog?.decisions, [{ type: "serverAsked", messageContains: "Which city" }]))
      .toEqual([["serverAsked", false, "this run recorded no client decisions to check"]]);
  });
});

/** What the runner writes for the iteration, from its verdict and the person's side. */
function finish(passed: boolean, recording: ReturnType<typeof recordingOutcome>) {
  return buildIterationFinishParams({
    iterationId: "iter1",
    passed,
    evaluation: { toolsCalled: [], turnCount: 1, failedTurnCount: 0, missing: [], unexpected: [], argumentMismatches: [] },
    usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    messages: [{ role: "user", content: "Book me a flight" }],
    status: "completed",
    recording,
    startedAt: 0,
    iterationMetadataBase: {},
  });
}

const click = (over: Partial<RunnerBrowserInteractionStep>): RunnerBrowserInteractionStep => ({
  toolCallId: "app",
  stepIndex: 0,
  promptIndex: 0,
  action: "left_click",
  source: "scripted",
  ok: true,
  elapsedMs: 40,
  ts: 0,
  ...over,
});

describe("the iteration's outcome", () => {
  it("marks the step where the run left its recording, and a failure after it ends left_recording", async () => {
    const { state } = await runIteration();
    const [prompt] = buildStepResultRecords(state, [{ id: "p1", kind: "prompt", prompt: "Book me a flight" }]);
    expect(prompt?.offRecording).toEqual([
      {
        kind: "question",
        server: "flights",
        tool: "book_flight",
        message: "Seat preference?",
        reason: "No saved reply fits this question, so the run declined it.",
      },
      {
        kind: "approval",
        server: "flights",
        tool: "book_flight",
        reason: "This call went past its approval rule's limit, so the run denied it.",
      },
    ]);
    const recording = recordingOutcome({
      log: state.clientDecisionLog,
      interactionFailures: state.interactionFailures,
      browserInteractionSteps: [],
    });
    expect(finish(false, recording).status).toBe("left_recording");
    // A pass keeps its marks on the step and stays completed.
    expect(finish(true, recording).status).toBe("completed");
  });

  it("keeps a click target that never appeared a failure, and leaves other lifecycles alone", async () => {
    browser.replayInteractStep.mockResolvedValueOnce({ ok: false, reason: 'no mounted widget for tool "seat_map"' } as never);
    const { state } = await runIteration({
      steps: [
        { id: "p1", kind: "prompt", prompt: "Book me a flight" },
        { id: "i1", kind: "interact", toolName: "seat_map", action: { kind: "click", target: { text: "12A" } } },
      ],
    });
    const recording = recordingOutcome({
      log: state.clientDecisionLog,
      interactionFailures: state.interactionFailures,
      browserInteractionSteps: [],
    });
    expect(recording?.offRecording).toBe(2);
    expect(finish(false, recording).status).toBe("completed");
    expect(statusAfterRecording("setup_failed", false, { ...recording!, interactFailed: false })).toBe("setup_failed");
  });

  it("counts the effort the trace shows and sends it with the result", async () => {
    const { state } = await runIteration();
    const log = state.clientDecisionLog!;
    const recording = recordingOutcome({
      log,
      interactionFailures: state.interactionFailures,
      browserInteractionSteps: [
        click({}),
        click({ action: "screenshot" }),
        click({ ok: false }),
        click({ source: "computer_use" }),
      ],
    });
    const decided = log.details.reduce((sum, detail) => sum + detail.ms, 0);
    expect(recording?.effort).toEqual({ questions: 2, approvals: 2, clicks: 1, decisionMs: decided + 40 });
    expect(finish(true, recording).effort).toEqual(recording?.effort);
    // A harness host records no channel, so it reports no effort either.
    const harness = await runIteration({ harness: true });
    expect(recordingOutcome({
      log: harness.state.clientDecisionLog,
      interactionFailures: [],
      browserInteractionSteps: [click({})],
    })).toBeUndefined();
  });
});
