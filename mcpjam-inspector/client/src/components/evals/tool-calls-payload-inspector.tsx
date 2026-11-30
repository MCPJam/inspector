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

function PayloadEditor({ value }: { value: unknown }) {
  return (
    <div className="h-72 min-w-0 overflow-hidden rounded-md border border-border/30 bg-background/80">
      <JsonEditor
        value={value}
        viewOnly
        collapsible
        defaultExpandDepth={2}
        showLineNumbers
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
  argumentCheckPassed,
}: {
  expected: readonly ToolCallPayloadSource[];
  actual: readonly ToolCallPayloadSource[];
  traceMessages: readonly unknown[];
  excludedCallIds?: readonly string[];
  isLoading?: boolean;
  argumentCheckPassed?: boolean | null;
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
        const executionStatus = call.failed
          ? "Failed"
          : call.hasResult
            ? "Succeeded"
            : call.hasCall && isLoading
              ? "Running"
              : "Unavailable";
        const argumentStatus =
          !call.hasCall && call.hasExpectation
            ? "Missing expected call"
            : argumentCheckPassed === true
              ? "Passed"
              : argumentCheckPassed === false
                ? "Mismatch"
                : "Unavailable";
        const argumentFailed =
          argumentStatus === "Mismatch" ||
          argumentStatus === "Missing expected call";
        const executionLabel =
          executionStatus === "Succeeded"
            ? "Execution succeeded"
            : executionStatus === "Failed"
              ? "Execution failed"
              : executionStatus === "Running"
                ? "Execution running"
                : "Execution status unavailable";
        const actualName = call.actualToolName ?? "Not recorded";
        const expectedName = call.expectedToolName ?? "No expectation";

        return (
          <section
            key={call.key}
            aria-label={`Call ${call.ordinal + 1}: expected ${expectedName}, actual ${actualName}`}
            className="min-w-0 rounded-md border border-border/40 bg-muted/10 p-3"
            data-testid="tool-call-payload-card"
          >
            <div className="mb-3 flex min-w-0 flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  Call {call.ordinal + 1}
                </div>
                <div className="truncate text-sm font-medium">
                  {expectedName} {call.actualToolName ? `→ ${actualName}` : ""}
                </div>
              </div>
            </div>
            <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="tool-call-payload-summary">
              <div className="rounded-md border border-border/40 bg-background/60 px-3 py-2">
                <div className="text-[10px] text-muted-foreground">Execution</div>
                <div
                  className={
                    call.failed
                      ? "text-xs font-medium text-destructive"
                      : "text-xs font-medium text-foreground"
                  }
                >
                  {executionLabel}
                </div>
              </div>
              <div className="rounded-md border border-border/40 bg-background/60 px-3 py-2">
                <div className="text-[10px] text-muted-foreground">Argument check</div>
                <div
                  className={
                    argumentFailed
                      ? "text-xs font-medium text-destructive"
                      : "text-xs font-medium text-foreground"
                  }
                >
                  {argumentStatus}
                </div>
              </div>
            </div>
            <Tabs
              defaultValue="request"
              orientation="vertical"
              className="flex min-h-0 min-w-0 flex-col gap-2 sm:flex-row"
            >
              <TabsList
                aria-label={`Evidence for call ${call.ordinal + 1}`}
                className="flex h-auto w-full shrink-0 flex-row sm:w-32 sm:flex-col"
              >
                <TabsTrigger className="w-full justify-start" value="request">
                  Request
                </TabsTrigger>
                <TabsTrigger className="w-full justify-start" value="expectation">
                  Expectation
                </TabsTrigger>
                <TabsTrigger className="w-full justify-start" value="output">
                  Output
                </TabsTrigger>
              </TabsList>
              <TabsContent value="request" className="mt-0 min-w-0 flex-1">
                <PayloadPane
                  title={`Request · ${actualName}`}
                  value={call.request}
                  hasValue={call.hasRequest}
                  empty="No request recorded."
                />
              </TabsContent>
              <TabsContent value="expectation" className="mt-0 min-w-0 flex-1">
                <PayloadPane
                  title={`Expectation · ${expectedName}`}
                  value={call.expectation}
                  hasValue={call.hasExpectation}
                  empty={
                    call.hasCall
                      ? "No expectation recorded for this call."
                      : "Expected call was not recorded."
                  }
                />
              </TabsContent>
              <TabsContent value="output" className="mt-0 min-w-0 flex-1">
                <div className="mb-2 text-xs font-medium text-foreground">
                  Output · {actualName}
                </div>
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

function PayloadPane({
  title,
  value,
  hasValue,
  empty,
}: {
  title: string;
  value: unknown;
  hasValue: boolean;
  empty: string;
}) {
  return (
    <div className="min-w-0">
      <div className="mb-2 text-xs font-medium text-foreground">{title}</div>
      {hasValue ? <PayloadEditor value={value} /> : <NoPayload>{empty}</NoPayload>}
    </div>
  );
}
