import {
  findToolCallRetries,
  MATCH_OPTIONS_DEFAULTS,
  pairToolCalls,
  type EvalMatchOptions,
} from "@mcpjam/sdk/matchers";
import { isSkillToolName } from "@/shared/eval-matching";
import { isMcpResourceToolName } from "@/shared/mcp-resource-tools";
import { extractToolCallsFromConversation } from "@/shared/eval-tool-call-projection";
import type { EvalTraceSpan } from "@/shared/eval-trace";

export type ToolCallComparisonOptions = EvalMatchOptions & {
  isNegativeTest?: boolean;
};

export type ToolCallPayloadSource = {
  toolName: string;
  arguments: unknown;
  toolCallId?: string;
  failed?: boolean;
};

type TracePart = Record<string, unknown>;

export type ToolCallPayloadItem = {
  key: string;
  ordinal: number;
  toolName: string;
  expectedToolName?: string;
  actualToolName?: string;
  hasCall: boolean;
  hasRequest: boolean;
  request: unknown;
  hasExpectation: boolean;
  expectation: unknown;
  failed: boolean;
  hasOutput: boolean;
  output: unknown;
  fullRecord?: unknown;
  argumentsUnverified?: true;
  comparison?:
    | "matched"
    | "argument-mismatch"
    | "missing"
    | "unexpected"
    | "extra-limit";
};

function asRecord(value: unknown): TracePart | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as TracePart)
    : undefined;
}

function hasOwn(value: TracePart | undefined, key: string): boolean {
  return Boolean(value && Object.prototype.hasOwnProperty.call(value, key));
}

function getTraceParts(
  messages: readonly unknown[],
  type: "tool-call" | "tool-result",
): TracePart[] {
  const parts: TracePart[] = [];
  for (const message of messages) {
    const content = asRecord(message)?.content;
    if (!Array.isArray(content)) continue;
    for (const item of content) {
      const part = asRecord(item);
      if (part?.type === type) parts.push(part);
    }
  }
  return parts;
}

function prioritizeResultContent(value: unknown): unknown {
  const record = asRecord(value);
  if (
    !record ||
    (!hasOwn(record, "content") && !hasOwn(record, "structuredContent"))
  )
    return value;
  const priority = (key: string) =>
    key === "content" || key === "structuredContent" ? 0 : 1;
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => priority(a) - priority(b)),
  );
}

function resultData(result?: TracePart) {
  const output = asRecord(result?.output);
  const key = ["result", "output", "error", "errorText"].find((key) =>
    hasOwn(result, key),
  );
  const value =
    key === "output" && output?.type === "json" && hasOwn(output, "value")
      ? output.value
      : key
        ? result?.[key]
        : undefined;
  return {
    value: prioritizeResultContent(value),
    hasOutput: key !== undefined,
    fullRecord: result,
  };
}

function isErrorPayload(value: unknown): boolean {
  const record = asRecord(value);
  return (
    record?.isError === true ||
    (typeof record?.type === "string" && record.type.startsWith("error-"))
  );
}

function isFailedResult(result: TracePart | undefined): boolean {
  return Boolean(
    result?.isError === true ||
      result?.error != null ||
      result?.errorText != null ||
      isErrorPayload(result?.output) ||
      isErrorPayload(result?.result),
  );
}

function matchableCallIndices(
  expected: readonly ToolCallPayloadSource[],
  actual: readonly ToolCallPayloadSource[],
  traceSpans: readonly EvalTraceSpan[],
): number[] | null {
  const expectedNames = new Set(expected.map(({ toolName }) => toolName));
  const toolSpans = traceSpans.filter(({ category }) => category === "tool");
  const indices: number[] = [];
  for (const [index, { toolName, toolCallId }] of actual.entries()) {
    if (
      (isSkillToolName(toolName) || isMcpResourceToolName(toolName)) &&
      !expectedNames.has(toolName)
    ) {
      // The span can use a model-facing alias for the same call.
      const byId = toolCallId
        ? toolSpans.filter((span) => span.toolCallId === toolCallId)
        : [];
      const hasSameNameCall = actual.some(
        (call, i) => i !== index && call.toolName === toolName,
      );
      const spans =
        byId.length || hasSameNameCall
          ? byId
          : toolSpans.filter(
              (span) => !span.toolCallId && span.toolName === toolName,
            );
      const origins = new Set(spans.map(({ toolOrigin }) => toolOrigin));
      if (origins.size !== 1) return null;
      if (origins.has("builtin")) continue;
      if (!origins.has("mcp") && !origins.has("native")) return null;
    }
    indices.push(index);
  }
  return indices;
}

function compareCalls(
  expected: readonly ToolCallPayloadSource[],
  actual: readonly ToolCallPayloadSource[],
  options: ToolCallComparisonOptions | null,
  traceSpans: readonly EvalTraceSpan[],
): {
  expectedCall?: ToolCallPayloadSource;
  argumentsUnverified?: true;
  comparison?: ToolCallPayloadItem["comparison"];
}[] {
  const matchableIndices =
    options && matchableCallIndices(expected, actual, traceSpans);
  const rows: ReturnType<typeof compareCalls> = actual.map(() => ({}));
  if (!options || !matchableIndices) {
    return rows;
  }
  if (options.isNegativeTest) {
    for (const index of matchableIndices) rows[index].comparison = "unexpected";
    return rows;
  }
  const matchableCalls = matchableIndices.map((index) => actual[index]);
  const retries = findToolCallRetries(matchableCalls);
  const retriedIndices = new Set(retries.map(({ actualIndex }) => actualIndex));
  const gradedIndices = matchableCalls.flatMap((_, index) =>
    retriedIndices.has(index) ? [] : [index],
  );
  const {
    expectedToActual,
    argumentMismatchExpected,
    unverifiedArgumentPairs,
  } = pairToolCalls(
    expected,
    gradedIndices.map((index) => matchableCalls[index]),
    options.toolCallOrder ?? MATCH_OPTIONS_DEFAULTS.toolCallOrder,
    options.argumentMatching ?? MATCH_OPTIONS_DEFAULTS.argumentMatching,
  );
  const mismatches = new Set(argumentMismatchExpected);
  const extraLimit =
    options.maxExtraToolCalls === undefined
      ? options.allowExtraToolCalls === false
        ? 0
        : null
      : options.maxExtraToolCalls;
  const overLimit =
    extraLimit !== null &&
    gradedIndices.length - expectedToActual.size > extraLimit;
  if (overLimit) {
    for (const index of gradedIndices) {
      rows[matchableIndices[index]].comparison = "extra-limit";
    }
  }
  for (const [expectedIndex, gradedIndex] of expectedToActual) {
    rows[matchableIndices[gradedIndices[gradedIndex]]] = {
      expectedCall: expected[expectedIndex],
      comparison: mismatches.has(expectedIndex)
        ? "argument-mismatch"
        : "matched",
    };
  }
  for (const [expectedIndex, gradedIndex] of unverifiedArgumentPairs) {
    const row = rows[matchableIndices[gradedIndices[gradedIndex]]];
    row.expectedCall = expected[expectedIndex];
    row.argumentsUnverified = true;
  }
  for (const { actualIndex, retriedByIndex } of [...retries].reverse()) {
    rows[matchableIndices[actualIndex]] = {
      expectedCall: rows[matchableIndices[retriedByIndex]].expectedCall,
    };
  }
  expected.forEach((expectedCall, index) => {
    if (!expectedToActual.has(index) && !unverifiedArgumentPairs.has(index))
      rows.push({ expectedCall, comparison: "missing" });
  });
  return rows;
}

export function resolveToolCallPayloads({
  expected,
  actual,
  traceMessages,
  traceSpans = [],
  excludedCallIds = [],
  comparisonOptions = {},
}: {
  expected: readonly ToolCallPayloadSource[];
  actual: readonly ToolCallPayloadSource[];
  traceMessages: readonly unknown[];
  traceSpans?: readonly EvalTraceSpan[];
  excludedCallIds?: readonly string[];
  comparisonOptions?: ToolCallComparisonOptions | null;
}): ToolCallPayloadItem[] {
  const excludedIds = new Set(excludedCallIds);
  const traceCalls = getTraceParts(traceMessages, "tool-call").filter(
    (call) =>
      typeof call.toolCallId !== "string" || !excludedIds.has(call.toolCallId),
  );
  const traceResults = getTraceParts(traceMessages, "tool-result").filter(
    (result) =>
      typeof result.toolCallId !== "string" ||
      !excludedIds.has(result.toolCallId),
  );
  // The saved call list omits grading-only metadata. Recover it from the trace.
  const inexactCallIds = new Set(
    comparisonOptions
      ? extractToolCallsFromConversation({ messages: traceMessages }).flatMap(
          ({ toolCallId, inexactArguments }) =>
            toolCallId && inexactArguments ? [toolCallId] : [],
        )
      : [],
  );
  const gradedActual = actual.map((call) =>
    call.toolCallId && inexactCallIds.has(call.toolCallId)
      ? { ...call, inexactArguments: true }
      : call,
  );
  const rows = compareCalls(
    expected,
    gradedActual,
    comparisonOptions,
    traceSpans,
  );
  const resultsHaveIds = traceResults.some(
    (result) => typeof result.toolCallId === "string",
  );
  const actualIds = new Set(actual.map(({ toolCallId }) => toolCallId));

  return rows.map(({ expectedCall, comparison, argumentsUnverified }, ordinal) => {
    const actualCall = actual[ordinal];
    const actualTraceIndex = actualCall?.toolCallId
      ? traceCalls.findIndex(
          (call) => call.toolCallId === actualCall.toolCallId,
        )
      : -1;
    const positionalCall = traceCalls[ordinal];
    const canUsePosition =
      actual.length === traceCalls.length &&
      positionalCall?.toolName === actualCall?.toolName &&
      !(typeof positionalCall?.toolCallId === "string" &&
        actualIds.has(positionalCall.toolCallId));
    const traceIndex = !actualCall
      ? -1
      : actualCall.toolCallId
        ? actualTraceIndex
        : canUsePosition
          ? ordinal
          : -1;
    const traceCall = traceCalls[traceIndex];
    const identity =
      typeof traceCall?.toolCallId === "string"
        ? traceCall.toolCallId
        : actualCall?.toolCallId;
    let traceResult = identity
      ? traceResults.find((result) => result.toolCallId === identity)
      : undefined;

    if (
      !traceResult &&
      !resultsHaveIds &&
      traceResults.length === traceCalls.length &&
      traceIndex >= 0
    ) {
      traceResult = traceResults[traceIndex];
    } else if (
      !traceResult &&
      !identity &&
      !resultsHaveIds &&
      traceCalls.length === 0 &&
      traceResults.length === actual.length
    ) {
      traceResult = traceResults[ordinal];
    }

    const hasTraceRequest = hasOwn(traceCall, "input");
    const hasActualRequest = hasOwn(asRecord(actualCall), "arguments");
    const comparedArguments =
      comparison === "matched" || comparison === "argument-mismatch";
    const recorded = resultData(traceResult);
    const callId = identity ?? `ordinal-${traceIndex}`;

    return {
      key: `${callId}-${ordinal}`,
      ordinal,
      toolName:
        (typeof traceCall?.toolName === "string" && traceCall.toolName) ||
        actualCall?.toolName ||
        expectedCall?.toolName ||
        "Unknown tool",
      expectedToolName: expectedCall?.toolName,
      actualToolName:
        (typeof traceCall?.toolName === "string" && traceCall.toolName) ||
        actualCall?.toolName,
      hasCall: Boolean(traceCall || actualCall),
      hasRequest: comparedArguments || hasTraceRequest || hasActualRequest,
      request: comparedArguments
        ? actualCall?.arguments ?? {}
        : hasTraceRequest
          ? traceCall.input
          : actualCall?.arguments,
      hasExpectation: Boolean(expectedCall),
      expectation: expectedCall?.arguments,
      failed: actualCall?.failed === true || isFailedResult(traceResult),
      hasOutput: recorded.hasOutput,
      output: recorded.value,
      fullRecord: recorded.fullRecord,
      argumentsUnverified,
      comparison,
    };
  });
}
