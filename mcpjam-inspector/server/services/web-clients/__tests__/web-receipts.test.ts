import { expect, it } from "vitest";
import {
  extractToolCallsFromConversation,
  extractRefusedToolCalls,
  webLedgerIncomplete,
} from "@/shared/eval-tool-call-projection";
import { webTurnMessages, matchWebToolCalls, withTurnCalls } from "../web-client-trace";
import type { TurnReceipt } from "../turn-calls";
import { buildEvalIterationVerdict } from "../../evals/iteration-verdict";

const page = {
  conversationId: "chat",
  url: "https://vendor.example",
  replyText: "Done",
  toolCalls: [],
};
it("does not credit the vendor's unsupported claim of a call", () => {
  const messages = webTurnMessages(
    page,
    [{ match: "narration-only", toolName: "echo", toolUseId: "claim" }],
    "turn",
  );
  expect(extractToolCallsFromConversation({ messages })).toEqual([]);
});

const row = {
  id: "receipt",
  toolName: "echo",
  connectorId: "connector",
  forwardedAt: "2026-01-01T00:00:00Z",
  toolUseId: "claim",
};
function transcript(receipt: TurnReceipt | null) {
  const calls = matchWebToolCalls({
    wire: receipt ? [receipt] : [],
    conversation: [{ toolName: "echo", toolUseId: "claim" }],
    serverOfConnector: () => "server",
  });
  return webTurnMessages(page, calls, "turn", !receipt);
}

it("keeps the reason for a refusal without counting it", () => {
  const messages = transcript({
    ...row,
    state: "refused",
    reason: "Not allowed",
  });
  expect(extractRefusedToolCalls(messages)).toMatchObject([
    { toolName: "echo", reason: "Not allowed" },
  ]);
  expect(extractToolCallsFromConversation({ messages })).toEqual([]);
  expect(webLedgerIncomplete(messages)).toBe(false);
});

it.each([null, "forwarded", "lost"] as const)(
  "does not pass a negative check with %s evidence",
  (state) => {
    const messages = transcript(state ? { ...row, state } : null);
    const verdict = buildEvalIterationVerdict({
      promptTurns: [{ id: "turn-1", prompt: "hello", expectedToolCalls: [] }],
      toolsCalledByPrompt: [[]],
      isNegativeTest: true,
      matchOptions: undefined,
      turnCheckResults: [],
      effectivePredicates: [{ type: "toolNeverCalled", toolName: "echo" }],
      trace: { messages },
      toolErrors: [],
      failOnToolError: false,
      scriptedCheckFailures: [],
      usage: undefined,
      renderObservations: undefined,
      iterationError: undefined,
      pinnedToolErrors: [],
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.evaluation.receiptError).toMatch(/incomplete/);
    expect(verdict.predicateResults[0]).toMatchObject({
      passed: false,
      status: "error",
    });
  },
);

it("grades the settled receipt arguments rather than a redacted copy", () => {
  const calls = matchWebToolCalls({
    wire: [{ ...row, state: "result", arguments: { message: "exact" } }],
    conversation: [],
    serverOfConnector: () => "server",
  });
  const joined = withTurnCalls(calls, [
    {
      ledgerEntryId: row.id,
      toolName: "echo",
      arguments: { message: "..." },
      at: 0,
      inexactArguments: true,
    },
  ]);
  const messages = webTurnMessages(page, joined, "turn");
  expect(extractToolCallsFromConversation({ messages })).toEqual([
    { toolName: "echo", toolCallId: "claim", arguments: { message: "exact" } },
  ]);
});
