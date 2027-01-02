import { withToolNotifications } from "../chat-turn/tool-notifications.js";
import { withRunningToolCall } from "../../utils/running-tool-call.js";
import type { ToolNotification } from "../../../shared/tool-notification.js";
import {
  mockAnswerSpan,
  withMockAnswerSink,
} from "../mock/answer-marks.js";
import type { MockCallMark } from "../../../shared/mock-answer-span.js";
import { withToolCallScope } from "./input-answers.js";
import { engineToolStep, withEngineToolStep } from "./engine-tool-step.js";
import { exchangeSpan } from "../../../shared/eval-input-exchange.js";
import { toolOrigin } from "@/shared/tool-origin";
import { toolSkillSpanField } from "@/shared/tool-skill";
import { toolConnectionAttribution } from "@/shared/mcp-tool-origin-metadata";
import type { LiveChatTraceRequestPayloadEntry } from "@/shared/live-chat-trace";
import { isCallToolResultError } from "@mcpjam/sdk";
import type { EvalTraceSpan, EvalTraceSpanStatus } from "@/shared/eval-trace";
import type { ModelCallCostEvidence } from "@mcpjam/sdk";
import {
  appendDedupedModelMessages,
  createOffsetInterval,
} from "@/shared/eval-trace";
import type { ModelMessage } from "ai";
import { isToolPolicyBlockResult } from "./tool-policy-gate.js";
import { clientDenialOf } from "@/shared/tool-approval";
import {
  annotateToolAuthChallenge,
  classifyToolAuthChallenge,
  type ToolAuthChallengeFinding,
} from "./run-setup-signals.js";
import {
  errorSpanFields,
  pauseReasonOf,
  toolSpanFields,
} from "./tool-span-fields.js";
import {
  attachToolTraceContext,
  type TraceparentFor,
} from "../trace-context/tool-trace-context.js";

/**
 * The JSON-RPC code on a thrown tool error, for `mcpErrorCode`. Negative
 * integers only, so an HTTP status on `.code` stays out. Which side sent the
 * code, and the cause when there is none, come from `toolSpanFields`.
 */
function extractMcpErrorCode(error: unknown): number | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" && Number.isInteger(code) && code < 0
    ? code
    : undefined;
}

type StepSpanMeta = {
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  messageStartIndex?: number;
  messageEndIndex?: number;
  status?: EvalTraceSpanStatus;
  // GenAI harness metadata (step/llm spans). `finishReason` must already be
  // normalized by the caller (see normalizeFinishReason at the write site).
  finishReason?: string;
  provider?: string;
  responseId?: string;
  responseTimestamp?: string;
  ttfcMs?: number;
  toolRenames?: EvalTraceSpan["toolRenames"];
  /** The step's one provider call; applied to the llm span alone, never the step. */
  cost?: ModelCallCostEvidence;
};

/** Mutable state for `generateText` eval tracing (prepareStep + wrapped tools + onStepFinish). */
export type AiSdkEvalTraceContext = {
  runStartedAt: number;
  recordedSpans: EvalTraceSpan[];
  recordedRequestPayloads: LiveChatTraceRequestPayloadEntry[];
  openSteps: Map<
    number,
    {
      spanId: string;
      startAt: number;
      firstToolStartAt?: number;
      toolRenames?: EvalTraceSpan["toolRenames"];
      modelId?: string;
      promptIndex: number;
    }
  >;
  openTools: Map<
    string,
    {
      toolName: string;
      stepNumber: number;
      startAt: number;
      serverId?: string;
      toolOrigin?: EvalTraceSpan["toolOrigin"];
      promptIndex: number;
      skill?: EvalTraceSpan["skill"];
      /** Sent to the server; a failed turn's span still carries it. */
      traceparent?: string;
    }
  >;
  lastPrepareStepNumber: number;
  prepareStepEverCalled: boolean;
  lastStepClosedEndAt: number;
  recordedResponseMessageCount: number;
  /** Where the progress and logs a server sends during a tool call go (the chat stream); absent for evals. */
  onToolNotification?: (notification: ToolNotification) => void;
  /** This run's `traceparent` per MCP tool call; absent sends none. */
  traceparentFor?: TraceparentFor;
};

type BackendStepToolPhase = {
  startAbs: number;
  endAbs: number;
  pushAggregateSpan?: boolean;
};

/** Human-readable stored name for LLM spans (Raw JSON / exporters). */
export function formatRecordedLlmSpanName(modelId?: string): string {
  const id = typeof modelId === "string" ? modelId.trim() : "";
  return id.length > 0 ? `${id} · response` : "LLM";
}

export function formatAiSdkStepSpanId(
  promptIndex: number,
  stepNumber: number,
): string {
  return `prompt-${promptIndex}-step-${stepNumber}`;
}

export function formatBackendStepSpanId(
  promptIndex: number,
  stepIndex: number,
): string {
  return `eval-backend-prompt-${promptIndex}-step-${stepIndex}`;
}

function applyStepMeta(span: EvalTraceSpan, meta?: StepSpanMeta): void {
  if (!meta) {
    return;
  }

  if (typeof meta.modelId === "string" && meta.modelId.length > 0) {
    span.modelId = meta.modelId;
  }
  if (typeof meta.inputTokens === "number") {
    span.inputTokens = meta.inputTokens;
  }
  if (typeof meta.outputTokens === "number") {
    span.outputTokens = meta.outputTokens;
  }
  if (typeof meta.totalTokens === "number") {
    span.totalTokens = meta.totalTokens;
  }
  if (typeof meta.messageStartIndex === "number") {
    span.messageStartIndex = meta.messageStartIndex;
  }
  if (typeof meta.messageEndIndex === "number") {
    span.messageEndIndex = meta.messageEndIndex;
  }
  if (meta.status) {
    span.status = meta.status;
  }
  if (typeof meta.finishReason === "string" && meta.finishReason.length > 0) {
    span.finishReason = meta.finishReason;
  }
  if (typeof meta.provider === "string" && meta.provider.length > 0) {
    span.provider = meta.provider;
  }
  if (typeof meta.responseId === "string" && meta.responseId.length > 0) {
    span.responseId = meta.responseId;
  }
  if (
    typeof meta.responseTimestamp === "string" &&
    meta.responseTimestamp.length > 0
  ) {
    span.responseTimestamp = meta.responseTimestamp;
  }
  if (span.category === "llm" && meta.toolRenames?.length) {
    span.toolRenames = meta.toolRenames;
  }
  if (typeof meta.ttfcMs === "number") {
    span.ttfcMs = meta.ttfcMs;
  }
}

function applyMessageRangeToChildren(
  spans: EvalTraceSpan[],
  stepSpanId: string,
  meta?: StepSpanMeta,
): void {
  if (
    !meta ||
    typeof meta.messageStartIndex !== "number" ||
    typeof meta.messageEndIndex !== "number"
  ) {
    return;
  }

  for (const span of spans) {
    if (span.parentId !== stepSpanId) {
      continue;
    }
    if (typeof span.messageStartIndex !== "number") {
      span.messageStartIndex = meta.messageStartIndex;
    }
    if (typeof span.messageEndIndex !== "number") {
      span.messageEndIndex = meta.messageEndIndex;
    }
  }
}

export function createAiSdkEvalTraceContext(
  runStartedAt: number,
): AiSdkEvalTraceContext {
  return {
    runStartedAt,
    recordedSpans: [],
    recordedRequestPayloads: [],
    openSteps: new Map(),
    openTools: new Map(),
    lastPrepareStepNumber: -1,
    prepareStepEverCalled: false,
    lastStepClosedEndAt: runStartedAt,
    recordedResponseMessageCount: 0,
  };
}

/**
 * Call from `prepareStep` — aligns with AI SDK `stepNumber: steps.length` before each LLM call.
 * Replaces unavailable `experimental_onStepStart` on `generateText` in current AI SDK versions.
 */
export function registerAiSdkPrepareStep(
  ctx: AiSdkEvalTraceContext,
  stepNumber: number,
  meta?: Pick<StepSpanMeta, "modelId"> & { promptIndex?: number },
): void {
  ctx.lastPrepareStepNumber = stepNumber;
  ctx.prepareStepEverCalled = true;
  const promptIndex = meta?.promptIndex ?? 0;
  ctx.openSteps.set(stepNumber, {
    spanId: formatAiSdkStepSpanId(promptIndex, stepNumber),
    startAt: Date.now(),
    modelId: meta?.modelId,
    promptIndex,
  });
}

/**
 * Wrap tools to record per-tool wall-clock spans (`experimental_onToolCall*` are not on `generateText`).
 */
export function wrapToolSetForEvalTrace<T extends Record<string, unknown>>(
  tools: T,
  ctx: AiSdkEvalTraceContext,
  promptIndex = 0,
): T {
  const out: Record<string, unknown> = { ...tools };
  for (const name of Object.keys(out)) {
    const raw = out[name] as {
      _serverId?: string;
      _toolOrigin?: string;
      execute?: (
        input: unknown,
        options: {
          toolCallId: string;
          messages?: unknown;
          abortSignal?: AbortSignal;
          experimental_context?: unknown;
        },
      ) => unknown;
    };
    if (!raw || typeof raw.execute !== "function") continue;
    const origExecute = raw.execute.bind(raw);
    const serverId =
      typeof (raw as { _serverId?: unknown })._serverId === "string"
        ? ((raw as { _serverId?: string })._serverId ?? undefined)
        : undefined;
    const origin = toolOrigin(name, raw);
    out[name] = {
      ...raw,
      execute: async (
        input: unknown,
        options: {
          toolCallId: string;
          messages?: unknown;
          abortSignal?: AbortSignal;
          experimental_context?: unknown;
        },
      ) => {
        const toolCallId = options.toolCallId;
        // A hosted turn runs no `prepareStep`; the engine's wrapper around
        // this one names the step, so the call and its questions carry it.
        const stepNumber = ctx.prepareStepEverCalled
          ? ctx.lastPrepareStepNumber
          : (engineToolStep() ?? ctx.lastPrepareStepNumber);
        const toolStartedAt = Date.now();
        const stepMeta = ctx.openSteps.get(stepNumber);
        const resolvedPromptIndex = stepMeta?.promptIndex ?? promptIndex;
        const stepSpanId =
          stepMeta?.spanId ??
          formatAiSdkStepSpanId(resolvedPromptIndex, stepNumber);
        if (stepMeta && stepMeta.firstToolStartAt == null) {
          stepMeta.firstToolStartAt = toolStartedAt;
        }
        // Open before the value is computed: a turn that fails meanwhile
        // still records this call, whose span the value names.
        ctx.openTools.set(toolCallId, {
          toolName: name,
          stepNumber,
          startAt: toolStartedAt,
          serverId,
          toolOrigin: origin,
          promptIndex: resolvedPromptIndex,
          // A turn that fails mid-call still names the skill it was loading.
          ...toolSkillSpanField(raw, input),
        });
        const sent = await attachToolTraceContext(
          ctx.traceparentFor,
          {
            localSpanId: `tool-${toolCallId}`,
            promptIndex: resolvedPromptIndex,
            toolOrigin: origin,
          },
          options,
        );
        const open = ctx.openTools.get(toolCallId);
        if (open && sent.traceparent) open.traceparent = sent.traceparent;
        let success = true;
        // A call a policy gate blocked, or the case's saved decision denied,
        // never reached its server, so it is no tool span. A call the person
        // denies in the Playground never runs either.
        let notRun = false;
        let mcpErrorCode: number | undefined;
        let authChallenge: ToolAuthChallengeFinding | undefined;
        let outcome: { result?: unknown; error?: unknown } = {};
        // What a mock did with this call, read off the connection's responses.
        const mockMarks: MockCallMark[] = [];
        let asked = 0;
        try {
          const result = await withMockAnswerSink(
            (marks) => mockMarks.push(...marks),
            () => withToolCallScope(
              {
                tool: name,
                serverId,
                record: (exchange) => {
                  const at = Date.now();
                  ctx.recordedSpans.push(
                    exchangeSpan(exchange, {
                      id: `ask-${toolCallId}-${asked++}`,
                      parentId: `tool-${toolCallId}`,
                      promptIndex: resolvedPromptIndex,
                      stepIndex: stepNumber,
                      serverId,
                      ...createOffsetInterval(ctx.runStartedAt, at, at),
                    }),
                  );
                },
              },
              () => withRunningToolCall(toolCallId, () => {
                const emit = ctx.onToolNotification;
                return emit
                  ? withToolNotifications({ toolCallId, serverId, emit }, () =>
                      origExecute(input, sent.options),
                    )
                  : origExecute(input, sent.options);
              }),
            ),
          );
          notRun =
            isToolPolicyBlockResult(result) ||
            clientDenialOf(result) === "denied";
          if (notRun) return result;
          outcome = { result };
          if (isCallToolResultError(result)) {
            success = false;
            authChallenge = classifyToolAuthChallenge(
              { result },
              { serverId, toolName: name },
            );
          }
          return result;
        } catch (err) {
          // Stopping to wait for the user is not a failure: the span stays ok
          // and writes no error span; a sign-in keeps its challenge.
          success = pauseReasonOf(err) !== undefined;
          outcome = { error: err };
          if (!success) mcpErrorCode = extractMcpErrorCode(err);
          authChallenge = classifyToolAuthChallenge(
            { error: err },
            { serverId, toolName: name },
          );
          throw err;
        } finally {
          const toolFinishedAt = Date.now();
          ctx.openTools.delete(toolCallId);
          // The account this call ran on, as the backend-tools wrapper records it.
          const connectionId = toolConnectionAttribution(
            raw,
            input,
            toolCallId,
          )?.connectionId;
          if (!notRun) {
            const fields = toolSpanFields({
              name,
              tool: raw,
              toolCallId,
              input,
              startedAt: toolStartedAt,
              outcome,
              abortSignal: options.abortSignal,
              traceparent: sent.traceparent,
            });
            const toolSpan: EvalTraceSpan = {
              id: `tool-${toolCallId}`,
              name,
              category: "tool",
              parentId: stepSpanId,
              promptIndex: resolvedPromptIndex,
              stepIndex: stepNumber,
              toolCallId,
              toolName: name,
              serverId,
              toolOrigin: origin,
              ...(connectionId ? { connectionId } : {}),
              status: success ? "ok" : "error",
              ...(mcpErrorCode !== undefined ? { mcpErrorCode } : {}),
              ...fields,
              ...createOffsetInterval(
                ctx.runStartedAt,
                toolStartedAt,
                toolFinishedAt,
              ),
            };
            if (authChallenge) {
              annotateToolAuthChallenge(toolSpan, {
                ...authChallenge,
                toolCallId,
                toolName: name,
                ...(serverId ? { serverId } : {}),
                spanId: toolSpan.id,
                promptIndex: resolvedPromptIndex,
              });
            }
            ctx.recordedSpans.push(toolSpan);
            if (mockMarks.length > 0) {
              ctx.recordedSpans.push(
                mockAnswerSpan(mockMarks, {
                  id: `mock-${toolCallId}`,
                  parentId: toolSpan.id,
                  promptIndex: resolvedPromptIndex,
                  stepIndex: stepNumber,
                  serverId,
                  startMs: toolSpan.startMs,
                  endMs: toolSpan.endMs,
                }),
              );
            }
            if (!success) {
              ctx.recordedSpans.push({
                id: `tool-err-${toolCallId}`,
                name: `${name} error`,
                category: "error",
                parentId: stepSpanId,
                promptIndex: resolvedPromptIndex,
                stepIndex: stepNumber,
                toolCallId,
                toolName: name,
                serverId,
                ...(connectionId ? { connectionId } : {}),
                status: "error",
                ...(mcpErrorCode !== undefined ? { mcpErrorCode } : {}),
                ...errorSpanFields(fields),
                ...createOffsetInterval(
                  ctx.runStartedAt,
                  toolStartedAt,
                  toolFinishedAt,
                ),
              });
            }
          }
        }
      },
    };
  }
  return out as T;
}

/** Emit LLM + parent step spans when a step completes (`onStepFinish`). */
export function emitAiSdkOnStepFinish(
  ctx: AiSdkEvalTraceContext,
  stepFinishedAt: number,
  spanMeta?: StepSpanMeta,
): void {
  const sn = ctx.lastPrepareStepNumber;
  if (sn < 0) return;
  const stepMeta = ctx.openSteps.get(sn);
  if (!stepMeta) return;

  const stepSpanId = stepMeta.spanId;
  const firstTool = stepMeta.firstToolStartAt;
  const llmEnd = firstTool ?? stepFinishedAt;
  const resolvedModelId = spanMeta?.modelId ?? stepMeta.modelId;

  const llmSpan: EvalTraceSpan = {
    id: `${stepSpanId}-llm`,
    parentId: stepSpanId,
    name: formatRecordedLlmSpanName(resolvedModelId),
    category: "llm",
    promptIndex: stepMeta.promptIndex,
    stepIndex: sn,
    status: spanMeta?.status ?? "ok",
    ...createOffsetInterval(ctx.runStartedAt, stepMeta.startAt, llmEnd),
    ...(spanMeta?.cost ? { cost: spanMeta.cost } : {}),
  };
  applyStepMeta(llmSpan, {
    toolRenames: stepMeta.toolRenames,
    modelId: spanMeta?.modelId ?? stepMeta.modelId,
    inputTokens: spanMeta?.inputTokens,
    outputTokens: spanMeta?.outputTokens,
    totalTokens: spanMeta?.totalTokens,
    messageStartIndex: spanMeta?.messageStartIndex,
    messageEndIndex: spanMeta?.messageEndIndex,
    status: spanMeta?.status ?? "ok",
    finishReason: spanMeta?.finishReason,
    provider: spanMeta?.provider,
    responseId: spanMeta?.responseId,
    responseTimestamp: spanMeta?.responseTimestamp,
    ttfcMs: spanMeta?.ttfcMs,
  });
  ctx.recordedSpans.push(llmSpan);

  const stepSpan: EvalTraceSpan = {
    id: stepSpanId,
    name: `Step ${sn + 1}`,
    category: "step",
    promptIndex: stepMeta.promptIndex,
    stepIndex: sn,
    status: spanMeta?.status ?? "ok",
    ...createOffsetInterval(ctx.runStartedAt, stepMeta.startAt, stepFinishedAt),
  };
  applyStepMeta(stepSpan, {
    modelId: spanMeta?.modelId ?? stepMeta.modelId,
    inputTokens: spanMeta?.inputTokens,
    outputTokens: spanMeta?.outputTokens,
    totalTokens: spanMeta?.totalTokens,
    messageStartIndex: spanMeta?.messageStartIndex,
    messageEndIndex: spanMeta?.messageEndIndex,
    status: spanMeta?.status ?? "ok",
    finishReason: spanMeta?.finishReason,
    provider: spanMeta?.provider,
    responseId: spanMeta?.responseId,
    responseTimestamp: spanMeta?.responseTimestamp,
    ttfcMs: spanMeta?.ttfcMs,
  });
  ctx.recordedSpans.push(stepSpan);
  applyMessageRangeToChildren(ctx.recordedSpans, stepSpanId, {
    messageStartIndex: spanMeta?.messageStartIndex,
    messageEndIndex: spanMeta?.messageEndIndex,
  });

  if (typeof spanMeta?.messageEndIndex === "number") {
    ctx.recordedResponseMessageCount = Math.max(
      ctx.recordedResponseMessageCount,
      spanMeta.messageEndIndex + 1,
    );
  }

  ctx.openSteps.delete(sn);
  ctx.lastStepClosedEndAt = stepFinishedAt;
}

/**
 * After `generateText` resolves: fill missing `messageStartIndex` / `messageEndIndex` on spans when
 * `onStepFinish` saw an empty `step.response.messages` array but `result.steps` still carries the
 * assistant messages. Replays the same dedupe rules as the eval runner's `onStepFinish` handler so
 * indices line up with `[...baseMessages, ...finalResponseMessages]`.
 */
export function patchAiSdkRecordedSpansMessageRangesFromSteps(
  spans: EvalTraceSpan[],
  baseMessagesLength: number,
  steps:
    | ReadonlyArray<{ response?: { messages?: ModelMessage[] } } | undefined>
    | undefined,
  promptIndex = 0,
): void {
  if (!steps || steps.length === 0) {
    return;
  }

  const acc: ModelMessage[] = [];
  for (let stepIndex = 0; stepIndex < steps.length; stepIndex++) {
    const responseMessages = steps[stepIndex]?.response?.messages ?? [];
    const beforeLen = acc.length;
    appendDedupedModelMessages(acc, responseMessages);
    const afterLen = acc.length;
    if (afterLen === beforeLen) {
      continue;
    }

    const start = baseMessagesLength + beforeLen;
    const end = baseMessagesLength + afterLen - 1;
    const stepSpanId = formatAiSdkStepSpanId(promptIndex, stepIndex);

    for (const span of spans) {
      if (
        span.stepIndex !== stepIndex ||
        (span.promptIndex ?? 0) !== promptIndex
      ) {
        continue;
      }
      if (
        typeof span.messageStartIndex === "number" &&
        typeof span.messageEndIndex === "number"
      ) {
        continue;
      }
      span.messageStartIndex = start;
      span.messageEndIndex = end;
    }

    for (const span of spans) {
      if (span.parentId !== stepSpanId) {
        continue;
      }
      if (
        typeof span.messageStartIndex === "number" &&
        typeof span.messageEndIndex === "number"
      ) {
        continue;
      }
      span.messageStartIndex = start;
      span.messageEndIndex = end;
    }
  }
}

/**
 * On `generateText` throw: close dangling tools/steps, then append a root-level "Generation error" span.
 */
export function finalizeAiSdkTraceOnFailure(
  ctx: AiSdkEvalTraceContext,
  failAt: number,
  options: {
    completedStepCount: number;
    lastStepEndedAt: number;
    modelId?: string;
    promptIndex?: number;
  },
): void {
  const { runStartedAt, recordedSpans, openTools, openSteps } = ctx;

  let topLevelErrorStartAbs = runStartedAt;
  if (!ctx.prepareStepEverCalled) {
    topLevelErrorStartAbs = runStartedAt;
  } else if (openSteps.size > 0) {
    topLevelErrorStartAbs = [...openSteps.values()][0]!.startAt;
  } else if (options.completedStepCount > 0) {
    topLevelErrorStartAbs = options.lastStepEndedAt;
  }

  for (const [toolCallId, t] of [...openTools.entries()]) {
    const stepSpanId = formatAiSdkStepSpanId(t.promptIndex, t.stepNumber);
    recordedSpans.push({
      id: `tool-${toolCallId}`,
      name: t.toolName,
      category: "tool",
      parentId: stepSpanId,
      promptIndex: t.promptIndex,
      stepIndex: t.stepNumber,
      toolCallId,
      toolName: t.toolName,
      serverId: t.serverId,
      toolOrigin: t.toolOrigin,
      skill: t.skill,
      status: "error",
      ...(t.traceparent ? { traceparent: t.traceparent } : {}),
      ...createOffsetInterval(runStartedAt, t.startAt, failAt),
    });
    recordedSpans.push({
      id: `tool-err-${toolCallId}`,
      name: `${t.toolName} error`,
      category: "error",
      parentId: stepSpanId,
      promptIndex: t.promptIndex,
      stepIndex: t.stepNumber,
      toolCallId,
      toolName: t.toolName,
      serverId: t.serverId,
      status: "error",
      ...createOffsetInterval(runStartedAt, t.startAt, failAt),
    });
    openTools.delete(toolCallId);
  }

  for (const [sn, meta] of [...openSteps.entries()]) {
    const stepSpanId = meta.spanId;
    const firstTool = meta.firstToolStartAt;
    const failModelId = meta.modelId ?? options.modelId;
    if (firstTool == null) {
      recordedSpans.push({
        id: `${stepSpanId}-llm`,
        parentId: stepSpanId,
        name: formatRecordedLlmSpanName(failModelId),
        category: "llm",
        promptIndex: meta.promptIndex,
        stepIndex: sn,
        status: "error",
        modelId: failModelId,
        ...(meta.toolRenames ? { toolRenames: meta.toolRenames } : {}),
        ...createOffsetInterval(runStartedAt, meta.startAt, failAt),
      });
    } else {
      recordedSpans.push({
        id: `${stepSpanId}-llm`,
        parentId: stepSpanId,
        name: formatRecordedLlmSpanName(failModelId),
        category: "llm",
        promptIndex: meta.promptIndex,
        stepIndex: sn,
        status: "ok",
        modelId: failModelId,
        ...(meta.toolRenames ? { toolRenames: meta.toolRenames } : {}),
        ...createOffsetInterval(runStartedAt, meta.startAt, firstTool),
      });
    }
    recordedSpans.push({
      id: stepSpanId,
      name: `Step ${sn + 1}`,
      category: "step",
      promptIndex: meta.promptIndex,
      stepIndex: sn,
      status: "error",
      modelId: meta.modelId ?? options.modelId,
      ...createOffsetInterval(runStartedAt, meta.startAt, failAt),
    });
    openSteps.delete(sn);
  }

  pushAiSdkTrailingErrorSpan(
    recordedSpans,
    runStartedAt,
    topLevelErrorStartAbs,
    failAt,
    options.promptIndex ?? 0,
  );
}

export function pushBackendStepSuccessSpans(
  spans: EvalTraceSpan[],
  runStartedAt: number,
  promptIndex: number,
  stepIndex: number,
  stepStartAbs: number,
  llm: { startAbs: number; endAbs: number },
  tools?: BackendStepToolPhase,
  meta?: StepSpanMeta,
): void {
  const stepParentId = formatBackendStepSpanId(promptIndex, stepIndex);
  const label = `Step ${stepIndex + 1}`;
  const stepEndAbs = tools ? tools.endAbs : llm.endAbs;
  const stepSpan: EvalTraceSpan = {
    id: stepParentId,
    name: label,
    category: "step",
    promptIndex,
    stepIndex,
    status: meta?.status ?? "ok",
    ...createOffsetInterval(runStartedAt, stepStartAbs, stepEndAbs),
  };
  applyStepMeta(stepSpan, meta);
  spans.push(stepSpan);

  const llmSpan: EvalTraceSpan = {
    id: `${stepParentId}-llm`,
    parentId: stepParentId,
    name: formatRecordedLlmSpanName(meta?.modelId),
    category: "llm",
    promptIndex,
    stepIndex,
    status: meta?.status ?? "ok",
    ...createOffsetInterval(runStartedAt, llm.startAbs, llm.endAbs),
    ...(meta?.cost ? { cost: meta.cost } : {}),
  };
  applyStepMeta(llmSpan, meta);
  spans.push(llmSpan);

  if (tools && tools.pushAggregateSpan !== false) {
    spans.push({
      id: `${stepParentId}-tools`,
      parentId: stepParentId,
      name: "Tools (aggregate)",
      category: "tool",
      promptIndex,
      stepIndex,
      status: meta?.status ?? "ok",
      ...createOffsetInterval(runStartedAt, tools.startAbs, tools.endAbs),
    });
  }
}

export function pushBackendStepLlmFailureSpans(
  spans: EvalTraceSpan[],
  runStartedAt: number,
  promptIndex: number,
  stepIndex: number,
  stepStartAbs: number,
  llmPhaseStartAbs: number,
  failAbs: number,
  meta?: StepSpanMeta,
): void {
  const stepParentId = formatBackendStepSpanId(promptIndex, stepIndex);
  const label = `Step ${stepIndex + 1}`;
  const stepSpan: EvalTraceSpan = {
    id: stepParentId,
    name: label,
    category: "step",
    promptIndex,
    stepIndex,
    status: "error",
    ...createOffsetInterval(runStartedAt, stepStartAbs, failAbs),
  };
  applyStepMeta(stepSpan, { ...meta, status: "error" });
  spans.push(stepSpan);
  // Reported usage or cost means the provider answered, even with no content.
  // Model-call counts, llm token totals and cost rollups read llm spans only,
  // so that call keeps one, as on the success path. Totals never read the
  // step span, so its tokens are not counted twice, and it never carries cost.
  const hasModelSpan = meta?.cost ||
    typeof meta?.inputTokens === "number" ||
    typeof meta?.outputTokens === "number" ||
    typeof meta?.totalTokens === "number";
  if (meta && hasModelSpan) {
    const llmSpan: EvalTraceSpan = {
      id: `${stepParentId}-llm`,
      parentId: stepParentId,
      name: formatRecordedLlmSpanName(meta.modelId),
      category: "llm",
      promptIndex,
      stepIndex,
      status: "error",
      ...createOffsetInterval(runStartedAt, llmPhaseStartAbs, failAbs),
      ...(meta.cost ? { cost: meta.cost } : {}),
    };
    applyStepMeta(llmSpan, { ...meta, status: "error" });
    spans.push(llmSpan);
  }
  spans.push({
    id: `${stepParentId}-err`,
    parentId: stepParentId,
    name: "Error",
    category: "error",
    promptIndex,
    stepIndex,
    status: "error",
    // Preserve request evidence without counting a rejected request as a model response.
    ...(!hasModelSpan && meta?.toolRenames ? { toolRenames: meta.toolRenames } : {}),
    ...createOffsetInterval(runStartedAt, llmPhaseStartAbs, failAbs),
  });
}

export function pushBackendStepToolFailureSpans(
  spans: EvalTraceSpan[],
  runStartedAt: number,
  promptIndex: number,
  stepIndex: number,
  stepStartAbs: number,
  llm: { startAbs: number; endAbs: number },
  toolsPhaseStartAbs: number,
  failAbs: number,
  meta?: StepSpanMeta & { pushAggregateSpan?: boolean },
): void {
  const stepParentId = formatBackendStepSpanId(promptIndex, stepIndex);
  const label = `Step ${stepIndex + 1}`;
  const stepSpan: EvalTraceSpan = {
    id: stepParentId,
    name: label,
    category: "step",
    promptIndex,
    stepIndex,
    status: "error",
    ...createOffsetInterval(runStartedAt, stepStartAbs, failAbs),
  };
  applyStepMeta(stepSpan, { ...meta, status: "error" });
  spans.push(stepSpan);

  const llmSpan: EvalTraceSpan = {
    id: `${stepParentId}-llm`,
    parentId: stepParentId,
    name: formatRecordedLlmSpanName(meta?.modelId),
    category: "llm",
    promptIndex,
    stepIndex,
    status: "ok",
    ...createOffsetInterval(runStartedAt, llm.startAbs, llm.endAbs),
    ...(meta?.cost ? { cost: meta.cost } : {}),
  };
  applyStepMeta(llmSpan, meta);
  spans.push(llmSpan);

  if (meta?.pushAggregateSpan !== false) {
    spans.push({
      id: `${stepParentId}-err`,
      parentId: stepParentId,
      name: "Error",
      category: "error",
      promptIndex,
      stepIndex,
      status: "error",
      ...createOffsetInterval(runStartedAt, toolsPhaseStartAbs, failAbs),
    });
  }
}

export function pushAiSdkTrailingErrorSpan(
  spans: EvalTraceSpan[],
  runStartedAt: number,
  errorPhaseStartAbs: number,
  failAbs: number,
  promptIndex = 0,
): void {
  spans.push({
    id: `eval-ai-err-${failAbs}`,
    name: "Generation error",
    category: "error",
    promptIndex,
    status: "error",
    ...createOffsetInterval(runStartedAt, errorPhaseStartAbs, failAbs),
  });
}

/**
 * Append synthetic run-level connect / tools-list spans.
 *
 * Position is clamped to offset 0 (they happen above the iteration
 * boundary); duration is whatever the observer already preserved.
 * These spans are persistence/timeline-only — they never enter stage
 * derivation evidence.
 */
export function pushRunSetupSpans(
  spans: EvalTraceSpan[],
  setupSpans: readonly EvalTraceSpan[],
): void {
  if (setupSpans.length === 0) return;
  spans.unshift(...setupSpans);
}

export function wrapBackendToolsForTrace<T extends Record<string, unknown>>(
  tools: T,
  params: {
    runStartedAt: number;
    promptIndex: number;
    stepIndex: number;
    spans: EvalTraceSpan[];
    /** The engine's run binding; the eval driver's inner wrapper has none (K13). */
    traceparentFor?: TraceparentFor;
  },
): T {
  const out: Record<string, unknown> = { ...tools };

  for (const name of Object.keys(out)) {
    const raw = out[name] as {
      execute?: (
        input: unknown,
        options?: {
          toolCallId?: string;
          messages?: unknown;
          abortSignal?: AbortSignal;
        },
      ) => unknown;
      _serverId?: string;
      _toolOrigin?: string;
    };
    if (!raw || typeof raw.execute !== "function") {
      continue;
    }

    const origExecute = raw.execute.bind(raw);
    out[name] = {
      ...raw,
      execute: async (
        input: unknown,
        options?: {
          toolCallId?: string;
          messages?: unknown;
          abortSignal?: AbortSignal;
        },
      ) => {
        const startedAt = Date.now();
        const toolCallId =
          typeof options?.toolCallId === "string" &&
          options.toolCallId.length > 0
            ? options.toolCallId
            : `backend-tool-${params.stepIndex}-${startedAt}`;
        let success = true;
        let mcpErrorCode: number | undefined;
        let authChallenge: ToolAuthChallengeFinding | undefined;
        let outcome: { result?: unknown; error?: unknown } = {};
        // What a mock did with this call, read off the connection's responses.
        const mockMarks: MockCallMark[] = [];
        const sent = await attachToolTraceContext(
          params.traceparentFor,
          {
            localSpanId: `backend-tool-${toolCallId}`,
            promptIndex: params.promptIndex,
            toolOrigin: toolOrigin(name, raw),
          },
          options ?? {},
        );
        try {
          const result = await withMockAnswerSink(
            (marks) => mockMarks.push(...marks),
            () =>
              withEngineToolStep(params.stepIndex, () =>
                withRunningToolCall(toolCallId, () =>
                  origExecute(input, sent.traceparent ? sent.options : options),
                ),
              ),
          );
          outcome = { result };
          if (isCallToolResultError(result)) {
            success = false;
            authChallenge = classifyToolAuthChallenge(
              { result },
              { serverId: raw._serverId, toolName: name },
            );
          }
          return result;
        } catch (error) {
          // A pause is not a failure (as in the wrapper above).
          success = pauseReasonOf(error) !== undefined;
          outcome = { error };
          if (!success) mcpErrorCode = extractMcpErrorCode(error);
          authChallenge = classifyToolAuthChallenge(
            { error },
            { serverId: raw._serverId, toolName: name },
          );
          throw error;
        } finally {
          const finishedAt = Date.now();
          const fields = toolSpanFields({
            name,
            tool: raw,
            toolCallId,
            input,
            startedAt,
            outcome,
            abortSignal: options?.abortSignal,
            traceparent: sent.traceparent,
          });
          const toolSpan: EvalTraceSpan = {
            id: `backend-tool-${toolCallId}`,
            parentId: formatBackendStepSpanId(
              params.promptIndex,
              params.stepIndex,
            ),
            name,
            category: "tool",
            promptIndex: params.promptIndex,
            stepIndex: params.stepIndex,
            toolCallId,
            toolName: name,
            serverId: raw._serverId,
            toolOrigin: toolOrigin(name, raw),
            ...(toolConnectionAttribution(raw, input, toolCallId)
              ? {
                  connectionId: toolConnectionAttribution(
                    raw,
                    input,
                    toolCallId,
                  )!.connectionId,
                }
              : {}),
            status: success ? "ok" : "error",
            ...(mcpErrorCode !== undefined ? { mcpErrorCode } : {}),
            ...fields,
            ...createOffsetInterval(params.runStartedAt, startedAt, finishedAt),
          };
          if (authChallenge) {
            annotateToolAuthChallenge(toolSpan, {
              ...authChallenge,
              toolCallId,
              toolName: name,
              ...(raw._serverId ? { serverId: raw._serverId } : {}),
              spanId: toolSpan.id,
              promptIndex: params.promptIndex,
            });
          }
          params.spans.push(toolSpan);
          if (mockMarks.length > 0) {
            params.spans.push(
              mockAnswerSpan(mockMarks, {
                id: `mock-${toolCallId}`,
                parentId: toolSpan.id,
                promptIndex: params.promptIndex,
                stepIndex: params.stepIndex,
                ...(raw._serverId ? { serverId: raw._serverId } : {}),
                startMs: toolSpan.startMs,
                endMs: toolSpan.endMs,
              }),
            );
          }
          if (!success) {
            params.spans.push({
              id: `backend-tool-err-${toolCallId}`,
              parentId: formatBackendStepSpanId(
                params.promptIndex,
                params.stepIndex,
              ),
              name: `${name} error`,
              category: "error",
              promptIndex: params.promptIndex,
              stepIndex: params.stepIndex,
              toolCallId,
              toolName: name,
              serverId: raw._serverId,
              ...(toolConnectionAttribution(raw, input, toolCallId)
                ? {
                    connectionId: toolConnectionAttribution(
                      raw,
                      input,
                      toolCallId,
                    )!.connectionId,
                  }
                : {}),
              status: "error",
              ...(mcpErrorCode !== undefined ? { mcpErrorCode } : {}),
              ...errorSpanFields(fields),
              ...createOffsetInterval(
                params.runStartedAt,
                startedAt,
                finishedAt,
              ),
            });
          }
        }
      },
    };
  }

  return out as T;
}
