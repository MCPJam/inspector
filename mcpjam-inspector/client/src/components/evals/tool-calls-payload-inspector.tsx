import { JsonEditor } from "@/components/ui/json-editor";
import { ChevronRight } from "lucide-react";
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
  const lines = (JSON.stringify(value, null, 2) ?? "null").split("\n").length;
  const height = Math.min(Math.max(lines * 18 + 16, 64), 224);
  return (
    <div
      className="min-w-0 overflow-hidden rounded-sm bg-background/80"
      style={{ height: `${height}px` }}
    >
      <JsonEditor
        value={value}
        viewOnly
        showLineNumbers
        collapsible={false}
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
    <div className="min-w-0 rounded-md border border-border/40 p-2">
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
    <div className="flex min-h-0 min-w-0 flex-col gap-2 overflow-auto">
      <div
        className="sticky top-0 z-10 flex min-h-5 flex-wrap items-center gap-1.5 bg-background"
        data-testid="tool-call-payload-summary"
      >
        <span className="min-w-0 truncate text-xs font-medium text-foreground">
          {calls.length === 1
            ? (() => {
                const call = calls[0]!;
                return call.expectedToolName && call.actualToolName && call.expectedToolName !== call.actualToolName
                  ? `${call.expectedToolName} → ${call.actualToolName}`
                  : call.actualToolName ?? call.expectedToolName ?? call.toolName;
              })()
            : `${calls.length} tool calls`}
        </span>
        <span
          className={
            executionSummary === "Execution failed"
              ? "shrink-0 rounded-md border border-destructive/40 px-2 py-1 text-[11px] font-medium text-destructive"
              : executionSummary === "Execution succeeded"
                ? "shrink-0 rounded-md border border-success/40 px-2 py-1 text-[11px] font-medium text-success"
                : "shrink-0 rounded-md border border-border/50 px-2 py-1 text-[11px] text-muted-foreground"
          }
        >
          {executionSummary}
        </span>
        <span
          aria-label={`Argument check overall: ${argumentSummary}`}
          title={`Overall argument check: ${argumentSummary}`}
          className={
            argumentSummary === "Failed"
              ? "shrink-0 rounded-md border border-destructive/40 px-2 py-1 text-[11px] font-medium text-destructive"
              : argumentSummary === "Passed"
                ? "shrink-0 rounded-md border border-success/40 px-2 py-1 text-[11px] font-medium text-success"
                : "shrink-0 rounded-md border border-border/50 px-2 py-1 text-[11px] text-muted-foreground"
          }
        >
          {argumentSummary === "Passed" ? "Matched" : argumentSummary === "Failed" ? "Mismatch" : "Unavailable"}
        </span>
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
        const callTitle =
          call.expectedToolName &&
          call.actualToolName &&
          call.expectedToolName !== call.actualToolName
            ? `${call.expectedToolName} → ${call.actualToolName}`
            : call.actualToolName ?? call.expectedToolName ?? call.toolName;

        return (
          <section
            key={call.key}
            aria-label={`Call ${call.ordinal + 1}: expected ${expectedName}, actual ${actualName}`}
            className="min-w-0"
            data-testid="tool-call-payload-card"
          >
            {calls.length > 1 ? (
              <div className="mb-2 flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-[11px] text-muted-foreground">Call {call.ordinal + 1}</span>
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{callTitle}</span>
                <span className={call.failed ? "shrink-0 text-[11px] text-destructive" : "shrink-0 text-[11px] text-muted-foreground"}>
                  {execution}
                </span>
              </div>
            ) : null}
            {!call.hasCall && call.hasExpectation ? (
              <div className="mb-2 text-xs text-destructive">Expected call was not recorded.</div>
            ) : null}
            <Tabs
              defaultValue="request"
              orientation="vertical"
              className="flex min-h-0 min-w-0 flex-col gap-2 sm:flex-row"
            >
              <TabsList
                aria-label={`Evidence for call ${call.ordinal + 1}`}
                className="flex h-auto w-fit max-w-full shrink-0 flex-row items-center justify-start gap-[3px] overflow-x-auto rounded-none bg-transparent p-0 sm:w-56 sm:flex-col sm:items-stretch sm:self-start sm:overflow-x-hidden sm:overflow-y-auto sm:border-r sm:border-border/40 sm:pr-2"
              >
                <TabsTrigger className="h-8 w-fit flex-none justify-start rounded-md border-transparent px-2 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-transparent data-[state=active]:bg-muted/60 data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-muted/50 dark:data-[state=active]:text-foreground sm:w-full" value="expectation">
                  Expected arguments <ChevronRight className="ml-auto size-3 text-muted-foreground" aria-hidden />
                </TabsTrigger>
                <TabsTrigger className="h-8 w-fit flex-none justify-start rounded-md border-transparent px-2 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-transparent data-[state=active]:bg-muted/60 data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-muted/50 dark:data-[state=active]:text-foreground sm:w-full" value="request">
                  Actual arguments <ChevronRight className="ml-auto size-3 text-muted-foreground" aria-hidden />
                </TabsTrigger>
                <TabsTrigger className="h-8 w-fit flex-none justify-start rounded-md border-transparent px-2 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-transparent data-[state=active]:bg-muted/60 data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-muted/50 dark:data-[state=active]:text-foreground sm:w-full" value="output">
                  Tool output <ChevronRight className="ml-auto size-3 text-muted-foreground" aria-hidden />
                </TabsTrigger>
              </TabsList>
              <TabsContent value="expectation" className="mt-0 min-w-0 flex-1">
                <PayloadPane
                  title={`Expected arguments · ${expectedName}`}
                  value={call.expectation}
                  hasValue={call.hasExpectation}
                  empty={call.hasCall ? "No expectation recorded for this call." : "Expected call was not recorded."}
                />
              </TabsContent>
              <TabsContent value="request" className="mt-0 min-w-0 flex-1">
                <PayloadPane
                  title={`Actual arguments · ${actualName}`}
                  value={call.request}
                  hasValue={call.hasRequest}
                  empty="No request recorded."
                />
              </TabsContent>
              <TabsContent value="output" className="mt-0 min-w-0 flex-1 rounded-md border border-border/40 p-2">
                <div className="mb-2 text-xs font-medium text-foreground">
                  Tool output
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
