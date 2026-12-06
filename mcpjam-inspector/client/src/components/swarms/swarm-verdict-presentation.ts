import { swarmVerdictLabel, swarmVerdictValueLabel } from "@mcpjam/sdk/contract";
import { Check, CircleAlert, Clock3, Loader2, TimerOff } from "lucide-react";
import {
  PREDICATE_KIND_LABELS,
  isKnownPredicateKind,
} from "@/shared/predicate-kinds";
import type {
  SwarmSessionLifecycle,
  SwarmSessionVerdict,
  SwarmSessionVerdictValue,
} from "@mcpjam/sdk/contract";
const tones = {
  neutral: "text-muted-foreground",
  positive: "text-success",
  negative: "text-destructive",
  warning: "text-warning-foreground",
} as const;
export function lifecycleChip(lifecycle: SwarmSessionLifecycle) {
  return {
    label: executionDisplay[lifecycleOutcome[lifecycle]].label,
    tone: tones.neutral,
  };
}

const lifecycleOutcome = {
  pending: "pending",
  running: "running",
  ran: "succeeded",
  broke: "failed",
  limited: "rate_limited",
  withdrawn: "canceled",
} as const satisfies Record<SwarmSessionLifecycle, string>;

const executionDisplay = {
  pending: { label: "Pending", Icon: Clock3 },
  running: { label: "Running", Icon: Loader2 },
  succeeded: { label: "Finished", Icon: Check },
  failed: { label: "Execution failed", Icon: CircleAlert },
  rate_limited: { label: "Rate limited", Icon: TimerOff },
  canceled: { label: "Canceled", Icon: TimerOff },
};

export function sessionStatusPresentation(
  outcome: Exclude<keyof typeof executionDisplay, "canceled"> | "queued",
  verdict?: SwarmSessionVerdict,
) {
  const execution =
    verdict?.lifecycle === "withdrawn"
      ? "canceled"
      : outcome === "queued"
        ? "pending"
        : outcome;
  const { label, Icon } = executionDisplay[execution];
  if (execution === "pending" || execution === "running") return { label, Icon };
  let grade = "Not graded";
  if (verdict?.verdict === "passed") grade = "Goal met";
  else if (verdict?.verdict === "failed") grade = "Goal not met";
  else if (
    verdict?.reason === "judgeErrored" ||
    verdict?.reason === "criteriaGradingErrored"
  ) {
    grade = "Grading failed";
  } else if (verdict?.reason === "gradingUnavailable") {
    grade = "Evidence unavailable";
  } else if (verdict?.verdict === "inconclusive") {
    grade = "Inconclusive";
  } else if (
    verdict?.grading.state === "queued" ||
    verdict?.grading.state === "running"
  ) {
    grade = "Grading";
  }
  return { label: `${label} · ${grade}`, Icon };
}
export function verdictBadge(verdict?: SwarmSessionVerdict) {
  return {
    label: swarmVerdictLabel(verdict),
    tone: verdict ? runVerdictBadge(verdict.verdict).tone : tones.neutral,
  };
}
export function runVerdictBadge(verdict: SwarmSessionVerdictValue) {
  return {
    label: swarmVerdictValueLabel(verdict),
    tone: {
      passed: tones.positive,
      failed: tones.negative,
      inconclusive: tones.warning,
      notEstablished: tones.neutral,
    }[verdict],
  };
}

export function observationLabel(kind: string) {
  return isKnownPredicateKind(kind) ? PREDICATE_KIND_LABELS[kind] : "Evaluator";
}
