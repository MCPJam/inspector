import {
  isWidgetAssertion,
  WIDGET_ASSERTION_LABELS,
  type AssertStep,
} from "@/shared/steps";
import { formatCriterion } from "@/shared/predicate-kinds";
import type { EvalStepReplay } from "@/shared/eval-step-replay";
import type { StepRunEvidence } from "./step-run-evidence";

type RecordValue = Record<string, unknown>;
const asRecord = (value: unknown): RecordValue | undefined =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value)
    ? (value as RecordValue)
    : undefined;

function evidenceText(value: unknown): string {
  if (value === undefined) return "Unavailable";
  if (value === null || typeof value !== "object") return String(value);
  if (Array.isArray(value)) return value.map(evidenceText).join(", ") || "[]";
  const entries = Object.entries(value as RecordValue);
  if (entries.length === 1) return evidenceText(entries[0]![1]);
  return (
    entries
      .map(([key, entry]) => `${key}: ${evidenceText(entry)}`)
      .join(", ") || "{}"
  );
}

function EvidenceLine({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-foreground">
        {evidenceText(value)}
      </span>
    </div>
  );
}

function StepToolEvidenceContent({ evidence }: { evidence?: StepRunEvidence }) {
  const messages = evidence?.toolMessages ?? [];
  const requests = messages.filter((message) => message.label === "Tool request");
  const calls = requests.length ? requests : evidence?.actualToolCalls ?? [];
  if (!calls.length && !messages.length) {
    return (
      <p className="text-xs text-muted-foreground">
        No stored tool-call evidence is available.
      </p>
    );
  }

  return (
    <div className="space-y-1.5 text-xs">
      {messages.length
        ? messages.map((message, index) => {
            const record = asRecord(message.value);
            return (
              <EvidenceLine
                key={`${message.label}-${index}`}
                label={message.label}
                value={
                  record?.error ??
                  record?.input ??
                  record?.output ??
                  record?.result ??
                  message.value
                }
              />
            );
          })
        : calls.map((call, index) => {
            const record = asRecord(call);
            return (
              <EvidenceLine
                key={index}
                label="Tool request"
                value={record?.arguments ?? record?.input ?? call}
              />
            );
          })}
      {!messages.some((message) => message.label === "Tool result") ? (
        <p className="text-muted-foreground">No stored tool result is available.</p>
      ) : null}
    </div>
  );
}

export function StepPromptEvidence({ evidence }: { evidence?: StepRunEvidence }) {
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
          <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
            {evidence.expectedOutput}
          </p>
        </section>
      ) : null}
      <StepToolEvidenceContent evidence={evidence} />
    </div>
  );
}

export function StepToolEvidence({ evidence }: { evidence?: StepRunEvidence }) {
  return <StepToolEvidenceContent evidence={evidence} />;
}

function observedToolCallValue(
  evidence: StepRunEvidence | undefined,
  expectedName: string,
): string | undefined {
  if (!evidence) return undefined;
  const requests = evidence.toolMessages
    .filter((message) => message.label === "Tool request")
    .map((message) => message.value);
  const calls: unknown[] = requests.length ? requests : [...evidence.actualToolCalls];
  return (
    calls
      .map((call, index) => {
        const record = asRecord(call);
        const name = record?.toolName ?? record?.name;
        const value = record?.input ?? record?.arguments ?? record;
        const prefix =
          typeof name === "string" && name !== expectedName
            ? `${name}: `
            : calls.length > 1
              ? `Call ${index + 1}: `
              : "";
        return `${prefix}${evidenceText(value)}`;
      })
      .join("; ") || undefined
  );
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
  const toolCalledWith = !isWidgetAssertion(assertion) && assertion.type === "toolCalledWith";
  const expected = isWidgetAssertion(assertion)
    ? WIDGET_ASSERTION_LABELS[assertion.kind]
    : toolCalledWith
      ? assertion.args.args ?? {}
      : formatCriterion({ predicate: assertion });
  const observed = toolCalledWith
    ? observedToolCallValue(evidence, assertion.toolName)
    : undefined;
  const rows = [
    ["Expected", evidenceText(expected)],
    ["Observed", observed ?? "Unavailable"],
  ] as const;

  return (
    <div className="space-y-1 text-xs">
      {result?.reason ? <p className="text-foreground">{result.reason}</p> : null}
      <dl className="divide-y divide-border/30">
        {rows.map(([label, value]) => (
          <div
            key={label}
            className="grid grid-cols-[minmax(68px,.25fr)_minmax(0,1fr)] items-baseline gap-1.5 py-1"
          >
            <dt className="text-[11px] text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words text-card-foreground">
              <code>{value}</code>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
