import { isPromptStep, isToolCallStep, type TestStep } from "@/shared/steps";
import type { StepRunEvidence } from "./step-run-evidence";

export function StepPromptEvidence({
  step,
  evidence,
}: {
  step: TestStep;
  evidence?: StepRunEvidence;
}) {
  if (!isPromptStep(step)) return null;
  return (
    <div className="space-y-3 border-t border-border/30 px-3 py-3 text-xs">
      <section>
        <h4 className="font-medium text-foreground">Prompt</h4>
        <pre className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
          {evidence?.prompt ?? step.prompt}
        </pre>
        {!evidence?.prompt ? (
          <p className="mt-1 text-[11px] text-muted-foreground">
            Recorded prompt summary unavailable.
          </p>
        ) : null}
      </section>
      {evidence?.expectedOutput ? (
        <section>
          <h4 className="font-medium text-foreground">Expected response</h4>
          <pre className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
            {evidence.expectedOutput}
          </pre>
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
  return (
    <div className="space-y-2 border-t border-border/30 px-3 py-3 text-xs">
      <section>
        <h4 className="font-medium text-foreground">
          Authored tool request · {step.toolName}
        </h4>
        <pre className="mt-1 overflow-auto whitespace-pre-wrap break-words text-muted-foreground">
          {JSON.stringify(step.arguments, null, 2)}
        </pre>
      </section>
      <StepToolEvidenceContent evidence={evidence} />
    </div>
  );
}

function StepToolEvidenceContent({ evidence }: { evidence?: StepRunEvidence }) {
  if (!evidence) {
    return <p className="text-muted-foreground">No stored tool-call evidence is available.</p>;
  }
  return (
    <div className="space-y-2">
      {evidence.expectedToolCalls.length ? (
        <section>
          <h4 className="font-medium text-foreground">Expected tool calls</h4>
          <pre className="mt-1 overflow-auto whitespace-pre-wrap break-words text-muted-foreground">
            {JSON.stringify(evidence.expectedToolCalls, null, 2)}
          </pre>
        </section>
      ) : null}
      {evidence.actualToolCalls.length ? (
        <section>
          <h4 className="font-medium text-foreground">Recorded tool calls</h4>
          <pre className="mt-1 overflow-auto whitespace-pre-wrap break-words text-muted-foreground">
            {JSON.stringify(evidence.actualToolCalls, null, 2)}
          </pre>
        </section>
      ) : null}
      {evidence.toolMessages.map((message, index) => (
        <section key={`${message.label}-${index}`}>
          <h4 className="font-medium text-foreground">{message.label}</h4>
          <pre className="mt-1 overflow-auto whitespace-pre-wrap break-words text-muted-foreground">
            {JSON.stringify(message.value, null, 2)}
          </pre>
        </section>
      ))}
      {!evidence.toolMessages.some((message) => message.label === "Tool result") ? (
        <p className="text-muted-foreground">
          {evidence.actualToolCalls.length || evidence.expectedToolCalls.length
            ? "No recorded tool result is available."
            : "No tool calls were recorded for this turn."}
        </p>
      ) : null}
    </div>
  );
}
