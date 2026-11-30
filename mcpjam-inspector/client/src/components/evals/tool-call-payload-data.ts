export type ToolCallPayloadSource = {
  toolName: string;
  arguments: unknown;
  toolCallId?: string;
  failed?: boolean;
};

type TracePart = Record<string, unknown>;

type PayloadSection = {
  label: string;
  value: unknown;
};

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
  hasResult: boolean;
  outputSections: PayloadSection[];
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

function resultSections(result: TracePart | undefined): PayloadSection[] {
  if (!result) return [];
  const output = asRecord(result.output);
  const isWrappedJson = output?.type === "json" && hasOwn(output, "value");
  const primary = hasOwn(result, "result")
    ? "result"
    : isWrappedJson
      ? "value"
      : hasOwn(result, "output")
        ? "output"
        : hasOwn(result, "error")
          ? "error"
          : "errorText";
  const sections: PayloadSection[] = [];
  if (primary === "result") sections.push({ label: "Raw result", value: result.result });
  else if (primary === "value") sections.push({ label: "Output", value: output?.value });
  else if (primary === "output") sections.push({ label: "Output", value: result.output });
  else if (primary === "error") sections.push({ label: "Error", value: result.error });
  else if (hasOwn(result, "errorText")) sections.push({ label: "Error", value: result.errorText });
  if (hasOwn(result, "output") && primary !== "output") sections.push({ label: "Output", value: result.output });
  if (hasOwn(result, "result") && primary !== "result") sections.push({ label: "Raw result", value: result.result });
  if (hasOwn(result, "error") && primary !== "error") sections.push({ label: "Error", value: result.error });
  if (hasOwn(result, "errorText") && primary !== "errorText") sections.push({ label: "Error", value: result.errorText });
  return sections;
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
  const callCount = Math.max(actual.length, expected.length);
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
    const expectedCall = expected[ordinal];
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
    const outputSections = resultSections(traceResult);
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
      hasResult: Boolean(traceResult),
      outputSections,
    };
  });
}
