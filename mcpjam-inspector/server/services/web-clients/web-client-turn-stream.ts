/**
 * A web client turn as the Playground and evals see every harness turn: a
 * card per call with its real arguments and result as the call completes,
 * the reply as soon as it is read, the Trace tab's `turn_start`, snapshot and
 * `turn_finish`, and the tool callbacks evals listen on.
 *
 * Each card's id is the one the transcript keeps (`webToolCallId`), so a
 * reload shows the same cards. A call the vendor shows but the server never
 * received, or one of the vendor's own tools, gets its card once the
 * conversation is read, with no result.
 */
import type { ModelMessage } from "ai";
import type { HarnessResetDataPart } from "@/shared/harness-session";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { mergeMcpToolOriginMetadata } from "@/shared/mcp-tool-origin-metadata";
import {
  emitTextDelta,
  emitTextEnd,
  emitTextStart,
  emitToolOutput,
  emitToolOutputError,
  safelyInvoke,
} from "../../utils/chat-stream-chunks.js";
import { writeTraceEvent } from "../../utils/live-chat-trace-stream.js";
import type { MCPJamToolCallEvent, MCPJamToolResultEvent } from "../../utils/mcpjam-stream-handler.js";
import { StreamTurnDriver, type ChunkWriter } from "../../utils/stream-turn-driver.js";
import type { TurnCall, TurnCallOutcome } from "./turn-calls.js";
import { webCallErrorText, webToolCallId, type WebToolCall } from "./web-client-trace.js";

const NO_WRITER: ChunkWriter = { write: () => undefined };

export type WebTurnStream = ReturnType<typeof createWebTurnStream>;

export function createWebTurnStream(args: {
  writer?: ChunkWriter;
  turnId: string;
  promptIndex: number;
  modelId: string;
  harness: string;
  startedAt: number;
  onToolCall?: (event: MCPJamToolCallEvent) => void;
  onToolResult?: (event: MCPJamToolResultEvent) => void | Promise<void>;
}) {
  const writer = args.writer ?? NO_WRITER;
  const { turnId, promptIndex } = args;
  const driver = new StreamTurnDriver({
    turnId,
    promptIndex,
    modelId: args.modelId,
    engine: "harness",
    harness: args.harness,
    traceBaseMs: args.startedAt,
    spans: [],
  });
  /** Each card shown, by id, and whether its result is shown too. */
  const shown = new Map<string, { toolName: string; serverId?: string; answered: boolean }>();
  let replied = false;

  const card = (id: string, call: { toolName: string; serverId?: string; input: unknown }) => {
    if (shown.has(id)) return;
    shown.set(id, { toolName: call.toolName, ...(call.serverId ? { serverId: call.serverId } : {}), answered: false });
    // providerExecuted: the vendor ran it, so the client never fulfills it.
    // The server id lets the client find the tool's App and render it.
    const providerMetadata = mergeMcpToolOriginMetadata(undefined, call.serverId);
    writer.write({
      type: "tool-input-available",
      toolCallId: id,
      toolName: call.toolName,
      input: call.input,
      providerExecuted: true,
      ...(providerMetadata ? { providerMetadata } : {}),
    });
    safelyInvoke("[web-clients] onToolCall", () =>
      args.onToolCall?.({ toolCallId: id, toolName: call.toolName, input: call.input, stepIndex: 0, promptIndex, serverId: call.serverId }),
    );
  };

  const answer = (id: string, outcome: TurnCallOutcome) => {
    const known = shown.get(id);
    if (!known || known.answered) return;
    known.answered = true;
    if (outcome.isError) {
      emitToolOutputError(writer, { toolCallId: id, errorText: webCallErrorText(outcome), providerExecuted: true });
    } else {
      const providerMetadata = mergeMcpToolOriginMetadata(undefined, known.serverId);
      emitToolOutput(writer, { toolCallId: id, output: outcome.result, providerExecuted: true, ...(providerMetadata ? { providerMetadata } : {}) });
    }
    safelyInvoke("[web-clients] onToolResult", () =>
      args.onToolResult?.({
        toolCallId: id,
        toolName: known.toolName,
        output: outcome.isError ? outcome.error ?? outcome.result : outcome.result,
        rawResult: outcome.result,
        isError: outcome.isError,
        stepIndex: 0,
        promptIndex,
        serverId: known.serverId,
      }),
    );
  };

  return {
    start() {
      driver.emitTurnStart(writer);
    },

    /** A call MCPJam forwarded, as it happens; its result once it comes back. */
    call(call: TurnCall) {
      const id = call.toolUseId ?? call.ledgerEntryId;
      card(id, { toolName: call.toolName, ...(call.serverId ? { serverId: call.serverId } : {}), input: call.arguments });
      if (call.outcome) answer(id, call.outcome);
    },

    /** The turn's calls once the conversation is read: cards for any not shown yet. */
    calls(calls: readonly WebToolCall[]) {
      calls.forEach((call, index) => {
        const id = webToolCallId(call, index, turnId);
        card(id, { toolName: call.toolName, ...(call.serverId ? { serverId: call.serverId } : {}), input: call.input ?? {} });
        if (call.outcome) answer(id, call.outcome);
      });
    },

    /** The turn started a new vendor chat in place of the conversation's own: shown, never saved. */
    chatReset(reason: Extract<HarnessResetDataPart["data"]["reason"], `web-chat-${string}`>) {
      const part: HarnessResetDataPart & { transient: true } = { type: "data-harness-reset", data: { reason }, transient: true };
      writer.write(part);
    },

    reply(text: string) {
      if (replied) return;
      replied = true;
      emitTextStart(writer, "web-reply");
      emitTextDelta(writer, "web-reply", text);
      emitTextEnd(writer, "web-reply");
    },

    /** Closes every card left waiting, then the Trace tab's turn. */
    finish(turn: { messages: ModelMessage[]; spans: EvalTraceSpan[]; calls: readonly WebToolCall[]; failed: boolean }) {
      turn.calls.forEach((call, index) => {
        const id = webToolCallId(call, index, turnId);
        const known = shown.get(id);
        // A call MCPJam forwarded with no answer seen: its card says so. A
        // refused one reached no server, so its card says why it was refused.
        if (known && !known.answered && call.match !== "narration-only" && call.match !== "client-tool") {
          const message =
            call.refusalReason ?? "MCPJam never received the server's answer to this call. Check Logs for the request.";
          answer(id, { isError: true, error: { message }, at: Date.now() });
        }
      });
      driver.spans.push(...turn.spans);
      writeTraceEvent(writer, {
        type: "trace_snapshot",
        turnId,
        promptIndex,
        snapshot: {
          traceVersion: 1,
          promptIndex,
          messages: turn.messages,
          spans: turn.spans,
          actualToolCalls: turn.calls.map((call, index) => ({
            toolCallId: webToolCallId(call, index, turnId),
            toolName: call.toolName,
            arguments: call.input && typeof call.input === "object" ? { ...call.input } : {},
            ...(call.serverId ? { serverId: call.serverId } : {}),
          })),
        },
      });
      if (turn.failed) driver.emitErrorTurnFinish(writer);
      else driver.finishTurn(writer, {});
    },
  };
}
