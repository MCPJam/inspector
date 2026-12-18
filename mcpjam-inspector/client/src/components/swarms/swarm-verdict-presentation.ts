import { swarmVerdictLabel, swarmVerdictValueLabel } from "@mcpjam/sdk/contract";
import {
  Check,
  CircleAlert,
  Clock3,
  Loader2,
  OctagonX,
  TimerOff,
} from "lucide-react";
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
  withdrawn: "stopped",
} as const satisfies Record<SwarmSessionLifecycle, string>;

const executionDisplay = {
  pending: { label: "Pending", Icon: Clock3 },
  running: { label: "Running", Icon: Loader2 },
  succeeded: { label: "Finished", Icon: Check },
  failed: { label: "Execution failed", Icon: CircleAlert },
  rate_limited: { label: "Rate limited", Icon: TimerOff },
  canceled: { label: "Canceled", Icon: OctagonX },
  stopped: { label: "Stopped", Icon: OctagonX },
};

export function isCanceledSwarmAttempt(errorCode?: string | null) {
  return errorCode === "canceled";
}

type SwarmAttemptCellOutcome =
  Exclude<keyof typeof executionDisplay, "canceled" | "stopped"> | "queued";

export function swarmAttemptExecution(
  outcome: SwarmAttemptCellOutcome,
  verdict?: SwarmSessionVerdict,
  errorCode?: string | null,
): keyof typeof executionDisplay {
  if (isCanceledSwarmAttempt(errorCode)) return "canceled";
  if (
    (outcome === "failed" && errorCode === "stale_runner") ||
    (!errorCode && verdict?.lifecycle === "withdrawn")
  ) {
    return "stopped";
  }
  return outcome === "queued" ? "pending" : outcome;
}

const gradeLabels = {
  passed: "Goal met",
  failed: "Goal not met",
  gradingFailed: "Grading failed",
  unavailable: "Grading unavailable",
  inconclusive: "Inconclusive",
  grading: "Grading",
};
export type SwarmGradeKey = keyof typeof gradeLabels;

export function sessionStatusPresentation(
  outcome: SwarmAttemptCellOutcome,
  verdict?: SwarmSessionVerdict,
  errorCode?: string | null,
) {
  const execution = swarmAttemptExecution(outcome, verdict, errorCode);
  const { label, Icon } = executionDisplay[execution];
  if (execution === "pending" || execution === "running") {
    const iconClassName =
      execution === "running" ? "animate-spin motion-reduce:animate-none" : undefined;
    return { label, execution, executionLabel: label, grade: null, gradeKey: null, Icon, iconClassName };
  }
  if (execution === "canceled") {
    return {
      label: `${label} · Not graded`,
      execution,
      executionLabel: label,
      grade: "Not graded",
      gradeKey: null,
      Icon,
    };
  }
  let gradeKey: SwarmGradeKey | null = null;
  if (verdict?.verdict === "passed") gradeKey = "passed";
  else if (verdict?.verdict === "failed") gradeKey = "failed";
  else if (
    verdict?.reason === "judgeErrored" ||
    verdict?.reason === "criteriaGradingErrored"
  ) {
    gradeKey = "gradingFailed";
  } else if (verdict?.reason === "gradingUnavailable") {
    gradeKey = "unavailable";
  } else if (verdict?.verdict === "inconclusive") {
    gradeKey = "inconclusive";
  } else if (
    verdict?.grading.state === "queued" ||
    verdict?.grading.state === "running"
  ) {
    gradeKey = "grading";
  }
  const grade = gradeKey ? gradeLabels[gradeKey] : "Not graded";
  return {
    gradeKey,
    label: `${label} · ${grade}`,
    execution,
    executionLabel: label,
    grade,
    Icon,
  };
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
