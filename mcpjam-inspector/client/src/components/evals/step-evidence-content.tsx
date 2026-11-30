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
    ? value as RecordValue
    : undefined;
}

function evidenceText(value: unknown): string {
  if (value === undefined) return "Unavailable";
  if (value === null || typeof value !== "object") return String(value);
  if (Array.isArray(value)) return value.map(evidenceText).join(", ") || "[]";
  const entries = Object.entries(value as RecordValue);
  return entries.length === 1
    ? evidenceText(entries[0]![1])
    : entries.map(([key, entry]) => `${key}: ${evidenceText(entry)}`).join(", ") || "{}";
}

function messageValue(value: unknown): unknown {
  const record = asRecord(value);
  return record?.error ?? record?.input ?? record?.output ?? record?.result ?? value;
}

function StepToolEvidenceContent({ evidence }: { evidence?: StepRunEvidence }) {
  const messages = evidence?.toolMessages ?? [];
  const requests = messages.filter((message) => message.label === "Tool request");
  const calls = requests.length ? requests : evidence?.actualToolCalls ?? [];
  if (!calls.length && !messages.length) {
    return <p className="text-xs text-muted-foreground">No stored tool-call evidence is available.</p>;
  }

  return (
    <div className="space-y-1.5 text-xs">
      {messages.length ? messages.map((message, index) => (
        <div key={`${message.label}-${index}`} className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
          <span className="text-muted-foreground">{message.label}</span>
          <span className="min-w-0 truncate text-foreground">{evidenceText(messageValue(message.value))}</span>
        </div>
      )) : calls.map((call, index) => {
        const record = asRecord(call);
        return (
          <div key={index} className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
            <span className="text-muted-foreground">Tool request</span>
            <span className="min-w-0 truncate text-foreground">
              {evidenceText(record?.arguments ?? record?.input ?? call)}
            </span>
          </div>
        );
      })}
      {!messages.some((message) => message.label === "Tool result") ? (
        <p className="text-muted-foreground">No stored tool result is available.</p>
      ) : null}
    </div>
  );
}

export function StepPromptEvidence({ step, evidence }: {
  step: TestStep;
  evidence?: StepRunEvidence;
}) {
  if (!isPromptStep(step)) return null;
  return (
    <div className="space-y-1 text-xs">
      <section>
        <h4 className="font-medium text-foreground">Recorded prompt</h4>
        <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
          {evidence?.prompt ?? "No stored prompt evidence is available."}
        </p>
      </section>
      {evidence?.expectedOutput ? (
        <section>
          <h4 className="font-medium text-foreground">Expected response</h4>
          <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{evidence.expectedOutput}</p>
        </section>
      ) : null}
      <StepToolEvidenceContent evidence={evidence} />
    </div>
  );
}

export function StepToolEvidence({ step, evidence }: {
  step: TestStep;
  evidence?: StepRunEvidence;
}) {
  return isToolCallStep(step) ? <StepToolEvidenceContent evidence={evidence} /> : null;
}

function observedToolCallValue(evidence: StepRunEvidence | undefined, expectedName: string): string | undefined {
  if (!evidence) return undefined;
  const requests = evidence.toolMessages.filter((message) => message.label === "Tool request").map((message) => message.value);
  const calls: unknown[] = requests.length ? requests : [...evidence.actualToolCalls];
  return calls.map((call, index) => {
    const record = asRecord(call);
    const name = record?.toolName ?? record?.name;
    const value = record?.input ?? record?.arguments ?? record;
    const prefix = typeof name === "string" && name !== expectedName
      ? `${name}: `
      : calls.length > 1 ? `Call ${index + 1}: ` : "";
    return `${prefix}${evidenceText(value)}`;
  }).join("; ") || undefined;
}

export function StepAssertionEvidence({ step, evidence, result }: {
  step: AssertStep;
  evidence?: StepRunEvidence;
  result?: EvalStepReplay;
}) {
  const assertion = step.assertion;
  const toolCalledWith = !isWidgetAssertion(assertion) && assertion.type === "toolCalledWith";
  const expected = isWidgetAssertion(assertion)
    ? WIDGET_ASSERTION_LABELS[assertion.kind]
    : toolCalledWith ? assertion.args.args ?? {} : formatCriterion({ predicate: assertion });
  const observed = toolCalledWith
    ? observedToolCallValue(evidence, assertion.toolName)
    : result?.reason;

  return (
    <div className="space-y-1 text-xs">
      {toolCalledWith && result ? <p className="text-muted-foreground" title={result.reason}>The tool-call assertion {result.status === "ok" ? "passed" : result.status === "fail" ? "failed" : "has no recorded outcome"}.</p> : null}
      <dl className="divide-y divide-border/30">
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 py-1">
          <dt className="text-muted-foreground">Expected</dt>
          <dd className="min-w-0 break-words text-foreground">{evidenceText(expected)}</dd>
        </div>
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-3 py-1">
          <dt className="text-muted-foreground">Observed</dt>
          <dd className="min-w-0 break-words text-foreground">{observed ?? "Unavailable"}</dd>
        </div>
      </dl>
    </div>
  );
}
