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
import { bindEvalModelToolApprovals } from "../model-tool-approvals";
import { executeStepsWithClientControls } from "../shared-client-eval";
import { createStepExecutionState } from "../step-executor";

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
        await execute({ to: "LIM" }, { toolCallId: "c1", messages: [] });
        await execute({ to: "LIM" }, { toolCallId: "c2", messages: [] });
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
    expect(state.clientDecisions).toEqual([
      { kind: "approval", server: "flights", tool: "book_flight", outcome: "approved" },
      { kind: "question", server: "flights", tool: "book_flight", message: "Which city?", outcome: "accepted" },
      { kind: "question", server: "flights", tool: "book_flight", message: "Seat preference?", outcome: "declined", offRecording: true },
      // Past the rule's cap of one.
      { kind: "approval", server: "flights", tool: "book_flight", outcome: "denied", offRecording: true },
    ]);
  });

  it("passes and fails serverAsked and approvalDecided on the run's own record", async () => {
    const { state } = await runIteration();
    expect(grade(state.clientDecisions, [
      { type: "serverAsked", server: "flights", messageContains: "Which city" },
      { type: "approvalDecided", toolName: "book_flight", decision: "approved" },
      { type: "serverAsked", messageContains: "passport" },
      { type: "approvalDecided", toolName: "book_flight", decision: "approved", minCount: 2 },
    ])).toEqual([
      ["serverAsked", true, 'asked 1 question containing "Which city" from flights'],
      ["approvalDecided", true, "1 call to book_flight approved"],
      ["serverAsked", false, 'asked 0 question containing "passport"; expected at least 1'],
      ["approvalDecided", false, "1 call to book_flight approved; expected at least 2"],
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

  it("still applies the case's rules where the workspace is outside the shared interface rollout", async () => {
    vi.mocked(sharedInterfaceEnabled).mockResolvedValueOnce(false);
    browser.startWorkspace.mockClear();
    browser.performClientAction.mockClear();
    const { state } = await runIteration({
      toolApprovals: [{ server: "flights", tool: "book_flight", action: "deny" }],
    });
    // The deny rule kept both calls from running, so the server never asked.
    expect(state.clientDecisions).toEqual([
      { kind: "approval", server: "flights", tool: "book_flight", outcome: "denied" },
      { kind: "approval", server: "flights", tool: "book_flight", outcome: "denied" },
    ]);
    // There is no client workspace to show a card in.
    expect(browser.startWorkspace).not.toHaveBeenCalled();
    expect(browser.performClientAction).not.toHaveBeenCalled();
  });

  it("is absent on a harness host, which answers through its own proxy, so the checks fail closed", async () => {
    const { state } = await runIteration({ harness: true });
    expect(state.clientDecisions).toBeUndefined();
    expect(grade(state.clientDecisions, [{ type: "serverAsked", messageContains: "Which city" }]))
      .toEqual([["serverAsked", false, "this run recorded no client decisions to check"]]);
  });
});
