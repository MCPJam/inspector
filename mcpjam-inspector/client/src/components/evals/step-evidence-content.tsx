import {
  isWidgetAssertion,
  WIDGET_ASSERTION_LABELS,
  type AssertStep,
} from "@/shared/steps";
import { formatCriterion } from "@/shared/predicate-kinds";
import type { EvalStepReplay } from "@/shared/eval-step-replay";
import { FormattedValue } from "./formatted-value";
import { asRecord, type StepRunEvidence } from "./step-run-evidence";

function EvidenceLine({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="grid min-w-0 grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
      <span className="text-muted-foreground">{label}</span>
      <EvidenceValue label={label} value={value} />
    </div>
  );
}

function EvidenceValue({
  label,
  value,
  kind = "json",
}: {
  label: string;
  value: unknown;
  kind?: "json" | "text";
}) {
  if (value === undefined) {
    return <span>Unavailable</span>;
  }
  if (kind === "text" && typeof value === "string") {
    return (
      <FormattedValue
        kind="text"
        value={value}
        copyLabel={`Copy ${label.toLowerCase()}`}
      />
    );
  }
  return <FormattedValue kind="json" value={value} />;
}

export function StepToolEvidence({ evidence }: { evidence?: StepRunEvidence }) {
  const messages = evidence?.toolMessages ?? [];
  const calls = evidence?.actualToolCalls ?? [];
  if (!calls.length && !messages.length) {
    return (
      <p className="text-xs text-muted-foreground">
        No stored tool-call evidence is available.
      </p>
    );
  }

  const lines = messages.length
    ? messages
    : calls.map((call) => ({ label: "Tool request", value: call }));

  return (
    <div className="space-y-1.5 text-xs">
      {lines.map(({ label, value }, index) => {
        const record = asRecord(value);
        return (
          <EvidenceLine
            key={`${label}-${index}`}
            label={label}
            value={
              messages.length
                ? (record?.error ??
                  record?.input ??
                  record?.output ??
                  record?.result ??
                  value)
                : (record?.arguments ?? record?.input ?? value)
            }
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
          <FormattedValue
            kind="text"
            value={evidence.expectedOutput}
            copyLabel="Copy expected response"
            className="mt-1"
          />
        </section>
      ) : null}
      <StepToolEvidence evidence={evidence} />
    </div>
  );
}

function observedToolCalls(evidence: StepRunEvidence | undefined): unknown[] {
  const requests = evidence?.toolMessages
    .filter((message) => message.label === "Tool request")
    .map((message) => message.value);
  return evidence?.actualToolCalls.length
    ? evidence.actualToolCalls
    : (requests ?? []);
}

const RESPONSE_ASSERTION_TYPES = new Set([
  "responseContains",
  "responseCloseTo",
  "responseMatches",
  "finalAssistantMessageNonEmpty",
  "noEndingQuestion",
]);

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
  const isResponseAssertion =
    !isWidgetAssertion(assertion) && RESPONSE_ASSERTION_TYPES.has(assertion.type);
  const expected = isWidgetAssertion(assertion)
    ? WIDGET_ASSERTION_LABELS[assertion.kind]
    : toolCalledWith
      ? assertion.args.args ?? {}
      : formatCriterion({ predicate: assertion });
  const observedTool = toolCalledWith ? observedToolCalls(evidence) : undefined;
  const observed = toolCalledWith
    ? observedTool?.length
      ? observedTool
      : undefined
    : isResponseAssertion
      ? evidence?.observedResponse
      : undefined;
  const rows = [
    ["Expected", expected, toolCalledWith ? "json" : "text"],
    ["Observed", observed, isResponseAssertion ? "text" : "json"],
  ] as const;

  return (
    <div className="space-y-1 text-xs">
      {result?.reason ? <p className="text-foreground">{result.reason}</p> : null}
      <dl className="divide-y divide-border/30">
        {rows.map(([label, value, kind]) => (
          <div
            key={label}
            className="grid grid-cols-[minmax(68px,.25fr)_minmax(0,1fr)] items-baseline gap-1.5 py-1"
          >
            <dt className="text-[11px] text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words text-card-foreground">
              <EvidenceValue
                label={`${label.toLowerCase()} value`}
                value={value}
                kind={kind}
              />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
