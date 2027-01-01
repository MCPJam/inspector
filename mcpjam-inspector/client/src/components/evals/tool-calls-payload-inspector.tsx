import { useState, type ReactNode } from "react";
import { JsonEditor } from "@/components/ui/json-editor";
import { cn } from "@/lib/utils";
import { Button } from "@mcpjam/design-system/button";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import { EvalOutcomeBanner, OUTCOME_GLYPHS } from "./eval-outcome-banner";
import {
  resolveToolCallPayloads,
  type ToolCallComparisonOptions,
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
  action,
  value,
  hasValue,
  empty,
}: {
  title: string;
  action?: ReactNode;
  value: unknown;
  hasValue: boolean;
  empty: string;
}) {
  return (
    <section
      aria-label={title}
      className="min-w-0 rounded-md border border-border/40 p-2"
    >
      <div className="mb-2 flex items-center justify-between gap-2 text-xs font-medium text-foreground">
        {title}
        {action}
      </div>
      {hasValue ? (
        <PayloadEditor value={value} />
      ) : (
        <NoPayload>{empty}</NoPayload>
      )}
    </section>
  );
}

function ToolOutput({
  call,
  isLoading,
}: {
  call: ToolCallPayloadItem;
  isLoading: boolean;
}) {
  const [showFullRecord, setShowFullRecord] = useState(false);
  const fullRecord = showFullRecord && call.fullRecord !== undefined;
  return (
    <PayloadPane
      title="Tool result"
      action={
        call.fullRecord !== undefined ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-[11px]"
            aria-pressed={showFullRecord}
            onClick={() => setShowFullRecord((value) => !value)}
          >
            Full payload
          </Button>
        ) : null
      }
      value={fullRecord ? call.fullRecord : call.output}
      hasValue={call.hasOutput || fullRecord}
      empty={
        isLoading
          ? "Waiting for recorded output…"
          : "No output recorded for this call."
      }
    />
  );
}

export function ToolCallsPayloadInspector({
  expected,
  actual,
  traceMessages,
  traceSpans,
  excludedCallIds,
  isLoading = false,
  comparisonOptions,
}: {
  expected: readonly ToolCallPayloadSource[];
  actual: readonly ToolCallPayloadSource[];
  traceMessages: readonly unknown[];
  traceSpans?: readonly EvalTraceSpan[];
  excludedCallIds?: readonly string[];
  isLoading?: boolean;
  comparisonOptions?: ToolCallComparisonOptions | null;
}) {
  const calls = resolveToolCallPayloads({
    expected,
    actual,
    traceMessages,
    traceSpans,
    excludedCallIds,
    comparisonOptions: isLoading ? null : comparisonOptions,
  });
  const [selectedKey, setSelectedKey] = useState<string>();
  const call =
    calls.find(({ key }) => key === selectedKey) ??
    calls.find((item) => callIssue(item) || item.failed) ??
    calls[0];

  if (!call) {
    return (
      <NoPayload>
        {isLoading
          ? "Waiting for recorded tool calls…"
          : "No tool calls recorded."}
      </NoPayload>
    );
  }

  return (
    <div className="grid min-h-0 min-w-0 flex-1 gap-3 overflow-auto lg:grid-cols-[minmax(9rem,12rem)_minmax(0,1fr)]">
      <ul
        aria-label="Tool call list"
        className="max-h-36 space-y-0.5 overflow-auto border-b border-border/60 pb-2 lg:max-h-none lg:border-b-0 lg:border-r lg:pb-0 lg:pr-2"
      >
        {calls.map((item) => {
          const issue = callIssue(item);
          const status =
            issue ??
            (item.failed
              ? "Execution failed"
              : item.comparison === "matched"
                ? "Matched expectation"
                : item.fullRecord
                  ? "Execution succeeded"
                  : undefined);
          const glyph = issue || item.failed
            ? OUTCOME_GLYPHS.failed
            : status ? OUTCOME_GLYPHS.passed : null;
          return (
            <li key={item.key}>
              <button
                type="button"
                aria-pressed={call.key === item.key}
                aria-label={[`${item.ordinal + 1} ${item.toolName}`, status]
                  .filter(Boolean)
                  .join(" ")}
                title={status ? `${item.toolName} · ${status}` : item.toolName}
                onClick={() => setSelectedKey(item.key)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-muted"
              >
                {glyph ? (
                  <glyph.Icon className={cn("size-4 shrink-0", glyph.cls)} aria-hidden />
                ) : (
                  <span className="size-4 shrink-0" aria-hidden />
                )}
                <span className="w-5 shrink-0 tabular-nums text-muted-foreground">
                  {item.ordinal + 1}
                </span>
                <span className="truncate font-mono">{item.toolName}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <CallInspector key={call.key} call={call} isLoading={isLoading} />
    </div>
  );
}

const EXTRA_CALL_LIMIT_ISSUE =
  "The iteration exceeded the allowed number of extra calls.";

function callIssue(call: ToolCallPayloadItem) {
  if (call.argumentsUnverified) {
    const explanation =
      "Couldn’t verify the expected arguments because the recording is incomplete.";
    return call.comparison === "extra-limit"
      ? `${explanation} ${EXTRA_CALL_LIMIT_ISSUE}`
      : explanation;
  }
  switch (call.comparison) {
    case "argument-mismatch":
      return "Arguments didn’t match the expectation.";
    case "missing":
      return "Expected call was not recorded.";
    case "unexpected":
      return "This test expected no tool calls.";
    case "extra-limit":
      return EXTRA_CALL_LIMIT_ISSUE;
  }
}

function CallInspector({
  call,
  isLoading,
}: {
  call: ToolCallPayloadItem;
  isLoading: boolean;
}) {
  const issue = callIssue(call);
  const mismatch = call.comparison === "argument-mismatch";
  const issueHeading = mismatch ? "Arguments match failed" : issue;
  const execution = call.failed
    ? "Execution failed"
    : call.fullRecord
      ? "Execution succeeded"
      : call.hasCall && isLoading
        ? "Execution running"
        : "Execution status unavailable";
  const actualName = call.actualToolName ?? "Not recorded";
  const expectedName = call.expectedToolName ?? "No expectation";
  return (
    <section
      aria-label={`Call ${call.ordinal + 1}: expected ${expectedName}, actual ${actualName}`}
      className="min-w-0 space-y-3 lg:overflow-auto"
      data-testid="tool-call-payload-card"
    >
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2">
        <h3 className="truncate font-mono text-sm font-medium">
          {call.toolName}
        </h3>
        {call.hasCall ? (
          <span className="text-xs text-muted-foreground">{execution}</span>
        ) : null}
      </div>
      {issueHeading ? (
        <EvalOutcomeBanner
          tone="failed"
          aria-label={issueHeading}
          heading={issueHeading}
          description={mismatch ? issue : undefined}
        />
      ) : null}
      <div className="grid min-w-0 gap-2 xl:grid-cols-2">
        <PayloadPane
          title="Expected arguments"
          value={call.expectation}
          hasValue={call.hasExpectation}
          empty="No expectation recorded for this call."
        />
        <PayloadPane
          title="Observed arguments"
          value={call.request}
          hasValue={call.hasRequest}
          empty={
            isLoading
              ? "Waiting for the recorded request…"
              : "No request recorded."
          }
        />
      </div>
      <div data-testid="tool-call-output-pane">
        <ToolOutput call={call} isLoading={isLoading} />
      </div>
    </section>
  );
}
