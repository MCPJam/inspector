import type { ModelMessage } from "ai";
import {
  parseModelCallCostEvidence,
  type ModelCallCostEvidence,
} from "@mcpjam/sdk/browser";
import {
  buildCompactedContextView,
  buildContextCompactionSummaryInput,
  buildContextCompactionSummaryRequest,
  buildContextCompactionSummaryBlock,
  canCompactThisTurn,
  contextCompactionTrigger,
  contextCompactionRecordNonce,
  contextCompactionSystemPromptLine,
  createContextCompactionRecord,
  findCompactionCut,
  findLatestRecord,
  findLatestUsage,
  signContextCompactionRecord,
  stripContextCompactionMetadata,
  CONTEXT_COMPACTION_SYSTEM_PROMPT_LINE,
  type ContextCompactionRecord,
  type ContextCompactionSettings,
  type ContextCompactionUsage,
  type ContextLengthRefusal,
} from "@mcpjam/sdk/internal/context-compaction";
import { hostedContextCompactionSettings } from "./hosted-settings.js";
import { isRecord, latestUsageAfterRecord } from "./history-metadata.js";
import { TOOL_OUTPUT_TRUST_NOTE } from "../history-provenance.js";
import { summarizeForCompaction } from "./summary-failure.js";
import { contextCompactionSigningKeys } from "./hosted-signing.js";

export { contextCompactionSigningKeys };
export { hostedContextCompactionTelemetry } from "./hosted-telemetry.js";

export interface HostedContextCompactionSummary {
  text: string;
  usage?: ContextCompactionUsage;
  cost?: ModelCallCostEvidence;
}

export class HostedContextCompactionSummaryError extends Error {
  constructor(message: string, readonly usage?: ContextCompactionUsage,
    readonly cost?: ModelCallCostEvidence) {
    super(message);
  }
}

const compactionSummaryMessage = (
  record: ContextCompactionRecord,
  nonce = contextCompactionRecordNonce(record),
): ModelMessage =>
  ({
    role: "user",
    content: buildContextCompactionSummaryBlock(record.summary, nonce),
  }) as ModelMessage;

function compactedContextMessages(
  messages: ModelMessage[],
  record: ContextCompactionRecord,
  summaryNonce = contextCompactionRecordNonce(record),
): ModelMessage[] {
  return buildCompactedContextView(messages, record, (value) =>
    compactionSummaryMessage(value, summaryNonce),
  ).map((message) => stripContextCompactionMetadata(message) as ModelMessage);
}

export async function requestHostedContextSummary(args: {
  messages: ModelMessage[];
  modelId: string;
  endpointPath: string;
  headers: Record<string, string>;
  turnId: string;
  promptIndex: number;
  stepIndex: number;
  extraBodyFields?: Record<string, unknown>;
  temperature?: number;
  signal?: AbortSignal;
  summaryNonce?: string;
}): Promise<HostedContextCompactionSummary> {
  const request = buildContextCompactionSummaryRequest(args.messages);
  const summaryBodyFields = { ...args.extraBodyFields };
  delete summaryBodyFields.tools;
  delete summaryBodyFields.toolChoice;
  const response = await fetch(
    `${process.env.CONVEX_HTTP_URL}${args.endpointPath}`,
    {
      method: "POST",
      headers: { ...args.headers, "content-type": "application/json" },
      body: JSON.stringify({
        ...summaryBodyFields,
        mode: "step",
        skipChatIngestion: true,
        model:
          typeof args.extraBodyFields?.model === "string"
            ? args.extraBodyFields.model
            : args.modelId,
        turnId: args.turnId,
        promptIndex: args.promptIndex,
        stepIndex: args.stepIndex,
        messages: JSON.stringify(request.messages),
        systemPrompt: [
          args.summaryNonce
            ? contextCompactionSystemPromptLine(args.summaryNonce)
            : CONTEXT_COMPACTION_SYSTEM_PROMPT_LINE,
          TOOL_OUTPUT_TRUST_NOTE,
        ].join("\n\n"),
        ...(args.temperature !== undefined
          ? { temperature: args.temperature }
          : {}),
      }),
      ...(args.signal ? { signal: args.signal } : {}),
    },
  );
  if (!response.ok) {
    throw new Error(`Context summary request failed with HTTP ${response.status}.`);
  }
  const body: unknown = await response.json();
  if (!isRecord(body)) {
    throw new HostedContextCompactionSummaryError(
      "Context summary request returned an invalid response.",
    );
  }
  const usageValue = isRecord(body.usage) ? body.usage : undefined;
  const usage =
    usageValue &&
    typeof usageValue.inputTokens === "number" &&
    typeof usageValue.outputTokens === "number"
      ? {
          inputTokens: usageValue.inputTokens,
          outputTokens: usageValue.outputTokens,
        }
      : undefined;
  const cost = parseModelCallCostEvidence(body.cost);
  const fail = (message: string) =>
    new HostedContextCompactionSummaryError(message, usage, cost);
  if (body.ok !== true || !Array.isArray(body.messages)) {
    throw fail("Context summary request returned an invalid response.");
  }
  let text = "";
  for (const message of body.messages) {
    if (!isRecord(message) || message.role !== "assistant") continue;
    if (typeof message.content === "string") text += message.content;
    else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (isRecord(part) && part.type === "tool-call") {
          throw fail("Context summary model returned a tool call.");
        }
        if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
          text += part.text;
        }
      }
    }
  }
  if (!text.trim()) throw fail("Context summary model returned no text.");
  return {
    text,
    ...(usage ? { usage } : {}),
    ...(cost ? { cost } : {}),
  };
}

export interface HostedContextCompactionResult
  extends Omit<HostedContextCompactionSummary, "text"> {
  messages: ModelMessage[];
  record: ContextCompactionRecord;
  summaryNonce: string;
  newlyCompacted: boolean;
  trigger?: "refusal" | "usage";
  inputTokensBefore?: number;
  summaryTokens?: number;
  startedAt?: number;
  endedAt?: number;
}

type HostedContextCompactionStep = (
  messages: ModelMessage[], firstStep: boolean
) => Promise<HostedContextCompactionResult | undefined>;

export interface HostedContextCompactionController {
  readonly enabled: boolean;
  recognizesRefusal(refusal: ContextLengthRefusal, messageCount: number): boolean;
  beforeStep: HostedContextCompactionStep;
  onRefusal: HostedContextCompactionStep;
}

export function createHostedContextCompactionController(args: {
  settings?: ContextCompactionSettings;
  environment?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  contextWindowTokens?: number;
  isGuest?: boolean;
  sponsored?: boolean;
  hostedHistory?: boolean;
  hostedMode?: boolean;
  projectId?: string;
  chatSessionId?: string;
  signingKeys?: ReturnType<typeof contextCompactionSigningKeys>;
  summarize: (
    messages: ModelMessage[],
    summaryNonce?: string,
  ) => Promise<HostedContextCompactionSummary>;
}): HostedContextCompactionController {
  const settings = hostedContextCompactionSettings(args.environment, args.settings);
  const enabled = settings.enabled && !args.isGuest && !args.sponsored;
  const requireSignature = Boolean(args.hostedMode && args.hostedHistory);
  const signingKeys = args.signingKeys ?? contextCompactionSigningKeys(args.environment);
  let compactionsThisTurn = 0;
  let lastUsageAttempt: {
    usage: ContextCompactionUsage;
    messageCount: number;
  } | undefined;
  let lastRefusalAttemptMessageCount: number | undefined;
  const lookup = {
    ...(args.projectId && args.chatSessionId
      ? { projectId: args.projectId, chatId: args.chatSessionId }
      : {}),
    ...(requireSignature
      ? { keys: signingKeys.accepted, requireSignature: true }
    : {}),
  };

  async function findLatestUsableRecord(
    messages: ModelMessage[],
  ): Promise<ContextCompactionRecord | undefined> {
    const record = await findLatestRecord(messages, lookup);
    if (!record) return undefined;
    try {
      compactedContextMessages(messages, record);
    } catch (error) {
      if (
        error instanceof RangeError &&
        error.message === "Compaction cut cannot separate a tool call from its result."
      ) {
        return undefined;
      }
      throw error;
    }
    return record;
  }

  async function compact(
    messages: ModelMessage[],
    firstStep: boolean,
    trigger: "refusal" | "usage",
    previousRecord?: ContextCompactionRecord | null,
  ): Promise<HostedContextCompactionResult | undefined> {
    if (!canCompactThisTurn(settings, compactionsThisTurn)) return undefined;
    const covers = findCompactionCut(messages, firstStep);
    if (covers < 1) return undefined;
    const existing =
      previousRecord === undefined
        ? await findLatestUsableRecord(messages)
        : previousRecord ?? undefined;
    if (existing && covers <= existing.covers) return undefined;
    const previousSummaryNonce = existing
      ? contextCompactionRecordNonce(existing)
      : undefined;
    const summaryInput = buildContextCompactionSummaryInput(
      messages,
      existing,
      covers,
      compactionSummaryMessage,
    );
    const { summary, startedAt } = await summarizeForCompaction(
      () => args.summarize(summaryInput, previousSummaryNonce),
      trigger,
      args.signal,
    );
    const endedAt = Date.now();
    const created = await createContextCompactionRecord(
      messages,
      summary.text,
      covers,
    );
    const binding =
      args.projectId && args.chatSessionId
        ? { projectId: args.projectId, chatId: args.chatSessionId }
        : undefined;
    const record = requireSignature && signingKeys.current && binding
      ? await signContextCompactionRecord(
          created,
          signingKeys.current,
          binding,
        )
      : created;
    compactionsThisTurn += 1;
    const summaryNonce = contextCompactionRecordNonce(record);
    const previousUsage = findLatestUsage(messages);
    return {
      messages: compactedContextMessages(messages, record, summaryNonce),
      record,
      summaryNonce,
      newlyCompacted: true,
      trigger,
      ...(previousUsage
        ? { inputTokensBefore: previousUsage.inputTokens + previousUsage.outputTokens }
        : {}),
      ...(summary.usage?.outputTokens !== undefined
        ? { summaryTokens: summary.usage.outputTokens }
        : {}),
      ...(summary.usage ? { usage: summary.usage } : {}),
      ...(summary.cost ? { cost: summary.cost } : {}),
      startedAt,
      endedAt,
    };
  }

  function recognizesRefusal(
    refusal: ContextLengthRefusal,
    messageCount: number,
  ): boolean {
    return (
      enabled &&
      lastRefusalAttemptMessageCount !== messageCount &&
      contextCompactionTrigger({
        settings,
        compactionsThisTurn,
        refusal,
      }) === "refusal"
    );
  }

  return {
    enabled,
    recognizesRefusal,
    async beforeStep(messages, firstStep) {
      if (!enabled) return undefined;
      const existing = await findLatestUsableRecord(messages);
      const usage = existing
        ? latestUsageAfterRecord(messages, existing)
        : findLatestUsage(messages);
      if (
        usage &&
        !(
          lastUsageAttempt?.usage === usage &&
          lastUsageAttempt?.messageCount === messages.length
        ) &&
        contextCompactionTrigger({
            settings,
            compactionsThisTurn,
            usage,
            contextWindowTokens: args.contextWindowTokens,
          }) === "usage"
      ) {
        lastUsageAttempt = { usage, messageCount: messages.length };
        const compacted = await compact(
          messages,
          firstStep,
          "usage",
          existing ?? null,
        );
        if (compacted) return compacted;
      }
      if (!existing) return undefined;
      return {
        messages: compactedContextMessages(messages, existing),
        record: existing,
        summaryNonce: contextCompactionRecordNonce(existing),
        newlyCompacted: false,
      };
    },
    async onRefusal(messages, firstStep) {
      lastRefusalAttemptMessageCount = messages.length;
      return compact(messages, firstStep, "refusal");
    },
  };
}
