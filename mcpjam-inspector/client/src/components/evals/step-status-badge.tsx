import { ResultBadge } from "@mcpjam/design-system/result-badge";
import type { EvalStepStatus } from "@/shared/eval-stream-events";

const STATUS = {
  ok: { label: "Passed", tone: "passed" },
  fail: { label: "Failed", tone: "failed" },
  running: { label: "Running", tone: "neutral" },
  skipped: { label: "Skipped", tone: "neutral" },
  not_applicable: { label: "Not applicable", tone: "neutral" },
} as const;

export function StepStatusBadge({
  status,
  assertion,
  label,
}: {
  status: EvalStepStatus;
  assertion: boolean;
  label?: string;
}) {
  const { label: fallback, tone } = STATUS[status];
  return (
    <ResultBadge tone={tone}>
      {label ?? (status === "ok" && !assertion ? "Completed" : fallback)}
    </ResultBadge>
  );
}
