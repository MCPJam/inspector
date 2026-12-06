import { findToolCallRetries, type EvalToolCall } from "@mcpjam/sdk/matchers";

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
  if (!record || (!hasOwn(record, "content") && !hasOwn(record, "structuredContent"))) return value;
  const priority = (key: string) =>
    key === "content" || key === "structuredContent" ? 0 : 1;
  return Object.fromEntries(
    Object.entries(record).sort(([a], [b]) => priority(a) - priority(b)),
  );
}

function resultData(result?: TracePart) {
  const output = asRecord(result?.output);
  const key = ["result", "output", "error", "errorText"].find((key) =>
    hasOwn(result, key));
  const value = key === "output" && output?.type === "json" && hasOwn(output, "value")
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

export function resolveToolCallPayloads({
  expected,
  actual,
  traceMessages,
  excludedCallIds = [],
}: {
  expected: readonly ToolCallPayloadSource[];
  actual: readonly ToolCallPayloadSource[];
  traceMessages: readonly unknown[];
  excludedCallIds?: readonly string[];
}): ToolCallPayloadItem[] {
  const excludedIds = new Set(excludedCallIds);
  const traceCalls = getTraceParts(traceMessages, "tool-call").filter(
    (call) =>
      typeof call.toolCallId !== "string" || !excludedIds.has(call.toolCallId),
  );
  const traceResults = getTraceParts(traceMessages, "tool-result").filter(
    (result) =>
      typeof result.toolCallId !== "string" || !excludedIds.has(result.toolCallId),
  );
  const retries = findToolCallRetries(
    actual.map((call): EvalToolCall => ({
      toolName: call.toolName,
      arguments: asRecord(call.arguments) ?? {},
      failed: call.failed,
    })),
  );
  const retryIndices = new Set(retries.map(({ actualIndex }) => actualIndex));
  let expectedIndex = 0;
  const matchedExpected = actual.map((_, index) => {
    if (retryIndices.has(index)) return undefined;
    return expected[expectedIndex++];
  });
  for (const { actualIndex, retriedByIndex } of [...retries].reverse()) {
    matchedExpected[actualIndex] = matchedExpected[retriedByIndex];
  }
  const callCount = Math.max(actual.length, expected.length + retries.length);
  const resultsHaveIds = traceResults.some(
    (result) => typeof result.toolCallId === "string",
  );

  return Array.from({ length: callCount }, (_, ordinal) => {
    const actualCall = actual[ordinal];
    const actualTraceIndex = actualCall?.toolCallId
      ? traceCalls.findIndex(
          (call) => call.toolCallId === actualCall.toolCallId,
        )
      : -1;
    const traceIndex = actualCall?.toolCallId
      ? actualTraceIndex
      : actual.length === traceCalls.length
        ? ordinal
        : -1;
    const traceCall = traceCalls[traceIndex];
    const expectedCall =
      ordinal < actual.length
        ? matchedExpected[ordinal]
        : expected[ordinal - retries.length];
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
      hasRequest: hasTraceRequest || hasActualRequest,
      request: hasTraceRequest ? traceCall.input : actualCall?.arguments,
      hasExpectation: Boolean(expectedCall),
      expectation: expectedCall?.arguments,
      failed: actualCall?.failed === true || isFailedResult(traceResult),
      hasOutput: recorded.hasOutput,
      output: recorded.value,
      fullRecord: recorded.fullRecord,
    };
  });
}
