import { JsonEditor } from "@/components/ui/json-editor";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@mcpjam/design-system/tabs";
import {
  resolveToolCallPayloads,
  type ToolCallPayloadSource,
} from "./tool-call-payload-data";

export {
  resolveToolCallPayloads,
  type ToolCallPayloadItem,
  type ToolCallPayloadSource,
} from "./tool-call-payload-data";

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

  const executionSummary = calls.some((call) => call.failed)
    ? "Execution failed"
    : calls.every((call) => call.hasResult)
      ? "Execution succeeded"
      : calls.some((call) => call.hasCall && isLoading && !call.hasResult)
        ? "Execution running"
        : "Execution status unavailable";
  const argumentSummary =
    argumentCheckPassed === true
      ? "Passed"
      : argumentCheckPassed === false
        ? "Failed"
        : "Unavailable";

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3 overflow-auto">
      <div
        className="sticky top-0 z-10 grid grid-cols-1 gap-2 bg-background/95 pb-1 backdrop-blur sm:grid-cols-2"
        data-testid="tool-call-payload-summary"
      >
        <div className="rounded-md border border-border/40 bg-background/80 px-3 py-2">
          <div className="text-[10px] text-muted-foreground">Execution</div>
          <div
            className={
              executionSummary === "Execution failed"
                ? "text-xs font-medium text-destructive"
                : "text-xs font-medium text-foreground"
            }
          >
            {executionSummary}
          </div>
        </div>
        <div className="rounded-md border border-border/40 bg-background/80 px-3 py-2">
          <div className="text-[10px] text-muted-foreground">
            Argument check (overall)
          </div>
          <div
            className={
              argumentSummary === "Failed"
                ? "text-xs font-medium text-destructive"
                : "text-xs font-medium text-foreground"
            }
          >
            {argumentSummary}
          </div>
        </div>
      </div>
      {calls.map((call) => {
        const execution = call.failed
          ? "Execution failed"
          : call.hasResult
            ? "Execution succeeded"
            : call.hasCall && isLoading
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
                  {expectedName} → {actualName}
                </div>
                {!call.hasCall && call.hasExpectation ? (
                  <div className="mt-1 text-xs text-destructive">
                    Expected call was not recorded.
                  </div>
                ) : null}
              </div>
              <span
                className={
                  call.failed
                    ? "shrink-0 rounded border border-destructive/40 px-2 py-1 text-[10px] font-medium text-destructive"
                    : "shrink-0 rounded border border-border/50 px-2 py-1 text-[10px] text-muted-foreground"
                }
              >
                {execution}
              </span>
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
                  empty={call.hasCall ? "No expectation recorded for this call." : "Expected call was not recorded."}
                />
              </TabsContent>
              <TabsContent value="output" className="mt-0 min-w-0 flex-1">
                <div className="mb-2 text-xs font-medium text-foreground">
                  Output · {actualName}
                </div>
                {call.outputSections.length ? (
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
