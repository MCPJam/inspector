/**
 * The span of a tool call that ran after it stopped to wait for the user.
 *
 * A call that waits for approval, a sign-in or an answer to the server's
 * question finishes in the user's next request, which is its own trace. Its
 * paused span is in the first trace; this module gives the run in the next
 * request a span with `pause`: why the call stopped, `resumed`, and the wait.
 * The two spans share the tool call id.
 *
 * - **Sign-in and scope step-up:** the repeat is a new `tools/call` through
 *   the engine's trace wrapper, which records its span and sends its own
 *   `traceparent`. This module adds `pause` to that span.
 * - **Question:** the round is driven outside any tool, so this module builds
 *   the span. Its `traceparent` is the one the first run sent, which the
 *   round resends; its wait is also its `userWaitMs`.
 * - **Approval:** the approved call runs through the trace wrapper;
 *   {@link annotateApprovedCalls} adds the wait from the approval id.
 *
 * Never throws: a span without its pause is worth more than a failed turn.
 */
import type { ModelMessage, ToolSet } from "ai";
import { isCallToolResultError } from "@mcpjam/sdk";
import { createOffsetInterval, type EvalTraceSpan } from "@/shared/eval-trace";
import {
  formatAiSdkStepSpanId,
  formatBackendStepSpanId,
  wrapBackendToolsForTrace,
  wrapToolSetForEvalTrace,
} from "../services/evals/eval-trace-capture.js";
import { withEngineToolStep } from "../services/evals/engine-tool-step.js";
import { toolSpanFields } from "../services/evals/tool-span-fields.js";
import type { TraceparentFor } from "../services/trace-context/tool-trace-context.js";
import type { DirectChatTurnTrace } from "./direct-chat-turn.js";
import { logger } from "./logger.js";
import type {
  MrtrChatResumeResolution,
  MrtrEngineResume,
  ResumedPause,
} from "./mrtr-hosted-chat.js";
import { approvalIssuedAt } from "./tool-approval-token.js";

type PauseField = NonNullable<EvalTraceSpan["pause"]>;

/** Where an engine records the spans of the request a resume runs in. */
export type ResumedCallSink = {
  /** The request's spans, which the engine's trace wrapper also writes. */
  spans: EvalTraceSpan[];
  /** The engine's trace wrapper, bound to this request's trace. */
  traceTools: (tools: ToolSet) => ToolSet;
  /** The id the engine's trace wrapper gives a call's span. */
  spanIdFor: (toolCallId: string) => string;
  /** The step span a tool span sits under. */
  parentId: string;
  runStartedAt: number;
  promptIndex: number;
  stepIndex: number;
  /** The paused call as the history names it; a question's span needs it. */
  call?: { toolName: string; tool: unknown; input: unknown };
};

/** The call `toolCallId` names in `history`, with the tool it would run. */
function pausedCall(
  history: readonly ModelMessage[],
  tools: ToolSet,
  toolCallId: string,
): ResumedCallSink["call"] {
  for (const message of history) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) {
      continue;
    }
    for (const part of message.content) {
      if (part.type === "tool-call" && part.toolCallId === toolCallId) {
        const { toolName, input } = part;
        return { toolName, tool: tools[toolName], input };
      }
    }
  }
  return undefined;
}

/**
 * The hosted engine's sink: spans named `backend-tool-<id>` under the step
 * the resume runs before, recorded by its trace wrapper with the turn's
 * trace context.
 */
export function hostedResumedCallSink(input: {
  turn: {
    turnSpans: EvalTraceSpan[];
    turnStartedAt: number;
    promptIndex: number;
    traceparentFor?: TraceparentFor;
  };
  stepIndex: number;
  tools: ToolSet;
  history: readonly ModelMessage[];
  toolCallId: string;
}): ResumedCallSink {
  const { turn, stepIndex } = input;
  return {
    spans: turn.turnSpans,
    traceTools: (tools) =>
      wrapBackendToolsForTrace(tools, {
        runStartedAt: turn.turnStartedAt,
        promptIndex: turn.promptIndex,
        stepIndex,
        spans: turn.turnSpans,
        traceparentFor: turn.traceparentFor,
      }),
    spanIdFor: (toolCallId) => `backend-tool-${toolCallId}`,
    parentId: formatBackendStepSpanId(turn.promptIndex, stepIndex),
    runStartedAt: turn.turnStartedAt,
    promptIndex: turn.promptIndex,
    stepIndex,
    call: pausedCall(input.history, input.tools, input.toolCallId),
  };
}

/**
 * The own-key engine's sink: spans named `tool-<id>` in the turn's trace,
 * built before the turn so the repeat lands in it, under its first step.
 */
export function directResumedCallSink(input: {
  trace: DirectChatTurnTrace;
  tools: ToolSet;
  history: readonly ModelMessage[];
  toolCallId: string;
}): ResumedCallSink {
  const { traceContext, traceTurn } = input.trace;
  const { promptIndex } = traceTurn;
  return {
    spans: traceContext.recordedSpans,
    // The repeat runs before any step opens; name it a call of step 0.
    traceTools: (tools) =>
      Object.fromEntries(
        Object.entries(
          wrapToolSetForEvalTrace(tools, traceContext, promptIndex),
        ).map(([name, tool]) => {
          const execute = tool.execute?.bind(tool);
          return [
            name,
            execute
              ? {
                  ...tool,
                  execute: (...args: Parameters<typeof execute>) =>
                    withEngineToolStep(0, () => execute(...args)),
                }
              : tool,
          ];
        }),
      ),
    spanIdFor: (toolCallId) => `tool-${toolCallId}`,
    parentId: formatAiSdkStepSpanId(promptIndex, 0),
    runStartedAt: traceContext.runStartedAt,
    promptIndex,
    stepIndex: 0,
    call: pausedCall(input.history, input.tools, input.toolCallId),
  };
}

/**
 * Point the own-key repeat's span at the result spliced into `history`; the
 * step it sits under would otherwise lend it the model's reply.
 */
export function linkRepeatToResult(
  spans: EvalTraceSpan[],
  history: readonly ModelMessage[],
  toolCallId: string,
): void {
  const at = history.findIndex(
    (message) =>
      message.role === "tool" &&
      message.content.some(
        (part) => part.type === "tool-result" && part.toolCallId === toolCallId,
      ),
  );
  if (at < 0) return;
  for (const span of spans) {
    if (span.category !== "tool" || span.toolCallId !== toolCallId) continue;
    span.messageStartIndex = at;
    span.messageEndIndex = at;
  }
}

/** A pause longer than the backend keeps is left without its wait. */
const MAX_WAIT_MS = 3_600_000;

function waitMs(pausedAt: number | undefined, resumedAt: number) {
  if (pausedAt === undefined) return undefined;
  const wait = Math.max(0, Math.round(resumedAt - pausedAt));
  return wait <= MAX_WAIT_MS ? wait : undefined;
}

function resumedPause(
  reason: PauseField["reason"],
  wait: number | undefined,
): PauseField {
  return {
    reason,
    resumed: true,
    ...(wait !== undefined ? { waitMs: wait } : {}),
  };
}

/**
 * Wrap a resume so the run it drives is recorded in `sink`. The descriptor
 * keeps its call id and its resolution; only the spans change.
 */
export function traceResumedCall(
  resume: MrtrEngineResume,
  sink: ResumedCallSink,
): MrtrEngineResume {
  return {
    toolCallId: resume.toolCallId,
    resolve: async (emit) => {
      let pause: ResumedPause | undefined;
      const from = sink.spans.length;
      const startedAt = Date.now();
      const resolution = await resume.resolve(emit, {
        traceTools: sink.traceTools,
        paused: (reported) => {
          pause ??= reported;
        },
        call: sink.call,
      });
      try {
        if (pause?.reason === "question") {
          recordQuestionRound(
            sink,
            resume.toolCallId,
            pause,
            resolution,
            startedAt,
          );
        } else if (pause) {
          markRepeat(sink, from, resume.toolCallId, pause);
        }
      } catch (error) {
        logger.debug("Could not record a resumed tool call's span", { error });
      }
      return resolution;
    },
  };
}

/** The repeat after a sign-in recorded its own span; say what it resumed. */
function markRepeat(
  sink: ResumedCallSink,
  from: number,
  toolCallId: string,
  pause: ResumedPause,
): void {
  for (const span of sink.spans.slice(from)) {
    if (span.category !== "tool" || span.toolCallId !== toolCallId) continue;
    // A repeat that paused again keeps that pause, as an approved call does.
    if (span.pause?.paused) continue;
    const wait = waitMs(pause.pausedAt, sink.runStartedAt + span.startMs);
    span.pause = resumedPause(pause.reason, wait);
  }
}

/**
 * A question round ran outside any tool, so it gets a span here. A round
 * that asks again pauses too; a cancelled or expired question, or one that
 * could not run, records nothing.
 */
function recordQuestionRound(
  sink: ResumedCallSink,
  toolCallId: string,
  pause: ResumedPause,
  resolution: MrtrChatResumeResolution,
  startedAt: number,
): void {
  if (resolution.kind === "halted" || !sink.call) return;
  const { toolName, tool, input } = sink.call;
  const wait = waitMs(pause.pausedAt, startedAt);
  const result = resolution.kind === "complete" ? resolution.result : undefined;
  const failed = resolution.kind === "recover" || isCallToolResultError(result);
  const fields = toolSpanFields({
    name: toolName,
    tool,
    toolCallId,
    input,
    startedAt,
    outcome:
      resolution.kind === "recover"
        ? { error: new Error(resolution.reason) }
        : { result },
    ...(pause.traceparent ? { traceparent: pause.traceparent } : {}),
  });
  const serverId =
    typeof tool === "object" && tool !== null && "_serverId" in tool
      ? tool._serverId
      : undefined;
  sink.spans.push({
    id: sink.spanIdFor(toolCallId),
    parentId: sink.parentId,
    name: toolName,
    category: "tool",
    promptIndex: sink.promptIndex,
    stepIndex: sink.stepIndex,
    toolCallId,
    toolName,
    ...(typeof serverId === "string" ? { serverId } : {}),
    // Only an MCP server asks a 2026-07-28 question.
    toolOrigin: "mcp",
    status: failed ? "error" : "ok",
    ...fields,
    ...(wait !== undefined ? { userWaitMs: wait } : {}),
    pause: {
      ...resumedPause("question", wait),
      ...(resolution.kind === "suspended" ? { paused: true } : {}),
    },
    ...createOffsetInterval(sink.runStartedAt, startedAt, Date.now()),
  });
}

/**
 * Give each call approved in `history` and recorded since `from` its
 * approval's wait: from the request for approval, to the second, to the run.
 * A call that then paused keeps that pause instead.
 */
export function annotateApprovedCalls(
  spans: EvalTraceSpan[],
  from: number,
  history: readonly ModelMessage[],
  runStartedAt: number,
): void {
  try {
    const approvalIds = new Map<string, string>();
    for (const message of history) {
      if (message.role !== "assistant" || !Array.isArray(message.content)) {
        continue;
      }
      for (const part of message.content) {
        if (part.type === "tool-approval-request") {
          approvalIds.set(part.toolCallId, part.approvalId);
        }
      }
    }
    for (const span of spans.slice(from)) {
      const approvalId = span.toolCallId && approvalIds.get(span.toolCallId);
      if (span.category !== "tool" || !approvalId || span.pause) continue;
      const issuedAt = approvalIssuedAt(approvalId);
      span.pause = resumedPause(
        "approval",
        waitMs(issuedAt, runStartedAt + span.startMs),
      );
    }
  } catch (error) {
    logger.debug("Could not record an approved call's wait", { error });
  }
}
