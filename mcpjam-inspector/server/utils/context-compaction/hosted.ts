import { createHash } from "node:crypto";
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
  type ContextCompactionSigningKey,
  type ContextCompactionUsage,
  type ContextLengthRefusal,
} from "@mcpjam/sdk/internal/context-compaction";
import { hostedContextCompactionSettings } from "./hosted-settings.js";
import { isRecord, latestUsageAfterRecord } from "./history-metadata.js";
import { TOOL_OUTPUT_TRUST_NOTE } from "../history-provenance.js";
import {
  HISTORY_PROVENANCE_SECRET_ENV,
  resolveSigningKeyRing,
} from "../signing-keys.js";
import { summarizeForCompaction } from "./summary-failure.js";

export {
  hostedContextCompactionFailureTelemetry,
  hostedContextCompactionTelemetry,
} from "./hosted-telemetry.js";

const CONTEXT_COMPACTION_KEY_LABEL = "mcpjam/context-compaction/v1";

export function contextCompactionSigningKeys(
  environment: NodeJS.ProcessEnv = process.env,
): { current?: ContextCompactionSigningKey; accepted: ContextCompactionSigningKey[] } {
  const ring = resolveSigningKeyRing({
    secretEnv: HISTORY_PROVENANCE_SECRET_ENV,
    label: CONTEXT_COMPACTION_KEY_LABEL,
    env: environment,
  });
  if (!ring) return { accepted: [] };
  const key = (value: Buffer): ContextCompactionSigningKey => ({
    id: createHash("sha256").update(value).digest("hex").slice(0, 16),
    secret: value.toString("base64url"),
  });
  return {
    current: key(ring.signing),
    accepted: ring.accepted.map(key),
  };
}

export interface HostedContextCompactionSummary {
  text: string;
  usage?: ContextCompactionUsage;
  cost?: ModelCallCostEvidence;
}

export async function requestHostedContextSummary(args: {
  messages: ModelMessage[];
  tools: readonly { name: string }[];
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
  const toolMap: Record<string, object> = {};
  for (const tool of args.tools) {
    const definition: Record<string, unknown> = { ...tool };
    delete definition.name;
    delete definition.execute;
    toolMap[tool.name] = definition;
  }
  const request = buildContextCompactionSummaryRequest(args.messages, toolMap);
  const tools = Object.entries(request.tools).map(([name, definition]) => ({
    name,
    ...definition,
  }));
  const response = await fetch(
    `${process.env.CONVEX_HTTP_URL}${args.endpointPath}`,
    {
      method: "POST",
      headers: { ...args.headers, "content-type": "application/json" },
      body: JSON.stringify({
        ...args.extraBodyFields,
        mode: "step",
        skipChatIngestion: true,
        model: args.modelId,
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
        tools,
        toolChoice: request.toolChoice,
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
  if (!isRecord(body) || body.ok !== true || !Array.isArray(body.messages)) {
    throw new Error("Context summary request returned an invalid response.");
  }
  let text = "";
  for (const message of body.messages) {
    if (!isRecord(message) || message.role !== "assistant") continue;
    if (typeof message.content === "string") text += message.content;
    else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (isRecord(part) && part.type === "tool-call") {
          throw new Error("Context summary model returned a tool call.");
        }
        if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
          text += part.text;
        }
      }
    }
  }
  if (!text.trim()) throw new Error("Context summary model returned no text.");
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
  return {
    text,
    ...(usage ? { usage } : {}),
    ...(cost ? { cost } : {}),
  };
}

export interface HostedContextCompactionResult {
  messages: ModelMessage[];
  record: ContextCompactionRecord;
  summaryNonce: string;
  newlyCompacted: boolean;
  trigger?: "refusal" | "usage";
  inputTokensBefore?: number;
  summaryTokens?: number;
  usage?: ContextCompactionUsage;
  cost?: ModelCallCostEvidence;
  startedAt?: number;
  endedAt?: number;
}

export interface HostedContextCompactionController {
  readonly enabled: boolean;
  recognizesRefusal(
    refusal: ContextLengthRefusal,
    messageCount: number,
  ): boolean;
  beforeStep(
    messages: ModelMessage[],
    firstStep: boolean,
  ): Promise<HostedContextCompactionResult | undefined>;
  onRefusal(
    messages: ModelMessage[],
    firstStep: boolean,
    refusal: ContextLengthRefusal,
  ): Promise<HostedContextCompactionResult | undefined>;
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
        ? await findLatestRecord(messages, lookup)
        : previousRecord ?? undefined;
    if (existing && covers <= existing.covers) return undefined;
    const previousSummaryNonce = existing
      ? contextCompactionRecordNonce(existing)
      : undefined;
    const summaryInput = buildContextCompactionSummaryInput(
      messages,
      existing,
      covers,
      (record) =>
        ({
          role: "user",
          content: buildContextCompactionSummaryBlock(
            record.summary,
            contextCompactionRecordNonce(record),
          ),
        }) as ModelMessage,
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
    const view = buildCompactedContextView(
      messages,
      record,
      (value) =>
        ({
          role: "user",
          content: buildContextCompactionSummaryBlock(
            value.summary,
            summaryNonce,
          ),
        }) as ModelMessage,
    );
    const previousUsage = findLatestUsage(messages);
    return {
      messages: view.map((message) =>
        stripContextCompactionMetadata(message) as ModelMessage,
      ),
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
      const existing = await findLatestRecord(messages, lookup);
      if (existing) {
        const usage = latestUsageAfterRecord(messages, existing);
        const usageWasAttempted =
          usage !== undefined &&
          lastUsageAttempt?.usage === usage &&
          lastUsageAttempt.messageCount === messages.length;
        const trigger = usage && !usageWasAttempted
          ? contextCompactionTrigger({
              settings,
              compactionsThisTurn,
              usage,
              contextWindowTokens: args.contextWindowTokens,
            })
          : undefined;
        if (trigger === "usage" && usage) {
          lastUsageAttempt = { usage, messageCount: messages.length };
          const compacted = await compact(messages, firstStep, trigger, existing);
          if (compacted) return compacted;
        }
        return {
          messages: buildCompactedContextView(
            messages,
            existing,
            (record) =>
              ({
                role: "user",
                content: buildContextCompactionSummaryBlock(
                  record.summary,
                  contextCompactionRecordNonce(record),
                ),
              }) as ModelMessage,
          ).map((message) =>
            stripContextCompactionMetadata(message) as ModelMessage,
          ),
          record: existing,
          summaryNonce: contextCompactionRecordNonce(existing),
          newlyCompacted: false,
        };
      }
      const usage = findLatestUsage(messages);
      const trigger = contextCompactionTrigger({
        settings,
        compactionsThisTurn,
        usage,
        contextWindowTokens: args.contextWindowTokens,
      });
      if (trigger === "usage" && usage) {
        const usageWasAttempted =
          lastUsageAttempt?.usage === usage &&
          lastUsageAttempt.messageCount === messages.length;
        if (usageWasAttempted) return undefined;
        lastUsageAttempt = { usage, messageCount: messages.length };
      }
      return trigger ? compact(messages, firstStep, trigger, null) : undefined;
    },
    async onRefusal(messages, firstStep, refusal) {
      if (!recognizesRefusal(refusal, messages.length)) return undefined;
      lastRefusalAttemptMessageCount = messages.length;
      return compact(messages, firstStep, "refusal");
    },
  };
}
