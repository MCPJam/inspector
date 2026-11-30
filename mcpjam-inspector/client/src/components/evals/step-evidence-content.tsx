import {
  isPromptStep,
  isToolCallStep,
  isWidgetAssertion,
  WIDGET_ASSERTION_LABELS,
  type AssertStep,
  type TestStep,
} from "@/shared/steps";
import { formatCriterion } from "@/shared/predicate-kinds";
import type { EvalStepReplay } from "@/shared/eval-step-replay";
import type { StepRunEvidence } from "./step-run-evidence";

type RecordValue = Record<string, unknown>;

function asRecord(value: unknown): RecordValue | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined;
}

function formatEvidenceValue(value: unknown): string {
  if (value === undefined) return "Unavailable";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.length ? value.map(formatEvidenceValue).join(", ") : "[]";
  }
  const entries = Object.entries(value as RecordValue);
  if (entries.length === 1) return formatEvidenceValue(entries[0]![1]);
  if (entries.length) {
    return entries.map(([key, entry]) => `${key}: ${formatEvidenceValue(entry)}`).join(", ");
  }
  return "{}";
}

function messagePayload(value: unknown): unknown {
  const record = asRecord(value);
  if (!record) return value;
  for (const key of ["input", "output", "result", "error"]) {
    if (Object.prototype.hasOwnProperty.call(record, key)) return record[key];
  }
  return value;
}

function RecordedEvidenceDetails({
  title,
  value,
}: {
  title: string;
  value: unknown;
}) {
  return (
    <details className="text-[10px]">
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
        {title}
      </summary>
      <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/30 bg-background/60 p-2 text-muted-foreground">
        {JSON.stringify(value, null, 2) ?? "null"}
      </pre>
    </details>
  );
}

function StepToolEvidenceContent({ evidence }: { evidence?: StepRunEvidence }) {
  const messages = evidence?.toolMessages ?? [];
  const hasRecordedCalls = (evidence?.actualToolCalls.length ?? 0) > 0;
  const hasEvidence = messages.length > 0 || hasRecordedCalls;
  if (!evidence || !hasEvidence) {
    return <p className="text-xs text-muted-foreground">No stored tool-call evidence is available.</p>;
  }

  return (
    <div className="space-y-1.5 text-xs">
      {messages.map((message, index) => (
        <div
          key={`${message.label}-${index}`}
          className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] gap-2"
        >
          <span className="text-muted-foreground">{message.label}</span>
          <span className="min-w-0 truncate text-foreground">
            {formatEvidenceValue(messagePayload(message.value))}
          </span>
        </div>
      ))}
      {messages.length > 0 && !messages.some((message) => message.label === "Tool result") ? (
        <p className="text-muted-foreground">No stored tool result is available.</p>
      ) : null}
      {hasRecordedCalls && !messages.length ? (
        <p className="text-muted-foreground">
          {evidence.actualToolCalls.length} recorded tool call{evidence.actualToolCalls.length === 1 ? "" : "s"}
        </p>
      ) : null}
      {messages.length ? (
        <RecordedEvidenceDetails
          title="Full recorded request and result"
          value={messages.map((message) => ({ label: message.label, value: message.value }))}
        />
      ) : null}
      {evidence.expectedToolCalls.length || evidence.actualToolCalls.length ? (
        <RecordedEvidenceDetails
          title="Stored tool-call summary"
          value={{
            expectedToolCalls: evidence.expectedToolCalls,
            actualToolCalls: evidence.actualToolCalls,
          }}
        />
      ) : null}
    </div>
  );
}

export function StepPromptEvidence({
  step,
  evidence,
}: {
  step: TestStep;
  evidence?: StepRunEvidence;
}) {
  if (!isPromptStep(step)) return null;
  return (
    <div className="space-y-1 text-xs">
      <section>
        <h4 className="font-medium text-foreground">Recorded prompt</h4>
        {evidence?.prompt ? (
          <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
            {evidence.prompt}
          </p>
        ) : (
          <p className="mt-1 text-muted-foreground">No stored prompt evidence is available.</p>
        )}
      </section>
      {evidence?.expectedOutput ? (
        <section>
          <h4 className="font-medium text-foreground">Expected response</h4>
          <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
            {evidence.expectedOutput}
          </p>
        </section>
      ) : null}
      <StepToolEvidenceContent evidence={evidence} />
    </div>
  );
}

export function StepToolEvidence({
  step,
  evidence,
}: {
  step: TestStep;
  evidence?: StepRunEvidence;
}) {
  if (!isToolCallStep(step)) return null;
  return <StepToolEvidenceContent evidence={evidence} />;
}

function observedToolCallValue(
  evidence: StepRunEvidence | undefined,
  expectedToolName: string,
): string | undefined {
  if (!evidence) return undefined;
  const requests = evidence.toolMessages
    .filter((message) => message.label === "Tool request")
    .map((message) => asRecord(message.value))
    .filter((record): record is RecordValue => Boolean(record))
    .map((record) => ({
      toolName:
        typeof record.toolName === "string"
          ? record.toolName
          : typeof record.name === "string"
            ? record.name
            : undefined,
      value: record.input,
    }))
    .filter((call) => call.value !== undefined);
  const summaryCalls = evidence.actualToolCalls
    .map(asRecord)
    .filter((record): record is RecordValue => Boolean(record))
    .map((record) => ({
      toolName: typeof record.toolName === "string" ? record.toolName : undefined,
      value: Object.prototype.hasOwnProperty.call(record, "arguments")
        ? record.arguments
        : record.input,
    }))
    .filter((call) => call.value !== undefined);
  const calls = requests.length ? requests : summaryCalls;
  if (!calls.length) return undefined;
  return calls
    .map((call, index) => {
      const prefix = call.toolName && call.toolName !== expectedToolName
        ? `${call.toolName}: `
        : calls.length > 1
          ? `Call ${index + 1}: `
          : "";
      return `${prefix}${formatEvidenceValue(call.value)}`;
    })
    .join("; ");
}

export function StepAssertionEvidence({
  step,
  evidence,
  result,
}: {
  step: AssertStep;
  evidence?: StepRunEvidence;
  result?: EvalStepReplay;
}) {
  const assertion = step.assertion;
  const toolCalledWith =
    !isWidgetAssertion(assertion) && assertion.type === "toolCalledWith";
  const expected = isWidgetAssertion(assertion)
    ? WIDGET_ASSERTION_LABELS[assertion.kind]
    : toolCalledWith
      ? assertion.args.args ?? {}
      : formatCriterion({ predicate: assertion });
  const observed = toolCalledWith
    ? observedToolCallValue(evidence, assertion.toolName)
    : result?.reason;

  return (
    <div className="space-y-2 text-xs">
      {toolCalledWith && result?.reason ? (
        <p className="line-clamp-1 text-muted-foreground">{result.reason}</p>
      ) : null}
      <dl className="divide-y divide-border/30">
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 py-1">
          <dt className="text-muted-foreground">Expected</dt>
          <dd className="min-w-0 break-words text-foreground">
            {formatEvidenceValue(expected)}
          </dd>
        </div>
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 py-1">
          <dt className="text-muted-foreground">Observed</dt>
          <dd className="min-w-0 break-words text-foreground">
            {observed === undefined ? "Unavailable" : observed}
          </dd>
        </div>
      </dl>
      {evidence ? (
        <RecordedEvidenceDetails
          title="Full recorded assertion evidence"
          value={{
            expectedToolCalls: evidence.expectedToolCalls,
            actualToolCalls: evidence.actualToolCalls,
            toolMessages: evidence.toolMessages,
          }}
        />
      ) : null}
    </div>
  );
}
