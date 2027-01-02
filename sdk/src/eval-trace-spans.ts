import type {
  ModelMessage,
  Telemetry,
  OnStepStartEvent,
  ToolExecutionStartEvent,
  ToolExecutionEndEvent,
  OnStepFinishEvent,
} from "ai";
import type { EvalTraceSpanInput } from "./eval-reporting-types.js";
import type { McpCallSpanFields } from "./mcp-client-manager/mcp-call-fields.js";
import { isToolPolicyBlockResult } from "./contract/tool-policy.js";
import { isCallToolResultError } from "./eval-tool-execution.js";
import {
  extractReportedProviderCost,
  normalizeModelUsage,
  priceModelCall,
  toModelCallCostEvidence,
  type ModelCallCostEvidence,
} from "./usage-cost/index.js";

type MutableSpan = EvalTraceSpanInput;
type SpanStatus = "ok" | "error";

type StepMeta = {
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  messageStartIndex?: number;
  messageEndIndex?: number;
  status?: SpanStatus;
  // GenAI harness metadata. `finishReason` here is the AI SDK's already-canonical
  // value (stop|length|content-filter|tool-calls|error|other|unknown) — no alias
  // mapping needed on this path. `provider` is threaded from the integration config.
  finishReason?: string;
  provider?: string;
  responseId?: string;
  responseTimestamp?: string;
  ttfcMs?: number;
  /** The step's one provider call; set on the llm span alone, never the step. */
  cost?: ModelCallCostEvidence;
};

/**
 * What a step's call cost, as far as the runner can tell: dollars the
 * provider reported to the runner, or unavailable. The server cannot verify
 * an amount the runner sends, so it is recorded as `runner_reported`, never
 * as provider-reported. The runner holds no rates; the backend prices runner
 * usage itself.
 */
export function runnerCallCost(
  usage: unknown,
  providerMetadata: unknown
): ModelCallCostEvidence {
  const normalized = normalizeModelUsage(usage);
  const reported = extractReportedProviderCost(providerMetadata);
  const cost = priceModelCall({
    usage: normalized,
    reported: reported && { ...reported, source: "runner_reported" },
  });
  return toModelCallCostEvidence(cost, {
    usage: normalized,
    usageSource: "runner",
    funding: "customer",
    recordedAt: Date.now(),
  });
}

type ToolMeta = {
  serverId?: string;
  messageStartIndex?: number;
  messageEndIndex?: number;
  status?: SpanStatus;
  /** How the MCP call was made and why it failed. */
  fields?: McpCallSpanFields;
};

/** A finished tool call, as `createEvalSpanIntegration` reports it. */
export type EvalToolCallOutcome = {
  toolName: string;
  toolCallId: string;
  /** Epoch ms the call started. */
  startedAt: number;
  /** The arguments the model sent, for the argument check on a failure. */
  arguments?: unknown;
  result?: unknown;
  error?: unknown;
};

function genSpanId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `span-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function bumpEndMs(startMs: number, endMs: number): number {
  return endMs > startMs ? endMs : startMs + 1;
}

export function normalizeEvalTraceSpans(spans: MutableSpan[]): void {
  for (const s of spans) {
    s.endMs = bumpEndMs(s.startMs, s.endMs);
  }
}

function messageDedupeKey(message: ModelMessage): string {
  const id = (message as { id?: string }).id;
  if (typeof id === "string" && id) return `id:${id}`;
  try {
    return `json:${JSON.stringify(message)}`;
  } catch {
    return `fallthrough:${String((message as { role?: string }).role)}`;
  }
}

/**
 * Append messages skipping duplicates (by stable `id` or JSON identity),
 * matching PromptResult / HostRunner transcript semantics.
 */
export function appendDedupedModelMessages(
  acc: ModelMessage[],
  incoming: ModelMessage[]
): void {
  const seen = new Set(acc.map(messageDedupeKey));
  for (const m of incoming) {
    const key = messageDedupeKey(m);
    if (!seen.has(key)) {
      seen.add(key);
      acc.push(m);
    }
  }
}

/**
 * When `onStepFinish` runs with empty `step.response.messages` but `generateText` still
 * reports messages on `result.steps`, fill missing `messageStartIndex` / `messageEndIndex`
 * so timeline rows and transcript slices align with stored trace messages.
 *
 * `baseMessagesLength` is the count of messages before the first step's response messages
 * in the stored trace (HostRunner uses `[userMessage, ...result.response.messages]` → 1).
 */
export function patchEvalSpansMessageRangesFromSteps(
  spans: EvalTraceSpanInput[],
  baseMessagesLength: number,
  steps:
    | ReadonlyArray<{ response?: { messages?: ModelMessage[] } } | undefined>
    | undefined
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

    for (const span of spans) {
      if (span.stepIndex !== stepIndex) {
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

export type EvalSpanSink = {
  onStepStart: (
    stepNumber: number,
    startMsHint?: number,
    meta?: StepMeta
  ) => void;
  onToolStart: (
    toolCallId: string,
    toolName: string,
    stepNumber?: number,
    stepStartMsHint?: number,
    meta?: ToolMeta
  ) => void;
  onToolEnd: (toolCallId: string, meta?: ToolMeta) => void;
  /** Drop a started tool span: the call never executed (policy refusal). */
  discardTool: (toolCallId: string) => void;
  onStepFinish: (
    stepNumber?: number,
    startMsHint?: number,
    meta?: StepMeta
  ) => void;
  finalizeFailure: (errorLabel?: string) => void;
  recordToolRenames: (
    renames: NonNullable<EvalTraceSpanInput["toolRenames"]>
  ) => void;
  getSpans: () => EvalTraceSpanInput[];
};

/**
 * Records eval timeline spans for a single HostRunner.run() run.
 * Times are relative to runStartedAt via rel().
 */
/**
 * AI SDK telemetry integration that records eval timeline spans.
 *
 * Uses the native `onStepStart`, `onToolExecutionStart`, `onToolExecutionEnd`,
 * and `onStepEnd` lifecycle hooks. Step events carry `stepNumber`; AI SDK 7's
 * tool-execution events do not, so a tool is attributed to the step that
 * started most recently — tools execute inside the step that called them.
 * Either way the step is the SDK's own, avoiding the synthetic-step-number
 * bugs that arise when the execute-wrapper fallback passes `undefined`.
 *
 * The hook names matter: AI SDK 7 never calls the v6 `onToolCallStart` /
 * `onToolCallFinish`, so an integration still using them records no tool
 * spans at all, without an error.
 *
 * Message range indices are NOT set here; call `patchEvalSpansMessageRangesFromSteps`
 * after `generateText` resolves to fill them from `result.steps`.
 */
export function createEvalSpanIntegration(options: {
  /** Returns milliseconds elapsed since the prompt started. */
  rel: () => number;
  /** Map from tool name → serverId for tool span metadata. */
  serverIdByTool?: Map<string, string>;
  /**
   * Logical provider (OTel `gen_ai.provider.name`, e.g. "anthropic"). Threaded
   * from the caller's model config — the AI SDK step event does not expose it.
   */
  provider?: string;
  /** The MCP call fields for a finished tool call, spread onto its span. */
  describeCall?: (call: EvalToolCallOutcome) => McpCallSpanFields;
}): Telemetry & {
  recordToolRenames: (
    renames: NonNullable<EvalTraceSpanInput["toolRenames"]>
  ) => void;
  getSpans: () => EvalTraceSpanInput[];
  finalizeFailure: (errorLabel?: string) => void;
} {
  const { rel, serverIdByTool, provider, describeCall } = options;
  const sink = createEvalSpanSink(rel);
  let currentStepNumber: number | undefined;
  const toolStartedAt = new Map<string, number>();

  return {
    recordToolRenames: sink.recordToolRenames,
    onStepStart(event: OnStepStartEvent) {
      currentStepNumber = event.stepNumber;
      sink.onStepStart(event.stepNumber, rel(), {
        modelId: event.modelId,
      });
    },

    onToolExecutionStart(event: ToolExecutionStartEvent) {
      const toolName = event.toolCall.toolName;
      toolStartedAt.set(event.toolCall.toolCallId, Date.now());
      sink.onToolStart(
        event.toolCall.toolCallId,
        toolName,
        currentStepNumber,
        undefined,
        { serverId: serverIdByTool?.get(toolName) }
      );
    },

    onToolExecutionEnd(event: ToolExecutionEndEvent) {
      const { toolCallId, toolName } = event.toolCall;
      const startedAt = toolStartedAt.get(toolCallId) ?? Date.now();
      toolStartedAt.delete(toolCallId);
      // A policy refusal is not an executed call: no MCP request was made, so
      // it gets no tool span and cannot read as a tool error — the rule the
      // hosted trace capture applies to the same marker.
      if (
        event.toolOutput.type === "tool-result" &&
        isToolPolicyBlockResult(event.toolOutput.output)
      ) {
        sink.discardTool(event.toolCall.toolCallId);
        return;
      }
      // A result with `isError: true` is a call the tool ran and reported as
      // failed, so its span fails too, as the hosted trace capture records it.
      const succeeded =
        event.toolOutput.type === "tool-result" &&
        !isCallToolResultError(event.toolOutput.output);
      const outcome =
        event.toolOutput.type === "tool-result"
          ? { result: event.toolOutput.output }
          : { error: event.toolOutput.error };
      sink.onToolEnd(toolCallId, {
        status: succeeded ? "ok" : "error",
        fields: describeCall?.({
          toolName,
          toolCallId,
          startedAt,
          arguments: event.toolCall.input,
          ...outcome,
        }),
      });
    },

    onStepEnd(event: OnStepFinishEvent) {
      const responseTimestamp =
        event.response?.timestamp instanceof Date
          ? event.response.timestamp.toISOString()
          : undefined;
      sink.onStepFinish(event.stepNumber, undefined, {
        modelId: event.response?.modelId ?? event.model?.modelId,
        inputTokens: event.usage?.inputTokens,
        outputTokens: event.usage?.outputTokens,
        totalTokens: event.usage?.totalTokens,
        status: "ok",
        // AI SDK `finishReason` is already in the canonical vocabulary.
        finishReason: event.finishReason,
        provider,
        responseId: event.response?.id,
        responseTimestamp,
        cost: runnerCallCost(event.usage, event.providerMetadata),
      });
    },

    finalizeFailure(errorLabel?: string) {
      sink.finalizeFailure(errorLabel);
    },

    getSpans() {
      return sink.getSpans();
    },
  };
}

export function createEvalSpanSink(rel: () => number): EvalSpanSink {
  const recordedSpans: MutableSpan[] = [];
  let activeStep: {
    stepNumber: number;
    stepSpan: MutableSpan;
    llmSpan: MutableSpan;
    llmOpen: boolean;
  } | null = null;
  let nextSyntheticStepNumber = 0;
  let lastFinishedStepNumber: number | null = null;
  const pendingToolSpans = new Map<string, MutableSpan>();

  function applyStepMeta(span: MutableSpan, meta?: StepMeta): void {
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
    if (typeof meta.ttfcMs === "number") {
      span.ttfcMs = meta.ttfcMs;
    }
  }

  function applyToolMeta(span: MutableSpan, meta?: ToolMeta): void {
    if (!meta) {
      return;
    }

    if (typeof meta.serverId === "string" && meta.serverId.length > 0) {
      span.serverId = meta.serverId;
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
    if (meta.fields) {
      Object.assign(span, meta.fields);
    }
  }

  function applyStepMetaToChildren(stepSpanId: string, meta?: StepMeta): void {
    if (
      !meta ||
      typeof meta.messageStartIndex !== "number" ||
      typeof meta.messageEndIndex !== "number"
    ) {
      return;
    }

    for (const span of recordedSpans) {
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

  function closeLlmIfOpen(atMs = rel()): void {
    if (!activeStep || !activeStep.llmOpen) {
      return;
    }
    activeStep.llmSpan.endMs = bumpEndMs(activeStep.llmSpan.startMs, atMs);
    activeStep.llmOpen = false;
  }

  function finalizeActiveStep(atMs = rel()): void {
    if (!activeStep) {
      return;
    }

    closeLlmIfOpen(atMs);
    activeStep.stepSpan.endMs = bumpEndMs(activeStep.stepSpan.startMs, atMs);
    lastFinishedStepNumber = activeStep.stepNumber;
    nextSyntheticStepNumber = Math.max(
      nextSyntheticStepNumber,
      activeStep.stepNumber + 1
    );
    activeStep = null;
  }

  function openStep(stepNumber: number, startMs: number) {
    const stepId = genSpanId();
    const llmId = genSpanId();
    const stepSpan: MutableSpan = {
      id: stepId,
      name: `Step ${stepNumber + 1}`,
      category: "step",
      startMs,
      endMs: startMs,
      promptIndex: 0,
      stepIndex: stepNumber,
      status: "ok",
    };
    const llmSpan: MutableSpan = {
      id: llmId,
      parentId: stepId,
      name: "Model",
      category: "llm",
      startMs,
      endMs: startMs,
      promptIndex: 0,
      stepIndex: stepNumber,
      status: "ok",
    };
    recordedSpans.push(stepSpan, llmSpan);
    activeStep = { stepNumber, stepSpan, llmSpan, llmOpen: true };
    lastFinishedStepNumber = null;
    nextSyntheticStepNumber = Math.max(nextSyntheticStepNumber, stepNumber + 1);
    return activeStep;
  }

  function ensureActiveStep(stepNumber?: number, startMsHint?: number) {
    const resolvedStepNumber = stepNumber ?? nextSyntheticStepNumber;
    if (activeStep?.stepNumber === resolvedStepNumber) {
      return activeStep;
    }

    if (activeStep) {
      finalizeActiveStep(startMsHint ?? rel());
    }

    const startMs = Math.max(0, startMsHint ?? rel());
    return openStep(resolvedStepNumber, startMs);
  }

  return {
    recordToolRenames(renames) {
      if (activeStep) activeStep.llmSpan.toolRenames = renames;
    },
    onStepStart(stepNumber: number, startMsHint?: number, meta?: StepMeta) {
      const step = ensureActiveStep(stepNumber, startMsHint);
      applyStepMeta(step.stepSpan, meta);
      applyStepMeta(step.llmSpan, meta);
    },

    onToolStart(
      toolCallId: string,
      toolName: string,
      stepNumber?: number,
      stepStartMsHint?: number,
      meta?: ToolMeta
    ) {
      if (pendingToolSpans.has(toolCallId)) {
        return;
      }

      const step = ensureActiveStep(stepNumber, stepStartMsHint);
      const t = rel();
      closeLlmIfOpen(t);
      const toolSpan: MutableSpan = {
        id: genSpanId(),
        parentId: step.stepSpan.id,
        name: toolName,
        category: "tool",
        startMs: t,
        endMs: t,
        promptIndex: 0,
        stepIndex: step.stepNumber,
        toolCallId,
        toolName,
        status: "ok",
      };
      applyToolMeta(toolSpan, meta);
      recordedSpans.push(toolSpan);
      pendingToolSpans.set(toolCallId, toolSpan);
    },

    onToolEnd(toolCallId: string, meta?: ToolMeta) {
      const toolSpan = pendingToolSpans.get(toolCallId);
      if (!toolSpan) {
        return;
      }
      const t = rel();
      toolSpan.endMs = bumpEndMs(toolSpan.startMs, t);
      applyToolMeta(toolSpan, meta);
      pendingToolSpans.delete(toolCallId);
    },

    discardTool(toolCallId: string) {
      const toolSpan = pendingToolSpans.get(toolCallId);
      if (!toolSpan) return;
      pendingToolSpans.delete(toolCallId);
      const index = recordedSpans.indexOf(toolSpan);
      if (index !== -1) recordedSpans.splice(index, 1);
    },

    onStepFinish(stepNumber?: number, startMsHint?: number, meta?: StepMeta) {
      if (
        !activeStep &&
        stepNumber != null &&
        stepNumber === lastFinishedStepNumber
      ) {
        return;
      }

      const step = ensureActiveStep(stepNumber, startMsHint);
      const { cost, ...shared } = meta ?? {};
      applyStepMeta(step.stepSpan, shared);
      applyStepMeta(step.llmSpan, shared);
      if (cost) step.llmSpan.cost = cost;
      applyStepMetaToChildren(step.stepSpan.id, shared);
      finalizeActiveStep(rel());
    },

    finalizeFailure(errorLabel?: string) {
      const t = rel();
      for (const [, toolSpan] of pendingToolSpans) {
        toolSpan.endMs = bumpEndMs(toolSpan.startMs, t);
        toolSpan.status = "error";
      }
      pendingToolSpans.clear();
      if (activeStep) {
        activeStep.stepSpan.status = "error";
        if (activeStep.llmOpen) {
          activeStep.llmSpan.status = "error";
        }
      }
      finalizeActiveStep(t);
      recordedSpans.push({
        id: genSpanId(),
        name: errorLabel?.trim() ? errorLabel : "error",
        category: "error",
        startMs: t,
        endMs: bumpEndMs(t, t),
        promptIndex: 0,
        status: "error",
      });
      normalizeEvalTraceSpans(recordedSpans);
    },

    getSpans(): EvalTraceSpanInput[] {
      normalizeEvalTraceSpans(recordedSpans);
      return recordedSpans.map((s) => ({ ...s }));
    },
  };
}
