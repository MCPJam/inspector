import { JsonEditor } from "@/components/ui/json-editor";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@mcpjam/design-system/tabs";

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
  hasCall: boolean;
  hasRequest: boolean;
  request: unknown;
  hasExpectation: boolean;
  expectation: unknown;
  failed: boolean;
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
  const sections: PayloadSection[] = [];
  if (hasOwn(result, "output")) {
    sections.push({ label: "Output", value: result.output });
  }
  if (hasOwn(result, "result")) {
    sections.push({ label: "Raw result", value: result.result });
  }
  if (hasOwn(result, "error")) {
    sections.push({ label: "Error", value: result.error });
  }
  if (hasOwn(result, "errorText")) {
    sections.push({ label: "Error", value: result.errorText });
  }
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
      hasCall: Boolean(traceCall || actualCall),
      hasRequest: hasTraceRequest || hasActualRequest,
      request: hasTraceRequest ? traceCall.input : actualCall?.arguments,
      hasExpectation: Boolean(expectedCall),
      expectation: expectedCall?.arguments,
      failed: actualCall?.failed === true || isFailedResult(traceResult),
      outputSections,
    };
  });
}

function PayloadEditor({ value }: { value: unknown }) {
  return (
    <div className="h-72 overflow-hidden rounded-md border border-border/30 bg-background/80">
      <JsonEditor
        value={value}
        viewOnly
        collapsible
        defaultExpandDepth={2}
        height="100%"
        className="min-h-0"
      />
    </div>
  );
}

function NoPayload({ children }: { children: string }) {
  return (
    <div
      role="status"
      className="rounded-md border border-dashed border-border/40 px-3 py-4 text-xs text-muted-foreground"
    >
      {children}
    </div>
  );
}

export function ToolCallsPayloadInspector({
  expected,
  actual,
  traceMessages,
  excludedCallIds,
  isLoading = false,
}: {
  expected: readonly ToolCallPayloadSource[];
  actual: readonly ToolCallPayloadSource[];
  traceMessages: readonly unknown[];
  excludedCallIds?: readonly string[];
  isLoading?: boolean;
}) {
  const calls = resolveToolCallPayloads({
    expected,
    actual,
    traceMessages,
    excludedCallIds,
  });

  if (calls.length === 0) {
    return (
      <NoPayload>
        {isLoading ? "Waiting for recorded tool calls…" : "No tool calls recorded."}
      </NoPayload>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3 overflow-auto">
      {calls.map((call) => {
        const status = call.failed
          ? "Failed"
          : call.outputSections.length > 0
            ? "Output recorded"
            : call.hasCall && isLoading
              ? "Waiting for output"
              : call.hasCall
                ? "Output not recorded"
                : "Call not recorded";

        return (
          <section
            key={call.key}
            aria-label={`Call ${call.ordinal + 1}: ${call.toolName}`}
            className="min-w-0 rounded-md border border-border/40 bg-muted/10 p-3"
            data-testid="tool-call-payload-card"
          >
            <div className="mb-2 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Call {call.ordinal + 1}
                </div>
                <div className="truncate text-sm font-medium">{call.toolName}</div>
              </div>
              <span
                className={
                  call.failed
                    ? "shrink-0 rounded border border-destructive/40 px-2 py-1 text-[10px] font-medium text-destructive"
                    : "shrink-0 rounded border border-border/50 px-2 py-1 text-[10px] text-muted-foreground"
                }
                data-testid="tool-call-payload-status"
              >
                {status}
              </span>
            </div>
            <Tabs defaultValue="request" className="min-w-0">
              <TabsList
                aria-label={`Evidence for call ${call.ordinal + 1}`}
                className="grid w-full grid-cols-3"
              >
                <TabsTrigger value="request">Request</TabsTrigger>
                <TabsTrigger value="expectation">Expectation</TabsTrigger>
                <TabsTrigger value="output">Output</TabsTrigger>
              </TabsList>
              <TabsContent value="request" className="mt-2 min-w-0">
                {call.hasRequest ? (
                  <PayloadEditor value={call.request} />
                ) : (
                  <NoPayload>No request recorded.</NoPayload>
                )}
              </TabsContent>
              <TabsContent value="expectation" className="mt-2 min-w-0">
                {call.hasExpectation ? (
                  <PayloadEditor value={call.expectation} />
                ) : (
                  <NoPayload>No expectation recorded for this call.</NoPayload>
                )}
              </TabsContent>
              <TabsContent value="output" className="mt-2 min-w-0">
                {call.outputSections.length > 0 ? (
                  <div className="flex min-w-0 flex-col gap-2">
                    {call.outputSections.map((section, index) => (
                      <div
                        key={`${section.label}-${index}`}
                        className="flex min-w-0 flex-col gap-1"
                      >
                        {call.outputSections.length > 1 ? (
                          <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                            {section.label}
                          </div>
                        ) : null}
                        <PayloadEditor value={section.value} />
                      </div>
                    ))}
                  </div>
                ) : (
                  <NoPayload>
                    {isLoading && call.hasCall
                      ? "Waiting for recorded output…"
                      : "No output recorded for this call."}
                  </NoPayload>
                )}
              </TabsContent>
            </Tabs>
          </section>
        );
      })}
    </div>
  );
}
